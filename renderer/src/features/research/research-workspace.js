// Two-document Research reading workspace using Reader's PDF.js engine, createPageRenderer,
// mountAnnotationLayer, and the canonical Research note repository. Never mutates Reader tab state.
import { bus, createBus, status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { createStore } from '../../core/store.js';
import { groupResearchNotes } from '../../models/research-note.js';
import { createPageRenderer } from '../../pdf/page-renderer.js';
import { loadErrorText, loadPdf } from '../../pdf/pdf-engine.js';
import { icon } from '../../ui/icons.js';
import { pairEmpty } from '../../ui/pair-empty.js';
import { docs, onBeforeClose, openFile, patchDoc } from '../../app/docs.js';
import { showWorkspace, wsBtn, wsHead } from '../../app/workspace.js';
import { exportResearchSynthesis } from './markdown-export.js';
import { createResearchRepository } from './research-repository.js';
import { createSyncScrollController } from './synchronized-scroll.js';
import { mountAnnotationLayer } from '../annotations/annotation-layer.js';

const DEFAULT_ZOOM = 0.75;
const ZOOM_STEP = 0.15;
const SIDE_MIN = 260;
const SIDE_MAX = 520;
const SIDE_DEFAULT = 340;
const shortName = (name = '') => name.replace(/\.pdf$/i, '');

export function filterResearchNotes(notes, { query = '', docScope = 'all', collectionFilter = '' } = {}) {
  const q = query.trim().toLowerCase();
  return notes.filter((n) => {
    if (docScope !== 'all' && n.side !== docScope) return false;
    if (collectionFilter && (n.collection ?? '') !== collectionFilter) return false;
    if (!q) return true;
    return [n.text, n.quote, n.collection, n.docName].some((v) => v && String(v).toLowerCase().includes(q));
  });
}

export function createResearchWorkspace({ annotationRepo, researchRepo = createResearchRepository({ annotations: annotationRepo }) }) {
  const state = createStore({
    primaryDocId: null,
    secondaryDocId: null,
    primaryPage: 1,
    secondaryPage: 1,
    primaryZoom: DEFAULT_ZOOM,
    secondaryZoom: DEFAULT_ZOOM,
    syncScroll: true,
    activePane: 'primary',
    sidebarTab: 'notes',
    sidebarOpen: true,
    sidebarWidth: SIDE_DEFAULT,
    collectionFilter: '',
    searchQuery: '',
    docScope: 'all', // 'all' | 'primary' | 'secondary'
    groupBy: 'page', // 'page' | 'collection'
    annFilter: 'all', // 'all' | 'uncollected' | 'highlights'
    selectedNote: null, // { docId, noteId }
    selectedAnn: null, // { docId, id }
    editingNoteId: null, // `${docId}:${noteId}`
    confirmDeleteId: null, // `${docId}:${noteId}`
    composerOpen: false,
    composerQuote: '',
  });

  let headToolsEl, toolbarEl, stageEl, resizerEl, sideEl;
  let toolbarKey = '', sidebarKey = '', active = false, dirty = true;
  const panes = {
    primary: { bus: createBus(), renderer: null, layer: null, scroller: null, pagesEl: null, docId: null, seq: 0 },
    secondary: { bus: createBus(), renderer: null, layer: null, scroller: null, pagesEl: null, docId: null, seq: 0 },
  };
  panes.primary.layer = mountAnnotationLayer({ repo: annotationRepo, active: () => true, events: panes.primary.bus });
  panes.secondary.layer = mountAnnotationLayer({ repo: annotationRepo, active: () => true, events: panes.secondary.bus });

  const syncCtrl = createSyncScrollController({
    getEnabled: () => state.get().syncScroll,
    onPageChange: (side, page) => {
      const key = side === 'primary' ? 'primaryPage' : 'secondaryPage';
      if (state.get()[key] !== page) state.set({ [key]: page });
    },
  });

  const realDocs = () => docs.get().items.filter((d) => !d.sample);
  const docById = (id) => docs.get().items.find((d) => d.id === id && !d.sample) ?? null;
  const paneSideForDoc = (docId) => (state.get().primaryDocId === docId ? 'primary' : state.get().secondaryDocId === docId ? 'secondary' : null);

  function capturePaneSelection(side) {
    const sel = window.getSelection();
    const pagesEl = panes[side]?.pagesEl;
    if (!sel || sel.isCollapsed || !pagesEl || !sel.anchorNode || !pagesEl.contains(sel.anchorNode)) return '';
    return sel.toString().replace(/\s+/g, ' ').trim().slice(0, 2000);
  }

  function openComposerFor(side) {
    const target = side || state.get().activePane;
    const quote = capturePaneSelection(target);
    state.set({
      activePane: target,
      sidebarOpen: true,
      sidebarTab: 'notes',
      composerOpen: true,
      editingNoteId: null,
      composerQuote: quote,
    });
  }

  async function ensureDocLoaded(docId) {
    if (!docId) return null;
    const pdf = await loadPdf(docId);
    if (!annotationRepo.has(docId)) await annotationRepo.load(docId).catch(() => {});
    if (!researchRepo.has(docId)) await researchRepo.load(docId).catch(() => {});
    return pdf;
  }

  function autoPickDocs() {
    const items = realDocs();
    const s = state.get();
    let p = docById(s.primaryDocId)?.id ?? null;
    let sec = docById(s.secondaryDocId)?.id ?? null;
    if (!p && items.length) p = docs.get().active && docById(docs.get().active) ? docs.get().active : items[0].id;
    if (!sec || sec === p) sec = items.find((d) => d.id !== p)?.id ?? null;
    if (p !== s.primaryDocId || sec !== s.secondaryDocId) {
      state.set({
        primaryDocId: p,
        secondaryDocId: sec,
        ...(p !== s.primaryDocId ? { primaryPage: 1 } : {}),
        ...(sec !== s.secondaryDocId ? { secondaryPage: 1 } : {}),
      });
    }
  }

  function releasePane(side) {
    const p = panes[side];
    p.seq++;
    p.renderer?.dispose();
    p.renderer = null;
    p.docId = null;
    p.scroller = null;
    p.pagesEl = null;
  }

  async function mountPaneBody(side, doc, bodyEl) {
    const p = panes[side];
    const seq = ++p.seq;
    p.docId = doc.id;
    p.scroller = bodyEl; // set now: a docs update below re-renders the stage, which rebuilds any pane without a connected scroller
    const zoom = side === 'primary' ? state.get().primaryZoom : state.get().secondaryZoom;
    try {
      const pdf = await ensureDocLoaded(doc.id);
      if (seq !== p.seq || !bodyEl.isConnected) return;
      const first = await pdf.getPage(1);
      const vp = first.getViewport({ scale: 1 });
      first.cleanup();
      if (seq !== p.seq || !bodyEl.isConnected) return;
      const pagesEl = h('div', { class: 'pages', dataset: { layout: 'continuous' } });
      pagesEl.style.setProperty('--zoom', String(zoom));
      p.pagesEl = pagesEl;
      bodyEl.replaceChildren(pagesEl);
      p.renderer?.dispose();
      p.renderer = createPageRenderer({ docId: doc.id, scroller: bodyEl, size: { w: vp.width, h: vp.height }, emit: p.bus.emit });
      p.renderer.setActive(active);
      p.layer.setZoom(zoom);
      const list = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
      pagesEl.replaceChildren(...p.renderer.build(pdf, list));
      const targetPage = clamp(side === 'primary' ? state.get().primaryPage : state.get().secondaryPage, 1, pdf.numPages);
      if (targetPage > 1) requestAnimationFrame(() => syncCtrl.scrollToPage(bodyEl, targetPage));
      // A document's page count is 1 until PDF.js reports it, and only the Reader reported it: a PDF never opened there clamped every jump to page 1.
      if (docById(doc.id)?.pages !== pdf.numPages) patchDoc({ pages: pdf.numPages }, doc.id);
      renderSidebar(true);
      if (panes.primary.scroller && panes.secondary.scroller) {
        syncCtrl.attach(panes.primary.scroller, panes.secondary.scroller);
      }
    } catch (err) {
      if (seq !== p.seq || !bodyEl.isConnected) return;
      p.scroller = null; // as before: the next render tries this pane again
      bodyEl.replaceChildren(h('div', { class: 'res-empty' }, icon('file-warning', 'ic--sm'), h('p', {}, loadErrorText(err))));
    }
  }

  function goPanePage(side, pageNum) {
    const docId = side === 'primary' ? state.get().primaryDocId : state.get().secondaryDocId;
    const doc = docById(docId);
    if (!doc) return;
    const page = clamp(Math.round(Number(pageNum) || 1), 1, doc.pages || 1);
    state.set(side === 'primary' ? { primaryPage: page, activePane: 'primary' } : { secondaryPage: page, activePane: 'secondary' });
    syncCtrl.scrollToPage(panes[side].scroller, page);
  }

  function setPaneZoom(side, nextZoom) {
    const key = side === 'primary' ? 'primaryZoom' : 'secondaryZoom';
    const next = clamp(Math.round(nextZoom * 100) / 100, 0.35, 2.5);
    state.set({ [key]: next });
    panes[side].pagesEl?.style.setProperty('--zoom', String(next));
    panes[side].renderer?.setZoom(next);
    panes[side].layer.setZoom(next);
  }

  const stepPaneZoom = (side, dir) => setPaneZoom(side, (side === 'primary' ? state.get().primaryZoom : state.get().secondaryZoom) + dir * ZOOM_STEP);

  function navigateToTarget(docId, pageIndex, annotationId = null) {
    const side = paneSideForDoc(docId);
    if (!side) return;
    const page = Math.max(1, (pageIndex ?? 0) + 1);
    goPanePage(side, page);
    if (annotationId) {
      requestAnimationFrame(() => panes[side].layer.select(docId, annotationId));
    }
  }

  function allNotes(applyUiFilters = true) {
    const s = state.get();
    const list = [];
    for (const [side, docId] of [['primary', s.primaryDocId], ['secondary', s.secondaryDocId]]) {
      const doc = docById(docId);
      if (!doc || !researchRepo.has(docId)) continue;
      for (const note of researchRepo.list(docId)) {
        list.push({ ...note, docId, docName: doc.name, side });
      }
    }
    return applyUiFilters ? filterResearchNotes(list, { query: s.searchQuery, docScope: s.docScope, collectionFilter: s.collectionFilter }) : list;
  }

  function allCollections() {
    const s = state.get();
    const set = new Set();
    for (const docId of [s.primaryDocId, s.secondaryDocId]) {
      if (docId && researchRepo.has(docId)) {
        for (const c of researchRepo.listCollections(docId)) set.add(c);
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  function allAnnotations() {
    const s = state.get();
    const list = [];
    for (const [side, docId] of [['primary', s.primaryDocId], ['secondary', s.secondaryDocId]]) {
      const doc = docById(docId);
      if (!doc || !annotationRepo.has(docId)) continue;
      const linkedNotes = researchRepo.has(docId) ? new Map(researchRepo.list(docId).filter((n) => n.annotationId).map((n) => [n.annotationId, n.id])) : new Map();
      for (const ann of annotationRepo.list(docId)) {
        list.push({ ...ann, docId, docName: doc.name, side, linkedNoteId: linkedNotes.get(ann.id) ?? null });
      }
    }
    return list;
  }

  function stepReference(dir) {
    const notes = allNotes();
    if (!notes.length) { status('No research notes match the current filter.'); return; }
    const cur = state.get().selectedNote;
    const idx = cur ? notes.findIndex((n) => n.docId === cur.docId && n.id === cur.noteId) : -1;
    const next = notes[idx === -1 ? (dir > 0 ? 0 : notes.length - 1) : (idx + dir + notes.length) % notes.length];
    state.set({ selectedNote: { docId: next.docId, noteId: next.id } });
    navigateToTarget(next.docId, next.pageIndex, next.linkState === 'linked' ? next.annotationId : null);
  }

  function renderHeaderTools() {
    if (!headToolsEl) return;
    const s = state.get();
    const hasNotes = allNotes(false).length > 0;
    const toggleSideBtn = h('button', {
      class: 'rbtn rbtn--sm', type: 'button', title: s.sidebarOpen ? 'Hide notes sidebar' : 'Show notes sidebar',
      onclick: () => state.set({ sidebarOpen: !state.get().sidebarOpen }),
    }, icon(s.sidebarOpen ? 'panel-right-close' : 'panel-right', 'ic--sm'), h('span', {}, s.sidebarOpen ? 'Hide Notes' : 'Notes'));

    const exportBtn = h('button', {
      class: 'rbtn rbtn--sm', type: 'button', title: 'Export research synthesis as Markdown', disabled: !hasNotes,
      onclick: () => {
        const notes = allNotes(true);
        const parts = [s.collectionFilter && `Collection: ${s.collectionFilter}`, s.searchQuery && `Search: "${s.searchQuery}"`, s.docScope !== 'all' && `Pane: ${s.docScope}`].filter(Boolean);
        exportResearchSynthesis({
          primaryDoc: docById(s.primaryDocId),
          secondaryDoc: docById(s.secondaryDocId),
          notes,
          annotations: annotationRepo,
          filterLabel: parts.join(' · '),
        });
      },
    }, icon('file-output', 'ic--sm'), h('span', {}, 'Export…'));

    headToolsEl.replaceChildren(exportBtn, toggleSideBtn, wsBtn('Compare', 'columns-2', () => showWorkspace('compare'), 'Switch to the Compare workspace'));
  }

  function renderToolbar() {
    const s = state.get(), items = realDocs();
    const k = `${s.primaryDocId}|${s.secondaryDocId}|${s.syncScroll}|${items.map((d) => `${d.id}:${d.name}`).join(',')}`;
    if (k === toolbarKey) return;
    toolbarKey = k;

    const makeSelect = (side, selectedId) => {
      const selectedDoc = docById(selectedId);
      return h('select', {
        class: 'input cmp-select', 'aria-label': `${side === 'primary' ? 'Primary' : 'Secondary'} document`,
        title: selectedDoc?.name ?? 'Select PDF…',
        onchange: (e) => state.set(side === 'primary' ? { primaryDocId: e.target.value || null, primaryPage: 1 } : { secondaryDocId: e.target.value || null, secondaryPage: 1 }),
      }, h('button', {}, h('selectedcontent')), // author-supplied button: lets CSS ellipsize the chosen name
      h('option', { value: '' }, 'Select PDF…'), items.map((d) => h('option', { value: d.id, selected: d.id === selectedId, title: d.name }, d.name)));
    };

    toolbarEl.replaceChildren(
      h('div', { class: 'res-toolbar__group' },
        h('label', { class: 'cmp-field res-field' }, h('span', { class: 'res-badge res-badge--primary' }, '1'), makeSelect('primary', s.primaryDocId)),
        h('button', {
          class: 'icon-btn res-swap', type: 'button', title: 'Swap Primary and Secondary documents', disabled: !(s.primaryDocId && s.secondaryDocId),
          onclick: () => state.set({ primaryDocId: s.secondaryDocId, secondaryDocId: s.primaryDocId, primaryPage: s.secondaryPage, secondaryPage: s.primaryPage }),
        }, icon('arrow-left-right', 'ic--sm')),
        h('label', { class: 'cmp-field res-field' }, h('span', { class: 'res-badge res-badge--secondary' }, '2'), makeSelect('secondary', s.secondaryDocId))),
      h('div', { class: 'res-toolbar__group res-toolbar__group--right' },
        h('button', {
          class: `rbtn rbtn--sm${s.syncScroll ? ' is-active' : ''}`, type: 'button', 'aria-pressed': String(s.syncScroll),
          title: 'Synchronize page-relative scrolling between documents', onclick: () => state.set({ syncScroll: !state.get().syncScroll }),
        }, icon('link', 'ic--sm'), h('span', {}, 'Sync scroll')),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Open a PDF to pair', onclick: () => openFile() }, icon('folder-open', 'ic--sm'), h('span', {}, 'Open PDF…'))));
  }

  function buildPaneHeader(side, doc) {
    const s = state.get();
    const page = side === 'primary' ? s.primaryPage : s.secondaryPage;
    const zoom = side === 'primary' ? s.primaryZoom : s.secondaryZoom;
    const total = doc.pages || 1;
    const isActive = s.activePane === side;

    const pageInput = h('input', {
      class: 'input res-pane__page-input', type: 'number', min: 1, max: total, value: page,
      'aria-label': `${side === 'primary' ? 'Primary' : 'Secondary'} page number`,
      title: 'Jump to page (Enter)',
      onkeydown: (e) => {
        if (e.key === 'Enter') { goPanePage(side, pageInput.value); pageInput.blur(); }
        else if (e.key === 'Escape') { pageInput.value = String(page); pageInput.blur(); }
      },
      onchange: () => goPanePage(side, pageInput.value),
    });

    return h('div', { class: `wspane__head res-pane__head${isActive ? ' is-active' : ''}` },
      h('span', { class: 'res-pane__title', onclick: () => state.set({ activePane: side }) },
        h('span', { class: `res-badge res-badge--${side}` }, side === 'primary' ? '1' : '2'),
        h('span', { class: 'res-pane__name', title: doc.name }, doc.name)),
      h('div', { class: 'res-pane__nav' },
        h('button', { class: 'icon-btn', type: 'button', title: 'Previous page', disabled: page <= 1, onclick: () => goPanePage(side, page - 1) }, icon('chevron-left', 'ic--sm')),
        pageInput,
        h('span', { class: 'res-pane__total' }, `/ ${total}`),
        h('button', { class: 'icon-btn', type: 'button', title: 'Next page', disabled: page >= total, onclick: () => goPanePage(side, page + 1) }, icon('chevron-right', 'ic--sm')),
        h('span', { class: 'res-pane__sep', 'aria-hidden': 'true' }),
        h('button', { class: 'icon-btn', type: 'button', title: 'Zoom out', onclick: () => stepPaneZoom(side, -1) }, icon('minus', 'ic--sm')),
        h('button', { class: 'res-pane__zoom-btn', type: 'button', title: 'Reset zoom (75%)', onclick: () => setPaneZoom(side, DEFAULT_ZOOM) }, `${Math.round(zoom * 100)}%`),
        h('button', { class: 'icon-btn', type: 'button', title: 'Zoom in', onclick: () => stepPaneZoom(side, 1) }, icon('plus', 'ic--sm')),
        h('span', { class: 'res-pane__sep', 'aria-hidden': 'true' }),
        h('button', {
          class: 'rbtn rbtn--sm res-pane__note-btn', type: 'button', title: 'Add note on this page (captures selected text as quote)',
          onclick: () => openComposerFor(side),
        }, icon('notebook-pen', 'ic--sm'), h('span', {}, '+ Note'))));
  }

  function renderStage() {
    const s = state.get();
    const pDoc = docById(s.primaryDocId);
    const sDoc = docById(s.secondaryDocId);
    const items = realDocs();

    if (!pDoc || !sDoc || pDoc.id === sDoc.id) {
      releasePane('primary');
      releasePane('secondary');
      syncCtrl.detach();
      const chosen = items.length === 1 ? items : [pDoc, sDoc].filter((d, i, all) => d && all.indexOf(d) === i);
      const open = items.length < 2 ? () => openFile() : undefined; // with two or more open, the empty slot is filled from the toolbar
      stageEl.replaceChildren(pairEmpty({
        icon: 'book-open-text',
        title: items.length < 2 ? 'Pair two PDFs for Research' : 'Select two distinct PDF documents',
        text: items.length < 2
          ? 'Read sources side by side with synchronized scrolling, quote capture, and page-linked research notes.'
          : 'Choose different Primary and Secondary documents in the toolbar above, or open another PDF.',
        slots: [
          { badge: h('span', { class: 'res-badge res-badge--primary' }, '1'), role: 'Primary', doc: chosen[0] && shortName(chosen[0].name), hint: 'Open a PDF', onOpen: open },
          { badge: h('span', { class: 'res-badge res-badge--secondary' }, '2'), role: 'Secondary', doc: chosen[1] && shortName(chosen[1].name), hint: items.length < 2 ? (chosen[0] ? 'Open the second PDF' : 'Open a PDF') : 'Pick one in the toolbar', onOpen: open },
        ],
        action: { label: items.length === 1 ? 'Open second PDF…' : items.length ? 'Open another PDF…' : 'Open PDF…', run: () => openFile() },
      }));
      return;
    }

    const rebuildP = panes.primary.docId !== pDoc.id || !panes.primary.scroller?.isConnected;
    const rebuildS = panes.secondary.docId !== sDoc.id || !panes.secondary.scroller?.isConnected;
    if (!rebuildP && !rebuildS) {
      const sections = stageEl.querySelectorAll('.wspane');
      if (sections[0]) sections[0].classList.toggle('is-active', s.activePane === 'primary');
      if (sections[1]) sections[1].classList.toggle('is-active', s.activePane === 'secondary');
      const heads = stageEl.querySelectorAll('.res-pane__head');
      if (heads[0]) heads[0].replaceWith(buildPaneHeader('primary', pDoc));
      if (heads[1]) heads[1].replaceWith(buildPaneHeader('secondary', sDoc));
      return;
    }

    const pBody = h('div', { class: 'wspane__body res-pane__body', onpointerdown: () => { if (state.get().activePane !== 'primary') state.set({ activePane: 'primary' }); } });
    const sBody = h('div', { class: 'wspane__body res-pane__body', onpointerdown: () => { if (state.get().activePane !== 'secondary') state.set({ activePane: 'secondary' }); } });
    stageEl.replaceChildren(
      h('section', { class: `wspane${s.activePane === 'primary' ? ' is-active' : ''}`, 'aria-label': `Primary: ${pDoc.name}` }, buildPaneHeader('primary', pDoc), pBody),
      h('section', { class: `wspane${s.activePane === 'secondary' ? ' is-active' : ''}`, 'aria-label': `Secondary: ${sDoc.name}` }, buildPaneHeader('secondary', sDoc), sBody));
    mountPaneBody('primary', pDoc, pBody);
    mountPaneBody('secondary', sDoc, sBody);
  }

  function renderComposer() {
    const s = state.get();
    if (!s.composerOpen) return null;
    const targetSide = s.activePane;
    const targetDoc = docById(targetSide === 'primary' ? s.primaryDocId : s.secondaryDocId);
    const targetPage = targetSide === 'primary' ? s.primaryPage : s.secondaryPage;
    if (!targetDoc) return null;

    const cols = allCollections();
    const listId = 'res-col-suggestions';
    const colInput = h('input', { class: 'input res-form__col', type: 'text', list: listId, placeholder: 'Collection (e.g. Methodology, Claims)', value: s.collectionFilter });
    const quoteInput = h('textarea', { class: 'input res-form__quote', rows: 2, placeholder: 'Optional quote (or select text in PDF before clicking + Note)…', value: s.composerQuote });
    const textInput = h('textarea', { class: 'input res-form__text', rows: 3, placeholder: `Write synthesis note for ${shortName(targetDoc.name)} · p. ${targetPage}…` });

    const save = () => {
      const text = textInput.value.trim();
      const quote = quoteInput.value.trim();
      if (!text && !quote) return;
      const collection = colInput.value.trim() || undefined;
      const note = researchRepo.add(targetDoc.id, {
        pageIndex: targetPage - 1,
        text: text || quote,
        ...(quote ? { quote } : {}),
        ...(collection ? { collection } : {}),
      });
      state.set({ composerOpen: false, composerQuote: '', selectedNote: { docId: targetDoc.id, noteId: note.id } });
    };

    textInput.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(); }
      else if (e.key === 'Escape') { e.preventDefault(); state.set({ composerOpen: false, composerQuote: '' }); }
    });

    requestAnimationFrame(() => textInput.focus());

    return h('div', { class: 'res-form' },
      h('div', { class: 'res-form__head' },
        h('div', { class: 'res-form__target' },
          h('span', { class: `res-badge res-badge--${targetSide}` }, targetSide === 'primary' ? '1' : '2'),
          h('span', { class: 'res-form__doc', title: targetDoc.name }, `${shortName(targetDoc.name)} · p. ${targetPage}`)),
        h('div', { class: 'res-form__switch' },
          ['primary', 'secondary'].map((side) => h('button', {
            class: `rbtn rbtn--sm${targetSide === side ? ' is-active' : ''}`, type: 'button',
            title: `Target ${side === 'primary' ? 'Primary (1)' : 'Secondary (2)'}`,
            onclick: () => state.set({ activePane: side }),
          }, side === 'primary' ? 'Doc 1' : 'Doc 2')))),
      h('datalist', { id: listId }, cols.map((c) => h('option', { value: c }))),
      colInput,
      quoteInput,
      textInput,
      h('div', { class: 'res-form__actions' },
        h('span', { class: 'res-form__hint' }, 'Ctrl+Enter to save'),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', onclick: () => state.set({ composerOpen: false, composerQuote: '' }) }, 'Cancel'),
        h('button', { class: 'rbtn rbtn--sm rbtn--primary', type: 'button', title: 'Save note (Ctrl+Enter)', onclick: save }, 'Save note')));
  }

  function renderNoteCard(n, s) {
    const noteKey = `${n.docId}:${n.id}`;
    const active = s.selectedNote?.docId === n.docId && s.selectedNote?.noteId === n.id;
    const isEditing = s.editingNoteId === noteKey;
    const isConfirmingDelete = s.confirmDeleteId === noteKey;

    if (isEditing) {
      const colEdit = h('input', { class: 'input res-form__col', type: 'text', placeholder: 'Collection (optional)', value: n.collection ?? '' });
      const quoteEdit = h('textarea', { class: 'input res-form__quote', rows: 2, placeholder: 'Quote (optional)', value: n.quote ?? '' });
      const textEdit = h('textarea', { class: 'input res-form__text', rows: 3, value: n.text ?? '' });
      const commit = () => {
        const text = textEdit.value.trim();
        const quote = quoteEdit.value.trim();
        if (!text && !quote) return;
        researchRepo.update(n.docId, n.id, {
          text: text || quote,
          quote: quote || null,
          collection: colEdit.value.trim() || null,
        });
        state.set({ editingNoteId: null });
      };
      textEdit.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); state.set({ editingNoteId: null }); }
      });
      requestAnimationFrame(() => textEdit.focus());

      return h('li', { class: 'res-note-item is-editing' },
        h('div', { class: 'res-form res-form--inline' },
          h('div', { class: 'res-form__target' },
            h('span', { class: `res-badge res-badge--${n.side}` }, n.side === 'primary' ? '1' : '2'),
            h('span', { class: 'res-form__doc' }, `${shortName(n.docName)} · p. ${n.pageIndex + 1}`)),
          colEdit,
          quoteEdit,
          textEdit,
          h('div', { class: 'res-form__actions' },
            h('button', { class: 'rbtn rbtn--sm', type: 'button', onclick: () => state.set({ editingNoteId: null }) }, 'Cancel'),
            h('button', { class: 'rbtn rbtn--sm rbtn--primary', type: 'button', onclick: commit }, 'Save'))));
    }

    const goTo = () => {
      state.set({ selectedNote: { docId: n.docId, noteId: n.id }, confirmDeleteId: null });
      navigateToTarget(n.docId, n.pageIndex, n.linkState === 'linked' ? n.annotationId : null);
    };

    return h('li', { class: `res-note-item${active ? ' is-selected' : ''}` },
      h('div', { class: 'res-note__head' },
        h('button', { class: 'res-note__ref', type: 'button', title: 'Jump to page', onclick: goTo },
          h('span', { class: `res-badge res-badge--${n.side}` }, n.side === 'primary' ? '1' : '2'),
          h('span', { class: 'res-note__docname', title: n.docName }, shortName(n.docName)),
          h('span', { class: 'res-note__page' }, `p. ${n.pageIndex + 1}`)),
        n.collection && h('button', {
          class: 'res-tag', type: 'button', title: `Filter by "${n.collection}"`,
          onclick: () => state.set({ collectionFilter: s.collectionFilter === n.collection ? '' : n.collection }),
        }, n.collection),
        n.linkState === 'linked' && h('span', { class: 'res-note__linked', title: 'Linked to highlight' }, icon('highlighter', 'ic--sm')),
        n.linkState === 'broken' && h('span', { class: 'res-note__broken', title: 'Linked annotation was deleted' }, 'Unlinked')),
      n.quote && h('blockquote', { class: 'res-note__quote', onclick: goTo }, `“${n.quote}”`),
      h('div', { class: 'res-note__body', onclick: goTo }, n.text),
      h('div', { class: 'res-note__actions' },
        n.linkState === 'broken' && h('button', { class: 'alist__btn', type: 'button', title: 'Remove the link to the deleted highlight', onclick: () => researchRepo.unlinkAnnotation(n.docId, n.id) }, 'Clear link'),
        h('button', {
          class: 'alist__btn', type: 'button', title: 'Copy note & quote',
          onclick: () => {
            const payload = [n.quote ? `> "${n.quote}"` : '', n.text, `— ${n.docName}, p. ${n.pageIndex + 1}`].filter(Boolean).join('\n');
            navigator.clipboard?.writeText(payload).then(() => status('Copied note to clipboard')).catch(() => {});
          },
        }, icon('copy', 'ic--sm')),
        h('button', {
          class: 'alist__btn', type: 'button', title: 'Edit note',
          onclick: () => state.set({ editingNoteId: noteKey, confirmDeleteId: null }),
        }, icon('pencil', 'ic--sm')),
        isConfirmingDelete
          ? [
            h('button', { class: 'alist__btn res-btn--danger', type: 'button', onclick: () => { researchRepo.remove(n.docId, n.id); state.set({ confirmDeleteId: null }); } }, 'Confirm'),
            h('button', { class: 'alist__btn', type: 'button', onclick: () => state.set({ confirmDeleteId: null }) }, 'Cancel'),
          ]
          : h('button', { class: 'alist__btn', type: 'button', title: 'Delete note', onclick: () => state.set({ confirmDeleteId: noteKey }) }, icon('trash-2', 'ic--sm'))));
  }

  function renderNotesTab() {
    const s = state.get();
    const all = allNotes(false);
    const notes = allNotes(true);
    const cols = allCollections();
    const canAdd = Boolean(docById(s.primaryDocId) && docById(s.secondaryDocId));

    const searchInput = h('input', {
      class: 'input res-search__input', type: 'search', placeholder: 'Search notes, quotes, collections…',
      value: s.searchQuery, 'aria-label': 'Search research notes',
      oninput: (e) => state.set({ searchQuery: e.target.value }),
    });

    const searchBar = h('div', { class: 'res-search' },
      h('div', { class: 'res-search__box' },
        icon('search', 'ic--sm'),
        searchInput,
        s.searchQuery && h('button', { class: 'icon-btn res-search__clear', type: 'button', title: 'Clear search', onclick: () => state.set({ searchQuery: '' }) }, icon('x', 'ic--sm'))));

    const controls = h('div', { class: 'res-side__bar' },
      h('select', {
        class: 'input cmp-select--sm', 'aria-label': 'Filter by collection',
        title: s.collectionFilter || 'All collections',
        onchange: (e) => state.set({ collectionFilter: e.target.value }),
      }, h('option', { value: '' }, 'All collections'), cols.map((c) => h('option', { value: c, selected: c === s.collectionFilter, title: c }, c))),
      h('div', { class: 'res-seg', role: 'group', 'aria-label': 'Document scope' },
        [['all', 'All', 'Notes from both documents'], ['primary', '1', 'Notes from the Primary document only'], ['secondary', '2', 'Notes from the Secondary document only']].map(([val, lbl, tip]) => h('button', {
          class: `rbtn rbtn--sm${s.docScope === val ? ' is-active' : ''}`, type: 'button', title: tip,
          onclick: () => state.set({ docScope: val }),
        }, lbl))),
      h('button', {
        class: `icon-btn${s.groupBy === 'collection' ? ' is-active' : ''}`, type: 'button',
        title: s.groupBy === 'collection' ? 'Grouped by collection (click for page order)' : 'Ordered by page (click to group by collection)',
        'aria-pressed': String(s.groupBy === 'collection'),
        onclick: () => state.set({ groupBy: s.groupBy === 'page' ? 'collection' : 'page' }),
      }, icon('list-filter', 'ic--sm')));

    const statsBar = h('div', { class: 'res-stats' },
      h('span', {}, `${notes.length}${notes.length !== all.length ? ` of ${all.length}` : ''} note${notes.length === 1 ? '' : 's'}${cols.length ? ` · ${cols.length} collection${cols.length === 1 ? '' : 's'}` : ''}`),
      h('div', { class: 'res-stats__nav' },
        h('button', { class: 'icon-btn', type: 'button', title: 'Previous note', disabled: !notes.length, onclick: () => stepReference(-1) }, icon('chevron-left', 'ic--sm')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Next note', disabled: !notes.length, onclick: () => stepReference(1) }, icon('chevron-right', 'ic--sm')),
        h('button', { class: 'rbtn rbtn--sm rbtn--primary', type: 'button', title: 'New note on the active document’s current page', disabled: !canAdd, onclick: () => openComposerFor(s.activePane) }, icon('plus', 'ic--sm'), h('span', {}, 'Note'))));

    let listEl;
    if (!notes.length) {
      listEl = h('p', { class: 'panel__empty' },
        all.length ? 'No notes match your current search or filters.' : canAdd ? 'No research notes yet. Select text in a PDF or click + Note.' : 'Open two PDFs to view and create research notes.');
    } else if (s.groupBy === 'collection') {
      const groups = groupResearchNotes(notes);
      listEl = h('div', { class: 'res-groups' }, groups.map((g) => h('section', { class: 'res-group' },
        h('div', { class: 'res-group__head' }, h('span', {}, g.collection), h('span', { class: 'res-group__count' }, String(g.notes.length))),
        h('ul', { class: 'list' }, g.notes.map((n) => renderNoteCard(n, s))))));
    } else {
      listEl = h('ul', { class: 'list' }, notes.map((n) => renderNoteCard(n, s)));
    }

    return [searchBar, controls, statsBar, renderComposer(), listEl].filter(Boolean);
  }

  function renderAnnotationsTab() {
    const s = state.get();
    const rawAnns = allAnnotations();
    const anns = rawAnns.filter((a) => {
      if (s.annFilter === 'uncollected') return a.type === 'highlight' && !a.linkedNoteId;
      if (s.annFilter === 'highlights') return a.type === 'highlight';
      return true;
    });

    const collectAll = (side) => {
      const docId = side === 'primary' ? s.primaryDocId : s.secondaryDocId;
      if (!docId || !researchRepo.has(docId)) return;
      const added = researchRepo.collectHighlights(docId, { collection: s.collectionFilter || 'Highlights' });
      status(added.length ? `Collected ${added.length} highlight${added.length === 1 ? '' : 's'}.` : 'No unlinked highlights to collect.');
      if (added.length) state.set({ sidebarTab: 'notes' });
    };

    const filterBar = h('div', { class: 'res-side__bar' },
      h('div', { class: 'res-seg', role: 'group', 'aria-label': 'Filter annotations' },
        [['all', 'All', 'All highlights and annotations'], ['uncollected', 'Uncollected', 'Highlights not yet collected into notes'], ['highlights', 'Highlights', 'Highlights only']].map(([val, lbl, tip]) => h('button', {
          class: `rbtn rbtn--sm${s.annFilter === val ? ' is-active' : ''}`, type: 'button', title: tip,
          onclick: () => state.set({ annFilter: val }),
        }, lbl))));

    const bar = h('div', { class: 'res-side__bar' },
      h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Turn all unlinked highlights in Doc 1 into notes', disabled: !s.primaryDocId, onclick: () => collectAll('primary') }, 'Collect Doc 1'),
      h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Turn all unlinked highlights in Doc 2 into notes', disabled: !s.secondaryDocId, onclick: () => collectAll('secondary') }, 'Collect Doc 2'));

    const listEl = anns.length
      ? h('ul', { class: 'list' }, anns.map((a) => {
        const active = s.selectedAnn?.docId === a.docId && s.selectedAnn?.id === a.id;
        return h('li', { class: `alist__item${active ? ' is-selected' : ''}` },
          h('button', {
            class: 'list__row list__row--btn', type: 'button',
            onclick: () => { state.set({ selectedAnn: { docId: a.docId, id: a.id } }); navigateToTarget(a.docId, a.pageIndex, a.id); },
          },
          h('span', { class: 'list__main' },
            h('span', { class: 'note__ref res-note__doc' }, h('span', { class: `res-badge res-badge--${a.side}` }, a.side === 'primary' ? '1' : '2'), h('span', {}, `${shortName(a.docName)} · p. ${a.pageIndex + 1} · ${a.type}`)),
            h('span', { class: 'list__text' }, a.quote || a.text || '(No text)'))),
          a.linkedNoteId
            ? h('button', {
              class: 'alist__btn res-btn--collected', type: 'button', title: 'View linked Research note',
              onclick: () => state.set({ sidebarTab: 'notes', selectedNote: { docId: a.docId, noteId: a.linkedNoteId } }),
            }, icon('check', 'ic--sm'), 'Note')
            : a.type === 'highlight' && h('button', {
              class: 'alist__btn', type: 'button', title: 'Collect highlight into Research notes',
              onclick: () => { if (!researchRepo.has(a.docId)) return; const note = researchRepo.collectHighlight(a.docId, a, { collection: s.collectionFilter || 'Highlights' }); state.set({ sidebarTab: 'notes', selectedNote: { docId: a.docId, noteId: note.id } }); },
            }, '+ Note'));
      }))
      : h('p', { class: 'panel__empty' }, rawAnns.length ? 'No items match this filter.' : 'No highlights or annotations in the selected documents.');

    return [filterBar, bar, listEl];
  }

  function renderSidebar(force = false) {
    const s = state.get();
    sideEl.hidden = !s.sidebarOpen;
    if (resizerEl) resizerEl.hidden = !s.sidebarOpen;
    sideEl.style.width = `${s.sidebarWidth}px`;
    if (!s.sidebarOpen) return;

    const targetPage = s.composerOpen ? (s.activePane === 'primary' ? s.primaryPage : s.secondaryPage) : 0;
    const k = `${s.primaryDocId}|${s.secondaryDocId}|${s.sidebarTab}|${s.collectionFilter}|${s.searchQuery}|${s.docScope}|${s.groupBy}|${s.annFilter}|${s.composerOpen}|${s.composerQuote}|${s.editingNoteId}|${s.confirmDeleteId}|${s.activePane}|${targetPage}|${s.selectedNote?.docId}:${s.selectedNote?.noteId}|${s.selectedAnn?.docId}:${s.selectedAnn?.id}`;
    if (!force && k === sidebarKey) return;
    sidebarKey = k;

    const tabs = h('div', { class: 'res-tabs', role: 'tablist' },
      [['notes', 'Notes'], ['annotations', 'Highlights & Annots']].map(([id, label]) => h('button', {
        class: `rbtn rbtn--sm${s.sidebarTab === id ? ' is-active' : ''}`, type: 'button', role: 'tab',
        'aria-selected': String(s.sidebarTab === id),
        onclick: () => state.set({ sidebarTab: id }),
      }, label)));

    const activeEl = document.activeElement;
    const keepSearchFocus = activeEl?.classList?.contains('res-search__input');
    const selStart = keepSearchFocus ? activeEl.selectionStart : null;
    const selEnd = keepSearchFocus ? activeEl.selectionEnd : null;

    const content = s.sidebarTab === 'notes' ? renderNotesTab() : renderAnnotationsTab();
    sideEl.replaceChildren(tabs, ...content);

    if (keepSearchFocus) {
      const nextInput = sideEl.querySelector('.res-search__input');
      if (nextInput) {
        nextInput.focus();
        if (selStart != null && selEnd != null) nextInput.setSelectionRange(selStart, selEnd);
      }
    }
  }

  function bindResizer() {
    resizerEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      resizerEl.setPointerCapture(e.pointerId);
      resizerEl.classList.add('is-dragging');
      document.body.classList.add('is-resizing');
      const startX = e.clientX;
      const startW = state.get().sidebarWidth;
      const move = (ev) => state.set({ sidebarWidth: Math.round(clamp(startW + (startX - ev.clientX), SIDE_MIN, SIDE_MAX)) });
      const stop = () => {
        resizerEl.classList.remove('is-dragging');
        document.body.classList.remove('is-resizing');
        resizerEl.removeEventListener('pointermove', move);
        resizerEl.removeEventListener('pointerup', stop);
        resizerEl.removeEventListener('pointercancel', stop);
      };
      resizerEl.addEventListener('pointermove', move);
      resizerEl.addEventListener('pointerup', stop);
      resizerEl.addEventListener('pointercancel', stop);
    });

    resizerEl.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 48 : 16;
      if (e.key === 'ArrowLeft') state.set({ sidebarWidth: clamp(state.get().sidebarWidth + step, SIDE_MIN, SIDE_MAX) });
      else if (e.key === 'ArrowRight') state.set({ sidebarWidth: clamp(state.get().sidebarWidth - step, SIDE_MIN, SIDE_MAX) });
      else return;
      e.preventDefault();
    });
  }

  function renderAll() {
    if (!active) { dirty = true; return; }
    dirty = false;
    renderHeaderTools();
    renderToolbar();
    renderStage();
    renderSidebar();
  }

  return {
    repo: researchRepo,
    stepReference,
    setActive(next) {
      const want = Boolean(next);
      if (want === active) return;
      active = want;
      panes.primary.renderer?.setActive(active);
      panes.secondary.renderer?.setActive(active);
      if (active && dirty) { autoPickDocs(); renderAll(); }
    },
    async openComposer(side) {
      await showWorkspace('research'); // the note field takes focus, so the view must be drawn
      openComposerFor(side);
    },
    flushAll() {
      const s = state.get();
      if (s.primaryDocId) researchRepo.flush(s.primaryDocId).catch(() => {});
      if (s.secondaryDocId) researchRepo.flush(s.secondaryDocId).catch(() => {});
    },
    mount() {
      const head = wsHead('Research');
      headToolsEl = head.querySelector('.wshead__tools');
      toolbarEl = h('div', { class: 'cmp-toolbar res-toolbar' });
      stageEl = h('div', { class: 'wspanes' });
      resizerEl = h('div', { class: 'resizer res-resizer', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize notes sidebar', tabindex: 0 });
      sideEl = h('aside', { class: 'wsside res-side', 'aria-label': 'Research notes and annotations' });
      const body = h('div', { class: 'cmp-root' }, toolbarEl, h('div', { class: 'wsbody wsbody--row' }, stageEl, resizerEl, sideEl));

      bindResizer();
      state.subscribe(renderAll);
      docs.subscribe(() => { if (!active) { dirty = true; return; } autoPickDocs(); renderAll(); });
      bus.on('annotations:changed', (e) => {
        researchRepo.handleAnnotationsChanged(e);
        if (paneSideForDoc(e?.docId)) { renderHeaderTools(); renderSidebar(true); }
      });
      bus.on('research:changed', (e) => {
        if (paneSideForDoc(e?.docId)) { renderHeaderTools(); renderSidebar(true); }
      });
      bus.on('doc:closed', (id) => {
        if (panes.primary.docId === id) releasePane('primary');
        if (panes.secondary.docId === id) releasePane('secondary');
        researchRepo.unload(id).catch((err) => console.error('[research] could not save on close', err));
      });
      onBeforeClose((id) => researchRepo.flush(id).then(() => true));

      return { head, body };
    },
  };
}
