// One "page range + output settings" card of the Export Pages as Images dialog.
import { clamp, h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { parsePageRange } from '../organizer/import-pages.js';

const DPI_PRESETS = [['72', '72 DPI (1.0×)'], ['96', '96 DPI (1.33×)'], ['150', '150 DPI (2.08×)'], ['300', '300 DPI (4.17×)'], ['custom', 'Custom DPI']];
const FORMATS = [['png', 'PNG'], ['jpeg', 'JPEG']];
const RANGES = [['all', 'All pages'], ['current', 'Current page'], ['custom', 'Page range']];
const DEFAULTS = { mode: 'all', range: '', format: 'png', dpiPreset: '150', customDpi: 150, quality: 90 };

function segGroup(options, initial, onChange) {
  const btns = options.map(([val, label]) => h('button', { class: 'btn', type: 'button', onclick: () => { paint(val); onChange(val); } }, label));
  const paint = (current) => btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === current)));
  paint(initial);
  return h('div', { class: 'seg' }, btns);
}

const group = (label, control, half) => h('div', { class: `field${half ? ' field--half' : ''}`, role: 'group', 'aria-label': label }, h('span', { class: 'field__label' }, label), control);
const labelled = (label, control) => h('label', { class: 'field field--half' }, h('span', { class: 'field__label' }, label), control);

/** `seed` overrides the default settings; `onChange` runs after every edit. */
export function createRangeCard(doc, seed, { onChange, onRemove }) {
  const data = { ...DEFAULTS, ...seed };
  const set = (key, value) => { data[key] = value; onChange(); };

  const rangeInput = h('input', { class: 'input', type: 'text', value: data.range, placeholder: `e.g. 1-3, 5 (1–${doc.pages})`, 'aria-label': 'Page range', oninput: (e) => set('range', e.target.value) });
  const dpiSelect = h('select', { class: 'input', onchange: (e) => set('dpiPreset', e.target.value) },
    DPI_PRESETS.map(([val, label]) => h('option', { value: val, selected: val === data.dpiPreset }, label)));
  const dpiInput = h('input', { class: 'input', type: 'number', min: 36, max: 600, step: 1, value: data.customDpi, oninput: (e) => set('customDpi', e.target.valueAsNumber) });
  const dpiField = labelled('Custom DPI (36–600)', dpiInput);

  const qualityOut = h('output', { class: 'rng__out' }, `${data.quality}%`);
  const paintFill = (el) => el.style.setProperty('--fill', `${((el.value - 10) / 90) * 100}%`);
  const qualityInput = h('input', {
    type: 'range', min: 10, max: 100, step: 1, value: data.quality,
    oninput: (e) => { qualityOut.textContent = `${e.target.value}%`; paintFill(e.target); set('quality', +e.target.value); },
  });
  paintFill(qualityInput);
  const qualityField = labelled('JPEG quality', h('div', { class: 'rng' }, qualityInput, qualityOut));

  const title = h('h3', { class: 'ie-card__title' });
  const meta = h('span', { class: 'ie-card__meta' });
  const removeBtn = h('button', { class: 'icon-btn', type: 'button', onclick: () => onRemove() }, icon('trash-2', 'ic--sm'));
  const error = h('p', { class: 'ie-error', hidden: true });

  const el = h('section', { class: 'ie-card' },
    h('header', { class: 'ie-card__head' }, title, meta, removeBtn),
    group('Pages', segGroup(RANGES, data.mode, (v) => set('mode', v))),
    rangeInput,
    h('div', { class: 'ie-grid' },
      group('Format', segGroup(FORMATS, data.format, (v) => set('format', v)), true),
      labelled('Resolution', dpiSelect),
      dpiField,
      qualityField),
    error,
  );

  return {
    data,
    el,
    focus: () => rangeInput.focus(),
    pages() {
      if (data.mode === 'current') return [clamp(doc.page, 1, doc.pages)];
      if (data.mode === 'custom') return parsePageRange(data.range, doc.pages);
      return Array.from({ length: doc.pages }, (_, i) => i + 1);
    },
    dpi() {
      if (data.dpiPreset !== 'custom') return Number(data.dpiPreset);
      return Number.isFinite(data.customDpi) && data.customDpi >= 36 && data.customDpi <= 600 ? data.customDpi : null;
    },
    paint({ number, removable, count, overridden }) {
      rangeInput.hidden = data.mode !== 'custom';
      dpiField.hidden = data.dpiPreset !== 'custom';
      qualityField.hidden = data.format !== 'jpeg';

      title.textContent = `Range ${number}`;
      meta.textContent = count === null ? '' : `${count} page${count === 1 ? '' : 's'}${overridden ? ` · ${overridden} overridden below` : ''}`;
      removeBtn.hidden = !removable;
      removeBtn.title = `Remove range ${number}`;
      removeBtn.setAttribute('aria-label', removeBtn.title);

      const badRange = count === null;
      const badDpi = this.dpi() === null;
      rangeInput.setAttribute('aria-invalid', String(badRange && data.range.trim() !== ''));
      dpiInput.setAttribute('aria-invalid', String(badDpi));
      error.hidden = !badRange && !badDpi;
      error.textContent = badRange ? `Enter a page range between 1 and ${doc.pages}, e.g. 1-3, 5.` : 'DPI must be between 36 and 600.';
    },
  };
}
