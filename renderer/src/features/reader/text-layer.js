// PDF.js text layer for one rendered page (public TextLayer API) plus search highlight painting.
// The layer lives in `.page__text` at scale 1 and is scaled by the page's CSS zoom, so it stays aligned under zoom; the page's own
// /Rotate comes from the viewport. Text content is requested un-normalised so every span holds exactly the item string the search
// index (features/reader/search.js) was built from: item i of the index is span i of the layer.
import { TextLayer } from '../../../vendor/pdfjs/build/pdf.mjs';
import { alignTextLayer } from './glyph-align.js';

export const TEXT_OPTIONS = Object.freeze({ disableNormalization: true });
const divs = new WeakMap(); // layer container -> its spans, set once the layer finished rendering

// Fills `container` with selectable text for `proxy`; calls onReady when the spans exist. Returns a cancel function.
// A page whose text cannot be read simply has no text layer: it must never fail the page render.
export function fillTextLayer({ proxy, container, viewport }, onReady) {
  let layer = null, cancelled = false;
  (async () => {
    const content = await proxy.getTextContent(TEXT_OPTIONS);
    if (cancelled) return;
    layer = new TextLayer({ textContentSource: content, container, viewport });
    await layer.render();
    if (cancelled) return;
    // Best effort: on failure the layer keeps PDF.js's approximate character positions.
    await alignTextLayer(proxy, content, layer.textDivs, container).catch((err) => console.warn('[text-layer] glyph alignment failed', err));
    if (cancelled) return;
    divs.set(container, layer.textDivs);
    onReady();
  })().catch(() => {});
  return () => { cancelled = true; layer?.cancel(); };
}

/** Empties a built (or building, once cancelled) layer; textRange() returns null for it until it is filled again. */
export function clearTextLayer(container) {
  divs.delete(container);
  container.replaceChildren();
}

export const releaseTextLayers = () => TextLayer.cleanup(); // PDF.js keeps measuring canvases between layers

// The text node and offset of character `i` of one item's span (glyph-align.js splits a span into several nodes).
function charAt(span, i) {
  const walk = span && document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let n = walk?.nextNode(); n; n = walk.nextNode()) {
    if (i < n.length) return [n, i];
    i -= n.length;
  }
  return null;
}

// DOM Range from item `a` (offset `oa`) to the source character starting at `ob` in item `b`; null while the layer is not ready.
export function textRange(container, a, oa, b, ob) {
  const spans = divs.get(container);
  const from = charAt(spans?.[a], oa), to = charAt(spans?.[b], ob);
  if (!from || !to) return null; // layer not ready, or it disagrees with the index: skip this match
  const r = new Range();
  r.setStart(...from);
  r.setEnd(to[0], to[1] + (to[0].data.codePointAt(to[1]) > 0xffff ? 2 : 1));
  return r;
}

// CSS Custom Highlight API (Chromium): paints ranges without touching the DOM, so a user's text selection is never disturbed.
export function highlight(all, current) {
  CSS.highlights.set('opal-find', new Highlight(...all));
  const now = new Highlight(...current);
  now.priority = 1; // above the other matches where they overlap
  CSS.highlights.set('opal-find-current', now);
}
export function clearHighlight() {
  CSS.highlights.delete('opal-find');
  CSS.highlights.delete('opal-find-current');
}
