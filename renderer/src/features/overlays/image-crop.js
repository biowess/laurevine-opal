// Pure screen-space image crop math, CSS filter builder, and aspect-ratio presets for Opal image overlays.
// Crop is stored non-destructively as normalized [left, top, right, bottom] in 0..1 (screen orientation, y down).
import { clamp, h } from '../../core/dom.js';
import { DEFAULT_ADJUSTMENTS, DEFAULT_CROP } from '../../models/overlay.js';
import { rotateAbout } from './overlay-geometry.js';

export const ASPECT_RATIOS = Object.freeze([
  ['free', 'Free'],
  ['original', 'Original'],
  ['1:1', '1:1 Square'],
  ['4:3', '4:3'],
  ['16:9', '16:9'],
  ['3:2', '3:2'],
]);

export const IMAGE_PRESET_LABELS = Object.freeze([
  ['none', 'Original'],
  ['grayscale', 'Grayscale'],
  ['sepia', 'Sepia'],
  ['vivid', 'Vivid'],
  ['bw', 'High-Contrast B&W'],
]);

const RATIO_VALS = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9, '3:2': 3 / 2 };

export const isDefaultCrop = (c) => !c || (Math.abs(c[0]) < 1e-4 && Math.abs(c[1]) < 1e-4 && Math.abs(1 - c[2]) < 1e-4 && Math.abs(1 - c[3]) < 1e-4);

/** Given visible screen rect [x0, y0, x1, y1] and normalized crop [l, t, r, b], returns the full uncropped screen rect. */
export function fullFrameFromCrop([x0, y0, x1, y1], crop = DEFAULT_CROP) {
  const [l, t, r, b] = crop ?? DEFAULT_CROP;
  const cw = Math.max(0.02, r - l);
  const ch = Math.max(0.02, b - t);
  const fw = (x1 - x0) / cw;
  const fh = (y1 - y0) / ch;
  const fx0 = x0 - l * fw;
  const fy0 = y0 - t * fh;
  return [fx0, fy0, fx0 + fw, fy0 + fh];
}

/** Given full uncropped screen rect and normalized crop [l, t, r, b], returns the visible cropped screen rect. */
export function screenRectFromCrop([fx0, fy0, fx1, fy1], crop = DEFAULT_CROP) {
  const [l, t, r, b] = crop ?? DEFAULT_CROP;
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  return [fx0 + l * fw, fy0 + t * fh, fx0 + r * fw, fy0 + b * fh];
}

/** Snaps `crop` around its center to match `ratioKey` ('free'|'original'|'1:1'|'4:3'|'16:9'|'3:2') using fullRect dimensions. */
export function snapCropToAspect(crop, fullRect, ratioKey, naturalW, naturalH) {
  const [l, t, r, b] = crop ?? DEFAULT_CROP;
  if (ratioKey === 'free') return [l, t, r, b];
  const fw = Math.max(1, fullRect[2] - fullRect[0]);
  const fh = Math.max(1, fullRect[3] - fullRect[1]);
  const targetRatio = ratioKey === 'original' ? Math.max(1, naturalW) / Math.max(1, naturalH) : RATIO_VALS[ratioKey];
  if (!targetRatio) return [l, t, r, b];

  const cx = (l + r) / 2;
  const cy = (t + b) / 2;
  let wPx = (r - l) * fw;
  let hPx = (b - t) * fh;
  if (wPx / Math.max(1, hPx) > targetRatio) wPx = hPx * targetRatio;
  else hPx = wPx / targetRatio;

  let cw = Math.min(1, wPx / fw);
  let ch = Math.min(1, hPx / fh);
  if (cw * fw < 16 || ch * fh < 16) return [l, t, r, b];
  if (cw * fw / (ch * fh) > targetRatio + 0.001) cw = (ch * fh * targetRatio) / fw;
  if (cw * fw / (ch * fh) < targetRatio - 0.001) ch = (cw * fw / targetRatio) / fh;

  const nl = clamp(cx - cw / 2, 0, 1 - cw);
  const nt = clamp(cy - ch / 2, 0, 1 - ch);
  return [nl, nt, nl + cw, nt + ch].map((n) => Math.round(n * 10000) / 10000);
}

/** Computes updated { crop, screenRect } during an interactive crop drag in screen space. */
export function cropDragStep({ fullRect, startCrop, handle, deltaScreen, rotation = 0, aspectRatio = null, minPx = 16 }) {
  const [fx0, fy0, fx1, fy1] = fullRect;
  const fw = Math.max(1, fx1 - fx0);
  const fh = Math.max(1, fy1 - fy0);
  const [dx, dy] = rotation ? rotateAbout(deltaScreen, [0, 0], -rotation) : deltaScreen;
  const dfx = dx / fw;
  const dfy = dy / fh;
  let [l, t, r, b] = startCrop;
  const minW = Math.min(0.5, minPx / fw);
  const minH = Math.min(0.5, minPx / fh);

  if (handle === 'move') {
    const cw = r - l;
    const ch = b - t;
    l = clamp(l + dfx, 0, 1 - cw);
    t = clamp(t + dfy, 0, 1 - ch);
    r = l + cw;
    b = t + ch;
  } else {
    if (handle.includes('w')) l = clamp(l + dfx, 0, r - minW);
    if (handle.includes('e')) r = clamp(r + dfx, l + minW, 1);
    if (handle.includes('n')) t = clamp(t + dfy, 0, b - minH);
    if (handle.includes('s')) b = clamp(b + dfy, t + minH, 1);
    if (aspectRatio) {
      const horiz = handle.includes('w') || handle.includes('e');
      let cw = r - l;
      let ch = b - t;
      if (horiz) {
        ch = clamp((cw * fw) / (aspectRatio * fh), minH, 1);
        if (handle.includes('n')) t = clamp(b - ch, 0, b - minH);
        else b = clamp(t + ch, t + minH, 1);
        cw = ((b - t) * fh * aspectRatio) / fw;
        if (handle.includes('w')) l = clamp(r - cw, 0, r - minW);
        else r = clamp(l + cw, l + minW, 1);
      } else {
        cw = clamp((ch * fh * aspectRatio) / fw, minW, 1);
        if (handle.includes('w')) l = clamp(r - cw, 0, r - minW);
        else r = clamp(l + cw, l + minW, 1);
        ch = ((r - l) * fw) / (aspectRatio * fh);
        if (handle.includes('n')) t = clamp(b - ch, 0, b - minH);
        else b = clamp(t + ch, t + minH, 1);
      }
    }
  }
  const crop = [l, t, r, b].map((n) => Math.round(n * 10000) / 10000);
  return { crop, screenRect: screenRectFromCrop(fullRect, crop) };
}

