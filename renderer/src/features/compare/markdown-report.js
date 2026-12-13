// Markdown report export for two-document Comparison results. `buildComparisonMarkdown` is pure and
// deterministic; `exportComparisonMarkdown` saves UTF-8 Markdown via main's native dialog (`document:saveText`)
// without modifying either PDF, the comparison model, or extracting full-document text.
import { detail } from '../../app/docs.js';
import { status } from '../../core/bus.js';
import { documents } from '../../services/ipc.js';
import { clean, line, quote, stamp } from '../annotations/markdown-export.js';
import { alignmentStats, formatPairLabel } from './alignment-model.js';
import { SENSITIVITY_PRESETS } from './visual-comparison.js';

const MAX_SNIPPET_CHARS = 300;
const METHOD_LABELS = { both: 'Text & Visual', text: 'Text only', visual: 'Visual only' };

const sanitizeStem = (name, fallback, maxLen = 60) => {
  const s = clean(name || '').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\n]/g, '_').slice(0, maxLen).replace(/^[.\s]+|[.\s]+$/g, '');
  return s || fallback;
};

const truncateSnippet = (text, max = MAX_SNIPPET_CHARS) => {
  const s = clean(text || '').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
};

const formatPageRef = (rec) => {
  const { oldPage, newPage, page } = rec;
  if (oldPage != null && newPage != null) {
    return oldPage === newPage
      ? `[Page ${newPage}](#page-${newPage})`
      : `[Orig p.${oldPage}](#orig-page-${oldPage}) \u2194 [Rev p.${newPage}](#rev-page-${newPage})`;
  }
  if (oldPage != null) return `[Orig p.${oldPage}](#orig-page-${oldPage})`;
  if (newPage != null) return `[Rev p.${newPage}](#rev-page-${newPage})`;
  return page != null ? `[Page ${page}](#page-${page})` : 'N/A';
};

const formatPairRef = (pair) => {
  if (pair.kind === 'paired') return `[Orig p.${pair.oldPage}](#orig-page-${pair.oldPage}) \u2194 [Rev p.${pair.newPage}](#rev-page-${pair.newPage})`;
  if (pair.kind === 'old-only') return `[Orig p.${pair.oldPage}](#orig-page-${pair.oldPage})`;
  return `[Rev p.${pair.newPage}](#rev-page-${pair.newPage})`;
};

/** Builds a collision-safe suggested filename for a comparison report. */
export function exportComparisonFileName(oldDoc, newDoc) {
  const oldBase = sanitizeStem(oldDoc?.name, 'original');
  const newBase = sanitizeStem(newDoc?.name, 'revised');
  return `${oldBase} vs ${newBase} comparison.md`;
}

