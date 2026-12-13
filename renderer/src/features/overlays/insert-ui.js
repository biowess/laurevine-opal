// Building blocks shared by the Insert Image and Visual Signature dialogs (image-overlay-tool.js, signature-tool.js): a tab strip, a drop zone,
// a file card, a slider with a number box, a 3 x 3 placement pad and a live miniature page. Plain DOM from h(); styles are `.ins-*` in
// styles/dialogs.css. Nothing here touches the repository or the main process: callers own the data and pass callbacks.
import { clamp, h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

export const PLACEMENTS = [
  ['Top left', 'Top center', 'Top right'],
  ['Middle left', 'Center', 'Middle right'],
  ['Bottom left', 'Bottom center', 'Bottom right'],
];
const PAGE = [0, 0, 612, 792]; // US Letter in points, only used to draw the miniature

export const formatBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Titled group of controls. */
export const section = (title, ...children) => h('section', { class: 'ins-sec' }, h('h3', { class: 'ins-sec__title' }, title), ...children);

/** Tab strip (WAI-ARIA tabs: arrow keys, Home and End move between tabs). tabs: [[value, label, iconName]]. Returns { el, set(value) }. */
export function tabStrip({ label, tabs, value, onChange }) {
  const btns = tabs.map(([val, text, ic]) => h('button', {
    class: 'ins-tab', type: 'button', role: 'tab', dataset: { v: val },
    onclick: () => pick(val),
  }, icon(ic, 'ic--sm'), h('span', {}, text)));
  const el = h('div', { class: 'ins-tabs', role: 'tablist', 'aria-label': label, onkeydown: (e) => {
    const i = btns.findIndex((b) => b === document.activeElement);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: btns.length - 1 }[e.key];
    if (i < 0 || next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const b = btns[(next + btns.length) % btns.length];
    b.focus();
    pick(b.dataset.v);
  } }, btns);
  function paint(v) { btns.forEach((b) => { const on = b.dataset.v === v; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }); }
  function pick(v) { paint(v); onChange(v); }
  paint(value);
  return { el, set: paint };
}

/** Drop zone for one PNG/JPEG: click or Enter/Space to browse, or drop a file. Errors show inline (role=alert). Returns { el, error(text) }. */
export function dropZone({ title, hint, onBrowse, onFile }) {
  const err = h('p', { class: 'ins-drop__err', role: 'alert', hidden: true });
  const el = h('div', { class: 'ins-drop' },
    h('button', { class: 'ins-drop__btn', type: 'button', onclick: onBrowse },
      h('span', { class: 'ins-drop__ic' }, icon('file-input')),
      h('span', { class: 'ins-drop__title' }, title),
      h('span', { class: 'ins-drop__hint' }, hint)),
    err);
  const over = (on) => el.classList.toggle('is-over', on);
  el.addEventListener('dragenter', (e) => { e.preventDefault(); over(true); });
  el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; over(true); });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) over(false); });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    over(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
  return { el, error: (text) => { err.textContent = text ?? ''; err.hidden = !text; } };
}

/** Card for a chosen image: thumbnail on a transparency checkerboard, facts as chips, and a Replace action. Returns { el, set({ url, chips }) }. */
export function fileCard({ onReplace, replaceLabel = 'Replace…' }) {
  const thumb = h('img', { class: 'ins-file__img', alt: '' });
  const chips = h('div', { class: 'ins-chips' });
  const el = h('div', { class: 'ins-file', hidden: true },
    h('div', { class: 'ins-file__thumb' }, thumb), chips,
    h('button', { class: 'btn', type: 'button', onclick: onReplace }, replaceLabel));
  return {
    el,
    set({ url, chips: list = [], alt = 'Selected image preview' }) {
      el.hidden = !url;
      if (!url) return;
      thumb.src = url;
      thumb.alt = alt;
      chips.replaceChildren(...list.map((c) => h('span', { class: 'ins-chip' }, c)));
    },
  };
}

