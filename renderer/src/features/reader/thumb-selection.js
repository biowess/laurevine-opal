// Page selection in the Thumbnails panel (left sidebar). The selection model is the Organizer's (app/organizer.js keeps one per document),
// so both views show the same pages. A plain click only reads that page (and drops the selection, keeping it as the Shift anchor);
// Ctrl/Cmd+click toggles one page; Shift+click selects from the anchor; Up/Down/Home/End move the focus (with Shift they extend the
// selection); Space toggles; Enter reads the page; Ctrl/Cmd+A selects every page; Esc clears; Delete asks to delete the selection;
// right-click, the Menu key or Shift+F10 open the page menu (an unselected page is selected first). Nothing here touches the PDF.
// options: { selection, go(n), current(): the reading page, onMenu(x, y, restore), onDelete() }. Returns the cleanup function.
import { clamp, on } from '../../core/dom.js';

export function bindThumbSelection(list, { selection, go, current, onMenu, onDelete }) {
  const cells = [...list.children]; // cells[n - 1] is page n
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', 'true');
  for (const c of cells) { c.setAttribute('role', 'option'); c.setAttribute('aria-selected', 'false'); c.tabIndex = -1; }

  // Roving tab stop: Tab enters the list once and the arrows move inside it, instead of tabbing through every page.
  let at = 0, painted = new Set();
  const rove = (n) => { if (cells[at - 1]) cells[at - 1].tabIndex = -1; at = n; cells[n - 1].tabIndex = 0; };
  const focus = (n) => { const t = clamp(n, 1, cells.length); rove(t); cells[t - 1].focus(); return t; };
  const pageOf = (e) => { const n = +e.target.closest?.('.thumb')?.dataset.page || 0; return n <= cells.length ? n : 0; };

  const mark = (n, yes) => { cells[n - 1].classList.toggle('is-selected', yes); cells[n - 1].setAttribute('aria-selected', String(yes)); };
  const paint = () => {
    const now = selection.pages();
    for (const n of painted) if (!selection.has(n)) mark(n, false);
    for (const n of now) if (!painted.has(n)) mark(n, true);
    painted = new Set(now);
    list.setAttribute('aria-label', now.length ? `Pages, ${now.length} selected` : 'Pages');
  };

  const offs = [
    // detail 0 is a keyboard "click" (Space): it toggles like Ctrl+click, because a plain click would replace the selection
    on(list, 'click', (e) => {
      const n = pageOf(e);
      if (!n) return;
      const toggle = e.ctrlKey || e.metaKey || e.detail === 0, range = e.shiftKey;
      rove(n);
      if (!toggle && !range) { selection.reset(n); go(n); return; }
      if (range && !selection.size) selection.reset(current()); // nothing selected yet: the range starts at the reading page
      selection.click(n, { toggle, range });
    }),
    on(list, 'contextmenu', (e) => {
      const n = pageOf(e);
      if (!n) return;
      e.preventDefault();
      if (!selection.has(n)) selection.click(n);
      rove(n);
      const box = cells[n - 1].getBoundingClientRect(), keyboard = !e.clientX && !e.clientY; // the Menu key reports no pointer position
      onMenu(keyboard ? box.left + box.width / 2 : e.clientX, keyboard ? box.top + box.height / 2 : e.clientY, () => cells[n - 1].focus({ preventScroll: true }));
    }),
    on(list, 'keydown', (e) => {
      const n = pageOf(e);
      if (!n) return;
      const mod = e.ctrlKey || e.metaKey;
      const to = { ArrowDown: n + 1, ArrowUp: n - 1, Home: 1, End: cells.length }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        const t = focus(to);
        if (e.shiftKey) {
          if (!selection.size) selection.click(n);
          selection.click(t, { range: true, toggle: mod });
        }
      } else if (e.key === 'Enter') { e.preventDefault(); go(n); } // the native Enter click is cancelled so it does not toggle
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selection.all(); }
      else if (e.key === 'Escape' && selection.size) { e.preventDefault(); selection.clear(); }
      else if (e.key === 'Delete') {
        e.preventDefault();
        if (!selection.size) selection.click(n); // nothing selected: the focused page
        onDelete();
      }
    }),
    selection.subscribe(paint),
  ];

  rove(clamp(current(), 1, cells.length));
  paint();
  return () => offs.forEach((off) => off());
}
