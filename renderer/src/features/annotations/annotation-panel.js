// Annotations / Comments right panels: live, searchable, filterable lists read from the shared annotation repository.
// Comments view supports inline text editing, live color editing via swatch popover, and #1/#2 stack badges matching the page margin.
import { bus, status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { ANNOTATION_TYPES } from '../../models/annotation.js';
import { openColorPopover } from '../../ui/color-picker.js';
import { icon } from '../../ui/icons.js';
import { TEXTED } from './annotation-selection.js';
import { COMMENT_SWATCHES, computeNoteBadges, contrastInk } from './margin-comments.js';
import { PALETTE } from './text-markup-tools.js';

const NAMES = {
  highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', squiggly: 'Squiggly',
  note: 'Margin note', comment: 'Text box', callout: 'Callout',
  pen: 'Pen drawing', line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse',
};
const TYPE_ICONS = {
  highlight: 'highlighter', underline: 'underline', strike: 'strikethrough', squiggly: 'waves',
  note: 'message-square', comment: 'message-square-text', callout: 'message-square-quote',
  pen: 'pen-tool', line: 'minus', arrow: 'arrow-up-right', rect: 'square', ellipse: 'circle',
};
const PANELS = {
  annots: { types: ANNOTATION_TYPES, label: 'annotations', none: 'No annotations yet.', hint: 'Select text or pick a tool in the Annotate tab to mark up this PDF.' },
  notes: { types: ANNOTATION_TYPES.filter((t) => TEXTED.has(t)), label: 'comments', none: 'No comments yet.', hint: 'Select text and right-click → Add Comment, or use Sticky note.' },
};
const LIMIT = 500;
const CONFIRM_MS = 4000;
const dateFmt = new Intl.DateTimeFormat();

const colorName = (hex) => { const n = Object.keys(PALETTE).find((k) => PALETTE[k] === hex); return n ? n[0].toUpperCase() + n.slice(1) : hex; };
const snippet = (r) => (r.text || r.quote || '').replace(/\s+/g, ' ').slice(0, 300);

const picked = new Map();
const filters = new Map();
bus.on('annotations:selected', ({ docId, ids }) => picked.set(docId, new Set(ids)));
bus.on('doc:closed', (id) => { picked.delete(id); filters.delete(`annots:${id}`); filters.delete(`notes:${id}`); });

function colorOption(value, label, hex) {
  return h('option', { value }, hex && h('span', { class: 'swatch-dot', style: `--c:${hex}`, 'aria-hidden': 'true' }), label);
}

/** Fills `body` with the panel `panel` ('annots' | 'notes') of document `docId`. Returns cleanup. */
export function mountAnnotationPanel(body, { panel, docId, repo, go }) {
  const cfg = PANELS[panel], key = `${panel}:${docId}`;
  const f = filters.get(key) ?? { type: '', color: '', query: '' };
  filters.set(key, f);

  let inlineEditId = null;
  let openPopover = null; // { id, el, close }
  let searchTimer = 0;
  const closePopover = () => { openPopover?.close(); openPopover = null; };

  const searchIn = h('input', {
    class: 'input alist__search-in', type: 'search', placeholder: `Search ${cfg.label}…`, value: f.query,
    'aria-label': `Search ${cfg.label}`,
    oninput: () => {
      f.query = searchIn.value;
      clearSearch.hidden = !f.query;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 50);
    },
  });
  const clearSearch = h('button', {
    class: 'icon-btn alist__search-clr', type: 'button', title: 'Clear search', hidden: !f.query,
    onclick: () => { clearTimeout(searchTimer); f.query = ''; searchIn.value = ''; clearSearch.hidden = true; render(); searchIn.focus(); },
  }, icon('x', 'ic--sm'));
  const searchBox = h('div', { class: 'alist__search' }, icon('search', 'ic--sm'), searchIn, clearSearch);

  const typeSel = h('select', { class: 'input alist__sel', 'aria-label': 'Filter by type', onchange: () => { f.type = typeSel.value; render(); } },
    h('option', { value: '' }, 'All types'), ...cfg.types.map((t) => h('option', { value: t }, NAMES[t])));
  typeSel.value = f.type;
  const colorSel = h('select', { class: 'input alist__sel', 'aria-label': 'Filter by color', onchange: () => { f.color = colorSel.value; render(); } });
  const reset = h('button', {
    class: 'alist__reset', type: 'button',
    onclick: () => { f.type = f.color = f.query = ''; typeSel.value = ''; searchIn.value = ''; clearSearch.hidden = true; render(); },
  }, icon('rotate-ccw', 'ic--sm'), h('span', {}, 'Reset'));
  const count = h('span', { class: 'alist__count', role: 'status' });
  const statusBar = h('div', { class: 'alist__status' }, count, reset);
  const header = h('div', { class: 'alist__header' }, searchBox, h('div', { class: 'alist__filters' }, typeSel, colorSel), statusBar);

  const list = h('ul', { class: 'list alist__list' });
  const empty = h('div', { class: 'alist__empty' },
    h('span', { class: 'alist__empty-ic' }, icon(panel === 'notes' ? 'message-square-text' : 'list-tree', 'ic--lg')),
    h('strong', { class: 'alist__empty-title' }),
    h('p', { class: 'alist__empty-hint' }));
  body.append(header, list, empty);

  function openColorPicker(anchorBtn, r) {
    if (openPopover?.id === r.id) { closePopover(); return; }
    closePopover();
    const apply = (hex) => {
      try { repo.update(docId, r.id, { color: hex }); } catch (err) { console.error('[annotations] color failed', err); status('Could not update color.'); }
      closePopover();
    };
    const pop = openColorPopover({
      anchor: anchorBtn, value: r.color, auto: COMMENT_SWATCHES[0], presets: { label: 'Comment Colors', colors: COMMENT_SWATCHES },
      onPick: apply, onClose: () => { if (openPopover?.id === r.id) openPopover = null; },
    });
    openPopover = { id: r.id, close: () => pop.close() };
  }

  function actionBtns(r, name, page, open, onInlineEdit) {
    const edit = TEXTED.has(r.type) && h('button', {
      class: 'icon-btn alist__act', type: 'button', title: `Edit ${name.toLowerCase()}`, 'aria-label': `Edit ${name.toLowerCase()}, page ${page}`,
      onclick: (e) => { e.stopPropagation(); if (onInlineEdit) onInlineEdit(); else open(true); },
    }, icon('pencil', 'ic--sm'));
    let timer = 0;
    const disarm = () => { clearTimeout(timer); timer = 0; del.classList.remove('is-armed'); del.replaceChildren(icon('trash-2', 'ic--sm')); };
    const del = h('button', {
      class: 'icon-btn alist__act alist__act--del', type: 'button', title: `Delete ${name.toLowerCase()}`, 'aria-label': `Delete ${name.toLowerCase()}, page ${page}`,
      onblur: disarm,
      onclick: (e) => {
        e.stopPropagation();
        if (!timer) { del.classList.add('is-armed'); del.textContent = 'Confirm'; timer = setTimeout(disarm, CONFIRM_MS); return; }
        try { repo.remove(docId, r.id); } catch (err) { console.error('[annotations] delete failed', err); status('Could not delete annotation.'); disarm(); }
      },
    }, icon('trash-2', 'ic--sm'));
    return h('div', { class: 'alist__acts' }, edit, del);
  }

  function commentRow(r, badgeInfo) {
    const page = r.pageIndex + 1, name = NAMES[r.type];
    const open = (edit) => { go(page); bus.emit('annotations:reveal', { docId, id: r.id, edit }); };
    const stackNum = badgeInfo?.stackIndex;

    const colorBtn = h('button', {
      class: 'comment-card__color', type: 'button', title: `Change color (${colorName(r.color)})`,
      'aria-label': `Change comment color, currently ${colorName(r.color)}`,
      onclick: (e) => { e.stopPropagation(); openColorPicker(colorBtn, r); },
    }, stackNum != null ? String(stackNum) : '');
    colorBtn.style.setProperty('--c', r.color);
    colorBtn.style.color = contrastInk(r.color);

    const who = [r.author || 'Comment', dateFmt.format(r.modified)].join(' · ');
    const isEditing = inlineEditId === r.id;

    let bodyNode;
    if (isEditing) {
      const ta = h('textarea', { class: 'input input--area comment-card__editor', rows: 3 }, r.text || '');
      const saveEdit = () => {
        const val = ta.value.trim();
        if (!val) return;
        try { repo.update(docId, r.id, { text: val }); inlineEditId = null; render(); } catch { status('Could not update comment.'); }
      };
      ta.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveEdit(); }
        else if (e.key === 'Escape') { e.preventDefault(); inlineEditId = null; render(); }
      });
      requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
      bodyNode = h('div', { class: 'comment-card__editbox', onclick: (e) => e.stopPropagation() },
        ta,
        h('div', { class: 'comment-card__editfoot' },
          h('button', { class: 'rbtn rbtn--sm', type: 'button', onclick: () => { inlineEditId = null; render(); } }, 'Cancel'),
          h('button', { class: 'rbtn rbtn--sm rbtn--primary', type: 'button', onclick: saveEdit }, 'Save')));
    } else {
      bodyNode = r.text ? h('p', { class: 'comment-card__text' }, r.text) : h('p', { class: 'comment-card__text is-empty' }, 'No comment text');
    }

    const card = h('div', {
      class: 'list__row list__row--btn comment-card', role: 'button', tabindex: 0,
      onclick: () => open(false),
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); open(false); } },
    },
    h('div', { class: 'comment-card__head' },
      colorBtn,
      h('div', { class: 'comment-card__who' },
        h('span', { class: 'comment-card__author' }, who),
        r.type !== 'note' && h('span', { class: 'comment-card__kind' }, name)),
      h('span', { class: 'alist__pg' }, `p. ${page}`),
      actionBtns(r, name, page, open, () => { inlineEditId = r.id; render(); })),
    r.quote && h('blockquote', { class: 'comment-card__quote', style: `--c:${r.color}` }, `“${r.quote}”`),
    bodyNode);

    return h('li', { class: 'alist__item alist__item--comment', dataset: { id: r.id } }, card);
  }

  function annotRow(r) {
    const page = r.pageIndex + 1, name = NAMES[r.type], text = snippet(r);
    const open = (edit) => { go(page); bus.emit('annotations:reveal', { docId, id: r.id, edit }); };
    const meta = [r.author, dateFmt.format(r.modified)].filter(Boolean).join(' · ');
    const card = h('div', {
      class: 'list__row list__row--btn alist__card', role: 'button', tabindex: 0,
      style: `--c:${r.color}`,
      onclick: () => open(false),
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); open(false); } },
    },
    h('div', { class: 'alist__card-top' },
      h('span', { class: 'alist__type-ic' }, icon(TYPE_ICONS[r.type] ?? 'highlighter', 'ic--sm')),
      h('b', { class: 'alist__type' }, name),
      h('span', { class: 'alist__pg' }, `p. ${page}`),
      actionBtns(r, name, page, open, null)),
    text && h('span', { class: r.quote && !r.text ? 'alist__quote' : 'list__text' }, text),
    meta && h('span', { class: 'list__meta' }, meta));
    return h('li', { class: 'alist__item', dataset: { id: r.id } }, card);
  }

  function mark(scroll) {
    const ids = picked.get(docId);
    let first = null;
    for (const li of list.children) {
      const sel = !!ids?.has(li.dataset.id);
      li.classList.toggle('is-selected', sel);
      const btn = li.querySelector('.list__row');
      if (sel) { btn?.setAttribute('aria-current', 'true'); first ??= li; } else btn?.removeAttribute('aria-current');
    }
    if (scroll) first?.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    closePopover();
    const ready = repo.has(docId);
    const all = ready ? repo.list(docId).filter((r) => cfg.types.includes(r.type)).sort((a, b) => a.pageIndex - b.pageIndex || a.created - b.created) : [];
    const colors = [...new Set([...all.map((r) => r.color), ...(f.color ? [f.color] : [])])];
    colorSel.replaceChildren(colorOption('', 'All colors', null), ...colors.map((c) => colorOption(c, colorName(c), c)));
    colorSel.value = f.color;

    const q = f.query.trim().toLowerCase();
    const rows = all.filter((r) => {
      if (f.type && r.type !== f.type) return false;
      if (f.color && r.color !== f.color) return false;
      if (!q) return true;
      return [r.text, r.quote, r.author, NAMES[r.type], `p.${r.pageIndex + 1}`, `p. ${r.pageIndex + 1}`].some((v) => v && String(v).toLowerCase().includes(q));
    });

    header.hidden = !all.length;
    const filtered = Boolean(f.type || f.color || q);
    reset.hidden = !filtered;
    count.textContent = filtered ? `${rows.length} of ${all.length}` : `${all.length} ${all.length === 1 ? cfg.label.slice(0, -1) : cfg.label}`;

    const badgeByPage = new Map();
    if (panel === 'notes') {
      const byPage = new Map();
      for (const r of all) {
        if (!byPage.has(r.pageIndex)) byPage.set(r.pageIndex, []);
        byPage.get(r.pageIndex).push(r);
      }
      for (const [p, listP] of byPage) badgeByPage.set(p, computeNoteBadges(listP));
    }

    const els = [];
    let page = -1;
    const pageCounts = new Map();
    for (const r of rows.slice(0, LIMIT)) pageCounts.set(r.pageIndex, (pageCounts.get(r.pageIndex) ?? 0) + 1);
    for (const r of rows.slice(0, LIMIT)) {
      if (r.pageIndex !== page) {
        page = r.pageIndex;
        els.push(h('li', { class: 'alist__page' }, h('span', {}, `Page ${page + 1}`), h('span', { class: 'alist__page-cnt' }, String(pageCounts.get(page)))));
      }
      els.push(panel === 'notes' ? commentRow(r, badgeByPage.get(r.pageIndex)?.get(r.id)) : annotRow(r));
    }
    list.replaceChildren(...els);

    const titleEl = empty.querySelector('.alist__empty-title');
    const hintEl = empty.querySelector('.alist__empty-hint');
    if (!ready) { titleEl.textContent = 'Loading…'; hintEl.textContent = `The ${cfg.label} for this document are not loaded yet.`; empty.hidden = false; }
    else if (!all.length) { titleEl.textContent = cfg.none; hintEl.textContent = cfg.hint; empty.hidden = false; }
    else if (!rows.length) { titleEl.textContent = `No matching ${cfg.label}`; hintEl.textContent = 'Try clearing your search or filters.'; empty.hidden = false; }
    else if (rows.length > LIMIT) { titleEl.textContent = `Showing first ${LIMIT}`; hintEl.textContent = `${rows.length} match — narrow filters to view the rest.`; empty.hidden = false; }
    else empty.hidden = true;
    mark(false);
  }

  const offs = [
    bus.on('annotations:changed', (e) => { if (e.docId === docId) render(); }),
    bus.on('annotations:selected', (e) => { if (e.docId === docId) mark(true); }),
  ];
  render();
  return () => { clearTimeout(searchTimer); closePopover(); offs.forEach((off) => off()); };
}
