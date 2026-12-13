// Canonical annotation model and versioned sidecar schema. Plain serialisable data only: no PDF.js objects, DOM or paths.
// Annotations are stored beside, never inside, the PDF: original bytes, this sidecar state and any annotations later
// embedded by export are three separate things (docs/features/annotations.md).
//
// Record (all coordinates are PDF points, y up, in the page's unrotated space; see features/annotations/coordinates.js):
//   { id, documentKey, pageIndex (0-based), type, geometry, text, color '#rrggbb', opacity 0..1,
//     style: { strokeWidth (pt), fontSize (pt) }, created, modified (epoch ms), author?, quote?, group? }
//   quote = the selected page text a markup was made on (optional metadata, never a substitute for geometry);
//   group = id shared by the per-page records of one selection that spanned pages.
// Geometry by type: markup types (highlight, underline, strike, squiggly) -> { rects: [[x0,y0,x1,y1], ...], quads?: [[x1,y1,...,x4,y4], ...] }
//   quads (optional, one per rect, same order) are PDF QuadPoints: top-left, top-right, bottom-left, bottom-right of the text in
//   reading orientation, so lines follow the text on rotated pages; rects are their bounding boxes and drive hit-testing.
//   note -> { point: [x, y] } (the page anchor; the popup/editor position is screen-derived and never stored);
//   pen -> { strokes: [[[x, y], ...], ...] } (freehand ink: one simplified stroke per record from features/annotations/ink-tool.js, width in
//   style.strokeWidth; the Eraser removes any Opal record, never PDF content);
//   line, arrow -> { line: [[x, y], [x, y]] } (tail, head; an arrow is a line with a filled arrowhead at the head, a line has none);
//   rect, ellipse, comment -> { rect: [x0, y0, x1, y1] } (always x0 <= x1, y0 <= y1; comment = text box, `text` is its plain-text content);
//   callout -> { rect, line: [attach, tip] } (text box plus leader: attach is on or in the box, tip is the page anchor it points at).
// Text of note, comment and callout is plain text only (drawn with textContent, never as HTML) and is annotation body data, not a Research note.
// shortcut: quads made by the text-markup tools are the on-screen boxes of the selected text, so text rotated by a non-multiple
// of 90 degrees is boxed (its bounding quad), not followed; upgrade by reading the text item transforms.
// Records are treated as immutable: change one by creating a new record (annotation-repository.js does).

export const ANNOTATION_TYPES = Object.freeze(['highlight', 'underline', 'strike', 'squiggly', 'note', 'comment', 'callout', 'pen', 'line', 'arrow', 'rect', 'ellipse']);
const SHAPE = { highlight: 'rects', underline: 'rects', strike: 'rects', squiggly: 'rects', note: 'point', comment: 'rect', callout: 'callout', pen: 'strokes', line: 'line', arrow: 'line', rect: 'rect', ellipse: 'rect' };

export const SIDECAR_SCHEMA = 'opal.annotations';
export const SIDECAR_VERSION = 1;
export const MAX_SIDECAR_BYTES = 32 * 1024 * 1024; // keep equal to LIMITS.MAX_SIDECAR_BYTES in shared/contracts.js
export const MAX_ANNOTATIONS = 20000;
const MAX_TEXT = 20000;
const MAX_AUTHOR = 200;
const MAX_ITEMS = 100000; // rects / strokes / points per array
const MAX_QUOTE = 2000;
const MAX_COORD = 1e7; // far beyond any real page; rejects NaN, Infinity and absurd values
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/; // same shape as LIMITS.ID_PATTERN

export const DEFAULT_COLOR = '#ffeb3b';
export const DEFAULT_STYLE = Object.freeze({ strokeWidth: 1.5, fontSize: 12 });

export const newAnnotationId = () => crypto.randomUUID().replaceAll('-', '');

const coord = (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_COORD;
const pt = (p) => (Array.isArray(p) && p.length === 2 && p.every(coord) ? [p[0], p[1]] : null);
const rect = (r) => (Array.isArray(r) && r.length === 4 && r.every(coord)
  ? [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])] : null);
