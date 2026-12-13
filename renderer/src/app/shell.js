// Assembles the application surface: title bar, ribbon, document tabs, panels, reader, workspaces, backstage, dialogs and status bar.
import { status } from '../core/bus.js';
import { h, qs } from '../core/dom.js';
import { crossfade, mountPressFeedback } from '../core/motion.js';
import { createStore } from '../core/store.js';
import { openBook } from '../features/reader/book-view.js';
import { openCommandPalette } from '../features/commands/command-palette.js';
import { createCommandRegistry, registerDefaultCommands } from '../features/commands/command-registry.js';
import { shortcuts } from '../features/commands/shortcut-manager.js';
import { initSettings } from '../features/settings/settings-controller.js';
import { platform, windowControls } from '../services/ipc.js';
import { mountBackstage } from './backstage.js';
import { mountCompare } from './compare.js';
import { mountDialogs } from './dialogs.js';
import { mountEmptyState } from './empty-state.js';
import { activeDoc, docs, initDocs } from './docs.js';
import { mountDocTabs } from './doctabs.js';
import { initLayout, layout } from './layout.js';
import { mountOrganizer } from './organizer.js';
import { mountPanels } from './panels.js';
import { goPageNow, keepPlace, loadedPdf, mountReader, tools } from './reader.js';
import { mountResearch } from './research.js';
import { mountRibbon } from './ribbon.js';
import { mountStatusbar } from './statusbar.js';
import { initTheme, selectedThemeId, setThemeId, setThemeMode, themeMode } from './theme.js';
import { mountTitlebar } from './titlebar.js';
import { mountWorkspaces, showWorkspace, workspace } from './workspace.js';

export const uiState = createStore({ fullscreen: false, readingMode: false });
let readingFocus = null;

export async function toggleFullscreen() {
  try {
    const fullscreen = await windowControls.toggleFullscreen();
    uiState.set({ fullscreen: Boolean(fullscreen) });
  } catch { status('Could not toggle full screen'); }
}

export function toggleReadingMode(force) {
  const target = () => (typeof force === 'boolean' ? force : !uiState.get().readingMode);
  const next = target();
  if (next === uiState.get().readingMode) return next;
  crossfade(() => { // the whole window fades between the two layouts
    const on = target(); // read again: a toggle in the same frame must still flip
    if (on === uiState.get().readingMode) return;
    if (on) readingFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keepPlace(() => { // the page stays where it was while the canvas changes size
      if (on) showWorkspace('reader'); // Organizer/Compare/Research would otherwise stay on screen under the reading layout
      document.documentElement.dataset.readingMode = String(on);
      uiState.set({ readingMode: on });
    }, on ? 0.25 : undefined); // entering widens the page a lot: pin the text near the top instead of the centre
    if (on) {
      qs('#canvas')?.focus?.();
      status('Reading mode (press Escape to exit)');
    } else {
      if (readingFocus?.isConnected) readingFocus.focus();
      readingFocus = null;
      status('Exited reading mode');
    }
  });
  return next;
}

// Reading mode HUD: page position and an Exit button, shown while the pointer moves and faded after a pause (Esc always exits).
function mountReadingHud() {
  const page = h('span', { class: 'reading-hud__page' });
  let closeBook = null, bookId = null;
  const bookBtn = h('button', { class: 'reading-hud__exit', type: 'button', onclick: () => crossfade(() => (closeBook ? endBook() : startBook())) }, 'Book view'); // the same window crossfade as Reading mode
  const hud = h('div', { class: 'reading-hud', role: 'toolbar', 'aria-label': 'Reading mode' }, page, bookBtn,
    h('button', { class: 'reading-hud__exit', type: 'button', onclick: () => toggleReadingMode(false) }, 'Exit reading mode', h('kbd', { class: 'cmd-kbd' }, 'Esc')));
  qs('#body').append(hud);
  let timer;
  const wake = () => {
    hud.classList.add('is-awake');
    clearTimeout(timer);
    timer = setTimeout(() => hud.classList.remove('is-awake'), 2500);
  };
  // restore: put the scroll view on the pages the book was showing (not when the document itself changed).
  const endBook = (restore = true) => {
    if (!closeBook) return;
    const n = closeBook();
    closeBook = null;
    bookBtn.textContent = 'Book view';
    if (restore) goPageNow(n); // no glide: the crossfade hides the move
    sync();
  };
  const startBook = () => {
    const d = activeDoc(), src = d && loadedPdf(d.id);
    if (!src) return;
    try {
      closeBook = openBook({ ...src, page: d.page, onPage: (n, count) => { page.textContent = `Page ${n} of ${count}`; }, onLost: () => endBook() });
      bookId = d.id;
      bookBtn.textContent = 'Scroll view';
      wake();
      return Promise.race([closeBook.ready, new Promise((resolve) => setTimeout(resolve, 250))]); // fade in on a drawn spread, not an empty page; capped so a slow page cannot stall the click
    } catch (err) {
      console.error('[book] could not open', err);
      status('Book view is not available on this device');
    }
  };
  const sync = () => {
    const d = activeDoc();
    bookBtn.hidden = !(d && loadedPdf(d.id)); // sample tabs have no PDF to draw
    if (closeBook && d?.id === bookId) return; // the book writes the page label itself
    endBook(false);
    const text = d ? `Page ${d.page} of ${d.pages}` : '';
    if (page.textContent !== text) page.textContent = text;
  };
  document.addEventListener('pointermove', () => { if (uiState.get().readingMode) wake(); });
  docs.subscribe(sync);
  workspace.subscribe(({ mode }) => { if (mode !== 'reader') toggleReadingMode(false); }); // palette/shortcut into another workspace ends Reading mode
  uiState.subscribe((s) => { if (s.readingMode) { sync(); wake(); } else endBook(); });
}

export function startShell() {
  mountPressFeedback();
  qs('#app').dataset.platform = platform;
  windowControls.isFullscreen().then((fullscreen) => uiState.set({ fullscreen: Boolean(fullscreen) })).catch(() => {});
  windowControls.onFullscreenChanged((fullscreen) => uiState.set({ fullscreen: Boolean(fullscreen) }));
  const commandRegistry = createCommandRegistry();
  registerDefaultCommands(commandRegistry);
  commandRegistry.bindShortcuts(shortcuts);
  const openPalette = () => openCommandPalette(commandRegistry);
  shortcuts.register('Mod+K', openPalette, { id: 'app.commandPalette', allowInInput: true });
  shortcuts.register('Mod+Shift+P', openPalette, { id: 'app.commandPalette.alt', allowInInput: true });
  shortcuts.register('Escape', () => toggleReadingMode(false), {
    id: 'view.exitReadingMode',
    when: () => uiState.get().readingMode && !qs('.search-bar:not([hidden])'),
  });
  shortcuts.mount();

  initSettings({ theme: { themeMode, setThemeMode, selectedThemeId, setThemeId }, layout, tools });
  initTheme();
  initLayout();
  mountTitlebar(qs('#titlebar'), { onCommandPalette: openPalette });
  mountRibbon(qs('#ribbon-tabs'), qs('#ribbon'), { registry: commandRegistry });
  mountDocTabs(qs('#doc-tabs'));
  mountPanels();
  mountReadingHud();
  mountReader();
  mountOrganizer();
  mountCompare();
  mountResearch();
  mountWorkspaces();
  mountBackstage(qs('#backstage'));
  mountDialogs();
  mountStatusbar(qs('#statusbar'));
  mountEmptyState(qs('#empty-state'));
  initDocs(); // restores the saved session only if the user enabled it; resolves on its own
}
