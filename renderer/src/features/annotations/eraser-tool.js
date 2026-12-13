// Eraser tool. While `tools.tool === 'eraser'` a pointer drag over a page marks every Opal annotation the pointer path touches (any type:
// markup, notes, text boxes, callouts, pen drawings, lines, arrows, rectangles, ellipses) and removes the marked annotations when the
// pointer is released. An annotation is erased whole; strokes are not split. Native PDF content and imported annotations are never
// hit-tested, marked or removed (they are not in the repository). Escape, pointer cancellation, a lost capture, a tool change or a
// closed document unmark and keep everything.
// Hit-testing is in layer px (screen space at scale 1): the pointer segment against each record's polylines (with the eraser radius and
// half the stroke width as tolerance) and filled boxes (text markup, note anchors, text boxes), so it is correct under page rotation and
// holds at any zoom. Outline shapes (rectangle, ellipse) are hit on their outline, not their interior.
import { bus, status } from '../../core/bus.js';
import { on } from '../../core/dom.js';
import { geometryToScreen } from './coordinates.js';

const RADIUS = 6; // eraser radius, screen px (divided by the on-screen zoom of the page)
const NOTE_REACH = 8; // a note pin's half size, layer px (same as its hit area in annotation-layer.js)

const cross = ([ax, ay], [bx, by], [cx, cy]) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
function toSegment([px, py], [ax, ay], [bx, by]) { // distance from a point to a segment (a == b gives the point distance)
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
export function segmentDistance(a, b, c, d) { // 0 when the segments cross, else the smallest endpoint-to-segment distance
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(toSegment(a, c, d), toSegment(b, c, d), toSegment(c, a, b), toSegment(d, a, b));
}

const inBox = ([x, y], [x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const boxEdges = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const ellipseOutline = ([x0, y0, x1, y1]) => Array.from({ length: 49 }, (_, i) => [(x0 + x1) / 2 + ((x1 - x0) / 2) * Math.cos((i / 48) * 2 * Math.PI), (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin((i / 48) * 2 * Math.PI)]);

const segments = (st) => (st.length === 1 ? [[st[0], st[0]]] : st.slice(1).map((q, i) => [st[i], q])); // a one-point stroke is a dot

const boxDistance = (a, b, box) => (inBox(a, box) || inBox(b, box) ? 0 : Math.min(...segments(boxEdges(box)).map(([c, d]) => segmentDistance(a, b, c, d))));

// What the eraser can touch on one record, in layer px: polylines (`strokes`, widened by `reach`) and filled `boxes`.
function target(a, t) {
  const g = geometryToScreen(a.geometry, t), boxes = [...(g.rects ?? [])], strokes = [];
  let reach = a.style.strokeWidth / 2;
  if (a.type === 'pen') strokes.push(...g.strokes);
  else if (a.type === 'line' || a.type === 'arrow') strokes.push(g.line);
  else if (a.type === 'rect') strokes.push(boxEdges(g.rect));
  else if (a.type === 'ellipse') strokes.push(ellipseOutline(g.rect));
  else if (a.type === 'comment') boxes.push(g.rect);
  else if (a.type === 'callout') { boxes.push(g.rect); strokes.push(g.line); }
  else if (a.type === 'note') { strokes.push([g.point]); reach = NOTE_REACH; }
  return { id: a.id, strokes, boxes, reach };
}

// `layers()` yields the overlay layers { docId, page (1-based), t, content, svg } of annotation-layer.js; `tools` is the reader's tool store.
export function mountEraserTool({ repo, tools, layers }) {
  let s = null; // { L, pointerId, last, r, ink: [target(a, t)], hit: Set(id), offs }

  const mark = () => { // the overlay may re-render during a drag, so the mark is reapplied on every sample
    for (const id of s.hit) s.L.content.querySelector(`.alayer__a[data-id="${id}"]`)?.classList.add('alayer__a--erase'); // ids are [A-Za-z0-9_-]
  };
  const unmark = (L) => L.content.querySelectorAll('.alayer__a--erase').forEach((n) => n.classList.remove('alayer__a--erase'));

  function end(commitIt) {
    if (!s) return;
    const { L, pointerId, hit, offs } = s;
    s = null;
    offs.forEach((off) => off());
    try { L.svg.releasePointerCapture(pointerId); } catch { /* capture already gone */ }
    unmark(L);
    if (!commitIt || !hit.size) return;
    try {
      for (const id of hit) repo.remove(L.docId, id);
      status(`Erased ${hit.size} annotation${hit.size === 1 ? '' : 's'}.`);
    } catch (err) {
      console.error('[annotations] erase failed', err);
      status('Could not erase the annotation.');
    }
  }

  function sample(e) {
    const { L } = s, r = L.svg.getBoundingClientRect(), k = L.t.width / (r.width || L.t.width);
    const p = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    const from = s.last ?? p;
    s.last = p;
    for (const { id, strokes, boxes, reach } of s.ink) {
      if (!s.hit.has(id) && (strokes.some((st) => segments(st).some(([a, b]) => segmentDistance(from, p, a, b) <= s.r + reach)) || boxes.some((bx) => boxDistance(from, p, bx) <= s.r))) s.hit.add(id);
    }
    mark();
  }

  const offs = [
    on(document, 'pointerdown', (e) => {
      if (tools.get().tool !== 'eraser' || e.button !== 0 || !e.isPrimary || s) return;
      const L = [...layers()].find((l) => l.svg.contains(e.target));
      if (!L) return;
      if (!repo.has(L.docId)) { status('Annotations are still loading for this document.'); return; }
      e.preventDefault();
      const box = L.svg.getBoundingClientRect();
      const ink = repo.list(L.docId, L.page - 1).map((a) => target(a, L.t));
      L.svg.setPointerCapture(e.pointerId);
      const mine = (fn) => (ev) => { if (s && ev.pointerId === s.pointerId) fn(ev); };
      s = { L, pointerId: e.pointerId, last: null, r: RADIUS / ((box.width / L.t.width) || 1), ink, hit: new Set(), offs: [
        on(document, 'pointermove', mine(sample)),
        on(document, 'pointerup', mine((ev) => { sample(ev); end(true); })),
        on(document, 'pointercancel', mine(() => end(false))),
        on(L.svg, 'lostpointercapture', mine(() => end(false))),
      ] };
      sample(e);
    }),
    on(document, 'keydown', (e) => { if (e.key === 'Escape' && s) { e.preventDefault(); end(false); } }),
  ];
  const unsub = tools.subscribe((st, prev) => { if (st.tool !== prev.tool) end(false); });
  bus.on('doc:closed', (id) => { if (s?.L.docId === id) end(false); });
  return () => { offs.forEach((off) => off()); unsub(); end(false); };
}
