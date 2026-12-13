// Worker thread: embeds Opal annotation records into a PDF as standard annotation dictionaries (ISO 32000-1 12.5), so other
// readers see them. The only module that mutates PDF objects with @cantoo/pdf-lib 2.11.1 (main process only; the library has no
// markup-annotation API, so each dictionary is written from the spec through the public context.obj/register and page.node.addAnnot).
// It runs off the main thread because the input is an untrusted PDF. Input (workerData): { source: ArrayBuffer, records: [...] }.
// Reply: { ok: true, bytes, embedded, replaced, skipped, warnings } or { ok: false, code, message }. No paths and no I/O beyond reading the bundled
// fonts (names come from the fixed table in shared/fonts.js, never from input): main owns files.
//
// Coordinates: records are PDF user-space points, y up, unrotated (features/annotations/coordinates.js builds them with the PDF.js
// view box, so they are absolute and need no offset), which is the space /Rect, /QuadPoints, /L, /InkList and /CL use. Nothing is mapped.
// Mapping: highlight/underline/strike/squiggly -> /Highlight /Underline /StrikeOut /Squiggly (/QuadPoints), note -> /Text,
// comment -> /FreeText, callout -> /FreeText /IT /FreeTextCallout (/CL, /RD), pen -> /Ink, line/arrow -> /Line, rect -> /Square,
// ellipse -> /Circle. Each carries /NM "opal:<id>", so a PDF that already holds an Opal copy gets that annotation replaced, not doubled.
// shortcut: no /AP appearance streams (viewers that do not synthesise one will not draw comments, callouts, lines and arrows; the
// export warns); text boxes on rotated pages are not embedded; full rewrite on save (digital signatures are invalidated, and warned).
// Upgrade: write /AP, and use saveIncremental (forIncrementalUpdate) to keep the original bytes and signatures.
// Second task, workerData.task === 'pages' (page operations, see pageOp below): reorder, delete, duplicate, rotate, insert a blank page, or crop, written
// as a NEW document built from copied pages. Input { task, source, op, order, pages, direction, size, side, cropBoxes, rasters }, reply { ok: true, bytes, pageMap, warnings }
// or { ok: false, code, message }; pageMap[i] = { from: source page number (0 = blank), copy?: true } for output page i + 1.
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import * as fontkit from '@cantoo/fontkit';
import {
  PDFArray, PDFButton, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString,
  PDFName, PDFNumber, PDFOptionList, PDFRadioGroup, PDFRawStream, PDFSignature, PDFString, PDFTextField,
  decodePDFRawStream, degrees, rgb as pdfRgb,
} from '@cantoo/pdf-lib';
import { DEFAULT_FONT, FONTS, fontName } from '../../shared/fonts.js';

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const NM = 'opal:';
const FLAG_PRINT = 4;
const FLAG_ICON = 4 | 8 | 16; // print, no zoom, no rotate: a sticky note icon stays upright and the same size
const NOTE_ICON = 18; // pt; same box the overlay draws (annotation-selection.js NOTE)
const MAX_ITEMS = 100000;
const FREE_TEXT = new Set(['comment', 'callout']);
const NO_APPEARANCE = new Set(['comment', 'callout', 'line', 'arrow']); // PDFium and similar viewers do not synthesise these

