// Sidebar rails and panels: Thumbnails / Bookmarks / Attachments (left), Properties / Annotations / Comments (right).
// The left panels show real PDF data for real tabs (features/reader/thumbnails.js, outline.js, attachments.js, fed by the open
// PDFDocumentProxy); sample tabs keep simulated thumbnails and have no bookmarks or attachments. The right Properties panel shows
// real metadata and page geometry (features/reader/properties-panel.js). Annotations and Comments are live lists of the shared
// annotation repository (features/annotations/annotation-panel.js).
import { bus, status } from '../core/bus.js';
import { h, qs } from '../core/dom.js';
import { prefersStill, springPill } from '../core/motion.js';
import { mountAttachments } from '../features/reader/attachments.js';
import { mountOutline } from '../features/reader/outline.js';
import { mountProperties } from '../features/reader/properties-panel.js';
import { mountAnnotationPanel } from '../features/annotations/annotation-panel.js';
import { mountThumbnails } from '../features/reader/thumbnails.js';
import { bindThumbSelection } from '../features/reader/thumb-selection.js';
import { loadPdf } from '../pdf/pdf-engine.js';
import { documents } from '../services/ipc.js';
import { icon } from '../ui/icons.js';
import { activeDoc, docs } from './docs.js';
import { openDialog } from './dialogs.js';
import { pageCommand, selectionFor } from './organizer.js';
import { openPageMenu } from './page-menu.js';
import { layout, showPanel } from './layout.js';
import { workspace } from './workspace.js';
import { annotationRepo, goPage, pageEl } from './reader.js';

const SIDES = {
  left: { rail: '#rail-left', panel: '#panel-left', tabs: [['thumbs', 'Thumbnails', 'layout-grid'], ['marks', 'Bookmarks', 'bookmark'], ['files', 'Attachments', 'paperclip']] },
  right: { rail: '#rail-right', panel: '#panel-right', tabs: [['props', 'Properties', 'sliders-horizontal'], ['annots', 'Annotations', 'list-tree'], ['notes', 'Comments', 'message-square-text']] },
};

const link = (page, cls, ...kids) => h('button', { class: cls, type: 'button', dataset: { page }, onclick: () => goPage(page) }, ...kids);

const note = (text) => h('p', { class: 'panel__empty' }, text);
const simulatedThumbs = (d) => h('div', { class: 'thumbs' }, Array.from({ length: d.pages }, (_, i) =>
  link(i + 1, 'thumb', h('span', { class: 'thumb__page' }, pageEl(i + 1, d)), h('span', { class: 'thumb__num' }, i + 1))));

// Mounts of the left panels, each filling `body` for the open PDF and returning its cleanup function.
const LEFT = {
  thumbs: (body, d, pdf, scroller) => {
    const stop = mountThumbnails(body, { pdf, pages: pdf.numPages, go: () => {}, scroller, docId: d.id }); // clicks are handled by the selection binding
    const unbind = bindThumbSelection(body.firstElementChild, {
      selection: selectionFor(d), go: (n) => { holdThumbs = true; try { goPage(n); } finally { holdThumbs = false; } }, current: () => activeDoc()?.page ?? 1,
      onMenu: (x, y, restore) => openPageMenu({ x, y, restore }), onDelete: () => pageCommand('delete', { stay: true }),
    });
    return Object.assign(() => { unbind(); stop(); }, { setActive: stop.setActive });
  },
  marks: (body, d, pdf) => mountOutline(body, { pdf, go: goPage, notify: status }),
  files: (body, d, pdf) => mountAttachments(body, { pdf, save: (name, bytes) => documents.saveAttachment(d.id, name, bytes), notify: status }),
};

let holdThumbs = false; // true while a click or Enter in the thumbnails changes the page: the pane must not move under the pointer
const PEEK = 32; // px of the neighbouring thumbnail kept in sight around the current one

// Scrolls the thumbnails just enough to show the current page clear of the sticky header: glides when near, jumps when far.
function followThumb(panelEl, thumb) {
  const box = panelEl.getBoundingClientRect(), r = thumb.getBoundingClientRect();
  const top = box.top + panelEl.firstElementChild.offsetHeight + PEEK, bottom = box.bottom - PEEK;
  const delta = r.top < top ? r.top - top : r.bottom > bottom ? Math.min(r.bottom - bottom, r.top - top) : 0;
  if (!delta) return;
  const glide = !prefersStill() && document.documentElement.dataset.smoothScroll !== 'false' && Math.abs(delta) < box.height;
  panelEl.scrollBy({ top: delta, behavior: glide ? 'smooth' : 'instant' });
}

