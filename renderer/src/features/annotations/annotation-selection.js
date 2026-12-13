// Selection state and geometry helpers for the annotation overlay (annotation-layer.js). Pure data: no DOM, no repository, no page
// transform. Geometry has the shapes of models/annotation.js; every helper works in whichever space the caller passes (PDF points or
// screen px) unless it says otherwise.
import { geometryToPage, normalizeRect } from './coordinates.js';

export const MARKUP = new Set(['highlight', 'underline', 'strike', 'squiggly']); // anchored to text: selectable, never moved or resized
export const MOVABLE = new Set(['note', 'comment', 'callout', 'pen', 'line', 'arrow', 'rect', 'ellipse']);
export const RESIZABLE = new Set(['comment', 'callout', 'pen', 'line', 'arrow', 'rect', 'ellipse']);
export const LINES = new Set(['line', 'arrow']); // two-point shapes: resized by their endpoints, not by a bounding box
export const TEXTED = new Set(['note', 'comment', 'callout']); // carry plain-text content edited in note-tools.js
export const NOTE = 18; // sticky note icon: a fixed square (layer px at 100%) drawn right of and below its anchor point

// One selection per document. It stays on one page (the overlay edits one page's transform at a time), so adding an
// annotation from another page starts a new selection. `onChange(ids)` runs only when the set really changed.
export function createSelection(onChange) {
  const ids = new Set();
  let page = -1;
  const change = (fn) => {
    const before = [...ids].join();
    fn();
    if ([...ids].join() !== before) onChange([...ids]);
  };
  return {
    has: (id) => ids.has(id),
    ids: () => [...ids],
    pick: (rec, additive = false) => change(() => {
      if (!additive || rec.pageIndex !== page) ids.clear();
      page = rec.pageIndex;
      ids.add(rec.id);
    }),
    drop: (id) => change(() => ids.delete(id)),
    clear: () => change(() => ids.clear()),
    prune: (valid) => change(() => { for (const id of ids) if (!valid.has(id)) ids.delete(id); }),
  };
}

// ---- Geometry ----
// Every point of a geometry (a callout has both a rect and a leader line).
const points = (g) => [
  ...(g.rects ?? []).flatMap((r) => [[r[0], r[1]], [r[2], r[3]]]),
  ...(g.rect ? [[g.rect[0], g.rect[1]], [g.rect[2], g.rect[3]]] : []),
  ...(g.point ? [g.point] : []), ...(g.line ?? []), ...(g.strokes ?? []).flat(),
];

// [x0, y0, x1, y1] around every point of a geometry. A loop, not Math.min(...), so a huge pen stroke cannot overflow the call stack.
export function boundsOf(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points(g)) {
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  return b;
}
export const unionBounds = (list) => list.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);

// coordinates.js maps whole geometries through a transform's toPage/rectToPage only, so a pair of per-axis functions reuses it
// (the name is the transform's, the space is the caller's).
const mapAxes = (g, fx, fy) => geometryToPage(g, {
  toPage: (x, y) => [fx(x), fy(y)],
  rectToPage: (r) => normalizeRect([fx(r[0]), fy(r[1]), fx(r[2]), fy(r[3])]),
});
export const translateGeometry = (g, dx, dy) => mapAxes(g, (x) => x + dx, (y) => y + dy);

// Maps a geometry from bounds `from` onto bounds `to`. An axis where `from` has no extent (a straight pen line) is only shifted.
export function scaleGeometry(g, from, to) {
  const axis = (a0, a1, b0, b1) => (a1 > a0 ? (v) => b0 + ((v - a0) * (b1 - b0)) / (a1 - a0) : (v) => v + b0 - a0);
  return mapAxes(g, axis(from[0], from[2], to[0], to[2]), axis(from[1], from[3], to[1], to[3]));
}

// ---- Hit-testing and resize handles (screen space) ----
export const hitRects = (rects, [x, y]) => rects.some((r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]);

const GRID = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };

// The point of a callout's text box where its leader starts: the nearest box edge point to the tip, or the centre when the tip is inside.
export function attach(r, [x, y]) {
  if (x > r[0] && x < r[2] && y > r[1] && y < r[3]) return [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  return [Math.min(r[2], Math.max(r[0], x)), Math.min(r[3], Math.max(r[1], y))];
}

// Handles for a type: a line's or arrow's two endpoints (so it can be resized without a degenerate box), otherwise the eight points of bounds `b`.
// A callout gets the eight points of its text box (not of box plus leader) and one `tip` handle at the end of the leader.
export function handlePoints(type, g, b) {
  if (LINES.has(type)) return [{ name: 'tail', x: g.line[0][0], y: g.line[0][1] }, { name: 'head', x: g.line[1][0], y: g.line[1][1] }];
  const box = type === 'callout' ? boundsOf({ rect: g.rect }) : b;
  const grid = Object.entries(GRID).map(([name, [u, v]]) => ({ name, x: box[0] + u * (box[2] - box[0]), y: box[1] + v * (box[3] - box[1]) }));
  return type === 'callout' ? [...grid, { name: 'tip', x: g.line[1][0], y: g.line[1][1] }] : grid;
}

// Bounds `b` with the edges named by an eight-way handle moved to point p, normalised and kept at least `min` wide and tall.
export function resizeBounds(b, name, [x, y], min) {
  const [x0, y0, x1, y1] = normalizeRect([name.includes('w') ? x : b[0], name.includes('n') ? y : b[1], name.includes('e') ? x : b[2], name.includes('s') ? y : b[3]]);
  return [x0, y0, Math.max(x1, x0 + min), Math.max(y1, y0 + min)];
}
