import { bus } from '../core/bus.js';
import { storage } from '../core/storage.js';
import { windowControls } from '../services/ipc.js';
import {
  DEFAULT_LIGHT_THEME, findTheme, pairedThemeId, resolveTheme, themeTokens,
} from '../models/themes.js';

const media = window.matchMedia('(prefers-color-scheme: dark)');
let mode = storage.get('theme', 'system'); // 'system' | 'light' | 'dark'
let themeId = storage.get('themeId', DEFAULT_LIGHT_THEME);
let appliedTokens = [];
let ready = false;

export const themeMode = () => mode;
export const resolvedTheme = () => (mode === 'system' ? (media.matches ? 'dark' : 'light') : mode);
export const selectedThemeId = () => themeId;
export const currentThemeId = () => resolveTheme(themeId, mode, media.matches).id;

function applyTokens(th) {
  const s = document.documentElement.style;
  for (const k of appliedTokens) s.removeProperty(k);
  const next = themeTokens(th);
  appliedTokens = Object.keys(next);
  for (const [k, v] of Object.entries(next)) s.setProperty(k, v);
}

let requested = ''; // theme a view transition is about to paint
let transition = null;

// Resolves at paint time, so a deferred paint is never stale.
function paint() {
  requested = '';
  const root = document.documentElement;
  const th = resolveTheme(themeId, mode, media.matches);
  const resolved = th.dark ? 'dark' : 'light';
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-id', th.id);
  applyTokens(th);
  bus.emit('theme:changed', { mode, resolved, themeId: th.id, theme: th });
}

// Cross-fades a snapshot of the old window into the new theme, unless reduced motion is enabled.
function apply() {
  const root = document.documentElement;
  const th = resolveTheme(themeId, mode, media.matches);
  const nextMode = th.dark ? 'dark' : 'light';
  const key = `${nextMode}:${th.id}`;
  if (key === requested) return; // the OS media event echoing our own switch; restarting the fade would flash
  const same = !requested && root.getAttribute('data-theme') === nextMode && root.getAttribute('data-theme-id') === th.id;
  const reduced = root.getAttribute('data-reduce-motion') === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!ready || same || reduced || !document.startViewTransition) return paint();
  requested = key;
  root.classList.add('theme-switching');
  const current = document.startViewTransition(paint);
  transition = current;
  current.ready.catch(() => {}); // rejects when a newer switch skips this one
  current.finished.finally(() => { if (current === transition) root.classList.remove('theme-switching'); });
}

export function setThemeMode(next) {
  const normalized = ['system', 'light', 'dark'].includes(next) ? next : 'system';
  if (ready && normalized === mode) return;
  mode = normalized;
  storage.set('theme', mode);
  if (mode !== 'system') {
    const resolved = resolveTheme(themeId, mode, media.matches);
    themeId = resolved.id;
    storage.set('themeId', themeId);
  }
  const synced = windowControls.setTheme(mode).catch(() => {});
  if (mode === 'system') synced.then(apply);
  else apply();
}

export function setThemeId(id) {
  const th = findTheme(id);
  themeId = th.id;
  storage.set('themeId', themeId);
  const targetMode = th.dark ? 'dark' : 'light';
  if (mode !== targetMode) {
    mode = targetMode;
    storage.set('theme', mode);
    windowControls.setTheme(mode).catch(() => {});
  }
  apply();
}

export function toggleTheme() {
  const current = resolveTheme(themeId, mode, media.matches);
  setThemeId(pairedThemeId(current.id));
}

export function initTheme() {
  media.addEventListener('change', () => { if (mode === 'system') apply(); });
  windowControls.setTheme(mode).catch(() => {});
  apply();
  ready = true;
}
