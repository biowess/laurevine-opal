// Reader workspace: PDF.js page rendering for real tabs (pdf/page-renderer.js), a simulated sample page for sample tabs,
// view layouts, zoom, page navigation and the annotation tool state. Per-document page/zoom/fit/layout/direction live in docs.js;
// the exported view operations below are the only writers (ribbon and status bar call them). The math is in features/reader/navigation.js.
import { bus, status } from '../core/bus.js';
import { clamp, h, on, qs } from '../core/dom.js';
import { prefersStill } from '../core/motion.js';
import { storage } from '../core/storage.js';
import { createStore } from '../core/store.js';
import { createPageRenderer } from '../pdf/page-renderer.js';
import { isPdfEncrypted, loadErrorText, loadPdf } from '../pdf/pdf-engine.js';
import { createTabViewCache } from '../pdf/tab-view-cache.js';
import { icon } from '../ui/icons.js';
import { ZOOMS, clampZoom, fitZoom as calcFit, indexFromInput, nextZoom, stepIndex, toIndex, toPage, visibleIndices } from '../features/reader/navigation.js';
import { mountAnnotationLayer } from '../features/annotations/annotation-layer.js';
import { mountAnnotationHistory } from '../features/annotations/annotation-history.js';
import { mountAnnotationAutosave } from '../features/annotations/annotation-autosave.js';
import { createAnnotationRepository } from '../features/annotations/annotation-repository.js';
import { createOverlayRepository } from '../features/overlays/overlay-repository.js';
import { mountOverlayLayer } from '../features/overlays/overlay-layer.js';
import { mountOverlayHistory } from '../features/overlays/overlay-history.js';
import { mountImageOverlayTool } from '../features/overlays/image-overlay-tool.js';
import { mountSignatureTool } from '../features/overlays/signature-tool.js';
import { mountTextOverlayTool } from '../features/overlays/text-overlay-tool.js';
import { createReaderClipboard } from '../features/reader/clipboard.js';
import { pageEl } from '../features/reader/sample-page.js';
import { createScrollController } from '../features/reader/scroll-glide.js';
import { mountSearch, openSearch } from '../features/reader/search.js';
import { mountReaderContextMenu } from '../features/reader/context-menu.js';
import { allSelectedId, mountSelectAll, selectAllText } from '../features/reader/select-all.js';
import { createFormController } from '../features/forms/form-controller.js';
import { mountFormLayer } from '../features/forms/form-layer.js';
import { COLORS, LAYOUTS } from '../models/document.js';
import { annotations as annotationIpc } from '../services/ipc.js';
import { activeDoc, docs, onBeforeClose, patchDoc, setDirty } from './docs.js';
import { workspace } from './workspace.js';

// CSS px at 100%. Must match --page-w/--page-h, --canvas-top and the canvas padding (--sp-5) in the stylesheets.
const PAGE_W = 612, PAGE_H = 792, PAD_X = 36, PAD_TOP = 56, PAD_BOTTOM = 24, SCROLLBAR = 12;
export { COLORS, ZOOMS, openSearch, pageEl, selectAllText };

export const tools = createStore({ tool: 'select', color: 'yellow' });
export const annotationRepo = createAnnotationRepository(); // the one shared annotation model: overlay (and later panels, export) read it
mountAnnotationAutosave({ repo: annotationRepo, setSync: (id, sidecar) => patchDoc({ sidecar }, id), beforeClose: onBeforeClose, ipc: annotationIpc }); // sidecar autosave; tab.sidecar = 'saved' | 'pending' | 'failed'
// Undo/redo of annotation edits (annotation-history.js): acts on the active tab, and only while the Reader workspace is showing.
// Every annotation change, including undo and redo, marks the tab dirty (it stays so until a save includes the edits).
export const annotationHistory = mountAnnotationHistory({
  repo: annotationRepo,
  activeId: () => (workspace.get().mode === 'reader' ? activeDoc()?.id ?? null : null),
  markDirty: (id) => { if (!docs.get().items.find((d) => d.id === id)?.dirty) setDirty(id, true); },
});
export const overlayRepo = createOverlayRepository();
// Overlay edits (text boxes, images, visual signatures) are recorded into the annotation history's own stacks, so one Undo/Redo covers both.
mountOverlayHistory({ repo: overlayRepo, history: annotationHistory.history, markDirty: (id) => { if (!docs.get().items.find((d) => d.id === id)?.dirty) setDirty(id, true); } });
let overlay = null;
let overlayLayer = null;
export let textOverlayTool = null;
export let imageOverlayTool = null;
export let signatureTool = null;
let formLayer = null;
let syncToolPill = null;
export const formController = createFormController({
  onDirty: (id) => { if (!docs.get().items.find((d) => d.id === id)?.dirty) setDirty(id, true); },
  onStatus: (msg) => status(msg),
  getDocName: (id) => docs.get().items.find((d) => d.id === id)?.name ?? 'document.pdf',
});
export function setTool(tool, label = tool) {
  tools.set({ tool });
  status(`${label} tool`);
}

