// Optional embedded-image optimization dialog and job controller (pdfcpu 0.16.4 + sharp 0.35.6).
// Inspects embedded image objects first for a truthful preview/summary, skips unsupported structures,
// and streams progress, cancellation, actual output size, and warnings for the new copy.
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc, detail } from '../../app/docs.js';
import { documents, jobs } from '../../services/ipc.js';

const PRESET_NOTES = Object.freeze({
  balanced: 'Downscales images larger than 2048 px (no upscaling) and re-encodes at quality 82. Skips masks, shared objects, and unsupported color spaces.',
  strong: 'Downscales images larger than 1280 px and re-encodes at quality 65 for smaller files. Visual detail may soften.',
  custom: 'Configure maximum pixel dimension, quality (10–100), and output format for eligible DeviceGray/DeviceRGB images.',
});

const STAGE_LABELS = Object.freeze({
  starting: 'Starting image optimization…',
  listing: 'Inspecting embedded PDF images…',
  extracting: 'Extracting embedded images with pdfcpu…',
  reencoding: 'Resizing and re-encoding eligible images…',
  updating: 'Updating PDF image objects…',
  verifying: 'Verifying output with qpdf --check…',
  saving: 'Writing output file…',
});

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatResultSize(orig, out) {
  if (!Number.isFinite(out)) return 'No output written';
  if (!Number.isFinite(orig) || orig <= 0) return formatBytes(out);
  const diff = orig - out;
  const pct = Math.abs((diff / orig) * 100).toFixed(1);
  if (diff > 0) return `${formatBytes(out)} (saved ${formatBytes(diff)}, ${pct}%)`;
  if (diff < 0) return `${formatBytes(out)} (larger by ${formatBytes(-diff)}, ${pct}%)`;
  return `${formatBytes(out)} (unchanged)`;
}

function showProgressDialog(docName, jobId, originalSize) {
  let settled = false;
  let unsubscribe = null;

  const statusVal = h('dd', {}, 'Starting image optimization…');
  const outputVal = h('dd', {}, 'Pending…');
  const noteEl = h('p', { class: 'hint', hidden: true });
  const cancelBtn = h('button', {
    class: 'btn',
    type: 'button',
    onclick: () => {
      cancelBtn.disabled = true;
      statusVal.textContent = 'Cancelling…';
      jobs.cancel(jobId).catch(() => {});
    },
  }, 'Cancel Optimization');

  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Document'), h('dd', {}, docName),
    h('dt', {}, 'Original size'), h('dd', {}, formatBytes(originalSize)),
    h('dt', {}, 'Actual output size'), outputVal,
    h('dt', {}, 'Status'), statusVal,
  );

  const finish = () => {
    settled = true;
    cancelBtn.disabled = true;
    cancelBtn.hidden = true;
    unsubscribe?.().catch(() => {});
    unsubscribe = null;
  };

  showDialog({
    title: 'Optimize Embedded Images',
    icon: 'image',
    fields: () => [F.node(() => h('div', {}, kv, noteEl, h('div', { style: 'margin-top: 12px;' }, cancelBtn)))],
    onClose: () => {
      unsubscribe?.().catch(() => {});
      unsubscribe = null;
    },
  });

  jobs.subscribe(jobId, (ev) => {
    if (ev.type === 'progress') {
      const pct = Math.round(ev.fraction * 100);
      statusVal.textContent = `${STAGE_LABELS[ev.stage] ?? ev.stage} (${pct}%)`;
      return;
    }
    if (ev.type === 'result') {
      finish();
      const outSize = ev.output?.size;
      const summary = formatResultSize(originalSize, outSize);
      outputVal.textContent = summary;
      statusVal.textContent = ev.output ? `Saved as ${ev.output.name}` : 'Completed (original unchanged)';
      if (ev.warnings?.length) {
        noteEl.textContent = ev.warnings.slice(0, 6).join(' | ');
        noteEl.hidden = false;
      }
      status(ev.output
        ? `Optimized images in ${docName}: ${summary}`
        : `Image optimization for ${docName}: ${ev.warnings?.[0] || 'no output written'}`);
      return;
    }
    if (ev.type === 'error') {
      finish();
      const canceled = ev.error?.code === 'CANCELLED';
      outputVal.textContent = canceled ? 'Canceled' : 'Failed';
      statusVal.textContent = canceled ? 'Optimization canceled; original untouched' : (ev.error?.message || 'Optimization failed');
      if (!canceled && ev.error?.message) {
        noteEl.textContent = ev.error.message;
        noteEl.hidden = false;
      }
      status(canceled ? `Image optimization canceled for ${docName}` : `Could not optimize images in ${docName}: ${ev.error?.message || 'failed'}`);
    }
  }).then((unsub) => {
    if (settled) unsub().catch(() => {});
    else unsubscribe = unsub;
  }).catch((err) => {
    finish();
    statusVal.textContent = detail(err);
  });
}

