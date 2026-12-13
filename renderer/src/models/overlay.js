// Versioned Opal overlay model (text and image). Plain serialisable data only, separate from PDF objects and annotations.
// Coordinates use PDF user-space points (1/72 in), unrotated, y up: rect = [x0, y0, x1, y1] normalized [minX, minY, maxX, maxY].
import { DEFAULT_FONT, FONT_FAMILIES, fontName } from '../../../shared/fonts.js';

export const OVERLAY_VERSION = 1;
export const OVERLAY_TYPES = Object.freeze(['text', 'image', 'signature']);
export const OVERLAY_FONTS = FONT_FAMILIES;
export const OVERLAY_ALIGNS = Object.freeze(['left', 'center', 'right']);
export const IMAGE_MIMES = Object.freeze(['image/png', 'image/jpeg']);
export const IMAGE_PRESETS = Object.freeze(['none', 'grayscale', 'sepia', 'vivid', 'bw']);
export const DEFAULT_CROP = Object.freeze([0, 0, 1, 1]);
export const DEFAULT_ADJUSTMENTS = Object.freeze({ brightness: 100, contrast: 100, saturation: 100, preset: 'none' });
export const MAX_OVERLAYS = 10000;
export const MAX_OVERLAY_SIDECAR_BYTES = 16 * 1024 * 1024;
export const MAX_OVERLAY_TEXT = 20000;

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const finite = (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e7;
const clamp = (v, lo, hi, fallback) => (finite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

function normalizeCrop(raw) {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(finite)) return [...DEFAULT_CROP];
  let l = clamp(Math.min(raw[0], raw[2]), 0, 0.98, 0);
  let t = clamp(Math.min(raw[1], raw[3]), 0, 0.98, 0);
  let r = clamp(Math.max(raw[0], raw[2]), 0.02, 1, 1);
  let b = clamp(Math.max(raw[1], raw[3]), 0.02, 1, 1);
  if (r - l < 0.02) { const m = clamp((l + r) / 2, 0.01, 0.99, 0.5); l = m - 0.01; r = m + 0.01; }
  if (b - t < 0.02) { const m = clamp((t + b) / 2, 0.01, 0.99, 0.5); t = m - 0.01; b = m + 0.01; }
  return [l, t, r, b].map((n) => Math.round(n * 10000) / 10000);
}

function normalizeAdjustments(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  return {
    brightness: Math.round(clamp(a.brightness, 50, 150, 100)),
    contrast: Math.round(clamp(a.contrast, 50, 150, 100)),
    saturation: Math.round(clamp(a.saturation, 0, 200, 100)),
    preset: IMAGE_PRESETS.includes(a.preset) ? a.preset : 'none',
  };
}

export function makeOverlayId() {
  return globalThis.crypto?.randomUUID?.().replace(/-/g, '') ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeRect(rect) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(finite)) return null;
  const x0 = Math.min(rect[0], rect[2]);
  const y0 = Math.min(rect[1], rect[3]);
  const x1 = Math.max(rect[0], rect[2]);
  const y1 = Math.max(rect[1], rect[3]);
  return x1 - x0 >= 12 && y1 - y0 >= 10 ? [x0, y0, x1, y1] : [x0, y0, Math.max(x1, x0 + 12), Math.max(y1, y0 + 10)];
}

