// Image overlay insertion, preview, resize, reposition, and Opal-only replacement controller.
// Uses main-process native image selection (overlays.pickImage) and app-managed asset references.
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { icon } from '../../ui/icons.js';
import { overlays as overlaysIpc } from '../../services/ipc.js';
import { DEFAULT_ADJUSTMENTS, DEFAULT_CROP } from '../../models/overlay.js';
import { createPageTransform, fromViewport } from '../annotations/coordinates.js';
import { fullFrameFromCrop, isDefaultCrop } from './image-crop.js';
import { dropZone, fileCard, formatBytes, pagePreview, placementPad, section, slider } from './insert-ui.js';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // main enforces the same cap; checking here gives a clear message before reading a dropped file
const POSITIONS = ['Center', 'Top left', 'Top center', 'Top right', 'Bottom left', 'Bottom center', 'Bottom right'];
const DEFAULT_TRANSFORM = createPageTransform({ viewBox: [0, 0, 612, 792], rotation: 0, scale: 1 });

/** Places an image in screen-space [x0, y0, x1, y1] (y down) keeping its natural aspect ratio. */
export function placeImageRect(box, pos, widthPct, natW, natH) {
  const [x0, y0, x1, y1] = box;
  const pw = x1 - x0;
  const ph = y1 - y0;
  const margin = Math.min(36, pw * 0.08, ph * 0.08);
  const ratio = Math.max(1e-6, natH / Math.max(1, natW));
  let bw = clamp((pw * widthPct) / 100, 16, Math.max(16, pw - 8));
  let bh = bw * ratio;
  if (bh > ph - 8) {
    bh = Math.max(16, ph - 8);
    bw = bh / ratio;
  }
  if (bh < 12 && pw - 8 >= 12 / ratio) {
    bh = 12;
    bw = Math.min(pw - 8, bh / ratio);
  }
  const cx = x0 + (pw - bw) / 2;
  const cy = y0 + (ph - bh) / 2;
  const map = {
    Center: [cx, cy],
    'Middle left': [x0 + margin, cy],
    'Middle right': [x1 - margin - bw, cy],
    'Top left': [x0 + margin, y0 + margin],
    'Top center': [cx, y0 + margin],
    'Top right': [x1 - margin - bw, y0 + margin],
    'Bottom left': [x0 + margin, y1 - margin - bh],
    'Bottom center': [cx, y1 - margin - bh],
    'Bottom right': [x1 - margin - bw, y1 - margin - bh],
  };
  const [rawX, rawY] = map[pos] ?? map.Center;
  const rx = clamp(rawX, x0, Math.max(x0, x1 - bw));
  const ry = clamp(rawY, y0, Math.max(y0, y1 - bh));
  return [rx, ry, rx + bw, ry + bh];
}

/** Places an image using page transform `t` (screen -> PDF space) so aspect ratio and orientation match the viewed page. */
export function placeImageOnTransform(t, pos, widthPct, natW, natH) {
  const tr = t ?? DEFAULT_TRANSFORM;
  return tr.rectToPage(placeImageRect([0, 0, tr.width, tr.height], pos, widthPct, natW, natH));
}

