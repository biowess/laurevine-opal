// Freehand Pen tool. While `tools.tool === 'pen'` a pointer drag on a rendered page draws one stroke. The stroke is captured on the
// page's overlay <svg> with pointer capture, drawn as a live preview (never stored), then simplified and committed as a `pen`
// annotation { strokes: [[[x, y], ...]] } in PDF points (coordinates.js `toPage`, so it holds under zoom and page rotation).
// Only a finished stroke reaches the repository. Escape, pointer cancellation, a lost capture or a closed document discards it.
// The tool never reads or changes PDF content or imported annotations; it only adds Opal records.
//
// Pressure: a pen-type pointer that reports pressure scales the whole stroke's width by its mean pressure; mouse, touch and
// pens without pressure use the plain width. shortcut: one width per stroke, not per point; upgrade by storing widths per point.
import { bus, status } from '../../core/bus.js';
import { clamp, on } from '../../core/dom.js';
import { storage } from '../../core/storage.js';
import { DEFAULT_COLOR } from '../../models/annotation.js';
import { colorHex } from './text-markup-tools.js';

const NS = 'http://www.w3.org/2000/svg';
const DEFAULT_WIDTH = 2; // pt, = Settings > Annotations default stroke thickness; tools.strokeWidth overrides it when a control sets it
const TOLERANCE = 0.2; // pt: well under a pixel at normal zoom, so simplification is not visible
const MAX_RAW = 50000; // captured points per stroke; further movement is ignored (the model allows 100000)
const round = (n) => Math.round(n * 100) / 100;

// Ramer-Douglas-Peucker, iterative (a long stroke must not overflow the call stack). Keeps corners and curve shape within `tol`.
export function simplify(pts, tol = TOLERANCE) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, len = Math.hypot(dx, dy);
    let far = -1, worst = tol;
    for (let i = a + 1; i < b; i += 1) {
      const [px, py] = pts[i];
      const d = len ? Math.abs(dx * (py - ay) - dy * (px - ax)) / len : Math.hypot(px - ax, py - ay); // distance to the chord (or to the point if a == b)
      if (d > worst) { worst = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; todo.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// `layers()` yields the overlay layers { docId, page (1-based), t, svg } of annotation-layer.js; `tools` is the reader's tool store.
export function mountInkTool({ repo, tools, layers }) {
  let s = null; // the stroke being drawn: { L, pointerId, pts (layer px), pressure { sum, n }, el, d, offs }

  function end(commitIt) {
    if (!s) return;
    const { L, pointerId, el, offs, pts, pressure } = s;
    s = null;
    offs.forEach((off) => off());
    el.remove();
    try { L.svg.releasePointerCapture(pointerId); } catch { /* capture already gone */ }
    if (!commitIt || !pts.length) return;
    const { color, opacity, strokeWidth } = tools.get();
    const base = typeof strokeWidth === 'number' && strokeWidth > 0 ? strokeWidth : DEFAULT_WIDTH;
    const width = pressure.n ? clamp(base * (0.5 + pressure.sum / pressure.n), base * 0.25, base * 2) : base;
    const strokes = [simplify(pts.map(([x, y]) => L.t.toPage(x, y))).map(([x, y]) => [round(x), round(y)])];
    const author = String(storage.get('settings', {})?.author ?? '').trim();
    try {
      repo.add(L.docId, {
        type: 'pen', pageIndex: L.page - 1, geometry: { strokes }, color: colorHex(color) ?? DEFAULT_COLOR,
        opacity: opacity ?? 1, style: { strokeWidth: round(width) }, author: author || undefined,
      });
    } catch (err) {
      console.error('[annotations] ink failed', err);
      status('Could not add the drawing. Annotations may still be loading.');
    }
  }

  function add(e) { // one pointer sample (and its coalesced ones) -> layer px, kept on the page
    const L = s.L, r = L.svg.getBoundingClientRect(), k = L.t.width / (r.width || L.t.width);
    const coalesced = e.getCoalescedEvents?.() ?? [];
    for (const c of coalesced.length ? coalesced : [e]) {
      if (s.pts.length >= MAX_RAW) return;
      const p = [clamp((c.clientX - r.left) * k, 0, L.t.width), clamp((c.clientY - r.top) * k, 0, L.t.height)];
      const last = s.pts[s.pts.length - 1];
      if (last && last[0] === p[0] && last[1] === p[1]) continue;
      s.pts.push(p);
      s.d += `${s.pts.length === 1 ? 'M' : 'L'}${p[0]} ${p[1]}`;
      if (e.pointerType === 'pen' && c.pressure > 0) { s.pressure.sum += c.pressure; s.pressure.n += 1; }
    }
    s.el.setAttribute('d', s.pts.length === 1 ? `${s.d}L${s.pts[0][0]} ${s.pts[0][1]}` : s.d); // a lone point is drawn as a dot (round caps)
  }

  const offs = [
    on(document, 'pointerdown', (e) => {
      if (tools.get().tool !== 'pen' || e.button !== 0 || !e.isPrimary || s) return;
      const L = [...layers()].find((l) => l.svg.contains(e.target));
      if (!L) return;
      if (!repo.has(L.docId)) { status('Annotations are still loading for this document.'); return; }
      e.preventDefault(); // no text selection or focus change from the page underneath
      const { color, opacity, strokeWidth } = tools.get();
      const el = document.createElementNS(NS, 'path');
      for (const [k, v] of Object.entries({ class: 'alayer__ink', fill: 'none', stroke: colorHex(color) ?? DEFAULT_COLOR, 'stroke-width': strokeWidth > 0 ? strokeWidth : DEFAULT_WIDTH, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: opacity ?? 1 })) el.setAttribute(k, v);
      L.svg.append(el); // a sibling of the annotation content, so a re-render does not drop the preview
      L.svg.setPointerCapture(e.pointerId);
      const mine = (fn) => (ev) => { if (s && ev.pointerId === s.pointerId) fn(ev); };
      s = { L, pointerId: e.pointerId, pts: [], pressure: { sum: 0, n: 0 }, el, d: '', offs: [
        on(document, 'pointermove', mine(add)),
        on(document, 'pointerup', mine((ev) => { add(ev); end(true); })),
        on(document, 'pointercancel', mine(() => end(false))),
        on(L.svg, 'lostpointercapture', mine(() => end(false))), // the page was released or re-rendered under the pointer
      ] };
      add(e);
    }),
    on(document, 'keydown', (e) => { if (e.key === 'Escape' && s) { e.preventDefault(); end(false); } }),
  ];
  const unsub = tools.subscribe((st, prev) => { if (st.tool !== prev.tool) end(false); }); // switching tools mid-stroke discards it
  bus.on('doc:closed', (id) => { if (s?.L.docId === id) end(false); });
  return () => { offs.forEach((off) => off()); unsub(); end(false); };
}
