// The Reader's empty state: shown while no document is open. One main action, the tools that work without a file, and the latest recent documents.
import { h } from '../core/dom.js';
import { formatShortcut } from '../features/commands/shortcut-manager.js';
import { getSettings } from '../features/settings/settings-controller.js';
import { normalizeRecent } from '../models/document.js';
import { documents } from '../services/ipc.js';
import { icon } from '../ui/icons.js';
import { openDialog } from './dialogs.js';
import { docs, openFile, openRecent } from './docs.js';
import { showWorkspace } from './workspace.js';

const TOOLS = [['Merge PDFs', 'merge', () => openDialog('merge')], ['Compare', 'diff', () => showWorkspace('compare')], ['Batch', 'files', () => openDialog('batch')], ['Research', 'book-open-text', () => showWorkspace('research')]];
const when = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export function mountEmptyState(el) {
  const recent = h('section', { class: 'welcome__recent', hidden: true, 'aria-label': 'Recent documents' });
  const load = () => {
    if (getSettings().history === false) { recent.hidden = true; return; }
    documents.recentList().then(({ items }) => {
      const rows = normalizeRecent(items).slice(0, 4);
      recent.hidden = !rows.length;
      recent.replaceChildren(h('h2', { class: 'welcome__cap' }, 'Recent'), ...rows.map((r) => h('button', { class: 'welcome__file', type: 'button', onclick: () => openRecent(r.key) },
        icon('file-text', 'ic--sm'), h('span', { class: 'welcome__name' }, r.name), h('span', { class: 'welcome__when' }, when(r.opened)))));
    }).catch(() => { recent.hidden = true; }); // the list is a convenience
  };
  el.replaceChildren(
    h('div', { class: 'welcome__mark' }, h('img', { src: 'assets/opal-app-icon.svg', alt: '', draggable: 'false' })),
    h('h1', { class: 'welcome__title' }, 'Open a PDF to begin'),
    h('p', { class: 'welcome__text' }, 'Read, annotate and organize your documents. Everything stays on this computer.'),
    h('button', { class: 'btn btn--primary btn--icon welcome__open', type: 'button', onclick: () => openFile() }, icon('folder-open', 'ic--sm'), 'Open PDF', h('kbd', { class: 'cmd-kbd' }, formatShortcut('Mod+O'))),
    h('div', { class: 'welcome__tools', role: 'group', 'aria-label': 'Tools that need no document' },
      TOOLS.map(([label, ic, run]) => h('button', { class: 'welcome__tool', type: 'button', onclick: run }, icon(ic, 'ic--sm'), label))),
    recent,
    h('p', { class: 'welcome__hint' }, 'Search every command with ', h('kbd', { class: 'cmd-kbd' }, formatShortcut('Mod+K'))));
  load();
  docs.subscribe((s, prev) => { if (!s.items.length && prev.items.length) load(); }); // the list changed while a document was open
}
