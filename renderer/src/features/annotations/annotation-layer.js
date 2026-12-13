// Annotation overlay: one SVG per rendered PDF page, mounted in the page's `.page__notes` container (pdf/page-renderer.js) through
// the bus events 'page:rendered' / 'page:released'. It reads annotations from the shared repository, draws them in scale-1 CSS px
// (the page's CSS zoom scales the whole layer) using the transform in coordinates.js, and writes back only committed PDF-point geometry.
//
// Stacking and input: `.page__notes` sits above the canvas and the text layer but ignores the pointer. Only the hit shapes of
// non-markup annotations (stroke or area) and the selection handles take pointer events, and only while the Select tool is active, so text
// selection and Hand-tool panning pass through everything else. Markup (highlight, underline, ...) lies on text, so it is selected by
// a plain click (no text selection made) via a geometric hit-test instead of capturing the pointer.
// Markup is drawn from its quads (PDF QuadPoints, models/annotation.js); records without quads use their rects as quads.
// Drag previews live in `layer.preview` (PDF points) and are never persisted; pointer-up commits them with repo.update.
// While the Pen or Eraser tool is active the whole page overlay takes the pointer (reader.css) and those two modules draw / erase on it.
// Emits bus 'annotations:selected' { docId, ids } whenever a document's selection changes (for panels).
import { bus, status } from '../../core/bus.js';
import { clamp, on } from '../../core/dom.js';
import { fromViewport, geometryToScreen, normalizeRect } from './coordinates.js';
import { LINES, MARKUP, MOVABLE, NOTE, RESIZABLE, TEXTED, attach, boundsOf, createSelection, handlePoints, hitRects, resizeBounds, scaleGeometry, translateGeometry, unionBounds } from './annotation-selection.js';
import { mountEraserTool } from './eraser-tool.js';
import { mountInkTool } from './ink-tool.js';
import { clearMarginComments, renderMarginComments } from './margin-comments.js';
import { mountNoteTools } from './note-tools.js';
import { mountShapeTools, shapeBody, shapeVisual, strokeAttrs, svgEl } from './shape-tools.js';
import { mountTextMarkup } from './text-markup-tools.js';

const HANDLE = 8, HIT = 10, PAD = 3, MIN = 2, SLOP = 3; // screen px (divided by zoom where drawn)
const NAMES = { highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', squiggly: 'Squiggly underline', note: 'Sticky note', comment: 'Text comment', callout: 'Callout', pen: 'Pen drawing', line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse' };
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// ---- Drawing (screen-space geometry in, SVG nodes out) ----
const path = (pts) => `M${(pts.length === 1 ? [pts[0], pts[0]] : pts).map((p) => p.join(' ')).join('L')}`;
const wave = ([ax, ay], [bx, by]) => { // zigzag along the line a -> b, 1.2 px either side of it
  const len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len;
  const pts = [];
  for (let d = 0, up = true; d < len; d += 2.5, up = !up) {
    const o = up ? -1.2 : 1.2;
    pts.push([ax + ux * d - uy * o, ay + uy * d + ux * o]);
  }
  return [...pts, [bx, by]];
};
const mid = ([ax, ay], [bx, by]) => [(ax + bx) / 2, (ay + by) / 2];
// A markup geometry as screen quads [top-left, top-right, bottom-left, bottom-right] (a rect's top is its larger PDF y).
const quadsToScreen = (geo, t) => (geo.quads ?? geo.rects.map(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0]))
  .map((q) => [t.toScreen(q[0], q[1]), t.toScreen(q[2], q[3]), t.toScreen(q[4], q[5]), t.toScreen(q[6], q[7])]);

// The outline shape(s) of pen and of the drawn shapes (shape-tools.js); the visual and its hit shape share it.
const body = (type, g, attrs) => (type === 'pen' ? g.strokes.map((s) => svgEl('path', { d: path(s), ...attrs })) : shapeBody(type, g, attrs));

