// Refreshed Backstage panes: Info, Security, and Save As.
import { h } from '../core/dom.js';
import { normalizeMetadata } from '../models/document.js';
import { loadPdf } from '../pdf/pdf-engine.js';
import { icon } from '../ui/icons.js';

const title = (t) => h('h1', { class: 'bs-title', tabindex: '-1' }, t);
const head = (t, sub) => h('header', { class: 'bs-head' }, title(t), h('p', { class: 'bs-lede' }, sub));
const section = (label, ...body) => h('section', { class: 'bs-section' }, h('h2', { class: 'bs-label' }, label), body);
const info = (ic, name, value) => h('div', { class: 'bs-info' }, icon(ic, 'ic--sm'), h('span', { class: 'bs-info__name' }, name), h('span', { class: 'bs-info__value' }, value));
const row = (ic, name, desc, run) => h('button', { class: 'bs-row', type: 'button', onclick: run },
  icon(ic, 'ic--lg'),
  h('span', { class: 'bs-row__text' }, h('span', { class: 'bs-row__name' }, name), h('span', { class: 'bs-row__desc' }, desc)));

const INFO_FIELDS = [
  ['file-text', 'Title', 'title'], ['user', 'Author', 'author'], ['tag', 'Subject', 'subject'],
  ['hash', 'Keywords', 'keywords'], ['calendar', 'Created', 'created'], ['clock', 'Modified', 'modified'],
  ['cpu', 'Creator', 'creator'], ['layers', 'Producer', 'producer'], ['scroll-text', 'PDF version', 'version'],
];

export function renderInfoPane(d, { onEditProperties }) {
  if (d.sample) return [head('Info', 'Document properties and PDF metadata.'), h('p', { class: 'hint' }, 'Sample documents have no PDF properties.')];
  if (d.loadState !== 'ready') return [head('Info', 'Document properties and PDF metadata.'), h('p', { class: 'hint' }, d.loadState === 'error' ? 'This document could not be opened.' : 'Opening the document…')];
  const rows = INFO_FIELDS.map(([ic, label, key]) => [key, info(ic, label, '—')]);
  const card = h('div', { class: 'bs-card' }, info('file', 'File', d.name), rows.map((r) => r[1]), info('book-open', 'Pages', String(d.pages)));
  loadPdf(d.id).then((pdf) => pdf.getMetadata()).then((raw) => {
    const m = normalizeMetadata(raw?.info);
    for (const [key, rowEl] of rows) rowEl.lastChild.textContent = m[key] ?? '—';
  }).catch(() => {});
  const edit = h('button', { class: 'btn btn--primary btn--icon', type: 'button', onclick: onEditProperties }, icon('sliders-horizontal', 'ic--sm'), 'Edit Properties…');
  return [
    head('Info', 'Document metadata is separate from visible page contents. Edits are saved to a new PDF copy.'),
    section('Document Properties', card),
    h('div', { class: 'bs-actions' }, edit),
  ];
}

export function renderSecurityPane(d, { onProtect, onDecrypt }) {
  if (d.sample) return [head('Security', 'PDF password protection and encryption.'), h('p', { class: 'hint' }, 'Sample documents have no PDF security settings.')];
  if (d.loadState !== 'ready') return [head('Security', 'PDF password protection and encryption.'), h('p', { class: 'hint' }, d.loadState === 'error' ? 'This document could not be opened.' : 'Opening the document…')];
  const statusText = d.encrypted === true ? 'Encrypted (password-protected)' : d.encrypted === false ? 'Not encrypted' : 'Unknown';
  const card = h('div', { class: 'bs-card' }, info('file', 'File', d.name), info('lock', 'Encryption', statusText));
  const protectBtn = h('button', { class: 'btn btn--primary btn--icon', type: 'button', onclick: onProtect }, icon('lock', 'ic--sm'), d.encrypted ? 'Change Password & Permissions…' : 'Protect with Password…');
  const decryptBtn = d.encrypted !== false
    ? h('button', { class: 'btn btn--icon', type: 'button', onclick: onDecrypt }, icon('shield-check', 'ic--sm'), 'Remove Encryption…')
    : null;
  return [
    head('Security', 'Standard PDF encryption via qpdf. Originals are never modified; changes are saved to a new copy.'),
    section('Document Security', card),
    h('p', { class: 'hint' }, 'An open (user) password is required to view the PDF. A permissions (owner) password controls printing, copying, and editing; permission limits are not enforceable by every PDF viewer.'),
    h('div', { class: 'bs-actions' }, protectBtn, decryptBtn),
  ];
}

export function renderSaveAsPane(d, { hasForm, onSaveAs, onSaveCopy, onExportAnnotated, onExportOverlays, onSaveForm, onReveal }) {
  if (d.sample) {
    return [
      head('Save As', 'Save a copy of the active PDF document.'),
      h('p', { class: 'hint' }, 'Sample documents have no underlying PDF file to save.'),
    ];
  }
  const nameInput = h('input', {
    id: 'bs-saveas-name',
    class: 'input',
    type: 'text',
    value: d.name || 'document.pdf',
    placeholder: 'document.pdf',
  });
  const suggestedName = () => {
    const raw = nameInput.value.trim();
    if (!raw) return undefined;
    return /\.pdf$/i.test(raw) ? raw : `${raw}.pdf`;
  };
  const items = [
    row('save-all', 'Save as PDF Copy', 'Choose destination and save a PDF copy', () => onSaveAs(suggestedName())),
    row('copy', 'Save a Copy', 'Save an identical copy without changing the open tab', () => onSaveCopy(suggestedName())),
    row('file-output', 'PDF with Embedded Annotations', 'Embed highlights, notes, and ink markup into the PDF', () => onExportAnnotated(suggestedName())),
    row('signature', 'PDF with Overlays (Text, Images & Signatures)', 'Render Opal text boxes, images, and signatures into pages', () => onExportOverlays(suggestedName())),
    ...(hasForm ? [
      row('file-text', 'Filled Form PDF (Editable)', 'Save filled form fields while keeping fields editable', () => onSaveForm(false, suggestedName())),
      row('circle-check', 'Filled Form PDF (Flattened)', 'Bake filled form values permanently into page content', () => onSaveForm(true, suggestedName())),
    ] : []),
    row('folder-open', 'Show in Folder', 'Reveal the current file in your file manager', () => onReveal()),
  ];

  return [
    head('Save As', 'Choose a suggested filename and output format. Original files on disk are never overwritten.'),
    h('div', { class: 'bs-saveas' },
      h('div', { class: 'bs-saveas__name' },
        h('label', { for: 'bs-saveas-name' }, 'Suggested filename'),
        nameInput),
      section('Save Options', h('div', { class: 'bs-list' }, ...items))),
  ];
}
