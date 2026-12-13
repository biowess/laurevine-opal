// Renderer Print workflow: Backstage two-column Print pane with live PDF.js preview,
// isolated offscreen PNG rendering, and printing via main's print-service.js.
import { LIMITS } from '../../../../shared/contracts.js';
import { bus, status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { activeDoc, detail } from '../../app/docs.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { documents } from '../../services/ipc.js';
import { icon } from '../../ui/icons.js';
import { parsePageRange } from '../organizer/import-pages.js';

const PRINT_SCALE = 200 / 72; // ~200 DPI print rasterization
const MAX_PRINT_PIXELS = 4096 * 4096;
const printing = new Set();
let cachedPrinters = null;
const getPrinters = () => (cachedPrinters ??= documents.printers().catch((err) => { cachedPrinters = null; throw err; }));

function resolvePages(values, doc) {
  if (values.range === 'current') return [clamp(doc.page, 1, doc.pages)];
  if (values.range === 'custom') return parsePageRange(values.custom, doc.pages);
  return Array.from({ length: doc.pages }, (_, i) => i + 1);
}

async function renderPagePng(pdf, pageNumber) {
  const page = await pdf.getPage(pageNumber);
  const canvas = h('canvas');
  let task = null;
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(PRINT_SCALE, Math.sqrt(MAX_PRINT_PIXELS / Math.max(1, base.width * base.height)));
    const vp = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    task = page.render({ canvas, viewport: vp });
    await task.promise;
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode print page'))), 'image/png');
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { page: pageNumber, width: base.width, height: base.height, bytes };
  } finally {
    task?.cancel();
    canvas.width = canvas.height = 0;
    canvas.remove();
    page.cleanup();
  }
}

async function executePrint(doc, values, onProgress) {
  if (printing.has(doc.id)) {
    status(`${doc.name} is already being prepared for printing`);
    return;
  }
  const targetPages = resolvePages(values, doc);
  if (!targetPages || !targetPages.length) {
    onProgress?.('Enter a valid page range to print.');
    return;
  }
  if (targetPages.length > LIMITS.MAX_PRINT_PAGES) {
    onProgress?.(`Print jobs are limited to ${LIMITS.MAX_PRINT_PAGES} pages at a time.`);
    return;
  }

  const copies = clamp(Math.round(Number(values.copies) || 1), 1, LIMITS.MAX_PRINT_COPIES);
  const orientation = values.orientation || 'automatic';
  const color = values.color === 'gray' ? 'gray' : 'color';
  const printer = values.printer || '__system__';

  printing.add(doc.id);
  try {
    const pdf = await loadPdf(doc.id);
    const rendered = [];
    let totalBytes = 0;

    for (let i = 0; i < targetPages.length; i++) {
      const msg = `Preparing page ${i + 1} of ${targetPages.length}…`;
      onProgress?.(msg);
      status(msg);
      const item = await renderPagePng(pdf, targetPages[i]);
      totalBytes += item.bytes.byteLength;
      if (totalBytes > LIMITS.MAX_PRINT_TOTAL_BYTES) {
        const errMsg = 'Rendered pages exceed the maximum print job size. Print a smaller range.';
        onProgress?.(errMsg);
        status(errMsg);
        return;
      }
      rendered.push(item);
    }

    const waitMsg = printer === '__pdf__' ? 'Choosing destination for PDF…' : 'Opening system print dialog…';
    onProgress?.(waitMsg);
    status(waitMsg);
    const res = await documents.print(doc.id, { pages: rendered, copies, orientation, color, printer });
    if (res.canceled) {
      onProgress?.('Print canceled');
      status('Print canceled');
      return;
    }
    const doneMsg = res.mode === 'pdf'
      ? `Saved print PDF as ${res.name} (${res.pageCount} page${res.pageCount === 1 ? '' : 's'})`
      : `Sent ${res.pageCount} page${res.pageCount === 1 ? '' : 's'} to printer`;
    onProgress?.(doneMsg);
    status(doneMsg);
  } catch (err) {
    const failMsg = `Could not print ${doc.name}: ${detail(err)}`;
    onProgress?.(failMsg);
    status(failMsg);
  } finally {
    printing.delete(doc.id);
  }
}

