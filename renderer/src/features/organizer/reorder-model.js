// Staged page sequence of the Organizer: pure functions over an order, an array of canonical source page numbers
// (one-based, as the Reader and the selection use them). order[i] is the source page shown at position i + 1.
// A source page keeps its number for the life of the tab; only its position changes, so nothing is renumbered during a drag.
// No DOM, no PDF, no store: the order itself lives on the document as `doc.staged.order` (models/document.js).
//
// Ordering rule (both operations): the pages being moved keep their current relative order (the order they appear in
// the grid, not the order they were clicked) and the pages that stay keep theirs.

export const identity = (count) => Array.from({ length: count }, (_, i) => i + 1);

export const isIdentity = (order) => order.every((n, i) => n === i + 1);

/** True for a permutation of 1..count. Anything else (stale length, duplicates, junk) is not an order. */
export const validOrder = (order, count) =>
  Array.isArray(order) && order.length === count && new Set(order).size === count && order.every((n) => Number.isInteger(n) && n >= 1 && n <= count);

const same = (a, b) => a.every((n, i) => n === b[i]);

/**
 * Drag and drop: lift `pages` out and drop them as one contiguous block in the gap `gap` (0..order.length, counted in the
 * order as it is now, before the lift: gap g sits just before the page at position g + 1). Non-contiguous pages gather at the gap.
 * Returns the same array when nothing would change, so callers can compare by reference.
 */
export function moveBlock(order, pages, gap) {
  const pick = new Set(pages);
  const moving = order.filter((n) => pick.has(n));
  if (!moving.length || !Number.isInteger(gap) || gap < 0 || gap > order.length) return order;
  const next = [
    ...order.slice(0, gap).filter((n) => !pick.has(n)),
    ...moving,
    ...order.slice(gap).filter((n) => !pick.has(n)),
  ];
  return same(next, order) ? order : next;
}

/**
 * Keyboard and buttons: every page in `pages` steps one place (step -1 earlier, +1 later) past the nearest page that is not
 * moving. A contiguous block jumps as a unit and keeps its shape; a non-contiguous selection keeps its gaps, and a page
 * already at the edge stays. Returns the same array when nothing moves.
 */
export function nudge(order, pages, step) {
  const pick = new Set(pages);
  const next = [...order];
  const at = next.keys();
  for (const i of step < 0 ? at : [...at].reverse()) { // walk away from the edge the pages move toward
    const j = i + step;
    if (pick.has(next[i]) && next[j] !== undefined && !pick.has(next[j])) [next[i], next[j]] = [next[j], next[i]];
  }
  return same(next, order) ? order : next;
}
