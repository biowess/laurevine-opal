// Undo/redo of Opal annotation edits. It listens to the repository's 'annotations:changed' events (source 'edit') and records each burst of
// changes as one command made of immutable before/after record snapshots; undo and redo put those snapshots back with repo.restore, which
// raises the same events as a normal edit (source 'history'), so the overlay, panel, autosave and dirty flag follow without special cases.
// Changes raised in the same tick (a multi-selection drag, an eraser stroke that removes several drawings) become one item. Drag previews,
// selection and hover never reach the repository, so they are never recorded. Stacks are per document id; only `activeId()`'s is used.
// History is dropped when a document is reloaded or closed. Undoing in a tab never touches another tab's model.
import { bus, status } from '../../core/bus.js';
import { createHistory } from '../../models/history.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const strip = ({ modified, ...rest }) => rest;
const LABELS = { geometry: 'Move or resize annotation', text: 'Edit annotation text', look: 'Change annotation appearance' };

// What an update changed (null: nothing but the timestamp).
function aspect({ before, after }) {
  if (same(strip(before), strip(after))) return null;
  if (!same(before.geometry, after.geometry)) return 'geometry';
  return before.text !== after.text ? 'text' : 'look';
}

// One command for the changes of a tick, or null when they changed nothing.
function describe(changes) {
  const real = changes.filter((c) => !(c.before && c.after) || aspect(c));
  if (!real.length) return null;
  const many = real.length > 1;
  if (real.every((c) => !c.before)) return { label: many ? 'Add annotations' : 'Add annotation' };
  if (real.every((c) => !c.after)) return { label: many ? 'Delete annotations' : 'Delete annotation' };
  const kinds = new Set(real.map((c) => (c.before && c.after ? aspect(c) : 'mixed')));
  if (kinds.size > 1 || kinds.has('mixed')) return { label: 'Edit annotations' };
  const [kind] = kinds;
  // Only continuous edits coalesce (arrow-key nudges, slider drags); text edits are discrete.
  return { label: LABELS[kind], key: kind === 'text' ? undefined : `${kind}:${real.map((c) => c.id).join(',')}` };
}

export function mountAnnotationHistory({ repo, activeId, markDirty = () => {}, history = createHistory({ onChange: (docId) => bus.emit('history:changed', { docId }) }) }) {
  const pending = new Map(); // docId -> changes raised in the current tick

  function flushPending() {
    for (const [docId, changes] of pending) {
      pending.delete(docId);
      const d = describe(changes);
      if (!d) continue;
      history.record(docId, {
        ...d,
        undo: () => [...changes].reverse().forEach((c) => repo.restore(docId, c.id, c.before)),
        redo: () => changes.forEach((c) => repo.restore(docId, c.id, c.after)),
      });
    }
  }

  bus.on('annotations:changed', ({ docId, source, changes }) => {
    if (source === 'load') { pending.delete(docId); history.clear(docId); return; } // a reloaded model invalidates old snapshots
    markDirty(docId);
    if (source !== 'edit') return;
    if (!pending.size) queueMicrotask(flushPending);
    pending.set(docId, [...(pending.get(docId) ?? []), ...changes]);
  });
  bus.on('doc:closed', (docId) => { pending.delete(docId); history.clear(docId); });

  function step(dir) {
    const docId = activeId();
    if (!docId) return;
    flushPending();
    try {
      const label = history[dir](docId);
      status(label ? `${dir === 'undo' ? 'Undid' : 'Redid'}: ${label}` : `Nothing to ${dir}`);
    } catch (err) {
      console.error(`[annotations] ${dir} failed`, err);
      status(`Could not ${dir}; the history of this document was cleared.`);
    }
  }

  return {
    history, // shared with overlay-history.js, which records overlay edits into the same per-document stacks
    undo: () => step('undo'), redo: () => step('redo'),
    can: (dir) => { const docId = activeId(); return Boolean(docId) && (dir === 'undo' ? history.canUndo(docId) : history.canRedo(docId)); },
  };
}