const finite = (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e7;
const nums = (a, n) => (Array.isArray(a) && a.length === n && a.every(finite) ? a : null);
const clamp = (v, lo, hi, fallback) => (finite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const list = (v, map) => {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_ITEMS) return null;
  const out = v.map(map);
  return out.every(Boolean) ? out : null;
};
const pt = (p) => nums(p, 2);
const box = (r) => { const a = nums(r, 4); return a && [Math.min(a[0], a[2]), Math.min(a[1], a[3]), Math.max(a[0], a[2]), Math.max(a[1], a[3])]; };
const bounds = (flat) => { // flat [x, y, x, y, ...]; a loop, not Math.min(...), because a stroke can hold tens of thousands of points
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < flat.length; i += 2) {
    b[0] = Math.min(b[0], flat[i]); b[2] = Math.max(b[2], flat[i]);
    b[1] = Math.min(b[1], flat[i + 1]); b[3] = Math.max(b[3], flat[i + 1]);
  }
  return b;
};
const grow = (r, d) => [r[0] - d, r[1] - d, r[2] + d, r[3] + d];
const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
const pdfDate = (ms) => `D:${new Date(finite(ms) ? ms : Date.now()).toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;

// Untrusted record -> the fields the builders use, or null. Geometry is checked by each builder.
function clean(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  if (!Number.isSafeInteger(raw.pageIndex) || raw.pageIndex < 0 || typeof raw.type !== 'string') return null;
  const s = raw.style && typeof raw.style === 'object' ? raw.style : {};
  return {
    id: raw.id, pageIndex: raw.pageIndex, type: raw.type, geometry: raw.geometry && typeof raw.geometry === 'object' ? raw.geometry : {},
    text: typeof raw.text === 'string' ? raw.text.slice(0, 20000) : '',
    author: typeof raw.author === 'string' ? raw.author.slice(0, 200) : '',
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : '#ffeb3b',
    opacity: clamp(raw.opacity, 0, 1, 1), width: clamp(s.strokeWidth, 0, 100, 1.5), fontSize: clamp(s.fontSize, 1, 200, 12),
    created: raw.created, modified: raw.modified,
  };
}

const common = (r, subtype) => ({
  Type: 'Annot', Subtype: subtype, NM: PDFString.of(NM + r.id), F: FLAG_PRINT, C: rgb(r.color), CA: r.opacity,
  M: PDFString.of(pdfDate(r.modified)), CreationDate: PDFString.of(pdfDate(r.created)),
  ...(r.text && { Contents: PDFHexString.fromText(r.text) }),
  ...(r.author && { T: PDFHexString.fromText(r.author) }),
});
const border = (r) => ({ BS: { W: r.width, S: 'S' } });

const markup = (subtype) => (r) => {
  const rects = list(r.geometry.rects, box);
  if (!rects) return null;
  const given = list(r.geometry.quads, (q) => nums(q, 8));
  // QuadPoints order is the one the text tools store: top-left, top-right, bottom-left, bottom-right.
  const quads = (given?.length === rects.length ? given : rects.map(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0])).flat();
  return { ...common(r, subtype), Rect: bounds(quads), QuadPoints: quads };
};

const shape = (subtype) => (r) => {
  const b = box(r.geometry.rect);
  // A square/circle border is drawn inside /Rect, so growing /Rect by half the width centres the stroke on the stored outline.
  return b && { ...common(r, subtype), Rect: grow(b, Math.max(r.width / 2, 0.5)), ...border(r) };
};

const line = (arrow) => (r) => {
  const p = list(r.geometry.line, pt);
  if (p?.length !== 2) return null;
  const head = arrow ? Math.max(8, 4 * r.width) : 0; // the overlay's arrowhead length
  return {
    ...common(r, 'Line'), Rect: grow(bounds(p.flat()), Math.max(r.width / 2, head, 0.5)), L: p.flat(), LE: ['None', arrow ? 'ClosedArrow' : 'None'],
    ...(arrow && { IC: rgb(r.color) }), ...border(r),
  };
};

const BUILDERS = {
  highlight: markup('Highlight'), underline: markup('Underline'), strike: markup('StrikeOut'), squiggly: markup('Squiggly'),
  note: (r) => {
    const p = pt(r.geometry.point);
    return p && { ...common(r, 'Text'), F: FLAG_ICON, Name: 'Note', Open: false, Rect: [p[0], p[1] - NOTE_ICON, p[0] + NOTE_ICON, p[1]] };
  },
  comment: (r) => {
    const b = box(r.geometry.rect);
    return b && { ...common(r, 'FreeText'), Rect: b, DA: PDFString.of(`0 0 0 rg /Helv ${r.fontSize} Tf`), Q: 0, Border: [0, 0, 0] };
  },
  callout: (r) => {
    const b = box(r.geometry.rect);
    const p = list(r.geometry.line, pt);
    if (!b || p?.length !== 2) return null;
    const outer = grow(bounds([...b, ...p.flat()]), 1); // /Rect spans box and leader; /RD insets it back to the text box
    return {
      ...common(r, 'FreeText'), IT: 'FreeTextCallout', Rect: outer, RD: [b[0] - outer[0], b[1] - outer[1], outer[2] - b[2], outer[3] - b[3]],
      CL: p.flat(), LE: 'Circle', DA: PDFString.of(`0 0 0 rg /Helv ${r.fontSize} Tf`), Q: 0, Border: [0, 0, 0],
    };
  },
  pen: (r) => {
    const strokes = list(r.geometry.strokes, (s) => list(s, pt));
    if (!strokes) return null;
    return { ...common(r, 'Ink'), Rect: grow(bounds(strokes.flat(2)), Math.max(r.width / 2, 0.5)), InkList: strokes.map((s) => s.flat()), ...border(r) };
  },
  line: line(false), arrow: line(true), rect: shape('Square'), ellipse: shape('Circle'),
};

// Removes entries of this page's /Annots that an earlier Opal export wrote for one of `ids`; returns how many.
function dropOwned(annots, ids) {
  let n = 0;
  for (let i = annots.size() - 1; i >= 0; i -= 1) {
    try {
      const nm = annots.lookup(i, PDFDict).lookupMaybe(PDFName.of('NM'), PDFString, PDFHexString)?.decodeText();
      if (nm?.startsWith(NM) && ids.has(nm.slice(NM.length))) { annots.remove(i); n += 1; }
    } catch { /* not a dictionary or no readable /NM: someone else's, leave it */ }
  }
  return n;
}

const signed = (doc) => {
  try { return (doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)?.lookupMaybe(PDFName.of('SigFlags'), PDFNumber)?.asNumber() ?? 0) > 0; } catch { return false; /* malformed form dictionary: nothing to report */ }
};

async function run({ source, records }) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(source), { updateMetadata: false, preserveXFA: true });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the PDF is encrypted; export is not supported for it' : 'the PDF could not be read');
  }
  const pages = doc.getPages();
  const skips = new Map(); // reason -> count
  const skip = (reason) => skips.set(reason, (skips.get(reason) ?? 0) + 1);
  const byPage = new Map();
  const seen = new Set();
  for (const raw of Array.isArray(records) ? records : []) {
    const r = clean(raw);
    if (!r || seen.has(r.id)) { skip('invalid or duplicate record'); continue; }
    seen.add(r.id);
    if (!Object.hasOwn(BUILDERS, r.type)) { skip(`unsupported type "${r.type.slice(0, 40)}"`); continue; }
    if (r.pageIndex >= pages.length) { skip('its page is not in this PDF'); continue; }
    if (!byPage.has(r.pageIndex)) byPage.set(r.pageIndex, []);
    byPage.get(r.pageIndex).push(r);
  }

  let embedded = 0;
  let replaced = 0;
  const types = new Set();
  for (const [index, recs] of byPage) {
    let annots;
    let rotated;
    try { // probe before any change, so an unreadable page is left exactly as it was
      annots = pages[index].node.normalizedEntries().Annots;
      rotated = pages[index].getRotation().angle % 360 !== 0;
    } catch { recs.forEach(() => skip('its page structure could not be read')); continue; }
    const built = [];
    for (const r of recs) {
      if (rotated && FREE_TEXT.has(r.type)) { skip('text boxes on rotated pages cannot be embedded faithfully'); continue; }
      const props = BUILDERS[r.type](r);
      if (props) built.push([r, props]); else skip('invalid geometry');
    }
    replaced += dropOwned(annots, new Set(built.map(([r]) => r.id)));
    for (const [r, props] of built) {
      pages[index].node.addAnnot(doc.context.register(doc.context.obj(props)));
      types.add(r.type);
      embedded += 1;
    }
  }

  const warnings = [...skips].map(([why, n]) => `${n} annotation${n === 1 ? '' : 's'} not embedded (${why}); kept in the annotation sidecar.`);
  if ([...types].some((t) => NO_APPEARANCE.has(t))) warnings.push('Comments, callouts, lines and arrows are written without a pre-drawn appearance; some viewers may not show them.');
  if (signed(doc)) warnings.push('This PDF has digital signatures; the exported copy is a full rewrite and they are no longer valid.');

  const bytes = await doc.save();
  const check = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true }).catch(() => null); // the output must reopen with the same pages
  if (check?.getPageCount() !== pages.length) return fail('PROCESS_FAILED', 'the exported PDF did not pass its re-read check');
  const skipped = [...skips.values()].reduce((a, b) => a + b, 0);
  return { ok: true, bytes, embedded, replaced, skipped, warnings };
}

// ---- Page operations ----
const reject = (code, message) => { throw Object.assign(new Error(message), { code }); };
const inRange = (n, count) => n >= 1 && n <= count;

// Staged order first (exactly once), then the one operation on `pages` (source page numbers). Returns steps in output order:
// { from, rot, copy? } for a source page, { from: 0, anchor } for a blank page that takes the size of source page `anchor`.
function plan(count, { op, order, pages, direction, side, cropBoxes }) {
  const seq = order ?? Array.from({ length: count }, (_, i) => i + 1);
  if (seq.length !== count || new Set(seq).size !== count || !seq.every((n) => inRange(n, count))) reject('INVALID_ARGUMENT', 'the staged page order does not match this document');
  const sel = new Set(pages ?? []);
  if (![...sel].every((n) => inRange(n, count))) reject('INVALID_ARGUMENT', 'a selected page is not in this document');
  let steps = seq.map((from) => ({ from, rot: 0 }));
  if (op === 'delete') steps = steps.filter((s) => !sel.has(s.from));
  if (steps.length === 0) reject('INVALID_ARGUMENT', 'a document needs at least one page; not every page can be deleted');
  if (op === 'duplicate') steps = steps.flatMap((s) => (sel.has(s.from) ? [s, { ...s, copy: true }] : [s])); // the copy sits right after its original
  if (op === 'rotate') for (const s of steps) if (sel.has(s.from)) s.rot = direction === 'cw' ? 90 : 270;
  if (op === 'crop') {
    const boxes = new Map(pages.map((n, i) => [n, cropBoxes[i]]));
    for (const s of steps) if (sel.has(s.from)) s.crop = boxes.get(s.from);
  }
  if (op === 'insertBlank') {
    const at = steps.findIndex((s) => s.from === pages[0]);
    steps.splice(side === 'before' ? at : at + 1, 0, { from: 0, anchor: pages[0], rot: 0 });
  }
  return steps;
}

// Pages are copied into a new document, so anything on a kept page that points at another page would drag that page (and its content,
// even a deleted one) along as an orphan. Drops /P back-references and article beads, and removes links to other pages (counted).
// shortcut: other page-pointing structures (e.g. a remote-go-to or JavaScript action naming a page ref) are not chased; upgrade when seen.
function detach(doc, keep) {
  let links = 0;
  doc.getPages().forEach((page, i) => {
    try {
      if (keep.has(i)) page.node.delete(PDFName.of('B'));
      const annots = page.node.Annots();
      for (let k = (annots?.size() ?? 0) - 1; k >= 0; k -= 1) {
        const a = annots.lookupMaybe(k, PDFDict);
        if (!a) continue;
        a.delete(PDFName.of('P'));
        const toPage = a.has(PDFName.of('Dest')) || a.lookupMaybe(PDFName.of('A'), PDFDict)?.lookupMaybe(PDFName.of('S'), PDFName) === PDFName.of('GoTo');
        if (keep.has(i) && toPage && a.lookupMaybe(PDFName.of('Subtype'), PDFName) === PDFName.of('Link')) { annots.remove(k); links += 1; }
      }
    } catch { /* malformed page structure: left as it is */ }
  });
  return links;
}

const LOST = [['Outlines', 'bookmarks'], ['PageLabels', 'page labels'], ['Names', 'named destinations'], ['StructTreeRoot', 'tagged structure'], ['OCProperties', 'layers'], ['Metadata', 'XMP metadata']];

function applyCrop(page, cropBox) {
  const b = box(cropBox);
  if (!b) reject('INVALID_ARGUMENT', 'cropBox must be four finite numbers');
  const m = page.getMediaBox();
  const x0 = Math.max(m.x, b[0]);
  const y0 = Math.max(m.y, b[1]);
  const x1 = Math.min(m.x + m.width, b[2]);
  const y1 = Math.min(m.y + m.height, b[3]);
  if (!(x1 - x0 >= 1 && y1 - y0 >= 1)) reject('INVALID_ARGUMENT', 'the crop box is outside the page bounds or smaller than 1 pt');
  page.setCropBox(x0, y0, x1 - x0, y1 - y0);
}

// ---- Permanent crop ----
// The renderer sends each cropped page as a picture of the crop rectangle only, so the source page is emptied and never copied.
// Removed content must also not ride along with a kept page: PDF producers often give every page one shared resource list. So each
// kept page, and each form it draws, gets a list holding only what its own streams name.
const PRUNABLE = ['XObject', 'Font', 'Pattern', 'Shading', 'ExtGState', 'Properties'];

function streamText(stream) {
  try { return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'); } catch {
    return reject('UNSUPPORTED_FILE', 'a page could not be checked for leftover content, so it cannot be permanently cropped');
  }
}

// A copy of `res` limited to the names used in `text` (any /name counts, so the error is on the side of keeping).
function pruneResources(res, text, done) {
  const used = new Set();
  const queue = [];
  const read = (t) => {
    for (const [, n] of t.matchAll(/\/([^\s/\[\]()<>{}%]+)/g)) {
      const name = PDFName.of(n);
      if (!used.has(name)) { used.add(name); queue.push(name); }
    }
  };
  read(text);
  while (queue.length) {
    const name = queue.pop();
    for (const kind of PRUNABLE) {
      const entry = res.lookupMaybe(PDFName.of(kind), PDFDict)?.lookup(name);
      if (entry && kind !== 'Shading') follow(entry, read, done);
    }
  }
  const out = res.clone();
  for (const kind of PRUNABLE) {
    const all = res.lookupMaybe(PDFName.of(kind), PDFDict);
    if (!all) continue;
    const kept = all.clone();
    for (const name of kept.keys()) if (!used.has(name)) kept.delete(name);
    out.set(PDFName.of(kind), kept);
  }
  return out;
}

// Prunes what a used resource draws with: form XObjects, tiling patterns, soft-mask groups and Type3 glyphs.
function follow(entry, read, done) {
  let holder = entry.dict;
  let streams = [entry];
  if (entry instanceof PDFRawStream) {
    if (holder.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) return;
  } else if (entry instanceof PDFDict) {
    const mask = entry.lookup(PDFName.of('SMask'));
    const glyphs = entry.lookup(PDFName.of('CharProcs'));
    if (mask instanceof PDFDict) {
      const group = mask.lookup(PDFName.of('G'));
      holder = group?.dict;
      streams = [group];
    } else if (glyphs instanceof PDFDict) {
      holder = entry;
      streams = glyphs.keys().map((k) => glyphs.lookup(k));
    } else return;
  } else return;
  if (!holder) return;
  holder.delete(PDFName.of('PieceInfo')); // private editor data can hold the original artwork
  const own = holder.lookupMaybe(PDFName.of('Resources'), PDFDict);
  if (!own) streams.forEach((s) => read(streamText(s))); // it borrows the caller's list
  else if (!done.has(holder)) {
    done.add(holder);
    holder.set(PDFName.of('Resources'), pruneResources(own, streams.map(streamText).join('\n'), done));
  }
}

const annotsOf = (node) => {
  const annots = node.Annots();
  return Array.from({ length: annots?.size() ?? 0 }, (_, i) => annots.lookupMaybe(i, PDFDict)).filter(Boolean);
};

// Marks cropped steps with their picture, empties those source pages and their annotations (a kept page may still point at them),
// then prunes the kept pages. Must run before any page is copied.
function scrub(doc, steps, rasters) {
  const pages = doc.getPages();
  const byPage = new Map(rasters.map((r) => [r.page, r]));
  const done = new Set();
  const empty = (dict, spare) => { for (const k of dict.keys()) if (k !== spare) dict.delete(k); };
  for (const s of steps) {
    const { node } = pages[s.from - 1];
    if (s.crop) {
      const raster = byPage.get(s.from);
      if (!raster) reject('INVALID_ARGUMENT', `no image was sent for page ${s.from}`);
      s.flat = { ...raster, rotate: pages[s.from - 1].getRotation().angle, unit: node.lookup(PDFName.of('UserUnit')) };
      annotsOf(node).forEach((a) => empty(a));
      empty(node, PDFName.of('Type'));
      continue;
    }
    node.delete(PDFName.of('PieceInfo'));
    const res = node.Resources();
    if (res) {
      const c = node.Contents();
      const parts = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : c ? [c] : [];
      node.set(PDFName.of('Resources'), pruneResources(res, parts.map(streamText).join('\n'), done));
    }
    for (const a of annotsOf(node)) { // annotation appearances carry their own resource lists
      // The copy has no form, and a widget's field tree or actions can still reach values from cropped pages.
      if (a.lookup(PDFName.of('Subtype')) === PDFName.of('Widget')) for (const k of ['Parent', 'A', 'AA']) a.delete(PDFName.of(k));
      const ap = a.lookupMaybe(PDFName.of('AP'), PDFDict);
      for (const k of ap?.keys() ?? []) {
        const v = ap.lookup(k);
        for (const form of v instanceof PDFDict ? v.keys().map((x) => v.lookup(x)) : [v]) if (form instanceof PDFRawStream) follow(form, () => {}, done);
      }
    }
  }
}

async function pageOp(job) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(job.source), { updateMetadata: false });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the PDF is encrypted; page operations are not supported for it' : 'the PDF could not be read');
  }
  let srcDoc = null;
  if (job.op === 'insertPages') {
    try {
      srcDoc = await PDFDocument.load(new Uint8Array(job.insertSource), { updateMetadata: false });
    } catch (err) {
      return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the source PDF is encrypted; page insertion is not supported for it' : 'the source PDF could not be read');
    }
  }
  try {
    const steps = plan(doc.getPageCount(), job);
    let imported = [];
    let srcLinks = 0;
    if (srcDoc) {
      const srcCount = srcDoc.getPageCount();
      if (!Number.isSafeInteger(job.insertAt) || job.insertAt < 0 || job.insertAt > steps.length) reject('INVALID_ARGUMENT', 'the insertion index is outside the target document');
      if (!Array.isArray(job.sourcePages) || !job.sourcePages.length || !job.sourcePages.every((n) => inRange(n, srcCount))) reject('INVALID_ARGUMENT', 'a selected source page is not in the source document');
      const srcKeep = new Set(job.sourcePages.map((n) => n - 1));
      srcLinks = detach(srcDoc, srcKeep);
      steps.splice(job.insertAt, 0, ...job.sourcePages.map(() => ({ from: 0, imported: true })));
    }
    if (job.rasters) scrub(doc, steps, job.rasters);
    const keep = new Set(steps.filter((s) => s.from && !s.flat).map((s) => s.from - 1));
    const links = detach(doc, keep) + srcLinks;
    const out = await PDFDocument.create({ updateMetadata: false });
    const once = [...keep];
    const base = new Map(once.map((i, k) => [i, k]));
    const firsts = await out.copyPages(doc, once); // one pass shares fonts and images between pages
    const extras = await out.copyPages(doc, steps.filter((s) => s.copy).map((s) => s.from - 1)); // a separate pass, so a duplicate owns its annotations
    if (srcDoc) imported = await out.copyPages(srcDoc, job.sourcePages.map((n) => n - 1));
    let spare = 0;
    let imp = 0;
    for (const s of steps) {
      let page;
      if (s.imported) {
        page = out.addPage(imported[imp++]);
      } else if (s.flat) {
        const { width, height, bytes, rotate, unit } = s.flat;
        const image = await (bytes[0] === 0xff ? out.embedJpg(bytes) : out.embedPng(bytes));
        await image.embed(); // frees the decoded pixels now instead of holding every page's until save
        page = out.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
        page.setRotation(degrees(rotate));
        if (unit) page.node.set(PDFName.of('UserUnit'), unit);
      } else if (!s.from) {
        const anchor = firsts[base.get(s.anchor - 1)];
        page = out.addPage(job.size ?? [anchor.getWidth(), anchor.getHeight()]);
        if (!job.size) page.setRotation(anchor.getRotation()); // "match": same look as the neighbour
      } else {
        page = out.addPage(s.copy ? extras[spare++] : firsts[base.get(s.from - 1)]);
        if (s.rot) page.setRotation(degrees((page.getRotation().angle + s.rot) % 360));
        if (s.crop) applyCrop(page, s.crop);
      }
    }
    for (const [get, set] of [['getTitle', 'setTitle'], ['getAuthor', 'setAuthor'], ['getSubject', 'setSubject'], ['getKeywords', 'setKeywords']]) {
      try { const v = doc[get](); if (v) out[set](...(set === 'setKeywords' ? [[v]] : [v])); } catch { /* unreadable field: not carried */ }
    }
    const warnings = [];
    if (job.op === 'crop') {
      warnings.push(job.rasters
        ? 'Cropped pages are now images of the crop area only: their text is not searchable, and their links, annotations and form fields are gone. Other pages are not cropped. Title, author, subject and keywords are copied. The original file still has everything.'
        : 'Cropping changes the visible page box only; content outside the crop area remains in the PDF and is not securely redacted.');
    }
    const lost = LOST.filter(([k]) => doc.catalog.has(PDFName.of(k))).map(([, label]) => label);
    if (lost.length) warnings.push(`Not carried into the new copy: ${lost.join(', ')}.`);
    if (doc.catalog.has(PDFName.of('AcroForm')) || srcDoc?.catalog.has(PDFName.of('AcroForm'))) warnings.push('Form fields keep their appearance but are no longer fillable in the new copy.');
    if (signed(doc) || (srcDoc && signed(srcDoc))) warnings.push('This PDF has digital signatures; the new copy is a rewrite and carries none.');
    if (links) warnings.push(`${links} link${links === 1 ? '' : 's'} to pages were removed because the page sequence changed.`);

    const bytes = await out.save();
    const check = await PDFDocument.load(bytes, { updateMetadata: false }).catch(() => null); // the output must reopen with the planned pages
    if (check?.getPageCount() !== steps.length) return fail('PROCESS_FAILED', 'the new PDF did not pass its re-read check');
    return { ok: true, bytes, pageMap: steps.map((s) => ({ from: s.from, ...(s.copy && { copy: true }), ...(s.imported && { imported: true }) })), warnings };
  } catch (err) {
    return err?.code ? fail(err.code, err.message) : fail('PROCESS_FAILED', 'the pages could not be changed');
  }
}

async function mergeOp(job) {
  const fail = (code, message) => ({ ok: false, code, message });
  const loaded = [];
  for (const src of job.sources ?? []) {
    let doc;
    try {
      doc = await PDFDocument.load(new Uint8Array(src.buffer), { updateMetadata: false });
    } catch (err) {
      return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError'
        ? `"${src.name}" is encrypted; merge is not supported for it`
        : `"${src.name}" could not be read`);
    }
    const count = doc.getPageCount();
    if (!Array.isArray(src.pages) || !src.pages.length || !src.pages.every((n) => inRange(n, count))) {
      return fail('INVALID_ARGUMENT', `selected pages for "${src.name}" are outside its ${count} page${count === 1 ? '' : 's'}`);
    }
    loaded.push({ src, doc });
  }
  try {
    const out = await PDFDocument.create({ updateMetadata: false });
    let links = 0;
    let totalPages = 0;
    for (const { src, doc } of loaded) {
      const indices = src.pages.map((n) => n - 1);
      links += detach(doc, new Set(indices));
      const copied = await out.copyPages(doc, indices);
      for (const page of copied) out.addPage(page);
      totalPages += copied.length;
    }
    for (const [get, set] of [['getTitle', 'setTitle'], ['getAuthor', 'setAuthor'], ['getSubject', 'setSubject'], ['getKeywords', 'setKeywords']]) {
      try { const v = loaded[0].doc[get](); if (v) out[set](...(set === 'setKeywords' ? [[v]] : [v])); } catch { /* unreadable field: not carried */ }
    }
    const lost = LOST.filter(([k]) => loaded.some(({ doc }) => doc.catalog.has(PDFName.of(k)))).map(([, label]) => label);
    const warnings = [];
    if (lost.length) warnings.push(`Not carried into the merged PDF: ${lost.join(', ')}.`);
    if (loaded.some(({ doc }) => doc.catalog.has(PDFName.of('AcroForm')))) warnings.push('Form fields keep their appearance but are no longer fillable in the merged PDF.');
    if (loaded.some(({ doc }) => signed(doc))) warnings.push('One or more source PDFs have digital signatures; the merged copy is a rewrite and carries none.');
    if (links) warnings.push(`${links} link${links === 1 ? '' : 's'} to pages were removed because the page sequence changed.`);

    const bytes = await out.save();
    const check = await PDFDocument.load(bytes, { updateMetadata: false }).catch(() => null);
    if (check?.getPageCount() !== totalPages) return fail('PROCESS_FAILED', 'the merged PDF did not pass its re-read check');
    return { ok: true, bytes, pageCount: totalPages, warnings };
  } catch (err) {
    return err?.code ? fail(err.code, err.message) : fail('PROCESS_FAILED', 'the PDFs could not be merged');
  }
}

// Extracts 1-based `job.pages` (converted to 0-based indices internally) into a new PDFDocument.
async function extractOp(job) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(job.source), { updateMetadata: false });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError'
      ? 'the PDF is encrypted; split and extract are not supported for it'
      : 'the PDF could not be read');
  }
  const count = doc.getPageCount();
  const pages = job.pages;
  if (!Array.isArray(pages) || !pages.length || !pages.every((n) => inRange(n, count))) {
    return fail('INVALID_ARGUMENT', `selected pages are outside the document's ${count} page${count === 1 ? '' : 's'}`);
  }
  try {
    const indices = pages.map((n) => n - 1); // 1-based user page numbers -> 0-based pdf-lib indices
    const links = detach(doc, new Set(indices));
    const out = await PDFDocument.create({ updateMetadata: false });
    const copied = await out.copyPages(doc, indices);
    for (const page of copied) out.addPage(page);
    for (const [get, set] of [['getTitle', 'setTitle'], ['getAuthor', 'setAuthor'], ['getSubject', 'setSubject'], ['getKeywords', 'setKeywords']]) {
      try { const v = doc[get](); if (v) out[set](...(set === 'setKeywords' ? [[v]] : [v])); } catch { /* unreadable field: not carried */ }
    }
    const lost = LOST.filter(([k]) => doc.catalog.has(PDFName.of(k))).map(([, label]) => label);
    const warnings = [];
    if (lost.length) warnings.push(`Not carried into the new PDF: ${lost.join(', ')}.`);
    if (doc.catalog.has(PDFName.of('AcroForm'))) warnings.push('Form fields keep their appearance but are no longer fillable in the new PDF.');
    if (signed(doc)) warnings.push('This PDF has digital signatures; the new copy is a rewrite and carries none.');
    if (links) warnings.push(`${links} link${links === 1 ? '' : 's'} to pages were removed because the page sequence changed.`);

    const bytes = await out.save();
    const check = await PDFDocument.load(bytes, { updateMetadata: false }).catch(() => null);
    if (check?.getPageCount() !== copied.length) return fail('PROCESS_FAILED', 'the output PDF did not pass its re-read check');
    return { ok: true, bytes, pageCount: copied.length, warnings };
  } catch (err) {
    return err?.code ? fail(err.code, err.message) : fail('PROCESS_FAILED', 'the pages could not be extracted');
  }
}

function parseMetadataDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(typeof s === 'string' ? s.trim() : '');
  if (!m) return null;
  const [, y, mo, d, hh = '00', mi = '00'] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi));
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +mo - 1 && dt.getUTCDate() === +d && +hh <= 23 && +mi <= 59 ? dt : null;
}

// Updates only the standard Info fields provided in `job.updates`, leaving Producer/Creator and unedited fields untouched.
async function metadataOp(job) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(job.source), { updateMetadata: false });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError'
      ? 'the PDF is encrypted; metadata editing is not supported for it'
      : 'the PDF could not be read');
  }
  const u = job.updates && typeof job.updates === 'object' ? job.updates : {};
  try {
    if (typeof u.title === 'string') doc.setTitle(u.title);
    if (typeof u.author === 'string') doc.setAuthor(u.author);
    if (typeof u.subject === 'string') doc.setSubject(u.subject);
    if (typeof u.keywords === 'string') doc.setKeywords(u.keywords.split(',').map((s) => s.trim()).filter(Boolean));
    if (u.creationDate !== undefined) {
      const dt = parseMetadataDate(u.creationDate);
      if (!dt) return fail('INVALID_ARGUMENT', 'creationDate is invalid');
      doc.setCreationDate(dt);
    }
    if (u.modificationDate !== undefined) {
      const dt = parseMetadataDate(u.modificationDate);
      if (!dt) return fail('INVALID_ARGUMENT', 'modificationDate is invalid');
      doc.setModificationDate(dt);
    }

    const warnings = [];
    if (signed(doc)) warnings.push('This PDF has digital signatures; saving a copy with updated metadata rewrites the PDF and invalidates them.');
    if (doc.catalog.has(PDFName.of('Metadata'))) {
      warnings.push('This PDF contains an XMP metadata stream; standard Info fields were updated, but XMP metadata was left unchanged.');
    }

    const bytes = await doc.save();
    const check = await PDFDocument.load(bytes, { updateMetadata: false }).catch(() => null);
    if (check?.getPageCount() !== doc.getPageCount()) return fail('PROCESS_FAILED', 'the saved PDF did not pass its re-read check');
    return { ok: true, bytes, warnings };
  } catch (err) {
    return err?.code ? fail(err.code, err.message) : fail('PROCESS_FAILED', 'the metadata could not be updated');
  }
}

