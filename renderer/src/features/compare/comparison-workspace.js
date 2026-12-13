// Functional two-document PDF Comparison workspace: document selection, side-by-side & overlay views,
// pair-position synchronized scrolling, manual page-pair alignment, async cancellable text/visual diffing,
// region/difference navigation, and summary reporting. Never mutates Reader tab state.
import { clamp, h } from '../../core/dom.js';
import { createStore } from '../../core/store.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { icon } from '../../ui/icons.js';
import { pairEmpty } from '../../ui/pair-empty.js';
import { docs, openFile } from '../../app/docs.js';
import { showWorkspace, wsBtn, wsHead } from '../../app/workspace.js';
import {
  alignmentStats, buildIndexAlignment, findPairIndex, formatPairLabel,
  insertGap, removeGap, resetAlignment, toComparePairs,
} from './alignment-model.js';
import { exportComparisonMarkdown } from './markdown-report.js';
import { compareDocuments } from './text-comparison.js';
import { compareDocumentsVisual, SENSITIVITY_PRESETS } from './visual-comparison.js';

const DEFAULT_ZOOM = 0.65;
const SIDE_MIN = 260;
const SIDE_MAX = 520;
const SIDE_DEFAULT = 340;
const NO_OCR_SHORT = 'No OCR in 1.0.0: scanned/image-only pages have no text diffs.';
const shortName = (name = '') => name.replace(/\.pdf$/i, '');

export function filterDiffRecords(records, { filter = 'all', query = '' } = {}) {
  const byKind = filter === 'all' ? records : records.filter((r) => r.scope === filter || (filter === 'visual' && r.kind === 'visual') || (filter === 'text' && r.kind === 'text'));
  const q = query.trim().toLowerCase();
  if (!q) return byKind;
  return byKind.filter((r) => [r.label, r.oldText, r.newText, r.oldPage && `p.${r.oldPage}`, r.newPage && `p.${r.newPage}`]
    .some((v) => v && String(v).toLowerCase().includes(q)));
}

function renderMaskToCanvas(canvas, pageResult) {
  if (!canvas || !pageResult?.mask || !(pageResult.width > 0 && pageResult.height > 0)) return;
  canvas.width = pageResult.width;
  canvas.height = pageResult.height;
  const bytes = pageResult.mask instanceof Uint8ClampedArray ? pageResult.mask : new Uint8ClampedArray(pageResult.mask);
  if (bytes.length === pageResult.width * pageResult.height * 4) {
    canvas.getContext('2d').putImageData(new ImageData(bytes, pageResult.width, pageResult.height), 0, 0);
  }
}

function buildRegionLayer(vpResult, selectedRec) {
  if (!vpResult?.regions?.length) return null;
  return h('div', { class: 'cmp-regions' }, vpResult.regions.map((reg, idx) => {
    const isCur = Boolean(selectedRec?.scope === 'visual' && selectedRec.oldPage === vpResult.oldPage && selectedRec.newPage === vpResult.newPage && selectedRec.region?.x === reg.x && selectedRec.region?.y === reg.y);
    const box = h('div', { class: `cmp-region${isCur ? ' is-current' : ''}`, title: `Diff region ${idx + 1} (${reg.pixelCount} px)` });
    box.style.left = `${reg.nx * 100}%`;
    box.style.top = `${reg.ny * 100}%`;
    box.style.width = `${reg.nw * 100}%`;
    box.style.height = `${reg.nh * 100}%`;
    return box;
  }));
}

