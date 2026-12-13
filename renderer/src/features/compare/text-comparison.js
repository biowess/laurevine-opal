// Page-aware PDF text comparison orchestration, independent of the Compare workspace UI.
// Extracts text via PDF.js public APIs, normalizes per page, and delegates diff@9.0.0 execution
// to the main-process comparison service with cancellation support.
import { setComparisonMetadata } from '../../models/document.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { compare } from '../../services/ipc.js';
import { TEXT_OPTIONS } from '../reader/text-layer.js';
import { buildNormalizedPage } from './text-normalizer.js';

const NO_OCR_NOTE = 'Scanned or image-only PDFs without embedded text cannot be compared (OCR is not included in 1.0.0).';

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

/** Extracts and normalizes text per page from a loaded PDF.js document. */
export async function extractDocumentPages(docOrId, { signal, onProgress, normalizeOptions, getPdf = loadPdf } = {}) {
  throwIfAborted(signal);
  const doc = typeof docOrId === 'object' && docOrId !== null ? docOrId : null;
  const docId = doc ? doc.id : docOrId;
  const pdf = await getPdf(docId);
  throwIfAborted(signal);

  const pages = [];
  let textPageCount = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    throwIfAborted(signal);
    const page = await pdf.getPage(n);
    try {
      const { items } = await page.getTextContent(TEXT_OPTIONS);
      const normalized = buildNormalizedPage(n, items, normalizeOptions);
      if (normalized.hasText) textPageCount++;
      pages.push(normalized);
      onProgress?.({ stage: 'extract', docId, page: n, totalPages: pdf.numPages });
    } finally {
      page.cleanup();
    }
    if (n % 5 === 0) await yieldTick();
  }

  const meta = {
    hasText: textPageCount > 0,
    textPageCount,
    emptyPageCount: pdf.numPages - textPageCount,
    extractedAt: Date.now(),
  };
  if (doc) setComparisonMetadata(doc, meta);
  return { pages, meta };
}

function toPageRecords(input) {
  return input.map((entry, idx) => (typeof entry === 'string'
    ? { pageNumber: idx + 1, text: entry, hasText: entry.trim().length > 0 }
    : entry));
}

function collectLimitations({ oldPages, newPages, oldHasText, newHasText, truncated }) {
  const limitations = [];
  if (!oldHasText || !newHasText) {
    const which = !oldHasText && !newHasText ? 'Neither document contains' : !oldHasText ? 'The original document contains no' : 'The revised document contains no';
    limitations.push(`${which} extractable text. ${NO_OCR_NOTE}`);
  } else {
    const emptyOld = oldPages.filter((p) => !p.hasText).length;
    const emptyNew = newPages.filter((p) => !p.hasText).length;
    if (emptyOld > 0 || emptyNew > 0) {
      limitations.push(`Some pages have no extractable text (original: ${emptyOld}, revised: ${emptyNew}) and may be scanned or blank.`);
    }
  }
  if (truncated) {
    limitations.push('Result list reached the maximum record limit and was truncated.');
  }
  return limitations;
}

/** Compares two PDFs (by document/id or pre-extracted pages) and returns summary + navigable records. */
export async function compareDocuments({
  oldDoc = null,
  newDoc = null,
  oldDocId = oldDoc?.id ?? null,
  newDocId = newDoc?.id ?? null,
  oldPages: rawOldPages = null,
  newPages: rawNewPages = null,
  pairs = null,
  options = {},
  signal,
  onProgress,
  getPdf = loadPdf,
  runDiff = compare.text,
  cancelDiff = compare.cancel,
} = {}) {
  throwIfAborted(signal);
  const { normalizeOptions, ignoreWhitespace = false, contextChars = 60, maxRecords = 2000 } = options;

  const oldExtracted = rawOldPages
    ? { pages: toPageRecords(rawOldPages) }
    : await extractDocumentPages(oldDoc ?? oldDocId, { signal, onProgress, normalizeOptions, getPdf });
  const newExtracted = rawNewPages
    ? { pages: toPageRecords(rawNewPages) }
    : await extractDocumentPages(newDoc ?? newDocId, { signal, onProgress, normalizeOptions, getPdf });

  throwIfAborted(signal);
  const oldPages = oldExtracted.pages;
  const newPages = newExtracted.pages;
  const oldHasText = oldPages.some((p) => p.hasText);
  const newHasText = newPages.some((p) => p.hasText);

  const hasCustomPairs = Array.isArray(pairs);
  const pairedEntries = hasCustomPairs ? pairs.filter((p) => p.oldPage != null && p.newPage != null) : null;
  const oldInput = pairedEntries
    ? pairedEntries.map((p) => oldPages[p.oldPage - 1]?.text ?? '')
    : oldPages.map((p) => p.text);
  const newInput = pairedEntries
    ? pairedEntries.map((p) => newPages[p.newPage - 1]?.text ?? '')
    : newPages.map((p) => p.text);

  const compareId = makeCompareId();
  const onAbort = () => { cancelDiff(compareId).catch(() => {}); };
  signal?.addEventListener('abort', onAbort, { once: true });

  onProgress?.({ stage: 'diff', compareId });
  try {
    const { summary, records: rawRecords } = await runDiff(
      compareId,
      oldInput,
      newInput,
      { ignoreWhitespace, contextChars, maxRecords },
    );
    throwIfAborted(signal);
    let records = rawRecords;
    let finalSummary = summary;
    if (pairedEntries) {
      records = rawRecords.map((r) => {
        const pair = pairedEntries[(r.page || 1) - 1];
        const oldPage = pair?.oldPage ?? r.oldPage;
        const newPage = pair?.newPage ?? r.newPage;
        const page = newPage ?? oldPage ?? r.page;
        return { ...r, page, oldPage, newPage, label: r.label?.replace(/\bpage \d+\b/i, `page ${page}`) ?? r.label };
      });
      let extraAdds = 0, extraRems = 0;
      let truncated = summary.truncated;
      for (const p of pairs) {
        if (p.oldPage != null && p.newPage != null) continue;
        if (records.length >= maxRecords) { truncated = true; break; }
        const added = p.newPage != null;
        if (added) extraAdds++; else extraRems++;
        records.push({
          id: records.length,
          changeType: added ? 'addition' : 'removal',
          scope: 'page',
          page: p.newPage ?? p.oldPage,
          oldPage: p.oldPage,
          newPage: p.newPage,
          oldText: '',
          newText: '',
          contextBefore: '',
          contextAfter: '',
          label: added ? `Unaligned page ${p.newPage} added` : `Unaligned page ${p.oldPage} removed`,
        });
      }
      finalSummary = {
        ...summary,
        oldPageCount: oldPages.length,
        newPageCount: newPages.length,
        comparedPages: pairedEntries.length,
        unmatchedOldPages: pairs.filter((p) => p.oldPage != null && p.newPage == null).length,
        unmatchedNewPages: pairs.filter((p) => p.oldPage == null && p.newPage != null).length,
        additions: (summary.additions ?? 0) + extraAdds,
        removals: (summary.removals ?? 0) + extraRems,
        totalChanges: records.length,
        truncated,
      };
    }
    const limitations = collectLimitations({ oldPages, newPages, oldHasText, newHasText, truncated: finalSummary.truncated });
    return {
      summary: { ...finalSummary, oldHasText, newHasText, limitations },
      records,
      limitations,
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
