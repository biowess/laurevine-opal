// File backstage: full-height MS Word-style layer extending to the top bar, with a deep accent rail and one pane per item.
import { bus, status } from '../core/bus.js';
import { h, on, qs } from '../core/dom.js';
import { prefersStill } from '../core/motion.js';
import { exportAnnotatedDoc } from '../features/annotations/annotation-export.js';
import { exportAnnotationsMarkdown } from '../features/annotations/markdown-export.js';
import { mountBatchPane } from '../features/batch/batch-controller.js';
import { exportComparisonMarkdown } from '../features/compare/markdown-report.js';
import { openDecryptDialog, openSecurityDialog } from '../features/documents/password-controller.js';
import { mountPrintPane } from '../features/documents/print-controller.js';
import { revealDoc, saveDoc, saveDocAs, saveDocCopy } from '../features/documents/save-controller.js';
import { exportResearchMarkdown } from '../features/research/markdown-export.js';
import { getRecentLimit, getSettings } from '../features/settings/settings-controller.js';
import { mountSettingsPane } from '../features/settings/settings-pane.js';
import { normalizeRecent } from '../models/document.js';
import { appInfo, appLegal, documents } from '../services/ipc.js';
import { icon } from '../ui/icons.js';
import { renderMarkdown, renderPlainDocument } from '../ui/markdown.js';
import { renderInfoPane, renderSaveAsPane, renderSecurityPane } from './backstage-panes.js';
import { aboutPane } from './about.js';
import { getComparisonSnapshot } from './compare.js';
import { F, showDialog } from './dialog.js';
import { openDialog } from './dialogs.js';
import { activeDoc, clearRecent, openFile, openRecent } from './docs.js';
import { annotationRepo, formController, textOverlayTool } from './reader.js';
import { researchRepo } from './research.js';

// [id, label, icon, needs an open document]
const NAV = [
  ['open', 'Open', 'folder-open'],
  ['recent', 'Recent', 'history'],
  ['info', 'Info', 'info', true],
  ['security', 'Security', 'lock', true],
  ['batch', 'Batch Operations', 'files'],
  ['save', 'Save', 'save', true],
  ['saveas', 'Save As', 'save-all', true],
  ['export', 'Export', 'file-output', true],
  ['print', 'Print', 'printer', true],
  '|',
  ['settings', 'Settings', 'settings'],
  ['about', 'About', 'info'],
];

export function showExportWarnings({ name, warnings }) {
  showDialog({
    title: 'Export Warnings', icon: 'triangle-alert', ok: null,
    fields: () => [F.note(`Saved ${name}, but some items could not be carried over faithfully:`, { warn: true }), ...warnings.map((w) => F.note(w))],
  });
}

const exportPdf = (d) => exportAnnotatedDoc(d, { repo: annotationRepo, onWarnings: showExportWarnings });

export function exportAnnotationsPrompt() {
  const d = activeDoc();
  if (!d) return;
  showDialog({
    title: 'Export Annotations', icon: 'file-output', ok: 'Export',
    fields: () => [F.sel('format', 'Format', [['md', 'Markdown (.md)'], ['pdf', 'PDF with embedded annotations (.pdf)']], 'md')],
    done: (v) => (v.format === 'pdf' ? exportPdf(d) : exportAnnotationsMarkdown(d, { repo: annotationRepo })),
  });
}

// [icon, name, description, action(doc)]
const EXPORTS = [
  ['file-output', 'Export PDF', 'Save the document with its annotations', exportPdf],
  ['copy-plus', 'Export selected pages', 'Write chosen pages to a new PDF', () => openDialog('extract')],
  ['file-archive', 'Compress PDF', 'Optimize PDF structure with qpdf (new copy)', () => openDialog('compress')],
  ['file-text', 'Export annotations as Markdown', 'Notes and highlights as plain text', (d) => exportAnnotationsMarkdown(d, { repo: annotationRepo })],
  ['book-open', 'Export research notes as Markdown', 'Research notes and linked highlights as Markdown', (d) => exportResearchMarkdown(d, { repo: researchRepo, annotations: annotationRepo })],
  ['image', 'Export pages as images', 'PNG or JPEG for each page', () => openDialog('exportimages')],
  ['diff', 'Export comparison results', 'Differences between two documents as Markdown', () => exportComparisonMarkdown(getComparisonSnapshot())],
];

