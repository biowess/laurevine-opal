// Page Numbering dialog controller: visual 6-zone position pad, quick pattern pills + custom template,
// number format/start/prefix/suffix, compact typography/margins, local/built-in presets, and crisp HiDPI live PDF preview.
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';
import { icon } from '../../ui/icons.js';
import { section } from './insert-ui.js';
import { DEFAULT_FONT, hasMissingGlyphs } from '../../../../shared/fonts.js';
import {
  createPageFurniturePreview,
  createPresetBar,
  createTypographyControls,
  suggestedPdfName,
  validRange,
} from './page-furniture-preview.js';

const PRESETS_KEY = 'pageNumbers:presets';
const POSITIONS = [
  ['Top left', 'header', 'left'],
  ['Top center', 'header', 'center'],
  ['Top right', 'header', 'right'],
  ['Bottom left', 'footer', 'left'],
  ['Bottom center', 'footer', 'center'],
  ['Bottom right', 'footer', 'right'],
];
const POS_MAP = Object.fromEntries(POSITIONS.map(([name, where, slot]) => [name, { where, slot }]));
const PATTERNS = [
  ['{page}', '1'],
  ['Page {page}', 'Page 1'],
  ['{page} / {pages}', '1 / N'],
  ['Page {page} of {pages}', 'Page 1 of N'],
];
const DEFAULTS = {
  position: 'Bottom center',
  template: '{page}',
  marginX: 36,
  marginY: 36,
  fontFamily: DEFAULT_FONT,
  fontStyle: 'normal',
  fontSize: 10,
  color: '#26211d',
  numberFormat: '1',
  startNumber: 1,
  prefix: '',
  suffix: '',
  excludeFirstPage: false,
  pages: '',
};

