// Organizer workspace: a page-thumbnail grid of the active document, with page selection and a staged page order.
// It never changes the PDF or the Reader's page, zoom and scroll (the Reader canvas stays mounted underneath).
// Reordering (drag and drop, Move earlier / later, Reset order) only changes `doc.staged`: a sequence of source page numbers that marks the tab
// dirty and is never written anywhere. The order of pages in the file stays as it was until a later task applies the staged order.
// Page selection belongs to the document (kept per tab) and is separate from the reading page and from the ribbon tab.
// Apply order and the ribbon's Delete / Duplicate / Rotate / Insert blank go through features/organizer/page-operations.js: a confirmation, then a NEW file
// from the page-operation service. The original file is never rewritten; the copy opens only after it was saved (Delete / Duplicate: in place of the original's tab), and then the staged order is dropped.
import { bus, status } from '../core/bus.js';
import { h } from '../core/dom.js';
import { mountPageGrid } from '../features/organizer/page-grid.js';
import { detectBlankPages } from '../features/organizer/blank-pages.js';
import { openCropDialog, rasterizeCrop } from '../features/organizer/crop-tool.js';
import { openImportPagesDialog } from '../features/organizer/import-pages.js';
import { identity, isIdentity, moveBlock, nudge, validOrder } from '../features/organizer/reorder-model.js';
import { runPageOperation } from '../features/organizer/page-operations.js';
import { createSelection } from '../features/organizer/selection-model.js';
import { loadPdf } from '../pdf/pdf-engine.js';
import { activeDoc, adopt, closeDoc, docs, moveDoc, patchDoc } from './docs.js';
import { annotationRepo, goPage, pageEl } from './reader.js';
import { mountView, showWorkspace, wsBtn, wsHead, workspace } from './workspace.js';

const selections = new Map(); // doc id -> selection, kept while the tab is open so leaving the view or switching tabs does not lose it
bus.on('doc:closed', (id) => {
  selections.delete(id);
  if (view?.id === id) { shown = null; release(); }
});
bus.on('cache:clear', () => {
  if (workspace.get().mode !== 'organizer') { shown = null; release(); }
});

// The staged order of a document by id: the array, or null when none is staged (or it no longer fits the page count).
const find = (id) => docs.get().items.find((d) => d.id === id);
const orderOf = (id) => { const d = find(id); return d && validOrder(d.staged?.order, d.pages) ? d.staged.order : null; };

export function selectionFor(d) {
  let s = selections.get(d.id);
  if (s?.count !== d.pages) selections.set(d.id, s = createSelection(d.pages, () => orderOf(d.id)));
  return s;
}
export const selectedPages = (id) => selections.get(id)?.pages() ?? [];

// Stage `order` (null or the original order = back to unstaged). Staging marks the tab dirty; resetting restores the dirty flag it had before.
function commit(id, order) {
  const d = find(id), next = order && !isIdentity(order) ? order : null;
  if (!d || next === orderOf(id)) return false;
  const wasDirty = d.staged?.wasDirty ?? d.dirty;
  patchDoc(next ? { staged: { order: next, wasDirty }, dirty: true } : { staged: null, dirty: wasDirty }, id); // shortcut: an annotation edit made while staged is not tracked, so a reset can clear the dot it set
  return true;
}

// Apply a move to the document's current sequence and stage the result; a move that changes nothing stays silent and leaves the tab as it was.
function stage(id, pages, move) {
  const d = find(id);
  if (d && commit(id, move(orderOf(id) ?? identity(d.pages)))) status(`Staged: moved ${pages.length} page${pages.length === 1 ? '' : 's'}. The PDF is not changed.`);
}

const open = (n) => { goPage(n); showWorkspace('reader'); }; // double-click or Enter: read that page, the one thing here that moves the reading page