const TOOLS = [
  ['select', 'Select', 'mouse-pointer-2'], ['hand', 'Hand', 'hand'], '|',
  ['highlight', 'Highlight', 'highlighter'], ['underline', 'Underline', 'underline'],
  ['strike', 'Strikethrough', 'strikethrough'], ['squiggly', 'Squiggly underline', 'waves'], '|',
  ['note', 'Sticky note', 'sticky-note'], ['pen', 'Pen', 'pen-tool'], ['arrow', 'Arrow', 'arrow-up-right'],
  ['rect', 'Rectangle', 'square'], ['ellipse', 'Ellipse', 'circle'], ['eraser', 'Eraser', 'eraser'],
];

// ---------- View state operations (act on the active document) ----------
let canvas, pages, samplePages, empty, bar, stateEl;
let key = '', lastPage = 0, lastZoom = 0, activeViewId = null, zoomAnchor = null;
let lastW = 0; // canvas width the ResizeObserver last saw
const loaded = new Map(); // real document id -> { pdf, size } once PDF.js opened it (the proxy itself is owned by pdf-engine)
const tabViews = createTabViewCache({ max: 5 });
let renderer = null; // page renderer of the document on screen
// While the zoom is changing, the text layers (thousands of glyph elements per page) skip style and layout (reader.css); they return once it settles.
const ZOOM_QUIET_MS = 200;
let quietEl = null, quietTimer = 0;
const quietText = (el, onSettle) => {
  if (quietEl && quietEl !== el) delete quietEl.dataset.zooming; // a tab switch must not leave the old view's text hidden
  quietEl = el;
  el.dataset.zooming = '';
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => { delete el.dataset.zooming; quietEl = null; onSettle(); }, ZOOM_QUIET_MS);
};
// The annotation/overlay layers scale with the page's CSS zoom; their zoom value only keeps hit widths and handles a constant screen size, so they redraw once it settles.
const syncLayerZoom = () => {
  const z = activeDoc()?.zoom;
  if (z) { overlay?.setZoom(z); overlayLayer?.setZoom(z); }
  formLayer?.refresh();
};
let backstageOpen = false;
const isReaderVisible = () => workspace.get().mode === 'reader' && !backstageOpen;
const syncRendererActive = () => renderer?.setActive(isReaderVisible());
export const loadedPdf = (id) => loaded.get(id) ?? null; // { pdf, size } for the Book view

const parkActiveView = () => {
  if (!activeViewId) return;
  const v = tabViews.peek(activeViewId);
  if (v) {
    v.scrollTop = canvas.scrollTop;
    v.scrollLeft = canvas.scrollLeft;
    v.lastPage = lastPage;
    v.lastZoom = lastZoom;
    v.renderer?.setActive(false);
  }
  activeViewId = null;
  renderer = null;
};
const pageSize = (d) => loaded.get(d.id)?.size ?? { w: PAGE_W, h: PAGE_H };

const visible = (d) => visibleIndices(d.layout, toIndex(d.page), d.pages).map(toPage); // the renderer works in one-based PDF page numbers

