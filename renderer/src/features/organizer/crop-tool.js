// Interactive page crop dialog for the Organizer: renders a real PDF.js page preview, overlays a draggable/resizable crop rectangle,
// converts screen coordinates to unrotated PDF points via features/annotations/coordinates.js, keeps one crop box per selected page,
// and returns { pages, cropBoxes, permanent } on confirmation (or null on cancel). rasterizeCrop() draws the pictures a permanent crop
// is built from. Nothing here mutates the PDF.
import { LIMITS } from '../../../../shared/contracts.js';
import { clamp, h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { status } from '../../core/bus.js';
import { icon } from '../../ui/icons.js';
import { fromViewport, normalizeRect } from '../annotations/coordinates.js';

const MIN_PT = 4;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const RASTER_DPI = 300;
const MAX_RASTER_PIXELS = 4096 * 4096;
const UNITS = { mm: { pt: 72 / 25.4, digits: 1, step: 1 }, in: { pt: 72, digits: 2, step: 0.05 }, pt: { pt: 1, digits: 1, step: 1 } };
const SIDES = [['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']]; // as seen on screen, so rotated pages read naturally
const NUDGE = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function clampPdfBox(box, bounds) {
  const [bx0, by0, bx1, by1] = bounds;
  let [x0, y0, x1, y1] = normalizeRect(box);
  x0 = clamp(x0, bx0, bx1 - MIN_PT);
  y0 = clamp(y0, by0, by1 - MIN_PT);
  x1 = clamp(x1, x0 + MIN_PT, bx1);
  y1 = clamp(y1, y0 + MIN_PT, by1);
  return [x0, y0, x1, y1];
}

function buildCropStage({ pdf, name, pages, firstPage, boxes, onChange }) {
  const multi = pages.length > 1;
  const maxW = multi ? clamp(window.innerWidth - 500, 240, 416) : clamp(window.innerWidth - 440, 260, 480); // arrows need room
  const maxH = clamp(window.innerHeight - 300, 240, 500);
  let unit = 'mm';
  let drag = null;
  let index = 0; // position in `pages` of the page on screen
  let wanted = 0; // the page last asked for; loading is async
  let scale, t, bounds, minPx, pdfBox, task; // all belong to the page on screen
  let canvas = h('canvas');

  const adjust = ([sx0, sy0, sx1, sy1], mode, dx, dy) => {
    if (mode === 'move') {
      const w = sx1 - sx0, hPx = sy1 - sy0;
      sx0 = clamp(sx0 + dx, 0, t.width - w);
      sy0 = clamp(sy0 + dy, 0, t.height - hPx);
      sx1 = sx0 + w;
      sy1 = sy0 + hPx;
    } else {
      if (mode.includes('w')) sx0 = clamp(sx0 + dx, 0, sx1 - minPx);
      if (mode.includes('e')) sx1 = clamp(sx1 + dx, sx0 + minPx, t.width);
      if (mode.includes('n')) sy0 = clamp(sy0 + dy, 0, sy1 - minPx);
      if (mode.includes('s')) sy1 = clamp(sy1 + dy, sy0 + minPx, t.height);
    }
    pdfBox = clampPdfBox(t.rectToPage([sx0, sy0, sx1, sy1]), bounds);
  };

  const setMargin = (side, px) => {
    const r = t.rectToScreen(pdfBox);
    if (side === 'top') adjust(r, 'n', 0, px - r[1]);
    else if (side === 'left') adjust(r, 'w', px - r[0], 0);
    else if (side === 'right') adjust(r, 'e', t.width - px - r[2], 0);
    else adjust(r, 's', 0, t.height - px - r[3]);
  };

  const shade = h('div', { class: 'org-crop__shade' });
  const boxEl = h('div', {
    class: 'org-crop__box', dataset: { mode: 'move' }, tabindex: '0', role: 'group',
    'aria-label': 'Crop frame. Arrow keys move it, Shift moves faster. Use the margin fields to resize.',
    onpointerdown: (e) => {
      const mode = e.target.dataset?.mode;
      if (!mode || e.button !== 0) return;
      e.preventDefault();
      boxEl.focus({ preventScroll: true });
      boxEl.setPointerCapture(e.pointerId);
      boxEl.classList.add('is-dragging');
      drag = { mode, x: e.clientX, y: e.clientY, start: t.rectToScreen(pdfBox) };
    },
    onpointermove: (e) => {
      if (!drag) return;
      adjust(drag.start, drag.mode, e.clientX - drag.x, e.clientY - drag.y);
      paint();
    },
    onpointerup: () => endDrag(),
    onpointercancel: () => endDrag(),
    onkeydown: (e) => {
      const dir = NUDGE[e.key];
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      const px = (e.shiftKey ? 10 : 1) * scale;
      adjust(t.rectToScreen(pdfBox), 'move', dir[0] * px, dir[1] * px);
      paint();
    },
  }, HANDLES.map((dir) => h('span', { class: `org-crop__handle org-crop__handle--${dir}`, dataset: { mode: dir }, 'aria-hidden': 'true' })));
  const endDrag = () => { drag = null; boxEl.classList.remove('is-dragging'); };

  const stage = h('div', { class: 'org-crop__stage' }, canvas, h('div', { class: 'org-crop__clip' }, shade), boxEl);
  const size = h('strong', { class: 'org-crop__size' });
  const area = h('span', { class: 'org-crop__meta' });
  const resetBtn = h('button', {
    class: 'btn', type: 'button',
    onclick: () => { pdfBox = [...bounds]; paint(); boxEl.focus({ preventScroll: true }); }, // a disabled button drops focus, and Escape with it
  }, 'Reset');
  const where = h('span', { class: 'org-crop__where', 'aria-live': 'polite' });
  const arrow = (step, label, ic) => h('button', {
    class: 'org-crop__nav', type: 'button', title: label, 'aria-label': label, hidden: !multi, onclick: () => go(step),
  }, icon(ic));
  const mat = h('div', { class: 'org-crop__mat', style: multi ? `min-height:${maxH + 24}px` : null }, // arrows stay put between page sizes
    arrow(-1, 'Previous page', 'chevron-left'), stage, arrow(1, 'Next page', 'chevron-right'));
  const preview = h('div', { class: 'org-crop' },
    h('div', { class: 'org-crop__caption' }, h('span', { class: 'org-crop__name', title: name }, name), where),
    mat,
    h('div', { class: 'org-crop__bar' }, h('div', { class: 'org-crop__readout' }, size, area), resetBtn));

  const inputs = {};
  const fields = SIDES.map(([side, label]) => {
    inputs[side] = h('input', {
      class: 'input', type: 'number', min: '0', step: UNITS[unit].step,
      oninput: (e) => {
        if (!Number.isFinite(e.target.valueAsNumber)) return;
        setMargin(side, e.target.valueAsNumber * UNITS[unit].pt * scale);
        paint(e.target); // leave the field being typed in alone
      },
      onchange: () => paint(),
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); paint(); } }, // Enter applies the value, it does not save
    });
    return h('label', { class: 'org-crop__margin' }, h('span', {}, label), inputs[side]);
  });
  const unitSel = h('select', {
    class: 'input', 'aria-label': 'Margin units',
    onchange: (e) => {
      unit = e.target.value;
      for (const input of Object.values(inputs)) input.step = UNITS[unit].step;
      paint();
    },
  }, Object.keys(UNITS).map((u) => h('option', { value: u, selected: u === unit }, u)));
  const margins = h('div', { class: 'org-crop__panel', role: 'group', 'aria-label': 'Margins' },
    h('div', { class: 'org-crop__panel-head' }, h('span', { class: 'org-crop__title' }, 'Margins'), unitSel),
    h('div', { class: 'org-crop__grid' }, fields));

  function paint(typing) {
    const [sx0, sy0, sx1, sy1] = t.rectToScreen(pdfBox);
    const rect = { left: `${sx0}px`, top: `${sy0}px`, width: `${Math.max(1, sx1 - sx0)}px`, height: `${Math.max(1, sy1 - sy0)}px` };
    Object.assign(boxEl.style, rect);
    Object.assign(shade.style, rect);
    const fmt = (px) => (Math.abs(px) / scale / UNITS[unit].pt).toFixed(UNITS[unit].digits);
    const px = { top: sy0, left: sx0, right: t.width - sx1, bottom: t.height - sy1 };
    for (const [side, input] of Object.entries(inputs)) if (input !== typing) input.value = fmt(px[side]);
    size.textContent = `${fmt(sx1 - sx0)} × ${fmt(sy1 - sy0)} ${unit}`;
    area.textContent = `${Math.round((100 * (sx1 - sx0) * (sy1 - sy0)) / (t.width * t.height))}% of page area`;
    const cropped = Object.values(px).some((v) => Math.abs(v) >= 0.05);
    resetBtn.disabled = !cropped;
    if (cropped) boxes.set(pages[index], pdfBox); else boxes.delete(pages[index]);
    const text = multi ? `Page ${pages[index]} · ${index + 1} of ${pages.length} · ${boxes.size} cropped` : `Page ${pages[index]}`;
    if (where.textContent !== text) where.textContent = text;
    onChange();
  }

  function show(proxy, i) {
    index = i;
    const base = proxy.getViewport({ scale: 1 });
    scale = Math.min(maxW / base.width, maxH / base.height, 1.5);
    const vp = proxy.getViewport({ scale });
    t = fromViewport(vp, 1);
    bounds = normalizeRect(vp.viewBox);
    minPx = Math.max(8, MIN_PT * scale);
    pdfBox = [...(boxes.get(pages[i]) ?? bounds)];

    const next = h('canvas', { class: 'org-crop__canvas' }); // a new canvas, as PDF.js cannot share one between renders
    const renderVp = proxy.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
    next.width = Math.max(1, Math.floor(renderVp.width));
    next.height = Math.max(1, Math.floor(renderVp.height));
    next.style.width = stage.style.width = `${t.width}px`;
    next.style.height = stage.style.height = `${t.height}px`;
    canvas.replaceWith(next);
    canvas = next;
    task?.cancel();
    task = proxy.render({ canvas, viewport: renderVp });
    task.promise.catch(() => { /* preview error handled by canvas staying blank */ });
    paint();
  }

  async function go(step) {
    wanted = (wanted + step + pages.length) % pages.length; // wraps, so an arrow never disables and drops focus
    const i = wanted;
    try {
      const proxy = await pdf.getPage(pages[i]);
      if (i === wanted) show(proxy, i);
    } catch {
      if (i !== wanted) return;
      wanted = index;
      status(`Page ${pages[i]} could not be read`);
    }
  }

  show(firstPage, 0);
  return { preview, margins, frame: boxEl };
}