async function formOp(job) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(job.source), { updateMetadata: false, preserveXFA: true });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError'
      ? 'the PDF is encrypted; form filling is not supported for it'
      : 'the PDF could not be read');
  }

  try {
    if (!doc.catalog.has(PDFName.of('AcroForm'))) {
      return fail('UNSUPPORTED_FILE', 'this PDF does not contain an AcroForm');
    }
    const form = doc.getForm();
    const hasXfa = form.hasXFA();
    const allFields = form.getFields();
    if (hasXfa && allFields.length === 0) {
      return fail('UNSUPPORTED_FILE', 'this PDF uses an XFA form, which is not supported');
    }

    const warnings = [];
    if (hasXfa) warnings.push('This PDF contains XFA data alongside AcroForm fields; only standard AcroForm fields were updated.');
    if (signed(doc)) warnings.push('This PDF has digital signatures; saving a filled copy rewrites the PDF and invalidates them.');

    let applied = 0;
    let skipped = 0;
    const unsupportedNames = [];

    for (const f of allFields) {
      if (f instanceof PDFSignature) unsupportedNames.push(`${f.getName()} (signature)`);
    }
    if (unsupportedNames.length) {
      warnings.push(`Signature fields are not editable and were left untouched: ${unsupportedNames.slice(0, 5).join(', ')}${unsupportedNames.length > 5 ? '…' : ''}.`);
    }

    for (const entry of Array.isArray(job.fields) ? job.fields : []) {
      const field = form.getFieldMaybe(entry.name);
      if (!field) { skipped += 1; continue; }
      if (field.isReadOnly() || field instanceof PDFSignature || field instanceof PDFButton) {
        skipped += 1;
        continue;
      }
      if (entry.kind === 'text' && field instanceof PDFTextField) {
        const maxLen = field.getMaxLength();
        const text = typeof maxLen === 'number' && maxLen > 0 && entry.value.length > maxLen
          ? entry.value.slice(0, maxLen)
          : entry.value;
        field.setText(text);
        applied += 1;
      } else if (entry.kind === 'checkbox' && field instanceof PDFCheckBox) {
        if (entry.value) field.check(); else field.uncheck();
        applied += 1;
      } else if (entry.kind === 'radio' && field instanceof PDFRadioGroup) {
        if (entry.value === '') { field.clear(); applied += 1; }
        else if (field.getOptions().includes(entry.value)) { field.select(entry.value); applied += 1; }
        else skipped += 1;
      } else if (entry.kind === 'select' && (field instanceof PDFDropdown || field instanceof PDFOptionList)) {
        const opts = new Set(field.getOptions());
        const vals = (Array.isArray(entry.value) ? entry.value : [entry.value]).filter((v) => v !== '' && opts.has(v));
        if (vals.length === 0) { field.clear(); applied += 1; }
        else if (field instanceof PDFDropdown && !field.isMultiselect()) { field.select(vals[0]); applied += 1; }
        else { field.select(vals); applied += 1; }
      } else {
        skipped += 1;
      }
    }

    if (skipped > 0) warnings.push(`${skipped} form field${skipped === 1 ? ' was' : 's were'} skipped (read-only, unsupported, or unmatched).`);

    try {
      form.updateFieldAppearances();
    } catch {
      warnings.push('Some field appearances could not be regenerated; values were still saved.');
    }

    if (job.flatten === true) {
      form.flatten();
      warnings.push('Form fields were flattened into page content and are no longer editable in the saved copy.');
    }

    const bytes = await doc.save();
    const check = await PDFDocument.load(bytes, { updateMetadata: false }).catch(() => null);
    if (check?.getPageCount() !== doc.getPageCount()) return fail('PROCESS_FAILED', 'the saved PDF did not pass its re-read check');
    return { ok: true, bytes, applied, skipped, warnings };
  } catch (err) {
    return err?.code ? fail(err.code, err.message) : fail('PROCESS_FAILED', 'the form could not be saved');
  }
}