// Available Reader viewport: the canvas (already inside the sidebars) minus its padding, the toolbar clearance and the scrollbar.
const fitZoom = (d, mode) => calcFit(mode, d.layout, { w: canvas.clientWidth - 2 * PAD_X - SCROLLBAR, h: canvas.clientHeight - PAD_TOP - PAD_BOTTOM }, pageSize(d));

function refit() {
  if (workspace.get().mode !== 'reader') return; // sidebars are shut elsewhere; that width must not change the Reader's zoom
  if (document.querySelector('.sidebar.is-moving')) return; // re-rendering every frame would stutter; 'sidebar:settled' re-fits once
  const d = activeDoc();
  if (d?.fit && Math.abs(fitZoom(d, d.fit) - d.zoom) > 0.005) patchDoc({ zoom: fitZoom(d, d.fit) });
}

/** Go to a typed one-based page. Blank or non-numeric input is ignored; out-of-range snaps to the first/last page. */
export function goPage(n) {
  const d = activeDoc();
  const i = d && indexFromInput(n, d.pages);
  if (i != null) patchDoc({ page: toPage(i) });
}
export function stepPage(dir) {
  const d = activeDoc();
  if (d) goPage(toPage(stepIndex(d.layout, toIndex(d.page), d.pages, dir)));
}
export function setZoom(z) {
  const zoom = clampZoom(+z);
  if (zoom != null && activeDoc()) patchDoc({ zoom, fit: null });
}
export function stepZoom(dir) {
  const d = activeDoc();
  const next = d && nextZoom(d.zoom, dir);
  if (next) setZoom(next);
}
export function fit(mode) {
  const d = activeDoc();
  if (d) patchDoc({ fit: mode, zoom: fitZoom(d, mode) });
}
export function setLayout(layout) {
  const d = activeDoc();
  if (!d || !LAYOUTS.includes(layout)) return;
  patchDoc({ layout, ...(d.fit && { zoom: fitZoom({ ...d, layout }, d.fit) }) });
}

// ---------- Rendering ----------
const { isSkipping, cancelGlide, suppress, scrollTo, jump, reveal } = createScrollController(() => canvas);
const scrollToPage = (n) => scrollTo(pages.querySelector(`[data-page="${n}"]`), 'start');
/** goPage without the glide, for when a crossfade already hides the move. */
export const goPageNow = (n) => jump(() => goPage(n));

