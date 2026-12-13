import { status } from '../../core/bus.js';
import { clamp } from '../../core/dom.js';
import { storage } from '../../core/storage.js';
import { PALETTE, colorHex } from '../annotations/text-markup-tools.js';
import { allSelectedId, documentText } from './select-all.js';

/** Reader selection/clipboard actions bound to the active document and overlays. */
export function createReaderClipboard({ activeDoc, workspace, annotationRepo, overlayRepo, getOverlay, getOverlayLayer, getPages, pageSize, tools }) {
  const hasSelectedAnnotations = () => {
    const d = activeDoc();
    return Boolean(d && workspace.get().mode === 'reader' && (getOverlay()?.selectedIds(d.id).length || getOverlayLayer()?.selected(d.id)));
  };

  const deleteSelectedAnnotations = () => {
    const d = activeDoc();
    const overlay = getOverlay();
    const overlayLayer = getOverlayLayer();
    const ids = d && annotationRepo.has(d.id) ? (overlay?.selectedIds(d.id) ?? []) : [];
    if (!ids.length) {
      const sel = d && overlayLayer?.selected(d.id);
      const type = sel && overlayRepo.get(d.id, sel)?.type;
      if (type && overlayLayer.removeSelected(d.id)) { status(`Deleted ${type === 'text' ? 'text box' : type}`); return true; }
      status('No annotation selected');
      return false;
    }
    for (const id of ids) annotationRepo.remove(d.id, id);
    status(`Deleted ${ids.length} annotation${ids.length === 1 ? '' : 's'}`);
    return true;
  };

  const copySelection = async (mode = 'auto') => {
    const sel = getSelection();
    const pages = getPages();
    const raw = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    const inPages = Boolean(raw && pages && (pages.contains(sel.anchorNode) || pages.contains(sel.focusNode)));
    let text = mode === 'text' ? (inPages ? raw : '') : raw;
    const allId = allSelectedId();
    if (allId) { // Select All: the DOM only holds the rendered pages, so read the whole document
      status('Copying text…');
      try { text = await documentText(allId); } catch { status('Could not read the document text'); return false; }
    }
    if (!text && mode === 'auto') {
      const d = activeDoc();
      const ids = d && annotationRepo.has(d.id) ? (getOverlay()?.selectedIds(d.id) ?? []) : [];
      text = ids.map((id) => annotationRepo.get(d.id, id)).filter(Boolean).map((r) => r.text || r.quote || '').filter(Boolean).join('\n');
    }
    if (!text) {
      status(mode === 'text' ? 'Select text on a page to copy' : 'Nothing selected to copy');
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      status(mode === 'text' ? 'Copied text to clipboard' : 'Copied to clipboard');
      return true;
    } catch {
      status('Could not write to clipboard');
      return false;
    }
  };

  const pasteFromClipboard = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { status('Could not read from clipboard'); return false; }
    const el = document.activeElement;
    if (el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !el.readOnly && !el.disabled)) && !el.readOnly && !el.disabled) {
      const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? el.value.length;
      el.setRangeText(text, start, end, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    const clean = text.trim();
    if (!clean) { status('Clipboard has no text to paste'); return false; }
    const d = activeDoc();
    if (!d || workspace.get().mode !== 'reader' || !annotationRepo.has(d.id)) {
      status('Open a document in Reader to paste a text comment');
      return false;
    }
    const { w, h: ph } = pageSize(d);
    const bw = Math.min(170, Math.max(40, w - 72)), bh = Math.min(64, Math.max(24, ph - 72));
    const x = clamp(72, 0, Math.max(0, w - bw)), y = clamp(72, 0, Math.max(0, ph - bh));
    const author = String(storage.get('settings', {})?.author ?? '').trim();
    const added = annotationRepo.add(d.id, {
      type: 'comment', pageIndex: d.page - 1, text: clean,
      color: colorHex(tools.get().color) ?? PALETTE.yellow,
      geometry: { rect: [x, ph - y - bh, x + bw, ph - y] },
      ...(author && { author }),
    });
    getOverlay()?.select(d.id, added.id);
    status('Pasted text comment');
    return true;
  };

  return { hasSelectedAnnotations, deleteSelectedAnnotations, copySelection, pasteFromClipboard };
}
