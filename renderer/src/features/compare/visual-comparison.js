// Visual PDF page comparison orchestration, independent of the Compare workspace UI.
// Renders corresponding pages sequentially via PDF.js at normalized dimensions and delegates
// pixelmatch@8.0.0 diffing + region grouping to the main-process comparison service.
import { loadPdf } from '../../pdf/pdf-engine.js';
import { compare } from '../../services/ipc.js';
import { computeNormalizedPairLayout, DEFAULT_COMPARE_SCALE, renderPageToNormalizedRgba } from './image-normalizer.js';

export const SENSITIVITY_PRESETS = Object.freeze({
  strict: 0.05,
  standard: 0.1,
  relaxed: 0.2,
});

function makeCompareId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw Object.assign(new Error('CANCELLED: comparison cancelled'), { name: 'AbortError' });
  }
}

const yieldTick = () => new Promise((resolve) => setTimeout(resolve, 0));

function resolveThreshold(options = {}) {
  if (Number.isFinite(options.threshold)) return Math.min(1, Math.max(0, options.threshold));
  if (options.sensitivity && Object.hasOwn(SENSITIVITY_PRESETS, options.sensitivity)) {
    return SENSITIVITY_PRESETS[options.sensitivity];
  }
  return SENSITIVITY_PRESETS.standard;
}

function collectLimitations({ sizeMismatchPages, rotationMismatchPages, unmatchedOldPages, unmatchedNewPages, failedPages, truncated, regionsTruncated }) {
  const limitations = [];
  if (sizeMismatchPages.length > 0) {
    limitations.push(`Page dimensions differed on ${sizeMismatchPages.length} page(s) (${sizeMismatchPages.join(', ')}); normalized by top-left padding on white rather than stretching.`);
  }
  if (rotationMismatchPages.length > 0) {
    limitations.push(`Page /Rotate metadata differed on ${rotationMismatchPages.length} page(s) (${rotationMismatchPages.join(', ')}); each page was rendered with its own /Rotate applied.`);
  }
  if (unmatchedOldPages > 0 || unmatchedNewPages > 0) {
    limitations.push(`Document page counts differ (unmatched original: ${unmatchedOldPages}, unmatched revised: ${unmatchedNewPages}).`);
  }
  if (failedPages.length > 0) {
    limitations.push(`Could not render/compare ${failedPages.length} page(s): ${failedPages.map((p) => `${p.page} (${p.reason})`).join('; ')}.`);
  }
  if (regionsTruncated) {
    limitations.push('One or more pages exceeded the maximum diff-region limit and had regions truncated.');
  }
  if (truncated) {
    limitations.push('Result list reached the maximum record limit and was truncated.');
  }
  return limitations;
}

