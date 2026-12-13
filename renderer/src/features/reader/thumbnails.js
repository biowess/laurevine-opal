// Lazy page thumbnails for the left panel. One placeholder button per page; a thumbnail is rendered (public PDF.js
// page.render, one at a time) only when its button is near the panel's visible area. At most MAX_CACHED canvases are kept:
// the least recently seen ones outside the view are released (canvas zeroed and removed, page.cleanup()). Clicking a
// thumbnail calls go(page); the panel marks the current page. Never owns the PDFDocumentProxy (pdf-engine.js does).
import { bus } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { selectionState } from './select-all.js';

const W = 132, MAX_H = 260; // CSS px box a thumbnail is fitted into; matches .thumb__page--pdf in reader.css
const MAX_CACHED = 40;
const MARGIN = '300px 0px'; // prefetch a little beyond the visible area

// `scroller` is the element that scrolls the panel (the intersection root). Fills `host`; returns a cleanup function.
export function mountThumbnails(host, { pdf, pages, go, scroller, docId }) {
  const cells = new Map(); // page -> { n, box, canvas, task, run, failed, marks }
  const shown = new Set(); // pages inside the prefetch window
  const cached = new Set(); // pages that hold a canvas, least recently used first
  const pending = new Set(); // deduplicated pages waiting to render
  let busy = false, dead = false, active = true;

  const fit = (w, ht) => { const k = Math.min(W / w, MAX_H / ht); return [w * k, ht * k, k]; };
  const resize = (el, w, ht) => { const [bw, bh] = fit(w, ht); el.style.setProperty('--tw', `${bw}px`); el.style.setProperty('--th', `${bh}px`); };

  function release(c) {
    c.run++; // invalidates a draw that is still awaiting
    c.task?.cancel();
    c.task = null;
    if (c.canvas) { c.canvas.width = c.canvas.height = 0; c.canvas.remove(); c.canvas = null; } // frees the pixel buffer now
  }

  function evict() {
    for (const n of cached) {
      if (cached.size <= MAX_CACHED) return;
      if (shown.has(n)) continue;
      release(cells.get(n));
      cached.delete(n);
    }
  }

  async function draw(c) {
    const run = ++c.run;
    let page = null, canvas = null;
    try {
      page = await pdf.getPage(c.n);
      if (dead || run !== c.run) return;
      const base = page.getViewport({ scale: 1 }); // honours the page's own /Rotate
      const [, , k] = fit(base.width, base.height);
      const vp = page.getViewport({ scale: k * (window.devicePixelRatio || 1) });
      canvas = h('canvas', { class: 'thumb__canvas', 'aria-hidden': 'true' });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      c.task = page.render({ canvas, viewport: vp });
      await c.task.promise;
      c.task = null;
      if (dead || run !== c.run) return;
      resize(c.box, base.width, base.height);
      c.box.append(canvas);
      c.canvas = canvas;
      canvas = null;
      cached.delete(c.n);
      cached.add(c.n);
      evict();
    } catch {
      if (!dead && run === c.run) { c.task = null; c.failed = true; c.box.dataset.state = 'error'; } // one bad page must not break the panel
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
      page?.cleanup();
    }
  }

  async function pump() {
    if (busy) return;
    busy = true;
    while (!dead && active && pending.size > 0) {
      let n;
      for (const x of pending) n = x; // LIFO: prioritize most recently scrolled-to thumbnails
      pending.delete(n);
      const c = cells.get(n);
      if (c && !c.canvas && !c.failed && shown.has(n)) await draw(c);
    }
    busy = false;
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const n = +e.target.dataset.page;
      if (!e.isIntersecting) { shown.delete(n); pending.delete(n); continue; }
      shown.add(n);
      if (active) {
        pending.add(n);
        if (cached.delete(n)) cached.add(n); // seen again: most recently used
      }
    }
    if (active) pump();
  }, { root: scroller, rootMargin: MARGIN });

  const list = h('div', { class: 'thumbs' }, Array.from({ length: pages }, (_, i) => {
    const n = i + 1;
    const box = h('span', { class: 'thumb__page thumb__page--pdf' });
    cells.set(n, { n, box, canvas: null, task: null, run: 0, failed: false });
    const btn = h('button', { class: 'thumb', type: 'button', dataset: { page: n }, 'aria-label': `Page ${n}`, onclick: () => go(n) }, box, h('span', { class: 'thumb__num' }, n));
    io.observe(btn);
    return btn;
  }));
  host.replaceChildren(list);

  // Reader text selection (select-all.js): pages a..b are tinted whole, except the first and last, which show line marks where the text is
  // selected. Page selection (thumb-selection.js) is separate: it is the `is-selected` class on the cells.
  let range = [0, 0];
  const setMarks = (c, m) => {
    if (!m) { c.marks?.remove(); c.marks = null; return; }
    c.marks ??= c.box.appendChild(h('span', { class: 'thumb__marks' }));
    c.marks.replaceChildren(...m.map(([x, y, w, ht]) => {
      const el = h('i', { class: 'thumb__mark' });
      el.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${ht * 100}%`;
      return el;
    }));
  };
  const paint = (s) => {
    const live = Boolean(s) && s.docId === docId && s.from > 0; // s is null until the Reader has published a text selection; the Organizer passes no docId, so null === undefined must not count as a match
    const [a, b] = live ? [s.from, s.to] : [0, 0], [pa, pb] = range;
    const apply = (n) => {
      const c = cells.get(n), m = a ? s.marks.get(n) : null;
      if (!c) return;
      c.box.classList.toggle('is-text-sel', n >= a && n <= b && !m);
      setMarks(c, m);
    };
    if (a === pa && b === pb) { if (a) { apply(a); apply(b); } } // same pages: only the edge marks can have moved
    else for (let n = Math.min(a || pa, pa || a); n <= Math.max(b, pb); n++) apply(n);
    range = [a, b];
  };
  const offSel = bus.on('reader:selection', paint);
  paint(selectionState());

  // Placeholders take page 1's proportions until their own page renders.
  pdf.getPage(1).then((p) => { const v = p.getViewport({ scale: 1 }); p.cleanup(); if (!dead) resize(list, v.width, v.height); }, () => {});

  const stop = () => {
    dead = true;
    active = false;
    offSel();
    io.disconnect();
    for (const c of cells.values()) release(c);
    cells.clear(); shown.clear(); cached.clear(); pending.clear();
    host.replaceChildren();
  };
  stop.setActive = (next) => {
    const want = Boolean(next);
    if (want === active || dead) return;
    active = want;
    if (!active) {
      pending.clear();
    } else {
      for (const n of shown) pending.add(n);
      pump();
    }
  };
  return stop;
}
