// Canonical Research note model and versioned sidecar schema. Plain serialisable data only: no PDF.js objects, DOM or paths.
// Research notes are stored beside, never inside, the PDF and remain strictly separate from ordinary PDF comments and annotations.
//
// Record:
//   { id, documentKey, pageIndex (0-based), text, created, modified (epoch ms),
//     annotationId?, quote?, collection?, linkBroken? }
//   text and quote are plain text or Markdown source only (never parsed or executed as HTML).
//   annotationId links optionally to an annotation/highlight record id in annotation-repository.js.
//   When a linked annotation is deleted, the note is preserved and linkBroken is marked true until explicitly unlinked.

export const RESEARCH_SIDECAR_SCHEMA = 'opal.research';
export const RESEARCH_SIDECAR_VERSION = 1;
export const MAX_RESEARCH_SIDECAR_BYTES = 16 * 1024 * 1024; // keep equal to LIMITS.MAX_RESEARCH_SIDECAR_BYTES in shared/contracts.js
export const MAX_RESEARCH_NOTES = 10000;
const MAX_NOTE_TEXT = 20000;
const MAX_QUOTE = 2000;
const MAX_COLLECTION = 120;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/; // same shape as LIMITS.ID_PATTERN

export const newResearchNoteId = () => crypto.randomUUID().replaceAll('-', '');

const num = (v, min, max, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const cleanLine = (v, max) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max) : '');
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '');

// Deterministic sort order: pageIndex ascending, then created ascending, then id ascending.
export function compareResearchNotes(a, b) {
  if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
  if (a.created !== b.created) return a.created - b.created;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Groups notes by collection name (sorted deterministically, 'Ungrouped' last).
export function groupResearchNotes(notes) {
  const groups = new Map();
  for (const note of [...notes].sort(compareResearchNotes)) {
    const key = note.collection || 'Ungrouped';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
  const names = [...groups.keys()].sort((a, b) => (a === 'Ungrouped' ? 1 : b === 'Ungrouped' ? -1 : a.localeCompare(b)));
  return names.map((collection) => ({ collection, notes: groups.get(collection) }));
}

// Resolves link state against live annotation existence: 'unlinked' | 'linked' | 'broken'.
export function getResearchLinkState(note, hasAnnotation) {
  if (!note?.annotationId) return 'unlinked';
  if (note.linkBroken) return 'broken';
  if (typeof hasAnnotation === 'function') return hasAnnotation(note.annotationId) ? 'linked' : 'broken';
  return 'linked';
}

// Untrusted record (sidecar content or caller input) -> clean record, or null when invalid.
// `documentKey` always wins over whatever the record claims.
export function normalizeResearchNote(raw, documentKey, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof documentKey !== 'string' || !documentKey) return null;
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return null;
  if (!Number.isSafeInteger(raw.pageIndex) || raw.pageIndex < 0 || raw.pageIndex > 1e6) return null;
  const text = cleanText(raw.text, MAX_NOTE_TEXT);
  const quote = cleanText(raw.quote, MAX_QUOTE).trim();
  if (!text.trim() && !quote && !(typeof raw.annotationId === 'string' && ID_PATTERN.test(raw.annotationId))) return null;
  const created = num(raw.created, 0, Number.MAX_SAFE_INTEGER, now);
  const rec = {
    id: raw.id,
    documentKey,
    pageIndex: raw.pageIndex,
    text,
    created,
    modified: num(raw.modified, created, Number.MAX_SAFE_INTEGER, created),
  };
  if (typeof raw.annotationId === 'string' && ID_PATTERN.test(raw.annotationId)) {
    rec.annotationId = raw.annotationId;
    if (raw.linkBroken === true) rec.linkBroken = true;
  }
  if (quote) rec.quote = quote;
  const collection = cleanLine(raw.collection, MAX_COLLECTION);
  if (collection) rec.collection = collection;
  return rec;
}

// New record from caller input (id and timestamps are filled in). Throws on invalid input.
export function createResearchNote(input, documentKey, { now = Date.now(), id = newResearchNoteId() } = {}) {
  const rec = normalizeResearchNote({ ...input, id, created: now, modified: now }, documentKey, now);
  if (!rec) throw new TypeError('invalid research note');
  return rec;
}

// ---- Sidecar: { schema, version, documentKey, updated, notes: [record] } ----
const MIGRATIONS = {};

// Never throws. Validates schema, version, and documentKey identity before trusting any records.
export function parseResearchSidecar(text, documentKey, now = Date.now()) {
  if (text == null) return { notes: [], warnings: [], preserve: false, damaged: false };
  const unreadable = (why, damaged = true) => ({ notes: [], warnings: [why], preserve: true, damaged });
  let raw;
  try { raw = text.length <= MAX_RESEARCH_SIDECAR_BYTES ? JSON.parse(text) : null; } catch { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== RESEARCH_SIDECAR_SCHEMA || !Number.isSafeInteger(raw.version) || raw.version < 1) {
    return unreadable('The saved research notes for this document are damaged and were not loaded.');
  }
  if (raw.documentKey !== documentKey) return unreadable('The saved research notes belong to a different document and were not loaded.');
  if (raw.version > RESEARCH_SIDECAR_VERSION) return unreadable('The saved research notes were written by a newer version of Opal and were not loaded.', false);
  try {
    for (let v = raw.version; v < RESEARCH_SIDECAR_VERSION; v += 1) raw = MIGRATIONS[v](raw);
  } catch { return unreadable('The saved research notes could not be upgraded and were not loaded.', false); }
  if (!Array.isArray(raw.notes)) return unreadable('The saved research notes for this document are damaged and were not loaded.');
  const seen = new Set();
  const notes = [];
  for (const item of raw.notes.slice(0, MAX_RESEARCH_NOTES)) {
    const rec = normalizeResearchNote(item, documentKey, now);
    if (rec && !seen.has(rec.id)) { seen.add(rec.id); notes.push(rec); }
  }
  notes.sort(compareResearchNotes);
  const skipped = raw.notes.length - notes.length;
  return { notes, warnings: skipped ? [`${skipped} saved research note${skipped === 1 ? ' was' : 's were'} invalid and skipped.`] : [], preserve: skipped > 0, damaged: false };
}

export const serializeResearchSidecar = (notes, documentKey, now = Date.now()) =>
  JSON.stringify({ schema: RESEARCH_SIDECAR_SCHEMA, version: RESEARCH_SIDECAR_VERSION, documentKey, updated: now, notes: [...notes].sort(compareResearchNotes) });
