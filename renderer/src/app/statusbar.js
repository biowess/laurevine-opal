// Status bar: transient message on the left (a toast while the backstage hides the bar), page navigation in the middle, page layout and zoom on the right.
import { bus } from '../core/bus.js';
import { h } from '../core/dom.js';
import { prefersStill, springPill } from '../core/motion.js';
import { icon } from '../ui/icons.js';
import { activeDoc, docs } from './docs.js';
import { zoomFromInput } from '../features/reader/navigation.js';
import { ZOOMS, fit, goPage, setLayout, setZoom, stepPage, stepZoom } from './reader.js';

const LAYOUTS = [['single', 'Single page', 'file-text'], ['continuous', 'Continuous', 'scroll-text'], ['spread', 'Two-page spread', 'columns-2']];
const STATUS_MS = 4000;
const pct = (z) => `${Math.round(z * 100)}%`;
const btn = (label, name, onclick) => h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick }, icon(name, 'ic--sm'));
const sep = () => h('span', { class: 'statusbar__sep' });

// One zoom box: the text field shows and takes any percentage, the arrow beside it lists fit modes and presets.
const zoomOptions = () => [['width', 'Fit width'], ['page', 'Fit page'], ...ZOOMS.map((z) => [String(z), pct(z)])]
  .map(([v, t]) => h('option', { value: v }, t));

export function mountStatusbar(el) {
  const text = h('span', { id: 'status-text', role: 'status' });
  const toast = h('div', { class: 'toast', role: 'status' });
  document.body.append(toast);
  const hideToast = () => toast.classList.remove('is-on'); // the text stays so it does not vanish mid-exit
  let timer, drain;
  function showToast(msg) {
    const again = toast.classList.contains('is-on');
    toast.textContent = msg;
    toast.classList.add('is-on');
    if (again && !prefersStill()) toast.animate({ scale: ['1', '1.045', '1'] }, { duration: 320, easing: 'ease-out' }); // already up: a pulse instead of a second entrance
    drain?.cancel();
    drain = toast.animate({ scale: ['1 1', '0 1'] }, { duration: STATUS_MS, fill: 'forwards', pseudoElement: '::after' }); // time-left bar
  }
  bus.on('status', (msg) => {
    text.textContent = msg;
    text.title = msg; // the full text when the bar truncates it
    if (document.documentElement.dataset.backstage) showToast(msg); else hideToast();
    clearTimeout(timer);
    timer = setTimeout(() => { text.textContent = ''; text.title = ''; hideToast(); }, STATUS_MS);
  });
  bus.on('backstage:changed', (open) => { if (!open) hideToast(); });

  const prev = btn('Previous page', 'chevron-left', () => stepPage(-1));
  const next = btn('Next page', 'chevron-right', () => stepPage(1));
  const num = h('input', { class: 'status-num', id: 'page-input', type: 'number', min: '1', 'aria-label': 'Page number', onchange: () => { goPage(num.value); sync(); } });
  const total = h('span', {});
  const layoutBtns = LAYOUTS.map(([id, label, ic]) => [id, btn(label, ic, () => setLayout(id))]);
  const pill = h('span', { class: 'rail-pill', 'aria-hidden': 'true' }); // same highlight as the sidebar rails
  let pillAt;
  const zout = btn('Zoom out', 'minus', () => stepZoom(-1));
  const zin = btn('Zoom in', 'plus', () => stepZoom(1));
  const zoomInput = h('input', {
    id: 'zoom-input', type: 'text', inputmode: 'decimal', 'aria-label': 'Custom zoom percentage',
    onfocus: () => zoomInput.select(),
    onchange: () => { const z = zoomFromInput(zoomInput.value); if (z != null) setZoom(z); showZoom(); }, // invalid text snaps back
  });
  const zoom = h('select', {
    id: 'zoom-select', 'aria-label': 'Zoom presets', title: 'Zoom presets',
    onchange: () => { const v = zoom.value; if (v === 'width' || v === 'page') fit(v); else setZoom(+v); },
  }, ...zoomOptions());

  function showZoom() { const d = activeDoc(); zoomInput.value = d ? pct(d.zoom) : ''; }
  function sync() {
    const d = activeDoc();
    for (const c of [prev, next, num, zout, zin, zoom, zoomInput, ...layoutBtns.map((b) => b[1])]) c.disabled = !d;
    num.value = d ? d.page : '';
    num.max = d ? String(d.pages) : '';
    total.textContent = d ? `of ${d.pages}` : '';
    for (const [id, b] of layoutBtns) b.setAttribute('aria-pressed', String(d?.layout === id));
    const slot = LAYOUTS.findIndex(([id]) => id === d?.layout);
    pill.hidden = slot < 0;
    if (slot >= 0) springPill(pill, pillAt, slot, '(28px + var(--sp-1))', true); // 28px: the button width in shell.css
    pillAt = slot < 0 ? undefined : slot;
    if (document.activeElement !== zoomInput) showZoom(); // never overwrite text being typed
    zoom.value = d ? (d.fit ?? String(d.zoom)) : ''; // a custom percentage matches no option, so none is marked
  }

  el.replaceChildren(
    text,
    h('div', { class: 'statusbar__group', role: 'group', 'aria-label': 'Page navigation' }, prev, num, total, next),
    h('div', { class: 'statusbar__group statusbar__group--view' },
      h('div', { class: 'status-layouts', role: 'group', 'aria-label': 'Page layout' }, pill, ...layoutBtns.map((b) => b[1])), sep(), zout, h('div', { class: 'status-zoom' }, zoomInput, zoom), zin));
  sync();
  docs.subscribe(sync);
}