const STYLES = ['normal', 'bold', 'italic', 'boldItalic'];
const knownFont = (name) => Object.hasOwn(FONTS, fontName(name));

// Embeds (once per document) a subset of the bundled font; unknown names and styles fall back to the default, upright.
const fontLoader = (doc) => {
  const cache = new Map();
  doc.registerFontkit(fontkit);
  return (name, style = 'normal') => {
    const { dir, files } = FONTS[knownFont(name) ? fontName(name) : DEFAULT_FONT];
    const file = `${dir}/${files[Math.max(0, STYLES.indexOf(style))]}`;
    if (!cache.has(file)) cache.set(file, doc.embedFont(readFileSync(new URL(`../../renderer/fonts/${file}`, import.meta.url)), { subset: true }));
    return cache.get(file);
  };
};

// Characters the font has no glyph for become '?' (a custom font would otherwise draw an empty box without saying so).
function sanitizeText(text, font) {
  const glyphs = new Set(font.getCharacterSet());
  let out = '';
  let replaced = 0;
  for (const ch of text) {
    if (ch === '\r') continue;
    if (ch === '\n' || ch === '\t') { out += ch === '\t' ? ' ' : '\n'; continue; }
    if (glyphs.has(ch.codePointAt(0)) || /\p{Default_Ignorable_Code_Point}/u.test(ch)) out += ch;
    else { out += '?'; replaced += 1; }
  }
  return { text: out, replaced };
}