let host, body, note, count, flag, btns; // btns: Select all, Invert selection, Clear selection, Move earlier, Move later, Reset order, Apply order
let view = null; // the grid on screen: { id, sel, grid, update, off, stop }
let shown = null; // key of what the view displays

function release() {
  view?.stop();
  view = null;
  count.textContent = flag.textContent = '';
  for (const b of btns) b.disabled = true;
}

function show(text) {
  note.textContent = text;
  note.hidden = !text;
  body.hidden = Boolean(text);
}

function build(d) {
  const v = view = { id: d.id, sel: null, grid: null, update: () => {}, stop() { v.off = true; } };
  const mount = (pdf) => {
    if (v.off) return;
    const sel = v.sel = selectionFor(d);
    const update = v.update = () => {
      const staged = Boolean(orderOf(d.id));
      count.textContent = `${sel.size} of ${sel.count} selected`;
      flag.textContent = staged ? 'Order staged, not saved' : '';
      btns[2].disabled = btns[3].disabled = btns[4].disabled = !sel.size;
      btns[5].disabled = btns[6].disabled = !staged;
      btns[7].disabled = d.sample || !sel.size;
      btns[8].disabled = d.sample;
    };
    const unsub = sel.subscribe(update);
    v.grid = mountPageGrid(host, {
      pdf, pages: d.pages, scroller: body, selection: sel, samplePage: (n) => pageEl(n, d), open, current: activeDoc()?.page, order: orderOf(d.id),
      onMove: (pages, gap) => stage(d.id, pages, (o) => moveBlock(o, pages, gap)),
      onNudge: (pages, step) => stage(d.id, pages, (o) => nudge(o, pages, step)),
    });
    v.stop = () => { v.off = true; unsub(); v.grid.stop(); };
    btns[0].disabled = btns[1].disabled = false;
    update();
  };
  if (d.sample) mount(null);
  else loadPdf(d.id).then(mount, () => { if (!v.off) show('This document could not be read.'); }); // loadPdf returns the proxy the Reader already opened
}

function sync() {
  if (workspace.get().mode !== 'organizer') { view?.grid?.setActive?.(false); return; } // pause observers while hidden instead of tearing down thumbnails
  const d = activeDoc();
  const key = `${d?.id}|${d?.loadState}|${d?.pages}`;
  if (key === shown) {
    view?.grid?.setActive?.(true);
    view?.grid?.setCurrent(d.page);
    view?.grid?.setOrder(orderOf(d.id));
    view?.update();
    return;
  } // the staged order may have changed (a move, or a reset)
  shown = key;
  release();
  const msg = !d ? 'Open a document to organize its pages.'
    : d.sample || d.loadState === 'ready' ? ''
      : d.loadState === 'error' ? 'This document could not be opened.' : 'Opening the document…';
  show(msg);
  if (d && !msg) build(d);
}

/** Ribbon Select all / Invert selection: opens the Organizer so the result is visible, then acts on this document's page selection. */
export async function selectPages(how) {
  const d = activeDoc();
  if (!d) return;
  if (!d.sample && d.loadState !== 'ready') { status('The document is still opening'); return; }
  await showWorkspace('organizer');
  selectionFor(d)[how]();
}

// Annotations of the original (zero-based pageIndex = source page - 1); null while they are not loaded. They are never remapped or copied.
const notesOf = (id, pages) => {
  if (!annotationRepo.has(id)) return null;
  const all = annotationRepo.list(id);
  return { total: all.length, affected: all.filter((a) => pages.includes(a.pageIndex + 1)).length };
};

