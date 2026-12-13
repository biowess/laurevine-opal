// Research note repository: shared in-memory model per open document, persisted as a versioned sidecar through main.
// Keeps Research notes strictly separate from ordinary PDF comments and annotation objects while allowing optional links
// to annotation/highlight IDs. Deleting a linked annotation never deletes the Research note: it marks linkBroken instead.
import { bus } from '../../core/bus.js';
import { research as defaultApi } from '../../services/ipc.js';
import {
  MAX_RESEARCH_NOTES,
  compareResearchNotes,
  createResearchNote,
  getResearchLinkState,
  groupResearchNotes,
  normalizeResearchNote,
  parseResearchSidecar,
  serializeResearchSidecar,
} from '../../models/research-note.js';

const isMissingDocError = (err) => {
  const msg = String(err?.message ?? '');
  return msg.startsWith('NOT_FOUND:') || msg.startsWith('UNSUPPORTED_FILE:');
};

export function createResearchRepository({
  api = defaultApi,
  annotations = null,
  notify = (e) => bus.emit('research:changed', e),
  navigate = (e) => bus.emit('research:navigate', e),
  now = Date.now,
} = {}) {
  const docs = new Map(); // docId -> { key, items: Map(id -> record), preserve, dirty, writing }

  const state = (docId) => {
    const d = docs.get(docId);
    if (!d) throw new Error('research notes are not loaded for this document');
    return d;
  };

  const hasAnnotation = (docId) => {
    if (!annotations?.has?.(docId)) return null;
    return (annotationId) => Boolean(annotations.get(docId, annotationId));
  };

  const withLinkState = (docId, note) => ({
    ...note,
    linkState: getResearchLinkState(note, hasAnnotation(docId)),
  });

  const touch = (docId, d, kind, ids) => {
    d.dirty = true;
    notify({ docId, kind, ids });
  };

  // Loads a document's research notes, validating documentKey identity and falling back to .prev if damaged.
  // Missing/moved documents return missingDocument: true with no dirty state so saved data is never overwritten.
  async function load(docId) {
    let loaded;
    try {
      loaded = await api.load(docId);
    } catch (err) {
      if (isMissingDocError(err)) {
        docs.delete(docId);
        return { count: 0, warnings: ['The document is missing or moved; research notes could not be loaded.'], recovered: false, missingDocument: true };
      }
      throw err;
    }
    const { documentKey, json } = loaded;
    let parsed = parseResearchSidecar(json, documentKey, now());
    let recovered = false;
    if (parsed.damaged) {
      const prev = await api.load(docId, 'previous').catch(() => null);
      const alt = prev?.json != null ? parseResearchSidecar(prev.json, documentKey, now()) : null;
      if (alt && !alt.damaged && !(alt.preserve && !alt.notes.length)) {
        parsed = { ...alt, warnings: ['The saved research notes were damaged; the last good backup was restored.', ...alt.warnings], preserve: true };
        recovered = true;
      }
    }
    docs.set(docId, {
      key: documentKey,
      items: new Map(parsed.notes.map((n) => [n.id, n])),
      preserve: parsed.preserve,
      dirty: false,
      writing: Promise.resolve(),
    });
    notify({ docId, kind: 'load', ids: parsed.notes.map((n) => n.id) });
    return { count: parsed.notes.length, warnings: parsed.warnings, recovered, missingDocument: false };
  }

  function flush(docId) {
    const d = docs.get(docId);
    if (!d) return Promise.resolve(false);
    const run = async () => {
      if (!d.dirty) return false;
      d.dirty = false;
      const backup = d.preserve;
      try {
        await api.save(docId, serializeResearchSidecar([...d.items.values()], d.key, now()), backup);
      } catch (err) {
        d.dirty = true;
        throw err;
      }
      if (backup) d.preserve = false;
      return true;
    };
    const result = d.writing.then(run);
    d.writing = result.catch(() => {});
    return result;
  }

  async function unload(docId) {
    await flush(docId);
    docs.delete(docId);
  }

  function list(docId, { pageIndex, collection } = {}) {
    let notes = [...state(docId).items.values()].sort(compareResearchNotes);
    if (pageIndex !== undefined) notes = notes.filter((n) => n.pageIndex === pageIndex);
    if (collection !== undefined) notes = notes.filter((n) => (n.collection ?? '') === collection);
    return notes.map((n) => withLinkState(docId, n));
  }

  const listGrouped = (docId, filter) => groupResearchNotes(list(docId, filter));

  function listCollections(docId) {
    const names = new Set();
    for (const n of state(docId).items.values()) if (n.collection) names.add(n.collection);
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  function get(docId, id) {
    const rec = state(docId).items.get(id);
    return rec ? withLinkState(docId, rec) : null;
  }

  function add(docId, input) {
    const d = state(docId);
    if (d.items.size >= MAX_RESEARCH_NOTES) throw new RangeError('too many research notes in this document');
    const rec = createResearchNote(input, d.key, { now: now() });
    d.items.set(rec.id, rec);
    touch(docId, d, 'add', [rec.id]);
    return withLinkState(docId, rec);
  }

  function update(docId, id, patch) {
    const d = state(docId);
    const old = d.items.get(id);
    if (!old) return null;
    const { id: _i, documentKey: _k, created: _c, modified: _m, ...rest } = patch;
    const merged = { ...old, ...rest, modified: now() };
    if (rest.annotationId === null) { delete merged.annotationId; delete merged.linkBroken; }
    if (rest.quote === null) delete merged.quote;
    if (rest.collection === null) delete merged.collection;
    const rec = normalizeResearchNote(merged, d.key, now());
    if (!rec) throw new TypeError('invalid research note patch');
    d.items.set(id, rec);
    touch(docId, d, 'update', [id]);
    return withLinkState(docId, rec);
  }

  function remove(docId, id) {
    const d = state(docId);
    if (!d.items.delete(id)) return false;
    touch(docId, d, 'remove', [id]);
    return true;
  }

  function linkAnnotation(docId, noteId, annotationId, { quote } = {}) {
    const d = state(docId);
    const old = d.items.get(noteId);
    if (!old) return null;
    const ann = annotations?.has?.(docId) ? annotations.get(docId, annotationId) : null;
    const nextQuote = quote ?? old.quote ?? ann?.quote ?? (ann?.text || undefined);
    return update(docId, noteId, { annotationId, linkBroken: false, ...(nextQuote ? { quote: nextQuote } : {}) });
  }

  const unlinkAnnotation = (docId, noteId) => update(docId, noteId, { annotationId: null, linkBroken: false });

  function collectHighlight(docId, annotation, { text = '', collection } = {}) {
    if (!annotation?.id) throw new TypeError('annotation is required');
    const quote = annotation.quote || annotation.text || '';
    return add(docId, {
      pageIndex: annotation.pageIndex,
      annotationId: annotation.id,
      quote,
      text: text || quote,
      ...(collection ? { collection } : {}),
    });
  }

  // Collects unlinked highlight annotations from annotation-repository into Research notes.
  function collectHighlights(docId, { collection, pageIndex } = {}) {
    if (!annotations?.has?.(docId)) return [];
    const d = state(docId);
    const linked = new Set([...d.items.values()].map((n) => n.annotationId).filter(Boolean));
    const highlights = annotations.list(docId, pageIndex).filter((a) => a.type === 'highlight' && !linked.has(a.id));
    return highlights.map((a) => collectHighlight(docId, a, { collection }));
  }

  // Explicit broken-link preservation when annotations are removed or reloaded.
  function handleAnnotationsChanged(event) {
    const d = docs.get(event?.docId);
    if (!d) return [];
    const changed = [];
    if (event.kind === 'remove') {
      const removed = new Set(event.ids ?? []);
      for (const [id, note] of d.items) {
        if (note.annotationId && removed.has(note.annotationId) && !note.linkBroken) {
          d.items.set(id, { ...note, linkBroken: true });
          changed.push(id);
        }
      }
    } else if (event.kind === 'add' || event.kind === 'load') {
      const check = hasAnnotation(event.docId);
      if (!check) return [];
      for (const [id, note] of d.items) {
        if (!note.annotationId) continue;
        const broken = !check(note.annotationId);
        if (Boolean(note.linkBroken) !== broken) {
          const next = { ...note };
          if (broken) next.linkBroken = true; else delete next.linkBroken;
          d.items.set(id, next);
          changed.push(id);
        }
      }
    }
    if (changed.length) touch(event.docId, d, 'link-state', changed);
    return changed;
  }

  function navigateToNote(docId, noteId) {
    const note = get(docId, noteId);
    if (!note) return null;
    const target = {
      docId,
      noteId: note.id,
      pageIndex: note.pageIndex,
      annotationId: note.annotationId ?? null,
      linkState: note.linkState,
      quote: note.quote ?? null,
    };
    navigate(target);
    return target;
  }

  function stepReference(docId, currentNoteId, dir = 1, filter = {}) {
    const notes = list(docId, filter);
    if (!notes.length) return null;
    const idx = currentNoteId ? notes.findIndex((n) => n.id === currentNoteId) : -1;
    const step = dir < 0 ? -1 : 1;
    const nextIdx = idx === -1 ? (step > 0 ? 0 : notes.length - 1) : (idx + step + notes.length) % notes.length;
    return navigateToNote(docId, notes[nextIdx].id);
  }

  return {
    load,
    flush,
    unload,
    has: (docId) => docs.has(docId),
    isDirty: (docId) => Boolean(docs.get(docId)?.dirty),
    list,
    listGrouped,
    listCollections,
    get,
    add,
    update,
    remove,
    linkAnnotation,
    unlinkAnnotation,
    collectHighlight,
    collectHighlights,
    handleAnnotationsChanged,
    navigateToNote,
    stepReference,
  };
}