// fontkit reverses a whole right-to-left line, numbers and Latin words included, so pre-reverse those runs.
// shortcut: no full bidi (Arabic inside a line that starts in Latin stays unshaped) and no mark positioning; use a bidi library if needed.
const rtlSafe = (line) => (/^[\p{Script=Common}\p{Script=Inherited}]*\p{Script=Arabic}/u.test(line)
  ? line.replace(/[\p{Nd}\p{Script=Latin}]+(?:[.,:/\-]+[\p{Nd}\p{Script=Latin}]+)*/gu, (run) => [...run].reverse().join(''))
  : line);

function wrapLines(text, font, size, maxWidth) {
  const lines = [];
  for (const para of text.split('\n')) {
    if (!para) { lines.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const test = line + word;
      if (line && font.widthOfTextAtSize(test.trimEnd(), size) > maxWidth) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = test;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

async function overlaysOp({ source, overlays, assets = {} }) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(source), { updateMetadata: false, preserveXFA: true });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the PDF is encrypted; export is not supported for it' : 'the PDF could not be read');
  }
  const pages = doc.getPages();
  const getFont = fontLoader(doc);
  const images = new Map();
  const getImage = async (assetId) => {
    if (images.has(assetId)) return images.get(assetId);
    const asset = assets?.[assetId];
    if (!asset?.bytes) return null;
    const embedded = asset.mime === 'image/png' ? await doc.embedPng(asset.bytes) : await doc.embedJpg(asset.bytes);
    images.set(assetId, embedded);
    return embedded;
  };

  let drawn = 0;
  let skipped = 0;
  let glyphFallbacks = 0;
  let fontFallbacks = 0;
  let clipped = 0;
  let mirroredExif = 0;
  let opacityFallbacks = 0;
  let signatures = 0;

  for (const raw of Array.isArray(overlays) ? overlays : []) {
    if (!raw || typeof raw !== 'object' || !Number.isSafeInteger(raw.pageIndex) || raw.pageIndex < 0 || raw.pageIndex >= pages.length) {
      skipped += 1;
      continue;
    }
    const r = box(raw.rect);
    if (!r) { skipped += 1; continue; }
    const page = pages[raw.pageIndex];
    const rot = clamp(raw.rotation, -360, 360, 0);

    if (raw.type === 'image' || raw.type === 'signature') {
      const embedded = typeof raw.assetId === 'string' ? await getImage(raw.assetId).catch(() => null) : null;
      if (!embedded) { skipped += 1; continue; }
      const ori = Number.isSafeInteger(raw.orientation) ? raw.orientation : 1;
      if (ori === 2 || ori === 4 || ori === 5 || ori === 7) mirroredExif += 1;
      const exifRot = ori === 3 ? 180 : ori === 6 ? 90 : ori === 8 ? 270 : 0;
      const pageRot = ((page.getRotation().angle % 360) + 360) % 360;
      const pageSwap = pageRot === 90 || pageRot === 270;
      const screenW = Math.max(12, pageSwap ? (r[3] - r[1]) : (r[2] - r[0]));
      const screenH = Math.max(10, pageSwap ? (r[2] - r[0]) : (r[3] - r[1]));
      const exifSwap = exifRot === 90 || exifRot === 270;
      const drawW = exifSwap ? screenH : screenW;
      const drawH = exifSwap ? screenW : screenH;
      const totalRot = rot + exifRot - pageRot;
      const rad = (-totalRot * Math.PI) / 180;
      const cx = (r[0] + r[2]) / 2;
      const cy = (r[1] + r[3]) / 2;
      const x = cx - ((drawW / 2) * Math.cos(rad) - (drawH / 2) * Math.sin(rad));
      const y = cy - ((drawW / 2) * Math.sin(rad) + (drawH / 2) * Math.cos(rad));
      const opacity = clamp(raw.opacity, 0, 1, 1);
      try {
        page.drawImage(embedded, { x, y, width: drawW, height: drawH, opacity, ...(totalRot !== 0 && { rotate: degrees(-totalRot) }) });
      } catch {
        opacityFallbacks += 1;
        page.drawImage(embedded, { x, y, width: drawW, height: drawH, ...(totalRot !== 0 && { rotate: degrees(-totalRot) }) });
      }
      drawn += 1;
      if (raw.type === 'signature') signatures += 1;
      continue;
    }

    const text = typeof raw.text === 'string' ? raw.text.slice(0, 20000) : '';
    if (!text.trim()) { skipped += 1; continue; }

    if (raw.fontFamily && !knownFont(raw.fontFamily)) fontFallbacks += 1;
    const font = await getFont(raw.fontFamily, STYLES[(raw.bold === true ? 1 : 0) + (raw.italic === true ? 2 : 0)]);
    const size = clamp(raw.fontSize, 4, 200, 12);
    const colorHex = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : '#26211d';
    const [cr, cg, cb] = rgb(colorHex);
    const align = raw.align === 'center' || raw.align === 'right' ? raw.align : 'left';

    const safe = sanitizeText(text, font);
    glyphFallbacks += safe.replaced;

    const [x0, y0, x1, y1] = r;
    const width = Math.max(12, x1 - x0);
    const lines = wrapLines(safe.text, font, size, width);
    const lineHeight = size * 1.25;

    let y = y1 - size;
    for (const line of lines) {
      if (y < y0) { clipped += 1; break; }
      const lw = line ? font.widthOfTextAtSize(line, size) : 0;
      const x = align === 'center' ? x0 + Math.max(0, (width - lw) / 2)
        : align === 'right' ? x0 + Math.max(0, width - lw)
          : x0;
      if (line) {
        page.drawText(rtlSafe(line), {
          x,
          y,
          size,
          font,
          color: pdfRgb(cr, cg, cb),
          ...(rot !== 0 && { rotate: degrees(-rot) }),
        });
        // underline / strikethrough: a line from the text origin, turned with the text
        const th = Math.max(0.5, size * 0.06);
        const cos = Math.cos((-rot * Math.PI) / 180);
        const sin = Math.sin((-rot * Math.PI) / 180);
        for (const dy of [raw.underline === true && -size * 0.12, raw.strike === true && size * 0.3]) {
          if (dy === false) continue;
          const at = (dx) => ({ x: x + dx * cos - dy * sin, y: y + dx * sin + dy * cos });
          page.drawLine({ start: at(0), end: at(lw), thickness: th, color: pdfRgb(cr, cg, cb) });
        }
      }
      y -= lineHeight;
    }
    drawn += 1;
  }

  const warnings = [];
  if (skipped > 0) warnings.push(`${skipped} empty or invalid overlay${skipped === 1 ? ' was' : 's were'} skipped.`);
  if (fontFallbacks > 0) warnings.push(`${fontFallbacks} overlay${fontFallbacks === 1 ? '' : 's'} used an unsupported font and fell back to ${DEFAULT_FONT}.`);
  if (glyphFallbacks > 0) warnings.push(`${glyphFallbacks} unsupported character${glyphFallbacks === 1 ? ' was' : 's were'} replaced with '?' (the chosen font has no glyph for them).`);
  if (clipped > 0) warnings.push(`${clipped} text overlay${clipped === 1 ? '' : 's'} exceeded box height and clipped.`);
  if (mirroredExif > 0) warnings.push(`${mirroredExif} JPEG image${mirroredExif === 1 ? ' has' : 's have'} a mirrored EXIF orientation that cannot be mirrored in PDF export.`);
  if (opacityFallbacks > 0) warnings.push(`${opacityFallbacks} image overlay${opacityFallbacks === 1 ? '' : 's'} could not apply opacity reliably and exported at full opacity.`);
  if (signatures > 0) warnings.push('Visual signatures were exported as page images; they are not cryptographic or verified digital signatures.');
  if (signed(doc)) warnings.push('This PDF has digital signatures; the exported copy is a full rewrite and they are no longer valid.');

  const bytes = await doc.save();
  const check = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true }).catch(() => null);
  if (check?.getPageCount() !== pages.length) return fail('PROCESS_FAILED', 'the exported PDF did not pass its re-read check');
  return { ok: true, bytes, drawn, skipped, warnings };
}