const quad = (q) => (Array.isArray(q) && q.length === 8 && q.every(coord) ? [...q] : null);
const list = (v, map, min = 1) => {
  if (!Array.isArray(v) || v.length < min || v.length > MAX_ITEMS) return null;
  const out = v.map(map);
  return out.every(Boolean) ? out : null;
};
const num = (v, min, max, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

// Drawn shapes (features/annotations/shape-tools.js) must have extent: a line shorter, or a rectangle/ellipse narrower or flatter, than MIN_SHAPE is not a shape.
export const MIN_SHAPE = 1; // pt
const SHAPES = new Set(['line', 'arrow', 'rect', 'ellipse']);
export const isDegenerate = (type, g) => SHAPES.has(type) && (g.line
  ? Math.hypot(g.line[1][0] - g.line[0][0], g.line[1][1] - g.line[0][1]) < MIN_SHAPE
  : Math.min(g.rect[2] - g.rect[0], g.rect[3] - g.rect[1]) < MIN_SHAPE);

// Returns a clean geometry object for the type, or null when it is missing or invalid.
export function normalizeGeometry(type, raw) {
  const g = raw && typeof raw === 'object' ? raw : {};
  const kind = SHAPE[type];
  let value = null;
  if (kind === 'callout') { // two parts that must both be valid
    const box = rect(g.rect);
    const lead = Array.isArray(g.line) && g.line.length === 2 ? list(g.line, pt, 2) : null;
    return box && lead ? { rect: box, line: lead } : null;
  }
  if (kind === 'rects') {
    value = list(g.rects, rect);
    const quads = value && list(g.quads, quad);
    if (quads?.length === value.length) return { rects: value, quads }; // quads are optional and only kept when they match the rects one to one
  }
  else if (kind === 'rect') value = rect(g.rect);
  else if (kind === 'point') {
    value = pt(g.point);
    const rects = value && g.rects ? list(g.rects, rect) : null;
    if (value && rects) return { point: value, rects };
  }
  else if (kind === 'line') value = Array.isArray(g.line) && g.line.length === 2 ? list(g.line, pt, 2) : null;
  else if (kind === 'strokes') value = list(g.strokes, (s) => list(s, pt));
  return value ? { [kind]: value } : null;
}

// Untrusted record (sidecar content or caller input) -> clean record, or null when it cannot be used.
// `documentKey` always wins over whatever the record claims. Fields missing or out of range fall back to defaults.
export function normalizeAnnotation(raw, documentKey, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || !ANNOTATION_TYPES.includes(raw.type)) return null;
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return null;
  if (!Number.isSafeInteger(raw.pageIndex) || raw.pageIndex < 0 || raw.pageIndex > 1e6) return null;
  const geometry = normalizeGeometry(raw.type, raw.geometry);
  if (!geometry || isDegenerate(raw.type, geometry)) return null;
  const s = raw.style && typeof raw.style === 'object' ? raw.style : {};
  const created = num(raw.created, 0, Number.MAX_SAFE_INTEGER, now);
  const rec = {
    id: raw.id,
    documentKey,
    pageIndex: raw.pageIndex,
    type: raw.type,
    geometry,
    text: typeof raw.text === 'string' ? raw.text.slice(0, MAX_TEXT) : '',
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : DEFAULT_COLOR,
    opacity: num(raw.opacity, 0, 1, 1),
    style: { strokeWidth: num(s.strokeWidth, 0, 100, DEFAULT_STYLE.strokeWidth), fontSize: num(s.fontSize, 1, 200, DEFAULT_STYLE.fontSize) },
    created,
    modified: num(raw.modified, created, Number.MAX_SAFE_INTEGER, created),
  };
  const author = typeof raw.author === 'string' ? raw.author.trim().slice(0, MAX_AUTHOR) : '';
  if (author) rec.author = author;
  const quote = typeof raw.quote === 'string' ? raw.quote.slice(0, MAX_QUOTE) : '';
  if (quote) rec.quote = quote;
  if (typeof raw.group === 'string' && ID_PATTERN.test(raw.group)) rec.group = raw.group;
  return rec;
}

// New record from caller input (id and timestamps are filled in). Throws on invalid input: that is a caller bug, not bad data.
export function createAnnotation(input, documentKey, { now = Date.now(), id = newAnnotationId() } = {}) {
  const rec = normalizeAnnotation({ ...input, id, created: now, modified: now }, documentKey, now);
  if (!rec) throw new TypeError('invalid annotation');
  return rec;
}

// ---- Sidecar: { schema, version, documentKey, updated, annotations: [record] } ----
// MIGRATIONS[n] turns a version-n sidecar object into version n + 1. None exist yet; a future schema change adds one entry
// and bumps SIDECAR_VERSION. A version this build does not know (newer, or malformed) is never interpreted.
const MIGRATIONS = {};

// Never throws. Returns { annotations, warnings: string[], preserve, damaged }. preserve=true means the stored file held data this
// build could not fully read (damaged, newer version, skipped records): the repository must back it up before overwriting it.
// damaged=true means the file as a whole is unusable (not valid JSON, wrong schema, or written for another document): the
// repository then tries the previous autosave. A newer version is not "damaged" and never falls back (that could overwrite newer data).
export function parseSidecar(text, documentKey, now = Date.now()) {
  if (text == null) return { annotations: [], warnings: [], preserve: false, damaged: false };
  const unreadable = (why, damaged = true) => ({ annotations: [], warnings: [why], preserve: true, damaged });
  let raw;
  try { raw = text.length <= MAX_SIDECAR_BYTES ? JSON.parse(text) : null; } catch { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== SIDECAR_SCHEMA || !Number.isSafeInteger(raw.version) || raw.version < 1) {
    return unreadable('The saved annotations for this document are damaged and were not loaded.');
  }
  if (raw.documentKey !== documentKey) return unreadable('The saved annotations belong to a different document and were not loaded.'); // identity check before anything is trusted
  if (raw.version > SIDECAR_VERSION) return unreadable('The saved annotations were written by a newer version of Opal and were not loaded.', false);
  try {
    for (let v = raw.version; v < SIDECAR_VERSION; v += 1) raw = MIGRATIONS[v](raw);
  } catch { return unreadable('The saved annotations could not be upgraded and were not loaded.', false); }
  if (!Array.isArray(raw.annotations)) return unreadable('The saved annotations for this document are damaged and were not loaded.');
  const seen = new Set();
  const annotations = [];
  for (const item of raw.annotations.slice(0, MAX_ANNOTATIONS)) {
    const rec = normalizeAnnotation(item, documentKey, now);
    if (rec && !seen.has(rec.id)) { seen.add(rec.id); annotations.push(rec); }
  }
  const skipped = raw.annotations.length - annotations.length;
  return { annotations, warnings: skipped ? [`${skipped} saved annotation${skipped === 1 ? ' was' : 's were'} invalid and skipped.`] : [], preserve: skipped > 0, damaged: false };
}

export const serializeSidecar = (annotations, documentKey, now = Date.now()) =>
  JSON.stringify({ schema: SIDECAR_SCHEMA, version: SIDECAR_VERSION, documentKey, updated: now, annotations });