export function mountImageOverlayTool({ repo, overlayLayer, activeDoc, pageViewport = null, onDirty = () => {}, activateSelect = () => {} }) {
  const transformOf = (docId, page) => overlayLayer.getLayer(docId, page)?.t ?? DEFAULT_TRANSFORM;

  function fitCenteredScreenRect(tr, sr, targetW, ratio) {
    const safeRatio = Math.max(1e-6, ratio);
    let bw = clamp(targetW, 16, Math.max(16, tr.width));
    let bh = bw * safeRatio;
    if (bh > tr.height) {
      bh = Math.max(10, tr.height);
      bw = Math.max(12, bh / safeRatio);
    }
    if (bh < 10 && tr.width >= 10 / safeRatio) {
      bh = 10;
      bw = Math.min(tr.width, bh / safeRatio);
    }
    const cx = clamp((sr[0] + sr[2]) / 2, bw / 2, Math.max(bw / 2, tr.width - bw / 2));
    const cy = clamp((sr[1] + sr[3]) / 2, bh / 2, Math.max(bh / 2, tr.height - bh / 2));
    return tr.rectToPage([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2]);
  }
  function requireReady() {
    const d = activeDoc();
    if (!d || d.sample) { status('Open a PDF document to insert images'); return null; }
    if (!repo.has(d.id)) { status('Overlays are still loading for this document'); return null; }
    return d;
  }

  function selectedImage(d) {
    const id = overlayLayer.selected(d.id);
    const cur = id && repo.get(d.id, id);
    if (!cur || cur.type !== 'image') {
      status('Select an Opal-inserted image on the page first (pre-existing PDF images cannot be replaced)');
      return null;
    }
    return cur;
  }

  function openInsertDialog() {
    const d = requireReady();
    if (!d) return;
    const st = { pos: 'Center', width: 40, rotation: 0, opacity: 100 };
    let picked = null; // { assetId, mime, width, height, orientation, size }
    let previewUrl = null;
    let closed = false;
    let dlgApi = null;
    const revoke = () => { if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; } };

    let pageTransform = overlayLayer.getLayer(d.id, d.page)?.t ?? null;
    const preview = pagePreview({ place: placeImageRect });
    const refresh = () => {
      const tr = overlayLayer.getLayer(d.id, d.page)?.t ?? pageTransform ?? DEFAULT_TRANSFORM;
      preview.set({ url: previewUrl, natW: picked?.width, natH: picked?.height, widthPct: st.width, pos: st.pos, opacity: st.opacity / 100, rotation: st.rotation, pageW: tr.width, pageH: tr.height });
      dlgApi?.update();
    };
    if (!pageTransform && pageViewport) {
      pageViewport(d.id, d.page).then((vp) => {
        if (closed || !vp) return;
        pageTransform = fromViewport(vp, 1);
        refresh();
      }).catch(() => {});
    }
    const card = fileCard({ onReplace: () => choose() });
    const drop = dropZone({
      title: 'Drop a PNG or JPEG here, or browse',
      hint: 'Photos, logos, stamps and scans · up to 20 MB',
      onBrowse: () => choose(),
      onFile: (file) => importFile(file),
    });
    async function adopt(res) {
      const data = await overlaysIpc.readImage(d.id, res.assetId);
      if (closed) return;
      revoke();
      previewUrl = URL.createObjectURL(new Blob([data.bytes], { type: data.mime }));
      picked = { ...res, size: data.bytes.byteLength };
      drop.error('');
      card.set({ url: previewUrl, chips: [res.mime === 'image/png' ? 'PNG' : 'JPEG', `${res.width} × ${res.height} px`, formatBytes(picked.size)] });
      drop.el.classList.add('is-compact');
      refresh();
    }
    async function choose() {
      try {
        const res = await overlaysIpc.pickImage(d.id);
        if (!res.canceled) await adopt(res);
      } catch (err) { drop.error(err?.message ?? 'Could not load selected image'); }
    }
    async function importFile(file) {
      if (!/^image\/(png|jpeg)$/.test(file.type)) { drop.error('Only PNG and JPEG images can be used.'); return; }
      if (file.size > MAX_IMAGE_BYTES) { drop.error('That image is larger than 20 MB.'); return; }
      try { await adopt(await overlaysIpc.saveImageBytes(d.id, new Uint8Array(await file.arrayBuffer()))); } catch (err) { drop.error(err?.message ?? 'Could not read that image'); }
    }

    const padCtl = placementPad({ value: st.pos, onChange: (v) => { st.pos = v; refresh(); } });
    const widthCtl = slider({ label: 'Width (% of page)', unit: '%', min: 1, max: 100, value: st.width, onChange: (v) => { st.width = v; refresh(); } });
    const rotCtl = slider({ label: 'Rotation', unit: '°', min: -180, max: 180, step: 1, value: st.rotation, onChange: (v) => { st.rotation = v; refresh(); } });
    const opCtl = slider({ label: 'Opacity', unit: '%', min: 0, max: 100, value: st.opacity, onChange: (v) => { st.opacity = v; refresh(); } });
    const root = h('div', { class: 'ins' },
      h('div', { class: 'ins-grid' },
        h('div', { class: 'ins-col' }, section('Image', card.el, drop.el), section('Appearance', rotCtl.el, opCtl.el)),
        h('div', { class: 'ins-col' }, section('Placement',
          h('div', { class: 'ins-place' }, preview.el, h('div', { class: 'ins-place__side' }, h('span', { class: 'ins-sec__sub' }, 'Position'), padCtl.el)),
          widthCtl.el))),
      h('p', { class: 'hint note' }, icon('info', 'ic--sm'), h('span', {}, 'After inserting, drag the image to move it and drag a corner to resize it. Press Delete to remove it. Undo and Redo apply.')));

    dlgApi = showDialog({
      title: 'Insert Image',
      icon: 'image',
      ok: 'Insert image',
      wide: true,
      cls: 'dlg--insert',
      fields: () => [F.node(() => root)],
      valid: () => Boolean(picked) && st.width >= 1 && st.width <= 100,
      onClose: () => { closed = true; revoke(); },
      done: () => {
        if (!picked) return;
        const t = overlayLayer.getLayer(d.id, d.page)?.t ?? pageTransform;
        const rect = placeImageOnTransform(t, st.pos, Number(st.width) || 40, picked.width, picked.height);
        const rec = repo.add(d.id, {
          type: 'image',
          pageIndex: d.page - 1,
          rect,
          rotation: clamp(Number(st.rotation) || 0, -180, 180),
          opacity: clamp(st.opacity / 100, 0, 1),
          assetId: picked.assetId,
          mime: picked.mime,
          naturalWidth: picked.width,
          naturalHeight: picked.height,
          orientation: picked.orientation ?? 1,
        });
        onDirty(d.id);
        activateSelect();
        overlayLayer.select(d.id, rec.id, false);
        status('Inserted image overlay. Drag to move, drag a corner to resize, Delete to remove.');
      },
    });
  }

  async function replaceSelected() {
    const d = requireReady();
    if (!d) return;
    const cur = selectedImage(d);
    if (!cur) return;
    try {
      const res = await overlaysIpc.pickImage(d.id);
      if (res.canceled) return;
      const tr = transformOf(d.id, cur.pageIndex + 1);
      const sr = tr.rectToScreen(cur.rect);
      const ratio = res.height / Math.max(1, res.width);
      repo.update(d.id, cur.id, {
        assetId: res.assetId,
        mime: res.mime,
        naturalWidth: res.width,
        naturalHeight: res.height,
        orientation: res.orientation ?? 1,
        crop: [...DEFAULT_CROP],
        rect: fitCenteredScreenRect(tr, sr, Math.max(12, sr[2] - sr[0]), ratio),
      });
      onDirty(d.id);
      status('Replaced Opal image overlay');
    } catch (err) {
      status(err?.message ?? 'Could not replace image');
    }
  }

  function selected() {
    const d = activeDoc();
    const id = d && overlayLayer.selected(d.id);
    const rec = id && repo.get(d.id, id);
    return rec?.type === 'image' ? rec : null;
  }

  function updateSelected(patchFn) {
    const cur = selected();
    if (!cur) return null;
    const d = activeDoc();
    const patch = typeof patchFn === 'function' ? patchFn(cur) : patchFn;
    const next = repo.update(d.id, cur.id, patch);
    if (next) onDirty(d.id);
    return next;
  }

  function rotateSelected(deg) {
    return updateSelected((c) => ({ rotation: ((((c.rotation + deg + 180) % 360) + 360) % 360) - 180 }));
  }

  function flipSelected(axis) {
    return updateSelected((c) => (axis === 'x' ? { flipX: !c.flipX } : { flipY: !c.flipY }));
  }

  function setWidthPct(pct) {
    const cur = selected();
    if (!cur) return null;
    const d = activeDoc();
    const tr = transformOf(d.id, cur.pageIndex + 1);
    const sr = tr.rectToScreen(cur.rect);
    const ratio = (sr[3] - sr[1]) / Math.max(1, sr[2] - sr[0]);
    return updateSelected({ rect: fitCenteredScreenRect(tr, sr, (tr.width * Number(pct)) / 100, ratio) });
  }

  function setPosition(pos) {
    const cur = selected();
    if (!cur) return null;
    const d = activeDoc();
    const tr = transformOf(d.id, cur.pageIndex + 1);
    const sr = tr.rectToScreen(cur.rect);
    const effW = sr[2] - sr[0];
    const effH = sr[3] - sr[1];
    const widthPct = (effW / Math.max(1, tr.width)) * 100;
    return updateSelected({ rect: placeImageOnTransform(tr, pos, widthPct, effW, effH) });
  }

  function toggleCrop() {
    const cur = selected();
    if (!cur) return false;
    const d = activeDoc();
    if (overlayLayer.cropInfo(d.id)?.id === cur.id) { overlayLayer.exitCrop(true); return false; }
    return overlayLayer.enterCrop(d.id, cur.id);
  }

  function isCropping() {
    const d = activeDoc();
    return Boolean(d && overlayLayer.cropInfo(d.id));
  }

  function cropAspect() {
    const d = activeDoc();
    return (d && overlayLayer.cropInfo(d.id)?.aspectKey) ?? 'free';
  }

  function setCropAspect(key) {
    const d = activeDoc();
    if (!d) return false;
    if (!overlayLayer.cropInfo(d.id)) {
      const cur = selected();
      if (!cur || !overlayLayer.enterCrop(d.id, cur.id)) return false;
    }
    return overlayLayer.setCropAspect(d.id, key);
  }

  function resetCrop() {
    const cur = selected();
    if (!cur) return null;
    const d = activeDoc();
    if (overlayLayer.cropInfo(d.id)) overlayLayer.exitCrop(false);
    if (isDefaultCrop(cur.crop)) return cur;
    const L = overlayLayer.getLayer(d.id, cur.pageIndex + 1);
    const full = L ? L.t.rectToPage(fullFrameFromCrop(L.t.rectToScreen(cur.rect), cur.crop)) : fullFrameFromCrop(cur.rect, cur.crop);
    return updateSelected({ crop: [...DEFAULT_CROP], rect: full });
  }

  function resetSelected() {
    const cur = selected();
    if (!cur) return null;
    const d = activeDoc();
    if (overlayLayer.cropInfo(d.id)) overlayLayer.exitCrop(false);
    const tr = transformOf(d.id, cur.pageIndex + 1);
    const fullScreen = !isDefaultCrop(cur.crop)
      ? fullFrameFromCrop(tr.rectToScreen(cur.rect), cur.crop)
      : tr.rectToScreen(cur.rect);
    const ratio = cur.naturalHeight / Math.max(1, cur.naturalWidth);
    return updateSelected({
      crop: [...DEFAULT_CROP],
      rect: fitCenteredScreenRect(tr, fullScreen, Math.max(16, fullScreen[2] - fullScreen[0]), ratio),
      rotation: 0,
      flipX: false,
      flipY: false,
      opacity: 1,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
    });
  }

  function widthPctOf(cur) {
    if (!cur) return 40;
    const d = activeDoc();
    const tr = d ? transformOf(d.id, cur.pageIndex + 1) : DEFAULT_TRANSFORM;
    const sr = tr.rectToScreen(cur.rect);
    return Math.round(((sr[2] - sr[0]) / Math.max(1, tr.width)) * 100);
  }

  function resizeSelected() {
    const d = requireReady();
    if (!d) return;
    const cur = selectedImage(d);
    if (!cur) return;
    const tr = transformOf(d.id, cur.pageIndex + 1);
    const sr = tr.rectToScreen(cur.rect);
    const curPct = Math.round(((sr[2] - sr[0]) / Math.max(1, tr.width)) * 100);
    showDialog({
      title: 'Resize Image',
      icon: 'maximize-2',
      ok: 'Apply',
      fields: () => [
        F.num('width', 'Width (% of page)', clamp(curPct, 1, 100), { min: 1, max: 100, half: true }),
        F.num('rotation', 'Rotation (°)', Math.round(cur.rotation), { min: -180, max: 180, half: true }),
        F.rng('opacity', 'Opacity', Math.round((cur.opacity ?? 1) * 100)),
      ],
      valid: (v) => v.width >= 1 && v.width <= 100,
      done: (v) => {
        const ratio = cur.naturalHeight / Math.max(1, cur.naturalWidth);
        repo.update(d.id, cur.id, {
          rect: fitCenteredScreenRect(tr, sr, (tr.width * Number(v.width)) / 100, ratio),
          rotation: clamp(Number(v.rotation) || 0, -180, 180),
          opacity: clamp((Number(v.opacity) ?? 100) / 100, 0, 1),
        });
        onDirty(d.id);
      },
    });
  }

  function repositionSelected() {
    const d = requireReady();
    if (!d) return;
    const cur = selectedImage(d);
    if (!cur) return;
    const tr = transformOf(d.id, cur.pageIndex + 1);
    const sr = tr.rectToScreen(cur.rect);
    const widthPct = ((sr[2] - sr[0]) / Math.max(1, tr.width)) * 100;
    showDialog({
      title: 'Position Image',
      icon: 'move-horizontal',
      ok: 'Apply',
      fields: () => [F.sel('pos', 'Position', POSITIONS)],
      done: (v) => {
        const rect = placeImageOnTransform(tr, v.pos, widthPct, cur.naturalWidth, cur.naturalHeight);
        repo.update(d.id, cur.id, { rect });
        onDirty(d.id);
      },
    });
  }

  return {
    openInsertDialog, replaceSelected, resizeSelected, repositionSelected,
    selected, updateSelected, rotateSelected, flipSelected, setWidthPct, setPosition,
    toggleCrop, isCropping, cropAspect, setCropAspect, resetCrop, resetSelected, widthPctOf,
    applyCrop: () => overlayLayer.exitCrop(true),
    cancelCrop: () => overlayLayer.exitCrop(false),
    removeSelected: () => { const d = activeDoc(); return Boolean(d && overlayLayer.removeSelected(d.id)); },
  };
}
