// Page <-> screen transforms for annotations. The single place that converts between the two spaces.
//
// PDF space (what annotations store): points (1/72 in), origin at the bottom-left of the page's unrotated crop box (/CropBox or
// /MediaBox), y up, x right, as in the PDF file. Fractional values are kept as given. It does not change with zoom or rotation.
// Screen space: CSS px relative to the top-left of the rendered page box, y down, at the given scale and page rotation.
//
// The matrix below is the same one PDF.js builds in PageViewport (dontFlip = false, no offset), written out here so the math
// is specified once and does not depend on viewport methods or on the viewport's own scale (the page renderer renders at scale 1
// and lets CSS zoom scale the page). For a view box [x0, y0, x1, y1], centre (cx, cy), scale s and rotation r:
//   screen X = a*x + c*y + e      screen Y = b*x + d*y + f
//   r=0: a=s b=0 c=0 d=-s | r=90: a=0 b=s c=s d=0 | r=180: a=-s b=0 c=0 d=s | r=270: a=0 b=-s c=-s d=0
//   e = ox - a*cx - c*cy, f = oy - b*cx - d*cy, where for r=0/180 (ox, oy) = (|cx-x0|, |cy-y0|)*s and for r=90/270 (|cy-y0|, |cx-x0|)*s
// The inverse is exact (the determinant is -+s^2), so page -> screen -> page returns the input up to floating-point rounding.
const ROTATIONS = { 0: [1, 0, 0, -1], 90: [0, 1, 1, 0], 180: [-1, 0, 0, 1], 270: [0, -1, -1, 0] };
const finite = (n) => Number.isFinite(n);

export const normalizeRect = ([ax, ay, bx, by]) => [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];

// viewBox: [x0, y0, x1, y1] in PDF space (PDF.js `viewport.viewBox`). rotation: total page rotation in degrees, a multiple of 90
// (PDF.js `viewport.rotation`, which already includes the page's own /Rotate). scale: screen px per PDF point (zoom).
export function createPageTransform({ viewBox, rotation = 0, scale = 1 }) {
  if (!Array.isArray(viewBox) || viewBox.length !== 4 || !viewBox.every(finite)) throw new RangeError('viewBox must be four finite numbers');
  const [x0, y0, x1, y1] = normalizeRect(viewBox);
  const w = x1 - x0;
  const h = y1 - y0;
  if (!(w > 0 && h > 0)) throw new RangeError('viewBox must have a positive size');
  if (!finite(rotation) || rotation % 90 !== 0) throw new RangeError('rotation must be a multiple of 90');
  if (!finite(scale) || scale <= 0) throw new RangeError('scale must be a positive number');
  const rot = ((rotation % 360) + 360) % 360;
  const [ra, rb, rc, rd] = ROTATIONS[rot];
  const [a, b, c, d] = [ra * scale, rb * scale, rc * scale, rd * scale];
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const swap = ra === 0;
  const ox = (swap ? cy - y0 : cx - x0) * scale;
  const oy = (swap ? cx - x0 : cy - y0) * scale;
  const e = ox - a * cx - c * cy;
  const f = oy - b * cx - d * cy;
  const det = a * d - b * c;

  const toScreen = (x, y) => [a * x + c * y + e, b * x + d * y + f];
  const toPage = (X, Y) => [(d * (X - e) - c * (Y - f)) / det, (a * (Y - f) - b * (X - e)) / det];
  // A rectangle maps to the screen rectangle that contains its four corners (exact for multiples of 90 degrees).
  const mapRect = (map) => (r) => {
    const [p, q] = [map(r[0], r[1]), map(r[2], r[3])];
    return normalizeRect([p[0], p[1], q[0], q[1]]);
  };
  return Object.freeze({
    width: (swap ? h : w) * scale, // rendered page box in screen px
    height: (swap ? w : h) * scale,
    toScreen,
    toPage,
    rectToScreen: mapRect(toScreen),
    rectToPage: mapRect(toPage),
  });
}

// From a PDF.js PageViewport (or the object page:rendered carries) plus the CSS zoom applied on top of it.
export const fromViewport = (viewport, zoom = 1) =>
  createPageTransform({ viewBox: viewport.viewBox, rotation: viewport.rotation, scale: (viewport.scale ?? 1) * zoom });

// Annotation geometry (models/annotation.js) mapped point by point. Keys: rects, rect, point, line, strokes.
// Rect-shaped values come back normalised in the target space; everything else keeps its order.
function mapGeometry(geometry, point, rect) {
  const pt = (p) => point(p[0], p[1]);
  const out = {};
  if (geometry.rects) out.rects = geometry.rects.map(rect);
  if (geometry.rect) out.rect = rect(geometry.rect);
  if (geometry.point) out.point = pt(geometry.point);
  if (geometry.line) out.line = geometry.line.map(pt);
  if (geometry.strokes) out.strokes = geometry.strokes.map((s) => s.map(pt));
  return out;
}
export const geometryToScreen = (geometry, t) => mapGeometry(geometry, t.toScreen, t.rectToScreen);
export const geometryToPage = (geometry, t) => mapGeometry(geometry, t.toPage, t.rectToPage);
