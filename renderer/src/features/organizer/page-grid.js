// Organizer page grid: one cell per page of the document, with selection, keyboard focus and a reading-page marker.
// Thumbnails come from the Reader's lazy renderer (features/reader/thumbnails.js): a placeholder button per page, a canvas only near the view,
// at most 40 kept. Selection state lives in selection-model.js; this file maps clicks and keys onto it and paints the result.
// Reordering: cells never change identity (cell n is always source page n); only their DOM order and label change. Drag and drop, Alt+arrows
// and the header buttons all report intent through onMove / onNudge; the staged sequence itself is owned by the caller (app/organizer.js).
// Nothing here touches the PDF.
// shortcut: each mounted grid owns its thumbnail canvases (no cache shared with the left panel); share one if both views drawn together get slow.
import { clamp, h, on } from '../../core/dom.js';
import { mountThumbnails } from '../reader/thumbnails.js';
import { identity, moveBlock } from './reorder-model.js';

const NUDGE = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }; // with Alt: move the page(s) earlier or later

// Sample tab (no PDF): template pages in the same markup as the real thumbnails, so the rest of this file does not care.
function mountSample(host, pages, samplePage) {
  host.replaceChildren(h('div', { class: 'thumbs' }, Array.from({ length: pages }, (_, i) =>
    h('button', { class: 'thumb', type: 'button', dataset: { page: i + 1 }, 'aria-label': `Page ${i + 1}` },
      h('span', { class: 'thumb__page' }, samplePage(i + 1)), h('span', { class: 'thumb__num' }, i + 1)))));
  return () => host.replaceChildren();
}

/**
 * Fills `host` with the grid; `scroller` is the element that scrolls it. `order` is the staged sequence or null.
 * onMove(pages, gap): pages were dropped in gap `gap` of the shown order. onNudge(pages, step): Alt+arrow asked to move them one place.
 * Returns { setCurrent(page), setOrder(order|null), stop() }.
 */