export function mountPrintPane(host, doc) {
  if (!doc) {
    host.replaceChildren(h('p', { class: 'hint' }, 'Open a PDF document to print.'));
    return () => {};
  }
  if (doc.sample) {
    host.replaceChildren(h('p', { class: 'hint' }, 'Sample documents cannot be printed.'));
    return () => {};
  }
  if (doc.loadState !== 'ready') {
    host.replaceChildren(h('p', { class: 'hint' }, doc.loadState === 'error' ? 'This document could not be opened.' : 'Opening the document…'));
    return () => {};
  }

  const state = { printer: '__system__', range: 'all', custom: '', copies: 1, orientation: 'automatic', color: 'color' };
  let disposed = false;
  let previewTask = null;

  const printerSel = h('select', { class: 'input', onchange: (e) => { state.printer = e.target.value; } },
    h('option', { value: '__system__' }, 'System default'),
    h('option', { value: '__pdf__' }, 'Save as PDF'));

  const rangeSel = h('select', { class: 'input', onchange: (e) => { state.range = e.target.value; sync(); } },
    h('option', { value: 'all' }, `All pages (1–${doc.pages})`),
    h('option', { value: 'current' }, `Current page (${doc.page})`),
    h('option', { value: 'custom' }, 'Page range'));

  const customInp = h('input', {
    class: 'input', type: 'text', placeholder: `e.g. 1-3, 5 (1–${doc.pages})`,
    oninput: (e) => { state.custom = e.target.value; sync(); },
  });
  const customField = h('label', { class: 'field', hidden: true }, h('span', { class: 'field__label' }, 'Page range'), customInp);

  const copiesInp = h('input', {
    class: 'input', type: 'number', min: 1, max: LIMITS.MAX_PRINT_COPIES, value: '1',
    oninput: (e) => { state.copies = e.target.value; syncValidity(); },
  });

  const orientSel = h('select', { class: 'input', onchange: (e) => { state.orientation = e.target.value; renderPreview(); } },
    h('option', { value: 'automatic' }, 'Automatic'),
    h('option', { value: 'portrait' }, 'Portrait'),
    h('option', { value: 'landscape' }, 'Landscape'));

  const colorSeg = h('div', { class: 'seg', role: 'radiogroup' },
    ...[['color', 'Color'], ['gray', 'Grayscale']].map(([v, label]) => h('button', {
      type: 'button', class: 'seg__btn', role: 'radio', 'aria-checked': String(v === state.color),
      onclick: () => {
        state.color = v;
        for (const btn of colorSeg.children) btn.setAttribute('aria-checked', String(btn === colorSeg.children[v === 'color' ? 0 : 1]));
        sheet.classList.toggle('is-gray', v === 'gray');
      },
    }, label)));

  const statusText = h('p', { class: 'hint' }, 'Pages are rendered from the active PDF at print scale.');
  const printBtn = h('button', {
    class: 'btn btn--primary btn--icon', type: 'button',
    onclick: () => executePrint(doc, state, (msg) => { if (!disposed) statusText.textContent = msg; }),
  }, icon('printer', 'ic--sm'), 'Print');

  const previewCanvas = h('canvas');
  const sheet = h('div', { class: 'bs-print__sheet' }, previewCanvas);
  const previewMeta = h('div', { class: 'bs-print__meta' }, 'Loading preview…');

  const form = h('div', { class: 'bs-print__form' },
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Printer'), printerSel),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Pages'), rangeSel),
    customField,
    h('div', { class: 'bs-batch__grid' },
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Copies'), copiesInp),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Orientation'), orientSel)),
    h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Color'), colorSeg),
    h('div', { class: 'bs-actions' }, printBtn),
    statusText);

  const preview = h('div', { class: 'bs-print__preview' }, sheet, previewMeta);
  host.replaceChildren(h('div', { class: 'bs-print' }, form, preview));

  function syncValidity() {
    const copies = Number(state.copies);
    const pages = resolvePages(state, doc);
    const valid = Number.isInteger(copies) && copies >= 1 && copies <= LIMITS.MAX_PRINT_COPIES
      && Boolean(pages && pages.length > 0 && pages.length <= LIMITS.MAX_PRINT_PAGES);
    printBtn.disabled = !valid;
    return pages;
  }

  async function renderPreview() {
    const pages = syncValidity();
    const target = pages?.[0] || clamp(doc.page, 1, doc.pages);
    previewMeta.textContent = pages?.length
      ? `Previewing page ${target} of ${doc.pages} · ${pages.length} page${pages.length === 1 ? '' : 's'} selected`
      : 'Enter a valid page range';
    try {
      const pdf = await loadPdf(doc.id);
      if (disposed) return;
      const page = await pdf.getPage(target);
      if (disposed) { page.cleanup(); return; }
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(1.4, 380 / Math.max(1, base.width));
      const rot = state.orientation === 'landscape' && base.height > base.width ? 90
        : state.orientation === 'portrait' && base.width > base.height ? 90 : 0;
      const vp = page.getViewport({ scale, rotation: (page.rotate + rot) % 360 });
      previewTask?.cancel();
      previewCanvas.width = Math.max(1, Math.floor(vp.width));
      previewCanvas.height = Math.max(1, Math.floor(vp.height));
      previewTask = page.render({ canvas: previewCanvas, viewport: vp });
      await previewTask.promise;
      page.cleanup();
    } catch { /* canceled or unavailable */ }
  }

  function sync() {
    customField.hidden = state.range !== 'custom';
    renderPreview();
  }

  getPrinters().then(({ printers = [] }) => {
    if (disposed) return;
    printerSel.replaceChildren(
      h('option', { value: '__system__' }, 'System default'),
      ...printers.map((p) => h('option', { value: p.name }, p.isDefault ? `${p.displayName} (Default)` : p.displayName)),
      h('option', { value: '__pdf__' }, 'Save as PDF'),
    );
    printerSel.value = state.printer;
  }).catch(() => {});

  sync();
  return () => {
    disposed = true;
    previewTask?.cancel();
    previewCanvas.width = previewCanvas.height = 0;
  };
}

/** Routes legacy Print callers into the Backstage Print pane. */
export function openPrintDialog() {
  const doc = activeDoc();
  if (!doc) return;
  bus.emit('backstage:open', 'print');
}
