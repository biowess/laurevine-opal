// Local, offline per-document search. Text comes from PDF.js getTextContent (never OCR) and is indexed in memory, one string per
// page, so a match never spans pages. The index is built on first use and dropped when the document closes.
// app/reader.js calls mountSearch({ docs, activeDoc, goPage, reveal }), so this module imports nothing from app/.
import { bus, status } from '../../core/bus.js';
import { h, on, qs } from '../../core/dom.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { icon } from '../../ui/icons.js';
import { TEXT_OPTIONS, clearHighlight, highlight, textRange } from './text-layer.js';

const MAX_MATCHES = 10000; // shortcut: collection stops here and the count shows "10000+"; upgrade by paging results
const entries = new Map(); // doc id -> { state: building|ready|none|error, pages, done, query, q, matches, byPage, cur, reveal, dead }

// ---------- Index ----------
// Page text for searching: NFKC + lower case per code point (so the query folds the same way), whitespace runs collapsed to one
// space, a space after each line end. item[i]/off[i] give the text item and UTF-16 offset that folded character came from.
export function buildText(items) {
  const out = [], item = [], off = [];
  let gap = true; // true at the start and after a space: collapses runs and drops leading space
  const put = (f, i, o) => {
    if (f === ' ' && gap) return;
    gap = f === ' ';
    out.push(f);
    for (let k = 0; k < f.length; k++) { item.push(i); off.push(o); }
  };
  items.forEach((it, i) => {
    let o = 0;
    for (const ch of it.str) { put(/\s/u.test(ch) ? ' ' : ch.normalize('NFKC').toLowerCase(), i, o); o += ch.length; }
    if (it.hasEOL) put(' ', i, it.str.length);
  });
  return { text: out.join(''), item: Int32Array.from(item), off: Int32Array.from(off) };
}

const fold = (query) => buildText([{ str: query }]).text.trim();

function findAll(pages, q) {
  const out = [];
  for (let p = 0; p < pages.length && out.length < MAX_MATCHES; p++) {
    const { text } = pages[p];
    for (let i = text.indexOf(q); i >= 0 && out.length < MAX_MATCHES; i = text.indexOf(q, i + q.length)) out.push({ page: p + 1, start: i, end: i + q.length });
  }
  return out;
}

async function index(id, e) {
  try {
    const pdf = await loadPdf(id); // the already open document: this never starts a second load
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent(TEXT_OPTIONS);
      page.cleanup();
      if (e.dead) return;
      e.pages.push(buildText(items.filter((it) => typeof it.str === 'string'))); // same items as the text layer's spans
      e.done = n;
      if (n % 10 === 0) refresh();
    }
    e.state = e.pages.some((p) => p.text) ? 'ready' : 'none'; // image-only PDF: there is nothing to search and no OCR
    run(e);
  } catch {
    if (!e.dead) { e.state = 'error'; refresh(); }
  }
}

// ---------- Controller ----------
let ctx, bar, input, count, first, prev, next, last, open = false, shownId = null;

const current = () => {
  const d = ctx.activeDoc();
  return d && !d.sample ? entries.get(d.id) ?? null : null;
};

// Applies the query to a ready index and jumps to the first match at or after the current page.
function run(e) {
  e.q = fold(e.query);
  e.matches = e.state === 'ready' && e.q ? findAll(e.pages, e.q) : [];
  e.byPage = new Map();
  e.matches.forEach((m, i) => e.byPage.set(m.page, [...(e.byPage.get(m.page) ?? []), i]));
  if (e !== current()) return;
  const at = e.matches.findIndex((m) => m.page >= ctx.activeDoc().page);
  if (e.matches.length) go(e, at < 0 ? 0 : at);
  else { e.cur = -1; paint(); refresh(); }
}

function go(e, i) {
  e.cur = i;
  e.reveal = true; // scroll to it as soon as its page has a text layer
  ctx.goPage(e.matches[i].page);
  paint();
  refresh();
}

const step = (dir) => {
  const e = current(), n = e?.matches.length;
  if (n) go(e, (e.cur + dir + n) % n);
};
const edge = (toLast) => { // first or last match of the whole document
  const e = current(), n = e?.matches.length;
  if (n) go(e, toLast ? n - 1 : 0);
};