export function mountPageGrid(host, { pdf, pages, scroller, selection, samplePage, open, current = 0, order = null, onMove, onNudge }) {
  const stopCells = pdf ? mountThumbnails(host, { pdf, pages, go: () => {}, scroller }) : mountSample(host, pages, samplePage); // clicks are handled below
  const list = host.firstElementChild;
  const cells = [...list.children]; // cells[n - 1] is page n
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', 'true');
  list.setAttribute('aria-label', 'Pages');
  for (const c of cells) { c.setAttribute('role', 'option'); c.setAttribute('aria-selected', 'false'); c.tabIndex = -1; c.draggable = true; }

  let painted = new Set(), now = 0, at = 0; // painted selection, reading page, cell that holds the tab stop
  let seq = identity(cells.length), staged = null; // seq[i] = source page shown at position i + 1; staged = the order object last applied
  let drag = null, grabbed = 0, gap = null; // pages being dragged (source numbers, in shown order); the one under the pointer; gap they would land in

  const mark = (n, yes) => { cells[n - 1].classList.toggle('is-selected', yes); cells[n - 1].setAttribute('aria-selected', String(yes)); };
  const paint = () => {
    const sel = selection.pages();
    for (const n of painted) if (!selection.has(n)) mark(n, false);
    for (const n of sel) if (!painted.has(n)) mark(n, true);
    painted = new Set(sel);
  };

  const setCurrent = (n) => {
    if (n === now) return;
    cells[now - 1]?.classList.remove('is-current');
    cells[now - 1]?.removeAttribute('aria-current');
    now = n;
    cells[n - 1]?.classList.add('is-current');
    cells[n - 1]?.setAttribute('aria-current', 'page');
  };

  // Roving tab stop: Tab enters the grid once (on the reading page) and arrows move inside it, instead of tabbing through every page.
  const rove = (n) => { if (cells[at - 1]) cells[at - 1].tabIndex = -1; at = n; cells[n - 1].tabIndex = 0; };
  const focus = (n) => { const t = clamp(n, 1, cells.length); rove(t); cells[t - 1].focus(); return t; };
  const goTo = (p) => focus(seq[clamp(p, 0, seq.length - 1)]); // p: position in the shown order, not a page number
  const cols = () => { const top = cells[seq[0] - 1].offsetTop, i = seq.findIndex((n) => cells[n - 1].offsetTop !== top); return i < 0 ? seq.length : i; };
  const pageOf = (e) => +e.target.closest?.('.thumb')?.dataset.page || 0;
  const group = (n) => (selection.has(n) ? seq.filter(selection.has) : [n]); // a selected page moves with the whole selection, any other page alone

  // Drag preview: cells keep their DOM place and are only shifted (CSS `translate`) to the slot they would take,
  // so the slots under the pointer stay put and the preview cannot flicker.
  const centre = (c) => c.offsetLeft + c.offsetWidth / 2;
  const slide = (next) => {
    const slots = seq.map((n) => [centre(cells[n - 1]), cells[n - 1].offsetTop]);
    const from = new Map(seq.map((n, i) => [n, i]));
    next.forEach((n, i) => {
      const [x, y] = slots[i], [x0, y0] = slots[from.get(n)];
      cells[n - 1].style.translate = x === x0 && y === y0 ? '' : `${x - x0}px ${y - y0}px`;
    });
  };
  const settle = () => { gap = null; for (const c of cells) c.style.translate = ''; };
  const endDrag = () => { for (const n of drag ?? []) cells[n - 1].classList.remove('is-dragging'); drag = null; settle(); };

  // Shown order: re-append the cells (their canvases and observers stay as they are), relabel, and keep focus on the same cell.
  const setOrder = (next) => {
    if (next === staged) return;
    staged = next;
    seq = next ?? identity(cells.length);
    const held = cells.includes(document.activeElement) ? document.activeElement : null;
    list.append(...seq.map((n) => cells[n - 1]));
    seq.forEach((n, i) => {
      const moved = n !== i + 1, c = cells[n - 1];
      c.classList.toggle('is-moved', moved);
      c.querySelector('.thumb__num').textContent = moved ? `${i + 1} (was ${n})` : i + 1;
      c.setAttribute('aria-label', moved ? `Page ${i + 1}, originally page ${n}` : `Page ${n}`);
    });
    host.classList.remove('is-sorting'); // the cells are already in their new places: drop the shifts without animating
    settle();
    held?.focus({ preventScroll: true });
    (held ?? cells[(seq.find(selection.has) ?? 0) - 1])?.scrollIntoView({ block: 'nearest' }); // a button move keeps the selection in sight
  };

  const offs = [
    // detail 0 is a keyboard "click" (Space): it toggles like Ctrl+click, because a plain click would replace the selection
    on(list, 'click', (e) => {
      const n = pageOf(e);
      if (!n) return;
      selection.click(n, { toggle: e.ctrlKey || e.metaKey || e.detail === 0, range: e.shiftKey });
      rove(n);
    }),
    on(list, 'dblclick', (e) => { const n = pageOf(e); if (n) open(n); }),
    on(list, 'keydown', (e) => {
      const n = pageOf(e);
      if (!n) return;
      if (e.altKey && NUDGE[e.key]) { e.preventDefault(); onNudge(group(n), NUDGE[e.key]); return; }
      const p = seq.indexOf(n);
      const to = { ArrowRight: p + 1, ArrowLeft: p - 1, ArrowDown: p + cols(), ArrowUp: p - cols(), Home: 0, End: seq.length - 1 }[e.key];
      if (to !== undefined) { // arrows move focus only; with Shift they also extend the range from the anchor
        e.preventDefault();
        const t = goTo(to);
        if (e.shiftKey) {
          if (!selection.size) selection.click(n);
          selection.click(t, { range: true, toggle: e.ctrlKey || e.metaKey });
        }
      } else if (e.key === 'Enter') { e.preventDefault(); open(n); } // the native Enter click is cancelled so it does not toggle
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); selection.all(); }
      else if (e.key === 'Escape') selection.clear();
    }),
    selection.subscribe(paint),

    // Drag and drop. Native drag starts only after the pointer travels a few pixels, so a click or double-click never drags;
    // a modifier click (select / range) is refused outright. Drops that did not start here (files from the desktop) are left alone.
    on(list, 'dragstart', (e) => {
      const n = pageOf(e);
      if (!n || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) { e.preventDefault(); return; }
      drag = group(n);
      grabbed = n;
      host.classList.add('is-sorting');
      for (const m of drag) cells[m - 1].classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-opal-pages', String(drag.length)); // a private type, so a drop on a text field inserts nothing
    }),
    on(list, 'dragover', (e) => {
      if (!drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      // The slot nearest the pointer (measured without the shifts); the grabbed page lands there.
      const box = host.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
      let slot = 0, best = Infinity;
      seq.forEach((n, i) => {
        const c = cells[n - 1], dist = Math.hypot(centre(c) - x, c.offsetTop + c.offsetHeight / 2 - y);
        if (dist < best) { best = dist; slot = i; }
      });
      const rest = seq.filter((n) => !drag.includes(n));
      const at = clamp(slot - drag.indexOf(grabbed), 0, rest.length);
      const to = at < rest.length ? seq.indexOf(rest[at]) : seq.length;
      if (to === gap) return;
      gap = to;
      slide(moveBlock(seq, drag, to));
    }),
    on(list, 'dragleave', (e) => { if (drag && !list.contains(e.relatedTarget)) settle(); }),
    on(list, 'drop', (e) => {
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      const moving = drag, to = gap;
      host.classList.remove('is-sorting');
      endDrag();
      if (to !== null) onMove(moving, to);
    }),
    on(list, 'dragend', endDrag),
  ];

  setCurrent(current);
  setOrder(order);
  rove(clamp(current || 1, 1, cells.length));
  paint();
  queueMicrotask(() => cells[at - 1].scrollIntoView({ block: 'center' })); // after the view is shown, so the reading page is in sight

  return { setCurrent, setOrder, setActive(next) { stopCells.setActive?.(next); }, stop() { offs.forEach((off) => off()); endDrag(); stopCells(); } };
}