// Marks the current page in a panel (class and aria-current) and keeps it in view when visible.
function markCurrent(panelEl, d) {
  const next = panelEl.querySelector(`[data-page="${d.page}"]`);
  // Every other mark goes: a cached panel comes back still carrying the one it had when it was put away.
  for (const el of panelEl.querySelectorAll('[data-page].is-current')) {
    if (el === next) continue;
    el.classList.remove('is-current');
    el.removeAttribute('aria-current');
  }
  if (!next) return;
  const thumb = next.classList.contains('thumb');
  next.classList.add('is-current');
  if (thumb) next.setAttribute('aria-current', 'page');
  const side = panelEl.id === 'panel-left' ? 'left' : 'right';
  if (workspace.get().mode !== 'reader' || document.documentElement.dataset.backstage === 'true' || !layout.get()[`${side}Open`]) return;
  if (!thumb) next.scrollIntoView({ block: 'nearest' });
  else if (!holdThumbs) followThumb(panelEl, next);
}

// Fills a panel that reads the open PDF and returns its cleanup. A real tab is read only once it is ready; loadPdf then returns the existing proxy.
function fillPdf(mount, d, body, scroller, sampleView) {
  if (d.sample) {
    body.append(sampleView());
    return () => {};
  }
  if (d.loadState !== 'ready') {
    body.append(note(d.loadState === 'error' ? 'This document could not be opened.' : 'Opening the document…'));
    return () => {};
  }
  let off = false, stop = null, active = true;
  loadPdf(d.id).then((pdf) => {
    if (off) return;
    stop = mount(body, d, pdf, scroller);
    if (!active) stop?.setActive?.(false);
    const cur = activeDoc();
    if (cur?.id === d.id) markCurrent(scroller, cur); // the mount happens after render() marked the page, so mark the new rows
  }, () => { if (!off) body.append(note('This document could not be read.')); });
  const cleanup = () => { off = true; stop?.(); };
  cleanup.setActive = (next) => { active = next; stop?.setActive?.(next); };
  return cleanup;
}

const fillLeft = (id, d, body, scroller) => fillPdf(LEFT[id], d, body, scroller,
  () => (id === 'thumbs' ? simulatedThumbs(d) : note(`Sample documents have no ${id === 'marks' ? 'bookmarks' : 'attachments'}.`)));

// The selected page of document d, reported to the Properties panel whenever the store changes.
const watchPage = (d) => (fn) => docs.subscribe(() => { const c = activeDoc(); if (c?.id === d.id) fn(c.page); });

// Annotations / Comments: the live repository lists; a sample or not-yet-open tab has none.
function mountRows(id, d, body) {
  const what = id === 'annots' ? 'annotations' : 'comments';
  const msg = d.sample ? `Sample documents have no ${what}.` : d.loadState === 'error' ? 'This document could not be opened.' : d.loadState !== 'ready' ? 'Opening the document…' : null;
  if (msg) {
    body.append(note(msg));
    return () => {};
  }
  return mountAnnotationPanel(body, { panel: id, docId: d.id, repo: annotationRepo, go: goPage });
}

const fillRight = (id, d, body, scroller) => (id === 'props'
  ? fillPdf((b, doc, pdf) => mountProperties(b, {
    doc: activeDoc()?.id === doc.id ? activeDoc() : doc,
    pdf,
    watch: watchPage(doc),
    onEdit: () => openDialog('properties'),
  }), d, body, scroller, () => note('Sample documents have no PDF properties.'))
  : mountRows(id, d, body));

const MAX_PANEL_CACHE = 12;

// Built once per side so the highlight box can travel between icons instead of being redrawn.
function buildRail(side, { rail, tabs }) {
  const pill = h('span', { class: 'rail-pill', 'aria-hidden': 'true' });
  const buttons = tabs.map(([pid, label, ic]) => h('button', {
    class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick: () => showPanel(side, pid),
  }, icon(ic)));
  qs(rail).replaceChildren(pill, ...buttons);
  let at;
  return (to) => {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === to)));
    springPill(pill, at, to, '(var(--control-h) + var(--sp-1))');
    at = to;
  };
}

