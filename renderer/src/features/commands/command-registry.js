// Central registry of implemented application commands, availability predicates, shortcut hints, and fast local search.
import { exportAnnotationsPrompt, openBackstage, showExportWarnings } from '../../app/backstage.js';
import { stepDiff } from '../../app/compare.js';
import { openDialog } from '../../app/dialogs.js';
import { activeDoc, closeDoc, closeOthers, docs, openFile } from '../../app/docs.js';
import { showPanel, sidebarsLocked, toggleSidebar } from '../../app/layout.js';
import { detectAndSelectBlankPages, pageCommand, selectPages, startCrop, startImportPages, startReorder } from '../../app/organizer.js';
import { annotationHistory, annotationRepo, copySelection, deleteSelectedAnnotations, fit, hasSelectedAnnotations, openSearch, pasteFromClipboard, selectAllText, setLayout, setTool, setZoom, stepPage, stepZoom } from '../../app/reader.js';
import { openResearchNoteForm, stepResearchNote } from '../../app/research.js';
import { focusAnnotationFilter } from '../../app/ribbon.js';
import { toggleFullscreen, toggleReadingMode } from '../../app/shell.js';
import { toggleTheme } from '../../app/theme.js';
import { showWorkspace, workspace } from '../../app/workspace.js';
import { status } from '../../core/bus.js';
import { qs } from '../../core/dom.js';
import { exportAnnotatedDoc } from '../annotations/annotation-export.js';
import { revealDoc, saveDoc, saveDocAs, saveDocCopy } from '../documents/save-controller.js';

const needDoc = () => {
  const d = activeDoc();
  return d ? { ok: true } : { ok: false, reason: 'No document open' };
};

const needRealDoc = () => {
  const d = activeDoc();
  if (!d) return { ok: false, reason: 'No document open' };
  if (d.sample) return { ok: false, reason: 'Sample document has no file behind it' };
  return { ok: true };
};

const needReadyRealDoc = () => {
  const base = needRealDoc();
  if (!base.ok) return base;
  return activeDoc().loadState === 'ready' ? { ok: true } : { ok: false, reason: 'Document is still opening' };
};

const needSidebars = () => (sidebarsLocked() ? { ok: false, reason: 'Sidebars are not available in this view' } : { ok: true });

export function evaluateCommand(cmd) {
  if (!cmd.available) return { ok: true };
  const res = cmd.available();
  if (typeof res === 'boolean') return { ok: res, reason: res ? '' : 'Unavailable' };
  return res || { ok: false, reason: 'Unavailable' };
}

function scoreMatch(cmd, q) {
  if (!q) return 1;
  const label = cmd.label.toLowerCase();
  const cat = cmd.category.toLowerCase();
  const keys = (cmd.keywords || []).join(' ').toLowerCase();
  if (label === q) return 100;
  if (label.startsWith(q)) return 85;
  if (label.includes(` ${q}`)) return 70;
  if (label.includes(q)) return 55;
  const tokens = q.split(/\s+/).filter(Boolean);
  const hay = `${label} ${cat} ${keys}`;
  if (tokens.length > 1 && tokens.every((t) => hay.includes(t))) return 45;
  if (keys.includes(q) || cat.includes(q)) return 30;
  return 0;
}

