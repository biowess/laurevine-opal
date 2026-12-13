// Tiny observable store. Slices (layout, documents, annotations...) are created with createStore().
export function createStore(initial) {
  let state = { ...initial };
  const subs = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = { ...state, ...patch };
      const changed = Object.keys(patch).some((k) => next[k] !== state[k]);
      if (!changed) return;
      const prev = state;
      state = next;
      for (const fn of [...subs]) fn(state, prev);
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}
