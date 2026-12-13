// Shared formatting, validation, preset bar, compact typography/margin controls, and HiDPI live PDF.js preview
// used by both the Header & Footer dialog (page-furniture-controller.js) and Page Numbering dialog (page-numbers-controller.js).
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { storage } from '../../core/storage.js';
import { OVERLAY_FONTS } from '../../models/overlay.js';
import { renderPageAtScale } from '../../pdf/page-renderer.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { colorSwatch } from '../../ui/color-picker.js';
import { icon } from '../../ui/icons.js';
import { fromViewport } from '../annotations/coordinates.js';
import { parsePageRange } from '../organizer/import-pages.js';
import { fontCss, fontName } from '../../../../shared/fonts.js';

const MAX_PREVIEW_W = 260;
const MAX_PREVIEW_H = 316;
const MAX_CACHE = 10;

export function previewDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function toRoman(num, upper) {
  if (num <= 0) return String(num);
  const table = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let n = Math.min(num, 3999);
  let out = '';
  for (const [val, sym] of table) while (n >= val) { out += sym; n -= val; }
  return upper ? out.toUpperCase() : out;
}

export function toAlpha(num) {
  if (num <= 0) return String(num);
  let n = num;
  let out = '';
  while (n > 0) { n -= 1; out = String.fromCharCode(97 + (n % 26)) + out; n = Math.floor(n / 26); }
  return out;
}

export function formatNum(num, format) {
  if (format === 'i') return toRoman(num, false);
  if (format === 'I') return toRoman(num, true);
  if (format === 'a') return toAlpha(num);
  return String(num);
}

export function validRange(text, max) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: true, pages: null, label: `All ${max} page${max === 1 ? '' : 's'}` };
  const pages = parsePageRange(raw, max);
  if (!pages) return { ok: false, pages: null, label: `Invalid range (use 1-${max}, e.g. 1-3, 5)` };
  return { ok: true, pages, label: `${pages.length} of ${max} page${max === 1 ? '' : 's'}` };
}

export const hasBandText = (slots) => Boolean(slots && ['left', 'center', 'right'].some((k) => String(slots[k] ?? '').trim()));

export function suggestedPdfName(docName, suffix) {
  const stem = String(docName ?? 'document').replace(/\.pdf$/i, '').replace(/[\\/\u0000-\u001f\u007f]+/g, '_').trim() || 'document';
  const tail = ` ${suffix}.pdf`;
  return `${stem.slice(0, Math.max(1, 240 - tail.length))}${tail}`;
}

export function docStem(docName) {
  return String(docName ?? 'Document').replace(/\.pdf$/i, '').trim() || 'Document';
}

export function createPresetBar({ storageKey, maxPresets = 20, builtins = [], initialSelected = '', makeLabel, getSnapshot, onSelect }) {
  const loadSaved = () => { const list = storage.get(storageKey, []); return Array.isArray(list) ? list.slice(0, maxPresets) : []; };
  const sel = h('select', { class: 'input', 'aria-label': 'Templates and saved presets' });
  const delBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
    if (!sel.value.startsWith('saved:')) return;
    const name = sel.value.slice(6);
    storage.set(storageKey, loadSaved().filter((p) => p.name !== name));
    refresh('');
    status(`Deleted preset "${name}"`);
  } }, 'Delete');

  function refresh(selectedKey = sel.value) {
    const saved = loadSaved();
    sel.replaceChildren(
      h('option', { value: '' }, 'Choose a template or preset…'),
      ...builtins.map((b) => h('option', { value: `builtin:${b.id}`, selected: selectedKey === `builtin:${b.id}` }, b.label)),
      ...saved.map((p) => h('option', { value: `saved:${p.name}`, selected: selectedKey === `saved:${p.name}` }, `Saved: ${p.name}`)),
    );
    delBtn.disabled = !sel.value.startsWith('saved:');
  }

  sel.onchange = () => {
    const val = sel.value;
    delBtn.disabled = !val.startsWith('saved:');
    if (val.startsWith('builtin:')) {
      const b = builtins.find((x) => x.id === val.slice(8));
      if (b) onSelect(b.apply(), val);
    } else if (val.startsWith('saved:')) {
      const p = loadSaved().find((x) => x.name === val.slice(6));
      if (p) { const { name: _n, ...rest } = p; onSelect(rest, val); }
    }
  };

  const saveBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
    const label = makeLabel();
    const list = loadSaved().filter((p) => p.name !== label);
    list.unshift({ name: label, ...getSnapshot() });
    storage.set(storageKey, list.slice(0, maxPresets));
    refresh(`saved:${label}`);
    status(`Saved preset "${label}"`);
  } }, 'Save preset');

  refresh(initialSelected);
  return {
    el: h('div', { class: 'wm-presets pf-presets' }, h('span', { class: 'ins-slider__label' }, 'Preset'), sel, saveBtn, delBtn),
    clearSelection: () => { sel.value = ''; delBtn.disabled = true; },
  };
}