export function normalizeOverlay(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type ?? 'text';
  if (!OVERLAY_TYPES.includes(type)) return null;
  if (!Number.isSafeInteger(raw.pageIndex) || raw.pageIndex < 0) return null;
  const rect = normalizeRect(raw.rect);
  if (!rect) return null;
  const now = Date.now();
  const base = {
    id: typeof raw.id === 'string' && ID_RE.test(raw.id) ? raw.id : makeOverlayId(),
    version: OVERLAY_VERSION,
    type,
    pageIndex: raw.pageIndex,
    rect,
    rotation: clamp(raw.rotation, -360, 360, 0),
    created: finite(raw.created) ? raw.created : now,
    modified: finite(raw.modified) ? raw.modified : now,
  };
  if (type === 'image' || type === 'signature') {
    if (typeof raw.assetId !== 'string' || !ID_RE.test(raw.assetId)) return null;
    if (!IMAGE_MIMES.includes(raw.mime)) return null;
    const nw = Number.isSafeInteger(raw.naturalWidth) && raw.naturalWidth > 0 ? raw.naturalWidth : null;
    const nh = Number.isSafeInteger(raw.naturalHeight) && raw.naturalHeight > 0 ? raw.naturalHeight : null;
    if (!nw || !nh) return null;
    const ori = Number.isSafeInteger(raw.orientation) && raw.orientation >= 1 && raw.orientation <= 8 ? raw.orientation : 1;
    return {
      ...base,
      assetId: raw.assetId,
      mime: raw.mime,
      naturalWidth: nw,
      naturalHeight: nh,
      orientation: ori,
      opacity: clamp(raw.opacity, 0, 1, 1),
      ...(type === 'image' && {
        crop: normalizeCrop(raw.crop),
        flipX: raw.flipX === true,
        flipY: raw.flipY === true,
        adjustments: normalizeAdjustments(raw.adjustments),
      }),
    };
  }
  return {
    ...base,
    text: typeof raw.text === 'string' ? raw.text.slice(0, MAX_OVERLAY_TEXT) : '',
    fontFamily: OVERLAY_FONTS.includes(fontName(raw.fontFamily)) ? fontName(raw.fontFamily) : DEFAULT_FONT,
    fontSize: clamp(raw.fontSize, 4, 200, 12),
    color: typeof raw.color === 'string' && HEX_RE.test(raw.color) ? raw.color.toLowerCase() : '#26211d',
    align: OVERLAY_ALIGNS.includes(raw.align) ? raw.align : 'left',
    bold: raw.bold === true,
    italic: raw.italic === true,
    underline: raw.underline === true,
    strike: raw.strike === true,
  };
}

export function createTextOverlay(input) {
  const now = Date.now();
  const rec = normalizeOverlay({
    id: makeOverlayId(),
    version: OVERLAY_VERSION,
    type: 'text',
    created: now,
    modified: now,
    ...input,
  });
  if (!rec) throw new RangeError('Invalid text overlay geometry or pageIndex');
  return rec;
}

export function createImageOverlay(input) {
  const now = Date.now();
  const rec = normalizeOverlay({
    id: makeOverlayId(),
    version: OVERLAY_VERSION,
    type: 'image',
    created: now,
    modified: now,
    ...input,
  });
  if (!rec) throw new RangeError('Invalid image overlay geometry, asset, or pageIndex');
  return rec;
}

export function createSignatureOverlay(input) {
  const now = Date.now();
  const rec = normalizeOverlay({
    id: makeOverlayId(),
    version: OVERLAY_VERSION,
    type: 'signature',
    created: now,
    modified: now,
    ...input,
  });
  if (!rec) throw new RangeError('Invalid signature overlay geometry, asset, or pageIndex');
  return rec;
}

export function serializeOverlays(list) {
  return JSON.stringify({
    version: OVERLAY_VERSION,
    overlays: (Array.isArray(list) ? list : []).slice(0, MAX_OVERLAYS),
  });
}

export function parseOverlays(json) {
  if (typeof json !== 'string' || !json) return { overlays: [], damaged: false, dropped: 0 };
  let parsed;
  try { parsed = JSON.parse(json); } catch { return { overlays: [], damaged: true, dropped: 0 }; }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.overlays)) {
    return { overlays: [], damaged: true, dropped: 0 };
  }
  const seen = new Set();
  const overlays = [];
  let dropped = 0;
  for (const item of parsed.overlays.slice(0, MAX_OVERLAYS)) {
    const rec = normalizeOverlay(item);
    if (!rec || seen.has(rec.id)) { dropped += 1; continue; }
    seen.add(rec.id);
    overlays.push(rec);
  }
  return { overlays, damaged: false, dropped };
}