const encode = (canvas, type) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode a page image'))), type, 0.92); // quality: JPEG only
});

/** Permanent crop: draws only the crop rectangle of each page, annotations included, as PNG or JPEG (whichever is smaller). */
export async function rasterizeCrop(pdf, pages, cropBoxes, onPage = () => {}) {
  const out = [];
  let total = 0;
  for (const [i, n] of pages.entries()) {
    onPage(i + 1);
    const page = await pdf.getPage(n);
    const cropBox = cropBoxes[i];
    const view = normalizeRect(page.view); // what is visible today, so an earlier crop is never undone
    const [x0, y0, x1, y1] = [Math.max(view[0], cropBox[0]), Math.max(view[1], cropBox[1]), Math.min(view[2], cropBox[2]), Math.min(view[3], cropBox[3])];
    if (!(x1 - x0 >= 1 && y1 - y0 >= 1)) throw new Error(`the crop box is outside page ${n}`);
    const at = (opts) => {
      const vp = page.getViewport({ rotation: 0, ...opts });
      return { vp, rect: normalizeRect([...vp.convertToViewportPoint(x0, y0), ...vp.convertToViewportPoint(x1, y1)]) };
    };
    const [l, t, r, b] = at({ scale: 1 }).rect;
    const scale = Math.min(RASTER_DPI / 72, Math.sqrt(MAX_RASTER_PIXELS / ((r - l) * (b - t))));
    const [left, top, right, bottom] = at({ scale }).rect;
    const canvas = h('canvas');
    canvas.width = Math.max(1, Math.floor(right - left));
    canvas.height = Math.max(1, Math.floor(bottom - top));
    try {
      await page.render({ canvas, viewport: at({ scale, offsetX: -left, offsetY: -top }).vp }).promise;
      const [png, jpg] = await Promise.all([encode(canvas, 'image/png'), encode(canvas, 'image/jpeg')]);
      const bytes = new Uint8Array(await (png.size <= jpg.size ? png : jpg).arrayBuffer());
      total += bytes.byteLength;
      if (total > LIMITS.MAX_PRINT_TOTAL_BYTES) throw new Error('too much to crop permanently at once; select fewer pages');
      out.push({ page: n, width: x1 - x0, height: y1 - y0, bytes });
    } finally {
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
  }
  return out;
}

/**
 * Opens the interactive crop dialog for `pages` (1-based source page numbers), each cropped on its own.
 * Resolves to `{ pages, cropBoxes, permanent }` (only the pages that were cropped, boxes in unrotated PDF points), or `null` if cancelled.
 */
export async function openCropDialog({ pdf, doc, pages }) {
  const firstPage = await pdf.getPage(pages[0]);
  const boxes = new Map(); // page number -> crop box; a page left at full size has no entry
  let stage = null;
  let form = null;
  let mode = 'standard';

  return new Promise((resolve) => {
    let confirmed = false;
    form = showDialog({
      title: 'Crop pages', icon: 'crop', ok: 'Save as new copy…', cls: 'dlg--crop',
      foot: 'Your original file stays unchanged.',
      valid: () => boxes.size > 0,
      fields: () => {
        const list = [
          F.node(() => {
            stage = buildCropStage({ pdf, name: doc.name, pages, firstPage, boxes, onChange: () => form?.update() });
            return stage.preview;
          }),
          F.node(() => stage.margins),
        ];
        if (pages.length > 1) list.push(F.note('Each page keeps its own crop; use the arrows to move between them. Pages left at full size are not changed.'));
        list.push(
          F.seg('mode', 'Crop mode', [['standard', 'Standard'], ['permanent', 'Permanent']], mode, { live: (v) => { mode = v; } }),
          F.note('Standard crop changes the visible page box (/CropBox) only; hidden content outside the crop area remains in the PDF and is not securely redacted. PDF user-space coordinates are preserved.', { warn: true, show: (v) => v.mode === 'standard' }),
          F.note('Permanent crop removes everything outside the rectangle from the new copy. Each cropped page becomes an image: its text is no longer selectable or searchable, and its links, annotations and form fields stop working.', { warn: true, show: (v) => v.mode === 'permanent' }),
          F.note(`Annotations and Research notes stay with ${doc.name}; the new copy starts without them.`),
        );
        return list;
      },
      done: () => { confirmed = true; },
      onClose: () => {
        setTimeout(() => {
          const cropped = pages.filter((n) => boxes.has(n));
          resolve(confirmed ? { pages: cropped, cropBoxes: cropped.map((n) => boxes.get(n)), permanent: mode === 'permanent' } : null);
        });
      },
    });
    stage.frame.focus(); // the confirm button starts disabled, so it cannot take focus
  });
}
