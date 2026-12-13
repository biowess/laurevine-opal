// Right "Properties" panel for a real tab: hero document summary, visual page geometry card,
// and structured metadata with click-to-copy and collapsible technical details.
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { normalizeMetadata, pageGeometry } from '../../models/document.js';
import { icon } from '../../ui/icons.js';

const PRIMARY_FIELDS = [['Title', 'title'], ['Author', 'author'], ['Subject', 'subject'], ['Keywords', 'keywords']];
const TECH_FIELDS = [['Created', 'created'], ['Modified', 'modified'], ['Creator', 'creator'], ['Producer', 'producer'], ['PDF version', 'version']];
const PT_IN = 72, PT_MM = 72 / 25.4;
const num = (n, digits = 1) => String(+n.toFixed(digits));
const fmtBytes = (n) => (!Number.isFinite(n) ? null : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function metaRow(label, value) {
  const missing = value == null;
  const copy = !missing && h('button', {
    class: 'icon-btn props-meta__copy', type: 'button', title: `Copy ${label.toLowerCase()}`, 'aria-label': `Copy ${label}`,
    onclick: () => navigator.clipboard?.writeText(String(value)).then(() => status(`Copied ${label}`)).catch(() => {}),
  }, icon('copy', 'ic--sm'));
  return h('div', { class: 'props-meta__row' },
    h('span', { class: 'props-meta__key' }, label),
    h('div', { class: 'props-meta__valwrap' },
      h('span', { class: `props-meta__val${missing ? ' is-missing' : ''}`, title: missing ? undefined : value, 'aria-label': missing ? 'Not available' : undefined }, value ?? '—'),
      copy));
}

function pagePreviewBox(g) {
  const w = g ? g.width : 612, hgt = g ? g.height : 792;
  const max = 38;
  const scale = max / Math.max(w, hgt);
  const pw = Math.max(14, Math.round(w * scale)), ph = Math.max(14, Math.round(hgt * scale));
  return h('div', { class: 'props-page__thumb', 'aria-hidden': 'true' },
    h('div', { class: 'props-page__sheet', style: `width:${pw}px;height:${ph}px;` },
      g && g.rotation ? h('span', { class: 'props-page__rot' }, `${g.rotation}°`) : null));
}

/**
 * Fills `body` and returns its cleanup. `watch(fn)` calls fn(pageNumber) whenever the document's selected page may have changed.
 */
export function mountProperties(body, { doc, pdf, watch, onEdit }) {
  let off = false, token = 0, shown = 0, pageTimer = 0;
  const heroChips = h('div', { class: 'props-hero__chips' });
  const pageCard = h('div', { class: 'props-card props-page' });
  const primaryList = h('div', { class: 'props-meta' });
  const techList = h('div', { class: 'props-meta' });

  const hero = h('div', { class: 'props-hero' },
    h('div', { class: 'props-hero__top' },
      h('span', { class: 'props-hero__ic' }, icon('file-text')),
      h('div', { class: 'props-hero__info' },
        h('div', { class: 'props-hero__name', title: doc.name }, doc.name),
        heroChips)),
    onEdit && h('button', { class: 'btn btn--icon props-hero__btn', type: 'button', onclick: onEdit }, icon('sliders-horizontal', 'ic--sm'), 'Edit Properties…'));

  const techSection = h('details', { class: 'props-tech' },
    h('summary', { class: 'props-tech__sum' }, icon('chevron-right', 'ic--sm'), h('span', {}, 'Technical & Dates')),
    techList);

  body.append(h('div', { class: 'props-wrap' },
    hero,
    h('section', { class: 'props-sec' }, h('h3', { class: 'props-sec__title' }, 'Current Page'), pageCard),
    h('section', { class: 'props-sec' }, h('h3', { class: 'props-sec__title' }, 'Document Metadata'),
      h('div', { class: 'props-card' }, primaryList),
      techSection)));

  const paintDoc = (m) => {
    const sizeLabel = fmtBytes(doc.size);
    const chips = [
      h('span', { class: 'props-chip' }, `${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'}`),
      sizeLabel && h('span', { class: 'props-chip' }, sizeLabel),
      doc.encrypted != null && h('span', { class: `props-chip${doc.encrypted ? ' is-accent' : ''}` }, doc.encrypted ? 'Protected' : 'Unencrypted'),
      m?.version && h('span', { class: 'props-chip' }, `PDF ${m.version}`),
    ].filter(Boolean);
    heroChips.replaceChildren(...chips);
    primaryList.replaceChildren(...PRIMARY_FIELDS.map(([label, key]) => metaRow(label, m?.[key])));
    techList.replaceChildren(...TECH_FIELDS.map(([label, key]) => metaRow(label, m?.[key])));
  };

  const paintPage = (n, g) => {
    const mm = g ? `${num(g.width / PT_MM, 0)} × ${num(g.height / PT_MM, 0)} mm` : '—';
    const inches = g ? `${num(g.width / PT_IN, 2)} × ${num(g.height / PT_IN, 2)} in` : '—';
    const pts = g ? `${num(g.width)} × ${num(g.height)} pt` : '—';
    pageCard.replaceChildren(
      h('div', { class: 'props-page__top' },
        pagePreviewBox(g),
        h('div', { class: 'props-page__head' },
          h('strong', { class: 'props-page__num' }, `Page ${n} of ${doc.pages}`),
          h('span', { class: 'props-page__orient' }, g ? `${g.orientation} · ${g.rotation}°` : 'Reading geometry…'))),
      h('div', { class: 'props-page__grid' },
        h('div', { class: 'props-metric' }, h('span', {}, 'Metric'), h('strong', {}, mm)),
        h('div', { class: 'props-metric' }, h('span', {}, 'Imperial'), h('strong', {}, inches)),
        h('div', { class: 'props-metric props-metric--wide' }, h('span', {}, 'PDF User Units'), h('strong', {}, pts))));
  };

  async function showPage(n) {
    const mine = ++token;
    shown = n;
    paintPage(n, null);
    let g = null;
    try { g = pageGeometry(n, (await pdf.getPage(n)).getViewport({ scale: 1 })); } catch { /* an unreadable page shows no size */ }
    if (!off && mine === token) paintPage(n, g);
  }

  paintDoc(null);
  pdf.getMetadata().then((m) => { if (!off) paintDoc(normalizeMetadata(m?.info)); }, () => {});
  showPage(doc.page);
  const unwatch = watch((n) => {
    if (off || n === shown) return;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => { if (!off && n !== shown) showPage(n); }, 80);
  });
  return () => { off = true; clearTimeout(pageTimer); unwatch(); };
}
