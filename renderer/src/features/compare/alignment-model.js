// Pure page-pair alignment model for two-document comparison.
// Supports initial 1:1 index alignment, manual gap insertion/removal for inserted or removed pages, and pair lookup.

const pairKind = (oldPage, newPage) => (
  oldPage != null && newPage != null ? 'paired' : oldPage != null ? 'old-only' : 'new-only'
);

function zipColumns(oldCol, newCol) {
  const len = Math.max(oldCol.length, newCol.length);
  const out = [];
  for (let i = 0; i < len; i++) {
    const oldPage = oldCol[i] ?? null;
    const newPage = newCol[i] ?? null;
    if (oldPage == null && newPage == null) continue;
    out.push({ id: out.length, oldPage, newPage, kind: pairKind(oldPage, newPage) });
  }
  return out;
}

/** Builds initial same-index page pairs (1..min) followed by trailing unaligned pages. */
export function buildIndexAlignment(oldCount, newCount) {
  const oldTotal = Math.max(0, Math.floor(oldCount || 0));
  const newTotal = Math.max(0, Math.floor(newCount || 0));
  const len = Math.max(oldTotal, newTotal);
  const pairs = [];
  for (let i = 1; i <= len; i++) {
    const oldPage = i <= oldTotal ? i : null;
    const newPage = i <= newTotal ? i : null;
    pairs.push({ id: pairs.length, oldPage, newPage, kind: pairKind(oldPage, newPage) });
  }
  return pairs;
}

/** Inserts an unaligned gap on `side` ('old' | 'new') at `atIndex`, shifting subsequent pages on that side down. */
export function insertGap(pairs, atIndex, side) {
  if (!Array.isArray(pairs) || (side !== 'old' && side !== 'new')) return pairs ?? [];
  const idx = Math.max(0, Math.min(atIndex, pairs.length));
  const oldCol = pairs.map((p) => p.oldPage);
  const newCol = pairs.map((p) => p.newPage);
  if (side === 'old') oldCol.splice(idx, 0, null);
  else newCol.splice(idx, 0, null);
  return zipColumns(oldCol, newCol);
}

/** Removes an unaligned gap at `atIndex` on the side that is null, shifting subsequent pages up. */
export function removeGap(pairs, atIndex) {
  if (!Array.isArray(pairs) || atIndex < 0 || atIndex >= pairs.length) return pairs ?? [];
  const target = pairs[atIndex];
  if (target.kind === 'paired') return pairs;
  const oldCol = pairs.map((p) => p.oldPage);
  const newCol = pairs.map((p) => p.newPage);
  if (target.oldPage == null) oldCol.splice(atIndex, 1);
  else newCol.splice(atIndex, 1);
  return zipColumns(oldCol, newCol);
}

/** Resets alignment back to 1:1 index pairing. */
export const resetAlignment = (oldCount, newCount) => buildIndexAlignment(oldCount, newCount);

/** Counts paired, old-only, and new-only slots in an alignment array. */
export function alignmentStats(pairs) {
  let paired = 0, oldOnly = 0, newOnly = 0;
  for (const p of pairs) {
    if (p.kind === 'paired') paired++;
    else if (p.kind === 'old-only') oldOnly++;
    else newOnly++;
  }
  return { total: pairs.length, paired, oldOnly, newOnly };
}

/** Finds the pair index for a given 1-based oldPage and/or newPage, or -1 if not found. */
export function findPairIndex(pairs, { oldPage = null, newPage = null } = {}) {
  if (!Array.isArray(pairs) || pairs.length === 0) return -1;
  if (oldPage != null && newPage != null) {
    const exact = pairs.findIndex((p) => p.oldPage === oldPage && p.newPage === newPage);
    if (exact >= 0) return exact;
  }
  if (oldPage != null) {
    const idx = pairs.findIndex((p) => p.oldPage === oldPage);
    if (idx >= 0) return idx;
  }
  if (newPage != null) {
    const idx = pairs.findIndex((p) => p.newPage === newPage);
    if (idx >= 0) return idx;
  }
  return -1;
}

/** Formats a concise human-readable label for a pair slot. */
export function formatPairLabel(pair) {
  if (!pair) return 'No pair';
  if (pair.kind === 'paired') return `Orig p.${pair.oldPage} \u2194 Rev p.${pair.newPage}`;
  if (pair.kind === 'old-only') return `Orig p.${pair.oldPage} (unaligned)`;
  return `Rev p.${pair.newPage} (unaligned)`;
}

/** Converts alignment entries into plain `{ oldPage, newPage }` pairs for comparison services. */
export const toComparePairs = (pairs) => pairs.map(({ oldPage, newPage }) => ({ oldPage, newPage }));
