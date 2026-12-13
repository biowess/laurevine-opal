// Undo/redo of Opal overlay edits (text boxes, images, visual signatures). It listens to the overlay repository's 'overlays:changed' events
// (source 'edit') and records each change as one command of immutable before/after snapshots in the SAME per-document history as annotations
// (annotation-history.js exposes it), so Ctrl+Z, Ctrl+Y, the ribbon and the title bar undo both kinds in the order they were made.
// Undo and redo put snapshots back with repo.restore, which raises 'overlays:changed' with source 'history'; the layer redraws and the tab is
// marked dirty. Drag previews and selection never reach the repository, so they are never recorded. Assets are not deleted when an overlay is
// removed, so undoing a delete can always show its image again.
import { bus } from '../../core/bus.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const strip = ({ modified, ...rest }) => rest;
const NOUN = { text: 'text box', image: 'image', signature: 'signature' };

// What an update changed (null: nothing but the timestamp).
function aspect({ before, after }) {
  if (same(strip(before), strip(after))) return null;
  if (before.assetId !== after.assetId) return 'replace';
  if (!same(before.rect, after.rect)) return 'geometry';
  return before.text !== after.text ? 'text' : 'look';
}

// One command description for a change, or null when it changed nothing. Only continuous edits (drag nudges, slider and colour drags) coalesce.
function describe(c) {
  const noun = NOUN[(c.after ?? c.before)?.type] ?? 'overlay';
  if (!c.before) return { label: `Insert ${noun}` };
  if (!c.after) return { label: `Delete ${noun}` };
  const kind = aspect(c);
  if (!kind) return null;
  const label = { replace: `Replace ${noun}`, geometry: `Move or resize ${noun}`, text: 'Edit text', look: `Change ${noun} appearance` }[kind];
  return { label, key: kind === 'geometry' || kind === 'look' ? `ov:${kind}:${c.id}` : undefined };
}

export function mountOverlayHistory({ repo, history, markDirty = () => {} }) {
  const put = (docId, id, rec) => {
    if (!repo.restore(docId, id, rec)) throw new Error('overlay model is not loaded'); // step() in annotation-history.js reports it and clears the stack
  };

  bus.on('overlays:changed', ({ docId, source, changes = [] }) => {
    if (source === 'history') { markDirty(docId); return; }
    if (source !== 'edit') return;
    for (const c of changes) {
      const d = describe(c);
      if (d) history.record(docId, { ...d, undo: () => put(docId, c.id, c.before), redo: () => put(docId, c.id, c.after) });
    }
  });
}