let root, nav, pane, current = 'recent';
let cleanupPane = null;
let cachedAppInfo = null;
let cachedRecent = null;
const getAppInfo = () => (cachedAppInfo ??= appInfo().catch((err) => { cachedAppInfo = null; throw err; }));
const getRecent = () => (cachedRecent ??= documents.recentList().catch((err) => { cachedRecent = null; throw err; }));
bus.on('doc:opened', () => { cachedRecent = null; });

const title = (t) => h('h1', { class: 'bs-title', tabindex: '-1' }, t);
const row = (ic, name, desc, run) => h('button', { class: 'bs-row', type: 'button', onclick: run },
  icon(ic, 'ic--lg'), h('span', { class: 'bs-row__text' }, h('span', { class: 'bs-row__name' }, name), h('span', { class: 'bs-row__desc' }, desc)));
const act = (run) => () => { closeBackstage(); run(); };
const head = (t, sub) => h('header', { class: 'bs-head' }, title(t), h('p', { class: 'bs-lede' }, sub));
const section = (label, ...body) => h('section', { class: 'bs-section' }, h('h2', { class: 'bs-label' }, label), body);
const info = (ic, name, value) => h('div', { class: 'bs-info' }, icon(ic, 'ic--sm'), h('span', { class: 'bs-info__name' }, name), h('span', { class: 'bs-info__value' }, value));

const openLegal = (kind, label) => () => appLegal(kind)
  .then(({ title: t, text, format }) => showDialog({
    title: t,
    icon: 'file-text',
    cls: 'legal',
    ok: null,
    focusOk: true, // focusing the first link would scroll the document to it
    fields: () => [F.node(() => {
      const doc = format === 'markdown' ? renderMarkdown(text) : renderPlainDocument(text);
      doc.tabIndex = 0;
      return doc;
    })],
  }))
  .catch(() => status(`Could not load ${label}`));

function recentPane() {
  const list = h('div', { class: 'bs-list' }, h('p', { class: 'hint' }, 'Loading…'));
  const msg = (t) => list.replaceChildren(h('p', { class: 'hint' }, t));
  getRecent().then(({ items }) => {
    const rows = normalizeRecent(items).slice(0, getRecentLimit());
    if (!rows.length) return msg(getSettings().history === false ? 'Recent documents are turned off in Settings.' : 'No recent documents yet.');
    list.replaceChildren(...rows.map((r) => row('file-text', r.name, new Date(r.opened).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), act(() => openRecent(r.key)))));
  }).catch(() => msg('Could not load recent documents.'));
  const clear = h('button', { class: 'btn btn--icon', type: 'button', onclick: () => { cachedRecent = null; clearRecent().then(() => show('recent')); } }, icon('trash-2', 'ic--sm'), 'Clear recent documents');
  return [
    head('Recent', 'Reopen recently viewed PDFs stored locally on this computer.'),
    list,
    h('div', { class: 'bs-actions' }, clear),
  ];
}

const saveHint = (d) => (d.sample ? 'Sample document: no file behind it' : d.dirty ? 'Has unsaved changes: saved through Save As, never over the original' : 'No changes to save');

function mountHosted(heading, lede, mountFn) {
  const host = h('div', { class: 'bs-section' });
  const cleanup = mountFn(host);
  return { nodes: [head(heading, lede), host], cleanup };
}