function buildPreviewPanel(doc, encrypted) {
  const summaryEl = h('p', { class: 'hint' }, encrypted ? 'Unlock the PDF first to inspect embedded images.' : 'Inspecting embedded images…');
  const listEl = h('ul', { class: 'hint', style: 'margin: 6px 0 0; padding-left: 18px; max-height: 120px; overflow: auto;' });
  const box = h('div', { style: 'padding: 8px 10px; border: 1px solid var(--border, #d0d5dd); border-radius: 6px;' }, summaryEl, listEl);

  if (!encrypted) {
    documents.inspectImages(doc.id).then((info) => {
      summaryEl.textContent = `Found ${info.total} embedded image reference(s): ${info.eligible} eligible, ${info.skipped} skipped.`;
      listEl.replaceChildren();
      const shown = info.items.slice(0, 12);
      for (const item of shown) {
        const dims = item.width && item.height ? `${item.width}×${item.height}` : 'unknown size';
        const label = `Page ${item.page} (obj ${item.objNr}, ${dims}, ${item.colorSpace}): ${item.eligible ? 'eligible' : `skipped — ${item.reason}`}`;
        listEl.append(h('li', {}, label));
      }
      if (info.items.length > shown.length) {
        listEl.append(h('li', {}, `…and ${info.items.length - shown.length} more.`));
      }
      if (info.warnings?.length) {
        listEl.append(h('li', {}, info.warnings[0]));
      }
    }).catch((err) => {
      summaryEl.textContent = `Could not inspect embedded images: ${detail(err)}`;
    });
  }

  return box;
}

/** Opens the optional embedded-image optimization dialog for the active document. */
export function openImageOptimizationDialog(preset = {}) {
  const doc = activeDoc();
  if (!doc) return;
  if (doc.sample) { status('Sample documents cannot be optimized.'); return; }
  if (doc.loadState !== 'ready') { status('Open a valid PDF document first.'); return; }

  const encrypted = doc.encrypted === true;
  const base = doc.name.replace(/\.pdf$/i, '') || 'document';
  const custom = (v) => v.preset === 'custom';
  const previewNode = buildPreviewPanel(doc, encrypted);

  showDialog({
    title: 'Optimize Embedded Images',
    icon: 'image',
    ok: 'Optimize & Save…',
    fields: () => [
      ...(encrypted ? [F.note('This PDF is encrypted. Unlock a copy via Security before optimizing images.', { warn: true })] : []),
      F.kv([['Original size', formatBytes(doc.size)]]),
      F.node(() => previewNode),
      F.seg('preset', 'Preset', [['balanced', 'Balanced'], ['strong', 'Strong'], ['custom', 'Custom']], preset.preset ?? 'balanced'),
      F.note(PRESET_NOTES.balanced, { show: (v) => v.preset === 'balanced' }),
      F.note(PRESET_NOTES.strong, { show: (v) => v.preset === 'strong' }),
      F.note(PRESET_NOTES.custom, { show: custom }),
      F.sel('maxDimension', 'Max image dimension', [
        ['0', 'Off (keep pixel dimensions)'],
        ['3000', '3000 px'],
        ['2048', '2048 px'],
        ['1280', '1280 px'],
        ['800', '800 px'],
      ], '2048', { show: custom }),
      F.rng('quality', 'Image quality', 82, { min: 10, max: 100, show: custom }),
      F.sel('format', 'Output format', [
        ['preserve', 'Preserve (JPEG stays JPEG, others PNG)'],
        ['jpeg', 'Convert eligible images to JPEG'],
        ['png', 'Convert eligible images to PNG'],
      ], 'preserve', { show: custom }),
      F.note('Re-encoding or downsampling images can reduce visual quality, and compression may not reduce total file size. Masks, shared objects, unsupported color spaces, and inline images are skipped.', { warn: true }),
      F.text('name', 'Output file name', `${base}-optimized.pdf`),
    ],
    valid: (v) => !encrypted && Boolean(String(v.name ?? '').trim()),
    done: async (v) => {
      try {
        const spec = {
          preset: v.preset,
          suggestedName: String(v.name).trim(),
          ...(v.preset === 'custom' && {
            options: {
              maxDimension: Number.parseInt(v.maxDimension, 10) || 0,
              quality: Math.min(100, Math.max(10, Number.parseInt(v.quality, 10) || 82)),
              format: v.format,
            },
          }),
        };
        const res = await documents.optimizeImages(doc.id, spec);
        if (res.canceled) return;
        showProgressDialog(doc.name, res.jobId, res.originalSize ?? doc.size);
      } catch (err) {
        status(`Could not optimize images in ${doc.name}: ${detail(err)}`);
      }
    },
  });
}