function watermarkCenters(pw, ph, dw, dh, wm) {
  if (wm.repeat) {
    const stepX = Math.max(dw * 1.4, pw / 3, 48);
    const stepY = Math.max(dh * 1.8, ph / 4, 48);
    const cols = Math.min(8, Math.max(1, Math.ceil(pw / stepX)));
    const rows = Math.min(8, Math.max(1, Math.ceil(ph / stepY)));
    const startX = (pw - (cols - 1) * stepX) / 2;
    const startY = (ph - (rows - 1) * stepY) / 2;
    const pts = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) pts.push([startX + c * stepX, startY + r * stepY]);
    }
    return pts;
  }
  if (wm.position === 'Custom') {
    return [[pw * (clamp(wm.customX, 0, 100, 50) / 100), ph * (1 - clamp(wm.customY, 0, 100, 50) / 100)]];
  }
  const margin = Math.min(36, pw * 0.08, ph * 0.08);
  const cx = pw / 2;
  const cy = ph / 2;
  const map = {
    Center: [cx, cy],
    'Top left': [margin + dw / 2, ph - margin - dh / 2],
    'Top center': [cx, ph - margin - dh / 2],
    'Top right': [pw - margin - dw / 2, ph - margin - dh / 2],
    'Bottom left': [margin + dw / 2, margin + dh / 2],
    'Bottom center': [cx, margin + dh / 2],
    'Bottom right': [pw - margin - dw / 2, margin + dh / 2],
  };
  return [map[wm.position] ?? map.Center];
}

async function watermarkOp({ source, watermark: wm, asset }) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(source), { updateMetadata: false, preserveXFA: true });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the PDF is encrypted; watermark export is not supported for it' : 'the PDF could not be read');
  }
  const pages = doc.getPages();
  let targets;
  if (Array.isArray(wm?.pages) && wm.pages.length > 0) {
    const seen = new Set();
    targets = [];
    for (const n of wm.pages) {
      if (!Number.isSafeInteger(n) || n < 1 || n > pages.length) return fail('INVALID_ARGUMENT', `page ${n} is outside 1..${pages.length}`);
      if (!seen.has(n - 1)) { seen.add(n - 1); targets.push(n - 1); }
    }
  } else {
    targets = pages.map((_, i) => i);
  }

  const rot = clamp(wm.rotation, -180, 180, -45);
  const opacity = clamp(wm.opacity, 0, 100, 30) / 100;
  const sizePct = clamp(wm.size, 1, 200, 60);
  let glyphFallbacks = 0;
  let mirroredExif = 0;
  let opacityFallbacks = 0;

  let font = null;
  let safeText = '';
  let color = null;
  let embedded = null;
  let exifRot = 0;

  if (wm.kind === 'image') {
    if (!asset?.bytes) return fail('NOT_FOUND', 'watermark image asset could not be read');
    embedded = asset.mime === 'image/png' ? await doc.embedPng(asset.bytes) : await doc.embedJpg(asset.bytes);
    const ori = Number.isSafeInteger(wm.orientation) ? wm.orientation : 1;
    if (ori === 2 || ori === 4 || ori === 5 || ori === 7) mirroredExif += 1;
    exifRot = ori === 3 ? 180 : ori === 6 ? 90 : ori === 8 ? 270 : 0;
  } else {
    font = await fontLoader(doc)(wm.fontFamily);
    const safe = sanitizeText(String(wm.text ?? '').slice(0, 1000), font);
    safeText = safe.text;
    glyphFallbacks = safe.replaced;
    if (!safeText.trim()) return fail('INVALID_ARGUMENT', 'watermark text must not be empty');
    const hex = typeof wm.color === 'string' && /^#[0-9a-f]{6}$/i.test(wm.color) ? wm.color : '#26211d';
    const [cr, cg, cb] = rgb(hex);
    color = pdfRgb(cr, cg, cb);
  }

  for (const idx of targets) {
    const page = pages[idx];
    const { width: pw, height: ph } = page.getSize();
    if (wm.kind === 'image') {
      const swap = exifRot === 90 || exifRot === 270;
      const ratio = embedded.height / Math.max(1, embedded.width);
      const drawW = Math.max(12, pw * (sizePct / 100));
      const drawH = Math.max(10, drawW * ratio);
      const boxW = swap ? drawH : drawW;
      const boxH = swap ? drawW : drawH;
      const totalRot = rot + exifRot;
      const rad = (-totalRot * Math.PI) / 180;
      for (const [cx, cy] of watermarkCenters(pw, ph, boxW, boxH, wm)) {
        const x = cx - ((drawW / 2) * Math.cos(rad) - (drawH / 2) * Math.sin(rad));
        const y = cy - ((drawW / 2) * Math.sin(rad) + (drawH / 2) * Math.cos(rad));
        try {
          page.drawImage(embedded, { x, y, width: drawW, height: drawH, opacity, ...(totalRot !== 0 && { rotate: degrees(-totalRot) }) });
        } catch {
          opacityFallbacks += 1;
          page.drawImage(embedded, { x, y, width: drawW, height: drawH, ...(totalRot !== 0 && { rotate: degrees(-totalRot) }) });
        }
      }
    } else {
      const targetW = Math.max(16, pw * (sizePct / 100));
      const baseW = Math.max(1, font.widthOfTextAtSize(safeText, 100));
      const fontSize = clamp(100 * (targetW / baseW), 6, 300, 36);
      const drawW = font.widthOfTextAtSize(safeText, fontSize);
      const drawH = fontSize * 0.72;
      const rad = (-rot * Math.PI) / 180;
      for (const [cx, cy] of watermarkCenters(pw, ph, drawW, drawH, wm)) {
        const x = cx - ((drawW / 2) * Math.cos(rad) - (drawH / 2) * Math.sin(rad));
        const y = cy - ((drawW / 2) * Math.sin(rad) + (drawH / 2) * Math.cos(rad));
        try {
          page.drawText(rtlSafe(safeText), { x, y, size: fontSize, font, color, opacity, ...(rot !== 0 && { rotate: degrees(-rot) }) });
        } catch {
          opacityFallbacks += 1;
          page.drawText(rtlSafe(safeText), { x, y, size: fontSize, font, color, ...(rot !== 0 && { rotate: degrees(-rot) }) });
        }
      }
    }
  }

  const warnings = [];
  if (glyphFallbacks > 0) warnings.push(`${glyphFallbacks} unsupported character${glyphFallbacks === 1 ? ' was' : 's were'} replaced with '?' (the chosen font has no glyph for them).`);
  if (mirroredExif > 0) warnings.push('The selected JPEG has a mirrored EXIF orientation that cannot be mirrored in PDF export.');
  if (opacityFallbacks > 0) warnings.push(`${opacityFallbacks} watermark draw${opacityFallbacks === 1 ? '' : 's'} could not apply opacity reliably and exported at full opacity.`);
  if (signed(doc)) warnings.push('This PDF has digital signatures; the exported copy is a full rewrite and they are no longer valid.');

  const bytes = await doc.save();
  const check = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true }).catch(() => null);
  if (check?.getPageCount() !== pages.length) return fail('PROCESS_FAILED', 'the exported PDF did not pass its re-read check');
  return { ok: true, bytes, appliedPages: targets.length, warnings };
}

