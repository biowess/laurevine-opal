// Renderer-side repository for Opal text overlays, separate from annotation-repository.js.
// Persists changes atomically to the main-side overlay sidecar with debounced autosave and flush on close.
import { bus } from '../../core/bus.js';
import { createImageOverlay, createSignatureOverlay, createTextOverlay, MAX_OVERLAYS, normalizeOverlay, parseOverlays, serializeOverlays } from '../../models/overlay.js';
import { overlays as overlaysIpc } from '../../services/ipc.js';

const AUTOSAVE_MS = 600;

export function createOverlayRepository({ ipc = overlaysIpc } = {}) {
  const docs = new Map(); // docId -> { items: Map<id, overlay>, dirty: boolean, timer: number, backup: boolean, inflight: Promise|null }

  // `source` is 'edit' (tools, style bar, drag), 'history' (undo/redo via restore) or 'load'; `changes` are immutable { id, before, after } snapshots
  // (null = absent) that overlay-history.js records.
  const emit = (docId, kind, changes = [], source = 'edit') => bus.emit('overlays:changed', { docId, kind, source, changes });

  function scheduleSave(docId) {
    const entry = docs.get(docId);
    if (!entry) return;
    entry.dirty = true;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { flush(docId).catch((err) => console.error('[overlays] autosave failed', err)); }, AUTOSAVE_MS);
  }

  async function load(docId) {
    const res = await ipc.load(docId);
    let parsed = parseOverlays(res?.json);
    let backup = false;
    const warnings = [];
    if (parsed.damaged) {
      const prev = await ipc.load(docId, 'previous').catch(() => null);
      const recovered = parseOverlays(prev?.json);
      if (!recovered.damaged && recovered.overlays.length > 0) {
        parsed = recovered;
        backup = true;
        warnings.push('Recovered text overlays from the previous backup.');
      } else {
        backup = true;
        warnings.push('Saved text overlays could not be read; starting with an empty overlay layer.');
      }
    } else if (parsed.dropped > 0) {
      warnings.push(`${parsed.dropped} invalid text overlay${parsed.dropped === 1 ? ' was' : 's were'} ignored.`);
    }
    const items = new Map(parsed.overlays.map((o) => [o.id, o]));
    docs.set(docId, { items, dirty: false, timer: 0, backup, inflight: null });
    emit(docId, 'load', [], 'load');
    return { warnings };
  }

  async function flush(docId) {
    const entry = docs.get(docId);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = 0;
    if (!entry.dirty) return;
    const json = serializeOverlays([...entry.items.values()]);
    const backup = entry.backup;
    entry.dirty = false;
    entry.backup = false;
    const p = ipc.save(docId, json, backup).catch((err) => {
      entry.dirty = true;
      throw err;
    });
    entry.inflight = p;
    try { await p; } finally { if (entry.inflight === p) entry.inflight = null; }
  }

  async function unload(docId) {
    const entry = docs.get(docId);
    if (!entry) return;
    try { await flush(docId); } finally {
      clearTimeout(entry.timer);
      docs.delete(docId);
    }
  }

  const has = (docId) => docs.has(docId);

  function list(docId, pageIndex) {
    const entry = docs.get(docId);
    if (!entry) return [];
    const all = [...entry.items.values()];
    return pageIndex === undefined ? all : all.filter((o) => o.pageIndex === pageIndex);
  }

  const get = (docId, id) => docs.get(docId)?.items.get(id) ?? null;

  function add(docId, input) {
    const entry = docs.get(docId);
    if (!entry) throw new Error('Overlay repository not loaded for document');
    if (entry.items.size >= MAX_OVERLAYS) throw new Error('Maximum text overlay limit reached');
    const rec = input?.type === 'signature' ? createSignatureOverlay(input)
      : input?.type === 'image' ? createImageOverlay(input)
        : createTextOverlay(input);
    entry.items.set(rec.id, rec);
    scheduleSave(docId);
    emit(docId, 'add', [{ id: rec.id, before: null, after: rec }]);
    return rec;
  }

  function update(docId, id, patch) {
    const entry = docs.get(docId);
    const cur = entry?.items.get(id);
    if (!cur) return null;
    const next = normalizeOverlay({ ...cur, ...patch, id: cur.id, pageIndex: cur.pageIndex, created: cur.created, modified: Date.now() });
    if (!next) return null;
    entry.items.set(id, next);
    scheduleSave(docId);
    emit(docId, 'update', [{ id, before: cur, after: next }]);
    return next;
  }

  function remove(docId, id) {
    const entry = docs.get(docId);
    const cur = entry?.items.get(id);
    if (!cur) return false;
    entry.items.delete(id);
    scheduleSave(docId);
    emit(docId, 'remove', [{ id, before: cur, after: null }]);
    return true;
  }

  /** Puts a snapshot back (rec) or removes the overlay (null). Used only by undo/redo (overlay-history.js); raises the events with source 'history'. */
  function restore(docId, id, rec) {
    const entry = docs.get(docId);
    if (!entry) return false;
    const before = entry.items.get(id) ?? null;
    if (rec) entry.items.set(id, rec); else entry.items.delete(id);
    scheduleSave(docId);
    emit(docId, 'restore', [{ id, before, after: rec ?? null }], 'history');
    return true;
  }

  function serialize(docId) {
    return serializeOverlays(list(docId));
  }

  return { has, load, unload, flush, list, get, add, update, remove, restore, serialize };
}