/** Pure, deterministic Markdown report builder for Comparison results. */
export function buildComparisonMarkdown({
  oldDoc,
  newDoc,
  method = 'both',
  sensitivity = 'standard',
  includeAA = false,
  pairs = [],
  result,
  now = Date.now(),
}) {
  const oldName = oldDoc?.name || 'Original PDF';
  const newName = newDoc?.name || 'Revised PDF';
  const ts = result?.textSummary ?? null;
  const vs = result?.visualSummary ?? null;
  const oldPages = ts?.oldPageCount ?? vs?.oldPageCount ?? oldDoc?.pages ?? 0;
  const newPages = ts?.newPageCount ?? vs?.newPageCount ?? newDoc?.pages ?? 0;
  const threshold = vs?.threshold ?? SENSITIVITY_PRESETS[sensitivity] ?? SENSITIVITY_PRESETS.standard;

  const out = [
    `# Comparison Report: ${line(oldName.replace(/\.pdf$/i, ''))} vs ${line(newName.replace(/\.pdf$/i, ''))}`,
    '',
    `- **Original Document:** ${line(oldName)} (${oldPages} pages)`,
    `- **Revised Document:** ${line(newName)} (${newPages} pages)`,
    `- **Method:** ${METHOD_LABELS[method] ?? line(method)}`,
  ];
  if (method === 'both' || method === 'visual') {
    out.push(`- **Visual Sensitivity:** ${line(sensitivity)} (threshold ${threshold}, anti-aliasing ${includeAA ? 'included' : 'ignored'})`);
  }
  out.push(`- **Exported:** ${stamp(now)}`);

  out.push('', '## Summary');
  if (ts) {
    out.push(
      '',
      '### Text Comparison',
      '',
      `- **Compared Pages:** ${ts.comparedPages ?? 0}`,
      `- **Total Text Changes:** ${ts.totalChanges ?? 0} (Additions: ${ts.additions ?? 0}, Removals: ${ts.removals ?? 0}, Modifications: ${ts.modifications ?? 0})`,
    );
    if ((ts.unmatchedOldPages ?? 0) > 0 || (ts.unmatchedNewPages ?? 0) > 0) {
      out.push(`- **Unaligned Pages:** Original ${ts.unmatchedOldPages ?? 0}, Revised ${ts.unmatchedNewPages ?? 0}`);
    }
  }
  if (vs) {
    out.push(
      '',
      '### Visual Comparison',
      '',
      `- **Compared Pages:** ${vs.comparedPages ?? 0}`,
      `- **Changed Pages:** ${vs.changedPages ?? 0} (Unchanged: ${vs.unchangedPages ?? 0}, Failed: ${vs.failedPages ?? 0})`,
      `- **Size Mismatch Pages:** ${vs.sizeMismatchPages ?? 0}`,
      `- **Total Diff Pixels:** ${vs.totalDiffPixels ?? 0} (Max diff ratio: ${((vs.maxDiffRatio ?? 0) * 100).toFixed(2)}%)`,
      `- **Total Visual Records:** ${vs.totalChanges ?? 0}`,
    );
  }
  if (result?.limitations?.length) {
    out.push('', '### Limitations', '');
    for (const lim of result.limitations) out.push(`- ${line(lim)}`);
  }

  if (pairs.length > 0) {
    const stats = alignmentStats(pairs);
    out.push(
      '',
      '## Page Alignment',
      '',
      `- **Slots:** ${stats.total} (Paired: ${stats.paired}, Original only: ${stats.oldOnly}, Revised only: ${stats.newOnly})`,
      '',
      '| Slot | Alignment | Reference |',
      '| --- | --- | --- |',
    );
    for (let i = 0; i < pairs.length; i++) {
      out.push(`| ${i + 1} | ${line(formatPairLabel(pairs[i]))} | ${formatPairRef(pairs[i])} |`);
    }
  }

  const textRecords = result?.textRecords ?? [];
  const visualRecords = result?.visualRecords ?? [];
  const records = method === 'text' ? textRecords : method === 'visual' ? visualRecords : [...visualRecords, ...textRecords];

  out.push('', `## Changes (${records.length})`);
  if (!records.length) {
    out.push('', '_No differences detected._');
  } else {
    records.forEach((rec, idx) => {
      out.push(
        '',
        `### ${idx + 1}. ${line(rec.label || 'Change')}`,
        '',
        `- **Type:** ${line(rec.kind || rec.scope || 'change')} (${line(rec.changeType || 'modification')})`,
        `- **Page Reference:** ${formatPageRef(rec)}`,
      );
      if (rec.scope === 'visual' || rec.diffPixels != null) {
        const pct = ((rec.diffRatio ?? 0) * 100).toFixed(2);
        const reg = rec.region
          ? ` — Region (${(rec.region.nx * 100).toFixed(1)}%, ${(rec.region.ny * 100).toFixed(1)}%, ${(rec.region.nw * 100).toFixed(1)}% \u00d7 ${(rec.region.nh * 100).toFixed(1)}%)`
          : '';
        out.push(`- **Visual Metrics:** ${rec.diffPixels ?? 0} px (${pct}%)${reg}`);
      }
      if (rec.scope === 'text') {
        if (rec.oldText) out.push('', '**Original Snippet**', '', quote(truncateSnippet(rec.oldText)));
        if (rec.newText) out.push('', '**Revised Snippet**', '', quote(truncateSnippet(rec.newText)));
      }
    });
  }

  return `${out.join('\n')}\n`;
}

let exporting = false;

/** Exports the active comparison result as UTF-8 Markdown via main's native save dialog. */
export async function exportComparisonMarkdown(snapshot, { api = documents, now = Date.now } = {}) {
  if (!snapshot?.result || !snapshot.oldDoc || !snapshot.newDoc || snapshot.oldDoc.sample || snapshot.newDoc.sample) {
    status('No comparison results to export; run a comparison first.');
    return 'unavailable';
  }
  if (exporting) {
    status('A comparison report is already being exported');
    return 'busy';
  }
  exporting = true;
  try {
    const targetDocId = snapshot.newDoc.id ?? snapshot.oldDoc.id;
    const filename = exportComparisonFileName(snapshot.oldDoc, snapshot.newDoc);
    const markdown = buildComparisonMarkdown({ ...snapshot, now: now() });
    const res = await api.saveText(targetDocId, filename, markdown);
    if (res.canceled) return 'canceled';
    status(`Exported comparison report to ${res.name}`);
    return 'saved';
  } catch (err) {
    status(`Could not export comparison report: ${detail(err)}`);
    return 'failed';
  } finally {
    exporting = false;
  }
}
