// Pure view math for the Reader (no DOM, no store): page indices, spread pairing, step targets, zoom and fit.
// Pages are ZERO-BASED indices in this module. `doc.page` (status bar, panels, saved session) is ONE-BASED:
// toIndex/toPage are the only conversions. Every function returns a valid value or null; none throws on bad input.
import { clamp } from '../../core/dom.js';

export const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const GAP = 24; // CSS px between pages; must match .pages gap (--sp-5)

export const toIndex = (page) => page - 1;
export const toPage = (index) => index + 1;

/** Zero-based index from a typed one-based page number. Blank or non-numeric input gives null; out-of-range snaps to first/last. */
export function indexFromInput(value, count) {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? clamp(toIndex(Math.round(n)), 0, count - 1) : null;
}

// Spreads pair pages 1-2, 3-4, ... (no separate cover page). Reading direction only mirrors the arrangement (CSS data-dir);
// the page order and the previous/next meaning never change.
const spreadStart = (i) => i - (i % 2);

/** Zero-based indices on screen: every page (continuous), one page (single), or a spread (a lone first or last page is shown alone). */
export function visibleIndices(layout, index, count) {
  if (layout === 'continuous') return Array.from({ length: count }, (_, i) => i);
  if (layout === 'single') return [index];
  const a = spreadStart(index);
  return a + 1 < count ? [a, a + 1] : [a];
}

/** Target index for previous (-1) / next (+1). A spread steps by two and stays put at the first and last spread. */
export function stepIndex(layout, index, count, dir) {
  if (layout !== 'spread') return clamp(index + dir, 0, count - 1);
  const to = clamp(spreadStart(index) + 2 * dir, 0, spreadStart(count - 1));
  return to === spreadStart(index) ? index : to;
}

/** A usable zoom ratio (25%-400%, 0.1% steps) or null. */
export const clampZoom = (z) => (Number.isFinite(z) ? Math.round(clamp(z, ZOOMS[0], ZOOMS.at(-1)) * 1000) / 1000 : null);

/** Ratio from typed percent text ("137", "137 %", "62,5%"); anything else gives null. */
export function zoomFromInput(text) {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(String(text));
  return m ? clampZoom(Number(m[1].replace(',', '.')) / 100) : null;
}

export const nextZoom = (z, dir) => (dir > 0 ? ZOOMS.find((x) => x > z + 0.001) : ZOOMS.findLast((x) => x < z - 0.001));

/** Zoom that fits `page` ({w,h} at 100%) into `view` ({w,h}: the Reader viewport minus padding, toolbar clearance and scrollbar). */
export function fitZoom(mode, layout, view, page) {
  const cols = layout === 'spread' ? 2 : 1;
  const byWidth = (view.w - (cols - 1) * GAP) / (cols * page.w);
  return clampZoom(mode === 'width' ? byWidth : Math.min(byWidth, view.h / page.h));
}
