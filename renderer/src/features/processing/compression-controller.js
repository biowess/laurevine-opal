// Structural PDF compression dialog and job lifecycle controller (qpdf 12.4.3).
// Displays original size, truthful estimate availability (unavailable without preflight),
// live progress with safe cancellation, actual output size, and sanitized qpdf warnings/errors.
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc, detail } from '../../app/docs.js';
import { documents, jobs } from '../../services/ipc.js';
import { openImageOptimizationDialog } from './image-optimization-controller.js';

const PRESET_NOTES = Object.freeze({
  light: 'Compresses uncompressed streams and preserves existing object streams (--compress-streams=y --object-streams=preserve). Images are untouched.',
  balanced: 'Recompresses Flate streams and packs objects into object streams (--compress-streams=y --recompress-flate --object-streams=generate).',
  strong: 'Same structural optimization as Balanced, plus qpdf constrained image stream recompression (--optimize-images). Does not downsample pixel dimensions.',
  custom: 'Configure individual qpdf structural flags. Structural optimization may produce a larger file for some documents.',
});

const STAGE_LABELS = Object.freeze({
  starting: 'Starting qpdf…',
  processing: 'Optimizing PDF structure…',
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
  if (!Number.isFinite(out)) return '—';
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

  const statusVal = h('dd', {}, 'Starting qpdf…');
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
  }, 'Cancel Compression');

  const kv = h('dl', { class: 'kv' },
    h('dt', {}, 'Document'), h('dd', {}, docName),
    h('dt', {}, 'Original size'), h('dd', {}, formatBytes(originalSize)),
    h('dt', {}, 'Estimated output size'), h('dd', {}, 'Unavailable (depends on stream compressibility)'),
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
    title: 'Compress PDF',
    icon: 'file-archive',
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
      statusVal.textContent = ev.output ? `Saved as ${ev.output.name}` : 'Completed';
      if (ev.warnings?.length) {
        noteEl.textContent = `qpdf warnings: ${ev.warnings.join(' | ')}`;
        noteEl.hidden = false;
      }
      status(`Compressed ${docName}: ${summary}${ev.warnings?.length ? ` (${ev.warnings[0]})` : ''}`);
      return;
    }
    if (ev.type === 'error') {
      finish();
      const canceled = ev.error?.code === 'CANCELLED';
      outputVal.textContent = canceled ? 'Canceled' : 'Failed';
      statusVal.textContent = canceled ? 'Compression canceled; original untouched' : (ev.error?.message || 'Compression failed');
      if (!canceled && ev.error?.message) {
        noteEl.textContent = ev.error.message;
        noteEl.hidden = false;
      }
      status(canceled ? `Compression canceled for ${docName}` : `Could not compress ${docName}: ${ev.error?.message || 'failed'}`);
    }
  }).then((unsub) => {
    if (settled) unsub().catch(() => {});
    else unsubscribe = unsub;
  }).catch((err) => {
    finish();
    statusVal.textContent = detail(err);
  });
}

/** Opens the structural PDF compression dialog for the active document. */
export function openCompressionDialog(preset = {}) {
  const doc = activeDoc();
  if (!doc) return;
  if (doc.sample) { status('Sample documents cannot be compressed.'); return; }
  if (doc.loadState !== 'ready') { status('Open a valid PDF document first.'); return; }

  const encrypted = doc.encrypted === true;
  const base = doc.name.replace(/\.pdf$/i, '') || 'document';
  const custom = (v) => v.preset === 'custom';

  showDialog({
    title: 'Compress PDF',
    icon: 'file-archive',
    ok: 'Compress…',
    fields: () => [
      ...(encrypted ? [F.note('This PDF is encrypted. Unlock a copy via Security before compressing.', { warn: true })] : []),
      F.kv([
        ['Original size', formatBytes(doc.size)],
        ['Estimated output size', 'Unavailable (no preflight calculation)'],
      ]),
      F.seg('preset', 'Preset', [['light', 'Light'], ['balanced', 'Balanced'], ['strong', 'Strong'], ['custom', 'Custom']], preset.preset ?? 'balanced'),
      F.note(PRESET_NOTES.light, { show: (v) => v.preset === 'light' }),
      F.note(PRESET_NOTES.balanced, { show: (v) => v.preset === 'balanced' }),
      F.note(PRESET_NOTES.strong, { show: (v) => v.preset === 'strong' }),
      F.note(PRESET_NOTES.custom, { show: custom }),
      F.chk('compressStreams', 'Compress streams (--compress-streams=y)', true, { show: custom }),
      F.chk('recompressFlate', 'Recompress Flate streams (--recompress-flate)', true, { show: (v) => custom(v) && v.compressStreams }),
      F.sel('objectStreams', 'Object streams (--object-streams)', [
        ['preserve', 'Preserve existing'],
        ['generate', 'Optimize / generate (PDF 1.5+)'],
        ['disable', 'Disable / expand'],
      ], 'generate', { show: custom }),
      F.chk('linearize', 'Linearize for fast web view (--linearize)', false, { show: custom }),
      F.chk('optimizeImages', 'Recompress eligible image streams (--optimize-images, no downsampling)', false, { show: custom }),
      F.note('Originals are never modified. Structural optimization may produce a larger file for some documents.'),
      F.node(() => h('div', {},
        h('button', {
          class: 'btn',
          type: 'button',
          disabled: encrypted,
          onclick: () => openImageOptimizationDialog(),
        }, 'Optimize Embedded Images (pdfcpu + sharp)…'),
      )),
      F.text('name', 'Output file name', `${base}-compressed.pdf`),
    ],
    valid: (v) => !encrypted && Boolean(String(v.name ?? '').trim()),
    done: async (v) => {
      try {
        const spec = {
          preset: v.preset,
          suggestedName: String(v.name).trim(),
          ...(v.preset === 'custom' && {
            options: {
              compressStreams: Boolean(v.compressStreams),
              recompressFlate: Boolean(v.compressStreams && v.recompressFlate),
              objectStreams: v.objectStreams,
              linearize: Boolean(v.linearize),
              optimizeImages: Boolean(v.optimizeImages),
            },
          }),
        };
        const res = await documents.compress(doc.id, spec);
        if (res.canceled) return;
        showProgressDialog(doc.name, res.jobId, res.originalSize ?? doc.size);
      } catch (err) {
        status(`Could not compress ${doc.name}: ${detail(err)}`);
      }
    },
  });
}
