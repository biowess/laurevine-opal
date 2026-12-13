// Dialog definitions for the shared shell in dialog.js. Most dialogs route via openDialog() to their feature controllers;
// Settings is defined here too and rendered as a File backstage pane (backstage.js); About is built in backstage.js.
import { bus, status } from '../core/bus.js';
import { saveDoc, saveDocAs } from '../features/documents/save-controller.js';
import { openPropertiesDialog } from '../features/documents/metadata-controller.js';
import { openSecurityDialog } from '../features/documents/password-controller.js';
import { openPrintDialog } from '../features/documents/print-controller.js';
import { openImageExportDialog } from '../features/export/page-image-export.js';
import { openMergeDialog } from '../features/organizer/merge-controller.js';
import { openExtractDialog, openSplitDialog } from '../features/organizer/split-extract.js';
import { openPageFurnitureDialog } from '../features/overlays/page-furniture-controller.js';
import { openPageNumbersDialog } from '../features/overlays/page-numbers-controller.js';
import { openWatermarkDialog } from '../features/overlays/watermark-controller.js';
import { openCompressionDialog } from '../features/processing/compression-controller.js';
import { openImageOptimizationDialog } from '../features/processing/image-optimization-controller.js';
import { openBatchDialog } from '../features/batch/batch-controller.js';
import { exportResearchMarkdown } from '../features/research/markdown-export.js';
import { selectedPages } from './organizer.js';
import { configureCompare } from './compare.js';
import { appInfo } from '../services/ipc.js';
import { F, showDialog } from './dialog.js';
import { activeDoc, clearRecent, docs, openFile } from './docs.js';
import { annotationRepo, COLORS, imageOverlayTool, signatureTool, textOverlayTool } from './reader.js';
import { researchRepo } from './research.js';
import { clearCache, getSettings, updateSettings } from '../features/settings/settings-controller.js';
import { showWorkspace } from './workspace.js';
import { OVERLAY_FONTS } from '../models/overlay.js';

const FOLDERS = ['Documents', 'Desktop', 'Downloads'];
const POSITIONS = ['Center', 'Top left', 'Top center', 'Top right', 'Bottom left', 'Bottom center', 'Bottom right'];
const IMAGES = 'image/png,image/jpeg';

const base = () => activeDoc()?.name.replace(/\.pdf$/i, '') ?? 'Untitled';
const filled = (...xs) => xs.every((x) => String(x).trim());
const any = (...xs) => xs.some((x) => String(x).trim());
const names = () => docs.get().items.map((d) => [d.name, d.name]);
const pages = (o) => F.text('pages', 'Page range', '', { placeholder: 'All pages, or e.g. 1-3, 5', ...o });
const versions = () => appInfo().then((i) => [
  ['Version', i.version],
  ['Electron', i.electron],
  ['Chromium', i.chromium],
  ['Node.js', i.node],
  ['PDF.js', '6.5.438'],
  ['qpdf', '12.4.3'],
  ['pdfcpu', '0.16.4'],
  ['@cantoo/pdf-lib', '2.11.1'],
]);
const D = (title, ic, ok, fields, o) => ({ title, icon: ic, ok, fields, ...o });

