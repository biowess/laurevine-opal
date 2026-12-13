// Batch Operations Backstage view: enterprise card layout for multi-file PDF processing.
import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

export const BATCH_OPS = [
  { id: 'compress', label: 'Compress PDF', suffix: 'compressed' },
  { id: 'optimizeImages', label: 'Optimize Images', suffix: 'optimized' },
  { id: 'watermark', label: 'Add Watermark', suffix: 'watermarked' },
  { id: 'pageFurniture', label: 'Headers, Footers & Page Numbers', suffix: 'headers-footers' },
  { id: 'saveMetadata', label: 'Edit Metadata', suffix: 'metadata' },
  { id: 'rotate', label: 'Rotate Pages', suffix: 'rotated' },
  { id: 'protect', label: 'Password Protect', suffix: 'protected' },
  { id: 'decrypt', label: 'Remove Encryption', suffix: 'unlocked' },
];

const STATUS_META = {
  queued: { label: 'Queued', ic: 'circle', cls: 'is-queued' },
  running: { label: 'Running', ic: 'loader-circle', cls: 'is-running' },
  succeeded: { label: 'Done', ic: 'circle-check', cls: 'is-succeeded' },
  failed: { label: 'Failed', ic: 'circle-alert', cls: 'is-failed' },
  cancelled: { label: 'Cancelled', ic: 'x', cls: 'is-cancelled' },
};