async function finishOperation(d, order, res, op, pages) {
  if (!res) return; // the document, its tab and the staged order stay exactly as they were
  const copy = res.document;
  if (copy) adopt({ ...copy, pageCount: res.pageCount }); // the saved copy gets its own tab; the original file is untouched
  if (order) commit(d.id, null); // the staged order went into the copy
  if (copy && (op === 'delete' || op === 'duplicate')) { // these edit the document in hand, so the copy takes over its tab
    selectionFor(find(copy.id)).setPages(res.pageMap.flatMap((p, i) => (pages.includes(p.from) && !p.copy ? [i + 1] : []))); // surviving selected pages, at their new positions
    moveDoc(copy.id, docs.get().items.findIndex((x) => x.id === d.id));
    await closeDoc(d.id); // asks first if the original tab has unsaved changes
  }
  status(`Saved ${res.name} (${res.pageCount} page${res.pageCount === 1 ? '' : 's'}). ${d.name} is unchanged.`);
}

/** Ribbon Insert blank / Delete / Duplicate / Rotate, the Apply order button and the Thumbnails menu: acts on this document's page selection (and staged order), after a confirmation. */
export async function pageCommand(op, { direction, stay = false } = {}) {
  const d = activeDoc();
  if (!d) return;
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return; }
  if (d.loadState !== 'ready') { status('The document is still opening'); return; }
  // From the Reader with no page selected (in the Thumbnails panel or the Organizer), Delete / Duplicate mean the page being read.
  if (workspace.get().mode === 'reader' && (op === 'delete' || op === 'duplicate') && !selectionFor(d).size) selectionFor(d).setPages([d.page]);
  if (!stay) await showWorkspace('organizer'); // the Thumbnails panel's menu (stay) works on the selection without leaving the Reader
  const order = orderOf(d.id), pages = op === 'reorder' ? [] : selectionFor(d).pages();
  const res = await runPageOperation({ doc: d, op, pages, order, direction, notes: notesOf(d.id, pages) });
  await finishOperation(d, order, res, op, pages);
}

/** Organizer header & Ribbon Crop pages: opens the interactive crop dialog for the current selection and writes a new copy. */
export async function startCrop({ stay = false } = {}) { // also the click handler of buttons, which pass an event: stay stays false
  const d = activeDoc();
  if (!d) return;
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return; }
  if (d.loadState !== 'ready') { status('The document is still opening'); return; }
  if (!stay) await showWorkspace('organizer');
  const pages = selectionFor(d).pages();
  if (!pages.length) { status('Select the pages first.'); return; }
  let pdf;
  try { pdf = await loadPdf(d.id); } catch { status('This document could not be read.'); return; }
  const crop = await openCropDialog({ pdf, doc: d, pages });
  if (!crop) { status(`Crop pages cancelled; ${d.name} is unchanged`); return; }
  let rasters = null;
  if (crop.permanent) {
    try {
      rasters = await rasterizeCrop(pdf, crop.pages, crop.cropBoxes, (i) => status(`Preparing permanent crop: page ${i} of ${crop.pages.length}…`));
    } catch (err) {
      status(`Permanent crop failed: ${err.message}. ${d.name} is unchanged`);
      return;
    }
  }
  const order = orderOf(d.id);
  const res = await runPageOperation({ doc: d, op: 'crop', pages: crop.pages, order, cropBoxes: crop.cropBoxes, rasters, notes: notesOf(d.id, crop.pages), skipConfirm: true });
  finishOperation(d, order, res);
}

/** Organizer header & Ribbon From PDF: opens the cross-document page insertion dialog and writes a new copy. */
export async function startImportPages({ stay = false } = {}) {
  const d = activeDoc();
  if (!d) return;
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return; }
  if (d.loadState !== 'ready') { status('The document is still opening'); return; }
  if (!stay) await showWorkspace('organizer');
  const order = orderOf(d.id), pages = selectionFor(d).pages(), seq = order ?? identity(d.pages);
  const defaultInsertAt = pages.length === 1 ? seq.indexOf(pages[0]) + 1 : seq.length;
  const openDocs = docs.get().items.filter((x) => !x.sample && x.loadState === 'ready');
  const pick = await openImportPagesDialog({ targetDoc: d, targetOrder: order, defaultInsertAt, openDocs });
  if (!pick) { status(`Insert pages cancelled; ${d.name} is unchanged`); return; }
  try {
    const res = await runPageOperation({
      doc: d, op: 'insertPages', order, sourceId: pick.sourceId, sourcePages: pick.sourcePages,
      insertAt: pick.insertAt, sourceName: pick.sourceName, notes: notesOf(d.id, []), skipConfirm: true,
    });
    finishOperation(d, order, res);
  } finally {
    pick.cleanup();
  }
}