const PANES = {
  recent: () => ({ nodes: recentPane() }),
  info: (d) => ({ nodes: renderInfoPane(d, { onEditProperties: () => openDialog('properties') }) }),
  security: (d) => ({ nodes: renderSecurityPane(d, { onProtect: () => openSecurityDialog(), onDecrypt: () => openDecryptDialog() }) }),
  batch: () => mountHosted('Batch Operations', 'Run PDF operations on multiple documents at once without modifying originals.', mountBatchPane),
  save: (d) => ({
    nodes: [
      head('Save', 'Save changes or reveal the active document on disk.'),
      h('div', { class: 'bs-list' },
        row('save', 'Save', saveHint(d), act(() => saveDoc(d.id))),
        row('save-all', 'Save a copy', 'Keep the original untouched', act(() => saveDocCopy(d.id))),
        row('folder-open', 'Show in folder', 'Reveal the file in your file manager', act(() => revealDoc(d.id)))),
    ],
  }),
  saveas: (d) => ({
    nodes: renderSaveAsPane(d, {
      hasForm: Boolean(formController.getState(d.id)?.summary.hasForm),
      onSaveAs: (name) => saveDocAs(d.id, name),
      onSaveCopy: (name) => saveDocCopy(d.id, name),
      onExportAnnotated: (name) => exportAnnotatedDoc(d, { repo: annotationRepo, onWarnings: showExportWarnings, suggestedName: name }),
      onExportOverlays: (name) => textOverlayTool?.exportOverlays(name),
      onSaveForm: (flatten, name) => formController.saveForm(d.id, { flatten, suggestedName: name }),
      onReveal: () => revealDoc(d.id),
    }),
  }),
  export: (d) => ({
    nodes: [
      head('Export', 'Export annotations, pages, optimized copies, or Markdown summaries without leaving Backstage.'),
      h('div', { class: 'bs-list' }, EXPORTS.map(([ic, name, desc, run]) => row(ic, name, desc, () => run(d)))),
    ],
  }),
  print: (d) => mountHosted('Print', 'Configure printer, page range, and preview before printing.', (host) => mountPrintPane(host, d)),
  settings: () => mountHosted('Settings', 'Customize appearance, reading defaults, annotations, performance, and local privacy.', mountSettingsPane),
  about: () => ({ nodes: [aboutPane({ info: getAppInfo, onLicense: openLegal('license', 'License'), onNotices: openLegal('notices', 'Third-Party Notices') })] }),
};