export function mountPanels() {
  const keys = {};
  const railIds = {};
  const rails = {}; // side -> select(index)
  const active = {}; // side -> { key, docId, head, body, stop, cached }
  const panelCache = new Map(); // cacheKey -> { key, docId, head, body, stop }
  let lastPage = 0;
  let backstageOpen = false;
  const isPanelsVisible = () => workspace.get().mode === 'reader' && !backstageOpen;
  const syncActive = () => {
    const vis = isPanelsVisible();
    active.left?.stop?.setActive?.(vis);
    active.right?.stop?.setActive?.(vis);
  };

  const evictCache = (key) => {
    const entry = panelCache.get(key);
    if (!entry) return;
    panelCache.delete(key);
    entry.stop?.();
  };

  const cachePut = (entry) => {
    panelCache.delete(entry.key);
    panelCache.set(entry.key, entry);
    if (panelCache.size > MAX_PANEL_CACHE) {
      for (const oldestKey of panelCache.keys()) {
        if (oldestKey !== active.left?.key && oldestKey !== active.right?.key) {
          evictCache(oldestKey);
          break;
        }
      }
    }
  };

  const render = () => {
    const d = activeDoc();
    for (const [side, spec] of Object.entries(SIDES)) {
      const { panel, tabs } = spec;
      const id = layout.get()[`${side}Panel`];
      if (railIds[side] !== id) {
        railIds[side] = id;
        rails[side] ??= buildRail(side, spec);
        rails[side](tabs.findIndex((t) => t[0] === id));
      }
      const k = `${side}|${id}|${d?.id}|${d?.pages}|${d?.loadState}`;
      const panelEl = qs(panel);
      const rebuilt = k !== keys[side];
      if (rebuilt) {
        keys[side] = k;
        const prev = active[side];
        if (prev) {
          prev.stop?.setActive?.(false);
          if (!prev.cached) prev.stop?.();
          active[side] = null;
        }
        const hit = panelCache.get(k);
        if (hit) {
          panelCache.delete(k);
          panelCache.set(k, hit);
          panelEl.replaceChildren(hit.head, hit.body);
          hit.stop?.setActive?.(isPanelsVisible());
          active[side] = hit;
        } else {
          const head = h('div', { class: 'panel__head' }, h('span', { class: 'panel__title' }, tabs.find((t) => t[0] === id)?.[1]));
          const body = d ? h('div', { class: `panel__body${side === 'right' ? ' panel__body--flush' : ''}` }) : note('No document open.');
          panelEl.replaceChildren(head, body);
          const stop = d ? (side === 'left' ? fillLeft : fillRight)(id, d, body, panelEl) : null;
          if (!isPanelsVisible()) stop?.setActive?.(false);
          const cacheable = Boolean(d && (d.sample || d.loadState === 'ready'));
          const entry = { key: k, docId: d?.id ?? null, head, body, stop, cached: cacheable };
          if (cacheable) cachePut(entry);
          active[side] = entry;
        }
      }
      if (!d) continue;
      if (rebuilt || d.page !== lastPage) markCurrent(panelEl, d);
    }
    lastPage = d?.page ?? 0;
  };

  bus.on('doc:closed', (id) => {
    for (const [k, entry] of [...panelCache]) {
      if (entry.docId === id) {
        if (active.left?.key === k) active.left = null;
        if (active.right?.key === k) active.right = null;
        evictCache(k);
      }
    }
  });
  bus.on('cache:clear', () => {
    for (const k of [...panelCache.keys()]) {
      if (k !== active.left?.key && k !== active.right?.key) evictCache(k);
    }
  });

  render();
  docs.subscribe(render);
  layout.subscribe(render);
  // A hidden panel cannot scroll, so bring the reading page back into view once the sidebars reappear.
  workspace.subscribe(({ mode }) => {
    syncActive();
    const d = activeDoc();
    if (mode === 'reader' && d) for (const { panel } of Object.values(SIDES)) markCurrent(qs(panel), d);
  });
  bus.on('backstage:changed', (open) => { backstageOpen = Boolean(open); syncActive(); });
}