export function createCommandRegistry() {
  const commands = new Map();

  function register(cmd) {
    if (!cmd?.id || !cmd.label || typeof cmd.run !== 'function') {
      throw new Error(`Invalid command definition: ${cmd?.id}`);
    }
    if (commands.has(cmd.id)) throw new Error(`Duplicate command id "${cmd.id}"`);
    commands.set(cmd.id, cmd);
    return cmd;
  }

  function registerMany(list) {
    for (const cmd of list) register(cmd);
  }

  function get(id) {
    return commands.get(id) ?? null;
  }

  function list() {
    return [...commands.values()].map((cmd) => ({ cmd, ...evaluateCommand(cmd) }));
  }

  function search(query) {
    const q = String(query || '').trim().toLowerCase();
    const results = [];
    for (const cmd of commands.values()) {
      const score = scoreMatch(cmd, q);
      if (!score) continue;
      const state = evaluateCommand(cmd);
      results.push({ cmd, score, ...state });
    }
    results.sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.cmd.label.localeCompare(b.cmd.label);
    });
    return results;
  }

  function bindShortcuts(shortcutManager) {
    for (const cmd of commands.values()) {
      const combos = [cmd.shortcut, ...(cmd.aliases || [])].filter(Boolean);
      for (const combo of combos) {
        shortcutManager.register(combo, () => safeRun(cmd), {
          id: cmd.id,
          allowInInput: Boolean(cmd.allowInInput),
          when: () => evaluateCommand(cmd).ok && (!cmd.when || cmd.when()),
        });
      }
    }
  }

  function safeRun(cmdOrId) {
    const cmd = typeof cmdOrId === 'string' ? commands.get(cmdOrId) : cmdOrId;
    if (!cmd) return false;
    const state = evaluateCommand(cmd);
    if (!state.ok) {
      if (state.reason) status(state.reason);
      return false;
    }
    try {
      const res = cmd.run();
      if (res && typeof res.catch === 'function') {
        res.catch((err) => { console.error(`[command] ${cmd.id} failed`, err); status(`${cmd.label} failed`); });
      }
      return true;
    } catch (err) {
      console.error(`[command] ${cmd.id} failed`, err);
      status(`${cmd.label} failed`);
      return false;
    }
  }

  return { register, registerMany, get, list, search, bindShortcuts, safeRun };
}

