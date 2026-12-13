// Shape tools (Line, Arrow, Rectangle, Ellipse): a drag on a rendered page adds one annotation, and Appearance changes made with
// shapes selected are applied to them. Also the one place that draws these four shapes (annotation-layer.js and the live preview).
//
// Drawing: with `tools.tool` one of the four, `.alayer` takes the pointer (reader.css) and a primary-button drag uses pointer capture on
// the page's overlay <svg>. The preview is a sibling of the annotation content (a re-render does not drop it) and is never stored.
// On pointer-up both corners go through the page transform (coordinates.js `geometryToPage`, so zoom and page rotation are handled)
// and are saved as PDF points: line/arrow `{ line: [tail, head] }`, rect/ellipse `{ rect }` with the negative drag direction normalised.
// A shape smaller than MIN_SHAPE pt (models/annotation.js) is dropped. Escape, pointercancel, a lost capture, a tool change or a
// rebuilt page layer discard the drag. The tool stays active, so shapes can be drawn one after another.
import { bus, status } from '../../core/bus.js';
import { clamp, on } from '../../core/dom.js';
import { storage } from '../../core/storage.js';
import { DEFAULT_COLOR, isDegenerate } from '../../models/annotation.js';
import { LINES } from './annotation-selection.js';
import { geometryToPage } from './coordinates.js';
import { colorHex } from './text-markup-tools.js';

const NS = 'http://www.w3.org/2000/svg';
const HEAD = 0.45; // rad: half the opening angle of an arrowhead
export const SHAPE_TOOLS = new Set(['line', 'arrow', 'rect', 'ellipse']); // tool ids equal the annotation types
export const DEFAULT_WIDTH = 2; // pt, = Settings > Annotations default stroke thickness; tools.strokeWidth overrides it
const round = (n) => Math.round(n * 100) / 100; // stable stored values, free of float noise from the screen round trip

