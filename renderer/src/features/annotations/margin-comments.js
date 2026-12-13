// Margin comment badges: clusters `note` annotations by vertical line position and renders them in `.page__margin`
// beside the right edge of the page. Multiple notes on the same line stack horizontally with 1, 2, ... badges.
import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

export const COMMENT_SWATCHES = Object.freeze(['#ffe066', '#a5dc7b', '#86cbf5', '#f6a8c4', '#ffb37a', '#c8b4f8']);
const LINE_TOLERANCE = 9; // scale-1 px: notes within this vertical band share a line
const MIN_ROW_GAP = 24; // scale-1 px: minimum vertical spacing between stacked rows

/** Relative luminance contrast: dark ink on bright/pastel fills, white ink on dark custom colors. */
export function contrastInk(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return '#1f1610';
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.48 ? '#1f1610' : '#ffffff';
}

/**
 * Pure clustering: groups `{ id, rec, sx, sy }` by line (`sy` within `lineTolerance`),
 * sorts left-to-right within a line, and resolves vertical collisions between lines.
 * Returns `{ clusters: [{ y, items: [{ id, rec, sx, sy, stackIndex }] }], byId: Map<id, { stackIndex, clusterSize, lineY }> }`.
 */
export function clusterNotesByLine(items, lineTolerance = LINE_TOLERANCE, minRowGap = MIN_ROW_GAP) {
  const sorted = [...items].sort((a, b) => a.sy - b.sy || a.sx - b.sx || (a.rec.created ?? 0) - (b.rec.created ?? 0) || (a.id < b.id ? -1 : 1));
  const raw = [];
  for (const it of sorted) {
    const last = raw[raw.length - 1];
    if (last && Math.abs(it.sy - last.anchorY) <= lineTolerance) {
      last.items.push(it);
    } else {
      raw.push({ anchorY: it.sy, y: it.sy, items: [it] });
    }
  }
  let prevBottom = -Infinity;
  const byId = new Map();
  const clusters = raw.map((c) => {
    const y = Math.max(c.anchorY, prevBottom);
    prevBottom = y + minRowGap;
    const multi = c.items.length > 1;
    const ordered = multi ? [...c.items].sort((a, b) => a.sx - b.sx || (a.rec.created ?? 0) - (b.rec.created ?? 0) || (a.id < b.id ? -1 : 1)) : c.items;
    const grouped = ordered.map((it, idx) => {
      const stackIndex = multi ? idx + 1 : null;
      byId.set(it.id, { stackIndex, clusterSize: c.items.length, lineY: y });
      return { ...it, stackIndex };
    });
    return { y, items: grouped };
  });
  return { clusters, byId };
}

/** Computes stack badge metadata for `note` records on a page (used by Comments panel). */
export function computeNoteBadges(recs) {
  const notes = recs.filter((r) => r.type === 'note' && r.geometry?.point);
  const items = notes.map((rec) => ({ id: rec.id, rec, sx: rec.geometry.point[0], sy: -rec.geometry.point[1] }));
  return clusterNotesByLine(items, LINE_TOLERANCE, 0).byId;
}

/** Ensures `.page__margin` exists on `pageEl` and renders all `note` margin badges for layer `L`. */
export function renderMarginComments(L, recs, { sel, zoom, hoveredId, onSelect, onEdit, onHover }) {
  const pageEl = L.svg?.parentElement?.parentElement;
  if (!pageEl) return;
  let margin = pageEl.querySelector(':scope > .page__margin');
  const notes = recs.filter((r) => r.type === 'note' && r.geometry?.point);
  if (!notes.length) {
    margin?.remove();
    return;
  }
  if (!margin) {
    margin = h('div', { class: 'page__margin', role: 'group', 'aria-label': `Comments, page ${L.page}` });
    pageEl.append(margin);
  }
  margin.style.setProperty('--inv-zoom', String(1 / zoom));

  const items = notes.map((rec) => {
    const [sx, sy] = L.t.toScreen(...rec.geometry.point);
    return { id: rec.id, rec, sx, sy };
  });
  const { clusters } = clusterNotesByLine(items, LINE_TOLERANCE, MIN_ROW_GAP / Math.max(0.5, zoom));

  const rows = clusters.map((c) => h('div', {
    class: 'mcomment__row',
    style: `top:${c.y}px;`,
  }, c.items.map(({ id, rec, stackIndex }) => {
    const isSel = sel.has(id);
    const isHover = hoveredId === id;
    const preview = rec.text ? `: ${rec.text.slice(0, 80)}` : '';
    const btn = h('button', {
      class: `mcomment${stackIndex != null ? ' mcomment--num' : ''}${isSel ? ' is-selected' : ''}${isHover ? ' is-hovered' : ''}`,
      type: 'button',
      dataset: { id },
      title: `${stackIndex != null ? `#${stackIndex} · ` : ''}${rec.author ? `${rec.author}: ` : ''}${rec.text || 'Comment'}`,
      'aria-label': `Comment${stackIndex != null ? ` ${stackIndex}` : ''}${preview}`,
      'aria-pressed': String(isSel),
      onpointerdown: (e) => e.stopPropagation(),
      onclick: (e) => { e.stopPropagation(); onSelect(rec, e.shiftKey || e.ctrlKey || e.metaKey); },
      ondblclick: (e) => { e.stopPropagation(); onEdit(rec); },
      onpointerenter: () => onHover(id),
      onpointerleave: () => onHover(null),
      onfocus: () => onHover(id),
      onblur: () => onHover(null),
    }, stackIndex != null ? String(stackIndex) : icon('message-square', 'ic--sm'));
    btn.style.setProperty('--c', rec.color);
    btn.style.color = contrastInk(rec.color);
    return btn;
  })));

  margin.replaceChildren(...rows);
}

export function clearMarginComments(L) {
  L.svg?.parentElement?.parentElement?.querySelector(':scope > .page__margin')?.remove();
}
