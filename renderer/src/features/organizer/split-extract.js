// Split PDF and Extract Pages workflows: 1-based user page range/boundary/group parsing, filename pattern expansion,
// live expected-output preview, and non-destructive execution via main's document:split and document:extract IPC channels.
// Convention: all page numbers here and over IPC are 1-based; main's pdf-lib worker converts them to 0-based indices.
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { closeDialog, F, showDialog } from '../../app/dialog.js';
import { activeDoc, adopt, detail } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';
import { parsePageRange } from './import-pages.js';
import { showSplitProgress } from './split-progress.js';

const MAX_OUTPUTS = 500;
const MAX_PREVIEW_ROWS = 200;
const MAX_MAP_PAGES = 300; // shortcut: no page map past this, virtualise the grid if long documents need it
const SPLIT_MODES = [['ranges', 'Page ranges', 'Choose each file’s pages'], ['each', 'Every page', 'One file per page'], ['groups', 'Equal groups', 'Same page count each'], ['at', 'Cut points', 'Click pages to split']];
const NAME_TOKENS = [['{name}', 'source name'], ['{n}', 'file number'], ['{from}', 'first page'], ['{to}', 'last page'], ['{pages}', 'page count']];
const SPLIT_PRESERVE_NOTE = 'The original PDF and its annotations/Research notes are preserved untouched. Bookmarks, page labels, named destinations, document properties (title, author), tagged structure and layers are not carried into split files, links to pages in other files stop working, and digital signatures no longer validate.';
const PRESERVE_NOTE = 'The original PDF and its annotations/Research notes are preserved untouched. Bookmarks, page labels, named destinations, tagged structure, layers, fillable form fields and digital signatures are not carried into output PDFs.';

