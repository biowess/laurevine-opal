// Text overlay insertion, restyling, and PDF export controller.
// Supports interactive click/drag placement (`textbox` tool), Insert Text dialog placement, and exporting overlays to a new PDF copy.
import { bus, status } from '../../core/bus.js';
import { clamp, h, on } from '../../core/dom.js';
import { OVERLAY_ALIGNS, OVERLAY_FONTS } from '../../models/overlay.js';
import { documents } from '../../services/ipc.js';
import { DEFAULT_FONT } from '../../../../shared/fonts.js';

const DEFAULT_W = 180;
const DEFAULT_H = 44;

function positionRect([x0, y0, x1, y1], pos, w = 220, h = 48) {
  const pw = x1 - x0;
  const ph = y1 - y0;
  const bw = Math.min(w, Math.max(40, pw - 48));
  const bh = Math.min(h, Math.max(24, ph - 48));
  const cx = x0 + (pw - bw) / 2;
  const cy = y0 + (ph - bh) / 2;
  const map = {
    Center: [cx, cy],
    'Top left': [x0 + 36, y1 - 36 - bh],
    'Top center': [cx, y1 - 36 - bh],
    'Top right': [x1 - 36 - bw, y1 - 36 - bh],
    'Bottom left': [x0 + 36, y0 + 36],
    'Bottom center': [cx, y0 + 36],
    'Bottom right': [x1 - 36 - bw, y0 + 36],
  };
  const [rx, ry] = map[pos] ?? map.Center;
  return [rx, ry, rx + bw, ry + bh];
}

export function mountTextOverlayTool({ repo, overlayLayer, tools, activeDoc, onDirty = () => {} }) {
  const defaults = { fontFamily: DEFAULT_FONT, fontSize: 12, color: '#26211d', align: 'left' };
  const pageHandlers = new Map();

  bus.on('page:rendered', ({ docId, page }) => {
    const key = `${docId}:${page}`;
    pageHandlers.get(key)?.();
    const L = overlayLayer.getLayer(docId, page);
    if (!L) return;

    let drag = null; // { pointerId, start, band }
    const point = (e) => {
      const r = L.root.getBoundingClientRect();
      const k = L.t.width / (r.width || L.t.width);
      return [clamp((e.clientX - r.left) * k, 0, L.t.width), clamp((e.clientY - r.top) * k, 0, L.t.height)];
    };
    const endDrag = () => { drag?.band?.remove(); drag = null; };
    const offDown = on(L.pageEl, 'pointerdown', (e) => {
      if (tools.get().tool !== 'textbox' || e.button !== 0 || e.target.closest?.('.olayer__box')) return;
      e.preventDefault();
      drag = { pointerId: e.pointerId, start: point(e), band: null };
      L.pageEl.setPointerCapture(e.pointerId);
    });
    const offMove = on(L.pageEl, 'pointermove', (e) => { // dashed outline of the box being drawn
      if (!drag || e.pointerId !== drag.pointerId) return;
      const [sx, sy] = drag.start;
      const [x, y] = point(e);
      if (!drag.band && Math.hypot(x - sx, y - sy) <= 8) return;
      drag.band ??= L.root.appendChild(h('div', { class: 'olayer__draw' }));
      Object.assign(drag.band.style, { left: `${Math.min(x, sx)}px`, top: `${Math.min(y, sy)}px`, width: `${Math.abs(x - sx)}px`, height: `${Math.abs(y - sy)}px` });
    });
    const offUp = on(L.pageEl, 'pointerup', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const { start, band } = drag;
      endDrag();
      const end = point(e);
      let rect;
      if (band) {
        rect = L.t.rectToPage([start[0], start[1], end[0], end[1]]);
      } else {
        const [px, py] = L.t.toPage(...start);
        const x0 = clamp(px, L.box[0], Math.max(L.box[0], L.box[2] - DEFAULT_W));
        const y1 = clamp(py, Math.min(L.box[3], L.box[1] + DEFAULT_H), L.box[3]);
        rect = [x0, y1 - DEFAULT_H, x0 + DEFAULT_W, y1];
      }
      if (!repo.has(docId)) return;
      const rec = repo.add(docId, { pageIndex: page - 1, rect, text: '', ...defaults });
      onDirty(docId);
      tools.set({ tool: 'select' });
      overlayLayer.select(docId, rec.id, true); // start typing as soon as the mouse is released
    });
    const offCancel = on(L.pageEl, 'pointercancel', endDrag);
    pageHandlers.set(key, () => { endDrag(); offDown(); offMove(); offUp(); offCancel(); });
  });

  bus.on('page:released', ({ docId, page }) => {
    const key = `${docId}:${page}`;
    pageHandlers.get(key)?.();
    pageHandlers.delete(key);
  });

  function insertFromDialog(values) {
    const d = activeDoc();
    if (!d || d.sample) { status('Open a PDF document to insert text'); return; }
    if (!repo.has(d.id)) { status('Text overlays are still loading for this document'); return; }
    const L = overlayLayer.getLayer(d.id, d.page);
    const box = L?.box ?? [0, 0, 612, 792];
    const lines = Math.max(1, String(values.text ?? '').split('\n').length);
    const size = Number(values.size) || 12;
    const h = Math.max(36, lines * size * 1.4 + 12);
    const rect = positionRect(box, values.pos, 240, h);
    const rec = repo.add(d.id, {
      pageIndex: d.page - 1,
      rect,
      text: String(values.text ?? ''),
      fontFamily: OVERLAY_FONTS.includes(values.font) ? values.font : DEFAULT_FONT,
      fontSize: size,
      color: values.color || '#26211d',
      align: OVERLAY_ALIGNS.includes(String(values.align).toLowerCase()) ? String(values.align).toLowerCase() : 'left',
    });
    onDirty(d.id);
    overlayLayer.select(d.id, rec.id, false);
    status('Inserted text box');
  }

  // The selected text box record (not an image or signature), or null. The ribbon's Text Box tab reads and edits it through this.
  function selected() {
    const d = activeDoc();
    const id = d && overlayLayer.selected(d.id);
    const rec = id && repo.get(d.id, id);
    return rec?.type === 'text' ? rec : null;
  }

  function restyleSelected(patchFn) {
    const cur = selected();
    if (!cur) { status('Select a text box on the page first'); return; }
    const d = activeDoc();
    const patch = typeof patchFn === 'function' ? patchFn(cur) : patchFn;
    repo.update(d.id, cur.id, patch);
    onDirty(d.id);
  }

  const rotateSelected = (deg) => restyleSelected((c) => ({ rotation: ((((c.rotation + deg + 180) % 360) + 360) % 360) - 180 })); // kept in -180..180 like the rotate handle

  async function exportOverlays(suggestedName) {
    const d = activeDoc();
    if (!d || d.sample) { status('Open a PDF document to export text overlays'); return; }
    if (!repo.has(d.id)) { status('Text overlays are not loaded yet'); return; }
    if (repo.list(d.id).length === 0) { status('No text overlays to export'); return; }
    try {
      await repo.flush(d.id);
      const res = await documents.exportOverlays(d.id, repo.serialize(d.id), suggestedName);
      if (res.canceled) { status('Export canceled'); return; }
      const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
      status(`Exported ${res.drawn} text box${res.drawn === 1 ? '' : 'es'} to ${res.name}${warn}`);
    } catch (err) {
      status(err?.message ?? 'Could not export text overlays');
    }
  }

  return { insertFromDialog, selected, restyleSelected, rotateSelected, focusEditor: overlayLayer.focusEditor, exportOverlays };
}
