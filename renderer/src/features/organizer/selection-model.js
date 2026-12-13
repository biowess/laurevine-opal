// Page selection of the Organizer: a set of one-based page numbers plus the anchor that Shift-ranges grow from.
// Pure data (no DOM, no PDF). It is not the reading page and not the ribbon tab; every page number is checked, so a bad one is ignored.
// Page numbers are canonical source pages. `order()` returns the staged sequence (or null): a Shift-range spans what the grid shows, not the source numbers.
export function createSelection(count, order = () => null) {
  const set = new Set();
  const listeners = new Set();
  let anchor = 1;
  const emit = () => listeners.forEach((fn) => fn());

  return {
    count,
    get size() { return set.size; },
    has: (n) => set.has(n),
    pages: () => [...set].sort((a, b) => a - b),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Plain: only n. toggle (Ctrl/Cmd): flip n, keep the rest. range (Shift): anchor..n, replacing the selection unless toggle is also set. */
    click(n, { toggle = false, range = false } = {}) {
      if (!Number.isInteger(n) || n < 1 || n > count) return;
      if (range) {
        if (!toggle) set.clear();
        const seq = order() ?? Array.from({ length: count }, (_, i) => i + 1);
        const a = seq.indexOf(anchor), b = seq.indexOf(n);
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(seq[i]);
      } else {
        if (!toggle) set.clear();
        if (!toggle || !set.delete(n)) set.add(n);
        anchor = n;
      }
      emit();
    },
    /** Drop the selection but remember n as the anchor of the next Shift-range: a plain click that only reads page n. */
    reset(n) { if (Number.isInteger(n) && n >= 1 && n <= count) anchor = n; this.clear(); },
    all() { for (let i = 1; i <= count; i++) set.add(i); emit(); },
    invert() { for (let i = 1; i <= count; i++) if (!set.delete(i)) set.add(i); emit(); },
    clear() { if (set.size) { set.clear(); emit(); } },
    setPages(pages) {
      set.clear();
      for (const n of pages) if (Number.isInteger(n) && n >= 1 && n <= count) set.add(n);
      if (set.size) anchor = Math.min(...set);
      emit();
    },
  };
}
