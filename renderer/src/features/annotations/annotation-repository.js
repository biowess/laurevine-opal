// Annotation repository: the one shared in-memory model per open document, persisted as a versioned sidecar through main.
// When to write is annotation-autosave.js's job (it listens to `notify`); this module only writes on flush().
// Panels, overlay and comments list all read from here (docs/features/annotations.md). It knows nothing about PDF editing,
// PDF.js or the DOM: `api` is { load(docId, source?), save(docId, json, backup) } (services/ipc.js `annotations`), and `notify`
// is called with { docId, kind, ids, source, changes } after every change (defaults to the bus event 'annotations:changed').
// `source` is 'edit' (add/update/remove), 'history' (restore, used by undo/redo) or 'load'; `changes` is [{ id, before, after }] of immutable
// records (null for "absent"), which annotation-history.js turns into undo commands. This module does not know about history itself.
// Main picks the sidecar file from the handle's stable key; this module never sees a path.
import { bus } from '../../core/bus.js';
import { annotations as defaultApi } from '../../services/ipc.js';
import { MAX_ANNOTATIONS, createAnnotation, normalizeAnnotation, parseSidecar, serializeSidecar } from '../../models/annotation.js';

export function createAnnotationRepository({ api = defaultApi, notify = (e) => bus.emit('annotations:changed', e), now = Date.now } = {}) {
  const docs = new Map(); // docId -> { key, items: Map(id -> record), preserve, dirty, writing }

  const state = (docId) => {
    const d = docs.get(docId);
    if (!d) throw new Error('annotations are not loaded for this document');
    return d;
  };
  const touch = (docId, d, kind, changes, source = 'edit') => {
    d.dirty = true; // a failed save keeps it; the next flush() retries
    notify({ docId, kind, ids: changes.map((c) => c.id), source, changes });
  };

  // Loads (or reloads) a document's annotations. Damaged, unknown-version or invalid data never throws: it yields what could be
  // read plus warnings, and the unreadable original is backed up by main before the first save that would replace it.
  // A failed read (IO error) does throw: the caller must not treat that as "no annotations", or the next save would erase them.
  // Recovery: a sidecar that is damaged as a whole (or names another document) is replaced by the previous autosave when that one
  // validates; the damaged file is still backed up by main before the first save (preserve). `recovered` tells the caller.
  async function load(docId) {
    const { documentKey, json } = await api.load(docId);
    let parsed = parseSidecar(json, documentKey, now());
    let recovered = false;
    if (parsed.damaged) {
      const prev = await api.load(docId, 'previous').catch(() => null); // no usable fallback is not an error
      const alt = prev?.json != null ? parseSidecar(prev.json, documentKey, now()) : null;
      if (alt && !alt.damaged && !(alt.preserve && !alt.annotations.length)) {
        parsed = { ...alt, warnings: ['The saved annotations were damaged; the last good autosave was restored.', ...alt.warnings], preserve: true };
        recovered = true;
      }
    }
    docs.set(docId, { key: documentKey, items: new Map(parsed.annotations.map((a) => [a.id, a])), preserve: parsed.preserve, dirty: false, writing: Promise.resolve() });
    notify({ docId, kind: 'load', ids: parsed.annotations.map((a) => a.id), source: 'load', changes: [] });
    return { count: parsed.annotations.length, warnings: parsed.warnings, recovered };
  }

  // Writes pending changes now. Saves of one document run in order. Resolves true when something was written.
  function flush(docId) {
    const d = docs.get(docId);
    if (!d) return Promise.resolve(false);
    const run = async () => {
      if (!d.dirty) return false;
      d.dirty = false;
      const backup = d.preserve;
      try {
        await api.save(docId, serializeSidecar([...d.items.values()], d.key, now()), backup);
      } catch (err) { d.dirty = true; throw err; }
      if (backup) d.preserve = false; // the unreadable original is now in the backup file
      return true;
    };
    const result = d.writing.then(run);
    d.writing = result.catch(() => {});
    return result;
  }

  // Writes pending changes and forgets the document (call when its tab closes). Rejects, keeping the model, if the write fails.
  async function unload(docId) {
    await flush(docId);
    docs.delete(docId);
  }

  const list = (docId, pageIndex) => {
    const all = [...state(docId).items.values()];
    return pageIndex === undefined ? all : all.filter((a) => a.pageIndex === pageIndex);
  };

  function add(docId, input) {
    const d = state(docId);
    if (d.items.size >= MAX_ANNOTATIONS) throw new RangeError('too many annotations in this document');
    const rec = createAnnotation(input, d.key, { now: now() });
    d.items.set(rec.id, rec);
    touch(docId, d, 'add', [{ id: rec.id, before: null, after: rec }]);
    return rec;
  }

  // Merges a patch into a record (id, documentKey and created cannot change) and stamps `modified`. Returns the new record.
  function update(docId, id, patch) {
    const d = state(docId);
    const old = d.items.get(id);
    if (!old) return null;
    const { id: _i, documentKey: _k, created: _c, modified: _m, ...rest } = patch;
    const rec = normalizeAnnotation({ ...old, ...rest, style: { ...old.style, ...rest.style }, modified: now() }, d.key, now());
    if (!rec) throw new TypeError('invalid annotation patch');
    d.items.set(id, rec);
    touch(docId, d, 'update', [{ id, before: old, after: rec }]);
    return rec;
  }

  function remove(docId, id) {
    const d = state(docId);
    const old = d.items.get(id);
    if (!old) return false;
    d.items.delete(id);
    touch(docId, d, 'remove', [{ id, before: old, after: null }]);
    return true;
  }

  // Undo/redo only: puts a record back exactly as it was (same `modified`, no limit check), or deletes it when `rec` is null.
  function restore(docId, id, rec) {
    const d = state(docId);
    const before = d.items.get(id) ?? null;
    if (rec) d.items.set(id, rec); else d.items.delete(id);
    touch(docId, d, rec ? (before ? 'update' : 'add') : 'remove', [{ id, before, after: rec }], 'history');
  }

  // Sidecar JSON of the live model: the payload of an export (annotation-export.js). Writes nothing.
  const serialize = (docId) => { const d = state(docId); return serializeSidecar([...d.items.values()], d.key, now()); };

  return { load, flush, unload, serialize, list, get: (docId, id) => state(docId).items.get(id) ?? null, add, update, remove, restore, has: (docId) => docs.has(docId), isDirty: (docId) => Boolean(docs.get(docId)?.dirty) };
}
