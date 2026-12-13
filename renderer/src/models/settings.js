// Versioned persistent settings schema, defaults, validation, and legacy migration.
// All settings stay local; unknown keys are dropped and invalid values fall back to defaults.
import { clamp } from '../core/dom.js';
import { COLORS, DIRECTIONS, LAYOUTS, LEFT_PANELS, RIGHT_PANELS } from './document.js';
import { DEFAULT_LIGHT_THEME, THEMES as THEME_LIST } from './themes.js';

export const SETTINGS_VERSION = 1;

export const SAVE_MODES = Object.freeze(['ask', 'copy']);
export const RECENT_COUNTS = Object.freeze(['5', '10', '20']);
export const STARTUP_MODES = Object.freeze(['last', 'empty', 'open']);
export const THEMES = Object.freeze(['system', 'light', 'dark']);
export const THEME_IDS = Object.freeze(THEME_LIST.map((t) => t.id));
export const DEFAULT_ZOOMS = Object.freeze(['width', 'page', '1', '1.25', '1.5']);
export const PAGE_BGS = Object.freeze(['paper', 'neutral', 'dark']);
export const STROKES = Object.freeze([1, 2, 3, 5]);
export const RENDER_QUALITIES = Object.freeze(['balanced', 'fast', 'high']);
export const CACHE_SIZES = Object.freeze(['64 MB', '128 MB', '256 MB', '512 MB']);
export { DIRECTIONS, LEFT_PANELS, RIGHT_PANELS };

export const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  saveMode: 'ask',
  recent: '10',
  restore: false,
  startup: 'last',
  leftPanel: 'thumbs',
  rightPanel: 'props',
  theme: 'system',
  themeId: DEFAULT_LIGHT_THEME,
  highContrast: false,
  reduceMotion: false,
  zoom: '1',
  layout: 'continuous',
  direction: 'ltr',
  bg: 'paper',
  smooth: true,
  highlight: 'yellow',
  stroke: 2,
  opacity: 100,
  author: 'You',
  quality: 'balanced',
  cache: '128 MB',
  background: true,
  gpu: true,
  history: true,
  log: false,
});

const LEGACY_MAP = {
  bg: { 'Warm paper': 'paper', 'Neutral gray': 'neutral', Dark: 'dark' },
  recent: { '50': '20' },
};

const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
const flag = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const num = (v, min, max, fallback) => (Number.isFinite(v) ? Math.round(clamp(v, min, max)) : fallback);

function normalizeStroke(v, fallback) {
  if (STROKES.includes(v)) return v;
  if (typeof v === 'string') {
    const parsed = parseInt(v, 10);
    if (STROKES.includes(parsed)) return parsed;
  }
  return fallback;
}

function normalizeAuthor(v, fallback) {
  if (typeof v !== 'string') return fallback;
  const cleaned = v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 80);
  return cleaned || fallback;
}

function mapLegacy(field, v) {
  return LEGACY_MAP[field]?.[v] ?? v;
}

/** Validates raw settings (and optional legacy storage values) into a clean v1 settings object. */
export function normalizeSettings(raw, legacy = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const leg = legacy && typeof legacy === 'object' ? legacy : {};
  const val = (k) => (r[k] !== undefined ? r[k] : leg[k]);

  return {
    version: SETTINGS_VERSION,
    saveMode: pick(val('saveMode'), SAVE_MODES, DEFAULT_SETTINGS.saveMode),
    recent: pick(mapLegacy('recent', String(val('recent') ?? '')), RECENT_COUNTS, DEFAULT_SETTINGS.recent),
    restore: flag(val('restore'), DEFAULT_SETTINGS.restore),
    startup: pick(val('startup'), STARTUP_MODES, DEFAULT_SETTINGS.startup),
    leftPanel: pick(val('leftPanel'), LEFT_PANELS, DEFAULT_SETTINGS.leftPanel),
    rightPanel: pick(val('rightPanel'), RIGHT_PANELS, DEFAULT_SETTINGS.rightPanel),
    theme: pick(val('theme'), THEMES, DEFAULT_SETTINGS.theme),
    themeId: pick(val('themeId'), THEME_IDS, DEFAULT_SETTINGS.themeId),
    highContrast: flag(val('highContrast'), DEFAULT_SETTINGS.highContrast),
    reduceMotion: flag(val('reduceMotion'), DEFAULT_SETTINGS.reduceMotion),
    zoom: pick(String(val('zoom') ?? ''), DEFAULT_ZOOMS, DEFAULT_SETTINGS.zoom),
    layout: pick(val('layout'), LAYOUTS, DEFAULT_SETTINGS.layout),
    direction: pick(val('direction'), DIRECTIONS, DEFAULT_SETTINGS.direction),
    bg: pick(mapLegacy('bg', val('bg')), PAGE_BGS, DEFAULT_SETTINGS.bg),
    smooth: flag(val('smooth'), DEFAULT_SETTINGS.smooth),
    highlight: pick(val('highlight'), COLORS, DEFAULT_SETTINGS.highlight),
    stroke: normalizeStroke(val('stroke'), DEFAULT_SETTINGS.stroke),
    opacity: num(val('opacity'), 10, 100, DEFAULT_SETTINGS.opacity),
    author: normalizeAuthor(val('author'), DEFAULT_SETTINGS.author),
    quality: pick(val('quality'), RENDER_QUALITIES, DEFAULT_SETTINGS.quality),
    cache: pick(val('cache'), CACHE_SIZES, DEFAULT_SETTINGS.cache),
    background: flag(val('background'), DEFAULT_SETTINGS.background),
    gpu: flag(val('gpu'), DEFAULT_SETTINGS.gpu),
    history: flag(val('history'), DEFAULT_SETTINGS.history),
    log: flag(val('log'), DEFAULT_SETTINGS.log),
  };
}

/** Converts Reading defaults into initial per-document view fields for createDocument / createSample. */
export function settingsToViewDefaults(s) {
  const z = s?.zoom;
  const fit = z === 'width' || z === 'page' ? z : null;
  const zoom = fit ? 1 : Number(z) || 1;
  return {
    zoom,
    fit,
    layout: s?.layout ?? DEFAULT_SETTINGS.layout,
    direction: s?.direction ?? DEFAULT_SETTINGS.direction,
  };
}
