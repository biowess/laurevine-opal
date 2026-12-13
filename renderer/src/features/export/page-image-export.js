// Renderer feature for File > Export > Export pages as images.
// Each range card (export-range-card.js) has its own format/DPI/quality; a later range overrides earlier ones per page.
// Renders selected pages sequentially from PDF.js at the requested DPI/scale (one page in memory at a time),
// encodes via canvas.toBlob (PNG or JPEG with explicit JPEG quality), and saves via main's bounded IPC.
import { RenderingCancelledException } from '../../../vendor/pdfjs/build/pdf.mjs';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc, detail } from '../../app/docs.js';
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { renderPageAtScale } from '../../pdf/page-renderer.js';
import { loadErrorText, loadPdf } from '../../pdf/pdf-engine.js';
import { documents } from '../../services/ipc.js';
import { icon } from '../../ui/icons.js';
import { formatRanges } from '../organizer/import-pages.js';
import { createRangeCard } from './export-range-card.js';

const INVALID_PREFIX_RE = /[\\/\u0000-\u001f\u007f]/;

function defaultPrefix(name) {
  const stem = String(name ?? 'document').replace(/\.pdf$/i, '').replace(/[\\/\u0000-\u001f\u007f<>:"|?*]+/g, '_').trim();
  return `${stem || 'document'}-page`;
}

function formatImageName(prefix, pageNum, padWidth, format) {
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  return `${prefix}-${String(pageNum).padStart(padWidth, '0')}.${ext}`;
}

async function canvasToBytes(canvas, format, quality) {
  const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(`Could not encode ${format.toUpperCase()} image`))), mime, format === 'jpeg' ? quality : undefined);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Opens the Export Pages as Images dialog for the active PDF document. preset { pages } (the Thumbnails menu) fills the first range card. */