// The page under the viewport point (ax, ay) and the spot within it as fractions, so a change of zoom or canvas size can put that spot back.
function captureAnchor(ax, ay) {
  const cr = canvas.getBoundingClientRect();
  const targetY = cr.top + ay;
  const kids = pages.children;
  let lo = 0, hi = kids.length - 1, idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (kids[mid].getBoundingClientRect().top <= targetY) { idx = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  const el = kids[idx];
  const r = el.getBoundingClientRect();
  return { el, ax, ay, fx: r.width ? (cr.left + ax - r.left) / r.width : 0.5, fy: r.height ? (targetY - r.top) / r.height : 0.5 };
}
const placeAnchor = (anchor) => suppress(() => {
  const r = anchor.el.getBoundingClientRect();
  const cr = canvas.getBoundingClientRect();
  canvas.scrollTo({
    left: canvas.scrollLeft + (r.left + anchor.fx * r.width) - (cr.left + anchor.ax),
    top: canvas.scrollTop + (r.top + anchor.fy * r.height) - (cr.top + anchor.ay),
    behavior: 'instant',
  });
});

/** Runs `change`, which resizes the canvas (Reading mode), and keeps the page content where it was. The fit zoom and scroll settle here, in the same frame,
 *  instead of a frame later where they would show as a jump. By default the content at the viewport centre stays at the centre.
 *  With `pin` (a share of the viewport height, from the top) the content there stays at the same spot on screen instead: when the zoom grows a lot,
 *  scaling about the centre throws everything above it far up, while scaling about a point near the top leaves the text being read still. */
export function keepPlace(change, pin) {
  const hold = canvas && pages?.children.length && activeDoc() && workspace.get().mode === 'reader' && !qs('.book'); // the book picks its own page
  const ay = canvas?.clientHeight * (pin ?? 0.5);
  const anchor = hold ? captureAnchor(canvas.clientWidth / 2, ay) : null;
  const screenY = hold ? canvas.getBoundingClientRect().top + ay : 0;
  change();
  if (!anchor) return;
  lastW = canvas.clientWidth; // the observer then has no width change left to re-centre by
  refit();
  anchor.ax = canvas.clientWidth / 2;
  anchor.ay = pin ? clamp(screenY - canvas.getBoundingClientRect().top, 0, canvas.clientHeight) : canvas.clientHeight / 2;
  placeAnchor(anchor);
  requestAnimationFrame(() => placeAnchor(anchor)); // once more after the observer's own re-fit; a no-op when nothing moved
}

// Opens a real tab with PDF.js the first time it is shown. Progress and failures live on the document (loadState/loadError).
async function loadDoc(id) {
  const cur = () => docs.get().items.find((x) => x.id === id);
  if (cur()?.loadState !== 'idle') return;
  patchDoc({ loadState: 'loading', loadError: null }, id);
  const fail = (err) => { loaded.delete(id); if (cur()) patchDoc({ loadState: 'error', loadError: loadErrorText(err) }, id); };
  try {
    const pdf = await loadPdf(id, fail); // fail also receives range errors after loading
    if (!cur()) return;
    const first = await pdf.getPage(1);
    const vp = first.getViewport({ scale: 1 });
    first.cleanup();
    if (!cur()) return;
    if (pdf.numPages < 1) throw new Error('EMPTY: This document has no pages.');
    if (!(vp.width > 0 && vp.height > 0)) throw new Error('INVALID: The first page has no size.');
    loaded.set(id, { pdf, size: { w: vp.width, h: vp.height } });
    formController.inspect(id, pdf).catch((err) => console.error('[forms] inspect failed', err));
    annotationRepo.load(id).then(({ warnings }) => warnings.forEach((w) => status(w))).catch((err) => { // a failed read leaves the model unloaded, so nothing is drawn or saved over the sidecar
      console.error('[annotations] load failed', err);
      status('Annotations could not be loaded for this document.');
    });
    overlayRepo.load(id).then(({ warnings }) => warnings.forEach((w) => status(w))).catch((err) => {
      console.error('[overlays] load failed', err);
      status('Text overlays could not be loaded for this document.');
    });
    patchDoc({ pages: pdf.numPages, encrypted: isPdfEncrypted(id), loadState: 'ready', page: clamp(cur().page, 1, pdf.numPages) }, id);
  } catch (err) { fail(err); }
}

// Loading / error message for a real tab that is not ready, in the empty-state style.
function showState(d) {
  stateEl.hidden = !d;
  if (!d) return;
  const failed = d.loadState === 'error';
  stateEl.firstElementChild.textContent = failed ? 'Unable to open this document' : `Opening ${d.name}`;
  stateEl.lastElementChild.textContent = failed ? d.loadError ?? '' : 'Reading the document.';
  stateEl.setAttribute('aria-busy', String(!failed));
}

function render() {
  const d = activeDoc();
  empty.hidden = Boolean(d);
  const wasHidden = bar.hidden;
  bar.hidden = !d;
  if (wasHidden && !bar.hidden) syncToolPill?.();
  const real = Boolean(d) && !d.sample;
  if (real && d.loadState === 'idle') queueMicrotask(() => loadDoc(d.id)); // never patch the store from inside its own subscriber
  const ready = d && (!real || (d.loadState === 'ready' && loaded.has(d.id)));
  showState(d && !ready ? d : null);
  if (!ready) {
    parkActiveView();
    if (pages !== samplePages) { pages.replaceWith(samplePages); pages = samplePages; }
    pages.replaceChildren();
    key = '';
    return;
  }
  const list = visible(d);
  const continuous = d.layout === 'continuous';
  const k = `${d.id}|${d.layout}|${continuous ? d.pages : list}`;
  const switchedTab = real ? activeViewId !== d.id : activeViewId !== null;
  const cached = real ? tabViews.get(d.id) : null;
  const cacheHit = Boolean(cached && cached.key === k);
  const rebuilt = k !== key;

  if (rebuilt) {
    key = k;
    if (real) {
      if (switchedTab) parkActiveView();
      if (cacheHit) {
        if (pages !== cached.pagesEl) { pages.replaceWith(cached.pagesEl); pages = cached.pagesEl; }
        renderer = cached.renderer;
        activeViewId = d.id;
        renderer.setActive(isReaderVisible());
      } else {
        const nextPages = cached?.pagesEl ?? h('div', { class: 'pages' });
        const nextRenderer = cached?.renderer ?? createPageRenderer({ docId: d.id, scroller: canvas, size: loaded.get(d.id).size });
        nextRenderer.setActive(isReaderVisible());
        nextPages.replaceChildren(...nextRenderer.build(loaded.get(d.id).pdf, list));
        tabViews.set(d.id, { id: d.id, key: k, pagesEl: nextPages, renderer: nextRenderer, scrollTop: 0, scrollLeft: 0, lastPage: d.page, lastZoom: d.zoom });
        if (pages !== nextPages) { pages.replaceWith(nextPages); pages = nextPages; }
        renderer = nextRenderer;
        activeViewId = d.id;
      }
    } else {
      parkActiveView();
      if (pages !== samplePages) { pages.replaceWith(samplePages); pages = samplePages; }
      pages.replaceChildren(...list.map((n) => pageEl(n, d)));
    }
    pages.dataset.layout = d.layout;
    if (!continuous) canvas.scrollTo({ top: 0, behavior: 'instant' }); // not the CSS smooth-scroll animation
  }
  if (pages.dataset.dir !== d.direction) pages.dataset.dir = d.direction; // mirrors a Two-page spread for right-to-left documents
  const zoomChanged = !rebuilt && d.zoom !== lastZoom && lastZoom > 0;
  let anchor = null;
  if (continuous && zoomChanged && pages.children.length) anchor = captureAnchor(zoomAnchor ? zoomAnchor.x : canvas.clientWidth / 2, zoomAnchor ? zoomAnchor.y : canvas.clientHeight / 2);
  zoomAnchor = null;
  if (rebuilt || d.zoom !== lastZoom) {
    pages.style.setProperty('--zoom', String(d.zoom));
    renderer?.setZoom(d.zoom);
    if (!rebuilt && lastZoom > 0) quietText(pages, syncLayerZoom);
    else syncLayerZoom();
  }
  if (continuous) {
    if (cacheHit && switchedTab && cached.lastZoom === d.zoom && cached.lastPage === d.page) {
      suppress(() => { canvas.scrollTo({ top: cached.scrollTop, left: cached.scrollLeft, behavior: 'instant' }); });
    } else if (anchor) {
      placeAnchor(anchor);
    } else if (rebuilt || d.page !== lastPage) {
      if (rebuilt) jump(() => scrollToPage(d.page));
      else scrollToPage(d.page);
    }
  }
  lastPage = d.page;
  lastZoom = d.zoom;
  if (d.fit) queueMicrotask(refit);
}

export function mountReader() {
  canvas = qs('#canvas');
  empty = qs('#empty-state');
  samplePages = pages = h('div', { class: 'pages' });
  stateEl = h('div', { class: 'empty-state', role: 'status', hidden: true }, h('h1', { class: 'empty-state__title' }), h('p', { class: 'empty-state__text' }));
  canvas.append(pages, stateEl);

  // Annotation toolbar: sets the active tool. The text markup tools create annotations (features/annotations/text-markup-tools.js); the other creation tools are not built yet.
  const buttons = new Map();
  const pill = h('span', { class: 'atool__pill', 'aria-hidden': 'true' }); // the selected tool's highlight: one box that springs between buttons, like the sidebar rails
  bar = h('div', { class: 'atool', role: 'toolbar', 'aria-label': 'Annotation tools' }, h('div', { class: 'atool__track' }, pill, TOOLS.map((t) => {
    if (t === '|') return h('span', { class: 'atool__sep' });
    const [id, label, ic] = t;
    const b = h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, 'aria-pressed': 'false', onclick: () => setTool(id, label) }, icon(ic));
    buttons.set(id, b);
    return b;
  })));
  qs('#workspace').append(bar);
  let at;
  const syncTools = ({ tool }, animate = true) => {
    for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === tool));
    canvas.dataset.tool = tool;
    const to = buttons.get(tool); // tools without a button (text box) leave nothing highlighted
    pill.hidden = !to;
    if (to) pill.style.translate = `${to.offsetLeft}px 0`;
    if (animate && to && at && at !== to && !prefersStill()) { // tips and stretches in 3D toward where it is heading
      const tip = at.offsetLeft < to.offsetLeft ? 38 : -38;
      pill.animate({ transform: ['perspective(120px)', `perspective(120px) rotateY(${tip}deg) scale(1.16, 0.9)`, 'perspective(120px)'], offset: [0, 0.28, 1] }, { duration: 480, easing: 'ease-out' });
    }
    at = to;
  };
  syncToolPill = () => syncTools(tools.get(), false);
  syncTools(tools.get());
  tools.subscribe((s) => syncTools(s));

  const markDirty = (id) => { if (!docs.get().items.find((d) => d.id === id)?.dirty) setDirty(id, true); };
  overlay = mountAnnotationLayer({ repo: annotationRepo, active: () => tools.get().tool === 'select', tools });
  overlayLayer = mountOverlayLayer({ repo: overlayRepo, active: () => tools.get().tool === 'select', onDirty: markDirty, onReplaceImage: () => imageOverlayTool?.replaceSelected() });
  textOverlayTool = mountTextOverlayTool({ repo: overlayRepo, overlayLayer, tools, activeDoc, onDirty: markDirty });
  const activateSelect = () => { if (tools.get().tool !== 'select') setTool('select', 'Select'); }; // a new image or signature must be movable at once
  const pageViewport = async (id, page) => {
    const p = await loaded.get(id)?.pdf?.getPage(page);
    if (!p) return null;
    const vp = p.getViewport({ scale: 1 });
    p.cleanup();
    return vp;
  };
  imageOverlayTool = mountImageOverlayTool({ repo: overlayRepo, overlayLayer, activeDoc, pageViewport, onDirty: markDirty, activateSelect });
  signatureTool = mountSignatureTool({ repo: overlayRepo, overlayLayer, activeDoc, pageViewport, onDirty: markDirty, activateSelect });
  onBeforeClose((id) => overlayRepo.flush(id).then(() => true));
  formLayer = mountFormLayer({ controller: formController, activeDoc, workspaceEl: qs('#workspace') });
  docs.subscribe(render);
  render();
  mountSearch({ docs, activeDoc, goPage: (n) => jump(() => goPage(n)), reveal });
  mountReaderContextMenu({ root: canvas, actions: { // right-click on selected text: every item reuses the tool the ribbon and commands already use
    canAnnotate: () => { const d = activeDoc(); return Boolean(d && annotationRepo.has(d.id)); },
    copy: () => copySelection('text'), selectAll: selectAllText, isAllSelected: () => Boolean(allSelectedId()), search: (q) => openSearch(q),
    markup: (type, color) => overlay.markSelection(type, color), comment: (range) => overlay.commentSelection(range),
  } });
  mountSelectAll({ canvas, activeDoc, getPages: () => pages, copy: () => copySelection('text') });
  bus.on('cache:clear', () => {
    tabViews.clear();
    renderer = null; activeViewId = null; key = '';
    if (pages !== samplePages) { pages.replaceWith(samplePages); pages = samplePages; }
    render();
  });
  bus.on('doc:closed', (id) => { // closeDoc already re-rendered (so a closed active tab's renderer is gone); the engine closes the PDF on this event
    loaded.delete(id);
    formController.unload(id);
    tabViews.drop(id);
    if (activeViewId === id) { renderer = null; activeViewId = null; key = ''; }
    annotationRepo.unload(id).catch((err) => console.error('[annotations] could not save on close', err)); // writes pending changes first
    overlayRepo.unload(id).catch((err) => console.error('[overlays] could not save on close', err));
  });
  new ResizeObserver(() => { // sidebars and Reading mode resize the canvas: keep a horizontally overflowing page centred (without overflow, CSS centres it)
    const w = canvas.clientWidth;
    if (w && lastW && w !== lastW) canvas.scrollTo({ left: canvas.scrollLeft + (lastW - w) / 2, behavior: 'instant' });
    if (w) lastW = w;
    refit();
  }).observe(canvas);
  bus.on('sidebar:settled', refit);
  workspace.subscribe(({ mode }) => { syncRendererActive(); if (mode === 'reader') queueMicrotask(refit); });
  bus.on('backstage:changed', (open) => { backstageOpen = Boolean(open); syncRendererActive(); });

  on(document, 'selectionchange', () => {
    const sel = getSelection();
    const has = Boolean(sel && !sel.isCollapsed && pages && (pages.contains(sel.anchorNode) || pages.contains(sel.focusNode)));
    canvas.classList.toggle('has-selection', has);
  });

  // Continuous scrolling updates the current page (rAF-coalesced binary search over offsetTop).
  let scrollRaf = 0;
  on(canvas, 'scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      const d = activeDoc();
      if (!d || d.layout !== 'continuous' || isSkipping()) return;
      const kids = pages.children;
      if (!kids.length) return;
      let cur = 1;
      if (canvas.scrollTop + canvas.clientHeight >= canvas.scrollHeight - 2) {
        cur = d.pages;
      } else {
        const probe = canvas.getBoundingClientRect().top + PAD_TOP + 8;
        let lo = 0, hi = kids.length - 1, idx = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (kids[mid].getBoundingClientRect().top <= probe) { idx = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
        cur = +kids[idx].dataset.page || 1;
      }
      if (cur !== d.page) { lastPage = cur; patchDoc({ page: cur }); }
    });
  }, { passive: true });

  for (const type of ['wheel', 'pointerdown', 'keydown']) on(canvas, type, cancelGlide, { passive: true }); // the user takes over a glide in progress
  let wheelZoomDelta = 0, wheelZoomRaf = 0, wheelClient = null;
  on(canvas, 'wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
    wheelZoomDelta += e.deltaY * unit;
    wheelClient = { x: e.clientX, y: e.clientY };
    if (wheelZoomRaf) return;
    wheelZoomRaf = requestAnimationFrame(() => {
      wheelZoomRaf = 0;
      const delta = wheelZoomDelta;
      wheelZoomDelta = 0;
      const d = activeDoc();
      if (!d || !delta) return;
      const rect = canvas.getBoundingClientRect();
      zoomAnchor = wheelClient ? { x: wheelClient.x - rect.left, y: wheelClient.y - rect.top } : null;
      const next = clampZoom(d.zoom * Math.exp(-delta * 0.0018));
      if (next != null && next !== d.zoom) setZoom(next);
    });
  }, { passive: false });

  // Hand tool: drag to pan.
  on(canvas, 'pointerdown', (e) => {
    if (tools.get().tool !== 'hand' || e.button !== 0) return;
    const { clientX: x, clientY: y } = e, { scrollLeft: l, scrollTop: t } = canvas;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('is-panning');
    const move = (ev) => canvas.scrollTo({ left: l - (ev.clientX - x), top: t - (ev.clientY - y), behavior: 'instant' }); // plain scrollTop writes follow CSS smooth scrolling and lag behind the pointer
    const stop = () => {
      canvas.classList.remove('is-panning');
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', stop);
      canvas.removeEventListener('pointercancel', stop);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
  });
}

export const {
  hasSelectedAnnotations,
  deleteSelectedAnnotations,
  copySelection,
  pasteFromClipboard,
} = createReaderClipboard({
  activeDoc,
  workspace,
  annotationRepo,
  overlayRepo,
  getOverlay: () => overlay,
  getOverlayLayer: () => overlayLayer,
  getPages: () => pages,
  pageSize,
  tools,
});