/** Builds a CSS `filter` string for live 60fps preview of image adjustments. */
export function imageFilterCss(adj = DEFAULT_ADJUSTMENTS) {
  const { brightness = 100, contrast = 100, saturation = 100, preset = 'none' } = adj ?? DEFAULT_ADJUSTMENTS;
  const parts = [];
  const b = preset === 'vivid' ? Math.round(brightness * 1.04) : brightness;
  const c = preset === 'vivid' ? Math.round(contrast * 1.12) : preset === 'bw' ? Math.round(contrast * 1.45) : contrast;
  const s = preset === 'vivid' ? Math.round(saturation * 1.32) : saturation;
  if (b !== 100) parts.push(`brightness(${b}%)`);
  if (c !== 100) parts.push(`contrast(${c}%)`);
  if (s !== 100 && preset !== 'grayscale' && preset !== 'bw') parts.push(`saturate(${s}%)`);
  if (preset === 'grayscale' || preset === 'bw') parts.push('grayscale(100%)');
  if (preset === 'sepia') parts.push('sepia(85%)');
  return parts.join(' ') || 'none';
}

export function ratioValue(key, naturalW, naturalH) {
  if (key === 'free') return null;
  if (key === 'original') return Math.max(1, naturalW) / Math.max(1, naturalH);
  return RATIO_VALS[key] ?? null;
}

/** Builds the DOM children for an image/signature overlay (crop ghost, CSS filters, flips). */
export function buildImageChildren(rec, url, boxRect, cropOverride) {
  const isSig = rec.type === 'signature';
  if (!url) return [h('div', { class: 'olayer__content is-placeholder' }, isSig ? 'Loading signature…' : 'Loading image…')];
  const crop = cropOverride ?? rec.crop ?? DEFAULT_CROP;
  const [cl, ct, cr, cb] = crop;
  const cw = Math.max(0.02, cr - cl), ch = Math.max(0.02, cb - ct);
  const sx = rec.flipX ? -1 : 1, sy = rec.flipY ? -1 : 1;
  const filter = rec.type === 'image' ? imageFilterCss(rec.adjustments) : 'none';
  const out = [];
  if (cropOverride) {
    const [fx0, fy0, fx1, fy1] = fullFrameFromCrop(boxRect, crop);
    const ghostStyle = `left:${fx0 - boxRect[0]}px;top:${fy0 - boxRect[1]}px;width:${fx1 - fx0}px;height:${fy1 - fy0}px;filter:${filter};transform:scale(${sx},${sy});`;
    out.push(h('img', { class: 'olayer__crop-ghost', src: url, alt: '', draggable: false, style: ghostStyle }));
  }
  const imgStyle = `width:${(100 / cw).toFixed(3)}%;height:${(100 / ch).toFixed(3)}%;left:${(-cl / cw) * 100}%;top:${(-ct / ch) * 100}%;opacity:${rec.opacity ?? 1};filter:${filter};`;
  out.push(h('div', { class: 'olayer__imgwrap', style: sx < 0 || sy < 0 ? `transform:scale(${sx},${sy});` : '' },
    h('img', { class: 'olayer__img', src: url, alt: isSig ? 'Visual signature (not cryptographically signed)' : 'Inserted image', draggable: false, style: imgStyle })));
  return out;
}

/** Applies one interactive crop pointer move in screen space and returns updated { draftCrop, draftRect }. */
export function stepCropDrag(d, L, p) {
  const rawH = d.handle?.startsWith('crop:') ? d.handle.slice(5) : 'move';
  const mirror = (n, fx, fy) => (n === 'move' ? 'move' : [...n].map((ch) => (fx && ch === 'w' ? 'e' : fx && ch === 'e' ? 'w' : fy && ch === 'n' ? 's' : fy && ch === 's' ? 'n' : ch)).join(''));
  const dx = (p[0] - d.start[0]) * (d.crop.flipX && rawH !== 'move' ? -1 : 1);
  const dy = (p[1] - d.start[1]) * (d.crop.flipY && rawH !== 'move' ? -1 : 1);
  const step = cropDragStep({
    fullRect: d.crop.fullScreen, startCrop: d.crop.startCrop,
    handle: mirror(rawH, d.crop.flipX, d.crop.flipY),
    deltaScreen: [dx * (rawH === 'move' && d.crop.flipX ? -1 : 1), dy * (rawH === 'move' && d.crop.flipY ? -1 : 1)],
    rotation: d.rotation, aspectRatio: d.crop.aspectRatio,
  });
  return { draftCrop: step.crop, draftRect: L.t.rectToPage(step.screenRect) };
}
