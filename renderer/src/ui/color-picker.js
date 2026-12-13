// Colour picker used wherever the app asks for a colour: a popover with Theme Colors (the five tints and shades of each base colour follow the theme
// chosen in Settings > Appearance), Standard and Recent colours, More Colors… (ui/color-dialog.js) and an Eyedropper.
//   colorSwatch({ value, onChange, auto, presets, label })  a swatch button for dialogs and panels; its .value is the current '#rrggbb'
//   bindColorPopover(button, { get, onPick, auto, presets }) makes any button open the popover (used by the ribbon's font colour)
//   openColorPopover({ anchor, value, auto, presets, onPick }) the popover itself; one at a time
// auto: the '#rrggbb' of the Automatic row (omit for no row). presets: { label, colors } adds a row of app-specific colours above the theme grid.
import { currentThemeId } from '../app/theme.js';
import { h, on, qs } from '../core/dom.js';
import { fadeOutEl } from '../core/motion.js';
import { findTheme, themePalette } from '../models/themes.js';
import { normalizeHex, shadeRamp } from './color.js';
import { STANDARD_COLORS, banIcon, canEyedrop, eyedrop, openMoreColors, pipetteIcon, pushRecent, recentColors } from './color-dialog.js';
import { icon } from './icons.js';

const STANDARD_NAMES = ['Dark Red', 'Red', 'Orange', 'Yellow', 'Light Green', 'Green', 'Light Blue', 'Blue', 'Dark Blue', 'Purple'];
let active = null; // { anchor, close }

export const closeColorPopover = () => active?.close();
export const colorPopoverOpenFor = (anchor) => active?.anchor === anchor;