export function openPageNumbersDialog(preset = {}) {
  const d = activeDoc();
  if (!d || d.sample) { status('Open a PDF document to apply page numbers'); return; }

  const st = { ...DEFAULTS, ...Object.fromEntries(Object.entries(preset).filter(([k, v]) => v != null && k !== 'mode')) };
  if (!POS_MAP[st.position]) st.position = DEFAULTS.position;
  let dlgApi = null;

  const builtins = [
    { id: 'simple', label: 'Simple (1, 2, 3)', apply: () => ({ position: 'Bottom center', template: '{page}', numberFormat: '1', prefix: '', suffix: '' }) },
    { id: 'page-xy', label: 'Page X of Y (Bottom right)', apply: () => ({ position: 'Bottom right', template: 'Page {page} of {pages}', numberFormat: '1', prefix: '', suffix: '' }) },
    { id: 'slash', label: 'X / Y (Bottom center)', apply: () => ({ position: 'Bottom center', template: '{page} / {pages}', numberFormat: '1', prefix: '', suffix: '' }) },
    { id: 'roman', label: 'Roman (i, ii, iii)', apply: () => ({ position: 'Bottom center', template: '{page}', numberFormat: 'i', prefix: '', suffix: '' }) },
    { id: 'dashed', label: 'Dashed (- 1 -)', apply: () => ({ position: 'Bottom center', template: '{page}', numberFormat: '1', prefix: '- ', suffix: ' -' }) },
  ];

  const preview = createPageFurniturePreview({ doc: d, initialPage: d.page ?? 1 });
  const typo = createTypographyControls(st, () => refresh());

  const cells = POSITIONS.map(([name]) => h('button', {
    class: 'ins-cell pn-pad__cell', type: 'button', role: 'radio', title: name, 'aria-label': name, dataset: { v: name },
    onclick: () => pickPos(name),
  }, h('i')));
  const pad = h('div', {
    class: 'pn-pad', role: 'radiogroup', 'aria-label': 'Page number position',
    onkeydown: (e) => {
      const i = cells.indexOf(document.activeElement);
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key];
      if (i < 0 || step === undefined) return;
      const j = i + step;
      if (j < 0 || j > 5 || (Math.abs(step) === 1 && Math.floor(j / 3) !== Math.floor(i / 3))) return;
      e.preventDefault();
      e.stopPropagation();
      cells[j].focus();
      pickPos(cells[j].dataset.v);
    },
  },
  h('div', { class: 'pn-pad__row' }, cells.slice(0, 3)),
  h('div', { class: 'pn-pad__body', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
  h('div', { class: 'pn-pad__row' }, cells.slice(3, 6)));

  const posLabel = h('span', { class: 'ins-sec__sub pn-pos-lbl' });
  function pickPos(name) {
    st.position = name;
    refresh();
  }

  const patternChips = PATTERNS.map(([tpl, label]) => h('button', {
    class: 'ins-chip wm-chip pn-pat-chip', type: 'button', dataset: { tpl },
    onclick: () => { st.template = tpl; tplIn.value = tpl; refresh(); },
  }, label));
  const tplIn = h('input', {
    class: 'input', type: 'text', maxlength: 500, value: st.template, placeholder: 'e.g. Page {page} of {pages}', 'aria-label': 'Number template',
    oninput: (e) => { st.template = e.target.value; refresh(); },
  });
  const winAnsiWarn = h('p', { class: 'hint note note--warn pf-winansi', hidden: true },
    icon('triangle-alert', 'ic--sm'),
    h('span', {}, 'Some characters may be missing from this font and export as "?".'));

  const fmtSel = h('select', { class: 'input', 'aria-label': 'Number format', onchange: (e) => { st.numberFormat = e.target.value; refresh(); } },
    [['1', '1, 2, 3'], ['i', 'i, ii, iii'], ['I', 'I, II, III'], ['a', 'a, b, c']].map(([v, t]) => h('option', { value: v, selected: v === st.numberFormat }, t)));
  const startIn = h('input', {
    class: 'input', type: 'number', min: 0, max: 100000, value: st.startNumber, 'aria-label': 'Starting number',
    oninput: (e) => { const n = e.target.valueAsNumber; if (Number.isInteger(n) && n >= 0) { st.startNumber = clamp(n, 0, 100000); refresh(); } },
    onblur: (e) => { e.target.value = st.startNumber; },
  });
  const prefixIn = h('input', { class: 'input', type: 'text', maxlength: 64, value: st.prefix, placeholder: 'e.g. - ', 'aria-label': 'Number prefix', oninput: (e) => { st.prefix = e.target.value; refresh(); } });
  const suffixIn = h('input', { class: 'input', type: 'text', maxlength: 64, value: st.suffix, placeholder: 'e.g. -', 'aria-label': 'Number suffix', oninput: (e) => { st.suffix = e.target.value; refresh(); } });
  const pagesIn = h('input', {
    class: 'input', type: 'text', value: st.pages, placeholder: 'All pages, or e.g. 1-3, 5', 'aria-label': 'Page range',
    oninput: (e) => { st.pages = e.target.value; refresh(); },
  });
  const skipChk = h('input', { type: 'checkbox', checked: st.excludeFirstPage, onchange: (e) => { st.excludeFirstPage = e.target.checked; refresh(); } });

  function syncInputs() {
    tplIn.value = st.template;
    fmtSel.value = st.numberFormat;
    startIn.value = st.startNumber;
    prefixIn.value = st.prefix;
    suffixIn.value = st.suffix;
    pagesIn.value = st.pages;
    skipChk.checked = st.excludeFirstPage;
    typo.sync();
  }

  function applyPreset(snap) {
    Object.assign(st, { ...DEFAULTS, ...snap, pages: st.pages });
    if (!POS_MAP[st.position]) st.position = DEFAULTS.position;
    syncInputs();
    refresh();
  }

  const presetBar = createPresetBar({
    storageKey: PRESETS_KEY,
    builtins,
    makeLabel: () => `${st.template.trim().slice(0, 20) || '{page}'} (${st.position})`,
    getSnapshot: () => { const { pages: _p, ...rest } = st; return rest; },
    onSelect: applyPreset,
  });

  function refresh() {
    const r = validRange(st.pages, d.pages);
    pagesIn.setAttribute('aria-invalid', String(!r.ok));
    posLabel.textContent = st.position;
    for (const c of cells) {
      const on = c.dataset.v === st.position;
      c.setAttribute('aria-checked', String(on));
      c.tabIndex = on ? 0 : -1;
    }
    for (const b of patternChips) b.setAttribute('aria-pressed', String(st.template.trim() === b.dataset.tpl));
    winAnsiWarn.hidden = !hasMissingGlyphs(`${st.template}${st.prefix}${st.suffix}`, st.fontFamily);

    const { where, slot } = POS_MAP[st.position] ?? POS_MAP[DEFAULTS.position];
    const emptyBand = { left: '', center: '', right: '' };
    const activeSlots = { left: '', center: '', right: '', [slot]: st.template };
    preview.render({
      ...st,
      activeBand: where,
      activeSlot: slot,
      header: where === 'header' ? activeSlots : emptyBand,
      footer: where === 'footer' ? activeSlots : emptyBand,
    });
    dlgApi?.update();
  }

  const root = h('div', { class: 'ins pf pn' },
    presetBar.el,
    h('div', { class: 'ins-grid pf-grid' },
      h('div', { class: 'ins-col' },
        section('Position & Format',
          h('div', { class: 'pn-top' },
            h('div', { class: 'pn-pad-wrap' }, pad, posLabel),
            h('div', { class: 'pn-pattern' },
              h('span', { class: 'field__label' }, 'Quick pattern'),
              h('div', { class: 'wm-chips' }, patternChips),
              h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Template'), tplIn))),
          winAnsiWarn,
          h('div', { class: 'pf-numgrid' },
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Format'), fmtSel),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Start at'), startIn),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Prefix'), prefixIn),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Suffix'), suffixIn))),
        section('Typography & Margins', typo.el),
        section('Pages',
          h('div', { class: 'pf-range-row' },
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Page range'), pagesIn),
            h('label', { class: 'chk pf-skip' }, skipChk, h('span', {}, 'Skip first page'))))),
      h('div', { class: 'ins-col' },
        section('Live Preview', preview.el))));

  syncInputs();
  dlgApi = showDialog({
    title: 'Page Numbering',
    icon: 'hash',
    ok: 'Apply',
    wide: true,
    cls: 'dlg--insert dlg--pf dlg--pn',
    foot: 'Saved as a new PDF copy; the original is never modified. Existing digital signatures are invalidated.',
    fields: () => [F.node(() => root)],
    valid: () => {
      const geomOk = Number.isFinite(st.marginX) && st.marginX >= 0 && st.marginX <= 200
        && Number.isFinite(st.marginY) && st.marginY >= 0 && st.marginY <= 200
        && Number.isFinite(st.fontSize) && st.fontSize >= 6 && st.fontSize <= 72
        && Number.isSafeInteger(st.startNumber) && st.startNumber >= 0;
      return Boolean(String(st.template ?? '').trim()) && geomOk && validRange(st.pages, d.pages).ok;
    },
    onClose: () => preview.dispose(),
    done: async () => {
      const rInfo = validRange(st.pages, d.pages);
      if (!rInfo.ok) return;
      const { where, slot } = POS_MAP[st.position] ?? POS_MAP[DEFAULTS.position];
      const payload = {
        where,
        slots: { left: '', center: '', right: '', [slot]: String(st.template ?? '') },
        marginX: Number(st.marginX),
        marginY: Number(st.marginY),
        fontFamily: st.fontFamily,
        fontStyle: st.fontStyle,
        fontSize: Number(st.fontSize),
        color: st.color,
        numberFormat: st.numberFormat,
        startNumber: Number(st.startNumber),
        prefix: String(st.prefix ?? ''),
        suffix: String(st.suffix ?? ''),
        excludeFirstPage: Boolean(st.excludeFirstPage),
        ...(rInfo.pages && { pages: rInfo.pages }),
      };
      try {
        const res = await documents.pageFurniture(d.id, payload, suggestedPdfName(d.name, 'page-numbers'));
        if (res.canceled) { status('Page numbering export canceled'); return; }
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Applied page numbers to ${res.appliedPages} page${res.appliedPages === 1 ? '' : 's'} in ${res.name}${warn}`);
      } catch (err) {
        status(err?.message ?? 'Could not apply page numbers');
      }
    },
  });

  refresh();
  tplIn.focus();
}
