// One themed tooltip for every [title]. While an element is hovered or keyboard-focused its title (and its ancestors')
// is held off the DOM so the native bubble never shows, then put back. Top layer: covers menus, pickers and dialogs.
import { clamp, h } from '../core/dom.js';

const DELAY = 750; // the pointer must rest this long
const GAP = 6;
const HINT = /^(.+) \(((?:Ctrl|Alt|Shift|Enter|Esc|F\d|⌘|⌥|⌃|⇧)[^()]*)\)$/s; // "Save (Ctrl+S)" -> label + key

export function mountTooltips() {
  const tip = h('div', { class: 'tip', popover: 'manual', 'aria-hidden': 'true' });
  document.body.append(tip);
  const held = new Map(); // element -> its title
  let owner = null;
  let aria = null; // attribute standing in for the title on the owner, for assistive tech
  let timer = 0; // non-zero while a tooltip is pending or open

  const hide = () => {
    clearTimeout(timer);
    timer = 0;
    if (tip.matches(':popover-open')) tip.hidePopover();
  };

  const show = () => {
    const text = held.get(owner)?.trim();
    if (!text) return hide();
    const [, label, key] = HINT.exec(text) ?? [null, text];
    tip.replaceChildren(h('span', {}, label), ...(key ? [h('kbd', { class: 'tip__key' }, key)] : []));
    if (!tip.matches(':popover-open')) tip.showPopover();
    const r = owner.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: ht } = tip;
    const below = r.bottom + GAP;
    const top = below + ht > innerHeight - GAP ? r.top - ht - GAP : below;
    tip.style.left = `${clamp(r.left + (r.width - w) / 2, GAP, innerWidth - w - GAP)}px`;
    tip.style.top = `${clamp(top, GAP, innerHeight - ht - GAP)}px`;
  };

  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(show, DELAY);
  };

  const strip = (el) => {
    held.set(el, el.getAttribute('title'));
    el.removeAttribute('title');
  };

  // Code may set a new title while it is held (theme toggle, maximize), or re-render the element away.
  const watch = new MutationObserver(() => {
    if (!owner.isConnected) return release();
    for (const el of held.keys()) {
      if (!el.hasAttribute('title')) continue;
      strip(el);
      if (el !== owner) continue;
      if (aria) owner.setAttribute(aria, held.get(el));
      if (tip.matches(':popover-open')) show();
    }
  });

  function release() {
    if (!owner) return;
    watch.disconnect();
    hide();
    if (aria) owner.removeAttribute(aria);
    for (const [el, title] of held) if (!el.hasAttribute('title')) el.setAttribute('title', title);
    held.clear();
    owner = aria = null;
  }

  const enter = (target) => {
    const near = target.closest?.('[title]');
    if (owner?.contains(target) && (!near || owner.contains(near))) return;
    release();
    owner = target.closest?.('[title]') ?? null;
    if (!owner) return;
    for (let el = owner; el; el = el.parentElement) if (el.hasAttribute('title')) strip(el);
    const name = !owner.hasAttribute('aria-label') && !owner.textContent.trim() ? 'aria-label' : 'aria-description';
    if (held.get(owner) && !owner.hasAttribute(name)) owner.setAttribute((aria = name), held.get(owner));
    watch.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ['title'] });
    wait();
  };

  const listen = (type, fn) => document.addEventListener(type, fn, true);
  listen('pointerover', (e) => { if (e.pointerType !== 'touch' && !e.buttons) enter(e.target); });
  listen('pointermove', () => { if (timer && !tip.matches(':popover-open')) wait(); });
  listen('pointerout', (e) => { if (!e.relatedTarget) release(); });
  listen('focusin', (e) => { if (e.target.matches('button:focus-visible, [role="button"]:focus-visible')) enter(e.target); });
  listen('focusout', (e) => { if (e.target === owner) release(); });
  listen('pointerdown', hide);
  listen('keydown', hide);
  listen('scroll', hide);
  addEventListener('blur', release);
}
