// Ribbon: tab row plus the command groups of the selected tab. File opens the backstage instead of a tab body.
// Commands whose features are not built yet report that in the status bar rather than doing nothing silently.
import { bus, status } from '../core/bus.js';
import { h, qs } from '../core/dom.js';
import { storage } from '../core/storage.js';
import { formatShortcut, toAriaKeyshortcuts } from '../features/commands/shortcut-manager.js';
import { bindColorPopover } from '../ui/color-picker.js';
import { openMoreColors } from '../ui/color-dialog.js';
import { icon } from '../ui/icons.js';
import { openBackstage, toggleBackstage, exportAnnotationsPrompt } from './backstage.js';
import { openDialog } from './dialogs.js';
import { fitRibbon } from './ribbon-collapse.js';
import { activeDoc, docs } from './docs.js';
import { layout, showPanel, sidebarsLocked, toggleSidebar } from './layout.js';
import { stepDiff } from './compare.js';
import { openResearchNoteForm, stepResearchNote } from './research.js';
import { COLORS, annotationHistory, copySelection, deleteSelectedAnnotations, fit, hasSelectedAnnotations, imageOverlayTool, openSearch, pasteFromClipboard, setLayout, setTool, stepPage, stepZoom, textOverlayTool, tools } from './reader.js';
import { colorHex } from '../features/annotations/text-markup-tools.js';
import { OVERLAY_FONTS } from '../models/overlay.js';
import { buildImageGroups, syncImageControl } from '../features/overlays/image-ribbon.js';
import { detectAndSelectBlankPages, pageCommand, selectPages, startCrop, startImportPages, startReorder } from './organizer.js';
import { toggleFullscreen, toggleReadingMode, uiState } from './shell.js';
import { showWorkspace, workspace } from './workspace.js';

// Item constructors: l = label, i = icon, run = action. `free` items stay enabled with no document open; `modes` lists the workspaces an item is useful in, and it is faded out in the others.
const R = ['reader'];
const A = (l, i, run, o) => ({ l, i, run, ...o });
export const focusAnnotationFilter = () => {
  showPanel('right', 'annots');
  requestAnimationFrame(() => qs('#panel-right .alist__search-in')?.focus());
};
const TOOL = (l, i, tool) => A(l, i, () => setTool(tool, l), { tool, modes: R });
const VIEW = (l, i, view) => A(l, i, () => setLayout(view), { view, modes: R });
const DLG = (l, i, id, o = {}) => A(l, i, () => openDialog(id, o.preset), o);
const SIDE = (l, i, side) => A(l, i, () => toggleSidebar(side), { side, free: true });
const WS = (l, i, ws, o) => A(l, i, () => showWorkspace(ws), { ws, ...o });
const PANEL = (l, i, side, id, toggle) => A(l, i, () => showPanel(side, id, toggle), { panel: [side, id], free: true });