export function openImageExportDialog(doc = activeDoc(), preset = null) {
  if (!doc) return;
  if (doc.sample) { status('Sample documents cannot be exported as images.'); return; }
  if (doc.loadState !== 'ready') { status('Open a valid PDF document first.'); return; }

  const state = { prefix: defaultPrefix(doc.name), dir: null, message: '', running: false, abort: null };
  const padWidth = Math.max(2, String(doc.pages).length);
  const cards = [];

  const cardList = h('div', { class: 'ie-cards' });
  const addBtn = h('button', { class: 'btn', type: 'button', onclick: () => addCard() }, icon('plus', 'ic--sm'), 'Add range');

  const prefixInput = h('input', { class: 'input', type: 'text', value: state.prefix, maxlength: 120, oninput: (e) => { state.prefix = e.target.value; edited(); } });
  const exampleText = h('p', { class: 'hint ie-example' });
  const folderLabel = h('span', { class: 'file__name' }, 'No folder chosen');
  const folderBtn = h('button', { class: 'btn', type: 'button', onclick: () => pickFolder() }, icon('folder-open', 'ic--sm'), 'Choose folder…');

  const progressBar = h('div', { class: 'batch-progress__bar', style: 'width: 0%' });
  const progressWrap = h('div', { class: 'batch-progress', hidden: true }, progressBar);
  const statusText = h('p', { class: 'hint', role: 'status' });
  const errorList = h('div', { class: 'dlg-list', hidden: true });

  const exportBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: () => runExport() }, icon('download', 'ic--sm'), 'Export Images');
  const cancelBtn = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => { state.abort?.abort(); } }, 'Cancel Export');

  const ui = h('div', { class: 'ie' },
    cardList,
    h('div', { class: 'ie-add' }, addBtn, h('p', { class: 'hint' }, 'A later range overrides earlier ones for the same page.')),
    h('div', { class: 'ie-output' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Filename prefix'), prefixInput),
      exampleText,
      h('div', { class: 'field', role: 'group', 'aria-label': 'Destination folder' },
        h('span', { class: 'field__label' }, 'Destination folder'),
        h('div', { class: 'file' }, folderBtn, folderLabel))),
    errorList,
  );

  function addCard(seed) {
    const last = cards.at(-1);
    const card = createRangeCard(doc, seed ?? (last && { ...last.data, mode: 'custom', range: '' }), {
      onChange: edited,
      onRemove: () => {
        cards.splice(cards.indexOf(card), 1);
        card.el.remove();
        edited();
        addBtn.focus(); // the focused button is gone; keep focus inside the dialog
      },
    });
    cards.push(card);
    cardList.append(card.el);
    edited();
    if (last) card.focus();
  }

  // Page -> settings of the last range that selects it.
  function plan() {
    const ranges = cards.map((card) => ({ card, pages: card.pages(), dpi: card.dpi() }));
    const byPage = new Map();
    for (const { card, pages, dpi } of ranges) for (const n of pages ?? []) byPage.set(n, { ...card.data, dpi, card });
    return { ranges, valid: ranges.every((r) => r.pages && r.dpi), jobs: [...byPage].sort((a, b) => a[0] - b[0]) };
  }

  function validPrefix() {
    const p = state.prefix.trim();
    return p.length > 0 && p.length <= 120 && !INVALID_PREFIX_RE.test(p) ? p : null;
  }

  async function pickFolder() {
    try {
      const res = await documents.pickExportDir(doc.id);
      if (!res.canceled) {
        state.dir = { dirId: res.dirId, name: res.name };
        folderLabel.textContent = res.name;
        folderLabel.title = res.name;
        edited();
      }
      return res;
    } catch (err) {
      state.message = `Could not select folder: ${detail(err)}`;
      sync();
      return { canceled: true };
    }
  }

  function edited() {
    state.message = '';
    sync();
  }

  function sync() {
    const { ranges, valid, jobs } = plan();
    const owners = new Map(jobs);
    ranges.forEach(({ card, pages }, i) => card.paint({
      number: i + 1,
      removable: cards.length > 1,
      count: pages ? pages.length : null,
      overridden: pages ? pages.filter((n) => owners.get(n).card !== card).length : 0,
    }));

    const prefix = validPrefix();
    const [first] = jobs;
    exampleText.textContent = !prefix
      ? 'Enter a prefix without / or \\ characters.'
      : first ? `Example: ${formatImageName(prefix, first[0], padWidth, first[1].format)}` : '';
    statusText.textContent = state.message || (valid ? `${jobs.length} image${jobs.length === 1 ? '' : 's'} to export` : 'Check the page ranges and DPI.');

    const busy = state.running;
    for (const el of ui.querySelectorAll('button, input, select')) el.disabled = busy;
    exportBtn.disabled = busy || !valid || !prefix;
    exportBtn.hidden = busy;
    cancelBtn.hidden = !busy;
  }

  async function runExport() {
    const { valid, jobs } = plan();
    const prefix = validPrefix();
    if (!valid || !prefix || state.running) return;
    if (!state.dir) {
      const picked = await pickFolder();
      if (picked.canceled || !state.dir) return;
    }

    state.running = true;
    state.abort = new AbortController();
    const { signal } = state.abort;
    errorList.hidden = true;
    errorList.replaceChildren();
    progressWrap.hidden = false;
    progressBar.style.width = '0%';
    state.message = 'Preparing PDF…';
    sync();
    cancelBtn.focus();

    const succeeded = [];
    const failed = [];
    let clampedCount = 0;

    try {
      const pdf = await loadPdf(doc.id);

      for (let i = 0; i < jobs.length; i++) {
        if (signal.aborted) break;
        const [pageNum, { format, dpi, quality }] = jobs[i];
        statusText.textContent = `Exporting page ${i + 1} of ${jobs.length} (PDF page ${pageNum})…`;
        progressBar.style.width = `${Math.round((i / jobs.length) * 100)}%`;

        try {
          const background = format === 'jpeg' ? '#ffffff' : null;
          const { canvas, clamped } = await renderPageAtScale(pdf, pageNum, { scale: dpi / 72, background, signal });
          let bytes;
          try {
            if (clamped) clampedCount++;
            bytes = await canvasToBytes(canvas, format, quality / 100);
          } finally {
            canvas.width = canvas.height = 0;
            canvas.remove();
          }
          if (signal.aborted) break;
          const fileName = formatImageName(prefix, pageNum, padWidth, format);
          const saved = await documents.saveExportedImage(doc.id, { dirId: state.dir.dirId, fileName, format, bytes });
          succeeded.push(saved.name);
        } catch (err) {
          if (err instanceof RenderingCancelledException || signal.aborted) break;
          failed.push({ page: pageNum, reason: detail(err) });
        }
      }

      progressBar.style.width = `${Math.round(((succeeded.length + failed.length) / jobs.length) * 100)}%`;
      const parts = [];
      if (signal.aborted) {
        parts.push(`Export canceled. ${succeeded.length} completed image(s) saved in "${state.dir.name}" (no partial files left).`);
      } else if (failed.length === 0) {
        parts.push(`Exported ${succeeded.length} image(s) to "${state.dir.name}".`);
      } else {
        parts.push(`Exported ${succeeded.length} image(s) to "${state.dir.name}"; ${failed.length} page(s) failed.`);
      }
      if (clampedCount > 0) parts.push(`${clampedCount} page(s) exceeded 4096 × 4096 px and were clamped.`);
      state.message = parts.join(' ');
      status(parts[0]);

      if (failed.length > 0) {
        errorList.hidden = false;
        errorList.replaceChildren(...failed.map((f) => h('div', { class: 'list__row' },
          h('span', { class: 'list__main' }, `Page ${f.page}`),
          h('span', { class: 'list__meta' }, f.reason))));
      }
    } catch (err) {
      state.message = loadErrorText(err);
      status(state.message);
    } finally {
      state.running = false;
      state.abort = null;
      progressWrap.hidden = true;
      sync();
      if (!exportBtn.disabled) exportBtn.focus();
      if (!errorList.hidden) errorList.scrollIntoView({ block: 'nearest' });
    }
  }

  addCard(Array.isArray(preset?.pages) && preset.pages.length ? { mode: 'custom', range: formatRanges(preset.pages) } : undefined);
  showDialog({
    title: 'Export Pages as Images',
    icon: 'image',
    ok: null,
    cls: 'dlg--ie',
    fields: () => [
      F.node(() => ui),
      F.note('Exports standalone raster images for each selected page. The original PDF is never modified and no OCR is performed.'),
    ],
    onClose: () => { state.abort?.abort(); },
  });

  // ok: null keeps the dialog open while exporting, so status and Export join the footer next to Close.
  const foot = ui.closest('.dlg').querySelector('.dlg__foot');
  foot.querySelector('.btn--primary').classList.remove('btn--primary');
  foot.prepend(statusText);
  foot.append(cancelBtn, exportBtn);
  foot.before(progressWrap);
}
