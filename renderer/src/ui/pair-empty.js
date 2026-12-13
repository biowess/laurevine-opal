// Empty state for the two-document workspaces (Research, Compare): one slot per document, filled once its PDF is open, plus the action that fills the next one.
import { h } from '../core/dom.js';
import { icon } from './icons.js';

/** slots: [{ badge: Node, role, doc: string | null, hint, onOpen? }]; an empty slot with onOpen is a button that opens a PDF. */
export function pairEmpty({ icon: ic, title, text, slots, action }) {
  const slot = (s) => {
    const filled = Boolean(s.doc);
    const paper = filled
      ? h('span', { class: 'pair__paper', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'))
      : h('span', { class: 'pair__paper pair__paper--empty', 'aria-hidden': 'true' }, icon('plus', 'ic--lg'));
    const body = [
      paper,
      h('span', { class: 'pair__meta' }, s.badge, h('span', { class: 'pair__role' }, s.role)),
      h('span', { class: 'pair__name', title: s.doc ?? '' }, filled ? s.doc : s.hint),
      filled && h('span', { class: 'pair__ready' }, icon('circle-check', 'ic--sm'), 'Ready'),
    ];
    if (!filled && s.onOpen) return h('button', { class: 'pair__slot is-open', type: 'button', onclick: s.onOpen }, body);
    return h('div', { class: `pair__slot${filled ? ' is-filled' : ''}` }, body);
  };
  return h('div', { class: 'pair' },
    h('span', { class: 'pair__chip' }, icon(ic, 'ic--lg')),
    h('h2', { class: 'pair__title' }, title),
    h('p', { class: 'pair__text' }, text),
    h('div', { class: 'pair__slots', role: 'group', 'aria-label': 'Documents' },
      slot(slots[0]), h('span', { class: 'pair__link', 'aria-hidden': 'true' }, icon('link', 'ic--sm')), slot(slots[1])),
    h('button', { class: 'btn btn--primary btn--icon', type: 'button', onclick: action.run }, icon('folder-open', 'ic--sm'), action.label));
}