export function registerDefaultCommands(registry) {
  const T = (id, label, ic, tool, keywords = []) => ({
    id: `tool.${id}`, label: `Tool: ${label}`, category: 'Annotate', icon: ic,
    keywords: ['tool', 'annotate', ...keywords], available: needDoc, run: () => setTool(tool, label),
  });

  registry.registerMany([
    // Document
    { id: 'doc.open', label: 'Open PDF…', category: 'File', icon: 'folder-open', shortcut: 'Mod+O', keywords: ['open', 'file', 'browse'], run: () => openFile() },
    { id: 'doc.save', label: 'Save', category: 'File', icon: 'save', shortcut: 'Mod+S', keywords: ['save', 'write'], available: needRealDoc, run: () => saveDoc(activeDoc().id) },
    { id: 'doc.saveAs', label: 'Save As…', category: 'File', icon: 'save-all', shortcut: 'Mod+Shift+S', keywords: ['save as', 'export', 'copy'], available: needRealDoc, run: () => saveDocAs(activeDoc().id) },
    { id: 'doc.saveCopy', label: 'Save a Copy…', category: 'File', icon: 'copy-plus', keywords: ['copy', 'duplicate'], available: needRealDoc, run: () => saveDocCopy(activeDoc().id) },
    { id: 'doc.reveal', label: 'Reveal in Folder', category: 'File', icon: 'folder-open', keywords: ['finder', 'explorer', 'show'], available: needRealDoc, run: () => revealDoc(activeDoc().id) },
    { id: 'doc.close', label: 'Close Document', category: 'File', icon: 'x', keywords: ['close', 'tab'], available: needDoc, run: () => closeDoc(activeDoc().id) },
    { id: 'doc.closeOthers', label: 'Close Other Documents', category: 'File', icon: 'x', keywords: ['close', 'tabs'], available: () => (docs.get().items.length > 1 ? { ok: true } : { ok: false, reason: 'No other open documents' }), run: () => closeOthers(activeDoc().id) },
    { id: 'doc.print', label: 'Print…', category: 'File', icon: 'printer', shortcut: 'Mod+P', keywords: ['print'], available: needDoc, run: () => openDialog('print') },
    { id: 'doc.properties', label: 'Document Properties…', category: 'File', icon: 'info', keywords: ['metadata', 'info', 'author'], available: needDoc, run: () => openDialog('properties') },
    { id: 'doc.password', label: 'Protect / Security…', category: 'File', icon: 'lock', keywords: ['password', 'encrypt', 'security'], available: needDoc, run: () => openDialog('password') },
    { id: 'doc.export', label: 'Export…', category: 'File', icon: 'file-output', keywords: ['export', 'images'], available: needDoc, run: () => openBackstage('export') },
    { id: 'doc.exportPdf', label: 'Export PDF with Annotations…', category: 'File', icon: 'file-output', keywords: ['export', 'pdf', 'annotations'], available: needReadyRealDoc, run: () => exportAnnotatedDoc(activeDoc(), { repo: annotationRepo, onWarnings: showExportWarnings }) },
    { id: 'edit.copy', label: 'Copy', category: 'Edit', icon: 'copy', shortcut: 'Mod+C', keywords: ['copy', 'clipboard', 'text', 'annotation'], when: () => getSelection().isCollapsed && hasSelectedAnnotations(), run: () => copySelection('auto') },
    { id: 'edit.copyText', label: 'Copy Text', category: 'Edit', icon: 'file-text', keywords: ['copy', 'text', 'clipboard'], available: needDoc, run: () => copySelection('text') },
    { id: 'edit.selectAll', label: 'Select All Text', category: 'Edit', icon: 'square-check-big', shortcut: 'Mod+A', keywords: ['select', 'all', 'text'], available: needDoc, when: () => workspace.get().mode === 'reader', run: () => selectAllText() },
    { id: 'edit.paste', label: 'Paste', category: 'Edit', icon: 'clipboard-paste', shortcut: 'Mod+V', keywords: ['paste', 'clipboard', 'comment'], available: needDoc, when: () => workspace.get().mode === 'reader', run: () => pasteFromClipboard() },
    { id: 'doc.merge', label: 'Merge PDFs…', category: 'Tools', icon: 'merge', keywords: ['combine', 'join'], run: () => openDialog('merge') },
    { id: 'doc.split', label: 'Split PDF…', category: 'Tools', icon: 'split', keywords: ['split', 'pages'], available: needDoc, run: () => openDialog('split') },
    { id: 'doc.compress', label: 'Compress PDF…', category: 'Tools', icon: 'file-archive', keywords: ['optimize', 'size'], available: needDoc, run: () => openDialog('compress') },
    { id: 'doc.batch', label: 'Batch Operations…', category: 'Tools', icon: 'files', keywords: ['batch', 'bulk'], run: () => openDialog('batch') },

    // Navigation & View
    { id: 'nav.search', label: 'Find in Document', category: 'Navigation', icon: 'search', shortcut: 'Mod+F', keywords: ['find', 'search', 'text'], available: needDoc, run: () => openSearch() },
    { id: 'nav.prevPage', label: 'Previous Page', category: 'Navigation', icon: 'chevron-up', shortcut: 'PageUp', keywords: ['page', 'back'], available: needDoc, run: () => stepPage(-1) },
    { id: 'nav.nextPage', label: 'Next Page', category: 'Navigation', icon: 'chevron-down', shortcut: 'PageDown', keywords: ['page', 'forward'], available: needDoc, run: () => stepPage(1) },
    { id: 'view.zoomIn', label: 'Zoom In', category: 'View', icon: 'zoom-in', shortcut: 'Mod+=', keywords: ['zoom', 'magnify'], available: needDoc, run: () => stepZoom(1) },
    { id: 'view.zoomOut', label: 'Zoom Out', category: 'View', icon: 'zoom-out', shortcut: 'Mod+-', keywords: ['zoom', 'shrink'], available: needDoc, run: () => stepZoom(-1) },
    { id: 'view.zoomReset', label: 'Reset Zoom (100%)', category: 'View', icon: 'gauge', shortcut: 'Mod+0', keywords: ['zoom', 'actual size', '100%'], available: needDoc, run: () => setZoom(1) },
    { id: 'view.zoomCustom', label: 'Custom Zoom…', category: 'View', icon: 'gauge', keywords: ['zoom', 'percentage'], available: needDoc, run: () => qs('#zoom-input')?.focus() },
    { id: 'view.fitPage', label: 'Fit Page', category: 'View', icon: 'maximize', keywords: ['zoom', 'fit'], available: needDoc, run: () => fit('page') },
    { id: 'view.fitWidth', label: 'Fit Width', category: 'View', icon: 'move-horizontal', keywords: ['zoom', 'fit'], available: needDoc, run: () => fit('width') },
    { id: 'view.layoutSingle', label: 'Single Page Layout', category: 'View', icon: 'file-text', keywords: ['layout', 'view'], available: needDoc, run: () => setLayout('single') },
    { id: 'view.layoutContinuous', label: 'Continuous Layout', category: 'View', icon: 'scroll-text', keywords: ['layout', 'scroll'], available: needDoc, run: () => setLayout('continuous') },
    { id: 'view.layoutSpread', label: 'Two-Page Spread Layout', category: 'View', icon: 'columns-2', keywords: ['layout', 'two pages'], available: needDoc, run: () => setLayout('spread') },
    { id: 'view.fullscreen', label: 'Toggle Full Screen', category: 'View', icon: 'maximize-2', shortcut: 'F11', keywords: ['fullscreen', 'window', 'maximize'], run: () => toggleFullscreen() },
    { id: 'view.readingMode', label: 'Toggle Reading Mode', category: 'View', icon: 'book-open', shortcut: 'F9', keywords: ['reading', 'distraction-free', 'focus'], run: () => toggleReadingMode() },

    // Workspaces, Panels & App
    { id: 'ws.reader', label: 'Reader Workspace', category: 'Workspace', icon: 'book-open', keywords: ['workspace', 'read'], run: () => showWorkspace('reader') },
    { id: 'ws.organizer', label: 'Organizer Workspace', category: 'Workspace', icon: 'layout-grid', keywords: ['workspace', 'pages'], available: needDoc, run: () => showWorkspace('organizer') },
    { id: 'ws.compare', label: 'Compare Workspace', category: 'Workspace', icon: 'diff', keywords: ['workspace', 'diff'], run: () => showWorkspace('compare') },
    { id: 'ws.research', label: 'Research Workspace', category: 'Workspace', icon: 'book-open-text', keywords: ['workspace', 'notes'], run: () => showWorkspace('research') },
    { id: 'panel.left', label: 'Toggle Navigation Panel', category: 'Panel', icon: 'panel-left', keywords: ['sidebar', 'left'], available: needSidebars, run: () => toggleSidebar('left') },
    { id: 'panel.right', label: 'Toggle Contextual Panel', category: 'Panel', icon: 'panel-right', keywords: ['sidebar', 'right'], available: needSidebars, run: () => toggleSidebar('right') },
    { id: 'panel.thumbs', label: 'Toggle Thumbnails Panel', category: 'Panel', icon: 'layout-grid', keywords: ['pages', 'thumbnails'], available: needSidebars, run: () => showPanel('left', 'thumbs', true) },
    { id: 'panel.annots', label: 'Toggle Annotations Panel', category: 'Panel', icon: 'list-tree', keywords: ['comments', 'markup'], available: needSidebars, run: () => showPanel('right', 'annots', true) },
    { id: 'panel.props', label: 'Toggle Page Info Panel', category: 'Panel', icon: 'file-text', keywords: ['properties', 'info'], available: needSidebars, run: () => showPanel('right', 'props', true) },
    { id: 'app.settings', label: 'Open Settings', category: 'Application', icon: 'settings', shortcut: 'Mod+,', keywords: ['preferences', 'options'], run: () => openBackstage('settings') },
    { id: 'app.theme', label: 'Switch Theme (Light / Dark)', category: 'Application', icon: 'moon', keywords: ['dark mode', 'light mode', 'appearance'], run: () => toggleTheme() },

    // Annotation & History
    { id: 'annot.undo', label: 'Undo Annotation', category: 'Annotate', icon: 'undo-2', shortcut: 'Mod+Z', keywords: ['undo', 'history'], available: () => (annotationHistory.can('undo') ? { ok: true } : { ok: false, reason: 'Nothing to undo' }), run: () => annotationHistory.undo() },
    { id: 'annot.redo', label: 'Redo Annotation', category: 'Annotate', icon: 'redo-2', shortcut: 'Mod+Y', aliases: ['Mod+Shift+Z'], keywords: ['redo', 'history'], available: () => (annotationHistory.can('redo') ? { ok: true } : { ok: false, reason: 'Nothing to redo' }), run: () => annotationHistory.redo() },
    { id: 'annot.delete', label: 'Delete Selected Annotation', category: 'Annotate', icon: 'trash-2', shortcut: 'Delete', aliases: ['Backspace'], keywords: ['delete', 'remove', 'annotation'], available: () => (hasSelectedAnnotations() ? { ok: true } : { ok: false, reason: 'No annotation selected' }), run: () => deleteSelectedAnnotations() },
    { id: 'annot.filter', label: 'Filter Annotations', category: 'Annotate', icon: 'list-filter', keywords: ['filter', 'annotations', 'search'], available: needDoc, run: () => focusAnnotationFilter() },
    { id: 'annot.export', label: 'Export Annotations…', category: 'Annotate', icon: 'file-output', keywords: ['export', 'annotations', 'markdown', 'pdf'], available: needDoc, run: () => exportAnnotationsPrompt() },
    T('select', 'Select', 'mouse-pointer-2', 'select', ['cursor']),
    T('hand', 'Hand (Pan)', 'hand', 'hand', ['pan', 'drag']),
    T('highlight', 'Highlight', 'highlighter', 'highlight', ['markup']),
    T('underline', 'Underline', 'underline', 'underline', ['markup']),
    T('strike', 'Strikethrough', 'strikethrough', 'strike', ['markup']),
    T('squiggly', 'Squiggly Underline', 'waves', 'squiggly', ['markup']),
    T('note', 'Sticky Note', 'sticky-note', 'note', ['comment']),
    T('comment', 'Text Comment', 'message-square', 'comment', ['note']),
    T('callout', 'Callout', 'message-square-quote', 'callout', ['note']),
    T('pen', 'Pen (Freehand)', 'pen-tool', 'pen', ['draw', 'ink']),
    T('eraser', 'Eraser', 'eraser', 'eraser', ['delete']),
    T('line', 'Line', 'minus', 'line', ['shape']),
    T('arrow', 'Arrow', 'arrow-up-right', 'arrow', ['shape']),
    T('rect', 'Rectangle', 'square', 'rect', ['shape']),
    T('ellipse', 'Ellipse', 'circle', 'ellipse', ['shape']),
    T('textbox', 'Text Box', 'text-cursor-input', 'textbox', ['insert']),

    // Insert
    { id: 'insert.text', label: 'Insert Text Dialog…', category: 'Insert', icon: 'file-plus', keywords: ['text'], available: needDoc, run: () => openDialog('inserttext') },
    { id: 'insert.image', label: 'Insert Image…', category: 'Insert', icon: 'image', keywords: ['picture', 'photo'], available: needDoc, run: () => openDialog('insertimage') },
    { id: 'insert.signature', label: 'Add Signature…', category: 'Insert', icon: 'signature', keywords: ['sign'], available: needDoc, run: () => openDialog('signature') },
    { id: 'insert.watermark', label: 'Add Watermark…', category: 'Insert', icon: 'stamp', keywords: ['watermark'], available: needDoc, run: () => openDialog('watermark') },
    { id: 'insert.header', label: 'Edit Header…', category: 'Insert', icon: 'panel-top', keywords: ['header'], available: needDoc, run: () => openDialog('headerfooter', { where: 'header' }) },
    { id: 'insert.footer', label: 'Edit Footer…', category: 'Insert', icon: 'panel-bottom', keywords: ['footer'], available: needDoc, run: () => openDialog('headerfooter', { where: 'footer' }) },
    { id: 'insert.pagenumbers', label: 'Add Page Numbers…', category: 'Insert', icon: 'hash', keywords: ['numbers', 'pagination'], available: needDoc, run: () => openDialog('pagenumbers', { mode: 'pagenumbers' }) },

    // Organize, Compare & Research
    { id: 'org.insertBlank', label: 'Insert Blank Page', category: 'Organize', icon: 'file-plus', keywords: ['page', 'add'], available: needReadyRealDoc, run: () => pageCommand('insertBlank') },
    { id: 'org.importPages', label: 'Insert Pages from PDF…', category: 'Organize', icon: 'file-input', keywords: ['import', 'pages'], available: needReadyRealDoc, run: () => startImportPages() },
    { id: 'org.deletePages', label: 'Delete Selected Pages', category: 'Organize', icon: 'file-minus', keywords: ['remove', 'pages'], available: needReadyRealDoc, run: () => pageCommand('delete') },
    { id: 'org.extractPages', label: 'Extract Pages…', category: 'Organize', icon: 'file-output', keywords: ['extract', 'export'], available: needDoc, run: () => openDialog('extract') },
    { id: 'org.duplicatePages', label: 'Duplicate Selected Pages', category: 'Organize', icon: 'copy-plus', keywords: ['copy', 'pages'], available: needReadyRealDoc, run: () => pageCommand('duplicate') },
    { id: 'org.rotateCW', label: 'Rotate Pages Clockwise', category: 'Organize', icon: 'rotate-cw', keywords: ['rotate', 'turn'], available: needReadyRealDoc, run: () => pageCommand('rotate', { direction: 'cw' }) },
    { id: 'org.rotateCCW', label: 'Rotate Pages Counterclockwise', category: 'Organize', icon: 'rotate-ccw', keywords: ['rotate', 'turn'], available: needReadyRealDoc, run: () => pageCommand('rotate', { direction: 'ccw' }) },
    { id: 'org.crop', label: 'Crop Pages…', category: 'Organize', icon: 'crop', keywords: ['trim', 'margins'], available: needReadyRealDoc, run: () => startCrop() },
    { id: 'org.reorder', label: 'Reorder Pages', category: 'Organize', icon: 'arrow-left-right', keywords: ['move', 'sort'], available: needDoc, run: () => startReorder() },
    { id: 'org.selectAll', label: 'Select All Pages', category: 'Organize', icon: 'square-check-big', keywords: ['select'], available: needDoc, run: () => selectPages('all') },
    { id: 'org.invertSelection', label: 'Invert Page Selection', category: 'Organize', icon: 'arrow-left-right', keywords: ['select'], available: needDoc, run: () => selectPages('invert') },
    { id: 'org.detectBlankPages', label: 'Detect Blank Pages', category: 'Organize', icon: 'file-search', keywords: ['blank', 'empty', 'cleanup', 'pages'], available: needReadyRealDoc, run: () => detectAndSelectBlankPages() },
    { id: 'cmp.dialog', label: 'Compare Documents…', category: 'Review', icon: 'diff', keywords: ['compare', 'diff'], run: () => openDialog('compare') },
    { id: 'cmp.prev', label: 'Previous Difference', category: 'Review', icon: 'arrow-left', keywords: ['compare', 'diff'], available: () => (workspace.get().mode === 'compare' ? { ok: true } : { ok: false, reason: 'Switch to Compare workspace' }), run: () => stepDiff(-1) },
    { id: 'cmp.next', label: 'Next Difference', category: 'Review', icon: 'arrow-right', keywords: ['compare', 'diff'], available: () => (workspace.get().mode === 'compare' ? { ok: true } : { ok: false, reason: 'Switch to Compare workspace' }), run: () => stepDiff(1) },
    { id: 'res.addNote', label: 'Add Research Note', category: 'Research', icon: 'notebook-pen', keywords: ['research', 'note'], available: () => (workspace.get().mode === 'research' ? { ok: true } : { ok: false, reason: 'Switch to Research workspace' }), run: () => openResearchNoteForm() },
    { id: 'res.nextNote', label: 'Next Research Note', category: 'Research', icon: 'arrow-right', keywords: ['research', 'note'], available: () => (workspace.get().mode === 'research' ? { ok: true } : { ok: false, reason: 'Switch to Research workspace' }), run: () => stepResearchNote(1) },
  ]);
}