const validFileName = (v) => {
  const s = String(v ?? '').trim();
  return s.length > 0 && s.length <= 255 && s !== '.' && s !== '..' && !/[\\/\u0000-\u001f\u007f]/.test(s);
};
const ensurePdf = (v) => (v.toLowerCase().endsWith('.pdf') ? v : `${v}.pdf`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const safeBase = (name) => String(name ?? 'Untitled').replace(/\.pdf$/i, '').replace(/[<>:"|?*/\\\u0000-\u001f\u007f]/g, '_').trim() || 'Untitled';

function formatRangeList(pages) {
  if (!pages.length) return '';
  const parts = [];
  for (let i = 0; i < pages.length;) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j += 1;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

function parseSplitRanges(text, max) {
  const raw = String(text ?? '').replace(/\s+/g, '');
  if (!raw) return { error: `Enter comma-separated ranges within 1–${max} (e.g. 1-3, 4-8).` };
  const chunks = [];
  for (const part of raw.split(',')) {
    const m = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
    if (!m) return { error: `Invalid range "${part}". Use 1-based numbers like 1-3, 4-8.` };
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a > b || b > max) return { error: `Range "${part}" is outside 1–${max}.` };
    chunks.push(Array.from({ length: b - a + 1 }, (_, i) => a + i));
  }
  return { chunks };
}

function parseBoundaries(text, max) {
  if (max < 2) return { error: 'Splitting by boundaries requires at least 2 pages.' };
  const raw = String(text ?? '').replace(/\s+/g, '');
  if (!raw) return { error: `Enter 1-based page numbers after which to split (1–${max - 1}).` };
  const cuts = new Set();
  for (const part of raw.split(',')) {
    if (!/^[1-9]\d*$/.test(part)) return { error: `Invalid boundary "${part}". Enter page numbers like 3, 7.` };
    const n = Number(part);
    if (n < 1 || n >= max) return { error: `Split boundary ${n} must be between 1 and ${max - 1}.` };
    cuts.add(n);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const chunks = [];
  let start = 1;
  for (const cut of sorted) {
    chunks.push(Array.from({ length: cut - start + 1 }, (_, i) => start + i));
    start = cut + 1;
  }
  chunks.push(Array.from({ length: max - start + 1 }, (_, i) => start + i));
  return { chunks };
}

function buildChunks(mode, state, max) {
  if (mode === 'ranges') return parseSplitRanges(state.ranges, max);
  if (mode === 'at') return parseBoundaries(state.at, max);
  if (mode === 'each') return { chunks: Array.from({ length: max }, (_, i) => [i + 1]) };
  if (mode === 'groups') {
    const size = Number(state.size);
    if (!Number.isInteger(size) || size < 1) return { error: 'Pages per file must be at least 1.' };
    const chunks = [];
    for (let start = 1; start <= max; start += size) {
      const len = Math.min(size, max - start + 1);
      chunks.push(Array.from({ length: len }, (_, i) => start + i));
    }
    return { chunks };
  }
  return { error: 'Unknown split mode.' };
}

function buildOutputs(pattern, chunks, baseName) {
  const pat = String(pattern ?? '').trim();
  if (!pat) return { error: 'Enter a file name pattern (e.g. {name}-{n}.pdf).' };
  if (chunks.length > MAX_OUTPUTS) return { error: `Too many output files (${chunks.length}); maximum is ${MAX_OUTPUTS}.` };
  const seen = new Set();
  const outputs = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const pages = chunks[i];
    const expanded = pat
      .replaceAll('{name}', baseName)
      .replaceAll('{n}', String(i + 1))
      .replaceAll('{from}', String(pages[0]))
      .replaceAll('{to}', String(pages[pages.length - 1]))
      .replaceAll('{pages}', String(pages.length))
      .trim();
    const name = ensurePdf(expanded);
    if (!validFileName(name)) return { error: `Generated file name "${name}" is invalid or contains disallowed characters.` };
    const key = name.toLowerCase();
    if (seen.has(key)) return { error: `Duplicate output file name "${name}". Include {n} or {from}-{to} in the pattern.` };
    seen.add(key);
    outputs.push({ name, pages });
  }
  return { outputs };
}

function requireReadyDoc(actionLabel) {
  const d = activeDoc();
  if (!d) return null;
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return null; }
  if (d.loadState !== 'ready') { status(`The document is still opening; wait before ${actionLabel}`); return null; }
  return d;
}

export function openSplitDialog() {
  const d = requireReadyDoc('splitting');
  if (!d) return;
  const max = d.pages;
  const baseName = safeBase(d.name);
  const state = { mode: 'ranges', ranges: max > 1 ? `1-${Math.ceil(max / 2)}, ${Math.ceil(max / 2) + 1}-${max}` : '1', size: 2, at: max > 1 ? String(Math.floor(max / 2)) : '', pattern: '{name}-{n}.pdf' };
  let busy = false;
  let statusText = '';
  let statusError = false;

  const modeBtns = SPLIT_MODES.map(([val, title, desc]) => h('button', {
    class: 'org-split__mode', type: 'button', dataset: { mode: val }, onclick: () => { state.mode = val; sync(); },
  }, h('strong', {}, title), h('span', {}, desc)));
  const rangesInput = h('input', { class: 'input', type: 'text', value: state.ranges, placeholder: 'e.g. 1-3, 4-8' });
  const sizeInput = h('input', { class: 'input', type: 'number', value: String(state.size), min: '1', max: String(max) });
  const atInput = h('input', { class: 'input', type: 'text', value: state.at, placeholder: max > 1 ? 'e.g. 3, 7' : 'Requires 2+ pages' });
  const patternInput = h('input', { class: 'input', type: 'text', value: state.pattern, placeholder: '{name}-{n}.pdf' });
  patternInput.setSelectionRange(state.pattern.length - 4, state.pattern.length - 4); // an untouched field takes tokens before ".pdf"
  const tokenBtns = NAME_TOKENS.map(([token, meaning]) => h('button', {
    class: 'org-split__token', type: 'button', title: `Insert ${meaning}`,
    onclick: () => {
      patternInput.setRangeText(token, patternInput.selectionStart, patternInput.selectionEnd, 'end');
      state.pattern = patternInput.value;
      patternInput.focus();
      sync();
    },
  }, token));

  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), input, hint && h('span', { class: 'org-split__hint' }, hint));
  const rangesWrap = field('Page ranges', rangesInput, 'One file per range, separated by commas. Pages can be left out.');
  const sizeWrap = field('Pages per file', sizeInput);
  const atWrap = field('Split after pages', atInput, 'Click a page in the map, or type page numbers.');
  const eachHint = h('p', { class: 'org-split__hint' }, 'Each page becomes its own file.');
  const chunkError = h('p', { class: 'org-split__error', role: 'alert' });
  const patternError = h('p', { class: 'org-split__error', role: 'alert' });

  const summaryTitle = h('strong', { class: 'org-split__count' });
  const summarySub = h('span', { class: 'org-split__hint' });
  const toggleCut = (n) => {
    const cuts = new Set(state.at.split(',').map(Number).filter((c) => Number.isInteger(c) && c > 0 && c < max));
    if (!cuts.delete(n)) cuts.add(n);
    state.at = atInput.value = [...cuts].sort((a, b) => a - b).join(', ');
    sync();
  };
  const cells = max <= MAX_MAP_PAGES
    ? Array.from({ length: max }, (_, i) => h('button', { class: 'org-split__page', type: 'button', onclick: () => toggleCut(i + 1) }, String(i + 1)))
    : [];
  const map = cells.length
    ? h('div', { class: 'org-split__map', role: 'group', 'aria-label': 'Page map' }, cells)
    : h('p', { class: 'org-split__hint' }, `The page map is shown for documents of up to ${MAX_MAP_PAGES} pages.`);
  const light = (pages) => cells.forEach((c, i) => c.classList.toggle('is-lit', pages.includes(i + 1)));
  const previewList = h('div', { class: 'dlg-list' });
  const stateEl = h('p', { class: 'hint', hidden: true });
  const splitBtn = h('button', { class: 'btn btn--primary', type: 'button' }, 'Choose folder & Split…');

  const paintMap = (chunks) => {
    const files = Array.from({ length: max }, () => []); // page -> indexes of the files that contain it
    chunks.forEach((pages, f) => pages.forEach((n) => files[n - 1].push(f)));
    const ends = new Set(chunks.map((pages) => pages.at(-1)));
    cells.forEach((cell, i) => {
      const n = i + 1, f = files[i];
      cell.classList.toggle('is-odd', f.length > 0 && f[0] % 2 === 0);
      cell.classList.toggle('is-even', f.length > 0 && f[0] % 2 === 1);
      cell.classList.toggle('is-repeated', f.length > 1);
      cell.classList.toggle('is-cut', ends.has(n) && n < max);
      cell.disabled = busy || state.mode !== 'at' || n === max;
      cell.title = f.length ? `Page ${n}: file ${f.map((x) => x + 1).join(', ')}` : `Page ${n}: not included`;
    });
    const left = files.filter((f) => !f.length).length;
    const repeated = files.filter((f) => f.length > 1).length;
    return [left ? `${left} of ${plural(max, 'page')} left out` : `All ${plural(max, 'page')} included`, repeated && `${repeated} repeated`].filter(Boolean).join(', ');
  };

  let currentOutputs = [];
  const sync = () => {
    rangesWrap.hidden = state.mode !== 'ranges';
    sizeWrap.hidden = state.mode !== 'groups';
    atWrap.hidden = state.mode !== 'at';
    eachHint.hidden = state.mode !== 'each';
    for (const el of [...modeBtns, ...tokenBtns, rangesInput, sizeInput, atInput, patternInput]) el.disabled = busy;
    for (const btn of modeBtns) btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));

    const chunkRes = buildChunks(state.mode, state, max);
    const outRes = chunkRes.error ? chunkRes : buildOutputs(state.pattern, chunkRes.chunks, baseName);
    currentOutputs = outRes.outputs ?? [];

    chunkError.textContent = chunkRes.error ?? '';
    patternError.textContent = (!chunkRes.error && outRes.error) || '';
    chunkError.hidden = !chunkError.textContent;
    patternError.hidden = !patternError.textContent;
    for (const el of [rangesInput, sizeInput, atInput]) el.setAttribute('aria-invalid', String(Boolean(chunkRes.error)));
    patternInput.setAttribute('aria-invalid', String(Boolean(patternError.textContent)));

    const coverage = paintMap(chunkRes.chunks ?? []);
    summaryTitle.textContent = outRes.error ? 'No files yet' : plural(currentOutputs.length, 'PDF file');
    summarySub.textContent = outRes.error ? 'Resolve the error shown with the options.' : coverage;

    const rows = currentOutputs.slice(0, MAX_PREVIEW_ROWS).map((o, i) => h('div', {
      class: 'list__row', onmouseenter: () => light(o.pages), onmouseleave: () => light([]),
    },
    h('span', { class: `org-split__badge ${i % 2 ? 'is-even' : 'is-odd'}` }, String(i + 1)),
    h('span', { class: 'org-split__name', title: o.name }, o.name),
    h('span', { class: 'list__meta' }, `pp. ${formatRangeList(o.pages)} · ${plural(o.pages.length, 'page')}`)));
    if (currentOutputs.length > MAX_PREVIEW_ROWS) {
      rows.push(h('p', { class: 'hint dlg-list__empty' }, `… and ${currentOutputs.length - MAX_PREVIEW_ROWS} more files.`));
    }
    light([]);
    previewList.replaceChildren(...(rows.length ? rows : [h('p', { class: 'hint dlg-list__empty' }, 'Output files appear here.')]));

    splitBtn.disabled = busy || Boolean(outRes.error) || !currentOutputs.length;
    splitBtn.textContent = busy ? 'Splitting…' : 'Choose folder & Split…';
    stateEl.hidden = !statusText;
    stateEl.textContent = statusText;
    stateEl.className = statusError ? 'hint note note--warn' : 'hint';
  };

  rangesInput.oninput = () => { state.ranges = rangesInput.value; sync(); };
  sizeInput.oninput = () => { state.size = sizeInput.valueAsNumber; sync(); };
  atInput.oninput = () => { state.at = atInput.value; sync(); };
  patternInput.oninput = () => { state.pattern = patternInput.value; sync(); };

  splitBtn.onclick = async () => {
    if (busy || !currentOutputs.length) return;
    busy = true;
    statusText = 'Preparing split…';
    statusError = false;
    sync();
    try {
      const res = await documents.split(d.id, currentOutputs);
      if (res.canceled) {
        busy = false;
        statusText = 'Split cancelled; no files were written.';
        statusError = false;
        sync();
        splitBtn.focus();
        return;
      }
      showSplitProgress(d, currentOutputs, res.jobId);
    } catch (err) {
      busy = false;
      statusText = `Split failed: ${detail(err)}. No files were written.`;
      statusError = true;
      sync();
      splitBtn.focus();
    }
  };

  const ui = h('div', { class: 'org-split' },
    h('div', { class: 'org-split__col' },
      h('div', { class: 'org-split__modes', role: 'group', 'aria-label': 'Split by' }, modeBtns),
      h('div', { class: 'org-split__options' }, rangesWrap, sizeWrap, atWrap, eachHint, chunkError),
      field('File name pattern', patternInput),
      h('div', { class: 'org-split__tokens', role: 'group', 'aria-label': 'Insert into file name' }, tokenBtns),
      patternError),
    h('div', { class: 'org-split__col' },
      h('div', { class: 'org-split__summary', 'aria-live': 'polite' }, summaryTitle, summarySub),
      map, previewList),
    stateEl);

  sync();
  const { body } = showDialog({ title: 'Split PDF', icon: 'split', ok: null, cls: 'dlg--splitpdf', fields: () => [F.node(() => ui), F.note(SPLIT_PRESERVE_NOTE, { warn: true })] });
  body.parentElement.querySelector('.dlg__foot').replaceChildren(h('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), splitBtn);
}

export function openExtractDialog(prefillPages = null) {
  const d = requireReadyDoc('extracting pages');
  if (!d) return;
  const max = d.pages;
  const baseName = safeBase(d.name);
  const initialRange = Array.isArray(prefillPages) && prefillPages.length ? formatRangeList(prefillPages) : (typeof prefillPages === 'string' ? prefillPages : '');
  let rangeText = initialRange;
  let outputName = `${baseName}-extract.pdf`;
  let busy = false;
  let statusText = '';
  let statusError = false;

  const rangeInput = h('input', { class: 'input', type: 'text', value: rangeText, placeholder: `e.g. 1-3, 5 (1–${max})` });
  const nameInput = h('input', { class: 'input', type: 'text', value: outputName, placeholder: `${baseName}-extract.pdf` });
  const previewEl = h('p', { class: 'hint' });
  const stateEl = h('p', { class: 'hint', hidden: true });
  const extractBtn = h('button', { class: 'btn btn--primary', type: 'button' }, 'Extract Pages…');

  let parsedPages = null;
  const sync = () => {
    rangeInput.disabled = busy;
    nameInput.disabled = busy;
    parsedPages = parsePageRange(rangeText, max);
    const cleanName = ensurePdf(outputName.trim());
    const nameOk = validFileName(outputName) && validFileName(cleanName);

    if (!parsedPages) {
      previewEl.className = 'hint note note--warn';
      previewEl.textContent = `Enter 1-based page numbers or ranges within 1–${max} (e.g. 1-3, 5).`;
    } else if (!nameOk) {
      previewEl.className = 'hint note note--warn';
      previewEl.textContent = 'Enter a valid output file name without path separators.';
    } else {
      previewEl.className = 'hint';
      previewEl.textContent = `Expected output: 1 PDF file (${cleanName}) with ${parsedPages.length} page${parsedPages.length === 1 ? '' : 's'} (${formatRangeList(parsedPages)}).`;
    }

    extractBtn.disabled = busy || !parsedPages || !nameOk;
    extractBtn.textContent = busy ? 'Extracting…' : 'Extract Pages…';
    stateEl.hidden = !statusText;
    stateEl.textContent = statusText;
    stateEl.className = statusError ? 'hint note note--warn' : 'hint';
  };

  rangeInput.oninput = () => { rangeText = rangeInput.value; sync(); };
  nameInput.oninput = () => { outputName = nameInput.value; sync(); };

  extractBtn.onclick = async () => {
    if (busy || !parsedPages) return;
    busy = true;
    statusText = 'Extracting pages…';
    statusError = false;
    sync();
    try {
      const suggested = ensurePdf(outputName.trim());
      const res = await documents.extract(d.id, parsedPages, suggested);
      if (res.canceled) {
        busy = false;
        statusText = 'Extract cancelled; no file was written.';
        statusError = false;
        sync();
        return;
      }
      closeDialog();
      if (res.document) adopt(res.document);
      status(`Extracted ${res.pageCount} page${res.pageCount === 1 ? '' : 's'} into ${res.name}. ${d.name} is unchanged.`);
      showDialog({
        title: 'Extracted PDF saved',
        icon: 'file-output',
        ok: null,
        fields: () => [
          F.note(`Saved ${res.name} (${res.pageCount} page${res.pageCount === 1 ? '' : 's'}). ${d.name} was not modified.`),
          ...res.warnings.map((w) => F.note(w, { warn: true })),
        ],
      });
    } catch (err) {
      busy = false;
      statusText = `Extract failed: ${detail(err)}. No file was written.`;
      statusError = true;
      sync();
    }
  };

  const ui = h('div', { class: 'org-import' },
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Pages to extract (1-based)'), rangeInput),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Output file name'), nameInput),
    previewEl, stateEl,
    h('div', { class: 'org-import__row' }, extractBtn));

  sync();
  showDialog({ title: 'Extract Pages', icon: 'file-output', ok: null, fields: () => [F.node(() => ui), F.note(PRESERVE_NOTE, { warn: true })] });
}