// Paints every match on the rendered pages; the current one stands out. Pages without a text layer yet are painted on 'page:text'.
function paint() {
  const e = current();
  const hasFind = Boolean(open && e?.matches.length);
  qs('#canvas')?.classList.toggle('has-find', hasFind);
  if (!hasFind) return clearHighlight();
  const all = [], now = [];
  for (const el of document.querySelectorAll('.pages .page--pdf')) {
    const n = +el.dataset.page, layer = el.querySelector('.page__text'), p = e.pages[n - 1];
    for (const i of e.byPage.get(n) ?? []) {
      const { start: a, end } = e.matches[i], z = end - 1;
      const r = layer && textRange(layer, p.item[a], p.off[a], p.item[z], p.off[z]);
      if (!r) continue;
      all.push(r);
      if (i === e.cur) now.push(r);
    }
  }
  highlight(all, now);
  if (e.reveal && now.length) { e.reveal = false; ctx.reveal(now[0].startContainer.parentElement); }
}

function message(d, e) {
  if (!d) return 'No document is open.';
  if (d.sample) return 'Search works on PDF documents.';
  if (!e) return d.loadState === 'error' ? 'This document could not be opened.' : 'The document is still opening.';
  if (e.state === 'building') return `Indexing page ${e.done} of ${d.pages}…`;
  if (e.state === 'none') return 'No searchable text. This looks like a scanned or image-only PDF, and OCR is not available.';
  if (e.state === 'error') return 'The text of this document could not be read.';
  if (!e.q) return '';
  if (!e.matches.length) return 'No results';
  const total = e.matches.length >= MAX_MATCHES ? `${MAX_MATCHES}+` : e.matches.length;
  return `${e.cur + 1} of ${total} · page ${e.matches[e.cur].page}`;
}

function refresh() {
  if (!open) return;
  const e = current();
  count.textContent = message(ctx.activeDoc(), e);
  first.disabled = prev.disabled = next.disabled = last.disabled = !e?.matches.length;
}

// Brings the bar in line with the active document: starts its index when it is ready, restores its query, repaints.
function sync() {
  if (!open) return;
  const d = ctx.activeDoc();
  if (d && !d.sample && d.loadState === 'ready' && !entries.has(d.id)) {
    const e = { state: 'building', pages: [], done: 0, query: '', q: '', matches: [], byPage: new Map(), cur: -1, reveal: false, dead: false };
    entries.set(d.id, e);
    index(d.id, e);
  }
  if (shownId !== d?.id) { shownId = d?.id ?? null; input.value = current()?.query ?? ''; }
  paint();
  refresh();
}

// `query` (the context menu's selected text) fills the box and searches through the normal typing path; anything else opens the bar as before.
export function openSearch(query) {
  if (!ctx.activeDoc()) return status('Open a PDF to search it');
  open = true;
  bar.inert = false;
  bar.classList.add('is-on');
  sync();
  input.focus({ preventScroll: true }); // the bar is still sliding in: scrolling it into view would shift the whole app
  input.select();
  if (typeof query === 'string' && query) { input.value = query; input.dispatchEvent(new Event('input')); }
}

function close() {
  open = false;
  bar.inert = true;
  bar.classList.remove('is-on');
  qs('#canvas')?.classList.remove('has-find');
  clearHighlight();
}

export function mountSearch(context) {
  ctx = context;
  const btn = (label, ic, run) => h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick: run }, icon(ic));
  input = h('input', { class: 'input find__input', type: 'text', placeholder: 'Find in document', 'aria-label': 'Find in document', spellcheck: 'false' });
  count = h('span', { class: 'find__count', role: 'status' });
  first = btn('First match', 'chevrons-up', () => edge(false));
  prev = btn('Previous match (Shift+Enter)', 'chevron-up', () => step(-1));
  next = btn('Next match (Enter)', 'chevron-down', () => step(1));
  last = btn('Last match', 'chevrons-down', () => edge(true));
  bar = h('div', { class: 'find', role: 'search', inert: true }, input, count, first, prev, next, last, btn('Close search (Esc)', 'x', close));
  qs('#workspace').append(bar);

  on(input, 'input', () => {
    const e = current();
    if (!e) return;
    e.query = input.value;
    if (e.state === 'ready') run(e); // while indexing, the query runs when the index finishes
    else refresh();
  });
  on(input, 'keydown', (ev) => {
    if (ev.key === 'Enter') step(ev.shiftKey ? -1 : 1);
    else if (ev.key === 'Escape') close();
    else return;
    ev.preventDefault();
  });

  let lastKey = '';
  ctx.docs.subscribe(() => { // act only when the active document or its load state changes, not on every scroll
    const d = ctx.activeDoc(), k = `${d?.id}|${d?.loadState}`;
    if (k === lastKey) return;
    lastKey = k;
    sync();
  });
  bus.on('page:text', ({ docId }) => docId === ctx.activeDoc()?.id && paint());
  bus.on('page:released', () => queueMicrotask(paint)); // the layer is cleared right after this event
  bus.on('doc:closed', (id) => {
    const e = entries.get(id);
    if (!e) return;
    e.dead = true; // stops a running index and lets the pages be collected
    entries.delete(id);
    sync();
  });
}