// Text box of a comment or callout: plain text in an HTML box inside the SVG (so it wraps); textContent only, never markup.
function textBox(color, style, text, [x0, y0, x1, y1]) {
  const div = document.createElement('div');
  div.className = 'alayer__txt';
  div.textContent = text;
  div.style.background = color;
  div.style.fontSize = `${style.fontSize}px`;
  return svgEl('foreignObject', { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, div);
}

function visual({ type, color, style, text }, g) {
  const line = strokeAttrs(color, style.strokeWidth);
  if (MARKUP.has(type)) {
    return g.quads.map(([tl, tr, bl, br]) => {
      if (type === 'highlight') return svgEl('polygon', { class: 'alayer__mark', points: [tl, tr, br, bl].join(' '), fill: color });
      const [a, b] = type === 'strike' ? [mid(tl, bl), mid(tr, br)] : [bl, br]; // along the text: bottom edge, or the middle line
      return svgEl('path', { d: path(type === 'squiggly' ? wave(a, b) : [a, b]), ...line });
    });
  }
  if (type === 'note') {
    const [x, y] = g.point;
    const nodes = [];
    if (g.rects?.length) {
      for (const [rx0, ry0, rx1, ry1] of g.rects) {
        nodes.push(svgEl('rect', { class: 'alayer__note-mark', x: rx0, y: ry0, width: rx1 - rx0, height: ry1 - ry0, rx: 1.5, fill: color }));
        nodes.push(svgEl('line', { class: 'alayer__note-line', x1: rx0, y1: ry1, x2: rx1, y2: ry1, stroke: color }));
      }
    } else {
      nodes.push(svgEl('circle', { class: 'alayer__note-dot', cx: x, cy: y, r: 4, fill: color }));
    }
    return nodes;
  }
  if (type === 'comment') return [textBox(color, style, text, g.rect)];
  if (type === 'callout') { // leader first so the box covers its start; the tip dot marks the anchored point
    const [[ax, ay], [tx, ty]] = g.line;
    return [svgEl('line', { class: 'alayer__lead', x1: ax, y1: ay, x2: tx, y2: ty }), svgEl('circle', { class: 'alayer__tip', cx: tx, cy: ty, r: 3, fill: color }), textBox(color, style, text, g.rect)];
  }
  return type === 'pen' ? body(type, g, line) : shapeVisual(type, g, line); // line, arrow (with its filled head), rect, ellipse
}

const bbox = (type, g) => (type === 'note' ? [g.point[0], g.point[1], g.point[0] + NOTE, g.point[1] + NOTE] : boundsOf(g));

export function mountAnnotationLayer({ repo, active = () => true, tools, events = bus }) {
  const layers = new Map(); // `${docId}:${page}` -> layer { docId, page (1-based), t, box, svg, content, preview, drag, focusId, off }
  const selections = new Map(); // docId -> selection
  let markup = null; // text-markup-tools.js: { commit } for the current text selection
  let notes = null; // note-tools.js: creation and the text editor of sticky notes, text comments and callouts
  let zoom = 1; // the document's CSS zoom: keeps hit widths, handles and the selection box a constant size on screen
  let hoveredNoteId = null; // synced between margin pin and page anchor

  const selFor = (docId) => {
    if (!selections.has(docId)) {
      selections.set(docId, createSelection((ids) => { renderDoc(docId); bus.emit('annotations:selected', { docId, ids }); }));
    }
    return selections.get(docId);
  };
  const renderDoc = (docId) => { for (const L of layers.values()) if (L.docId === docId) render(L); };

  function render(L) {
    const sel = selFor(L.docId);
    const recs = repo.has(L.docId) ? repo.list(L.docId, L.page - 1) : [];
    const focus = L.focusId ?? (L.svg.contains(document.activeElement) ? document.activeElement.dataset.id : null);
    L.focusId = null;
    const single = recs.filter((r) => sel.has(r.id)).length === 1;
    const items = [], deco = [], handles = [];
    for (const rec of recs) {
      const g = geometryToScreen(L.preview.get(rec.id) ?? rec.geometry, L.t);
      if (MARKUP.has(rec.type)) g.quads = quadsToScreen(rec.geometry, L.t); // markup is never dragged, so it has no preview
      const area = ([x0, y0, x1, y1]) => svgEl('rect', { class: 'alayer__hit alayer__hit--area', x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
      const hit = rec.type === 'note'
        ? (g.rects?.length ? g.rects.map(area) : [area([g.point[0] - 8, g.point[1] - 8, g.point[0] + 8, g.point[1] + 8])])
        : rec.type === 'comment' ? [area(g.rect)]
          : rec.type === 'callout' ? [area(g.rect), svgEl('line', { class: 'alayer__hit', x1: g.line[0][0], y1: g.line[0][1], x2: g.line[1][0], y2: g.line[1][1], 'stroke-width': HIT / zoom })]
            : MARKUP.has(rec.type) ? [] : body(rec.type, g, { class: 'alayer__hit', 'stroke-width': Math.max(rec.style.strokeWidth, HIT / zoom) });
      const label = `${NAMES[rec.type]}${TEXTED.has(rec.type) && rec.text ? `: ${rec.text.slice(0, 60)}` : ''}, page ${L.page}`;
      const tip = TEXTED.has(rec.type) && rec.text ? [svgEl('title', {}, rec.text.slice(0, 500))] : []; // native hover text (plain)
      const isHovered = rec.type === 'note' && hoveredNoteId === rec.id;
      const isBlend = MARKUP.has(rec.type) || (rec.type === 'note' && Boolean(g.rects?.length));
      items.push(svgEl('g', { class: `alayer__a${isBlend ? ' alayer__a--blend' : ''}${isHovered ? ' is-hovered' : ''}`, 'data-id': rec.id, tabindex: 0, role: 'button', 'aria-pressed': String(sel.has(rec.id)), 'aria-label': label, opacity: rec.opacity }, ...tip, ...visual(rec, g), ...hit));
      if (rec.type === 'note' && (isHovered || sel.has(rec.id))) {
        const ax = g.rects?.length ? Math.max(...g.rects.map((r) => r[2])) : g.point[0] + 4;
        const ay = g.point[1];
        deco.push(svgEl('line', { class: 'alayer__guide', x1: ax, y1: ay, x2: L.t.width, y2: ay, stroke: rec.color }));
      }
      if (!sel.has(rec.id)) continue;
      if (rec.type === 'note') {
        if (!g.rects?.length) deco.push(svgEl('circle', { class: 'alayer__sel', cx: g.point[0], cy: g.point[1], r: 7 / zoom }));
        continue;
      }
      const b = bbox(rec.type, g), pad = PAD / zoom;
      const box = { x: b[0] - pad, y: b[1] - pad, width: b[2] - b[0] + 2 * pad, height: b[3] - b[1] + 2 * pad };
      deco.push(svgEl('rect', { class: 'alayer__sel', ...box }));
      if (!MARKUP.has(rec.type)) deco.push(svgEl('rect', { class: 'alayer__hit alayer__hit--area', 'data-id': rec.id, ...box })); // drag from inside the box
      if (single && RESIZABLE.has(rec.type)) {
        const s = HANDLE / zoom;
        for (const { name, x, y } of handlePoints(rec.type, g, b)) handles.push(svgEl('rect', { class: 'alayer__h', 'data-handle': name, 'data-id': rec.id, x: x - s / 2, y: y - s / 2, width: s, height: s }));
      }
    }
    L.content.replaceChildren(...items, ...deco, ...handles);
    renderMarginComments(L, recs, {
      sel, zoom, hoveredId: hoveredNoteId,
      onSelect: (rec, additive) => sel.pick(rec, additive),
      onEdit: (rec) => notes?.edit(L, rec.id),
      onHover: (id) => { if (hoveredNoteId !== id) { hoveredNoteId = id; render(L); } },
    });
    if (focus) items.find((n) => n.dataset.id === focus)?.focus({ preventScroll: true }); // a re-render must not drop keyboard focus
  }

  // ---- Coordinates ----
  const layerPoint = (L, e) => { // client px -> layer px; measured from the element, so it holds at any zoom
    const r = L.svg.getBoundingClientRect();
    const k = L.t.width / (r.width || L.t.width);
    return [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
  };
  const pageDelta = (L, a, b) => {
    const [x0, y0] = L.t.toPage(...a), [x1, y1] = L.t.toPage(...b);
    return [x1 - x0, y1 - y0];
  };

  // ---- Edits: each returns Map(id -> new PDF-point geometry) ----
  function translated(L, base, [dx, dy]) { // clamped so the moved annotations stay on the page
    const b = unionBounds([...base.values()].map(boundsOf));
    return new Map([...base].map(([id, g]) => [id, translateGeometry(g, clamp(dx, L.box[0] - b[0], L.box[2] - b[2]), clamp(dy, L.box[1] - b[1], L.box[3] - b[3]))]));
  }
  function resized(L, d, p) {
    const base = d.base.get(d.id), { type } = repo.get(L.docId, d.id);
    const q = [clamp(p[0], 0, L.t.width), clamp(p[1], 0, L.t.height)];
    if (type === 'callout') { // the tip handle moves the anchor; any other handle resizes the text box; the leader start follows the box
      const tip = d.handle === 'tip' ? L.t.toPage(...q) : base.line[1];
      const box = d.handle === 'tip' ? base.rect : L.t.rectToPage(resizeBounds(geometryToScreen(base, L.t).rect, d.handle, q, MIN));
      return new Map([[d.id, { rect: box, line: [attach(box, tip), tip] }]]);
    }
    if (LINES.has(type)) {
      const line = base.line.map((pt) => [...pt]);
      line[d.handle === 'head' ? 1 : 0] = L.t.toPage(...q);
      return new Map([[d.id, { line }]]);
    }
    const next = resizeBounds(boundsOf(geometryToScreen(base, L.t)), d.handle, q, MIN);
    return new Map([[d.id, scaleGeometry(base, boundsOf(base), L.t.rectToPage(next))]]);
  }
  function commit(docId, geoms) {
    try { for (const [id, geometry] of geoms) repo.update(docId, id, { geometry }); } catch (err) {
      console.error('[annotations] update failed', err);
      status('Could not apply the change to the annotation.');
    }
  }
  const baseOf = (docId, ids, page) => new Map(ids.flatMap((id) => {
    const r = repo.get(docId, id);
    return r && MOVABLE.has(r.type) && r.pageIndex === page - 1 ? [[id, r.geometry]] : [];
  }));

  // ---- Pointer ----
  function onDown(L, e) {
    if (e.button !== 0 || !active()) return;
    const id = e.target.closest('[data-id]')?.dataset.id;
    const rec = id && repo.get(L.docId, id);
    if (!rec) return;
    e.preventDefault(); // no focus change or text-selection start from the page underneath
    const sel = selFor(L.docId);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const handle = e.target.dataset.handle;
    const wasSelected = sel.has(id);
    L.focusId = id;
    if (!handle && !wasSelected) sel.pick(rec, additive);
    L.drag = { id, handle, wasSelected, additive, pointerId: e.pointerId, start: layerPoint(L, e), moved: false, base: baseOf(L.docId, handle ? [id] : sel.ids(), L.page) };
    L.svg.setPointerCapture(e.pointerId);
  }
  function onMove(L, e) {
    const d = L.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const p = layerPoint(L, e);
    if (!d.moved && Math.hypot(p[0] - d.start[0], p[1] - d.start[1]) * zoom < SLOP) return;
    d.moved = true;
    L.preview = d.handle ? resized(L, d, p) : translated(L, d.base, pageDelta(L, d.start, p));
    render(L);
  }
  function endDrag(L, e, commitIt) {
    const d = L.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    L.drag = null;
    const preview = L.preview;
    L.preview = new Map();
    const sel = selFor(L.docId);
    if (commitIt && d.moved) commit(L.docId, preview);
    else if (commitIt && d.wasSelected && d.additive) sel.drop(d.id); // shift-click on a selected annotation unselects it
    else if (commitIt && d.wasSelected && !d.handle && sel.ids().length > 1) sel.pick(repo.get(L.docId, d.id)); // plain click narrows a multi-selection
    render(L);
  }
  function onClick(L, e) { // markup: selected by a click that is not the end of a text selection
    if (!active() || L.svg.contains(e.target) || !getSelection().isCollapsed) return;
    const p = layerPoint(L, e);
    const hit = repo.list(L.docId, L.page - 1).findLast((r) => MARKUP.has(r.type) && hitRects(geometryToScreen(r.geometry, L.t).rects, p));
    const sel = selFor(L.docId);
    if (hit) sel.pick(hit, e.shiftKey || e.ctrlKey || e.metaKey);
    else if (!(e.shiftKey || e.ctrlKey || e.metaKey)) sel.clear();
  }

  // ---- Keyboard: Enter/Space select the focused annotation, arrows nudge the selection (Shift: 10 pt), Escape cancels a drag or deselects ----
  function onKey(L, e) {
    if (!active()) return;
    const sel = selFor(L.docId);
    if (e.key === 'Escape') {
      if (L.drag) {
        try { L.svg.releasePointerCapture(L.drag.pointerId); } catch { /* capture already gone */ }
        L.drag = null; L.preview = new Map(); render(L);
      } else sel.clear();
      return;
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const id = e.target.closest?.('.alayer__a')?.dataset.id;
    if ((e.key === 'Enter' || e.key === ' ') && id) {
      e.preventDefault();
      L.focusId = id;
      if (sel.has(id) && additive) sel.drop(id);
      else if (!sel.has(id)) sel.pick(repo.get(L.docId, id), additive);
      else if (e.key === 'Enter' && TEXTED.has(repo.get(L.docId, id).type)) notes.edit(L, id); // Enter on a selected note edits its text
      return;
    }
    const dir = ARROWS[e.key];
    const base = dir && baseOf(L.docId, sel.ids(), L.page);
    if (!base?.size) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    commit(L.docId, translated(L, base, pageDelta(L, [0, 0], [dir[0] * step, dir[1] * step])));
  }

  // ---- Layer lifecycle ----
  const drop = (docId, page) => {
    const key = `${docId}:${page}`;
    const L = layers.get(key);
    if (L) { clearMarginComments(L); L.off(); }
    layers.delete(key);
  };
  events.on('page:rendered', ({ docId, page, viewport, annotationLayer }) => {
    drop(docId, page);
    let t;
    try { t = fromViewport(viewport, 1); } catch (err) { console.error('[annotations] page has an unusable view box', err); return; } // untrusted PDF
    const content = svgEl('g');
    const svg = svgEl('svg', { class: 'alayer', viewBox: `0 0 ${t.width} ${t.height}`, role: 'group', 'aria-label': `Annotations, page ${page}` }, content);
    annotationLayer.append(svg);
    const L = { docId, page, t, box: normalizeRect(viewport.viewBox), svg, content, preview: new Map(), drag: null, focusId: null, off: () => {} };
    const offs = [
      on(svg, 'pointerdown', (e) => onDown(L, e)), on(svg, 'pointermove', (e) => onMove(L, e)),
      on(svg, 'pointerup', (e) => endDrag(L, e, true)), on(svg, 'pointercancel', (e) => endDrag(L, e, false)),
      on(svg, 'keydown', (e) => onKey(L, e)),
      on(svg, 'dblclick', (e) => { const id = active() && e.target.closest('[data-id]')?.dataset.id; if (id && TEXTED.has(repo.get(L.docId, id)?.type)) notes.edit(L, id); }),
      on(annotationLayer.parentElement, 'click', (e) => onClick(L, e)), // the page element outlives the layer, so this one is removed on release
    ];
    L.off = () => offs.forEach((off) => off());
    layers.set(`${docId}:${page}`, L);
    render(L);
  });
  events.on('page:released', ({ docId, page }) => drop(docId, page));
  bus.on('annotations:changed', ({ docId, kind }) => {
    if (kind === 'load' || kind === 'remove') selections.get(docId)?.prune(new Set(repo.list(docId).map((a) => a.id)));
    renderDoc(docId);
  });
  bus.on('doc:closed', (id) => selections.delete(id));

  if (tools) { // creation tools: text markup from text selections, freehand Pen (ink-tool.js), the Eraser for Opal pen drawings (eraser-tool.js) and the Line/Arrow/Rectangle/Ellipse shapes (shape-tools.js)
    markup = mountTextMarkup({ repo, tools, layers: () => layers.values() });
    mountInkTool({ repo, tools, layers: () => layers.values() });
    mountEraserTool({ repo, tools, layers: () => layers.values() });
    mountShapeTools({ repo, tools, layers: () => layers.values() });
  }
  notes = mountNoteTools({ repo, tools, layers: () => layers.values(), select: (docId, rec) => selFor(docId).pick(rec) });

  return {
    setZoom(z) { if (z !== zoom) { zoom = z; layers.forEach(render); } },
    select(docId, id) { const rec = id && repo.has(docId) ? repo.get(docId, id) : null; if (rec) selFor(docId).pick(rec); },
    selectedIds(docId) { return selFor(docId).ids(); },
    markSelection(type, color) { return markup?.commit(type, color) ?? false; }, // the Reader context menu
    commentSelection(range) { return notes.commentOn(range); },
  };
}
