// Local-only settings repository: loads, migrates legacy keys, validates, and persists under `opal.settings`.
// Never syncs or transmits settings.
import { loadLayout, storage } from '../../core/storage.js';
import { createStore } from '../../core/store.js';
import { DEFAULT_SETTINGS, SETTINGS_VERSION, normalizeSettings } from '../../models/settings.js';

const KEY = 'settings';

function readLegacy() {
  const layout = loadLayout();
  const markup = storage.get('markup');
  const legacy = {};
  const theme = storage.get('theme');
  const themeId = storage.get('themeId');
  if (typeof theme === 'string') legacy.theme = theme;
  if (typeof themeId === 'string') legacy.themeId = themeId;
  if (typeof layout.leftPanel === 'string') legacy.leftPanel = layout.leftPanel;
  if (typeof layout.rightPanel === 'string') legacy.rightPanel = layout.rightPanel;
  if (markup && typeof markup === 'object') {
    if (typeof markup.color === 'string') legacy.highlight = markup.color;
    if (typeof markup.opacity === 'number') legacy.opacity = Math.round(markup.opacity * 100);
  }
  return legacy;
}

function loadInitial() {
  const raw = storage.get(KEY);
  const legacy = readLegacy();
  const normalized = normalizeSettings(raw, legacy);
  const needsMigration = !raw || typeof raw !== 'object' || raw.version !== SETTINGS_VERSION;
  if (needsMigration) storage.set(KEY, normalized);
  return normalized;
}

export function createSettingsRepository() {
  const store = createStore(loadInitial());

  function set(patch) {
    if (!patch || typeof patch !== 'object') return store.get();
    const next = normalizeSettings({ ...store.get(), ...patch });
    store.set(next);
    storage.set(KEY, next);
    return next;
  }

  function reset() {
    const next = normalizeSettings(DEFAULT_SETTINGS);
    store.set(next);
    storage.set(KEY, next);
    return next;
  }

  function reload() {
    const next = loadInitial();
    store.set(next);
    return next;
  }

  return {
    get: store.get,
    set,
    reset,
    reload,
    subscribe: store.subscribe,
  };
}

export const settingsRepo = createSettingsRepository();