export const svgEl = (tag, attrs = {}, ...kids) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
};
export const strokeAttrs = (color, width) => ({ fill: 'none', stroke: color, 'stroke-width': Math.max(width, 0.5), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

// The outline of a line, arrow (its whole shaft) or rectangle/ellipse in whichever space the caller passes; visual and hit shape share it.
export function shapeBody(type, g, attrs) {
  if (LINES.has(type)) return [svgEl('line', { x1: g.line[0][0], y1: g.line[0][1], x2: g.line[1][0], y2: g.line[1][1], ...attrs })];
  const [x0, y0, x1, y1] = g.rect;
  return [type === 'ellipse'
    ? svgEl('ellipse', { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: (x1 - x0) / 2, ry: (y1 - y0) / 2, ...attrs })
    : svgEl('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, ...attrs })];
}

// What is drawn: as shapeBody, but an arrow is a shaft ending at the base of a filled triangular head, so it is distinct from a line.
export function shapeVisual(type, g, attrs) {
  if (type !== 'arrow') return shapeBody(type, g, attrs);
  const [[x0, y0], [x1, y1]] = g.line;
  const a = Math.atan2(y1 - y0, x1 - x0);
  const len = Math.min(Math.max(8, attrs['stroke-width'] * 4), Math.hypot(x1 - x0, y1 - y0)); // never longer than the arrow itself
  const side = (d) => [x1 - len * Math.cos(a + d), y1 - len * Math.sin(a + d)];
  const base = [x1 - len * Math.cos(HEAD) * Math.cos(a), y1 - len * Math.cos(HEAD) * Math.sin(a)];
  return [...shapeBody('line', { line: [[x0, y0], base] }, attrs),
    svgEl('polygon', { points: [side(HEAD), [x1, y1], side(-HEAD)].join(' '), ...attrs, fill: attrs.stroke })];
}

// `layers()` yields the overlay layers { docId, page (1-based), t, svg } of annotation-layer.js; `tools` is the reader's tool store.
export function mountShapeTools({ repo, tools, layers }) {
  if (!(tools.get().strokeWidth > 0)) tools.set({ strokeWidth: DEFAULT_WIDTH });
  let drag = null; // { L, pointerId, type, a, b (layer px, clamped to the page), node }
  let picked = { docId: null, ids: [] }; // the latest selection reported by the overlay

  const point = (L, e) => { // client px -> layer px; measured from the element, so it holds at any zoom
    const r = L.svg.getBoundingClientRect();
    const k = L.t.width / (r.width || L.t.width);
    return [clamp((e.clientX - r.left) * k, 0, L.t.width), clamp((e.clientY - r.top) * k, 0, L.t.height)];
  };
  const shape = (type, a, b) => (LINES.has(type) ? { line: [a, b] } : { rect: [...a, ...b] }); // rect corners: normalised by geometryToPage
  const look = () => { const { color, opacity, strokeWidth } = tools.get(); return { color: colorHex(color) ?? DEFAULT_COLOR, opacity: opacity ?? 1, strokeWidth }; };

  function preview() {
    const { color, opacity, strokeWidth } = look();
    const { L, type, a, b } = drag;
    const node = svgEl('g', { class: 'alayer__ink', opacity }, ...shapeVisual(type, shape(type, a, b), strokeAttrs(color, strokeWidth)));
    drag.node?.remove();
    L.svg.append(drag.node = node);
  }
  function cancel() {
    if (!drag) return;
    try { drag.L.svg.releasePointerCapture(drag.pointerId); } catch { /* capture already gone */ }
    drag.node?.remove();
    drag = null;
  }
  function commit({ L, type, a, b }) {
    if (![...layers()].includes(L)) return; // the page was re-rendered or released during the drag
    const g = geometryToPage(shape(type, a, b), L.t);
    const geometry = g.line ? { line: g.line.map((p) => p.map(round)) } : { rect: g.rect.map(round) };
    if (isDegenerate(type, geometry)) { status('That shape is too small, so nothing was added.'); return; }
    const { color, opacity, strokeWidth } = look();
    const author = String(storage.get('settings', {})?.author ?? '').trim();
    try {
      repo.add(L.docId, { type, pageIndex: L.page - 1, geometry, color, opacity, style: { strokeWidth }, author: author || undefined });
    } catch (err) {
      console.error('[annotations] shape failed', err);
      status('Could not add the shape. Annotations may still be loading.');
    }
  }

  // Appearance with shapes selected (Select tool): the ribbon sets the same tools values that new shapes use.
  function restyle(s, prev) {
    const patch = {};
    if (s.color !== prev.color && colorHex(s.color)) patch.color = colorHex(s.color);
    if (s.opacity !== prev.opacity) patch.opacity = s.opacity;
    if (s.strokeWidth !== prev.strokeWidth) patch.style = { strokeWidth: s.strokeWidth };
    if (!Object.keys(patch).length || !repo.has(picked.docId) || ![...layers()].some((L) => L.docId === picked.docId)) return; // also ignores a selection left in a tab that is not shown
    for (const id of picked.ids) {
      if (!SHAPE_TOOLS.has(repo.get(picked.docId, id)?.type)) continue;
      try { repo.update(picked.docId, id, patch); } catch (err) { console.error('[annotations] restyle failed', err); status('Could not change the shape.'); }
    }
  }

  const offs = [
    on(document, 'pointerdown', (e) => {
      const { tool } = tools.get();
      if (e.button !== 0 || drag || !SHAPE_TOOLS.has(tool)) return;
      const L = [...layers()].find((l) => l.svg === e.target.closest?.('.alayer'));
      if (!L) return;
      e.preventDefault(); // no text selection or focus change underneath
      L.svg.setPointerCapture(e.pointerId);
      const a = point(L, e);
      drag = { L, pointerId: e.pointerId, type: tool, a, b: a, node: null };
    }),
    on(document, 'pointermove', (e) => { if (drag && e.pointerId === drag.pointerId) { drag.b = point(drag.L, e); preview(); } }),
    on(document, 'pointerup', (e) => { if (drag && e.pointerId === drag.pointerId) { const d = drag; cancel(); commit(d); } }),
    on(document, 'pointercancel', (e) => { if (drag && e.pointerId === drag.pointerId) cancel(); }),
    on(document, 'lostpointercapture', (e) => { if (drag && e.pointerId === drag.pointerId) cancel(); }),
    on(document, 'keydown', (e) => { if (e.key === 'Escape' && drag) { e.preventDefault(); cancel(); } }),
    bus.on('annotations:selected', (s) => { picked = s; }),
    tools.subscribe((s, prev) => {
      if (s.tool !== prev.tool) cancel();
      if (s.tool === 'select') restyle(s, prev);
    }),
  ];
  return () => offs.forEach((off) => off());
}
