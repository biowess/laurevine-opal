// Text markup tools (Highlight, Underline, Strikethrough, Squiggly). They turn the user's text selection in the PDF.js text layer
// into annotations; the PDF text itself is never touched. Rendering lives in annotation-layer.js, storage in the repository.
//
// A selection is read per page: the selected characters of each text item in that page's `.page__text` (placed on the PDF's glyphs by
// features/reader/glyph-align.js) are measured as one box, and each
// on-screen box becomes one quad in PDF points (coordinates.js `toPage`) in QuadPoints order (top-left, top-right, bottom-left,
// bottom-right as the text reads on screen, so the order survives page rotation). One annotation per page carries all its quads
// (a contiguous run of text); a selection over several pages gets one annotation per page sharing a `group` id.
// The selected text is kept as `quote` metadata only. The selection is cleared after the annotations were added; Escape cancels it.
import { status } from '../../core/bus.js';
import { on } from '../../core/dom.js';
import { allSelectedId } from '../reader/select-all.js';
import { storage } from '../../core/storage.js';
import { newAnnotationId } from '../../models/annotation.js';

export const MARKUP_TOOLS = new Set(['highlight', 'underline', 'strike', 'squiggly']); // tool ids equal the annotation types
export const PALETTE = Object.freeze({ yellow: '#ffe066', green: '#a5dc7b', blue: '#86cbf5', pink: '#f6a8c4' }); // = --mark-* in styles/tokens.css
/** Annotation colour for a ribbon colour: a palette name, or a #rrggbb picked with More colors; undefined for anything else. */
export const colorHex = (c) => PALETTE[c] ?? (/^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : undefined);
const MIN = 0.5; // pt: a quad thinner than this in either direction is not markup
const round = (n) => Math.round(n * 100) / 100; // stable stored values, free of float noise from the screen round trip

// Selected text of one text layer: one client rect and string per text item (an item's span may hold one node per glyph).
function selectedIn(container, range) {
  const items = new Map(); // item span -> { part: Range over its selected characters, text }
  const walk = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!range.intersectsNode(n)) continue;
    const a = n === range.startContainer ? range.startOffset : 0;
    const b = n === range.endContainer ? range.endOffset : n.length;
    if (b <= a) continue;
    const span = n.parentElement.closest('span');
    let item = items.get(span);
    if (!item) {
      items.set(span, item = { part: new Range(), text: '' });
      item.part.setStart(n, a);
    }
    item.part.setEnd(n, b);
    item.text += n.data.slice(a, b);
  }
  // shortcut: text items are joined with a space, so a word split over two items gets one; the quote is only context metadata.
  const all = [...items.values()];
  return { rects: all.map((i) => i.part.getBoundingClientRect()), quote: all.map((i) => i.text).join(' ').replace(/\s+/g, ' ').trim() };
}

// One screen box -> a quad in PDF points, or null when it has no area.
function toQuad(L, box, c) {
  const k = L.t.width / (box.width || L.t.width);
  const p = (x, y) => L.t.toPage((x - box.left) * k, (y - box.top) * k);
  const q = [p(c.left, c.top), p(c.right, c.top), p(c.left, c.bottom), p(c.right, c.bottom)].flat();
  if (!q.every(Number.isFinite)) return null;
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  const rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return rect[2] - rect[0] >= MIN && rect[3] - rect[1] >= MIN ? { quad: q.map(round), rect: rect.map(round) } : null;
}

// `layers()` yields the page overlay layers { docId, page (1-based), t, svg } of annotation-layer.js; `tools` is the reader's tool store.
// Returns { commit(type, colorId?), unmount }: commit marks the current selection and is also the Reader context menu's entry point (true when added).
export function mountTextMarkup({ repo, tools, layers }) {
  const saved = storage.get('markup', {}); // the default colour and opacity survive restarts
  tools.set({
    color: colorHex(saved?.color) ? saved.color : tools.get().color,
    opacity: typeof saved?.opacity === 'number' && saved.opacity >= 0.1 && saved.opacity <= 1 ? saved.opacity : (tools.get().opacity ?? 1),
  });

  function commit(type, colorId = tools.get().color) {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    if (allSelectedId()) { status('Select less text to mark up.'); return false; } // only the rendered pages could be marked
    const range = sel.getRangeAt(0); // Chromium keeps one range per selection
    const pages = [];
    for (const L of layers()) {
      const container = L.svg.parentElement.parentElement.querySelector('.page__text');
      if (!container || !range.intersectsNode(container)) continue;
      const { rects, quote } = selectedIn(container, range);
      const box = L.svg.getBoundingClientRect();
      const found = rects.map((c) => toQuad(L, box, c)).filter(Boolean);
      if (found.length) pages.push({ L, found, quote });
    }
    if (!pages.length) { status('Nothing to mark up in the selection.'); return false; } // no text under the selection: no zero-area annotation
    const { opacity } = tools.get();
    const group = pages.length > 1 ? newAnnotationId() : undefined;
    try {
      for (const { L, found, quote } of pages) {
        repo.add(L.docId, {
          type, pageIndex: L.page - 1, color: colorHex(colorId) ?? PALETTE.yellow, opacity, quote, group,
          geometry: { rects: found.map((f) => f.rect), quads: found.map((f) => f.quad) },
        });
      }
    } catch (err) {
      console.error('[annotations] markup failed', err);
      status('Could not add the markup. Annotations may still be loading.');
      return false; // the selection stays, so the user can retry
    }
    sel.removeAllRanges();
    return true;
  }

  const offs = [
    // The selection is final when the pointer is released over the reader; the toolbar and dialogs never commit.
    on(document, 'pointerup', (e) => {
      const { tool } = tools.get();
      if (e.button === 0 && MARKUP_TOOLS.has(tool) && e.target.closest?.('.workspace__canvas')) commit(tool);
    }),
    on(document, 'keydown', (e) => {
      if (e.key === 'Escape' && MARKUP_TOOLS.has(tools.get().tool) && !getSelection().isCollapsed) getSelection().removeAllRanges();
    }),
  ];
  const unsub = tools.subscribe((s, prev) => {
    if (s.tool !== prev.tool && MARKUP_TOOLS.has(s.tool)) commit(s.tool); // text selected first, tool chosen after
    if (s.color !== prev.color || s.opacity !== prev.opacity) storage.set('markup', { color: s.color, opacity: s.opacity });
  });
  return { commit, unmount: () => { offs.forEach((off) => off()); unsub(); } };
}