// A group is [name, entries]. A top-level item is a large button, an array is a stack of small buttons.
const TABS = {
  Home: [
    ['Clipboard', [A('Paste', 'clipboard-paste', () => pasteFromClipboard(), { free: true, modes: R }), [A('Copy', 'copy', () => copySelection('auto'), { free: true, modes: R }), A('Copy text', 'file-text', () => copySelection('text'), { modes: R })]]],
    ['Navigation', [A('Search', 'search', openSearch, { modes: R }), [A('Previous page', 'chevron-up', () => stepPage(-1), { modes: R }), A('Next page', 'chevron-down', () => stepPage(1), { modes: R })]]],
    ['Reading', [TOOL('Select', 'mouse-pointer-2', 'select'), TOOL('Hand', 'hand', 'hand'),
      [A('Zoom in', 'zoom-in', () => stepZoom(1), { modes: R }), A('Zoom out', 'zoom-out', () => stepZoom(-1), { modes: R })],
      [A('Fit page', 'maximize', () => fit('page'), { modes: R }), A('Fit width', 'move-horizontal', () => fit('width'), { modes: R })]]],
    ['Document', [DLG('Save', 'save', 'save'), [DLG('Print', 'printer', 'print'), DLG('Properties', 'info', 'properties')]]],
    ['Quick actions', [DLG('Merge', 'merge', 'merge', { free: true }), WS('Organize Pages', 'layout-grid', 'organizer'),
      [DLG('Compress', 'file-archive', 'compress'), DLG('Batch', 'files', 'batch', { free: true }), A('Export', 'file-output', () => openBackstage('export'))]]],
  ],
  Annotate: [
    ['Text markup', [TOOL('Highlight', 'highlighter', 'highlight'),
      [TOOL('Underline', 'underline', 'underline'), TOOL('Strikethrough', 'strikethrough', 'strike'), TOOL('Squiggly', 'waves', 'squiggly')]]],
    ['Notes', [TOOL('Sticky note', 'sticky-note', 'note'),
      [TOOL('Text comment', 'message-square', 'comment'), TOOL('Callout', 'message-square-quote', 'callout')]]],
    ['Drawing', [TOOL('Pen', 'pen-tool', 'pen'),
      [TOOL('Eraser', 'eraser', 'eraser'), TOOL('Line', 'minus', 'line'), TOOL('Arrow', 'arrow-up-right', 'arrow')],
      [TOOL('Rectangle', 'square', 'rect'), TOOL('Ellipse', 'circle', 'ellipse')]]],
    ['Appearance', ['swatches', 'sliders']],
    ['Management', [A('Delete', 'trash-2', () => deleteSelectedAnnotations(), { annotDel: true }), [A('Undo', 'undo-2', () => annotationHistory.undo(), { hist: 'undo' }), A('Redo', 'redo-2', () => annotationHistory.redo(), { hist: 'redo' })], PANEL('Annotations', 'list-tree', 'right', 'annots')]],
  ],
  Organize: [
    ['Pages', [A('Insert blank', 'file-plus', () => pageCommand('insertBlank')), [A('From PDF', 'file-input', startImportPages), A('Delete', 'file-minus', () => pageCommand('delete')), DLG('Extract', 'file-output', 'extract')], A('Duplicate', 'copy-plus', () => pageCommand('duplicate'))]],
    ['Transform', [[A('Rotate clockwise', 'rotate-cw', () => pageCommand('rotate', { direction: 'cw' })), A('Rotate counterclockwise', 'rotate-ccw', () => pageCommand('rotate', { direction: 'ccw' })), A('Crop pages', 'crop', startCrop)]]],
    ['Assembly', [WS('Organize Pages', 'layout-grid', 'organizer'), [DLG('Merge PDFs', 'merge', 'merge', { free: true }), DLG('Split PDF', 'split', 'split'), A('Reorder', 'arrow-left-right', startReorder)]]],
    ['Select', [[A('Select all', 'square-check-big', () => selectPages('all')), A('Invert selection', 'arrow-left-right', () => selectPages('invert'))]]],
    ['Cleanup', [[A('Detect blank pages', 'file-search', () => detectAndSelectBlankPages())]]],
  ],
  Insert: [
    ['Text', [TOOL('Text box', 'text-cursor-input', 'textbox')]], // draw a box on the page and type
    ['Images', [DLG('Image', 'image', 'insertimage', { modes: R })]],
    ['Signature', [DLG('Signature', 'signature', 'signature', { modes: R }), [DLG('Draw', 'pen-tool', 'signature', { preset: { method: 'draw' }, modes: R }), DLG('Saved', 'stamp', 'signature', { preset: { method: 'saved' }, modes: R })]]],
    ['Page elements', [DLG('Watermark', 'stamp', 'watermark'), DLG('Header', 'panel-top', 'headerfooter', { preset: { where: 'header' } }),
      DLG('Footer', 'panel-bottom', 'headerfooter', { preset: { where: 'footer' } }), DLG('Page numbers', 'hash', 'pagenumbers', { preset: { mode: 'pagenumbers' } })]],
    ['Export', [A('Export PDF', 'file-output', () => textOverlayTool?.exportOverlays())]], // a copy of the PDF with the text boxes drawn in
  ],
  Review: [
    ['Comparison', [[A('Previous diff', 'arrow-left', () => stepDiff(-1), { free: true, modes: ['compare'] }), A('Next diff', 'arrow-right', () => stepDiff(1), { free: true, modes: ['compare'] })]]],
    ['Annotations', [PANEL('View all', 'list-tree', 'right', 'annots'), [A('Filter', 'list-filter', focusAnnotationFilter), A('Export', 'file-output', exportAnnotationsPrompt)]]],
    ['Research', [A('Add note', 'notebook-pen', () => openResearchNoteForm(), { free: true, modes: ['research'] }), [A('Previous note', 'arrow-left', () => stepResearchNote(-1), { free: true, modes: ['research'] }), A('Next note', 'arrow-right', () => stepResearchNote(1), { free: true, modes: ['research'] })]]],
    ['Inspection', [[DLG('Metadata', 'info', 'properties'), PANEL('Page info', 'file-text', 'right', 'props'), DLG('Protect', 'lock', 'password')]]],
  ],
  View: [
    ['Page layout', [VIEW('Single page', 'file-text', 'single'), VIEW('Continuous', 'scroll-text', 'continuous'), VIEW('Two pages', 'columns-2', 'spread')]],
    ['Zoom', [[A('Zoom in', 'zoom-in', () => stepZoom(1), { modes: R }), A('Zoom out', 'zoom-out', () => stepZoom(-1), { modes: R }),
      A('Custom', 'gauge', () => qs('#zoom-input').focus(), { modes: R })],
    A('Fit page', 'maximize', () => fit('page'), { modes: R }), A('Fit width', 'move-horizontal', () => fit('width'), { modes: R })]],
    ['Panels', [[SIDE('Left sidebar', 'panel-left', 'left'), SIDE('Right sidebar', 'panel-right', 'right')],
      [PANEL('Thumbnails', 'layout-grid', 'left', 'thumbs', true), PANEL('Annotations', 'list-tree', 'right', 'annots', true)]]],
    ['Workspace', [WS('Reader', 'book-open', 'reader', { free: true }), WS('Organizer', 'layout-grid', 'organizer'), WS('Compare', 'diff', 'compare', { free: true }), WS('Research', 'book-open-text', 'research', { free: true })]],
    ['Interface', [A('Full screen', 'maximize-2', () => toggleFullscreen(), { fullscreen: true, free: true }), A('Reading mode', 'book-open', () => toggleReadingMode(), { readingMode: true, free: true })]],
  ],
};