const formatBytes = (b) => (!Number.isFinite(b) || b < 0 ? '' : b < 1024 ? `${b} B`
  : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(2)} MB`);

const field = (label, ctrl) => h('label', { class: 'field' }, label && h('span', { class: 'field__label' }, label), ctrl);
const selectEl = (opts, val, onChange) => h('select', { class: 'input', onchange: (e) => onChange(e.target.value) },
  opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(val) }, t)));
const checkEl = (label, checked, onChange, disabled = false) => h('label', { class: 'chk' },
  h('input', { type: 'checkbox', checked, disabled, onchange: (e) => onChange(e.target.checked) }), h('span', {}, label));
const card = (title, ...body) => h('div', { class: 'set-card' }, h('div', { class: 'set-card__head' }, title), h('div', { class: 'bs-card--text' }, ...body));

export function createBatchView(actions) {
  const addFilesBtn = h('button', { class: 'btn', type: 'button', onclick: actions.onPickFiles }, icon('plus', 'ic--sm'), 'Add PDFs…');
  const addOpenBtn = h('button', { class: 'btn', type: 'button', onclick: actions.onAddOpen }, 'Add Open PDFs');
  const clearBtn = h('button', { class: 'btn', type: 'button', onclick: actions.onClearInputs }, 'Clear');
  const dropZone = h('div', {
    class: 'batch-dropzone',
    ondragover: (e) => { e.preventDefault(); dropZone.classList.add('is-over'); },
    ondragleave: () => dropZone.classList.remove('is-over'),
    ondrop: (e) => {
      e.preventDefault();
      dropZone.classList.remove('is-over');
      if (!dropZone.classList.contains('is-disabled') && e.dataTransfer?.files?.length) {
        actions.onDropFiles(e.dataTransfer.files);
      }
    },
  }, icon('files', 'ic--sm'), h('span', {}, 'Drop PDF files here, or use Add PDFs…'));
  const skippedNote = h('p', { class: 'hint note note--warn', hidden: true });
  const inputList = h('div', { class: 'dlg-list batch-inputs' });

  const opSelect = selectEl(BATCH_OPS.map((o) => [o.id, o.label]), 'compress', actions.onOpChange);
  const settingsHost = h('div', { class: 'bs-batch__grid' });

  const folderLabel = h('span', { class: 'file__name' }, 'Choose when starting…');
  const pickFolderBtn = h('button', { class: 'btn', type: 'button', onclick: actions.onPickFolder }, icon('folder-open', 'ic--sm'), 'Choose Folder…');
  const suffixInput = h('input', { class: 'input', type: 'text', placeholder: 'compressed', oninput: (e) => actions.onSuffixChange(e.target.value) });
  const namingPreview = h('p', { class: 'hint' });
  const concurrencySelect = selectEl([['1', '1 (Sequential)'], ['2', '2 parallel'], ['3', '3 parallel'], ['4', '4 parallel']], '1', (v) => actions.onConcurrencyChange(Number(v)));
  const preserveCheck = checkEl('Keep original files untouched (always writes new collision-safe copies)', true, () => {}, true);

  const summaryBar = h('div', { class: 'batch-summary' });
  const queueList = h('div', { class: 'dlg-list batch-queue' });
  const queueSection = card('Processing Queue', summaryBar, queueList);
  queueSection.hidden = true;

  const errorBanner = h('p', { class: 'hint note note--warn', hidden: true });

  const startBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: actions.onStart }, 'Start Batch');
  const cancelAllBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: actions.onCancelAll }, 'Cancel All');
  const openFolderBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: actions.onRevealOutput }, icon('folder-open', 'ic--sm'), 'Open Output Folder');
  const resetBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: actions.onReset }, 'New Batch');
  const foot = h('div', { class: 'bs-batch__foot' }, h('p', { class: 'hint' }, 'Originals are never modified.'), openFolderBtn, resetBtn, cancelAllBtn, startBtn);

  const root = h('div', { class: 'bs-batch' },
    card('1. Input PDFs', h('div', { class: 'batch-actions' }, addFilesBtn, addOpenBtn, clearBtn), dropZone, skippedNote, inputList),
    card('2. Operation & Settings', field('Operation', opSelect), settingsHost),
    card('3. Output & Naming',
      h('div', { class: 'bs-batch__grid' },
        h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Output Folder'), h('div', { class: 'file' }, pickFolderBtn, folderLabel)),
        field('Concurrency', concurrencySelect)),
      field('Output Filename Suffix', suffixInput),
      namingPreview,
      preserveCheck),
    errorBanner,
    queueSection,
    foot);

  function renderInputs(items, locked) {
    addFilesBtn.disabled = locked;
    addOpenBtn.disabled = locked;
    clearBtn.disabled = locked || !items.length;
    dropZone.classList.toggle('is-disabled', locked);
    if (!items.length) {
      inputList.replaceChildren(h('p', { class: 'hint dlg-list__empty' }, 'No PDFs selected. Add files, drop PDFs above, or add open documents.'));
      return;
    }
    inputList.replaceChildren(...items.map((it) => h('div', { class: 'list__row batch-input-row' },
      icon('file-text', 'ic--sm'),
      h('span', { class: 'list__main' }, it.name),
      it.size != null && h('span', { class: 'list__meta' }, formatBytes(it.size)),
      h('button', {
        class: 'icon-btn', type: 'button', disabled: locked, title: `Remove ${it.name}`, 'aria-label': `Remove ${it.name}`,
        onclick: () => actions.onRemoveInput(it.id),
      }, icon('x', 'ic--sm')))));
  }

  function renderQueue(items, summary, onCancelItem) {
    queueSection.hidden = !items.length;
    if (!items.length) return;
    summaryBar.replaceChildren(
      h('span', { class: 'batch-stat' }, `Total: ${summary.total}`),
      h('span', { class: 'batch-stat' }, `Queued: ${summary.queued}`),
      h('span', { class: 'batch-stat' }, `Running: ${summary.running}`),
      h('span', { class: 'batch-stat is-succeeded' }, `Done: ${summary.succeeded}`),
      summary.failed > 0 && h('span', { class: 'batch-stat is-failed' }, `Failed: ${summary.failed}`),
      summary.cancelled > 0 && h('span', { class: 'batch-stat is-cancelled' }, `Cancelled: ${summary.cancelled}`),
    );
    queueList.replaceChildren(...items.map((it) => {
      const meta = STATUS_META[it.status] ?? STATUS_META.queued;
      const pct = Math.round((it.fraction ?? 0) * 100);
      const canCancel = it.status === 'queued' || it.status === 'running';
      const detailText = it.error ? `${it.error.code}: ${it.error.message}`
        : it.output ? `Saved ${it.output.name} (${formatBytes(it.output.size)})` : it.stage;
      const warnText = it.warnings?.length ? it.warnings.join(' · ') : '';
      return h('div', { class: `batch-qrow ${meta.cls}` },
        h('div', { class: 'batch-qrow__top' },
          icon(meta.ic, 'ic--sm'),
          h('span', { class: 'list__main' }, it.name),
          h('span', { class: `batch-badge ${meta.cls}` }, it.status === 'running' ? `${meta.label} ${pct}%` : meta.label),
          canCancel && h('button', {
            class: 'btn batch-qrow__cancel', type: 'button', onclick: () => onCancelItem(it.itemId),
          }, 'Cancel')),
        it.status === 'running' && h('div', { class: 'batch-progress' }, h('div', { class: 'batch-progress__bar', style: `width: ${pct}%` })),
        detailText && h('p', { class: `hint batch-qrow__detail${it.error ? ' is-failed' : ''}` }, detailText),
        warnText && h('p', { class: 'hint batch-qrow__warn' }, warnText),
      );
    }));
  }

  return {
    root, opSelect, settingsHost, suffixInput, concurrencySelect,
    setSkipped(skipped) {
      if (!skipped?.length) { skippedNote.hidden = true; return; }
      skippedNote.textContent = `Skipped ${skipped.length} file(s): ${skipped.map((s) => `${s.name} (${s.error})`).join(', ')}`;
      skippedNote.hidden = false;
    },
    setError(msg) { errorBanner.textContent = msg || ''; errorBanner.hidden = !msg; },
    setFolderLabel(label) { folderLabel.textContent = label || 'Choose when starting…'; },
    setNamingPreview(sampleName, suffix) {
      const stem = (sampleName || 'document.pdf').replace(/\.pdf$/i, '') || 'document';
      const s = (suffix || 'processed').trim() || 'processed';
      namingPreview.textContent = `Output pattern: ${stem}-${s}.pdf (auto-numbered if file exists)`;
    },
    renderInputs,
    renderQueue,
    setControlsState({ locked, canStart, isRunning, hasBatch, hasOutput }) {
      opSelect.disabled = locked;
      pickFolderBtn.disabled = locked;
      suffixInput.disabled = locked;
      concurrencySelect.disabled = locked;
      startBtn.disabled = locked || !canStart;
      startBtn.hidden = hasBatch;
      cancelAllBtn.hidden = !isRunning;
      cancelAllBtn.disabled = !isRunning;
      openFolderBtn.hidden = !hasOutput;
      resetBtn.hidden = !hasBatch || isRunning;
    },
  };
}
