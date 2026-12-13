// "More Colors" dialog: saturation/brightness square, hue slider, CURRENT/NEW preview, HEX / RGB / HSL fields, WCAG contrast on white and black,
// recent and standard colours. openMoreColors() stacks on top of whatever dialog is open (it lives inside that dialog's scrim, so the
// focus trap of app/dialog.js leaves it alone) and swallows its own keys, so Escape / Enter never reach the dialog underneath.
import { h, qs } from '../core/dom.js';
import { fadeOutScrim } from '../core/motion.js';
import { storage } from '../core/storage.js';
import { contrast, grade, hexToRgb, hslToRgb, hsvToRgb, inkOn, normalizeHex, rgbToHex, rgbToHsl, rgbToHsv } from './color.js';
import { icon } from './icons.js';

export const STANDARD_COLORS = Object.freeze(['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0']);
const RECENT_KEY = 'recentColors';
const MAX_RECENT = 10;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export const recentColors = () => { const l = storage.get(RECENT_KEY, []); return Array.isArray(l) ? l.map(normalizeHex).filter(Boolean).slice(0, MAX_RECENT) : []; };
export function pushRecent(hex) {
  const n = normalizeHex(hex);
  if (n) storage.set(RECENT_KEY, [n, ...recentColors().filter((c) => c !== n)].slice(0, MAX_RECENT));
}

export const canEyedrop = () => typeof window.EyeDropper === 'function';
/** Screen eyedropper (Chromium's EyeDropper API): resolves '#rrggbb', or null when cancelled. Call it straight from a click handler. */
export async function eyedrop() {
  try { return normalizeHex((await new window.EyeDropper().open()).sRGBHex); } catch { return null; }
}

const NS = 'http://www.w3.org/2000/svg';
const svg = (inner, cls) => { // trusted constant geometry, same stroke style as ui/icons.js
  const el = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: `ic ${cls ?? ''}` })) el.setAttribute(k, v);
  el.innerHTML = inner;
  return el;
};
export const pipetteIcon = (cls) => svg('<path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/>', cls);
export const banIcon = (cls) => svg('<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>', cls);

// Pointer drag over `el`: move(x, y) gets the pointer as 0-1 fractions of the element's box.
function drag(el, move) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.focus();
    el.setPointerCapture(e.pointerId);
    const at = (ev) => { const r = el.getBoundingClientRect(); move(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); };
    const stop = () => { for (const t of ['pointermove', 'pointerup', 'pointercancel']) el.removeEventListener(t, t === 'pointermove' ? at : stop); };
    at(e);
    el.addEventListener('pointermove', at);
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  });
}

