// Header and Footer dialog controller: dual-band (Header & Footer) configuration, Left/Center/Right slots with
// clickable variable chips ({page}, {pages}, {date}), compact typography/margin toolbar, numbering & range options,
// local/built-in presets, and crisp HiDPI live PDF preview.
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';
import { icon } from '../../ui/icons.js';
import { section, tabStrip } from './insert-ui.js';
import { DEFAULT_FONT, hasMissingGlyphs } from '../../../../shared/fonts.js';
import {
  createPageFurniturePreview,
  createPresetBar,
  createTypographyControls,
  docStem,
  hasBandText,
  validRange,
} from './page-furniture-preview.js';

const PRESETS_KEY = 'pageFurniture:presets';
const DEFAULTS = {
  activeBand: 'header',
  header: { left: '', center: '', right: '' },
  footer: { left: '', center: '', right: '' },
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

function makeInitialState(preset, docName) {
  const band = preset.where === 'footer' ? 'footer' : (preset.activeBand === 'footer' ? 'footer' : 'header');
  const base = {
    ...DEFAULTS,
    header: { ...DEFAULTS.header, ...(preset.header ?? {}) },
    footer: { ...DEFAULTS.footer, ...(preset.footer ?? {}) },
    activeBand: band,
  };
  for (const k of ['marginX', 'marginY', 'fontFamily', 'fontStyle', 'fontSize', 'color', 'numberFormat', 'startNumber', 'prefix', 'suffix', 'excludeFirstPage', 'pages']) {
    if (preset[k] != null) base[k] = preset[k];
  }
  if (preset.left != null || preset.center != null || preset.right != null) {
    base[band] = { left: preset.left ?? '', center: preset.center ?? '', right: preset.right ?? '' };
  }
  if (!hasBandText(base.header) && !hasBandText(base.footer) && preset.seedTitle) {
    base.header.left = docStem(docName);
  }
  return base;
}

export function openPageFurnitureDialog(preset = {}) {
  const d = activeDoc();
  if (!d || d.sample) { status('Open a PDF document to apply headers and footers'); return; }

  const st = makeInitialState(preset, d.name);
  let activeSlot = 'center';
  let dlgApi = null;

  const builtins = [
    { id: 'confidential', label: 'Confidential + Date & Page X of Y', apply: () => ({ activeBand: 'header', header: { left: 'CONFIDENTIAL', center: '', right: '{date}' }, footer: { left: '', center: 'Page {page} of {pages}', right: '' } }) },
    { id: 'page-xy', label: 'Page X of Y (Footer center)', apply: () => ({ activeBand: 'footer', header: { left: '', center: '', right: '' }, footer: { left: '', center: 'Page {page} of {pages}', right: '' } }) },
    { id: 'doc-title', label: 'Document Title & Page #', apply: () => ({ activeBand: 'header', header: { left: docStem(d.name), center: '', right: '' }, footer: { left: '', center: '', right: 'Page {page}' } }) },
    { id: 'draft', label: 'Draft Stamp (Header right)', apply: () => ({ activeBand: 'header', header: { left: '', center: '', right: 'DRAFT · {date}' }, footer: { left: '', center: '', right: '' } }) },
  ];

  const preview = createPageFurniturePreview({ doc: d, initialPage: d.page ?? 1 });
  const typo = createTypographyControls(st, () => refresh());

  const bandTabs = tabStrip({
    label: 'Band to edit',
    tabs: [['header', 'Header', 'panel-top'], ['footer', 'Footer', 'panel-bottom']],
    value: st.activeBand,
    onChange: (v) => { st.activeBand = v; syncInputs(); refresh(); },
  });

  const slotInputs = {};
  const slotRows = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([key, label]) => {
    const inp = h('input', {
      class: 'input', type: 'text', maxlength: 500,
      placeholder: key === 'center' ? 'e.g. Page {page} of {pages}' : (key === 'right' ? 'e.g. {date}' : 'Optional'),
      'aria-label': `${label} slot`,
      onfocus: () => { activeSlot = key; refresh(); },
      oninput: (e) => { st[st.activeBand][key] = e.target.value; refresh(); },
    });
    slotInputs[key] = inp;
    return h('label', { class: 'pf-slot' }, h('span', { class: 'pf-slot__lbl' }, label), inp);
  });

  function insertToken(token) {
    const inp = slotInputs[activeSlot] ?? slotInputs.center;
    const start = inp.selectionStart ?? inp.value.length;
    const end = inp.selectionEnd ?? inp.value.length;
    const next = `${inp.value.slice(0, start)}${token}${inp.value.slice(end)}`.slice(0, 500);
    inp.value = next;
    st[st.activeBand][activeSlot] = next;
    inp.focus();
    const pos = Math.min(next.length, start + token.length);
    inp.setSelectionRange(pos, pos);
    refresh();
  }

  const clearBtn = h('button', { class: 'pf-clear', type: 'button', onclick: () => {
    st[st.activeBand] = { left: '', center: '', right: '' };
    syncInputs();
    refresh();
    slotInputs[activeSlot]?.focus();
  } }, 'Clear band');

  const tokenBar = h('div', { class: 'pf-tokens' },
    h('span', { class: 'pf-tokens__lbl' }, 'Insert:'),
    ...[['{page}', '+ Page #'], ['{pages}', '+ Total pages'], ['{date}', '+ Date']].map(([tok, label]) =>
      h('button', { class: 'ins-chip wm-chip', type: 'button', onclick: () => insertToken(tok) }, label)),
    clearBtn);

  const winAnsiWarn = h('p', { class: 'hint note note--warn pf-winansi', hidden: true },
    icon('triangle-alert', 'ic--sm'),
    h('span', {}, 'Some characters may be missing from this font and export as "?".'));

  const pagesIn = h('input', {
    class: 'input', type: 'text', value: st.pages, placeholder: 'All pages, or e.g. 1-3, 5', 'aria-label': 'Page range',
    oninput: (e) => { st.pages = e.target.value; refresh(); },
  });
  const skipChk = h('input', { type: 'checkbox', checked: st.excludeFirstPage, onchange: (e) => { st.excludeFirstPage = e.target.checked; refresh(); } });
  const fmtSel = h('select', { class: 'input', 'aria-label': 'Number format', onchange: (e) => { st.numberFormat = e.target.value; refresh(); } },
    [['1', '1, 2, 3'], ['i', 'i, ii, iii'], ['I', 'I, II, III'], ['a', 'a, b, c']].map(([v, t]) => h('option', { value: v, selected: v === st.numberFormat }, t)));
  const startIn = h('input', {
    class: 'input', type: 'number', min: 0, max: 100000, value: st.startNumber, 'aria-label': 'Starting number',
    oninput: (e) => { const n = e.target.valueAsNumber; if (Number.isInteger(n) && n >= 0) { st.startNumber = clamp(n, 0, 100000); refresh(); } },
    onblur: (e) => { e.target.value = st.startNumber; },
  });
  const prefixIn = h('input', { class: 'input', type: 'text', maxlength: 64, value: st.prefix, placeholder: 'e.g. A-', 'aria-label': 'Number prefix', oninput: (e) => { st.prefix = e.target.value; refresh(); } });
  const suffixIn = h('input', { class: 'input', type: 'text', maxlength: 64, value: st.suffix, placeholder: 'e.g. .', 'aria-label': 'Number suffix', oninput: (e) => { st.suffix = e.target.value; refresh(); } });

  function syncInputs() {
    bandTabs.set(st.activeBand);
    for (const k of ['left', 'center', 'right']) slotInputs[k].value = st[st.activeBand][k] ?? '';
    pagesIn.value = st.pages;
    skipChk.checked = st.excludeFirstPage;
    fmtSel.value = st.numberFormat;
    startIn.value = st.startNumber;
    prefixIn.value = st.prefix;
    suffixIn.value = st.suffix;
    typo.sync();
  }

  function applyPreset(snap) {
    Object.assign(st, {
      ...DEFAULTS,
      ...snap,
      header: { ...DEFAULTS.header, ...(snap.header ?? {}) },
      footer: { ...DEFAULTS.footer, ...(snap.footer ?? {}) },
      pages: st.pages, // page range stays scoped to the current document
    });
    syncInputs();
    refresh();
  }

  const presetBar = createPresetBar({
    storageKey: PRESETS_KEY,
    builtins,
    makeLabel: () => {
      const hOn = hasBandText(st.header);
      const fOn = hasBandText(st.footer);
      const sample = [st.header.left, st.header.center, st.header.right, st.footer.left, st.footer.center, st.footer.right].find((s) => s.trim())?.trim() ?? 'Header & Footer';
      const scope = hOn && fOn ? 'Header + Footer' : (hOn ? 'Header' : 'Footer');
      return `${sample.slice(0, 24)} (${scope})`;
    },
    getSnapshot: () => {
      const { pages: _p, ...rest } = st;
      return { ...rest, header: { ...st.header }, footer: { ...st.footer } };
    },
    onSelect: applyPreset,
  });

  function refresh() {
    const r = validRange(st.pages, d.pages);
    pagesIn.setAttribute('aria-invalid', String(!r.ok));
    for (const btn of bandTabs.el.querySelectorAll('.ins-tab')) {
      btn.classList.toggle('has-content', hasBandText(st[btn.dataset.v]));
    }
    const allText = [st.header.left, st.header.center, st.header.right, st.footer.left, st.footer.center, st.footer.right, st.prefix, st.suffix].join('');
    winAnsiWarn.hidden = !hasMissingGlyphs(allText, st.fontFamily);
    preview.render({ ...st, activeSlot });
    dlgApi?.update();
  }

  const root = h('div', { class: 'ins pf' },
    presetBar.el,
    h('div', { class: 'ins-grid pf-grid' },
      h('div', { class: 'ins-col' },
        section('Content', bandTabs.el, h('div', { class: 'pf-slots' }, slotRows), tokenBar, winAnsiWarn),
        section('Typography & Margins', typo.el),
        section('Pages & Numbering',
          h('div', { class: 'pf-range-row' },
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Page range'), pagesIn),
            h('label', { class: 'chk pf-skip' }, skipChk, h('span', {}, 'Skip first page'))),
          h('div', { class: 'pf-numgrid' },
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Format'), fmtSel),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Start at'), startIn),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Prefix'), prefixIn),
            h('label', { class: 'pf-field' }, h('span', { class: 'field__label' }, 'Suffix'), suffixIn)))),
      h('div', { class: 'ins-col' },
        section('Live Preview', preview.el))));

  syncInputs();
  dlgApi = showDialog({
    title: 'Header and Footer',
    icon: 'panel-top',
    ok: 'Apply',
    wide: true,
    cls: 'dlg--insert dlg--pf',
    foot: 'Saved as a new PDF copy; the original is never modified. Existing digital signatures are invalidated.',
    fields: () => [F.node(() => root)],
    valid: () => {
      const hasAny = hasBandText(st.header) || hasBandText(st.footer);
      const geomOk = Number.isFinite(st.marginX) && st.marginX >= 0 && st.marginX <= 200
        && Number.isFinite(st.marginY) && st.marginY >= 0 && st.marginY <= 200
        && Number.isFinite(st.fontSize) && st.fontSize >= 6 && st.fontSize <= 72
        && Number.isSafeInteger(st.startNumber) && st.startNumber >= 0;
      return hasAny && geomOk && validRange(st.pages, d.pages).ok;
    },
    onClose: () => preview.dispose(),
    done: async () => {
      const rInfo = validRange(st.pages, d.pages);
      if (!rInfo.ok) return;
      const hOn = hasBandText(st.header);
      const fOn = hasBandText(st.footer);
      const payload = {
        where: hOn ? 'header' : 'footer',
        headerSlots: { left: String(st.header.left ?? ''), center: String(st.header.center ?? ''), right: String(st.header.right ?? '') },
        footerSlots: { left: String(st.footer.left ?? ''), center: String(st.footer.center ?? ''), right: String(st.footer.right ?? '') },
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
        const res = await documents.pageFurniture(d.id, payload);
        if (res.canceled) { status('Header and footer export canceled'); return; }
        const what = hOn && fOn ? 'header and footer' : (hOn ? 'header' : 'footer');
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Applied ${what} to ${res.appliedPages} page${res.appliedPages === 1 ? '' : 's'} in ${res.name}${warn}`);
      } catch (err) {
        status(err?.message ?? 'Could not apply header and footer');
      }
    },
  });

  refresh();
  slotInputs.center.focus();
}
