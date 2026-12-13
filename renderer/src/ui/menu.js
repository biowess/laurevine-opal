// Popup (context) menu: one at a time, placed at a point and kept inside the viewport. Used by the document tab strip and the Reader's text menu.
// Items: { label, icon, hint, swatch (CSS colour), disabled, run, items (a submenu) } or '|' for a separator.
// Dismissed by a click outside, Escape, Tab, window blur, resize or scrolling. Up/Down move, Right (or Enter) opens a submenu, Left closes it.
// Mouse-down inside the menu is cancelled, so the page's text selection and focus are not touched by clicking an item.
import { h, on } from '../core/dom.js';
import { fadeOutEl } from '../core/motion.js';
import { icon } from './icons.js';

let open = null; // { el, restore, off }

export function closeMenu() {
  if (!open) return;
  const { el, restore, off } = open;
  open = null;
  off();
  if (el.contains(document.activeElement)) document.activeElement.blur(); // inert blurs late: an item's action must not see focus in a leaving menu
  fadeOutEl(el, 140); // long enough to see the clicked item dip
  restore?.();
}

const rows = (menu) => [...menu.querySelectorAll(':scope > .tabmenu__item, :scope > .tabmenu__row > .tabmenu__item')].filter((b) => !b.disabled);

// Shows the submenu of `row` (a .tabmenu__row) and hides the others; `row` null hides them all.
function showSub(menu, row, focus) {
  for (const r of menu.querySelectorAll(':scope > .tabmenu__row')) {
    r.lastElementChild.hidden = r !== row;
    r.firstElementChild.setAttribute('aria-expanded', String(r === row));
  }
  const sub = row?.lastElementChild;
  if (!sub) return;
  sub.classList.remove('is-flip');
  sub.style.top = '';
  const at = row.getBoundingClientRect(); // offset sizes, not the submenu's rect: the rect is skewed by its entrance animation
  if (at.right + 2 + sub.offsetWidth > innerWidth) sub.classList.add('is-flip'); // no room on the right: open to the left
  const over = at.top + sub.offsetTop + sub.offsetHeight - innerHeight;
  if (over > 0) sub.style.top = `${sub.offsetTop - over - 4}px`;
  if (focus) rows(sub)[0]?.focus();
}

function build(list, name, sub) {
  const el = h('div', { class: sub ? 'tabmenu tabmenu--sub' : 'tabmenu', role: 'menu', 'aria-label': name, hidden: sub });
  for (const it of list) {
    if (it === '|') { el.append(h('div', { class: 'tabmenu__sep', role: 'separator' })); continue; }
    const lead = it.swatch ? h('i', { class: 'tabmenu__swatch', style: `background: ${it.swatch}` }) : it.icon ? icon(it.icon, 'ic--sm') : h('i', { class: 'tabmenu__swatch tabmenu__swatch--none' });
    const b = h('button', { class: 'tabmenu__item', type: 'button', role: 'menuitem', disabled: it.disabled, 'aria-haspopup': it.items && 'menu', 'aria-expanded': it.items && 'false',
      onclick: () => (it.items ? showSub(el, b.parentElement, true) : (closeMenu(), it.run?.())) },
    lead, h('span', { class: 'tabmenu__label' }, it.label), it.hint && h('kbd', { class: 'cmd-kbd' }, it.hint), it.items && icon('chevron-right', 'ic--sm tabmenu__more'));
    if (!it.items) { el.append(b); continue; }
    const row = h('div', { class: 'tabmenu__row', onmouseenter: () => !b.disabled && showSub(el, row) }, b, build(it.items, it.label, true));
    el.append(row);
  }
  el.addEventListener('mouseover', (e) => { if (e.target.closest('.tabmenu__item')?.parentElement === el) showSub(el, null); }); // hovering a plain item closes an open submenu
  return el;
}

/** Opens the menu at client point (x, y). `restore` runs once the menu closes (for example to return focus). */
export function openMenu({ x, y, label, items, restore }) {
  closeMenu();
  const el = build(items, label, false);
  document.body.append(el);
  el.style.left = `${Math.max(0, Math.min(x, innerWidth - el.offsetWidth))}px`; // CSSOM, so the style-src CSP is not involved
  el.style.top = `${Math.max(0, Math.min(y, innerHeight - el.offsetHeight))}px`;
  const offs = [
    on(document, 'pointerdown', (e) => { if (!el.contains(e.target)) closeMenu(); }, true),
    on(document, 'keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); } }, true),
    on(el, 'mousedown', (e) => e.preventDefault()),
    on(el, 'contextmenu', (e) => e.preventDefault()),
    on(window, 'blur', closeMenu), on(window, 'resize', closeMenu), on(window, 'scroll', closeMenu, true),
    on(el, 'keydown', (e) => {
      const here = document.activeElement?.closest('.tabmenu');
      const list = here ? rows(here) : [];
      const at = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus(); }
      else if (e.key === 'ArrowRight' && document.activeElement?.getAttribute('aria-haspopup')) { e.preventDefault(); showSub(el, document.activeElement.parentElement, true); }
      else if (e.key === 'ArrowLeft' && here?.classList.contains('tabmenu--sub')) { e.preventDefault(); const row = here.parentElement; showSub(row.parentElement, null); row.firstElementChild.focus(); }
      else if (e.key === 'Tab') { e.preventDefault(); closeMenu(); }
    }),
  ];
  open = { el, restore, off: () => offs.forEach((f) => f()) };
  rows(el)[0]?.focus({ preventScroll: true });
}