// Contextual tabs: shown (in the accent colour) only while a text box or Opal image is selected on the page.
const CONTEXT_TAB = 'Text Box';
const IMAGE_TAB = 'Image';
const CONTEXT_TABS = [CONTEXT_TAB, IMAGE_TAB];
const TEXT_BOX = [
  ['Font', ['textfont']],
  ['Alignment', [[A('Left', 'align-left', () => textOverlayTool?.restyleSelected({ align: 'left' }), { talign: 'left' }), A('Center', 'align-center', () => textOverlayTool?.restyleSelected({ align: 'center' }), { talign: 'center' }),
    A('Right', 'align-right', () => textOverlayTool?.restyleSelected({ align: 'right' }), { talign: 'right' })]]],
  ['Arrange', [[A('Rotate left', 'rotate-ccw', () => textOverlayTool?.rotateSelected(-90)), A('Rotate right', 'rotate-cw', () => textOverlayTool?.rotateSelected(90))]]],
];

let buttons = []; // [element, item] for the visible tab, refreshed by sync()
let groupControls = []; // [grp, ctls] for the visible tab

function pressed(it) {
  const l = layout.get();
  if (it.tool) return tools.get().tool === it.tool;
  if (it.color) return tools.get().color === it.color;
  if (it.custom) return tools.get().color.startsWith('#'); // a color picked with More colors
  if (it.tfmt) return Boolean(textOverlayTool?.selected()?.[it.tfmt]);
  if (it.talign) return textOverlayTool?.selected()?.align === it.talign;
  if (it.ws) return workspace.get().mode === it.ws;
  if (it.view) return activeDoc()?.layout === it.view;
  if (it.side) return !sidebarsLocked() && l[`${it.side}Open`];
  if (it.panel) return !sidebarsLocked() && l[`${it.panel[0]}Open`] && l[`${it.panel[0]}Panel`] === it.panel[1];
  if (it.fullscreen) return uiState.get().fullscreen;
  if (it.readingMode) return uiState.get().readingMode;
  return undefined; // plain action: not a toggle
}

let lastImgId = null;