/** Compares corresponding pages of two PDFs visually and returns summary, per-page metrics/masks, and navigable records. */
export async function compareDocumentsVisual({
  oldDoc = null,
  newDoc = null,
  oldDocId = oldDoc?.id ?? null,
  newDocId = newDoc?.id ?? null,
  pairs = null,
  options = {},
  signal,
  onProgress,
  getPdf = loadPdf,
  runVisualDiff = compare.visual,
  cancelDiff = compare.cancel,
  createCanvas,
} = {}) {
  throwIfAborted(signal);
  const threshold = resolveThreshold(options);
  const includeAA = Boolean(options.includeAA);
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : DEFAULT_COMPARE_SCALE;
  const includeMask = options.includeMask !== false;
  const minRegionPixels = Number.isSafeInteger(options.minRegionPixels) ? options.minRegionPixels : 4;
  const maxRegions = Number.isSafeInteger(options.maxRegions) ? options.maxRegions : 100;
  const maxRecords = Number.isSafeInteger(options.maxRecords) ? options.maxRecords : 2000;
  const minDiffPixels = Number.isSafeInteger(options.minDiffPixels) && options.minDiffPixels >= 0 ? options.minDiffPixels : 0;

  const oldPdf = await getPdf(oldDocId);
  throwIfAborted(signal);
  const newPdf = await getPdf(newDocId);
  throwIfAborted(signal);

  const oldPageCount = oldPdf.numPages;
  const newPageCount = newPdf.numPages;
  const minLen = Math.min(oldPageCount, newPageCount);
  const effectivePairs = Array.isArray(pairs)
    ? pairs
    : [
        ...Array.from({ length: minLen }, (_, i) => ({ oldPage: i + 1, newPage: i + 1 })),
        ...Array.from({ length: Math.max(0, newPageCount - minLen) }, (_, i) => ({ oldPage: null, newPage: minLen + i + 1 })),
        ...Array.from({ length: Math.max(0, oldPageCount - minLen) }, (_, i) => ({ oldPage: minLen + i + 1, newPage: null })),
      ];
  const pairedEntries = effectivePairs.filter((p) => p.oldPage != null && p.newPage != null);
  const compareId = makeCompareId();

  const onAbort = () => { cancelDiff(compareId).catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });

  const pages = [];
  const records = [];
  const sizeMismatchPages = [];
  const rotationMismatchPages = [];
  const failedPages = [];
  let changedPages = 0;
  let totalDiffPixels = 0;
  let maxDiffRatio = 0;
  let truncated = false;
  let regionsTruncated = false;

  const pushRecord = (rec) => {
    if (records.length >= maxRecords) {
      truncated = true;
      return false;
    }
    records.push({ id: records.length, ...rec });
    return true;
  };

  try {
    for (let idx = 0; idx < pairedEntries.length; idx++) {
      const { oldPage: oldNum, newPage: newNum } = pairedEntries[idx];
      const displayPage = newNum;
      throwIfAborted(signal);
      let oldPage = null;
      let newPage = null;
      let oldRgba = null;
      let newRgba = null;

      try {
        onProgress?.({ stage: 'render', page: idx + 1, totalPages: pairedEntries.length });
        oldPage = await oldPdf.getPage(oldNum);
        newPage = await newPdf.getPage(newNum);
        throwIfAborted(signal);

        const layout = computeNormalizedPairLayout(
          oldPage.getViewport({ scale: 1 }),
          newPage.getViewport({ scale: 1 }),
          { scale },
        );
        if (layout.sizeMismatch) sizeMismatchPages.push(displayPage);
        if (layout.rotationMismatch) rotationMismatchPages.push(displayPage);

        oldRgba = await renderPageToNormalizedRgba(oldPage, {
          scale: layout.scale,
          targetWidth: layout.targetWidth,
          targetHeight: layout.targetHeight,
          createCanvas,
          signal,
        });
        newRgba = await renderPageToNormalizedRgba(newPage, {
          scale: layout.scale,
          targetWidth: layout.targetWidth,
          targetHeight: layout.targetHeight,
          createCanvas,
          signal,
        });
        throwIfAborted(signal);

        onProgress?.({ stage: 'diff', page: idx + 1, totalPages: pairedEntries.length, compareId });
        const res = await runVisualDiff(compareId, {
          width: layout.targetWidth,
          height: layout.targetHeight,
          oldRgba,
          newRgba,
          options: { threshold, includeAA, includeMask, minRegionPixels, maxRegions },
        });
        throwIfAborted(signal);

        const changed = res.diffPixels > minDiffPixels;
        if (changed) changedPages++;
        if (res.regionsTruncated) regionsTruncated = true;
        totalDiffPixels += res.diffPixels;
        if (res.diffRatio > maxDiffRatio) maxDiffRatio = res.diffRatio;

        const pageResult = {
          page: displayPage,
          oldPage: oldNum,
          newPage: newNum,
          width: layout.targetWidth,
          height: layout.targetHeight,
          scale: layout.scale,
          oldDimensions: layout.oldDimensions,
          newDimensions: layout.newDimensions,
          sizeMismatch: layout.sizeMismatch,
          rotationMismatch: layout.rotationMismatch,
          diffPixels: res.diffPixels,
          totalPixels: res.totalPixels,
          diffRatio: res.diffRatio,
          changed,
          threshold,
          includeAA,
          regions: res.regions,
          regionsTruncated: res.regionsTruncated,
          mask: res.mask ?? null,
        };
        pages.push(pageResult);

        if (changed && !truncated) {
          const pairText = oldNum === newNum ? `page ${displayPage}` : `Orig p.${oldNum} / Rev p.${newNum}`;
          if (res.regions.length > 0) {
            for (let rIdx = 0; rIdx < res.regions.length && !truncated; rIdx++) {
              const region = res.regions[rIdx];
              pushRecord({
                changeType: 'modification',
                scope: 'visual',
                page: displayPage,
                oldPage: oldNum,
                newPage: newNum,
                region,
                diffPixels: region.pixelCount,
                diffRatio: res.diffRatio,
                threshold,
                label: `Visual difference on ${pairText} (region ${rIdx + 1})`,
              });
            }
          } else {
            pushRecord({
              changeType: 'modification',
              scope: 'visual',
              page: displayPage,
              oldPage: oldNum,
              newPage: newNum,
              region: null,
              diffPixels: res.diffPixels,
              diffRatio: res.diffRatio,
              threshold,
              label: `Visual difference on ${pairText}`,
            });
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        failedPages.push({ page: displayPage, reason: err?.message || 'render or diff failed' });
        pages.push({
          page: displayPage,
          oldPage: oldNum,
          newPage: newNum,
          error: err?.message || 'render or diff failed',
          changed: false,
          diffPixels: 0,
          totalPixels: 0,
          diffRatio: 0,
          threshold,
          includeAA,
          regions: [],
          mask: null,
        });
      } finally {
        oldRgba = null;
        newRgba = null;
        oldPage?.cleanup();
        newPage?.cleanup();
      }

      await yieldTick();
    }

    for (const p of effectivePairs) {
      if (truncated) break;
      if (p.oldPage != null && p.newPage != null) continue;
      const added = p.newPage != null;
      pushRecord({
        changeType: added ? 'addition' : 'removal',
        scope: 'page',
        page: p.newPage ?? p.oldPage,
        oldPage: p.oldPage,
        newPage: p.newPage,
        region: null,
        diffPixels: 0,
        diffRatio: 1,
        threshold,
        label: added ? `Unaligned page ${p.newPage} added` : `Unaligned page ${p.oldPage} removed`,
      });
    }

    const unmatchedOldPages = effectivePairs.filter((p) => p.oldPage != null && p.newPage == null).length;
    const unmatchedNewPages = effectivePairs.filter((p) => p.oldPage == null && p.newPage != null).length;
    const limitations = collectLimitations({
      sizeMismatchPages,
      rotationMismatchPages,
      unmatchedOldPages,
      unmatchedNewPages,
      failedPages,
      truncated,
      regionsTruncated,
    });

    return {
      summary: {
        oldPageCount,
        newPageCount,
        comparedPages: pairedEntries.length,
        unmatchedOldPages,
        unmatchedNewPages,
        changedPages,
        unchangedPages: pairedEntries.length - changedPages - failedPages.length,
        failedPages: failedPages.length,
        sizeMismatchPages: sizeMismatchPages.length,
        totalDiffPixels,
        maxDiffRatio,
        totalChanges: records.length,
        threshold,
        includeAA,
        scale,
        truncated,
        limitations,
      },
      pages,
      records,
      limitations,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