/** Swaps the pane as a true crossfade. The new content is already in place; the old content sits on an opaque ghost layer above it and dissolves away, so nothing ever dips to blank and nothing moves. */
function swapPane(next, fade) {
  const old = pane.firstElementChild, { scrollTop, clientWidth } = pane;
  pane.replaceChildren(next);
  pane.scrollTop = 0;
  if (!fade) { for (const g of root.querySelectorAll('.bs-ghost')) g.remove(); return; }
  if (!old || prefersStill()) return;
  old.style.translate = `0 ${-scrollTop}px`; // the ghost does not scroll: keep the old content where it was
  const ghost = h('div', { class: 'bs-ghost', 'aria-hidden': 'true', inert: true }, old);
  ghost.style.width = `${clientWidth}px`;
  root.append(ghost);
  ghost.animate({ opacity: [1, 0] }, { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' }).onfinish = () => ghost.remove();
}

let washing = null;
// Repaints into (or out of) the About colours as one soft sweep over the real interface (styles/about.css).
function washBrand(toOpal) {
  const html = document.documentElement;
  html.dataset.wash = toOpal ? 'in' : 'out';
  const run = washing = document.startViewTransition(() => show(current, false));
  run.ready.catch(() => {}); // a newer switch skips this one
  run.finished.finally(() => { if (run === washing) delete html.dataset.wash; });
}

function show(id, fade = true) {
  const needsDoc = (i) => NAV.find((n) => n[0] === i)?.[3];
  if (!PANES[id] || (needsDoc(id) && !activeDoc())) id = 'recent';
  const toggled = (id === 'about') !== (current === 'about');
  current = id;
  if (fade && toggled && !prefersStill() && document.startViewTransition) return washBrand(id === 'about');
  if (id === 'about') root.dataset.brand = 'opal'; else delete root.dataset.brand;
  for (const b of nav.querySelectorAll('[data-id]')) {
    b.disabled = Boolean(needsDoc(b.dataset.id) && !activeDoc());
    if (b.dataset.id === id) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  cleanupPane?.();
  cleanupPane = null;
  let built;
  try { built = PANES[id](activeDoc()); } catch (err) { // a pane that throws must not leave the previous pane showing under the new tab's highlight
    console.error(`[backstage] the ${id} pane failed`, err);
    built = { nodes: [head(NAV.find((n) => n[0] === id)[1], 'This page could not be opened.')] };
  }
  cleanupPane = built.cleanup ?? null;
  swapPane(h('div', { class: 'bs-pane__in' }, ...built.nodes), fade);
}

let leaving = null; // the fade-out while the backstage is closing
let barFades = []; // the title bar's matching fade-in

export function openBackstage(id = current) {
  if (leaving) { // reopened mid-fade: climb back from where it got to
    const from = getComputedStyle(root).opacity;
    leaving.cancel();
    barFades.forEach((a) => a.cancel());
    delete document.documentElement.dataset.backstageLeaving;
    leaving = null;
    root.inert = false;
    root.animate({ opacity: [from, 1] }, { duration: 120, easing: 'ease-out' });
  }
  root.hidden = false;
  document.documentElement.dataset.backstage = 'true';
  show(id, false); // the whole layer already fades in
  nav.querySelector('[aria-current]')?.focus();
  bus.emit('backstage:changed', true);
}

export function closeBackstage() {
  if (root.hidden || leaving) return;
  cleanupPane?.();
  cleanupPane = null;
  delete document.documentElement.dataset.backstage;
  bus.emit('backstage:changed', false);
  if (prefersStill()) { root.hidden = true; return; }
  root.inert = true; // no clicks or focus while it fades
  document.documentElement.dataset.backstageLeaving = 'true';
  // The title bar drops its see-through backstage look the moment the flag goes; fade that change in step so the file name and icons do not flash.
  const bar = qs('#titlebar'), timing = { duration: 140, easing: 'ease-in' };
  barFades = [bar.animate({ backgroundColor: ['transparent', getComputedStyle(bar).backgroundColor] }, timing),
    ...[...bar.querySelectorAll('.titlebar__left, .titlebar__right > :not(.window-controls)')].map((el) => el.animate({ opacity: [0, 1] }, timing))];
  const fade = leaving = root.animate({ opacity: [1, 0] }, { duration: 140, easing: 'ease-in', fill: 'forwards' });
  fade.onfinish = () => { root.hidden = true; root.inert = false; fade.cancel(); leaving = null; delete document.documentElement.dataset.backstageLeaving; };
}

export const toggleBackstage = () => (root.hidden || leaving ? openBackstage('recent') : closeBackstage());

export function mountBackstage(el) {
  root = el;
  nav = h('nav', { class: 'bs-nav', 'aria-label': 'File' },
    h('button', { class: 'bs-item bs-back', type: 'button', onclick: closeBackstage }, icon('arrow-left'), 'Back'),
    NAV.map((n) => (n === '|'
      ? h('div', { class: 'bs-nav__sep' })
      : h('button', {
        class: 'bs-item',
        type: 'button',
        dataset: { id: n[0] },
        onclick: () => {
          if (n[0] === 'open') {
            openFile().then((opened) => { if (opened) closeBackstage(); });
            return;
          }
          show(n[0]);
        },
      }, icon(n[2]), n[1]))));
  const topbar = h('div', { class: 'bs-topbar', 'aria-hidden': 'true' });
  pane = h('div', { class: 'bs-pane' });
  root.replaceChildren(nav, topbar, pane);
  bus.on('backstage:open', (id) => openBackstage(id));
  on(document, 'keydown', (e) => {
    if (e.key === 'Escape' && !root.hidden && !qs('.dlg-scrim')) closeBackstage();
  });
}
