// Merge PDFs assembly workflow: add/remove open or external PDFs, reorder sources, validate per-source page ranges,
// preview the resulting page sequence (filename, source page, final position), and merge via main's pdf-lib worker.
// Layout: documents on the left, result and output name on the right, on the shared Insert shell (styles: .mg-* in styles/merge.css).
// Never reads full PDF buffers into renderer memory; temporary handles opened for merge are closed on exit.
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { closeDialog, F, showDialog } from '../../app/dialog.js';
import { adopt, detail, docs } from '../../app/docs.js';
import { closePdf, loadErrorText, loadPdf } from '../../pdf/pdf-engine.js';
import { documents } from '../../services/ipc.js';
import { icon } from '../../ui/icons.js';
import { section } from '../overlays/insert-ui.js';
import { formatRanges, parsePageRange } from './import-pages.js';

const MERGE_NOTE = 'Only PDF page content is merged. Annotations and Research notes stay with their original files. Bookmarks, page labels, named destinations, tagged structure, layers, fillable form fields and digital signatures are not carried into the merged PDF, and links to pages are removed.';
const NOTE_SHORT = 'Annotations, bookmarks, form fields, signatures and page links are not carried over.';
const MAX_PREVIEW_ROWS = 200;
const span = (a, b) => (a === b ? `${a}` : `${a}–${b}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const validFileName = (v) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 255
  && v.trim() !== '.' && v.trim() !== '..' && !/[\\/\u0000-\u001f\u007f]/.test(v.trim());

// preset { id, pages } (the Thumbnails menu): start from those pages of that document; the other PDFs are added with the controls.
export function openMergeDialog(preset = null) {
  const openReal = () => docs.get().items.filter((d) => !d.sample);
  const seed = Array.isArray(preset?.pages) && preset.pages.length ? openReal().find((d) => d.id === preset.id) : null;
  const initialDocs = seed ? [seed] : openReal();
  const knownIds = new Set(initialDocs.map((d) => d.id));
  const tempIds = new Set();

  const sources = initialDocs.map((d) => ({
    id: d.id,
    name: d.name,
    pageCount: d.pages > 0 ? d.pages : null,
    rangeText: seed ? formatRanges(preset.pages) : '',
    pages: [],
    rangeError: '',
    loadError: '',
    loading: true,
    touched: Boolean(seed), // a given range is kept when the page count arrives
  }));

  let busy = false;
  let closed = false;
  let outputName = 'Merged.pdf';
  let statusText = '';
  let statusError = false;

  const cleanup = () => {
    for (const id of tempIds) {
      closePdf(id);
      documents.close(id).catch(() => {});
    }
    tempIds.clear();
  };

  const addSel = h('select', { class: 'input mg-select', 'aria-label': 'Open PDF to add' });
  const pickerBtn = h('button', {}, h('selectedcontent')); // author-supplied button: lets CSS ellipsize the chosen name
  const addOpenBtn = h('button', { class: 'btn', type: 'button' }, icon('plus', 'ic--sm'), 'Add');
  const pickRow = h('div', { class: 'mg-pick' }, addSel, addOpenBtn);
  const openPdfBtn = h('button', { class: 'btn mg-browse', type: 'button' }, icon('folder-open', 'ic--sm'), 'Add a PDF from your computer…');
  const listEl = h('div', { class: 'mg-list' });
  const sumEl = h('div', { class: 'mg-sum', 'aria-live': 'polite' });
  const previewListEl = h('div', { class: 'mg-seq' });
  const nameInput = h('input', { class: 'input', type: 'text', value: outputName, placeholder: 'Merged.pdf', maxlength: 255, 'aria-label': 'Output file name' });
  const stateEl = h('p', { class: 'hint', hidden: true, role: 'status' });
  const mergeBtn = h('button', { class: 'btn btn--primary', type: 'button' }, 'Merge PDFs…');
  let cancelBtn = null; // the footer's dismiss button, set once the dialog exists

  const recomputePages = (entry) => {
    if (!entry.pageCount || entry.loadError) {
      entry.pages = [];
      entry.rangeError = '';
      return;
    }
    const parsed = parsePageRange(entry.rangeText, entry.pageCount);
    if (!parsed) {
      entry.pages = [];
      entry.rangeError = `Enter pages within 1–${entry.pageCount} (e.g. 1-${entry.pageCount}, or 1-3, 5).`;
    } else {
      entry.pages = parsed;
      entry.rangeError = '';
    }
  };

  const renderAddOptions = () => {
    const used = new Set(sources.map((x) => x.id));
    const avail = openReal().filter((d) => !used.has(d.id));
    addSel.replaceChildren(pickerBtn, ...avail.map((d) => h('option', { value: d.id, title: d.name }, d.name)));
    pickRow.hidden = !avail.length; // nothing else is open: only the computer button remains
    addSel.disabled = busy;
    addOpenBtn.disabled = busy;
  };

  const renderPreview = () => {
    const rows = [];
    let pos = 1;
    for (const s of sources) {
      for (let i = 0; i < s.pages.length;) { // one row per run of consecutive source pages
        let j = i;
        while (j + 1 < s.pages.length && s.pages[j + 1] === s.pages[j] + 1) j += 1;
        const n = j - i + 1;
        rows.push(h('div', { class: 'mg-seq__row' },
          h('span', { class: 'mg-seq__pos' }, `#${span(pos, pos + n - 1)}`),
          h('span', { class: 'mg-seq__name', title: s.name }, s.name),
          h('span', { class: 'mg-seq__pg' }, `p. ${span(s.pages[i], s.pages[j])}`)));
        pos += n;
        i = j + 1;
      }
    }
    const total = pos - 1;
    sumEl.replaceChildren(
      h('span', { class: 'ins-chip' }, plural(total, 'page')),
      h('span', { class: 'ins-chip' }, plural(sources.length, 'document')));
    if (!rows.length) {
      previewListEl.replaceChildren(h('div', { class: 'ins-empty' }, h('strong', {}, 'No pages selected yet'), h('span', {}, 'Add PDFs and valid page ranges to see the final page order.')));
      return;
    }
    if (rows.length > MAX_PREVIEW_ROWS) rows.splice(MAX_PREVIEW_ROWS, rows.length, h('p', { class: 'hint dlg-list__empty' }, `… and ${rows.length - MAX_PREVIEW_ROWS} more page ranges.`));
    previewListEl.replaceChildren(...rows);
  };

  const syncControls = () => {
    const allReady = sources.length > 0 && sources.every((s) => !s.loading && !s.loadError && !s.rangeError && s.pages.length > 0);
    const valid = !busy && allReady && validFileName(outputName);
    mergeBtn.disabled = !valid;
    mergeBtn.textContent = busy ? 'Merging…' : 'Merge PDFs…';
    openPdfBtn.disabled = busy;
    nameInput.disabled = busy;
    nameInput.setAttribute('aria-invalid', String(!validFileName(outputName)));
    const guide = busy ? '' : !sources.length ? 'Add a PDF to get started.'
      : sources.some((x) => x.loading) ? 'Reading page counts…'
      : !allReady ? 'Fix the highlighted page ranges to continue.'
      : !validFileName(outputName) ? 'Enter a valid file name.'
      : sources.length < 2 ? 'Add another PDF to combine documents.' : '';
    const shown = statusText || guide;
    stateEl.hidden = !shown;
    stateEl.textContent = shown;
    stateEl.className = statusError ? 'hint note note--warn' : 'hint ins-sec__sub';
    if (cancelBtn) cancelBtn.disabled = busy;
    renderAddOptions();
    renderPreview();
  };

  const renderSources = () => {
    if (!sources.length) {
      listEl.replaceChildren(h('div', { class: 'ins-empty' }, h('strong', {}, 'No PDFs added yet'), h('span', {}, 'Add the PDFs you want to combine, using the controls above.')));
      syncControls();
      return;
    }
    const iconBtn = (name, label, disabled, onclick) => h('button', { class: 'icon-btn', type: 'button', disabled, 'aria-label': label, title: label, onclick }, icon(name, 'ic--sm'));
    const rows = sources.map((entry, idx) => {
      const errText = entry.loadError || entry.rangeError;
      const errEl = h('p', { class: 'mg-err', role: 'alert', hidden: !errText }, errText);
      const allText = entry.pageCount === 1 ? '1' : `1-${entry.pageCount}`;
      const atAll = () => !entry.pageCount || entry.rangeText.replace(/\s+/g, '') === allText;
      const rangeInput = h('input', {
        class: 'input', type: 'text', value: entry.rangeText, disabled: busy || entry.loading || Boolean(entry.loadError),
        placeholder: entry.pageCount ? allText : 'Loading…', 'aria-invalid': String(Boolean(entry.rangeError)),
        'aria-label': `Pages to use from ${entry.name}`,
        oninput: (e) => setRange(e.target.value),
      });
      const allBtn = h('button', { class: 'btn mg-all', type: 'button', disabled: busy || entry.loading || Boolean(entry.loadError) || atAll(), title: 'Use every page', onclick: () => setRange(allText) }, 'All');
      const card = h('div', { class: `mg-src${errText ? ' is-bad' : ''}` });
      function setRange(text) {
        entry.touched = true;
        entry.rangeText = text;
        if (rangeInput.value !== text) rangeInput.value = text;
        recomputePages(entry);
        rangeInput.setAttribute('aria-invalid', String(Boolean(entry.rangeError)));
        errEl.textContent = entry.rangeError;
        errEl.hidden = !entry.rangeError;
        card.classList.toggle('is-bad', Boolean(entry.rangeError));
        allBtn.disabled = atAll();
        syncControls();
      }
      card.append(
        h('div', { class: 'mg-src__head' },
          h('span', { class: 'mg-src__n' }, idx + 1),
          h('span', { class: 'mg-src__name', title: entry.name }, entry.name),
          h('span', { class: 'mg-src__tools' },
            iconBtn('arrow-up', `Move ${entry.name} up`, busy || idx === 0, () => { [sources[idx - 1], sources[idx]] = [sources[idx], sources[idx - 1]]; renderSources(); }),
            iconBtn('arrow-down', `Move ${entry.name} down`, busy || idx === sources.length - 1, () => { [sources[idx + 1], sources[idx]] = [sources[idx], sources[idx + 1]]; renderSources(); }),
            iconBtn('x', `Remove ${entry.name}`, busy, () => { sources.splice(idx, 1); renderSources(); }))),
        h('div', { class: 'mg-src__range' },
          h('span', {}, 'Pages'), rangeInput,
          h('span', { class: 'mg-src__of' }, entry.loading ? 'Loading…' : entry.pageCount ? `of ${entry.pageCount}` : ''), allBtn),
        errEl);
      return card;
    });
    listEl.replaceChildren(...rows);
    syncControls();
  };

  const loadSourceMeta = async (entry) => {
    try {
      const pdf = await loadPdf(entry.id);
      if (closed) return;
      entry.pageCount = pdf.numPages;
      entry.loading = false;
      if (!entry.touched) entry.rangeText = pdf.numPages === 1 ? '1' : `1-${pdf.numPages}`;
      recomputePages(entry);
    } catch (err) {
      if (closed) return;
      entry.loading = false;
      entry.loadError = loadErrorText(err);
      entry.pages = [];
    }
    renderSources();
  };

  const addSource = (id, name, pageCount = null) => {
    if (sources.some((s) => s.id === id)) return;
    const entry = { id, name, pageCount, rangeText: '', pages: [], rangeError: '', loadError: '', loading: true, touched: false };
    sources.push(entry);
    renderSources();
    loadSourceMeta(entry);
  };

  addOpenBtn.onclick = () => {
    const d = openReal().find((x) => x.id === addSel.value);
    if (d) addSource(d.id, d.name, d.pages > 0 ? d.pages : null);
  };

  openPdfBtn.onclick = async () => {
    try {
      const res = await documents.open();
      if (res.canceled || closed) return;
      const info = res.document;
      if (!knownIds.has(info.id) && !openReal().some((d) => d.id === info.id)) tempIds.add(info.id);
      addSource(info.id, info.name, info.pageCount);
    } catch (err) {
      statusText = `Could not open PDF: ${detail(err)}`;
      statusError = true;
      syncControls();
    }
  };

  nameInput.oninput = () => { outputName = nameInput.value; syncControls(); };

  mergeBtn.onclick = async () => {
    if (busy) return;
    busy = true;
    statusText = 'Merging PDFs…';
    statusError = false;
    renderSources();
    try {
      const suggested = outputName.trim().endsWith('.pdf') ? outputName.trim() : `${outputName.trim()}.pdf`;
      const res = await documents.merge(sources.map((s) => ({ id: s.id, pages: s.pages })), suggested);
      if (res.canceled) {
        busy = false;
        statusText = 'Merge cancelled; no file was written.';
        statusError = false;
        renderSources();
        return;
      }
      closeDialog();
      if (res.document) adopt(res.document);
      status(`Merged ${res.pageCount} page${res.pageCount === 1 ? '' : 's'} into ${res.name}`);
      showDialog({
        title: 'Merged PDF saved',
        icon: 'merge',
        ok: null,
        fields: () => [
          F.note(`Saved ${res.name} (${res.pageCount} page${res.pageCount === 1 ? '' : 's'}). Original files were not modified.`),
          ...res.warnings.map((w) => F.note(w, { warn: true })),
        ],
      });
    } catch (err) {
      busy = false;
      statusText = `Merge failed: ${detail(err)}. No output was written.`;
      statusError = true;
      renderSources();
    }
  };

  nameInput.onkeydown = (e) => { if (e.key === 'Enter' && !mergeBtn.disabled) mergeBtn.onclick(); };

  const root = h('div', { class: 'ins mg' },
    h('div', { class: 'ins-grid' },
      h('div', { class: 'ins-col' },
        section('1 · Choose documents',
          h('p', { class: 'hint ins-sec__sub' }, 'PDFs are joined from top to bottom. Use the arrows to change the order, and the Pages box to take only some pages.'),
          pickRow, openPdfBtn, listEl)),
      h('div', { class: 'ins-col' },
        section('2 · Check the result',
          h('p', { class: 'hint ins-sec__sub' }, 'The merged PDF will contain these pages, in this order.'),
          sumEl, previewListEl),
        section('3 · Name the file',
          h('label', { class: 'mg-name' }, h('span', { class: 'ins-slider__label' }, 'File name'), nameInput),
          h('p', { class: 'hint ins-sec__sub' }, '.pdf is added if missing. You choose where to save next.'),
          stateEl))),
    h('details', { class: 'hint note mg-note' },
      h('summary', {}, icon('info', 'ic--sm'), h('span', {}, NOTE_SHORT), h('em', {}, 'Details')),
      h('p', {}, MERGE_NOTE)));

  renderSources();
  for (const entry of sources) loadSourceMeta(entry);

  showDialog({
    title: 'Merge PDFs',
    icon: 'merge',
    ok: null,
    wide: true,
    cls: 'dlg--insert dlg--mg',
    foot: 'Saved as a new PDF; the original files are never modified.',
    fields: () => [F.node(() => root)],
    onClose: () => { closed = true; cleanup(); },
  });

  // ok: null keeps the dialog open while merging (errors show inline), so Merge joins the footer next to the dismiss button.
  const foot = root.closest('.dlg').querySelector('.dlg__foot');
  cancelBtn = foot.querySelector('.btn--primary');
  cancelBtn.classList.remove('btn--primary');
  cancelBtn.textContent = 'Cancel';
  foot.append(mergeBtn);
  syncControls();
}
