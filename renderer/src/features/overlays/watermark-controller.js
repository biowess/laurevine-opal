// Watermark dialog controller: text/image source, placement pad & custom coordinates, rotation, opacity, size, 1-based page range,
// repeat tiling, live page preview, and local presets. Compact two-column layout built from the shared insert-ui.js blocks (styles: .wm-* in styles/dialogs.css).
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { storage } from '../../core/storage.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc } from '../../app/docs.js';
import { OVERLAY_FONTS } from '../../models/overlay.js';
import { documents, overlays as overlaysIpc } from '../../services/ipc.js';
import { colorSwatch } from '../../ui/color-picker.js';
import { parsePageRange } from '../organizer/import-pages.js';
import { dropZone, fileCard, formatBytes, section, slider, tabStrip } from './insert-ui.js';
import { DEFAULT_FONT, fontCss, fontName } from '../../../../shared/fonts.js';

const GRID = [['Top left', 'Top center', 'Top right'], [null, 'Center', null], ['Bottom left', 'Bottom center', 'Bottom right']]; // the export has no middle-left/right anchor: use Custom
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // main enforces the same cap
const QUICK_TEXT = ['CONFIDENTIAL', 'DRAFT', 'SAMPLE', 'DO NOT COPY'];
const DEFAULTS = { kind: 'text', text: 'CONFIDENTIAL', fontFamily: DEFAULT_FONT, color: '#26211d', pos: 'Center', customX: 50, customY: 50, size: 60, rotation: -45, opacity: 30, repeat: false, pages: '' };
const PRESETS_KEY = 'watermark:presets';
const MAX_PRESETS = 20;
const loadPresets = () => { const list = storage.get(PRESETS_KEY, []); return Array.isArray(list) ? list.slice(0, MAX_PRESETS) : []; };

function previewCenters(pw, ph, dw, dh, v) {
  if (v.repeat) {
    const stepX = Math.max(dw * 1.4, pw / 3, 48);
    const stepY = Math.max(dh * 1.8, ph / 4, 48);
    const cols = Math.min(8, Math.max(1, Math.ceil(pw / stepX)));
    const rows = Math.min(8, Math.max(1, Math.ceil(ph / stepY)));
    const sx = (pw - (cols - 1) * stepX) / 2;
    const sy = (ph - (rows - 1) * stepY) / 2;
    const pts = [];
    for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) pts.push([sx + c * stepX, sy + r * stepY]);
    return pts;
  }
  if (v.pos === 'Custom') return [[pw * (clamp(Number(v.customX) || 0, 0, 100) / 100), ph * (clamp(Number(v.customY) || 0, 0, 100) / 100)]];
  const m = Math.min(36, pw * 0.08, ph * 0.08);
  const cx = pw / 2;
  const cy = ph / 2;
  const map = {
    Center: [cx, cy],
    'Top left': [m + dw / 2, m + dh / 2],
    'Top center': [cx, m + dh / 2],
    'Top right': [pw - m - dw / 2, m + dh / 2],
    'Bottom left': [m + dw / 2, ph - m - dh / 2],
    'Bottom center': [cx, ph - m - dh / 2],
    'Bottom right': [pw - m - dw / 2, ph - m - dh / 2],
  };
  return [map[v.pos] ?? map.Center];
}

function validRange(text, max) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: true, pages: null, label: `All ${max} page${max === 1 ? '' : 's'}` };
  const pages = parsePageRange(raw, max);
  if (!pages) return { ok: false, pages: null, label: `Invalid page range (use 1-${max}, e.g. 1-3, 5)` };
  return { ok: true, pages, label: `${pages.length} of ${max} page${max === 1 ? '' : 's'} selected` };
}

