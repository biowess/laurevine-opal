// Reader "Select All" and the selection's mirror in the thumbnails.
// Only pages near the viewport have a text layer, so a DOM selection can never hold the whole document. Select All therefore selects
// every child of the page container with one live Range: text layers PDF.js builds later (scrolling) fall inside it and are selected
// as they appear. Copy reads the full text from PDF.js instead of the DOM (documentText). Bus 'reader:selection' publishes
// { docId, from, to, marks } once per frame for a partial selection (Select All is not mirrored): pages from..to hold it; `marks` maps
// the first and last page (the only partly selected ones) to line boxes [x, y, w, h] as fractions of the page; thumbnails.js paints it.
import { bus } from '../../core/bus.js';
import { on } from '../../core/dom.js';
import { loadPdf } from '../../pdf/pdf-engine.js';

const BATCH = 8; // pages read in parallel when copying the whole document
const MAX_MARKS = 400; // line boxes kept per edge page
let ctx = null, allPages = null, last = null, raf = 0; // allPages: the page container Select All was applied to, until the next click

const pageNo = (node) => +(node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.page--pdf')?.dataset.page || 0;

/** Id of the active document while its whole text is selected, else null. */
export function allSelectedId() {
  const d = ctx?.activeDoc(), sel = getSelection();
  return d && !d.sample && allPages && allPages === ctx.getPages() && sel.rangeCount && !sel.isCollapsed ? d.id : null;
}

export function selectAllText() {
  const pages = ctx?.getPages();
  if (!pages?.firstChild) return false;
  getSelection().selectAllChildren(pages);
  allPages = pages;
  return true;
}

/** Plain text of every page, read from PDF.js (never from the DOM, which only holds rendered pages). */
export async function documentText(docId) {
  const pdf = await loadPdf(docId);
  const read = async (n) => {
    const page = await pdf.getPage(n);
    try { return (await page.getTextContent()).items.map((it) => (typeof it.str === 'string' ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''); }
    finally { page.cleanup(); }
  };
  const out = [];
  for (let n = 1; n <= pdf.numPages; n += BATCH) {
    out.push(...await Promise.all(Array.from({ length: Math.min(BATCH, pdf.numPages - n + 1) }, (_, i) => read(n + i))));
  }
  return out.join('\n\n').trim();
}

// Consecutive client rects on one line become one box.
function lines(rects, box) {
  const out = [];
  for (const r of rects) {
    if (!r.width || !r.height) continue;
    const p = out[out.length - 1];
    if (p && Math.abs(r.top - p.top) < 2 && Math.abs(r.height - p.h) < 3 && r.left <= p.right + 3) p.right = Math.max(p.right, r.right);
    else if (out.length < MAX_MARKS) out.push({ top: r.top, h: r.height, left: r.left, right: r.right });
  }
  return out.map((p) => [(p.left - box.left) / box.width, (p.top - box.top) / box.height, (p.right - p.left) / box.width, p.h / box.height]);
}

function compute() {
  const d = ctx.activeDoc(), pages = ctx.getPages(), sel = getSelection();
  const state = { docId: d?.id, from: 0, to: 0, marks: new Map() };
  if (!d || d.sample || !pages || !sel.rangeCount || sel.isCollapsed) return state;
  const r = sel.getRangeAt(0);
  if (!pages.contains(r.commonAncestorContainer)) return state;
  if (allSelectedId()) return state; // every page: nothing worth marking in the thumbnails
  state.from = pageNo(r.startContainer) || 1;
  state.to = pageNo(r.endContainer) || d.pages;
  for (const n of new Set([state.from, state.to])) {
    const el = pages.querySelector(`[data-page="${n}"]`), layer = el?.querySelector('.page__text');
    if (!layer) continue; // not rendered: its thumbnail is tinted whole
    const part = r.cloneRange();
    if (n !== state.from) part.setStart(layer, 0);
    if (n !== state.to) part.setEnd(layer, layer.childNodes.length);
    state.marks.set(n, lines(part.getClientRects(), el.getBoundingClientRect()));
  }
  return state;
}

function publish() {
  raf = 0;
  const next = compute();
  if (!next.from && !last?.from) return; // still nothing selected
  last = next;
  bus.emit('reader:selection', next);
}

export const selectionState = () => last;

// ctx: { canvas, activeDoc, getPages, copy }
export function mountSelectAll(c) {
  ctx = c;
  on(document, 'selectionchange', () => { raf ||= requestAnimationFrame(publish); });
  on(c.canvas, 'pointerdown', (e) => { if (e.button === 0) allPages = null; }); // a click starts a new selection
  on(c.canvas, 'copy', (e) => { if (allSelectedId()) { e.preventDefault(); c.copy(); } }); // the native copy would only hold the rendered pages
}
