// Generic bounded undo/redo history, one pair of stacks per document id. It knows nothing about annotations or the DOM: a command is
// { label, undo(), redo(), key? } and each feature that wants undo records its own commands (annotations: features/annotations/annotation-history.js).
// A command that cannot be applied (its document is gone, say) clears that document's history and rethrows, so a broken stack is never reused.
//
// Limits: at most HISTORY_LIMIT commands per document (the oldest is dropped first); the count is the bound, not bytes. Commands should hold
// immutable snapshots by reference, never copies. Page operations (organizer) are not recorded here yet; they would add commands the same way.
// Coalescing: a command with the same `key` as the newest one, recorded within MERGE_MS and not after an undo/redo, replaces that command's
// redo and keeps its original undo. That turns a burst of slider or arrow-key edits into one item.
export const HISTORY_LIMIT = 100;
export const MERGE_MS = 1000;

export function createHistory({ limit = HISTORY_LIMIT, mergeMs = MERGE_MS, now = Date.now, onChange = () => {} } = {}) {
  const stacks = new Map(); // docId -> { undo: [], redo: [], sealed }
  const of = (docId) => { if (!stacks.has(docId)) stacks.set(docId, { undo: [], redo: [], sealed: false }); return stacks.get(docId); };

  function record(docId, cmd) {
    const s = of(docId), at = now(), top = s.undo.at(-1);
    s.redo.length = 0; // a new operation ends the redo branch
    if (cmd.key && !s.sealed && top?.key === cmd.key && at - top.at <= mergeMs) { top.redo = cmd.redo; top.at = at; }
    else { s.undo.push({ ...cmd, at }); if (s.undo.length > limit) s.undo.splice(0, s.undo.length - limit); }
    s.sealed = false;
    onChange(docId);
  }

  function step(docId, from, to, method) {
    const s = of(docId), cmd = s[from].pop();
    if (!cmd) return null;
    try { cmd[method](); } catch (err) { clear(docId); throw err; }
    s[to].push(cmd);
    s.sealed = true; // the next edit starts a new item even if its key matches an older one
    onChange(docId);
    return cmd.label;
  }

  function clear(docId) {
    if (stacks.delete(docId)) onChange(docId);
  }

  return {
    record, clear,
    undo: (docId) => step(docId, 'undo', 'redo', 'undo'),
    redo: (docId) => step(docId, 'redo', 'undo', 'redo'),
    canUndo: (docId) => (stacks.get(docId)?.undo.length ?? 0) > 0,
    canRedo: (docId) => (stacks.get(docId)?.redo.length ?? 0) > 0,
  };
}
