import { bus } from '../core/bus.js';
import { h } from '../core/dom.js';
import { formatShortcut, toAriaKeyshortcuts } from '../features/commands/shortcut-manager.js';
import { windowControls } from '../services/ipc.js';
import { saveDoc } from '../features/documents/save-controller.js';
import { brandMark } from '../ui/brand-mark.js';
import { icon } from '../ui/icons.js';
import { openBackstage } from './backstage.js';
import { activeDoc, docs, renameDoc } from './docs.js';
import { layout, sidebarsLocked, toggleSidebar } from './layout.js';
import { annotationHistory } from './reader.js';
import { uiState } from './shell.js';
import { resolvedTheme, toggleTheme } from './theme.js';
import { workspace } from './workspace.js';

const iconButton = (label, name, onclick) =>
  h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick }, icon(name));

// Current file name: ellipsis when long, a dot while unsaved, click to rename in place (not part of undo history).
function fileTitle() {
  const name = h('span', { class: 'titlebar__name' });
  const dot = h('span', { class: 'titlebar__dot', role: 'img', 'aria-label': 'Unsaved changes', title: 'Unsaved changes' });
  const button = h('button', { class: 'titlebar__file', type: 'button', onclick: startRename }, name, dot, icon('pencil', 'ic--sm'));
  const el = h('div', { class: 'titlebar__title', id: 'doc-title' }, button);

  function startRename() {
    const d = activeDoc();
    if (!d) return;
    const input = h('input', { class: 'input titlebar__rename', value: d.name, maxlength: '255', spellcheck: 'false', 'aria-label': 'File name' });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      input.remove();
      button.hidden = false;
      if (commit) renameDoc(d.id, input.value);
    };
    input.addEventListener('blur', () => { if (document.activeElement !== input) finish(true); }); // switching windows is not a commit
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing here must not trigger app shortcuts
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      finish(e.key === 'Enter');
      button.focus();
    });
    button.hidden = true;
    el.append(input);
    input.focus();
    input.setSelectionRange(0, d.name.replace(/\.pdf$/i, '').length);
  }

  const sync = () => {
    const d = activeDoc();
    name.textContent = d?.name ?? 'No document open';
    button.disabled = !d;
    button.title = d ? `${d.name} (click to rename)` : '';
    dot.hidden = !d?.dirty;
  };
  sync();
  docs.subscribe(sync);
  return el;
}

// Quick Access Toolbar button: tooltip and aria-keyshortcuts carry the shortcut hint.
const qatButton = (label, name, combo, onclick) => {
  const el = iconButton(label, name, onclick);
  el.title = `${label} (${formatShortcut(combo)})`;
  el.setAttribute('aria-keyshortcuts', toAriaKeyshortcuts(combo));
  return el;
};

export function mountTitlebar(el, { onCommandPalette } = {}) {
  const title = fileTitle();

  const cmdBtn = qatButton('Command palette', 'command', 'Mod+K', () => onCommandPalette?.());
  cmdBtn.classList.add('titlebar__cmd-icon');
  // Wide windows swap the icon for a search bar (styles/shell.css); both open the same palette.
  const cmdBar = h('button', { class: 'titlebar__cmd-bar', type: 'button', title: cmdBtn.title, 'aria-label': 'Command palette', 'aria-keyshortcuts': toAriaKeyshortcuts('Mod+K'), onclick: () => onCommandPalette?.() },
    icon('search', 'ic--sm'), h('span', { class: 'titlebar__cmd-text' }, 'Search commands'), h('kbd', { class: 'cmd-kbd' }, formatShortcut('Mod+K').replace('+', ' ')));
  const leftToggle = iconButton('Toggle navigation panel', 'panel-left', () => toggleSidebar('left'));
  const rightToggle = iconButton('Toggle contextual panel', 'panel-right', () => toggleSidebar('right'));
  const themeBtn = iconButton('Switch theme', 'moon', toggleTheme);
  const settingsBtn = qatButton('Settings', 'settings', 'Mod+,', () => openBackstage('settings'));

  const saveBtn = qatButton('Save', 'save', 'Mod+S', () => saveDoc(activeDoc().id));
  const syncSave = () => { const d = activeDoc(); saveBtn.disabled = !d || d.sample; };
  syncSave();
  docs.subscribe(syncSave);

  // Quick Access Toolbar: annotation undo/redo of the active tab (reader.js); disabled when there is nothing to step.
  const undoBtn = qatButton('Undo', 'undo-2', 'Mod+Z', () => annotationHistory.undo());
  const redoBtn = qatButton('Redo', 'redo-2', 'Mod+Y', () => annotationHistory.redo());
  const syncHistory = () => { undoBtn.disabled = !annotationHistory.can('undo'); redoBtn.disabled = !annotationHistory.can('redo'); };
  syncHistory();
  docs.subscribe(syncHistory);
  workspace.subscribe(syncHistory);
  bus.on('history:changed', syncHistory);

  const syncToggles = () => {
    const s = layout.get(), locked = sidebarsLocked();
    leftToggle.disabled = rightToggle.disabled = locked;
    leftToggle.setAttribute('aria-pressed', String(!locked && s.leftOpen));
    rightToggle.setAttribute('aria-pressed', String(!locked && s.rightOpen));
  };
  const syncTheme = () => {
    const dark = resolvedTheme() === 'dark';
    themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    themeBtn.title = themeBtn.ariaLabel = dark ? 'Switch to light theme' : 'Switch to dark theme';
  };
  syncToggles();
  layout.subscribe(syncToggles);
  workspace.subscribe(syncToggles);
  uiState.subscribe(syncToggles); // Reading mode
  syncTheme();
  bus.on('theme:changed', syncTheme);

  const maxBtn = h('button', { class: 'window-controls__btn', type: 'button', onclick: () => windowControls.toggleMaximize() });
  const setMaximized = (max) => {
    maxBtn.replaceChildren(icon(max ? 'copy' : 'square', 'ic--sm'));
    maxBtn.title = maxBtn.ariaLabel = max ? 'Restore' : 'Maximize';
  };
  setMaximized(false);
  windowControls.isMaximized().then(setMaximized).catch(() => {});
  windowControls.onMaximizedChanged(setMaximized);

  el.replaceChildren(
    h('div', { class: 'titlebar__left' },
      brandMark(),
      h('span', { class: 'titlebar__sep' }),
      leftToggle, rightToggle,
      h('span', { class: 'titlebar__sep' }),
      h('div', { class: 'qat', role: 'toolbar', 'aria-label': 'Quick access toolbar' }, saveBtn, undoBtn, redoBtn)),
    title,
    h('div', { class: 'titlebar__right' },
      cmdBtn, cmdBar, h('span', { class: 'titlebar__sep' }), settingsBtn, themeBtn,
      h('div', { class: 'window-controls' },
        h('button', { class: 'window-controls__btn', type: 'button', title: 'Minimize', 'aria-label': 'Minimize', onclick: () => windowControls.minimize() }, icon('minus', 'ic--sm')),
        maxBtn,
        h('button', { class: 'window-controls__btn window-controls__btn--close', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => windowControls.close() }, icon('x', 'ic--sm')))));
}