/** Ribbon Reorder: opens the Organizer, where pages are dragged or moved with the selection (Alt+arrows, Move earlier / later). Nothing is staged by this command itself. */
export async function startReorder() {
  const d = activeDoc();
  if (!d) return;
  if (!d.sample && d.loadState !== 'ready') { status('The document is still opening'); return; }
  await showWorkspace('organizer');
  status('Drag pages to reorder them, or select pages and use Move earlier / Move later (Alt+arrows). Changes stay staged until applied.');
}

/** Detects blank pages via PDF.js without mutating the file, selects them in Organizer, and reports in the status bar. */
export async function detectAndSelectBlankPages() {
  const d = activeDoc();
  if (!d) return;
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return; }
  if (d.loadState !== 'ready') { status('The document is still opening'); return; }
  await showWorkspace('organizer');
  status('Scanning pages for blank content…');
  let pdf;
  try { pdf = await loadPdf(d.id); } catch { status('This document could not be read.'); return; }
  try {
    const blank = await detectBlankPages(pdf);
    selectionFor(d).setPages(blank);
    if (!blank.length) { status(`No blank pages detected in ${d.name}.`); return; }
    const list = blank.length <= 12 ? blank.join(', ') : `${blank.slice(0, 12).join(', ')}, …`;
    status(`Detected ${blank.length} blank page${blank.length === 1 ? '' : 's'}: ${list}`);
  } catch (err) {
    console.error('[organizer] blank-page detection failed', err);
    status('Could not inspect pages for blank content.');
  }
}

export function mountOrganizer() {
  count = h('span', { class: 'wshead__meta', role: 'status' });
  flag = h('span', { class: 'wshead__meta wshead__meta--staged', role: 'status' }); // "Order staged, not saved" while a reorder is pending
  const nudgeSel = (step) => { const v = view; if (v?.sel?.size) stage(v.id, v.sel.pages(), (o) => nudge(o, v.sel.pages(), step)); };
  btns = [
    wsBtn('Select all', 'square-check-big', () => view?.sel?.all()),
    wsBtn('Invert selection', 'arrow-left-right', () => view?.sel?.invert()),
    wsBtn('Clear selection', 'x', () => view?.sel?.clear()),
    wsBtn('Move earlier', 'chevron-left', () => nudgeSel(-1)),
    wsBtn('Move later', 'chevron-right', () => nudgeSel(1)),
    wsBtn('Reset order', 'undo-2', () => { if (view && commit(view.id, null)) status('Page order reset to the original.'); }),
    wsBtn('Apply order', 'save', () => pageCommand('reorder')),
    wsBtn('Crop', 'crop', startCrop),
    wsBtn('From PDF', 'file-input', startImportPages),
  ];
  btns[3].title = 'Move the selected pages one place earlier (Alt+Left)';
  btns[4].title = 'Move the selected pages one place later (Alt+Right)';
  btns[5].title = 'Discard the staged order and return to the original page order';
  btns[6].title = 'Save the staged order as a new PDF copy; the original is not changed';
  btns[7].title = 'Crop the selected pages and save as a new PDF copy';
  btns[8].title = 'Insert pages from another PDF into a new copy';
  host = h('div', { class: 'org-grid' });
  body = h('div', { class: 'wsbody' }, host);
  note = h('p', { class: 'panel__empty', hidden: true });
  mountView('organizer', wsHead('Organize Pages', flag, count, ...btns), body, note);
  docs.subscribe(sync);
  workspace.subscribe(sync);
  sync();
}
