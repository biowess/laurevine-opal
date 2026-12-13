// Cross-document page insertion dialog for Organizer: pick another open PDF or open one via native dialog,
// preview lazy source thumbnails, select pages/ranges, choose destination index, preview resulting order,
// and confirm before writing a new copy. Never reads whole PDFs into renderer memory.
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { detail } from '../../app/docs.js';
import { closePdf, loadErrorText, loadPdf } from '../../pdf/pdf-engine.js';
import { documents } from '../../services/ipc.js';
import { mountThumbnails } from '../reader/thumbnails.js';

const IMPORT_NOTE = 'Only PDF page content is imported. Annotations and Research notes on both the target and source documents stay with their original files and are not copied.';

/** Parses "1-3, 5" into distinct 1-based page numbers within 1..max, or null if invalid/empty. */
export function parsePageRange(text, max) {
  const raw = String(text ?? '').replace(/\s+/g, '');
  if (!raw || !Number.isInteger(max) || max < 1) return null;
  const out = [];
  const seen = new Set();
  for (const part of raw.split(',')) {
    const m = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a > b || b > max) return null;
    for (let n = a; n <= b; n++) if (!seen.has(n)) { seen.add(n); out.push(n); }
  }
  return out.length ? out : null;
}

export function formatRanges(pages) {
  if (!pages.length) return '';
  const sorted = [...pages].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

function previewOrder(seq, insertAt, sourcePages) {
  const items = seq.map((n) => String(n));
  items.splice(insertAt, 0, ...sourcePages.map((n) => `Src ${n}`));
  return items.slice(0, 32).join(', ') + (items.length > 32 ? ', …' : '');
}

/**
 * Opens the cross-document page insertion dialog.
 * Resolves to `{ sourceId, sourcePages, insertAt, sourceName, cleanup }` on confirm, or `null` on cancel.
 * Caller must invoke `cleanup()` in a `finally` block after `pageOperation` completes.
 */
export function openImportPagesDialog({ targetDoc, targetOrder = null, defaultInsertAt = null, openDocs = [] }) {
  const seq = targetOrder ?? Array.from({ length: targetDoc.pages }, (_, i) => i + 1);
  const initialAt = clamp(defaultInsertAt ?? seq.length, 0, seq.length);
  const knownIds = new Set(openDocs.map((d) => d.id));
  const sources = openDocs.map((d) => ({ id: d.id, name: d.id === targetDoc.id ? `${d.name} (current)` : d.name }));
  const tempIds = new Set();

  let sourceId = sources.find((s) => s.id !== targetDoc.id)?.id ?? sources[0]?.id ?? '';
  let sourcePages = [];
  let insertAt = initialAt;
  let sourceMax = 0;
  let loadSeq = 0;
  let stopThumbs = null;
  let confirmed = false;

  const cleanup = () => {
    stopThumbs?.();
    stopThumbs = null;
    for (const id of tempIds) {
      closePdf(id);
      documents.close(id).catch(() => {});
    }
    tempIds.clear();
  };

  return new Promise((resolve) => {
    const srcSel = h('select', { class: 'input' });
    const openBtn = h('button', { class: 'btn', type: 'button' }, 'Open PDF…');
    const rangeInput = h('input', { class: 'input', type: 'text', placeholder: 'e.g. 1-3, 5', disabled: true });
    const allBtn = h('button', { class: 'btn', type: 'button', disabled: true }, 'All');
    const clearBtn = h('button', { class: 'btn', type: 'button', disabled: true }, 'Clear');
    const posSel = h('select', { class: 'input' }, [
      h('option', { value: '0', selected: initialAt === 0 }, `Beginning (before page ${seq[0]})`),
      ...seq.map((n, i) => h('option', { value: String(i + 1), selected: initialAt === i + 1 },
        `After position ${i + 1}${n !== i + 1 ? ` (was ${n})` : ''}${i + 1 === seq.length ? ' (end)' : ''}`)),
    ]);
    const thumbWrap = h('div', { class: 'org-import__thumbs' });
    const thumbHost = h('div', { class: 'org-import__grid' });
    const msgEl = h('p', { class: 'hint org-import__msg' }, 'Choose an open document or open a PDF file.');
    const orderEl = h('p', { class: 'hint org-import__preview' });
    thumbWrap.append(thumbHost, msgEl);

    let dlgEl = null;
    const okBtn = () => dlgEl?.querySelector('.dlg__foot .btn--primary');

    const syncButtons = () => {
      const valid = Boolean(sourceId && sourceMax > 0 && sourcePages.length > 0);
      const ok = okBtn();
      if (ok) ok.disabled = !valid;
      orderEl.textContent = valid
        ? `New copy: ${seq.length + sourcePages.length} pages (was ${seq.length}). Order: ${previewOrder(seq, insertAt, sourcePages)}`
        : `Target: ${targetDoc.name} (${seq.length} page${seq.length === 1 ? '' : 's'}).`;
    };

    const paintSelection = () => {
      const set = new Set(sourcePages);
      for (const btn of thumbHost.querySelectorAll('.thumb')) {
        const on = set.has(+btn.dataset.page);
        btn.classList.toggle('is-selected', on);
        btn.setAttribute('aria-pressed', String(on));
      }
      syncButtons();
    };

    const togglePage = (n) => {
      const set = new Set(sourcePages);
      if (!set.delete(n)) set.add(n);
      sourcePages = [...set].sort((a, b) => a - b);
      rangeInput.value = formatRanges(sourcePages);
      paintSelection();
    };

    const renderSourceOptions = () => {
      srcSel.replaceChildren(
        ...(!sources.length ? [h('option', { value: '' }, 'No open PDFs — click Open PDF…')] : []),
        ...sources.map((s) => h('option', { value: s.id, selected: s.id === sourceId }, s.name)),
      );
    };

    async function selectSource(id) {
      sourceId = id;
      sourceMax = 0;
      sourcePages = [];
      rangeInput.value = '';
      rangeInput.disabled = allBtn.disabled = clearBtn.disabled = true;
      stopThumbs?.();
      stopThumbs = null;
      thumbHost.replaceChildren();
      const seqId = ++loadSeq;
      if (!id) {
        msgEl.textContent = 'Choose an open document or open a PDF file.';
        msgEl.hidden = false;
        syncButtons();
        return;
      }
      msgEl.textContent = 'Loading source pages…';
      msgEl.hidden = false;
      syncButtons();
      try {
        const pdf = await loadPdf(id);
        if (seqId !== loadSeq) return;
        sourceMax = pdf.numPages;
        sourcePages = Array.from({ length: sourceMax }, (_, i) => i + 1);
        rangeInput.value = formatRanges(sourcePages);
        rangeInput.disabled = allBtn.disabled = clearBtn.disabled = false;
        msgEl.hidden = true;
        stopThumbs = mountThumbnails(thumbHost, { pdf, pages: sourceMax, go: togglePage, scroller: thumbWrap });
        paintSelection();
      } catch (err) {
        if (seqId !== loadSeq) return;
        msgEl.textContent = loadErrorText(err);
        msgEl.hidden = false;
        syncButtons();
      }
    }

    srcSel.onchange = () => selectSource(srcSel.value);
    posSel.onchange = () => { insertAt = Number(posSel.value); syncButtons(); };
    allBtn.onclick = () => { sourcePages = Array.from({ length: sourceMax }, (_, i) => i + 1); rangeInput.value = formatRanges(sourcePages); paintSelection(); };
    clearBtn.onclick = () => { sourcePages = []; rangeInput.value = ''; paintSelection(); };
    rangeInput.oninput = () => {
      const parsed = parsePageRange(rangeInput.value, sourceMax);
      sourcePages = parsed ?? [];
      paintSelection();
    };
    openBtn.onclick = async () => {
      try {
        const res = await documents.open();
        if (res.canceled) return;
        const info = res.document;
        if (!knownIds.has(info.id) && !sources.some((s) => s.id === info.id)) tempIds.add(info.id);
        if (!sources.some((s) => s.id === info.id)) sources.push({ id: info.id, name: info.name });
        sourceId = info.id;
        renderSourceOptions();
        await selectSource(info.id);
      } catch (err) {
        status(`Could not open source PDF: ${detail(err)}`);
      }
    };

    const ui = h('div', { class: 'org-import' },
      h('div', { class: 'org-import__row' }, srcSel, openBtn),
      thumbWrap,
      h('div', { class: 'org-import__row' }, rangeInput, allBtn, clearBtn),
      h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Insert at'), posSel),
      orderEl);

    renderSourceOptions();
    dlgEl = showDialog({
      title: 'Insert Pages from PDF',
      icon: 'file-input',
      ok: 'Save as new copy…',
      fields: () => [
        F.node(() => ui),
        F.note(IMPORT_NOTE, { warn: true }),
      ],
      done: () => { confirmed = true; },
      onClose: () => setTimeout(() => {
        if (!confirmed || !sourceId || !sourcePages.length) {
          cleanup();
          resolve(null);
          return;
        }
        const sourceName = sources.find((s) => s.id === sourceId)?.name ?? 'source PDF';
        resolve({ sourceId, sourcePages: [...sourcePages], insertAt, sourceName, cleanup });
      }),
    });
    selectSource(sourceId);
  });
}