/** Slider with a number box, kept in sync. Returns { el, set(value) }. */
export function slider({ label, min, max, step = 1, value, unit = '', onChange }) {
  const range = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const box = h('input', { class: 'input ins-num', type: 'number', min, max, step, value, 'aria-label': `${label} value` });
  const fill = () => range.style.setProperty('--fill', `${((range.value - min) / (max - min || 1)) * 100}%`);
  const set = (v) => { range.value = v; box.value = v; fill(); };
  range.addEventListener('input', () => { box.value = range.value; fill(); onChange(Number(range.value)); });
  box.addEventListener('input', () => {
    const v = box.valueAsNumber;
    if (!Number.isFinite(v)) return;
    range.value = clamp(v, min, max);
    fill();
    onChange(clamp(v, min, max));
  });
  box.addEventListener('blur', () => { box.value = range.value; });
  fill();
  return { el: h('div', { class: 'ins-slider' }, h('div', { class: 'ins-slider__label' }, label), h('div', { class: 'ins-slider__row' }, h('div', { class: 'rng' }, range), box, h('span', { class: 'ins-slider__unit', 'aria-hidden': 'true' }, unit))), set };
}

/** 3 x 3 placement pad (radio group, arrow keys move the choice). Returns { el, set(value) }. */
export function placementPad({ value, onChange }) {
  const cells = PLACEMENTS.flat().map((name) => h('button', {
    class: 'ins-cell', type: 'button', role: 'radio', title: name, 'aria-label': name, dataset: { v: name },
    onclick: () => pick(name),
  }, h('i')));
  const el = h('div', { class: 'ins-pad', role: 'radiogroup', 'aria-label': 'Position on page', onkeydown: (e) => {
    const i = cells.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key];
    if (i < 0 || step === undefined) return;
    const j = i + step;
    if (j < 0 || j > 8 || (Math.abs(step) === 1 && Math.floor(j / 3) !== Math.floor(i / 3))) return;
    e.preventDefault();
    e.stopPropagation();
    cells[j].focus();
    pick(cells[j].dataset.v);
  } }, cells);
  function paint(v) { cells.forEach((c) => { const on = c.dataset.v === v; c.setAttribute('aria-checked', String(on)); c.tabIndex = on ? 0 : -1; }); }
  function pick(v) { paint(v); onChange(v); }
  paint(value);
  return { el, set: paint };
}

/**
 * Live miniature of the page showing where the item will land (same placement maths as the real insert, `place` = placeImageRect).
 * Returns { el, set({ url, natW, natH, widthPct, pos, opacity, rotation }) }.
 */
export function pagePreview({ place }) {
  const img = h('img', { class: 'ins-page__img', alt: '', hidden: true });
  const empty = h('span', { class: 'ins-page__empty' }, 'Preview');
  const size = h('p', { class: 'ins-page__size', 'aria-live': 'polite' }, ' ');
  const sheet = h('div', { class: 'ins-page', role: 'img', 'aria-label': 'Placement preview on a page' }, h('div', { class: 'ins-page__lines' }), img, empty);
  return {
    el: h('div', { class: 'ins-preview' }, sheet, size),
    set({ url, natW, natH, widthPct, pos, opacity = 1, rotation = 0, pageW = PAGE[2], pageH = PAGE[3] }) {
      const pw = Math.max(1, pageW), ph = Math.max(1, pageH);
      sheet.style.aspectRatio = `${pw} / ${ph}`;
      sheet.style.width = pw / ph < 148 / 192 ? `${Math.max(32, Math.round((192 * pw) / ph))}px` : '';
      img.hidden = !url;
      empty.hidden = Boolean(url);
      if (!url || !natW || !natH) { size.textContent = ' '; return; }
      const [x0, y0, x1, y1] = place([0, 0, pw, ph], pos, widthPct, natW, natH);
      if (img.src !== url) img.src = url;
      img.style.cssText = `left:${(x0 / pw) * 100}%;top:${(y0 / ph) * 100}%;width:${((x1 - x0) / pw) * 100}%;height:${((y1 - y0) / ph) * 100}%;opacity:${opacity};transform:rotate(${rotation}deg);`;
      size.textContent = `${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} pt · ${Math.round(widthPct)}% of page width`;
    },
  };
}