export function createTypographyControls(st, onUpdate) {
  const isBold = () => st.fontStyle === 'bold' || st.fontStyle === 'boldItalic';
  const isItalic = () => st.fontStyle === 'italic' || st.fontStyle === 'boldItalic';
  const setStyle = (b, i) => {
    st.fontStyle = b ? (i ? 'boldItalic' : 'bold') : (i ? 'italic' : 'normal');
    paint();
    onUpdate();
  };

  const fontSel = h('select', { class: 'input pf-font-sel', 'aria-label': 'Font family', onchange: (e) => { st.fontFamily = e.target.value; onUpdate(); } },
    OVERLAY_FONTS.map((f) => h('option', { value: f, selected: f === fontName(st.fontFamily) }, f)));
  const boldBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Bold', 'aria-label': 'Bold', onclick: () => setStyle(!isBold(), isItalic()) }, icon('bold', 'ic--sm'));
  const italicBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Italic', 'aria-label': 'Italic', onclick: () => setStyle(isBold(), !isItalic()) }, icon('italic', 'ic--sm'));
  const sizeIn = h('input', { class: 'input pf-size-in', type: 'number', min: 6, max: 72, value: st.fontSize, 'aria-label': 'Font size (pt)',
    oninput: (e) => { const n = e.target.valueAsNumber; if (Number.isFinite(n)) { st.fontSize = clamp(n, 6, 72); onUpdate(); } },
    onblur: (e) => { e.target.value = st.fontSize; } });
  const colorIn = colorSwatch({ value: /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : '#26211d', label: 'Text color', auto: '#26211d', onChange: (c) => { st.color = c; onUpdate(); } });

  const marginIn = (key, label) => {
    const inp = h('input', { class: 'input pf-num-in', type: 'number', min: 0, max: 200, value: st[key], 'aria-label': `${label} (pt)`,
      oninput: (e) => { const n = e.target.valueAsNumber; if (Number.isFinite(n)) { st[key] = clamp(n, 0, 200); onUpdate(); } },
      onblur: (e) => { e.target.value = st[key]; } });
    return { inp, el: h('label', { class: 'pf-unit-field' }, h('span', { class: 'field__label' }, label), h('div', { class: 'pf-unit-box' }, inp, h('span', { class: 'pf-unit' }, 'pt'))) };
  };
  const mx = marginIn('marginX', 'Side margin');
  const my = marginIn('marginY', 'Top / Bottom margin');

  function paint() {
    fontSel.value = fontName(st.fontFamily);
    boldBtn.setAttribute('aria-pressed', String(isBold()));
    italicBtn.setAttribute('aria-pressed', String(isItalic()));
    sizeIn.value = st.fontSize;
    colorIn.value = /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : '#26211d';
    mx.inp.value = st.marginX;
    my.inp.value = st.marginY;
  }
  paint();

  return {
    el: h('div', { class: 'pf-stack' },
      h('div', { class: 'pf-fmtbar' }, fontSel, h('div', { class: 'pf-style-btns' }, boldBtn, italicBtn),
        h('div', { class: 'pf-unit-box pf-size-box' }, sizeIn, h('span', { class: 'pf-unit' }, 'pt')), colorIn),
      h('div', { class: 'pf-margins' }, mx.el, my.el)),
    sync: paint,
  };
}