export function openWatermarkDialog(preset = {}, presetName = '') {
  const d = activeDoc();
  if (!d || d.sample) { status('Open a PDF document to apply a watermark'); return; }

  const st = { ...DEFAULTS, ...Object.fromEntries(Object.entries(preset).filter(([, v]) => v != null)) };
  let picked = null;
  let previewUrl = null;
  let previewImg = null;
  let closed = false;
  let dlgApi = null;
  const revoke = () => { if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; } previewImg = null; };

  const pw = 612;
  const ph = 792;
  const scale = 224 / ph;
  const canvas = h('canvas', { class: 'wm-page', width: Math.round(pw * scale), height: Math.round(ph * scale), role: 'img', 'aria-label': 'Watermark preview' });
  const rangeInfo = h('p', { class: 'ins-page__size', 'aria-live': 'polite' });

  // Presets
  const presetSel = h('select', { class: 'input', 'aria-label': 'Saved presets' });
  const delBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
    if (!presetSel.value) return;
    storage.set(PRESETS_KEY, loadPresets().filter((p) => p.name !== presetSel.value));
    refreshPresets();
    status('Deleted local preset');
  } }, 'Delete');
  const refreshPresets = (selectedName = '') => {
    const list = loadPresets();
    presetSel.replaceChildren(
      h('option', { value: '' }, list.length ? 'Load a saved preset…' : 'No saved presets'),
      ...list.map((p) => h('option', { value: p.name, selected: p.name === selectedName }, p.name)),
    );
    delBtn.disabled = !presetSel.value;
  };
  refreshPresets(presetName);
  presetSel.onchange = () => {
    const p = loadPresets().find((x) => x.name === presetSel.value);
    if (!p) { delBtn.disabled = true; return; }
    const { name, ...rest } = p;
    openWatermarkDialog(rest, name);
  };
  const saveBtn = h('button', { class: 'btn', type: 'button', onclick: () => {
    const name = String(st.kind === 'text' ? st.text : 'Image watermark').trim().slice(0, 32) || 'Watermark';
    const label = `${name} (${st.pos}, ${st.opacity}%)`;
    const { pages, ...settings } = st; // the page range belongs to this document, not to a preset
    const list = loadPresets().filter((p) => p.name !== label);
    list.unshift({ name: label, ...settings });
    storage.set(PRESETS_KEY, list.slice(0, MAX_PRESETS));
    refreshPresets(label);
    status(`Saved local preset "${label}"`);
  } }, 'Save preset');
  const presetBar = h('div', { class: 'wm-presets' }, h('span', { class: 'ins-slider__label' }, 'Preset'), presetSel, saveBtn, delBtn);

  // Content: text or image
  const textIn = h('input', { class: 'input', type: 'text', value: st.text, maxlength: 1000, placeholder: 'Watermark text', 'aria-label': 'Watermark text', oninput: (e) => { st.text = e.target.value; refresh(); } });
  const chips = h('div', { class: 'wm-chips' }, QUICK_TEXT.map((t) => h('button', { class: 'ins-chip wm-chip', type: 'button', onclick: () => { st.text = t; textIn.value = t; refresh(); } }, t)));
  const fontSel = h('select', { class: 'input', 'aria-label': 'Font', onchange: (e) => { st.fontFamily = e.target.value; refresh(); } },
    OVERLAY_FONTS.map((f) => h('option', { value: f, selected: f === fontName(st.fontFamily) }, f)));
  const colorIn = colorSwatch({ value: /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : DEFAULTS.color, label: 'Color', auto: DEFAULTS.color, onChange: (c) => { st.color = c; refresh(); } });
  const textBlock = h('div', { class: 'wm-stack' },
    textIn, chips,
    h('div', { class: 'wm-fontrow' }, fontSel, colorIn),
    h('p', { class: 'hint ins-sec__sub' }, 'Characters missing from the chosen font export as "?". Use Amiri or Noto Sans Arabic for Arabic.'));

  const card = fileCard({ onReplace: () => choose() });
  const drop = dropZone({ title: 'Drop a PNG or JPEG here, or browse', hint: 'Logos and stamps · up to 20 MB', onBrowse: () => choose(), onFile: (file) => importFile(file) });
  const imageBlock = h('div', { class: 'wm-stack' }, card.el, drop.el);
  async function adopt(res) {
    const data = await overlaysIpc.readImage(d.id, res.assetId);
    if (closed) return;
    revoke();
    previewUrl = URL.createObjectURL(new Blob([data.bytes], { type: data.mime }));
    picked = { ...res, size: data.bytes.byteLength };
    drop.error('');
    card.set({ url: previewUrl, chips: [res.mime === 'image/png' ? 'PNG' : 'JPEG', `${res.width} × ${res.height} px`, formatBytes(picked.size)] });
    drop.el.classList.add('is-compact');
    const img = new Image();
    img.onload = () => { previewImg = img; refresh(); };
    img.src = previewUrl;
    refresh();
  }
  async function choose() {
    try {
      const res = await overlaysIpc.pickImage(d.id);
      if (!res.canceled) await adopt(res);
    } catch (err) { drop.error(err?.message ?? 'Could not load watermark image'); }
  }
  async function importFile(file) {
    if (!/^image\/(png|jpeg)$/.test(file.type)) { drop.error('Only PNG and JPEG images can be used.'); return; }
    if (file.size > MAX_IMAGE_BYTES) { drop.error('That image is larger than 20 MB.'); return; }
    try { await adopt(await overlaysIpc.saveImageBytes(d.id, new Uint8Array(await file.arrayBuffer()))); } catch (err) { drop.error(err?.message ?? 'Could not read that image'); }
  }
  const tabs = tabStrip({ label: 'Watermark type', tabs: [['text', 'Text', 'type'], ['image', 'Image', 'image']], value: st.kind, onChange: (v) => { st.kind = v; refresh(); } });

  // Appearance
  const sizeCtl = slider({ label: 'Size (% of page width)', unit: '%', min: 1, max: 200, value: st.size, onChange: (v) => { st.size = v; refresh(); } });
  const rotCtl = slider({ label: 'Rotation', unit: '°', min: -180, max: 180, value: st.rotation, onChange: (v) => { st.rotation = v; refresh(); } });
  const opCtl = slider({ label: 'Opacity', unit: '%', min: 0, max: 100, value: st.opacity, onChange: (v) => { st.opacity = v; refresh(); } });
  const tile = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: st.repeat, onchange: (e) => { st.repeat = e.target.checked; refresh(); } }), h('span', {}, 'Repeat across page (tile)'));

  // Placement: 3 x 3 pad (7 anchors), Custom coordinates, page range
  const cells = GRID.flat().map((name) => (name
    ? h('button', { class: 'ins-cell', type: 'button', role: 'radio', title: name, 'aria-label': name, dataset: { v: name }, onclick: () => { st.pos = name; refresh(); } }, h('i'))
    : h('span')));
  const customBtn = h('button', { class: 'btn', type: 'button', onclick: () => { st.pos = st.pos === 'Custom' ? 'Center' : 'Custom'; refresh(); } }, 'Custom…');
  const xyIn = (key, label) => {
    const box = h('input', { class: 'input', type: 'number', min: 0, max: 100, value: st[key], 'aria-label': `${label} position (%)`,
      oninput: (e) => { const n = e.target.valueAsNumber; if (Number.isFinite(n)) { st[key] = clamp(n, 0, 100); refresh(); } },
      onblur: (e) => { e.target.value = st[key]; } });
    return h('label', { class: 'wm-xy__f' }, h('span', {}, label), box);
  };
  const xy = h('div', { class: 'wm-xy' }, xyIn('customX', 'X %'), xyIn('customY', 'Y %'));
  const side = h('div', { class: 'ins-place__side wm-side' }, h('span', { class: 'ins-sec__sub' }, 'Position'), h('div', { class: 'ins-pad', role: 'radiogroup', 'aria-label': 'Position on page' }, cells), customBtn, xy);
  const pagesIn = h('input', { class: 'input', type: 'text', value: st.pages, placeholder: 'All pages, or e.g. 1-3, 5', 'aria-label': 'Page range', oninput: (e) => { st.pages = e.target.value; refresh(); } });
  const pagesField = h('label', { class: 'wm-stack' }, h('span', { class: 'ins-slider__label' }, 'Page range'), pagesIn);

  const drawPreview = () => {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const rot = (clamp(Number(st.rotation) || 0, -180, 180) * Math.PI) / 180;
    const sizePct = clamp(Number(st.size) || 60, 1, 200);
    ctx.save();
    ctx.scale(scale, scale);
    ctx.globalAlpha = clamp(Number(st.opacity), 0, 100) / 100;
    if (st.kind === 'image') {
      if (previewImg) {
        const dw = Math.max(12, pw * (sizePct / 100));
        const dh = Math.max(10, dw * (previewImg.naturalHeight / Math.max(1, previewImg.naturalWidth)));
        for (const [cx, cy] of previewCenters(pw, ph, dw, dh, st)) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rot);
          ctx.drawImage(previewImg, -dw / 2, -dh / 2, dw, dh);
          ctx.restore();
        }
      }
    } else {
      const txt = String(st.text ?? '').trim();
      if (txt) {
        const family = fontCss(st.fontFamily);
        if (!document.fonts.check(`100px ${family}`, txt)) document.fonts.load(`100px ${family}`, txt).then(drawPreview).catch(() => {});
        ctx.font = `100px ${family}`;
        const baseW = Math.max(1, ctx.measureText(txt).width);
        const fontSize = clamp(100 * (Math.max(16, pw * (sizePct / 100)) / baseW), 6, 300);
        ctx.font = `${fontSize}px ${family}`;
        const dw = ctx.measureText(txt).width;
        const dh = fontSize * 0.72;
        ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(st.color) ? st.color : DEFAULTS.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const [cx, cy] of previewCenters(pw, ph, dw, dh, st)) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rot);
          ctx.fillText(txt, 0, 0);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  };

  const refresh = () => {
    const r = validRange(st.pages, d.pages);
    rangeInfo.textContent = r.label;
    rangeInfo.classList.toggle('is-bad', !r.ok);
    pagesIn.setAttribute('aria-invalid', String(!r.ok));
    textBlock.hidden = st.kind !== 'text';
    imageBlock.hidden = st.kind !== 'image';
    for (const c of cells) if (c.dataset?.v) c.setAttribute('aria-checked', String(st.pos === c.dataset.v));
    customBtn.setAttribute('aria-pressed', String(st.pos === 'Custom'));
    xy.hidden = st.pos !== 'Custom' || st.repeat;
    side.inert = st.repeat; // tiling ignores the anchor
    side.classList.toggle('is-off', st.repeat);
    drawPreview();
    dlgApi?.update();
  };

  const root = h('div', { class: 'ins wm' },
    presetBar,
    h('div', { class: 'ins-grid' },
      h('div', { class: 'ins-col' },
        section('Content', tabs.el, textBlock, imageBlock),
        section('Appearance', sizeCtl.el, rotCtl.el, opCtl.el, tile)),
      h('div', { class: 'ins-col' },
        section('Placement',
          h('div', { class: 'ins-place' }, h('div', { class: 'wm-prev' }, canvas, rangeInfo), side),
          pagesField))));

  dlgApi = showDialog({
    title: 'Watermark',
    icon: 'stamp',
    ok: 'Apply',
    wide: true,
    cls: 'dlg--insert dlg--wm',
    foot: 'Saved as a new PDF copy; the original is never modified. Existing digital signatures are invalidated.',
    fields: () => [F.node(() => root)],
    valid: () => (st.kind === 'text' ? Boolean(String(st.text ?? '').trim()) : Boolean(picked)) && validRange(st.pages, d.pages).ok,
    onClose: () => { closed = true; revoke(); },
    done: async () => {
      const rInfo = validRange(st.pages, d.pages);
      if (!rInfo.ok) return;
      const payload = {
        kind: st.kind,
        position: st.pos,
        size: Number(st.size),
        rotation: Number(st.rotation),
        opacity: Number(st.opacity),
        repeat: Boolean(st.repeat),
        ...(st.pos === 'Custom' && { customX: Number(st.customX), customY: Number(st.customY) }),
        ...(rInfo.pages && { pages: rInfo.pages }),
        ...(st.kind === 'text'
          ? { text: String(st.text).slice(0, 1000), fontFamily: st.fontFamily, color: st.color }
          : { assetId: picked.assetId, mime: picked.mime, orientation: picked.orientation ?? 1 }),
      };
      try {
        const res = await documents.watermark(d.id, payload);
        if (res.canceled) { status('Watermark export canceled'); return; }
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Applied watermark to ${res.appliedPages} page${res.appliedPages === 1 ? '' : 's'} in ${res.name}${warn}`);
      } catch (err) {
        status(err?.message ?? 'Could not apply watermark');
      }
    },
  });
  refresh();
  if (st.kind === 'text') { textIn.focus(); textIn.select(); }
}