export function createComparisonWorkspace() {
  const state = createStore({
    oldDocId: null, newDocId: null, method: 'both', sensitivity: 'standard', includeAA: false,
    viewMode: 'side-by-side', overlayMode: 'diff', syncScroll: true, zoom: DEFAULT_ZOOM,
    sidebarOpen: true, sidebarWidth: SIDE_DEFAULT,
    pairs: [], activePair: 0, status: 'idle', progress: '', error: null,
    result: null, filter: 'all', searchQuery: '', selectedDiffId: null,
  });

  let rootEl, headToolsEl, headMeta, toolbarEl, alignBarEl, stageEl, resizerEl, sideEl, oldPaneBody, newPaneBody, overlayBody;
  let abortCtrl = null, runSeq = 0, syncLock = 0, renderSeq = 0, observers = [];
  let side = null, listKey = [];

  const realDocs = () => docs.get().items.filter((d) => !d.sample);
  const docById = (id) => docs.get().items.find((d) => d.id === id && !d.sample) ?? null;
  const allRecords = (s = state.get()) => !s.result ? [] : s.method === 'text' ? s.result.textRecords : s.method === 'visual' ? s.result.visualRecords : [...s.result.visualRecords, ...s.result.textRecords];
  const visibleRecords = (s = state.get()) => filterDiffRecords(allRecords(s), { filter: s.filter, query: s.searchQuery });
  const disconnectObservers = () => { observers.forEach((o) => o.disconnect()); observers = []; };

  function cancelComparison() {
    if (abortCtrl) { abortCtrl.abort(); abortCtrl = null; }
    if (state.get().status === 'running') state.set({ status: 'cancelled', progress: 'Comparison cancelled.' });
  }

  function syncPairAlignmentFromDocs(oldId, newId) {
    const oldD = docById(oldId), newD = docById(newId);
    state.set(!oldD || !newD || oldD.id === newD.id ? { pairs: [], activePair: 0 } : { pairs: buildIndexAlignment(oldD.pages || 1, newD.pages || 1), activePair: 0 });
  }

  async function ensureRealAlignment(oldId, newId) {
    const [oldPdf, newPdf] = await Promise.all([loadPdf(oldId), loadPdf(newId)]);
    const s = state.get();
    if (s.pairs.length > 0) return s.pairs;
    const pairs = buildIndexAlignment(oldPdf.numPages, newPdf.numPages);
    state.set({ pairs, activePair: 0 });
    return pairs;
  }

  async function runComparison() {
    const s0 = state.get();
    const oldD = docById(s0.oldDocId), newD = docById(s0.newDocId);
    if (!oldD || !newD || oldD.id === newD.id) return;

    cancelComparison();
    const myRun = ++runSeq;
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    state.set({ status: 'running', progress: 'Loading documents…', error: null });

    try {
      const pairs = await ensureRealAlignment(oldD.id, newD.id);
      if (ctrl.signal.aborted || myRun !== runSeq) return;
      const comparePairs = toComparePairs(pairs);
      const { method, sensitivity, includeAA } = state.get();
      let textRes = null, visualRes = null;

      if (method === 'both' || method === 'text') {
        state.set({ progress: 'Extracting & comparing text…' });
        textRes = await compareDocuments({
          oldDoc: oldD, newDoc: newD, pairs: comparePairs, signal: ctrl.signal,
          onProgress: (p) => { if (myRun === runSeq) state.set({ progress: p.stage === 'extract' ? `Extracting text (${p.page}/${p.totalPages})…` : 'Computing text differences…' }); },
        });
      }
      if (ctrl.signal.aborted || myRun !== runSeq) return;

      if (method === 'both' || method === 'visual') {
        state.set({ progress: 'Starting visual comparison…' });
        visualRes = await compareDocumentsVisual({
          oldDoc: oldD, newDoc: newD, pairs: comparePairs, options: { sensitivity, includeAA, includeMask: true }, signal: ctrl.signal,
          onProgress: (p) => { if (myRun === runSeq) state.set({ progress: `${p.stage === 'render' ? 'Rendering' : 'Diffing'} page pair ${p.page}/${p.totalPages}…` }); },
        });
      }
      if (ctrl.signal.aborted || myRun !== runSeq) return;

      const textRecords = (textRes?.records ?? []).map((r, i) => ({ ...r, uid: `text:${i}`, kind: r.scope === 'page' ? 'page' : 'text' }));
      const visualRecords = (visualRes?.records ?? []).map((r, i) => ({ ...r, uid: `visual:${i}`, kind: r.scope === 'page' ? 'page' : 'visual' }));
      const visualPages = new Map((visualRes?.pages ?? []).map((vp) => [`${vp.oldPage}:${vp.newPage}`, vp]));
      const limitations = [...new Set([...(textRes?.limitations ?? []), ...(visualRes?.limitations ?? [])])];
      if (method === 'visual') limitations.unshift('Text comparison skipped (Visual mode selected).');
      if (method === 'text') limitations.unshift('Visual comparison skipped (Text mode selected).');

      const all = method === 'text' ? textRecords : method === 'visual' ? visualRecords : [...visualRecords, ...textRecords];
      abortCtrl = null;
      state.set({
        status: 'ready', progress: '', error: null, selectedDiffId: all[0]?.uid ?? null, sidebarOpen: true,
        result: { textSummary: textRes?.summary ?? null, visualSummary: visualRes?.summary ?? null, textRecords, visualRecords, visualPages, limitations, completedAt: Date.now() },
      });
      if (all[0]) focusDiffRecord(all[0]);
    } catch (err) {
      if (err?.name === 'AbortError' || ctrl.signal.aborted || myRun !== runSeq) return;
      abortCtrl = null;
      state.set({ status: 'error', progress: '', error: err?.message || 'Comparison failed.' });
    }
  }

  function focusDiffRecord(rec) {
    if (!rec) return;
    const pairIdx = findPairIndex(state.get().pairs, { oldPage: rec.oldPage, newPage: rec.newPage });
    state.set({ selectedDiffId: rec.uid, ...(pairIdx >= 0 ? { activePair: pairIdx } : {}) });
    if (pairIdx < 0) return;
    const scrollTarget = (box) => {
      const slot = box?.querySelector(`.cmp-slot[data-pair="${pairIdx}"]`);
      if (slot) (slot.querySelector('.cmp-region.is-current') ?? slot).scrollIntoView({ block: 'nearest' });
    };
    requestAnimationFrame(() => {
      syncLock++;
      scrollTarget(oldPaneBody); scrollTarget(newPaneBody); scrollTarget(overlayBody);
      setTimeout(() => { syncLock = Math.max(0, syncLock - 1); }, 60);
    });
  }

  async function stepDiff(dir) {
    await showWorkspace('compare'); // scrolling to a record needs the view drawn
    const list = visibleRecords();
    if (!list.length) return;
    const idx = Math.max(0, list.findIndex((r) => r.uid === state.get().selectedDiffId));
    focusDiffRecord(list[(idx + dir + list.length) % list.length]);
  }

  function configureCompare(opts = {}) {
    const items = realDocs();
    const byName = (name) => items.find((d) => d.name === name)?.id ?? null;
    const oldDocId = byName(opts.a) ?? state.get().oldDocId;
    const newDocId = byName(opts.b) ?? state.get().newDocId;
    const method = ['both', 'visual', 'text'].includes(opts.method) ? opts.method : 'both';
    const sensVal = Number(opts.sens);
    const sensitivity = Number.isFinite(sensVal) ? (sensVal < 34 ? 'strict' : sensVal > 66 ? 'relaxed' : 'standard') : 'standard';
    state.set({ oldDocId, newDocId, method, sensitivity });
    if (oldDocId && newDocId && oldDocId !== newDocId) { syncPairAlignmentFromDocs(oldDocId, newDocId); runComparison(); }
  }

  function attachScrollSync(src, dst) {
    if (!src || !dst) return;
    const slots = [...src.querySelectorAll('.cmp-slot')];
    const dstByPair = new Map([...dst.querySelectorAll('.cmp-slot')].map((el) => [el.dataset.pair, el]));
    if (!slots.length) return;
    let raf = 0;
    src.addEventListener('scroll', () => {
      if (syncLock > 0 || !state.get().syncScroll || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (syncLock > 0 || !state.get().syncScroll) return;
        const top = src.scrollTop;
        let lo = 0, hi = slots.length - 1, idx = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (slots[mid].offsetTop <= top + 24) { idx = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
        const slotA = slots[idx], slotB = dstByPair.get(slotA.dataset.pair);
        if (!slotB) return;
        syncLock++;
        dst.scrollTop = slotB.offsetTop + clamp((top - slotA.offsetTop) / Math.max(1, slotA.offsetHeight), 0, 1) * slotB.offsetHeight;
        if (state.get().activePair !== idx) state.set({ activePair: idx });
        requestAnimationFrame(() => { syncLock = Math.max(0, syncLock - 1); });
      });
    }, { passive: true });
  }

  async function renderSinglePage(el, docId, pageNum, myRender) {
    let page = null;
    try {
      const pdf = await loadPdf(docId);
      if (myRender !== renderSeq || !el.isConnected) return;
      page = await pdf.getPage(pageNum);
      if (myRender !== renderSeq || !el.isConnected) return;
      const vp1 = page.getViewport({ scale: 1 });
      el.style.setProperty('--pw', `${vp1.width}px`);
      el.style.setProperty('--ph', `${vp1.height}px`);
      const vp = page.getViewport({ scale: Math.min(state.get().zoom * (window.devicePixelRatio || 1), 2.5) });
      const canvas = h('canvas', { class: 'page__canvas' });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      await page.render({ canvas, viewport: vp }).promise;
      if (myRender !== renderSeq || !el.isConnected) { canvas.width = canvas.height = 0; return; }
      const prev = el.querySelector('.page__canvas');
      if (prev) prev.replaceWith(canvas); else el.prepend(canvas);
    } catch { el.dataset.state = 'error'; } finally { page?.cleanup(); }
  }

  function observePdfPages(scroller, docId, myRender) {
    if (!scroller || !docId) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const pageNum = Number(e.target.dataset.page);
        if (e.isIntersecting && pageNum && e.target.dataset.rendered !== '1') {
          e.target.dataset.rendered = '1';
          renderSinglePage(e.target, docId, pageNum, myRender);
        }
      }
    }, { root: scroller, rootMargin: '80% 0px' });
    for (const el of scroller.querySelectorAll('.cmp-page[data-page]')) io.observe(el);
    observers.push(io);
  }

  function buildPageSlot(pair, pairIdx, side, s, selectedRec) {
    const pageNum = side === 'old' ? pair.oldPage : pair.newPage;
    if (pageNum == null) {
      return h('div', { class: 'cmp-slot cmp-slot--empty', dataset: { pair: pairIdx } },
        h('div', { class: 'cmp-placeholder' }, icon('file-warning', 'ic--sm'),
          h('span', {}, side === 'old' ? 'Unaligned · Added in Revised' : 'Unaligned · Removed from Revised'),
          h('button', { class: 'rbtn rbtn--sm', type: 'button', onclick: () => state.set({ pairs: removeGap(state.get().pairs, pairIdx) }) }, 'Remove gap')));
    }
    const vpResult = s.result?.visualPages?.get(`${pair.oldPage}:${pair.newPage}`) ?? null;
    const isCur = selectedRec && ((side === 'old' && selectedRec.oldPage === pageNum) || (side === 'new' && selectedRec.newPage === pageNum));
    const badges = [
      vpResult?.sizeMismatch && h('span', { class: 'cmp-badge cmp-badge--mismatch', title: 'Page dimensions differ; padded top-left on white' }, 'Size mismatch'),
      vpResult?.rotationMismatch && h('span', { class: 'cmp-badge cmp-badge--mismatch', title: 'Page /Rotate differs' }, 'Rotated'),
    ].filter(Boolean);
    return h('div', { class: 'cmp-slot', dataset: { pair: pairIdx } },
      h('article', { class: `page page--pdf cmp-page${isCur ? ' is-current' : ''}`, dataset: { page: pageNum }, 'aria-label': `${side === 'old' ? 'Original' : 'Revised'} Page ${pageNum}` },
        h('div', { class: 'cmp-page__tag' }, `p.${pageNum}`, badges),
        buildRegionLayer(vpResult, selectedRec)));
  }

  function renderStage(s) {
    disconnectObservers();
    const myRender = ++renderSeq;
    const oldD = docById(s.oldDocId), newD = docById(s.newDocId);
    const selectedRec = visibleRecords(s).find((r) => r.uid === s.selectedDiffId) ?? null;

    if (!oldD || !newD || oldD.id === newD.id) {
      const items = realDocs();
      const chosen = items.length === 1 ? items : [oldD, newD].filter((d, i, all) => d && all.indexOf(d) === i);
      const open = items.length < 2 ? () => openFile() : undefined; // with two or more open, the empty slot is filled from the bar above
      stageEl.replaceChildren(pairEmpty({
        icon: 'diff',
        title: items.length < 2 ? 'Pair two PDFs to compare' : 'Select two distinct PDF documents',
        text: items.length < 2
          ? 'Run side-by-side or overlay visual and text diffs with synchronized scrolling and Markdown reporting.'
          : 'Choose different Original and Revised documents in the bar above, or open another PDF.',
        slots: [
          { badge: h('span', { class: 'cmp-badge-pill cmp-badge-pill--orig' }, 'Orig'), role: 'Original', doc: chosen[0] && shortName(chosen[0].name), hint: 'Open a PDF', onOpen: open },
          { badge: h('span', { class: 'cmp-badge-pill cmp-badge-pill--rev' }, 'Rev'), role: 'Revised', doc: chosen[1] && shortName(chosen[1].name), hint: items.length < 2 ? (chosen[0] ? 'Open the second PDF' : 'Open a PDF') : 'Pick one in the bar above', onOpen: open },
        ],
        action: { label: items.length === 1 ? 'Open second PDF…' : items.length ? 'Open another PDF…' : 'Open PDF…', run: () => openFile() },
      }));
      return;
    }

    if (s.viewMode === 'overlay') {
      overlayBody = h('div', { class: 'wspane__body cmp-overlay-body' });
      overlayBody.style.setProperty('--zoom', String(s.zoom));
      overlayBody.replaceChildren(h('div', { class: 'cmp-slots' }, s.pairs.map((pair, idx) => {
        if (pair.kind !== 'paired') {
          return h('div', { class: 'cmp-slot cmp-slot--empty', dataset: { pair: idx } },
            h('div', { class: 'cmp-placeholder' }, icon('file-warning', 'ic--sm'), h('span', {}, formatPairLabel(pair))));
        }
        const vpResult = s.result?.visualPages?.get(`${pair.oldPage}:${pair.newPage}`) ?? null;
        const maskCanvas = h('canvas', { class: 'cmp-mask-canvas', hidden: s.overlayMode !== 'diff' || !vpResult?.mask });
        if (vpResult?.mask && s.overlayMode === 'diff') renderMaskToCanvas(maskCanvas, vpResult);
        return h('div', { class: 'cmp-slot', dataset: { pair: idx } },
          h('div', { class: 'cmp-overlay-stack' },
            h('article', { class: 'page page--pdf cmp-page cmp-overlay__base', dataset: { page: pair.oldPage } }),
            h('article', { class: `page page--pdf cmp-page cmp-overlay__top${s.overlayMode === 'blend' ? ' is-blend' : ''}`, dataset: { page: pair.newPage } }),
            maskCanvas, buildRegionLayer(vpResult, selectedRec)));
      })));
      stageEl.replaceChildren(h('section', { class: 'wspane', 'aria-label': 'Overlay comparison' },
        h('div', { class: 'wspane__head cmp-pane__head' },
          h('span', { class: 'cmp-badge-pill cmp-badge-pill--orig' }, 'Overlay'),
          h('span', { class: 'res-pane__name', title: `${oldD.name} vs ${newD.name}` }, `${shortName(oldD.name)} vs ${shortName(newD.name)}`)),
        overlayBody));
      observePdfPages(overlayBody, oldD.id, myRender);
      observePdfPages(overlayBody, newD.id, myRender);
      return;
    }

    oldPaneBody = h('div', { class: 'wspane__body' });
    newPaneBody = h('div', { class: 'wspane__body' });
    oldPaneBody.style.setProperty('--zoom', String(s.zoom));
    newPaneBody.style.setProperty('--zoom', String(s.zoom));
    oldPaneBody.replaceChildren(h('div', { class: 'cmp-slots' }, s.pairs.map((p, i) => buildPageSlot(p, i, 'old', s, selectedRec))));
    newPaneBody.replaceChildren(h('div', { class: 'cmp-slots' }, s.pairs.map((p, i) => buildPageSlot(p, i, 'new', s, selectedRec))));

    stageEl.replaceChildren(
      h('section', { class: 'wspane wspane--old', 'aria-label': `Original: ${oldD.name}` },
        h('div', { class: 'wspane__head cmp-pane__head' }, h('span', { class: 'cmp-badge-pill cmp-badge-pill--orig' }, 'Orig'), h('span', { class: 'res-pane__name', title: oldD.name }, oldD.name)),
        oldPaneBody),
      h('section', { class: 'wspane wspane--new', 'aria-label': `Revised: ${newD.name}` },
        h('div', { class: 'wspane__head cmp-pane__head' }, h('span', { class: 'cmp-badge-pill cmp-badge-pill--rev' }, 'Rev'), h('span', { class: 'res-pane__name', title: newD.name }, newD.name)),
        newPaneBody),
    );
    attachScrollSync(oldPaneBody, newPaneBody);
    attachScrollSync(newPaneBody, oldPaneBody);
    observePdfPages(oldPaneBody, oldD.id, myRender);
    observePdfPages(newPaneBody, newD.id, myRender);
  }

  // Built once: replacing these nodes on every state change would cancel their transitions and drop search focus.
  function buildSidebar() {
    const summary = h('div', { class: 'cmp-summary', 'aria-live': 'polite' });
    const input = h('input', {
      class: 'input res-search__input cmp-search__input', type: 'search', placeholder: 'Search diffs, pages, text…',
      'aria-label': 'Search differences', oninput: (e) => state.set({ searchQuery: e.target.value }),
    });
    const clear = h('button', {
      class: 'icon-btn res-search__clear', type: 'button', title: 'Clear search',
      onclick: () => { state.set({ searchQuery: '' }); input.focus(); },
    }, icon('x', 'ic--sm'));
    const filters = [['all', 'All', 'Show all differences'], ['visual', 'Visual', 'Show visual differences only'], ['text', 'Text', 'Show text differences only']].map(([key, label, title]) => ({
      key, label, el: h('button', { class: 'rbtn rbtn--sm', type: 'button', title, onclick: () => state.set({ filter: key }) }, label),
    }));
    const results = h('div', { class: 'cmp-results' });
    sideEl.replaceChildren(
      h('div', { class: 'panel__head' }, 'Summary & Differences'),
      summary,
      h('div', { class: 'res-search' }, h('div', { class: 'res-search__box' }, icon('search', 'ic--sm'), input, clear)),
      h('div', { class: 'cmp-filters', role: 'group', 'aria-label': 'Filter differences' }, filters.map((f) => f.el)),
      results,
    );
    side = { summary, input, clear, filters, results };
  }

  function summaryNodes(s) {
    if (s.status === 'running') return [h('p', { class: 'cmp-summary__status' }, icon('loader-circle', 'ic--sm'), h('span', {}, s.progress || 'Comparing…'))];
    if (s.status === 'error') return [h('p', { class: 'cmp-summary__err' }, icon('circle-alert', 'ic--sm'), h('span', {}, s.error || 'Comparison failed.'))];
    const res = s.result;
    if (!res) return [h('p', { class: 'cmp-summary__hint' }, `Select two PDFs and click Compare. ${NO_OCR_SHORT}`)];
    const ts = res.textSummary, vs = res.visualSummary, stats = alignmentStats(s.pairs);
    const tile = (value, label) => h('div', {}, h('b', {}, String(value)), h('span', {}, label));
    return [
      h('div', { class: 'cmp-summary__grid' },
        ts && tile(ts.totalChanges, 'Text diffs'),
        vs && tile(vs.totalChanges, 'Visual diffs'),
        vs && tile(vs.changedPages, 'Changed pages'),
        tile(stats.oldOnly + stats.newOnly, 'Unaligned'),
        vs && vs.sizeMismatchPages > 0 && tile(vs.sizeMismatchPages, 'Size mismatch'),
      ),
      res.limitations.length > 0 && h('ul', { class: 'cmp-limits' }, res.limitations.map((l) => h('li', {}, l))),
    ].filter(Boolean); // native replaceChildren would print "false"
  }

  function resultsNode(s) {
    const list = visibleRecords(s);
    if (!list.length) return h('p', { class: 'panel__empty' }, s.result ? 'No differences match your current filter.' : 'Differences will appear here after running Compare.');
    return h('ol', { class: 'list wsdiffs' }, list.map((rec, i) => {
      const pageMeta = rec.oldPage && rec.newPage
        ? (rec.oldPage === rec.newPage ? `p. ${rec.newPage}` : `Orig p.${rec.oldPage} \u2194 Rev p.${rec.newPage}`)
        : (rec.oldPage ? `Orig p.${rec.oldPage}` : `Rev p.${rec.newPage}`);
      const kindKey = rec.scope === 'text' ? rec.changeType : rec.kind;
      const oldSnip = rec.scope === 'text' && rec.oldText ? rec.oldText.trim().slice(0, 140) : '';
      const newSnip = rec.scope === 'text' && rec.newText ? rec.newText.trim().slice(0, 140) : '';

      return h('li', { class: 'cmp-diff-item', dataset: { uid: rec.uid } },
        h('button', { class: 'list__row list__row--btn cmp-diff-card', type: 'button', onclick: () => focusDiffRecord(rec) },
          h('div', { class: 'cmp-diff-card__head' },
            h('span', { class: 'cmp-diff-idx' }, `#${i + 1}`),
            h('span', { class: `cmp-diff-kind cmp-diff-kind--${kindKey}` }, kindKey),
            h('span', { class: 'cmp-diff-page' }, pageMeta)),
          h('div', { class: 'cmp-diff-title' }, rec.label),
          (oldSnip || newSnip) && h('div', { class: 'cmp-diff-preview' },
            oldSnip && h('div', { class: 'cmp-diff-line cmp-diff-line--old' }, `- ${oldSnip}`),
            newSnip && h('div', { class: 'cmp-diff-line cmp-diff-line--new' }, `+ ${newSnip}`))));
    }));
  }

  function renderSidebar(s) {
    sideEl.hidden = !s.sidebarOpen;
    if (resizerEl) resizerEl.hidden = !s.sidebarOpen;
    sideEl.style.width = `${s.sidebarWidth}px`;
    if (!s.sidebarOpen) return;

    side.summary.replaceChildren(...summaryNodes(s));
    if (side.input.value !== s.searchQuery) side.input.value = s.searchQuery;
    side.clear.hidden = !s.searchQuery;

    const all = allRecords(s);
    for (const { key, label, el } of side.filters) {
      const count = key === 'all' ? all.length : all.filter((r) => r.kind === key).length;
      el.textContent = s.result ? `${label} (${count})` : label;
      el.classList.toggle('is-active', s.filter === key);
      el.setAttribute('aria-pressed', String(s.filter === key));
    }

    const nextKey = [s.result, s.method, s.filter, s.searchQuery];
    if (!side.results.firstChild || nextKey.some((v, i) => v !== listKey[i])) {
      listKey = nextKey;
      side.results.replaceChildren(resultsNode(s));
    }
    for (const item of side.results.querySelectorAll('.cmp-diff-item')) item.classList.toggle('is-current', item.dataset.uid === s.selectedDiffId);
  }

  function renderHeaderTools(s) {
    if (!headToolsEl) return;
    const list = visibleRecords(s);
    const idx = list.findIndex((r) => r.uid === s.selectedDiffId);
    const running = s.status === 'running';
    headMeta.textContent = running ? (s.progress || 'Comparing…') : (list.length > 0 && idx >= 0 ? `Diff ${idx + 1} of ${list.length}` : (s.result ? 'No differences' : 'Ready'));

    headToolsEl.replaceChildren(
      headMeta,
      wsBtn('Previous', 'chevron-up', () => stepDiff(-1), 'Previous difference'),
      wsBtn('Next', 'chevron-down', () => stepDiff(1), 'Next difference'),
      h('button', {
        class: 'rbtn rbtn--sm', type: 'button', title: 'Export comparison report as Markdown', disabled: !s.result,
        onclick: () => exportComparisonMarkdown(getSnapshot()),
      }, icon('file-output', 'ic--sm'), h('span', {}, 'Export…')),
      h('button', {
        class: 'rbtn rbtn--sm', type: 'button', title: s.sidebarOpen ? 'Hide results sidebar' : 'Show results sidebar',
        onclick: () => state.set({ sidebarOpen: !state.get().sidebarOpen }),
      }, icon(s.sidebarOpen ? 'panel-right-close' : 'panel-right', 'ic--sm'), h('span', {}, s.sidebarOpen ? 'Hide Results' : 'Results')),
      wsBtn('Research', 'book-open-text', () => showWorkspace('research'), 'Switch to the Research workspace'),
    );
    const btns = headToolsEl.querySelectorAll('.rbtn');
    if (btns[0]) btns[0].disabled = !list.length;
    if (btns[1]) btns[1].disabled = !list.length;
  }

  function renderControls(s) {
    const items = realDocs();
    const makeSelect = (val, onChange, aria) => {
      const selDoc = docById(val);
      return h('select', { class: 'input cmp-select', 'aria-label': aria, title: selDoc?.name ?? 'Select PDF…', onchange: (e) => onChange(e.target.value || null) },
        h('button', {}, h('selectedcontent')), // author-supplied button: lets CSS ellipsize the chosen name
        h('option', { value: '' }, items.length ? 'Select PDF…' : 'No open PDFs'),
        items.map((d) => h('option', { value: d.id, selected: d.id === val, title: d.name }, d.name)));
    };
    const canRun = Boolean(docById(s.oldDocId) && docById(s.newDocId) && s.oldDocId !== s.newDocId);
    const running = s.status === 'running';

    toolbarEl.replaceChildren(
      h('div', { class: 'cmp-toolbar__group' },
        h('label', { class: 'cmp-field' }, h('span', { class: 'cmp-badge-pill cmp-badge-pill--orig' }, 'Orig'), makeSelect(s.oldDocId, (id) => { state.set({ oldDocId: id, result: null, selectedDiffId: null }); syncPairAlignmentFromDocs(id, state.get().newDocId); }, 'Original document')),
        h('button', {
          class: 'icon-btn res-swap', type: 'button', title: 'Swap Original and Revised', disabled: !canRun || running,
          onclick: () => {
            const { oldDocId, newDocId } = state.get();
            state.set({ oldDocId: newDocId, newDocId: oldDocId, result: null, selectedDiffId: null });
            syncPairAlignmentFromDocs(newDocId, oldDocId);
          },
        }, icon('arrow-left-right', 'ic--sm')),
        h('label', { class: 'cmp-field' }, h('span', { class: 'cmp-badge-pill cmp-badge-pill--rev' }, 'Rev'), makeSelect(s.newDocId, (id) => { state.set({ newDocId: id, result: null, selectedDiffId: null }); syncPairAlignmentFromDocs(state.get().oldDocId, id); }, 'Revised document')),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', onclick: () => openFile(), title: 'Open PDF file' }, icon('folder-open', 'ic--sm'), h('span', {}, 'Open…'))),
      h('div', { class: 'cmp-toolbar__group' },
        h('select', { class: 'input cmp-select--sm', 'aria-label': 'Comparison method', title: 'Comparison method', onchange: (e) => state.set({ method: e.target.value }) }, [['both', 'Both'], ['visual', 'Visual'], ['text', 'Text']].map(([v, l]) => h('option', { value: v, selected: s.method === v }, l))),
        h('select', { class: 'input cmp-select--sm', 'aria-label': 'Visual sensitivity', title: 'Visual sensitivity', onchange: (e) => state.set({ sensitivity: e.target.value }) }, Object.keys(SENSITIVITY_PRESETS).map((k) => h('option', { value: k, selected: s.sensitivity === k }, `Noise: ${k}`))),
        h('button', {
          class: `rbtn rbtn--sm${s.includeAA ? ' is-active' : ''}`, type: 'button', 'aria-pressed': String(s.includeAA),
          title: 'Include anti-aliased pixel differences', onclick: () => state.set({ includeAA: !state.get().includeAA }),
        }, 'AA'),
        running
          ? h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Stop the running comparison', onclick: cancelComparison }, icon('x', 'ic--sm'), h('span', {}, 'Cancel'))
          : h('button', { class: 'rbtn rbtn--sm rbtn--primary', type: 'button', title: 'Compare Original with Revised', disabled: !canRun, onclick: runComparison }, icon('diff', 'ic--sm'), h('span', {}, 'Compare'))),
      h('div', { class: 'cmp-toolbar__group cmp-toolbar__group--right' },
        h('button', { class: `rbtn rbtn--sm${s.viewMode === 'side-by-side' ? ' is-active' : ''}`, type: 'button', title: 'Show Original and Revised in two panes', onclick: () => state.set({ viewMode: 'side-by-side' }) }, icon('columns-2', 'ic--sm'), h('span', {}, 'Side-by-side')),
        h('button', { class: `rbtn rbtn--sm${s.viewMode === 'overlay' ? ' is-active' : ''}`, type: 'button', title: 'Stack Revised on top of Original', onclick: () => state.set({ viewMode: 'overlay' }) }, icon('layers', 'ic--sm'), h('span', {}, 'Overlay')),
        s.viewMode === 'overlay' && h('button', { class: 'rbtn rbtn--sm', type: 'button', title: s.overlayMode === 'diff' ? 'Showing the difference mask (click to blend)' : 'Showing a blend (click for the difference mask)', onclick: () => state.set({ overlayMode: s.overlayMode === 'diff' ? 'blend' : 'diff' }) }, icon('blend', 'ic--sm'), h('span', {}, s.overlayMode === 'diff' ? 'Mask' : 'Blend')),
        h('button', { class: `rbtn rbtn--sm${s.syncScroll ? ' is-active' : ''}`, type: 'button', title: 'Scroll both documents together', onclick: () => state.set({ syncScroll: !s.syncScroll }) }, icon('scroll-text', 'ic--sm'), h('span', {}, 'Sync')),
        h('button', { class: 'icon-btn', type: 'button', title: 'Zoom out', onclick: () => state.set({ zoom: clamp(s.zoom - 0.15, 0.25, 2.5) }) }, icon('zoom-out', 'ic--sm')),
        h('button', { class: 'res-pane__zoom-btn', type: 'button', title: 'Reset zoom (65%)', onclick: () => state.set({ zoom: DEFAULT_ZOOM }) }, `${Math.round(s.zoom * 100)}%`),
        h('button', { class: 'icon-btn', type: 'button', title: 'Zoom in', onclick: () => state.set({ zoom: clamp(s.zoom + 0.15, 0.25, 2.5) }) }, icon('zoom-in', 'ic--sm'))),
    );

    const pair = s.pairs[s.activePair] ?? null;
    alignBarEl.hidden = !canRun || s.pairs.length === 0;
    if (!alignBarEl.hidden) {
      alignBarEl.replaceChildren(
        h('span', { class: 'cmp-align__info' }, `Alignment · Pair ${s.activePair + 1}/${s.pairs.length}: ${formatPairLabel(pair)}`),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Insert a blank page on the Original side to realign', onclick: () => state.set({ pairs: insertGap(state.get().pairs, s.activePair, 'old') }) }, '+ Gap Orig'),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Insert a blank page on the Revised side to realign', onclick: () => state.set({ pairs: insertGap(state.get().pairs, s.activePair, 'new') }) }, '+ Gap Rev'),
        h('button', { class: 'rbtn rbtn--sm', type: 'button', title: 'Reset page alignment', onclick: () => { const o = docById(s.oldDocId), n = docById(s.newDocId); if (o && n) state.set({ pairs: resetAlignment(o.pages || 1, n.pages || 1), activePair: 0 }); } }, 'Reset'),
      );
    }

    renderHeaderTools(s);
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

  let prevKey = '', active = false, dirty = true;
  function sync(s) {
    if (!rootEl) return;
    if (!active) { dirty = true; return; }
    dirty = false;
    renderControls(s);
    renderSidebar(s);
    const stageKey = `${s.oldDocId}|${s.newDocId}|${s.viewMode}|${s.overlayMode}|${s.zoom}|${s.selectedDiffId}|${s.result?.completedAt ?? 0}|${s.pairs.map((p) => `${p.oldPage}:${p.newPage}`).join(',')}`;
    if (stageKey !== prevKey) { prevKey = stageKey; renderStage(s); }
  }

  function setActive(next) {
    const want = Boolean(next);
    if (want === active) return;
    active = want;
    if (!active) {
      disconnectObservers();
      dirty = true;
      return;
    }
    if (dirty) {
      const items = realDocs(), s = state.get();
      const oldId = docById(s.oldDocId)?.id ?? items[0]?.id ?? null;
      const newId = docById(s.newDocId)?.id ?? items.find((d) => d.id !== oldId)?.id ?? null;
      if (oldId !== s.oldDocId || newId !== s.newDocId) {
        state.set({ oldDocId: oldId, newDocId: newId, result: null, selectedDiffId: null });
        syncPairAlignmentFromDocs(oldId, newId);
      } else {
        prevKey = '';
        sync(s);
      }
    }
  }

  function mount() {
    headMeta = h('span', { class: 'wshead__meta' });
    toolbarEl = h('div', { class: 'cmp-toolbar' });
    alignBarEl = h('div', { class: 'cmp-alignbar', hidden: true });
    stageEl = h('div', { class: 'wspanes' });
    resizerEl = h('div', { class: 'resizer cmp-resizer', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize comparison results sidebar', tabindex: 0 });
    sideEl = h('aside', { class: 'wsside cmp-side', 'aria-label': 'Comparison results' });
    buildSidebar();
    rootEl = h('div', { class: 'cmp-root' }, toolbarEl, alignBarEl, h('div', { class: 'wsbody wsbody--row' }, stageEl, resizerEl, sideEl));

    const head = wsHead('Compare Documents');
    headToolsEl = head.querySelector('.wshead__tools');
    bindResizer();

    state.subscribe(sync);
    docs.subscribe(() => {
      if (!active) { dirty = true; return; }
      const items = realDocs(), s = state.get();
      let oldId = docById(s.oldDocId)?.id ?? items[0]?.id ?? null;
      let newId = docById(s.newDocId)?.id ?? items.find((d) => d.id !== oldId)?.id ?? null;
      if (oldId !== s.oldDocId || newId !== s.newDocId) {
        if (s.status === 'running') cancelComparison();
        state.set({ oldDocId: oldId, newDocId: newId, result: null, selectedDiffId: null });
        syncPairAlignmentFromDocs(oldId, newId);
      } else renderControls(state.get());
    });

    sync(state.get());
    return { head, body: rootEl };
  }

  function getSnapshot() {
    const s = state.get();
    return {
      oldDoc: docById(s.oldDocId),
      newDoc: docById(s.newDocId),
      method: s.method,
      sensitivity: s.sensitivity,
      includeAA: s.includeAA,
      pairs: s.pairs,
      result: s.result,
      status: s.status,
    };
  }

  return { mount, setActive, stepDiff, configureCompare, cancelComparison, getSnapshot };
}