export function createPageFurniturePreview({ doc, initialPage = 1, defaultZoom = 'full' }) {
  const cache = new Map(); // pageNum -> { pw, ph, boxes, raster, scale }
  let previewPage = clamp(initialPage, 1, doc.pages);
  let zoomMode = defaultZoom; // 'full' | 'header' | 'footer'
  let showGuides = true;
  let closed = false;
  let abort = null;
  let lastState = null;

  const canvas = h('canvas', { class: 'pf-canvas', role: 'img', 'aria-label': 'Live PDF page preview' });
  const pageLabel = h('span', { class: 'pf-pager__label' });
  const prevBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Previous page', 'aria-label': 'Previous page', onclick: () => step(-1) }, icon('chevron-left', 'ic--sm'));
  const nextBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Next page', 'aria-label': 'Next page', onclick: () => step(1) }, icon('chevron-right', 'ic--sm'));
  const zoomBtns = [['full', 'Full'], ['header', 'Top'], ['footer', 'Bottom']].map(([mode, label]) =>
    h('button', { class: 'btn pf-zoom__btn', type: 'button', dataset: { z: mode }, onclick: () => { zoomMode = mode; paintToolbar(); if (lastState) draw(lastState); } }, label));
  const guidesBtn = h('button', { class: 'btn pf-guides-btn', type: 'button', title: 'Toggle margin guides', onclick: () => { showGuides = !showGuides; paintToolbar(); if (lastState) draw(lastState); } }, 'Guides');
  const rangeInfo = h('p', { class: 'ins-page__size pf-status', 'aria-live': 'polite' });
  const warnBox = h('p', { class: 'hint note note--warn pf-warn', hidden: true }, icon('triangle-alert', 'ic--sm'), h('span', {}));

  function paintToolbar() {
    prevBtn.disabled = previewPage <= 1;
    nextBtn.disabled = previewPage >= doc.pages;
    pageLabel.textContent = `${previewPage} / ${doc.pages}`;
    for (const b of zoomBtns) b.setAttribute('aria-pressed', String(b.dataset.z === zoomMode));
    guidesBtn.setAttribute('aria-pressed', String(showGuides));
  }

  function step(delta) {
    previewPage = clamp(previewPage + delta, 1, doc.pages);
    paintToolbar();
    if (lastState) draw(lastState);
  }

  async function ensurePage(pageNum) {
    if (cache.has(pageNum)) {
      const hit = cache.get(pageNum);
      cache.delete(pageNum);
      cache.set(pageNum, hit);
      return;
    }
    abort?.abort();
    abort = new AbortController();
    const { signal } = abort;
    try {
      const pdf = await loadPdf(doc.id);
      if (closed || signal.aborted) return;
      const page = await pdf.getPage(pageNum);
      const vp = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const t = fromViewport(vp, 1);
      const boxes = [];
      for (const it of items) {
        if (!it.str?.trim() || !Array.isArray(it.transform)) continue;
        const x = it.transform[4];
        const y = it.transform[5];
        const hPt = Math.max(4, it.height || Math.hypot(it.transform[0], it.transform[1]) || 10);
        const wPt = Math.max(2, it.width || 0);
        boxes.push(t.rectToScreen([x, y, x + wPt, y + hPt]));
      }
      page.cleanup();
      if (closed || signal.aborted) return;
      const dpr = Math.max(window.devicePixelRatio || 1, 2);
      const fitScale = Math.min(MAX_PREVIEW_W / vp.width, MAX_PREVIEW_H / vp.height);
      const targetScale = Math.min(1.25, Math.max(fitScale * 2.25, 0.9)) * dpr;
      const rendered = await renderPageAtScale(pdf, pageNum, { scale: targetScale, maxPixels: 2048 * 2048, background: '#ffffff', signal });
      if (closed || signal.aborted) { rendered.canvas.width = rendered.canvas.height = 0; return; }
      while (cache.size >= MAX_CACHE) {
        const oldestKey = cache.keys().next().value;
        const old = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (old?.raster) old.raster.width = old.raster.height = 0;
      }
      cache.set(pageNum, { pw: vp.width, ph: vp.height, boxes, raster: rendered.canvas, scale: rendered.scale });
      if (!closed && previewPage === pageNum && lastState) draw(lastState);
    } catch { /* fallback white page remains cleanly usable */ }
  }

  function draw(state) {
    lastState = state;
    const entry = cache.get(previewPage);
    if (!entry) ensurePage(previewPage);
    const pw = entry?.pw ?? 612;
    const ph = entry?.ph ?? 792;
    const boxes = entry?.boxes ?? [];
    const dpr = Math.max(window.devicePixelRatio || 1, 2);
    const fitScale = Math.min(MAX_PREVIEW_W / pw, MAX_PREVIEW_H / ph);
    const cssW = Math.max(120, Math.round(pw * fitScale));
    const cssH = Math.max(120, Math.round(ph * fitScale));
    const bufW = Math.round(cssW * dpr);
    const bufH = Math.round(cssH * dpr);
    if (canvas.width !== bufW || canvas.height !== bufH) { canvas.width = bufW; canvas.height = bufH; }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const viewScale = zoomMode === 'full' ? fitScale : fitScale * 2.25;
    const visW = cssW / viewScale;
    const visH = cssH / viewScale;
    const slot = state.activeSlot ?? 'center';
    const panX = zoomMode === 'full' ? 0 : (slot === 'left' ? 0 : slot === 'right' ? Math.max(0, pw - visW) : Math.max(0, (pw - visW) / 2));
    const panY = zoomMode === 'footer' ? Math.max(0, ph - visH) : 0;

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, bufW, bufH);
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cssW, cssH);
    if (entry?.raster) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const rs = entry.scale;
      ctx.drawImage(entry.raster, panX * rs, panY * rs, visW * rs, visH * rs, 0, 0, cssW, cssH);
    }
    ctx.scale(viewScale, viewScale);
    ctx.translate(-panX, -panY);

    const rInfo = validRange(state.pages, doc.pages);
    const targetList = rInfo.ok ? (rInfo.pages ?? Array.from({ length: doc.pages }, (_, i) => i + 1)) : [];
    const effective = state.excludeFirstPage ? targetList.filter((n) => n !== 1) : targetList;
    const seqIdx = effective.indexOf(previewPage);

    const marginX = clamp(Number(state.marginX) ?? 36, 0, 200);
    const marginY = clamp(Number(state.marginY) ?? 36, 0, 200);
    const fontSize = clamp(Number(state.fontSize) || 10, 6, 72);

    if (showGuides) {
      ctx.save();
      ctx.strokeStyle = 'rgba(240, 109, 32, 0.42)';
      ctx.lineWidth = 1 / viewScale;
      ctx.setLineDash([4 / viewScale, 3 / viewScale]);
      const line = (x0, y0, x1, y1) => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
      line(marginX, 0, marginX, ph);
      line(pw - marginX, 0, pw - marginX, ph);
      if (hasBandText(state.header) || state.activeBand === 'header') line(0, marginY, pw, marginY);
      if (hasBandText(state.footer) || state.activeBand === 'footer') line(0, ph - marginY, pw, ph - marginY);
      ctx.restore();
    }

    let hitCollision = false;
    if (seqIdx >= 0) {
      const startNum = Number.isSafeInteger(state.startNumber) && state.startNumber >= 0 ? state.startNumber : 1;
      const numStr = `${state.prefix ?? ''}${formatNum(startNum + seqIdx, state.numberFormat)}${state.suffix ?? ''}`;
      const totalLabel = formatNum(doc.pages, state.numberFormat);
      const dateStr = previewDate();
      const weight = state.fontStyle === 'bold' || state.fontStyle === 'boldItalic' ? 'bold ' : '';
      const italic = state.fontStyle === 'italic' || state.fontStyle === 'boldItalic' ? 'italic ' : '';
      const color = /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : '#26211d';
      ctx.font = `${italic}${weight}${fontSize}px ${fontCss(state.fontFamily)}`;
      if (!document.fonts.check(ctx.font)) document.fonts.load(ctx.font).then(() => draw(state)).catch(() => {}); // canvas does not repaint by itself
      ctx.textBaseline = 'alphabetic';

      for (const [where, band] of [['header', state.header], ['footer', state.footer]]) {
        if (!hasBandText(band)) continue;
        const yPdf = where === 'header' ? Math.max(4, ph - marginY - fontSize * 0.8) : Math.min(ph - fontSize, marginY);
        const yCanvas = ph - yPdf;
        for (const align of ['left', 'center', 'right']) {
          const raw = String(band[align] ?? '').trim();
          if (!raw) continue;
          const text = raw.replace(/\{page\}/g, numStr).replace(/\{pages\}/g, totalLabel).replace(/\{date\}/g, dateStr);
          const tw = ctx.measureText(text).width;
          const xPdf = align === 'left' ? marginX : align === 'right' ? Math.max(marginX, pw - marginX - tw) : Math.max(0, (pw - tw) / 2);
          const slotBox = [xPdf, yCanvas - fontSize, xPdf + tw, yCanvas + fontSize * 0.2];
          const collided = boxes.some((b) => slotBox[0] < b[2] && slotBox[2] > b[0] && slotBox[1] < b[3] && slotBox[3] > b[1]);
          if (collided) {
            hitCollision = true;
            ctx.fillStyle = 'rgba(179, 38, 30, 0.16)';
            ctx.fillRect(xPdf - 2, yCanvas - fontSize, tw + 4, fontSize * 1.2);
          }
          ctx.fillStyle = color;
          ctx.fillText(text, xPdf, yCanvas);
        }
      }
    }
    ctx.restore();

    rangeInfo.classList.toggle('is-bad', !rInfo.ok);
    if (!rInfo.ok) rangeInfo.textContent = rInfo.label;
    else if (state.excludeFirstPage && previewPage === 1) rangeInfo.textContent = `${rInfo.label} · Page 1 skipped`;
    else if (seqIdx < 0) rangeInfo.textContent = `${rInfo.label} · Page ${previewPage} not in range`;
    else rangeInfo.textContent = `${rInfo.label} selected`;

    warnBox.hidden = !hitCollision;
    if (hitCollision) warnBox.lastElementChild.textContent = `Overlaps text on page ${previewPage}. Adjust margins or slot.`;
  }

  paintToolbar();
  const el = h('div', { class: 'pf-preview' },
    h('div', { class: 'pf-preview__bar' },
      h('div', { class: 'pf-pager' }, prevBtn, pageLabel, nextBtn),
      h('div', { class: 'seg pf-zoom', role: 'group', 'aria-label': 'Preview zoom' }, zoomBtns),
      guidesBtn),
    h('div', { class: 'pf-mat' }, canvas),
    rangeInfo,
    warnBox);

  return {
    el,
    render: draw,
    setZoom: (mode) => { zoomMode = mode; paintToolbar(); if (lastState) draw(lastState); },
    dispose: () => {
      closed = true;
      abort?.abort();
      for (const e of cache.values()) if (e?.raster) e.raster.width = e.raster.height = 0;
      cache.clear();
    },
  };
}
