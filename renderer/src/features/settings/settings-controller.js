// Settings controller: applies validated settings to DOM tokens, theme, layout, reader defaults, and caches.
import { bus, status } from '../../core/bus.js';
import { storage } from '../../core/storage.js';
import { settingsToViewDefaults } from '../../models/settings.js';
import { settingsRepo } from './settings-repository.js';

let initialized = false;
let boundLayout = null;

function applyDom(s) {
  const root = document.documentElement;
  root.dataset.pageBg = s.bg;
  root.dataset.smoothScroll = String(s.smooth);
  root.dataset.highContrast = String(s.highContrast);
  root.dataset.reduceMotion = String(s.reduceMotion);
}

/** Initializes settings bindings with theme, layout, and annotation tools. */
export function initSettings({ theme, layout, tools } = {}) {
  const current = settingsRepo.get();
  applyDom(current);
  boundLayout = layout ?? boundLayout;

  if (tools) {
    tools.set({
      color: current.highlight,
      opacity: current.opacity / 100,
      strokeWidth: current.stroke,
    });
  }

  if (initialized) return current;
  initialized = true;

  if (theme) {
    if (theme.themeMode() !== current.theme) theme.setThemeMode(current.theme);
    bus.on('theme:changed', ({ mode, themeId }) => {
      const s = settingsRepo.get();
      if (s.theme !== mode || s.themeId !== themeId) {
        settingsRepo.set({ theme: mode, themeId });
      }
    });
  }

  settingsRepo.subscribe((s, prev) => {
    applyDom(s);
    if (theme) {
      if (s.theme !== prev.theme && theme.themeMode() !== s.theme) theme.setThemeMode(s.theme);
      if (s.themeId !== prev.themeId && theme.selectedThemeId() !== s.themeId) theme.setThemeId(s.themeId);
    }
    if (layout && (s.leftPanel !== prev.leftPanel || s.rightPanel !== prev.rightPanel)) {
      layout.set({ leftPanel: s.leftPanel, rightPanel: s.rightPanel });
    }
    if (tools) {
      const patch = {};
      if (s.highlight !== prev.highlight) patch.color = s.highlight;
      if (s.opacity !== prev.opacity) patch.opacity = s.opacity / 100;
      if (s.stroke !== prev.stroke) patch.strokeWidth = s.stroke;
      if (Object.keys(patch).length) tools.set(patch);
    }
  });

  return current;
}

export const getSettings = () => settingsRepo.get();
export const updateSettings = (patch) => settingsRepo.set(patch);
export const getDefaultView = () => settingsToViewDefaults(settingsRepo.get());
export const getRenderQuality = () => settingsRepo.get().quality;
export const getGpuAcceleration = () => settingsRepo.get().gpu;
export const getRecentLimit = () => Number(settingsRepo.get().recent) || 10;

export function resetWorkspaceLayout() {
  const s = settingsRepo.get();
  boundLayout?.set({
    leftOpen: true,
    rightOpen: true,
    leftWidth: 248,
    rightWidth: 288,
    leftPanel: s.leftPanel,
    rightPanel: s.rightPanel,
  });
  status('Workspace layout reset to defaults');
}

/** Clears transient renderer caches without touching saved settings or open-session metadata. */
export function clearCache() {
  storage.remove('markup');
  bus.emit('cache:clear');
  status('Page and UI caches cleared');
}