function sync(ribbonEl) {
  const hasDoc = Boolean(activeDoc());
  const box = textOverlayTool?.selected();
  const img = imageOverlayTool?.selected();
  const imgChanged = (img?.id ?? null) !== lastImgId;
  lastImgId = img?.id ?? null;
  const cropping = Boolean(imageOverlayTool?.isCropping());
  const mode = workspace.get().mode;
  for (const [el, it] of buttons) {
    el.disabled = (it.modes && !it.modes.includes(mode)) || (it.side || it.panel ? sidebarsLocked() : it.hist ? !annotationHistory.can(it.hist) : it.annotDel ? !hasSelectedAnnotations() : !hasDoc && !it.free);
    if (it.opacity) el.value = String(Math.round((tools.get().opacity ?? 1) * 100));
    if (it.stroke) el.value = String(tools.get().strokeWidth ?? 2);
    it.paint?.();
    if (it.custom) {
      const c = tools.get().color;
      if (c.startsWith('#')) el.style.setProperty('--c', c); else el.style.removeProperty('--c');
    }
    if (it.tctl && box && document.activeElement !== el) el.value = String(box[it.tctl]); // a field being typed in is not overwritten
    if (it.tctl === 'color' && box) el.style.setProperty('--c', box.color);
    syncImageControl(el, it, img, cropping, imgChanged);
    const p = pressed(it);
    if (p !== undefined) el.setAttribute('aria-pressed', String(Boolean(p)));
  }
  for (const [grp, ctls] of groupControls) {
    grp.classList.toggle('is-disabled', ctls.length > 0 && ctls.every((c) => c.disabled));
  }
}

const LABEL_TO_CMD = {
  Copy: 'edit.copy',
  'Copy text': 'edit.copyText',
  Paste: 'edit.paste',
  Search: 'nav.search',
  'Previous page': 'nav.prevPage',
  'Next page': 'nav.nextPage',
  'Zoom in': 'view.zoomIn',
  'Zoom out': 'view.zoomOut',
  Save: 'doc.save',
  Print: 'doc.print',
  Undo: 'annot.undo',
  Redo: 'annot.redo',
  'Full screen': 'view.fullscreen',
  'Reading mode': 'view.readingMode',
};

const button = (it, big, registry) => {
  const combo = registry?.get(LABEL_TO_CMD[it.l])?.shortcut;
  const title = combo ? `${it.l} (${formatShortcut(combo)})` : it.l;
  const el = h('button', {
    class: `rbtn rbtn--${big ? 'lg' : 'sm'}${it.ico ? ' rbtn--ico' : ''}${it.i2 ? ' rbtn--pair' : ''}`, type: 'button', title, onclick: it.run, 'aria-label': it.l,
    onmousedown: it.ico ? (e) => e.preventDefault() : null, // keep the caret in the text box while formatting
    ...(combo && { 'aria-keyshortcuts': toAriaKeyshortcuts(combo) }),
  }, icon(it.i, big ? 'ic--lg' : ''), it.i2 && icon(it.i2), it.ico ? null : h('span', {}, it.l)); // i2: a second icon sitting tight against the first
  buttons.push([el, it]);
  return el;
};

// Appearance group (Annotate tab): four preset colours with a More colors button under them (it opens the More Colors dialog directly), and Opacity / Stroke sliders in the same style as the dialogs' (.rng).
const swatches = () => {
  const more = h('button', { class: 'rbtn rbtn--sm rmore', type: 'button', title: 'More colors', onclick: () => openMoreColors({ value: colorHex(tools.get().color) ?? '#ffe066', opener: more, onPick: (hex) => tools.set({ color: hex }) }) }, h('i', { class: 'rmore__dot' }), h('span', {}, 'More colors'));
  buttons.push([more, { custom: true, modes: R }]);
  return h('div', { class: 'rcolors' },
    h('div', { class: 'rswatches', role: 'group', 'aria-label': 'Annotation color' }, COLORS.map((c) => {
      const el = h('button', { class: 'rswatch', type: 'button', dataset: { color: c }, title: `Color: ${c}`, 'aria-label': `Color: ${c}`, onclick: () => tools.set({ color: c }) });
      buttons.push([el, { color: c, modes: R }]);
      return el;
    })),
    h('div', { class: 'rmore__wrap' }, more));
};

