// Ribbon overflow, like Word's narrow ribbon: when the groups no longer fit, the right-most ones collapse into one button (group icon + chevron).
// The button opens the group's own controls in a popover, so every command, state and shortcut keeps working. The left-most groups stay expanded longest.
import { h, on } from '../core/dom.js';
import { icon } from '../ui/icons.js';

const triggers = new WeakMap(); // group -> its collapsed-state button
let open = null; // { grp, body, trigger, pop, off }

export function closeGroupPopover() {
  if (!open) return;
  const { grp, body, trigger, pop, off } = open;
  open = null;
  off();
  grp.prepend(body); // the controls go home, in front of the label
  pop.remove();
  trigger.setAttribute('aria-expanded', 'false');
}

function openGroupPopover(grp, trigger) {
  const body = grp.querySelector('.rgroup__body');
  const name = grp.getAttribute('aria-label');
  const pop = h('div', { class: 'rpop', role: 'group', 'aria-label': name }, body);
  document.body.append(pop);
  const at = grp.getBoundingClientRect();
  pop.style.top = `${at.bottom - 1}px`;
  pop.style.left = `${Math.max(4, Math.min(at.left, innerWidth - pop.offsetWidth - 4))}px`;
  trigger.setAttribute('aria-expanded', 'true');
  const offs = [
    on(document, 'pointerdown', (e) => { if (!pop.contains(e.target) && !trigger.contains(e.target) && !e.target.closest?.('.cpick, .dlg')) closeGroupPopover(); }, true), // colour popover and dialogs opened from here are part of it
    on(document, 'keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeGroupPopover(); trigger.focus(); } }, true),
    on(window, 'blur', closeGroupPopover),
    // A labelled command is done once clicked; icon-only formatting buttons, swatches and menus stay open so several can be used in a row.
    on(pop, 'click', (e) => { const b = e.target.closest('.rbtn'); if (b && !b.matches('.rbtn--ico, .rmore, .rtext__swatch')) closeGroupPopover(); }),
  ];
  open = { grp, body, trigger, pop, off: () => offs.forEach((f) => f()) };
  body.querySelector('button:not(:disabled), select:not(:disabled), input:not(:disabled)')?.focus({ preventScroll: true });
}

function collapse(grp) {
  if (!triggers.has(grp)) {
    const name = grp.getAttribute('aria-label');
    const first = grp.querySelector('.rgroup__body .ic');
    const ic = first ? first.cloneNode(true) : icon('palette'); // groups with no icon of their own (colours) get a neutral one
    ic.setAttribute('class', 'ic ic--lg');
    const trigger = h('button', { class: 'rbtn rbtn--lg rgroup__more', type: 'button', title: name, 'aria-label': name, 'aria-haspopup': 'true', 'aria-expanded': 'false',
      onclick: () => (open?.grp === grp ? closeGroupPopover() : (closeGroupPopover(), grp.classList.contains('is-disabled') || openGroupPopover(grp, trigger))) }, ic, icon('chevron-down', 'ic--sm'));
    grp.insertBefore(trigger, grp.querySelector('.rgroup__label'));
    triggers.set(grp, trigger);
  }
  grp.classList.add('is-collapsed');
}

/** Expands every group of the attached panel, then collapses from the right until the panel fits. */
export function fitRibbon(panel) {
  closeGroupPopover();
  const groups = [...panel.querySelectorAll(':scope > .rgroup')];
  for (const g of groups) g.classList.remove('is-collapsed');
  for (let i = groups.length - 1; i >= 0 && panel.scrollWidth > panel.clientWidth; i--) collapse(groups[i]); // shortcut: right-to-left, no per-group priority; add one if a tab needs a group to outlast its neighbours
}
