// Renderer-side document model. Plain serialisable data only: no filesystem path, descriptor, PDFDocumentProxy,
// canvas or worker. `id` is the opaque handle issued by main (document-registry.js), stable for the tab's life.
// `restoreKey` is an opaque token naming the file in main's session file; it carries no path.
import { clamp } from '../core/dom.js';

export const LAYOUTS = Object.freeze(['continuous', 'single', 'spread']);
export const COLORS = Object.freeze(['yellow', 'green', 'blue', 'pink']);
export const LOAD_STATES = Object.freeze(['idle', 'loading', 'ready', 'error']); // PDF.js load lifecycle; the engine/Reader sets it, never persisted
export const DIRECTIONS = Object.freeze(['ltr', 'rtl']); // reading direction: which side of a Two-page spread holds the lower page; no UI sets it yet
export const READING_MODES = Object.freeze(['normal', 'focus']); // reserved: no UI sets it yet
const FITS = ['width', 'page'];
export const LEFT_PANELS = Object.freeze(['thumbs', 'marks', 'files']);
export const RIGHT_PANELS = Object.freeze(['props', 'annots', 'notes']);

const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
const flag = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const num = (v, min, max, fallback) => (Number.isFinite(v) ? clamp(v, min, max) : fallback);

export const DEFAULT_PANELS = Object.freeze({ leftOpen: true, rightOpen: true, leftPanel: 'thumbs', rightPanel: 'props' });

// Per-tab view state from untrusted input (saved session, defaults): every field is validated or replaced.
export function normalizeView(raw, pages = 1, panelDefaults = DEFAULT_PANELS) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const p = r.panels && typeof r.panels === 'object' ? r.panels : {};
  return {
    page: Math.round(num(r.page, 1, pages, 1)),
    zoom: num(r.zoom, 0.25, 4, 1),
    fit: pick(r.fit, FITS, null),
    layout: pick(r.layout, LAYOUTS, 'continuous'),
    direction: pick(r.direction, DIRECTIONS, 'ltr'),
    readingMode: pick(r.readingMode, READING_MODES, 'normal'),
    panels: {
      leftOpen: flag(p.leftOpen, panelDefaults.leftOpen),
      rightOpen: flag(p.rightOpen, panelDefaults.rightOpen),
      leftPanel: pick(p.leftPanel, LEFT_PANELS, panelDefaults.leftPanel),
      rightPanel: pick(p.rightPanel, RIGHT_PANELS, panelDefaults.rightPanel),
    },
  };
}

// From main's DocumentInfo. pageCount is null until PDF.js reports it, so `pages` is 1 for now and a restored
// page is clamped to it (shortcut: page restore only becomes useful once the real page count arrives).
export function createDocument(info, view, panelDefaults) {
  const pages = Number.isSafeInteger(info.pageCount) && info.pageCount > 0 ? info.pageCount : 1;
  return {
    id: info.id, restoreKey: info.restoreKey, name: info.name, size: info.size, modified: info.modified,
    pages, encrypted: typeof info.encrypted === 'boolean' ? info.encrypted : null,
    ...normalizeView(view, pages, panelDefaults), dirty: false, staged: null, sample: false, loadState: 'idle', loadError: null, comparison: null,
  };
}

// `dirty` means Opal holds modifications that no saved file contains yet. Opening, viewing, searching and saving a byte copy
// never set it, and only a save whose output includes the edits clears it (features/documents/save-controller.js).

// `staged` is the Organizer's unsaved page sequence: null, or { order, wasDirty }. `order` lists canonical source page numbers in the
// staged sequence (see features/organizer/reorder-model.js); `wasDirty` is `dirty` as it was before staging began, restored when the
// order is reset. Staging marks the tab dirty, writes no PDF data, is never persisted, and is dropped with the tab.

// Safe metadata for the saved session: names and view state only.
export const toSessionEntry = (d) => ({ key: d.restoreKey, name: d.name, page: d.page, zoom: d.zoom, fit: d.fit, layout: d.layout, direction: d.direction, readingMode: d.readingMode, panels: { ...d.panels } });

// --- Right-panel data (untrusted PDF input is reduced to short plain strings and numbers here) ---

const clean = (v, max = 300) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max) || null : null);

// PDF date "D:YYYYMMDDHHmmSS..." -> "YYYY-MM-DD HH:mm", as far as the string goes. shortcut: the UTC offset is ignored, add it if a timezone-aware display is needed.
function pdfDate(v) {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(clean(v) ?? '');
  if (!m) return null;
  const [, y, mo, d, hh, mi] = m;
  if ((mo && (+mo < 1 || +mo > 12)) || (d && (+d < 1 || +d > 31)) || (hh && +hh > 23) || (mi && +mi > 59)) return null;
  return [y, mo, d].filter(Boolean).join('-') + (hh && mi ? ` ${hh}:${mi}` : '');
}

/** Recent list from main -> rows safe to render: an opaque key, a plain name and the open time. Anything else is dropped. */
export function normalizeRecent(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) => {
    const key = clean(r?.key, 64), name = clean(r?.name, 255);
    return key && name && Number.isFinite(r.opened) ? [{ key, name, opened: r.opened }] : [];
  });
}

/** PDFDocumentProxy.getMetadata().info -> the displayable fields. A missing, empty or malformed value is null. */
export function normalizeMetadata(info) {
  const i = info && typeof info === 'object' ? info : {};
  return {
    title: clean(i.Title), author: clean(i.Author), subject: clean(i.Subject), keywords: clean(i.Keywords),
    creator: clean(i.Creator), producer: clean(i.Producer), created: pdfDate(i.CreationDate), modified: pdfDate(i.ModDate), version: clean(i.PDFFormatVersion, 16),
  };
}

/** Page geometry from a scale-1 PDF.js viewport (points, already rotated by the page's /Rotate). Null when the viewport has no size. */
export function pageGeometry(page, viewport) {
  const { width, height } = viewport ?? {};
  if (!(width > 0 && height > 0)) return null;
  const rotation = (((Math.round(viewport.rotation) || 0) % 360) + 360) % 360;
  return { page, width, height, rotation, orientation: Math.abs(width - height) < 0.5 ? 'Square' : width > height ? 'Landscape' : 'Portrait' };
}

/** Records plain serialisable per-document text-extraction/comparison metadata (never persisted). */
export function setComparisonMetadata(doc, meta) {
  if (!doc || typeof doc !== 'object') return null;
  const m = meta && typeof meta === 'object' ? meta : {};
  doc.comparison = {
    hasText: typeof m.hasText === 'boolean' ? m.hasText : null,
    textPageCount: Number.isSafeInteger(m.textPageCount) && m.textPageCount >= 0 ? m.textPageCount : 0,
    emptyPageCount: Number.isSafeInteger(m.emptyPageCount) && m.emptyPageCount >= 0 ? m.emptyPageCount : 0,
    extractedAt: Number.isFinite(m.extractedAt) ? m.extractedAt : Date.now(),
  };
  return doc.comparison;
}