export const DIALOGS = {
  saveas: D('Save As', 'save-all', 'Save', () => [
    F.text('name', 'File name', activeDoc()?.name),
    F.sel('where', 'Save in', FOLDERS),
    F.sel('kind', 'File type', [['pdf', 'PDF document'], ['flat', 'PDF with annotations flattened']]),
    F.note('Flattening makes annotations part of the page. Form fields and other interactive features stop working.', { warn: true, show: (v) => v.kind === 'flat' }),
  ], { valid: (v) => filled(v.name) }),

  merge: D('Merge PDFs', 'merge', 'Merge', () => [
    F.checks('files', 'Documents to merge, in tab order', names()),
    F.text('name', 'Output file name', 'Merged.pdf'),
    F.sel('where', 'Save in', FOLDERS),
  ], { valid: (v) => v.files.length > 1 && filled(v.name) }),

  split: D('Split PDF', 'split', 'Split', () => [
    F.sel('mode', 'Split by', [['ranges', 'Page ranges'], ['each', 'Individual pages'], ['groups', 'Equal page groups'], ['at', 'Selected page boundaries']]),
    F.text('ranges', 'Page ranges', '', { placeholder: 'e.g. 1-3, 4-8', show: (v) => v.mode === 'ranges' }),
    F.num('size', 'Pages per file', 2, { min: 1, show: (v) => v.mode === 'groups' }),
    F.text('at', 'Split after pages', '', { placeholder: 'e.g. 3, 7', show: (v) => v.mode === 'at' }),
    F.text('pattern', 'File name pattern', `${base()}-{n}.pdf`),
    F.sel('where', 'Save in', FOLDERS),
  ], { valid: (v) => filled(v.pattern) && ({ ranges: filled(v.ranges), groups: v.size >= 1, at: filled(v.at) }[v.mode] ?? true) }),

  extract: D('Extract Pages', 'file-output', 'Extract', () => [
    F.text('pages', 'Pages to extract', '', { placeholder: 'e.g. 1-3, 5' }),
    F.text('name', 'Output file name', `${base()}-extract.pdf`),
    F.sel('where', 'Save in', FOLDERS),
    F.chk('keep', 'Keep the pages in the original document', true),
  ], { valid: (v) => filled(v.pages, v.name) }),

  compress: D('Compress PDF', 'file-archive', 'Compress', () => {
    const custom = (v) => v.preset === 'custom';
    const imgs = (v) => custom(v) && v.images;
    return [
      F.seg('preset', 'Preset', [['light', 'Light'], ['balanced', 'Balanced'], ['strong', 'Strong'], ['custom', 'Custom']], 'balanced'),
      F.note('Optimizes the file structure only. Images are not changed.', { show: (v) => v.preset === 'light' }),
      F.note('Optimizes the structure and recompresses large images. Quality stays close to the original.', { show: (v) => v.preset === 'balanced' }),
      F.note('Smallest file. Images are downsampled and may look softer or lose detail.', { warn: true, show: (v) => v.preset === 'strong' }),
      F.chk('images', 'Optimize images', true, { show: custom }),
      F.sel('dpi', 'Downsample images to', ['Off', '300 dpi', '150 dpi', '96 dpi'], '150 dpi', { show: imgs }),
      F.rng('quality', 'Image quality', 80, { show: imgs }),
      F.chk('streams', 'Compress streams', true, { show: custom }),
      F.chk('objstm', 'Optimize object streams', true, { show: custom }),
      F.text('name', 'Output file name', `${base()}-compressed.pdf`),
    ];
  }, { valid: (v) => filled(v.name) }),

  batch: D('Batch Operations', 'files', 'Start', () => [
    F.checks('files', 'Files', names()),
    F.sel('op', 'Operation', [['compress', 'Compress'], ['rotate', 'Rotate pages'], ['watermark', 'Add watermark'], ['numbers', 'Add page numbers']]),
    F.sel('preset', 'Compression preset', ['Light', 'Balanced', 'Strong'], 'Balanced', { show: (v) => v.op === 'compress' }),
    F.sel('turn', 'Rotate by', ['90° clockwise', '90° counterclockwise', '180°'], undefined, { show: (v) => v.op === 'rotate' }),
    F.text('mark', 'Watermark text', 'CONFIDENTIAL', { show: (v) => v.op === 'watermark' }),
    F.sel('pos', 'Number position', ['Bottom center', 'Bottom right', 'Top center'], undefined, { show: (v) => v.op === 'numbers' }),
    F.text('pattern', 'File name rule', '{name}-processed.pdf'),
    F.sel('where', 'Output folder', ['Same folder as the original', ...FOLDERS]),
    F.chk('keep', 'Keep the original files', true),
  ], { valid: (v) => v.files.length > 0 && filled(v.pattern) && (v.op !== 'watermark' || filled(v.mark)) }),

  compare: D('Compare Documents', 'diff', 'Compare', () => {
    const list = docs.get().items.length ? names() : [['', 'No open documents']];
    const a = activeDoc();
    return [
      F.sel('a', 'First document (original)', list, a?.name),
      F.sel('b', 'Second document (revised)', list, docs.get().items.find((d) => d !== a)?.name),
      F.seg('method', 'Method', [['both', 'Both'], ['visual', 'Visual'], ['text', 'Text']], 'both'),
      F.sel('align', 'Page alignment', [['number', 'Match by page number'], ['content', 'Match by content']]),
      F.rng('sens', 'Visual sensitivity', 50, { show: (v) => v.method !== 'text' }),
    ];
  }, { valid: (v) => v.a && v.b && v.a !== v.b, done: (v) => { configureCompare(v); showWorkspace('compare'); } }),

  inserttext: D('Insert Text', 'text-cursor-input', 'Insert', () => [
    F.area('text', 'Text'),
    F.sel('font', 'Font', OVERLAY_FONTS, undefined, { half: true }),
    F.num('size', 'Size (pt)', 12, { min: 4, max: 200, half: true }),
    F.color('color', 'Color', '#26211d', { half: true, auto: '#26211d' }),
    F.sel('align', 'Alignment', ['Left', 'Center', 'Right'], undefined, { half: true }),
    F.sel('pos', 'Position', POSITIONS),
  ], { valid: (v) => filled(v.text) && v.size >= 4, done: (v) => textOverlayTool?.insertFromDialog(v) }),

  insertimage: D('Insert Image', 'image', 'Insert', () => [
    F.file('image', 'Image (PNG or JPEG)', { accept: IMAGES }),
    F.num('width', 'Width (% of page)', 50, { min: 1, max: 100, half: true }),
    F.num('rotation', 'Rotation (°)', 0, { min: -180, max: 180, half: true }),
    F.sel('pos', 'Position', POSITIONS),
    F.rng('opacity', 'Opacity', 100),
  ], { valid: (v) => v.image.length > 0 && v.width >= 1 }),

  signature: D('Signature', 'signature', 'Apply', () => [
    F.seg('method', 'Signature', [['draw', 'Draw'], ['import', 'Import image']]),
    F.pad('ink', 'Draw your signature', { show: (v) => v.method === 'draw' }),
    F.file('image', 'Signature image (PNG or JPEG)', { accept: IMAGES, show: (v) => v.method === 'import' }),
    F.num('width', 'Width (% of page)', 25, { min: 1, max: 100, half: true }),
    F.sel('pos', 'Position', POSITIONS, 'Bottom right', { half: true }),
    F.note('A visual signature is only an image placed on the page. It is not a cryptographic digital signature and is not verified.', { warn: true }),
  ], { valid: (v) => (v.method === 'draw' ? v.ink : v.image.length > 0) && v.width >= 1 }),

  watermark: D('Watermark', 'stamp', 'Apply', () => [
    F.seg('kind', 'Watermark', [['text', 'Text'], ['image', 'Image']]),
    F.text('text', 'Text', 'CONFIDENTIAL', { show: (v) => v.kind === 'text' }),
    F.file('image', 'Image (PNG or JPEG)', { accept: IMAGES, show: (v) => v.kind === 'image' }),
    F.sel('pos', 'Position', POSITIONS, undefined, { half: true }),
    F.num('size', 'Size (%)', 60, { min: 1, max: 200, half: true }),
    F.num('rotation', 'Rotation (°)', -45, { min: -180, max: 180, half: true }),
    pages({ half: true, placeholder: 'All pages' }),
    F.rng('opacity', 'Opacity', 30),
  ], { valid: (v) => (v.kind === 'text' ? filled(v.text) : v.image.length > 0) && v.size >= 1 }),

  headerfooter: D('Header and Footer', 'panel-top', 'Apply', () => [
    F.seg('where', 'Add to', [['header', 'Header'], ['footer', 'Footer']]),
    F.text('left', 'Left'),
    F.text('center', 'Center'),
    F.text('right', 'Right'),
    F.note('Use {page}, {pages} and {date} for the page number, page count and date.'),
    F.num('margin', 'Margin (pt)', 36, { min: 0, max: 200, half: true }),
    pages({ half: true, placeholder: 'All pages' }),
  ], { valid: (v) => any(v.left, v.center, v.right) && v.margin >= 0 }),

  pagenumbers: D('Page Numbering', 'hash', 'Apply', () => [
    F.sel('pos', 'Position', ['Bottom center', 'Bottom left', 'Bottom right', 'Top center', 'Top left', 'Top right'], undefined, { half: true }),
    F.sel('format', 'Number format', [['1', '1, 2, 3'], ['i', 'i, ii, iii'], ['I', 'I, II, III'], ['a', 'a, b, c']], undefined, { half: true }),
    F.num('start', 'Starting number', 1, { min: 0, half: true }),
    pages({ half: true, placeholder: 'All pages' }),
    F.text('prefix', 'Prefix', '', { half: true }),
    F.text('suffix', 'Suffix', '', { half: true }),
    F.chk('skip', 'Skip the first page'),
  ], { valid: (v) => v.start >= 0 }),

  password: D('Password Protection', 'lock', 'Protect', () => [
    F.pass('user', 'Open password'),
    F.pass('confirm', 'Confirm password'),
    F.note('The passwords do not match.', { warn: true, show: (v) => v.confirm && v.user !== v.confirm }),
    F.pass('owner', 'Permissions password (optional)'),
    F.sel('enc', 'Encryption', ['AES-256', 'AES-128']),
    F.checks('allow', 'Allowed actions', [['print', 'Printing'], ['copy', 'Copying text'], ['edit', 'Editing and annotating']]),
    F.note('A lost password cannot be recovered. Permission limits are respected by most, but not all, PDF software.', { warn: true }),
  ], { valid: (v) => filled(v.user) && v.user === v.confirm }),

  print: D('Print', 'printer', 'Print', () => [
    F.sel('printer', 'Printer', ['System default', 'Save as PDF']),
    F.sel('range', 'Pages', [['all', 'All pages'], ['current', 'Current page'], ['custom', 'Page range']]),
    F.text('custom', 'Page range', '', { placeholder: 'e.g. 1-3, 5', show: (v) => v.range === 'custom' }),
    F.num('copies', 'Copies', 1, { min: 1, max: 99, half: true }),
    F.sel('orientation', 'Orientation', ['Automatic', 'Portrait', 'Landscape'], undefined, { half: true }),
    F.seg('color', 'Color', [['color', 'Color'], ['gray', 'Grayscale']]),
  ], { valid: (v) => v.copies >= 1 && (v.range !== 'custom' || filled(v.custom)) }),

  research: D('Research Notes', 'notebook-pen', 'Save note', () => {
    const d = activeDoc();
    return [
      F.text('doc', 'Document', d?.name ?? '', { readonly: true, half: true }),
      F.num('page', 'Page', d?.page ?? 1, { min: 1, max: d?.pages, half: true }),
      F.area('note', 'Note', '', { rows: 5 }),
      F.chk('link', 'Link to the current highlight', true),
      F.btn('Export notes as Markdown…', () => exportResearchMarkdown(activeDoc(), { repo: researchRepo, annotations: annotationRepo })),
    ];
  }, { valid: (v) => filled(v.note) && v.page >= 1 }),

  settings: {
    title: 'Settings', icon: 'settings', ok: null,
    foot: 'Saved locally on this computer. Options marked Unavailable are planned for a future release.',
    pages: () => {
      const s = getSettings();
      const live = (k) => ({ live: (v) => updateSettings({ [k]: v }) });
      return [
        ['General', 'sliders-horizontal', [
          F.sel('recent', 'Recent documents to remember', [['5', '5'], ['10', '10'], ['20', '20']], s.recent, live('recent')),
          F.chk('restore', 'Restore open documents when Opal starts', s.restore, live('restore')),
          F.sel('startup', 'On startup', [['last', 'Show the last document'], ['empty', 'Show an empty workspace'], ['open', 'Show Open Document']], s.startup, live('startup')),
          F.sel('saveMode', 'Default save behavior (Unavailable)', [['ask', 'Ask every time'], ['copy', 'Save a copy']], s.saveMode, { disabled: true }),
          F.note('Save always preserves the original document and writes changes through Save As.'),
        ]],
        ['Appearance', 'palette', [
          F.seg('theme', 'Theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Night']], s.theme, live('theme')),
          F.sel('accent', 'Accent color', [['orange', 'Opal orange'], ['deep', 'Deep orange'], ['warm', 'Warm orange']], s.accent, live('accent')),
          F.sel('density', 'Interface density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], s.density, live('density')),
          F.chk('leftOpen', 'Show the navigation panel', s.leftOpen, live('leftOpen')),
          F.chk('rightOpen', 'Show the contextual panel', s.rightOpen, live('rightOpen')),
        ]],
        ['Reading', 'book-open', [
          F.sel('zoom', 'Default zoom', [['width', 'Fit width'], ['page', 'Fit page'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%']], s.zoom, live('zoom')),
          F.sel('layout', 'Default page layout', [['continuous', 'Continuous'], ['single', 'Single page'], ['spread', 'Two-page spread']], s.layout, live('layout')),
          F.sel('bg', 'Document background', [['paper', 'Warm paper'], ['neutral', 'Neutral gray'], ['dark', 'Dark']], s.bg, live('bg')),
          F.chk('smooth', 'Smooth scrolling', s.smooth, live('smooth')),
        ]],
        ['Annotations', 'highlighter', [
          F.sel('highlight', 'Default highlight color', COLORS.map((c) => [c, c[0].toUpperCase() + c.slice(1)]), s.highlight, live('highlight')),
          F.sel('stroke', 'Default stroke thickness', [['1', '1 pt'], ['2', '2 pt'], ['3', '3 pt'], ['5', '5 pt']], String(s.stroke), { live: (v) => updateSettings({ stroke: Number(v) }) }),
          F.rng('opacity', 'Default opacity', s.opacity, { min: 10, max: 100, ...live('opacity') }),
          F.text('author', 'Author name', s.author, live('author')),
        ]],
        ['Performance', 'gauge', [
          F.sel('quality', 'Rendering quality', [['balanced', 'Balanced'], ['fast', 'Faster'], ['high', 'Sharper']], s.quality, live('quality')),
          F.sel('cache', 'Page cache (Unavailable)', ['64 MB', '128 MB', '256 MB', '512 MB'], s.cache, { disabled: true }),
          F.chk('background', 'Run large operations in the background (Unavailable)', s.background, { disabled: true }),
          F.chk('gpu', 'Use hardware acceleration', s.gpu, live('gpu')),
          F.note('Page cache size and background toggle cannot be changed here; hardware acceleration applies to newly opened documents.'),
        ]],
        ['Privacy', 'shield-check', [
          F.note('Documents are processed on this computer. Opal has no accounts, cloud processing or telemetry.'),
          F.chk('history', 'Remember recently opened documents', s.history, live('history')),
          F.btn('Clear recent documents', clearRecent),
        ]],
        ['Advanced', 'settings', [
          F.btn('Clear cache', clearCache),
          F.chk('log', 'Write a diagnostic log (Unavailable)', s.log, { disabled: true }),
          F.kv([], { load: versions }),
        ]],
      ];
    },
  },
};

// Open, Save and Save As go to main's native dialogs through docs.js / save-controller.js (the HTML Save As
// definition above is superseded and kept only until cleanup). Save and Save As need an open document.
export function openDialog(id, preset) {
  if (id === 'open') return openFile();
  if (id === 'batch') return openBatchDialog(preset);
  if (id === 'merge') return openMergeDialog(preset);
  if (id === 'split') return openSplitDialog();
  const d = activeDoc();
  if (id === 'extract') return d && openExtractDialog(preset?.pages ?? selectedPages(d.id));
  if (id === 'exportimages') return d && openImageExportDialog(d, preset);
  if (id === 'properties') return d && openPropertiesDialog();
  if (id === 'password') return d && openSecurityDialog();
  if (id === 'print') return d && openPrintDialog();
  if (id === 'settings') return bus.emit('backstage:open', 'settings');
  if (id === 'save') return d && saveDoc(d.id);
  if (id === 'saveas') return d && bus.emit('backstage:open', 'saveas');
  if (id === 'insertimage') return imageOverlayTool?.openInsertDialog();
  if (id === 'signature') return signatureTool?.openDialog(preset);
  if (id === 'watermark') return d && openWatermarkDialog(preset);
  if (id === 'headerfooter') return d && openPageFurnitureDialog(preset);
  if (id === 'pagenumbers') return d && openPageNumbersDialog(preset);
  if (id === 'compress') return d && openCompressionDialog(preset);
  if (id === 'optimizeimages') return d && openImageOptimizationDialog(preset);
  return showDialog(DIALOGS[id], preset);
}

// Global shortcuts (Ctrl/Cmd+O, S, Shift+S, P) are registered in features/commands/command-registry.js via shortcut-manager.js.
export function mountDialogs() {}