function toRoman(num, upper) {
  if (num <= 0) return String(num);
  const table = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let n = Math.min(num, 3999);
  let out = '';
  for (const [val, sym] of table) {
    while (n >= val) { out += sym; n -= val; }
  }
  return upper ? out.toUpperCase() : out;
}

function toAlpha(num) {
  if (num <= 0) return String(num);
  let n = num;
  let out = '';
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function formatPageNumber(num, format) {
  if (format === 'i') return toRoman(num, false);
  if (format === 'I') return toRoman(num, true);
  if (format === 'a') return toAlpha(num);
  return String(num);
}

async function pageFurnitureOp({ source, config, exportDate }) {
  const fail = (code, message) => ({ ok: false, code, message });
  let doc;
  try {
    doc = await PDFDocument.load(new Uint8Array(source), { updateMetadata: false, preserveXFA: true });
  } catch (err) {
    return fail('UNSUPPORTED_FILE', err?.name === 'EncryptedPDFError' ? 'the PDF is encrypted; header/footer export is not supported for it' : 'the PDF could not be read');
  }
  const pages = doc.getPages();
  let targets;
  if (Array.isArray(config?.pages) && config.pages.length > 0) {
    const seen = new Set();
    targets = [];
    for (const n of config.pages) {
      if (!Number.isSafeInteger(n) || n < 1 || n > pages.length) return fail('INVALID_ARGUMENT', `page ${n} is outside 1..${pages.length}`);
      if (!seen.has(n - 1)) { seen.add(n - 1); targets.push(n - 1); }
    }
  } else {
    targets = pages.map((_, i) => i);
  }
  if (config?.excludeFirstPage) targets = targets.filter((idx) => idx !== 0);

  const font = await fontLoader(doc)(config?.fontFamily, config?.fontStyle);
  const fontSize = clamp(config?.fontSize, 6, 72, 10);
  const marginX = clamp(config?.marginX, 0, 200, 36);
  const marginY = clamp(config?.marginY, 0, 200, 36);
  const startNumber = Number.isSafeInteger(config?.startNumber) && config.startNumber >= 0 ? config.startNumber : 1;
  const format = config?.numberFormat ?? '1';
  const prefix = String(config?.prefix ?? '');
  const suffix = String(config?.suffix ?? '');
  const hex = typeof config?.color === 'string' && /^#[0-9a-f]{6}$/i.test(config.color) ? config.color : '#26211d';
  const [cr, cg, cb] = rgb(hex);
  const color = pdfRgb(cr, cg, cb);
  const dateStr = String(exportDate ?? '');

  let glyphFallbacks = 0;
  const hasBandText = (s) => Boolean(s && ['left', 'center', 'right'].some((k) => String(s[k] ?? '').trim()));
  const bands = [];
  if (hasBandText(config?.headerSlots)) bands.push(['header', config.headerSlots]);
  if (hasBandText(config?.footerSlots)) bands.push(['footer', config.footerSlots]);
  if (!bands.length && hasBandText(config?.slots)) {
    bands.push([config?.where === 'footer' ? 'footer' : 'header', config.slots]);
  }
  const totalPagesLabel = formatPageNumber(pages.length, format);

  targets.forEach((pageIdx, seqIdx) => {
    const page = pages[pageIdx];
    const { width: pw, height: ph } = page.getSize();
    const numStr = `${prefix}${formatPageNumber(startNumber + seqIdx, format)}${suffix}`;

    for (const [bandWhere, bandSlots] of bands) {
      const y = bandWhere === 'header' ? Math.max(4, ph - marginY - fontSize * 0.8) : Math.min(ph - fontSize, marginY);
      for (const align of ['left', 'center', 'right']) {
        const raw = String(bandSlots[align] ?? '').trim();
        if (!raw) continue;
        const resolved = raw
          .replace(/\{page\}/g, numStr)
          .replace(/\{pages\}/g, totalPagesLabel)
          .replace(/\{date\}/g, dateStr);
        const safe = sanitizeText(resolved.slice(0, 500), font);
        glyphFallbacks += safe.replaced;
        if (!safe.text.trim()) continue;
        const textWidth = font.widthOfTextAtSize(safe.text, fontSize);
        const x = align === 'left'
          ? marginX
          : align === 'right'
            ? Math.max(marginX, pw - marginX - textWidth)
            : Math.max(0, (pw - textWidth) / 2);
        page.drawText(rtlSafe(safe.text), { x, y, size: fontSize, font, color });
      }
    }
  });

  const warnings = [];
  if (glyphFallbacks > 0) warnings.push(`${glyphFallbacks} unsupported character${glyphFallbacks === 1 ? ' was' : 's were'} replaced with '?' (the chosen font has no glyph for them).`);
  if (signed(doc)) warnings.push('This PDF has digital signatures; the exported copy is a full rewrite and they are no longer valid.');

  const bytes = await doc.save();
  const check = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true }).catch(() => null);
  if (check?.getPageCount() !== pages.length) return fail('PROCESS_FAILED', 'the exported PDF did not pass its re-read check');
  return { ok: true, bytes, appliedPages: targets.length, warnings };
}

const TASKS = { pages: pageOp, merge: mergeOp, extract: extractOp, metadata: metadataOp, form: formOp, overlays: overlaysOp, watermark: watermarkOp, pageFurniture: pageFurnitureOp };
(TASKS[workerData.task] ?? run)(workerData).then(
  (res) => parentPort.postMessage(res, res.ok ? [res.bytes.buffer] : []),
  () => parentPort.postMessage({ ok: false, code: 'PROCESS_FAILED', message: 'the PDF worker failed' }),
);