// Label + slider + value. paint() keeps the track fill and the readout in step with the value (also when sync() sets it).
const slider = (label, flag, attrs, fmt, change) => {
  const el = h('input', { type: 'range', ...attrs, 'aria-label': label, oninput: () => { paint(); change(el.valueAsNumber); } });
  const out = h('output', { class: 'rng__out' });
  const paint = () => { el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`); out.textContent = fmt(el.valueAsNumber); };
  buttons.push([el, { [flag]: true, paint, modes: R }]);
  return h('label', { class: 'rapp' }, h('span', { class: 'rapp__lbl' }, label), h('div', { class: 'rng' }, el, out));
};
// Default opacity of new markup (tools.opacity, kept by features/annotations/text-markup-tools.js).
const opacity = () => slider('Opacity', 'opacity', { min: 10, max: 100, step: 5, value: 100, title: 'Opacity' }, (v) => `${v}%`, (v) => tools.set({ opacity: v / 100 }));
// Stroke thickness in pt: default of new shapes and pen strokes (tools.strokeWidth, initialised by shape-tools.js) and of the selected shapes.
const stroke = () => slider('Stroke', 'stroke', { min: 0.5, max: 12, step: 0.5, value: 2, title: 'Stroke thickness' }, (v) => `${v} pt`, (v) => tools.set({ strokeWidth: v }));

// Font group of the Text Box tab, laid out like Word's: family, size, grow/shrink; then bold, italic, underline, strikethrough, colour, clear. sync() fills it from the selected box.
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 36, 48, 72];
const textFont = () => {
  const patch = (p) => { textOverlayTool?.restyleSelected(p); textOverlayTool?.focusEditor(); };
  const font = h('select', { class: 'input rtext__font', title: 'Font', 'aria-label': 'Font family', onchange: () => patch({ fontFamily: font.value }) }, OVERLAY_FONTS.map((f) => h('option', { value: f }, f)));
  const size = h('select', { class: 'input rtext__size', title: 'Font size (pt)', 'aria-label': 'Font size', onchange: () => patch({ fontSize: Number(size.value) }) }, SIZES.map((s) => h('option', { value: String(s) }, String(s))));
  const step = (dir) => () => { const cur = textOverlayTool?.selected()?.fontSize ?? 12; patch({ fontSize: (dir > 0 ? SIZES.find((s) => s > cur) : SIZES.findLast((s) => s < cur)) ?? cur }); };
  const sizeBtn = (l, dir) => A(l, 'type', step(dir), { ico: true, i2: dir > 0 ? 'arrow-up' : 'arrow-down' });
  const color = h('button', { class: 'rbtn rbtn--sm rbtn--ico rtext__swatch', type: 'button', title: 'Font color', 'aria-label': 'Font color', onmousedown: (e) => e.preventDefault() }, icon('type')); // mousedown kept: the caret stays in the text box
  bindColorPopover(color, { get: () => textOverlayTool?.selected()?.color ?? color.value, auto: '#26211d', onPick: (c) => { color.style.setProperty('--c', c); patch({ color: c }); } });
  const fmt = (l, i, key) => A(l, i, () => textOverlayTool?.restyleSelected((c) => ({ [key]: !c[key] })), { ico: true, tfmt: key });
  const clear = A('Clear formatting', 'eraser', () => textOverlayTool?.restyleSelected({ bold: false, italic: false, underline: false, strike: false }), { ico: true });
  buttons.push([font, { tctl: 'fontFamily' }], [size, { tctl: 'fontSize' }], [color, { tctl: 'color' }]);
  return h('div', { class: 'rtext' },
    h('div', { class: 'rtext__row' }, font, size, button(sizeBtn('Increase font size', 1), false), button(sizeBtn('Decrease font size', -1), false)),
    h('div', { class: 'rtext__row' }, button(fmt('Bold', 'bold', 'bold'), false), button(fmt('Italic', 'italic', 'italic'), false), button(fmt('Underline', 'underline', 'underline'), false), button(fmt('Strikethrough', 'strikethrough', 'strike'), false),
      color, button(clear, false)));
};

const group = (registry) => ([name, entries]) => h('div', { class: 'rgroup', role: 'group', 'aria-label': name },
  h('div', { class: 'rgroup__body' }, entries.map((e) => (e === 'swatches' ? swatches() : e === 'sliders' ? h('div', { class: 'rapps' }, opacity(), stroke()) : e === 'textfont' ? textFont() : Array.isArray(e)
    ? h('div', { class: 'rstack' }, e.map((it) => button(it, false, registry)))
    : button(e, true, registry)))),
  h('span', { class: 'rgroup__label' }, name));

export function mountRibbon(tabsEl, ribbonEl, { registry } = {}) {
  const names = Object.keys(TABS);
  let back = 'Home'; // the tab the contextual one was opened from
  let current = names.includes(storage.get('ribbonTab')) ? storage.get('ribbonTab') : 'Home';

  const file = h('button', { class: 'rtab rtab--file', type: 'button', 'aria-pressed': 'false', 'aria-haspopup': 'dialog', onclick: () => toggleBackstage() }, 'File');
  const order = () => [...names, ...CONTEXT_TABS.filter((t) => !tabs.get(t).hidden)]; // tabs the arrow keys cycle through
  const tabs = new Map([...names, ...CONTEXT_TABS].map((name) => [name, h('button', {
    class: CONTEXT_TABS.includes(name) ? 'rtab rtab--context' : 'rtab', hidden: CONTEXT_TABS.includes(name), type: 'button', role: 'tab', id: `rtab-${name}`,
    onclick: () => select(name),
    onkeydown: (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const list = order();
      const next = list[(list.indexOf(name) + step + list.length) % list.length];
      select(next);
      tabs.get(next).focus();
    },
  }, name)]));

  const tabCache = new Map();

  function select(name) {
    current = name;
    const isContext = CONTEXT_TABS.includes(name);
    if (!isContext) storage.set('ribbonTab', name);
    for (const [n, el] of tabs) {
      el.setAttribute('aria-selected', String(n === name));
      el.tabIndex = n === name ? 0 : -1;
    }
    const cached = !isContext && tabCache.get(name);
    if (cached) {
      buttons = cached.buttons;
      groupControls = cached.groupControls;
      ribbonEl.replaceChildren(cached.panel);
    } else {
      buttons = [];
      const content = name === IMAGE_TAB
        ? buildImageGroups({ imageTool: () => imageOverlayTool, button: (it, big) => button(it, big, registry), register: (el, meta) => buttons.push([el, meta]) })
        : (TABS[name] ?? TEXT_BOX).map(group(registry));
      const panel = h('div', { class: 'ribbon__groups', role: 'tabpanel', 'aria-labelledby': `rtab-${name}` }, content);
      groupControls = [...panel.querySelectorAll('.rgroup')].map((grp) => [grp, [...grp.querySelectorAll('button, input, select')]]);
      if (!isContext) tabCache.set(name, { panel, buttons: [...buttons], groupControls });
      ribbonEl.replaceChildren(panel);
    }
    fitRibbon(ribbonEl.firstElementChild);
    sync(ribbonEl);
  }

  function syncContext() { // contextual tabs follow the selected text box or image
    const inReader = workspace.get().mode === 'reader';
    const want = inReader && textOverlayTool?.selected() ? CONTEXT_TAB : inReader && imageOverlayTool?.selected() ? IMAGE_TAB : null;
    for (const name of CONTEXT_TABS) tabs.get(name).hidden = name !== want;
    if (want && current !== want) {
      if (!CONTEXT_TABS.includes(current)) back = current;
      select(want);
    } else if (!want && CONTEXT_TABS.includes(current)) {
      select(back);
    }
  }
  let refreshQueued = false;
  const refresh = () => {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      syncContext();
      sync(ribbonEl);
    });
  };

  tabsEl.setAttribute('role', 'tablist');
  tabsEl.replaceChildren(file, ...tabs.values());
  select(current);
  new ResizeObserver(() => fitRibbon(ribbonEl.firstElementChild)).observe(ribbonEl);

  docs.subscribe(refresh);
  tools.subscribe(refresh);
  layout.subscribe(refresh);
  workspace.subscribe(refresh);
  uiState.subscribe(refresh);
  bus.on('history:changed', refresh);
  bus.on('annotations:selected', refresh);
  bus.on('overlays:selected', refresh); // Delete also acts on a selected image or signature
  bus.on('overlays:crop', refresh);
  bus.on('annotations:changed', refresh);
  bus.on('overlays:changed', refresh); // a text box restyled, deleted or undone
  bus.on('backstage:changed', (open) => file.setAttribute('aria-pressed', String(open)));
}
