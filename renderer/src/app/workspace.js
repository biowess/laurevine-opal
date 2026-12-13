// Workspace navigation: Reader (the existing canvas) plus Organizer, Compare and Research views.
// Each view mounts a .wsview overlay inside #workspace; the Reader canvas stays untouched underneath so its scroll and zoom survive.
import { status } from '../core/bus.js';
import { h, qs, qsa } from '../core/dom.js';
import { crossfade } from '../core/motion.js';
import { createStore } from '../core/store.js';
import { icon } from '../ui/icons.js';

export const MODES = { reader: 'Reader', organizer: 'Organizer', compare: 'Compare', research: 'Research' };
export const workspace = createStore({ mode: 'reader', previousMode: 'reader' });

/** Switches workspace as a window crossfade. The promise settles once the view has switched; callers that touch the new view straight away await it. */
export function showWorkspace(mode) {
  if (workspace.get().mode === mode) return Promise.resolve();
  return crossfade(() => {
    const prev = workspace.get().mode; // read again: an earlier switch may have landed since the call
    if (prev === mode) return;
    workspace.set({ mode, previousMode: prev });
    status(`${MODES[mode]} workspace`);
  });
}

/** Shared view header: back-to-Reader button, title, then the view's own controls. */
export const wsHead = (title, ...controls) => h('header', { class: 'wshead' },
  h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Back to Reader', onclick: () => showWorkspace('reader') }, icon('arrow-left', 'ic--sm'), h('span', {}, 'Back to Reader')),
  h('h2', { class: 'wshead__title' }, title),
  h('div', { class: 'wshead__tools' }, controls));

/** Button in the shared header style: ws-btn(label, icon, onclick) */
export const wsBtn = (label, ic, onclick, title = label) => h('button', { class: 'rbtn rbtn--sm', type: 'button', title, onclick }, icon(ic, 'ic--sm'), h('span', {}, label));

/** Appends a view to #workspace; it is shown only while the workspace mode matches. */
export const mountView = (mode, ...children) => qs('#workspace').append(h('section', { class: 'wsview', dataset: { view: mode }, 'aria-label': `${MODES[mode]} workspace`, hidden: true }, children));

export function mountWorkspaces() {
  const root = qs('#workspace');
  const sync = ({ mode }) => {
    root.dataset.workspace = mode;
    for (const v of qsa('.wsview', root)) v.hidden = v.dataset.view !== mode;
    for (const el of qsa(':scope > .atool', root)) el.inert = mode !== 'reader'; // keep the hidden toolbar out of tab order (.workspace__canvas uses visibility: hidden)
  };
  workspace.subscribe(sync);
  sync(workspace.get());
}