export function openColorPopover({ anchor, value, auto, presets, onPick, onClose, keyboard = false }) {
  closeColorPopover();
  const cur = normalizeHex(value);
  const autoHex = normalizeHex(auto);
  const rows = []; // buttons per visual row, for the arrow keys
  const cell = (hex, name) => {
    const b = h('button', { class: 'cpick__sw', type: 'button', title: `${name ? name + ' · ' : ''}${hex.toUpperCase()}`, 'aria-label': `${name ?? 'Color'} ${hex.toUpperCase()}`, 'aria-pressed': String(hex === cur), onclick: () => pick(hex) });
    b.style.setProperty('--c', hex);
    return b;
  };
  const row = (cells, cls = 'cpick__row') => { rows.push(cells); return h('div', { class: cls }, cells); };
  const section = (title, ...body) => h('section', { class: 'cpick__sect' }, h('h3', { class: 'cpick__cap' }, title), body);
  const item = (ic, label, run) => { const b = h('button', { class: 'cpick__item', type: 'button', onclick: run }, ic, label); rows.push([b]); return b; };

  const palette = themePalette(findTheme(currentThemeId()));
  const ramps = palette.map((p) => shadeRamp(p.hex));
  const theme = () => h('div', { class: 'cpick__theme' }, // built in place below, so the arrow-key rows come out in visual order
    row(palette.map((p) => cell(p.hex, p.name))),
    h('div', { class: 'cpick__shades' }, [0, 1, 2, 3, 4].map((i) => row(palette.map((p, c) => cell(ramps[c][i], p.name)), 'cpick__row cpick__row--shade'))));
  const recent = recentColors();

  const parts = [
    autoHex && item(banIcon('ic--sm'), 'Automatic', () => pick(autoHex, false)),
    autoHex && h('div', { class: 'cpick__sep' }),
    presets?.colors?.length > 0 && section(presets.label, row(presets.colors.map((c) => cell(normalizeHex(c), null)))),
    section('Theme Colors', theme()),
    section('Standard Colors', row(STANDARD_COLORS.map((c, i) => cell(c, STANDARD_NAMES[i])))),
    recent.length > 0 && section('Recent Colors', row(recent.map((c) => cell(c, null)))),
    h('div', { class: 'cpick__sep' }),
    item(icon('palette', 'ic--sm'), 'More Colors…', () => { close(); openMoreColors({ value: cur ?? autoHex ?? '#000000', onPick: (hex) => onPick?.(hex), opener: anchor }); }),
    canEyedrop() && item(pipetteIcon('ic--sm'), 'Eyedropper', () => { const p = eyedrop(); close(false); p.then((c) => c && pick(c)); }),
  ];
  const el = h('div', { class: 'cpick', role: 'dialog', 'aria-label': 'Colors' }, parts);

  const host = qs('.dlg-scrim') ?? document.body; // inside an open dialog the focus trap of app/dialog.js accepts it
  host.append(el);
  anchor.setAttribute('aria-expanded', 'true');
  const place = () => {
    const r = anchor.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${r.bottom + 4 + el.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - el.offsetHeight - 4) : r.bottom + 4}px`;
  };
  place();

  function pick(hex, remember = true) {
    if (remember) pushRecent(hex);
    close();
    onPick?.(hex);
  }
  function close(refocus = true) {
    if (active?.el !== el) return;
    active = null;
    offs.forEach((off) => off());
    const had = el.contains(document.activeElement);
    fadeOutEl(el);
    anchor.removeAttribute('aria-expanded');
    if (refocus && had && anchor.isConnected) anchor.focus({ preventScroll: true });
    onClose?.();
  }
  const move = (e) => {
    const at = rows.findIndex((r) => r.includes(document.activeElement));
    const col = at < 0 ? 0 : rows[at].indexOf(document.activeElement);
    const to = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
    if (!to) return;
    e.preventDefault();
    const r = at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + to[0]));
    rows[r][Math.max(0, Math.min(rows[r].length - 1, to[0] ? col : col + to[1]))].focus();
  };
  const offs = [
    on(document, 'pointerdown', (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(false); }, true),
    on(document, 'keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }, true),
    on(el, 'mousedown', (e) => e.preventDefault()), // clicking a swatch must not steal focus (the text box being styled keeps its caret)
    on(el, 'keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); close(); } else move(e); }),
    on(window, 'blur', () => close(false)), on(window, 'resize', () => close(false)),
    on(window, 'scroll', (e) => { if (!el.contains(e.target)) close(false); }, true),
  ];
  active = { el, anchor, close };
  if (keyboard) (el.querySelector('.cpick__sw[aria-pressed="true"]') ?? rows[0][0]).focus({ preventScroll: true });
  return { el, close };
}

/** Makes `el` toggle the popover. get() gives the current colour; auto and presets may be values or functions returning them. */
export function bindColorPopover(el, { get, onPick, auto, presets }) {
  const val = (x) => (typeof x === 'function' ? x() : x);
  el.setAttribute('aria-haspopup', 'dialog');
  el.addEventListener('click', (e) => {
    if (colorPopoverOpenFor(el)) { closeColorPopover(); return; }
    openColorPopover({ anchor: el, value: get(), auto: val(auto), presets: val(presets), onPick, keyboard: e.detail === 0 });
  });
}

/** A swatch button showing a colour; clicking it opens the popover. onChange(hex) runs on every pick; el.value reads and sets the colour. */
export function colorSwatch({ value, onChange, auto, presets, label = 'Color', cls = '', disabled, title }) {
  let cur = normalizeHex(value) ?? '#000000';
  const el = h('button', { class: `cswatch${cls ? ` ${cls}` : ''}`, type: 'button', title: title ?? label, disabled }, h('i', { class: 'cswatch__chip' }));
  const paint = () => { el.style.setProperty('--c', cur); el.setAttribute('aria-label', `${label}: ${cur.toUpperCase()}`); };
  Object.defineProperty(el, 'value', { get: () => cur, set: (v) => { cur = normalizeHex(v) ?? cur; paint(); } });
  bindColorPopover(el, { get: () => cur, auto, presets, onPick: (hex) => { el.value = hex; onChange?.(cur); } });
  paint();
  return el;
}