/** Opens the dialog. onPick(hex) runs on Select, onCancel() on Cancel, Escape and the close button; focus returns to `opener` (default: the focused element). */
export function openMoreColors({ value = '#000000', onPick, onCancel, opener: from } = {}) {
  const orig = normalizeHex(value) ?? '#000000';
  let [H, S, V] = rgbToHsv(hexToRgb(orig));
  const hex = () => rgbToHex(hsvToRgb([H, S, V]));
  const opener = from ?? document.activeElement;
  const fromRgb = (rgb, hue) => { const [h0, s, v] = rgbToHsv(rgb); S = s; V = v; H = s && v ? h0 : (hue ?? H); };

  const knob = () => h('i', { class: 'cpd__knob' });
  const svKnob = knob(), hueKnob = knob();
  const sv = h('div', { class: 'cpd__sv', tabindex: 0, role: 'application', 'aria-label': 'Saturation and brightness. Arrow keys adjust; hold Shift for larger steps.' }, svKnob);
  const hue = h('div', { class: 'cpd__hue', tabindex: 0, role: 'slider', 'aria-label': 'Hue', 'aria-valuemin': '0', 'aria-valuemax': '360' }, hueKnob);
  drag(sv, (x, y) => { S = x * 100; V = (1 - y) * 100; render(); });
  drag(hue, (x) => { H = x * 360; render(); });
  sv.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const k = e.shiftKey ? 10 : 1;
    S = clamp(S + d[0] * k, 0, 100); V = clamp(V + d[1] * k, 0, 100); render();
  });
  hue.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!d) return;
    e.preventDefault();
    H = clamp(H + d * (e.shiftKey ? 10 : 1), 0, 360); render();
  });

  const cur = h('div', { class: 'cpd__half' }, h('span', {}, 'Current'));
  const fresh = h('div', { class: 'cpd__half' }, h('span', {}, 'New'));
  cur.style.setProperty('--c', orig);
  cur.classList.toggle('is-light', inkOn(orig) === '#000000');

  const hexIn = h('input', { class: 'input cpd__hex', type: 'text', maxlength: 7, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Hex color',
    oninput: () => { const n = normalizeHex(hexIn.value); if (n) { fromRgb(hexToRgb(n)); render(); } } });
  const eye = canEyedrop() && h('button', { class: 'btn btn--icon cpd__eye', type: 'button', title: 'Pick a color from the screen', 'aria-label': 'Eyedropper',
    onclick: async () => { const c = await eyedrop(); if (c) { fromRgb(hexToRgb(c)); render(); } } }, pipetteIcon());

  const group = (labels, limits, read) => {
    const ins = labels.map((l, i) => h('input', { class: 'input', type: 'number', min: limits[i][0], max: limits[i][1], step: 1, 'aria-label': l.replace(' %', ' percent'),
      oninput: () => { const v = ins.map((x) => x.valueAsNumber); if (v.every(Number.isFinite)) { read(v.map((n, j) => clamp(n, limits[j][0], limits[j][1]))); render(); } } }));
    return { ins, el: h('div', { class: 'cpd__trio' }, labels.map((l, i) => h('label', { class: 'cpd__num' }, h('span', {}, l), ins[i]))) };
  };
  const rgb = group(['R', 'G', 'B'], [[0, 255], [0, 255], [0, 255]], (v) => fromRgb(v));
  const hsl = group(['H', 'S %', 'L %'], [[0, 360], [0, 100], [0, 100]], (v) => fromRgb(hslToRgb(v), v[0]));

  const chip = (bg, label) => {
    const aa = h('span', { class: 'cpd__aa' }, 'Aa');
    aa.style.setProperty('--c', bg);
    const ratio = h('b', {}), verdict = h('span', { class: 'cpd__grade' });
    return { el: h('div', { class: 'cpd__contrast' }, aa, h('span', { class: 'cpd__on' }, label), ratio, verdict), aa, ratio, verdict, bg };
  };
  const chips = [chip('#ffffff', 'On white'), chip('#000000', 'On black')];

  const swatches = (list, title) => list.length > 0 && h('section', { class: 'cpd__sect' }, h('h3', { class: 'cpd__cap' }, title),
    h('div', { class: 'cpd__row' }, list.map((c) => {
      const b = h('button', { class: 'cpd__sw', type: 'button', title: c.toUpperCase(), 'aria-label': c.toUpperCase(), dataset: { v: c }, onclick: () => { fromRgb(hexToRgb(c)); render(); } });
      b.style.setProperty('--c', c);
      return b;
    })));

  function setVal(input, v) { if (document.activeElement !== input) input.value = String(v); } // a field being typed in is not overwritten
  function render() {
    const x = hex(), [r, g, b] = hexToRgb(x), l = rgbToHsl([r, g, b]);
    sv.style.setProperty('--c', `hsl(${H} 100% 50%)`);
    svKnob.style.left = `${S}%`; svKnob.style.top = `${100 - V}%`; svKnob.style.setProperty('--c', x);
    hueKnob.style.left = `${(H / 360) * 100}%`; hueKnob.style.setProperty('--c', `hsl(${H} 100% 50%)`);
    hue.setAttribute('aria-valuenow', String(Math.round(H)));
    fresh.style.setProperty('--c', x);
    fresh.classList.toggle('is-light', inkOn(x) === '#000000');
    setVal(hexIn, x.toUpperCase());
    [r, g, b].forEach((n, i) => setVal(rgb.ins[i], n));
    [l[0] % 360, l[1], l[2]].forEach((n, i) => setVal(hsl.ins[i], Math.round(i === 0 && S === 0 ? H : n)));
    for (const c of chips) { const ratio = contrast(x, c.bg); c.aa.style.color = x; c.ratio.textContent = ratio.toFixed(2); c.verdict.textContent = grade(ratio); c.verdict.dataset.ok = String(ratio >= 4.5); }
    for (const s of dlg.querySelectorAll('.cpd__sw')) s.setAttribute('aria-pressed', String(s.dataset.v === x));
    ok.disabled = false;
  }

  let marked = [];
  function close(picked) {
    if (scrim.inert) return; // already fading out
    fadeOutScrim(scrim);
    for (const el of marked) el.removeAttribute('aria-hidden');
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    if (picked) onPick?.(picked); else onCancel?.();
  }
  const select = () => { const out = hex(); pushRecent(out); close(out); };
  const cancel = () => close(null);
  const ok = h('button', { class: 'btn btn--primary', type: 'button', onclick: select }, 'Select');

  const dlg = h('div', { class: 'dlg cpd', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cpd-title', tabindex: -1 },
    h('header', { class: 'dlg__head' }, icon('palette'), h('h2', { class: 'dlg__title', id: 'cpd-title' }, 'More Colors'),
      h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: cancel }, icon('x'))),
    h('div', { class: 'cpd__body' },
      h('div', { class: 'cpd__pick' }, sv, hue),
      h('div', { class: 'cpd__side' },
        h('div', { class: 'cpd__preview', 'aria-hidden': 'true' }, cur, fresh),
        h('div', { class: 'cpd__field' }, h('span', { class: 'cpd__cap' }, 'Hex'), h('div', { class: 'cpd__hexrow' }, hexIn, eye)),
        h('div', { class: 'cpd__field' }, rgb.el),
        h('div', { class: 'cpd__field' }, hsl.el),
        h('div', { class: 'cpd__contrasts' }, chips.map((c) => c.el)))),
    h('div', { class: 'cpd__palettes' }, swatches(recentColors(), 'Recent'), swatches(STANDARD_COLORS, 'Standard')),
    h('footer', { class: 'dlg__foot' }, h('button', { class: 'btn', type: 'button', onclick: cancel }, 'Cancel'), ok));

  const scrim = h('div', { class: 'cp-scrim', onkeydown: (e) => {
    e.stopPropagation(); // nothing here reaches the dialog underneath or the global shortcuts
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); select(); }
    else if (e.key === 'Tab') {
      const ring = [...dlg.querySelectorAll('input, button, [tabindex="0"]')].filter((el) => !el.disabled);
      const edge = e.shiftKey ? ring[0] : ring.at(-1);
      if (document.activeElement === edge || document.activeElement === dlg) { e.preventDefault(); (e.shiftKey ? ring.at(-1) : ring[0]).focus(); }
    }
  } }, dlg);

  const parent = qs('.dlg-scrim'); // inside an open dialog: its focus trap accepts anything within its scrim
  const host = parent ?? qs('#app') ?? document.body;
  host.append(scrim);
  if (!parent) { marked = [...host.children].filter((el) => el !== scrim && el.id !== 'titlebar' && !el.hasAttribute('aria-hidden')); marked.forEach((el) => el.setAttribute('aria-hidden', 'true')); }
  render();
  hexIn.focus();
  hexIn.select();
  return { close: cancel };
}
