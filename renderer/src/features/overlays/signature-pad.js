// Drawing pad of the Visual Signature dialog (signature-tool.js): smoothed ink, stroke-by-stroke undo, ink colour and weight. Strokes are kept as
// points, so changing colour or weight redraws the whole signature. The canvas backing store is a fixed 960 x 300 px (crisp when zoomed in the
// PDF); `trimCanvasToPngBytes` crops it to the ink for the overlay asset. Nothing is stored or sent from here.
import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

const W = 960, H = 300;
const INKS = [['Black ink', '#1b1a19'], ['Blue ink', '#1d3fbf']];
const WEIGHTS = [['Fine', 3.5], ['Medium', 6], ['Bold', 9]];

/** Crops the canvas to its non-transparent pixels (+4 px padding) and encodes a PNG. null when nothing is drawn. */
export async function trimCanvasToPngBytes(canvas) {
  const w = canvas.width, hPx = canvas.height;
  const { data } = canvas.getContext('2d').getImageData(0, 0, w, hPx);
  let minX = w, minY = hPx, maxX = -1, maxY = -1;
  for (let y = 0; y < hPx; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (data[(y * w + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const pad = 4;
  const sx = Math.max(0, minX - pad), sy = Math.max(0, minY - pad);
  const sw = Math.min(w - sx, maxX - minX + 1 + pad * 2), sh = Math.min(hPx - sy, maxY - minY + 1 + pad * 2);
  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) return null;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width: sw, height: sh };
}

/** onChange() runs after every stroke, undo, clear and style change. Returns { el, canvas, hasInk() }. */
export function createSignaturePad({ onChange }) {
  const canvas = h('canvas', { class: 'ins-ink__canvas', width: W, height: H, 'aria-label': 'Signature drawing area. Draw with a mouse, pen or finger.' });
  const g = canvas.getContext('2d');
  let strokes = [];
  let color = INKS[0][1];
  let weight = WEIGHTS[1][1];

  const style = () => Object.assign(g, { lineWidth: weight, lineCap: 'round', lineJoin: 'round', strokeStyle: color, fillStyle: color });
  const dot = ([x, y]) => { g.beginPath(); g.arc(x, y, weight / 2, 0, Math.PI * 2); g.fill(); };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  function drawStroke(pts) {
    if (pts.length === 1) { dot(pts[0]); return; }
    g.beginPath();
    g.moveTo(...pts[0]);
    for (let i = 1; i < pts.length - 1; i += 1) g.quadraticCurveTo(...pts[i], ...mid(pts[i], pts[i + 1]));
    g.lineTo(...pts.at(-1));
    g.stroke();
  }
  function redraw() {
    g.clearRect(0, 0, W, H);
    style();
    strokes.forEach(drawStroke);
    sync();
  }
  const sync = () => { // the guide fades out and the stroke actions switch on once there is ink
    el.classList.toggle('has-ink', strokes.length > 0);
    undo.disabled = clear.disabled = strokes.length === 0;
  };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height]; };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const pts = [at(e)];
    strokes.push(pts);
    sync();
    style();
    dot(pts[0]);
    const move = (ev) => {
      for (const s of ev.getCoalescedEvents?.() ?? [ev]) {
        const p = at(s), last = pts.at(-1);
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5) continue;
        pts.push(p);
        if (pts.length > 2) { g.beginPath(); g.moveTo(...mid(pts.at(-3), pts.at(-2))); g.quadraticCurveTo(...pts.at(-2), ...mid(pts.at(-2), pts.at(-1))); g.stroke(); }
        else { g.beginPath(); g.moveTo(...pts[0]); g.lineTo(...p); g.stroke(); }
      }
    };
    const stop = () => {
      for (const t of ['pointermove', 'pointerup', 'pointercancel']) canvas.removeEventListener(t, t === 'pointermove' ? move : stop);
      redraw(); // finishes the last segment with the same path the stored stroke will always be drawn with
      onChange();
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
  });

  const change = (fn) => () => { fn(); redraw(); onChange(); };
  const inks = INKS.map(([name, c]) => h('button', {
    class: 'ins-swatch', type: 'button', role: 'radio', title: name, 'aria-label': name, style: `--c:${c};`, dataset: { v: c },
    onclick: change(() => { color = c; paintTools(); }),
  }));
  const weights = WEIGHTS.map(([name, w]) => h('button', {
    class: 'ins-weight', type: 'button', role: 'radio', title: `${name} stroke`, 'aria-label': `${name} stroke`, dataset: { v: String(w) },
    onclick: change(() => { weight = w; paintTools(); }),
  }, h('i', { style: `height:${Math.max(2, w / 1.6)}px;` })));
  const paintTools = () => {
    for (const b of inks) { b.setAttribute('aria-checked', String(b.dataset.v === color)); b.tabIndex = b.dataset.v === color ? 0 : -1; }
    for (const b of weights) { b.setAttribute('aria-checked', String(Number(b.dataset.v) === weight)); b.tabIndex = Number(b.dataset.v) === weight ? 0 : -1; }
  };
  const undo = h('button', { class: 'btn btn--icon', type: 'button', title: 'Remove the last stroke', onclick: change(() => { strokes.pop(); }) }, icon('undo-2', 'ic--sm'), 'Undo');
  const clear = h('button', { class: 'btn btn--icon', type: 'button', onclick: change(() => { strokes = []; }) }, icon('eraser', 'ic--sm'), 'Clear');

  const el = h('div', { class: 'ins-ink' },
    h('div', { class: 'ins-ink__surface' }, canvas, h('div', { class: 'ins-ink__guide', 'aria-hidden': 'true' }, h('span', {}, '×'), h('em', {}, 'Sign here'))),
    h('div', { class: 'ins-ink__tools' },
      h('div', { class: 'ins-ink__group', role: 'radiogroup', 'aria-label': 'Ink colour' }, inks),
      h('div', { class: 'ins-ink__group', role: 'radiogroup', 'aria-label': 'Stroke weight' }, weights),
      h('span', { class: 'ins-ink__spacer' }), undo, clear));
  paintTools();
  sync();
  return { el, canvas, hasInk: () => strokes.length > 0 };
}
