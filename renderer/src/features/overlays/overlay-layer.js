// Interactive HTML overlay layer for Opal-created text boxes, mounted per rendered PDF page in `.page__overlays`.
// Uses coordinates.js (fromViewport(viewport, 1)) for PDF <-> scale-1 CSS px transforms so zoom and page rotation stay exact.
import { bus } from '../../core/bus.js';
import { clamp, h, on } from '../../core/dom.js';
import { overlays as overlaysIpc } from '../../services/ipc.js';
import { fromViewport, normalizeRect } from '../annotations/coordinates.js';
import { icon } from '../../ui/icons.js';
import { DEFAULT_CROP } from '../../models/overlay.js';
import { buildImageChildren, fullFrameFromCrop, ratioValue, snapCropToAspect, stepCropDrag } from './image-crop.js';
import { resizeLocked } from './overlay-geometry.js';
import { fontCss } from '../../../../shared/fonts.js';

const textStyle = (r) => `font-family:${fontCss(r.fontFamily)};font-size:${r.fontSize}px;color:${r.color};text-align:${r.align};font-weight:${r.bold ? 700 : 400};font-style:${r.italic ? 'italic' : 'normal'};text-decoration:${[r.underline && 'underline', r.strike && 'line-through'].filter(Boolean).join(' ') || 'none'};`;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CORNERS = ['nw', 'ne', 'se', 'sw']; // images and signatures resize from the corners only, keeping their aspect ratio
const MIN_PX = 16;
const ROT_SNAPS = [0, 90, -90, 180, -180]; // rotating snaps to these within 3°; Shift snaps to 15° steps

function resizeScreenRect([x0, y0, x1, y1], handle, [px, py], maxW, maxH) {
  let [ax, ay, bx, by] = [x0, y0, x1, y1];
  const x = clamp(px, 0, maxW);
  const y = clamp(py, 0, maxH);
  if (handle.includes('w')) ax = Math.min(x, bx - MIN_PX);
  if (handle.includes('e')) bx = Math.max(x, ax + MIN_PX);
  if (handle.includes('n')) ay = Math.min(y, by - MIN_PX);
  if (handle.includes('s')) by = Math.max(y, ay + MIN_PX);
  return [ax, ay, bx, by];
}

export function mountOverlayLayer({ repo, active = () => true, onDirty = () => {}, onReplaceImage = () => {} }) {
  const layers = new Map(); // `${docId}:${page}` -> { docId, page, t, box, pageEl, root, preview, drag, off }
  const selectedByDoc = new Map(); // docId -> overlayId | null
  const imageUrls = new Map(); // docId -> Map<assetId, string | null>
  let editing = null; // { docId, id, initialText } | null
  let cropState = null; // { docId, id, aspectKey, draftCrop, draftRect } | null
  let zoom = 1;

  const renderDoc = (docId) => { for (const L of layers.values()) if (L.docId === docId) render(L); };
  const focusBox = (L, id) => L.root.querySelector(`[data-oid="${id}"]`)?.focus({ preventScroll: true }); // keyboard (Delete) needs a focused box

  function ensureImageUrl(docId, assetId) {
    let map = imageUrls.get(docId);
    if (!map) { map = new Map(); imageUrls.set(docId, map); }
    if (map.has(assetId)) return map.get(assetId);
    map.set(assetId, null);
    overlaysIpc.readImage(docId, assetId).then(({ mime, bytes }) => {
      if (!imageUrls.has(docId)) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      map.set(assetId, url);
      renderDoc(docId);
    }).catch(() => { /* asset missing or unreadable; box stays as fallback frame */ });
    return null;
  }

  function revokeDocImages(docId) {
    const map = imageUrls.get(docId);
    if (!map) return;
    for (const url of map.values()) if (url) URL.revokeObjectURL(url);
    imageUrls.delete(docId);
  }

  function setSelected(docId, id) {
    if (cropState && (cropState.docId !== docId || cropState.id !== id)) exitCrop(true);
    if (selectedByDoc.get(docId) === id) return;
    selectedByDoc.set(docId, id ?? null);
    renderDoc(docId);
    bus.emit('overlays:selected', { docId, id: id ?? null });
  }

  function enterCrop(docId, id) {
    const rec = repo.get(docId, id);
    if (!rec || rec.type !== 'image') return false;
    if (cropState?.docId === docId && cropState?.id === id) return true;
    if (cropState) exitCrop(true);
    if (selectedByDoc.get(docId) !== id) setSelected(docId, id);
    cropState = { docId, id, aspectKey: 'free', draftCrop: [...(rec.crop ?? DEFAULT_CROP)], draftRect: [...rec.rect] };
    renderDoc(docId);
    bus.emit('overlays:crop', { docId, id, active: true });
    return true;
  }

  function exitCrop(commit = true) {
    if (!cropState) return;
    const { docId, id, draftCrop, draftRect } = cropState;
    cropState = null;
    if (commit) {
      const cur = repo.get(docId, id);
      if (cur && (JSON.stringify(cur.crop) !== JSON.stringify(draftCrop) || JSON.stringify(cur.rect) !== JSON.stringify(draftRect))) {
        repo.update(docId, id, { crop: draftCrop, rect: draftRect });
        onDirty(docId);
      }
    }
    renderDoc(docId);
    bus.emit('overlays:crop', { docId, id: null, active: false });
  }

  function setCropAspect(docId, aspectKey) {
    if (!cropState || cropState.docId !== docId) return false;
    const rec = repo.get(docId, cropState.id);
    const L = rec && [...layers.values()].find((l) => l.docId === docId && l.page === rec.pageIndex + 1);
    if (!rec || !L) return false;
    cropState.aspectKey = aspectKey;
    if (aspectKey !== 'free') {
      const fullScreen = fullFrameFromCrop(L.t.rectToScreen(cropState.draftRect), cropState.draftCrop);
      const nextCrop = snapCropToAspect(cropState.draftCrop, fullScreen, aspectKey, rec.naturalWidth, rec.naturalHeight);
      const [l, t, r, b] = nextCrop;
      const fw = fullScreen[2] - fullScreen[0], fh = fullScreen[3] - fullScreen[1];
      cropState.draftCrop = nextCrop;
      cropState.draftRect = L.t.rectToPage([fullScreen[0] + l * fw, fullScreen[1] + t * fh, fullScreen[0] + r * fw, fullScreen[1] + b * fh]);
      renderDoc(docId);
    }
    return true;
  }

  const editorOf = (docId, id) => { for (const L of layers.values()) if (L.docId === docId) { const ta = L.root.querySelector(`[data-oid="${id}"] .olayer__editor`); if (ta) return ta; } return null; };

  // Leaving the editor (click away, Esc, Ctrl+Enter) keeps what was typed, like Word. A new box left empty is dropped instead of lingering invisibly.
  function commitEdit(docId, id, text) {
    if (!editing || editing.docId !== docId || editing.id !== id) return;
    const { initialText } = editing;
    editing = null;
    const cur = repo.get(docId, id);
    if (cur && !text.trim() && !initialText.trim()) { repo.remove(docId, id); onDirty(docId); return; }
    if (cur && cur.text !== text) {
      repo.update(docId, id, { text });
      onDirty(docId);
    }
    renderDoc(docId);
  }

  const commitEditing = () => { if (editing) commitEdit(editing.docId, editing.id, editorOf(editing.docId, editing.id)?.value ?? repo.get(editing.docId, editing.id)?.text ?? ''); };

  function startEdit(docId, id) {
    const rec = repo.get(docId, id);
    if (!rec || rec.type !== 'text') return;
    if (editing && editing.id !== id) commitEditing();
    if (selectedByDoc.get(docId) !== id) { selectedByDoc.set(docId, id); bus.emit('overlays:selected', { docId, id }); } // the Text Box ribbon tab opens while typing
    editing = { docId, id, initialText: rec.text };
    renderDoc(docId);
    for (const L of layers.values()) {
      if (L.docId !== docId) continue;
      const ta = L.root.querySelector(`[data-oid="${id}"] .olayer__editor`);
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); break; }
    }
  }

  // Handles drawn on a selected overlay: rotate (top, with a stem, as in Word), delete (top right) and, for images, replace (under delete).
  // A text box is styled from the contextual Text Box ribbon tab (app/ribbon.js), so it carries no floating toolbar.
  function boxHandles(rec) {
    const act = (name, label, ic) => h('span', { class: `olayer__act olayer__act--${name}`, role: 'button', title: label, 'aria-label': label, dataset: { act: name } }, ic);
    return [
      h('span', { class: 'olayer__rot', title: 'Rotate (hold Shift for 15° steps)', 'aria-label': 'Rotate', dataset: { handle: 'rotate' } }, icon('rotate-cw')),
      act('del', `Delete ${{ text: 'text box', signature: 'signature' }[rec.type] ?? 'image'}`, icon('x')),
      rec.type === 'image' && act('rep', 'Replace image', icon('arrow-left-right')),
    ];
  }

  function render(L) {
    const ae = document.activeElement;
    const keepFocus = ae?.classList?.contains('olayer__box') && L.root.contains(ae) ? ae.dataset.oid : null; // replaceChildren would drop it
    const prev = L.root.querySelector('.olayer__editor');
    const draft = prev && { value: prev.value, a: prev.selectionStart, b: prev.selectionEnd, focused: ae === prev };
    const recs = repo.has(L.docId) ? repo.list(L.docId, L.page - 1) : [];
    const selId = selectedByDoc.get(L.docId);
    const nodes = [];
    for (const rec of recs) {
      const isCropping = rec.type === 'image' && cropState?.docId === L.docId && cropState?.id === rec.id;
      const pdfRect = isCropping ? cropState.draftRect : (L.preview.get(rec.id) ?? rec.rect);
      const [x0, y0, x1, y1] = L.t.rectToScreen(pdfRect);
      const isSel = selId === rec.id;
      const isSig = rec.type === 'signature';
      const isImage = rec.type === 'image' || isSig;
      const isEdit = !isImage && editing?.docId === L.docId && editing?.id === rec.id;
      const children = [];

      if (isImage) {
        children.push(...buildImageChildren(rec, ensureImageUrl(L.docId, rec.assetId), [x0, y0, x1, y1], isCropping ? cropState.draftCrop : null));
      } else if (isEdit) {
        const ta = h('textarea', {
          class: 'olayer__editor',
          style: textStyle(rec),
          onpointerdown: (e) => e.stopPropagation(),
          onkeydown: (e) => {
            if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); commitEdit(L.docId, rec.id, ta.value); focusBox(L, rec.id); }
          },
        }, rec.text);
        if (draft) { ta.value = draft.value; ta.setSelectionRange(draft.a, draft.b); }
        children.push(ta);
      } else {
        const placeholder = isSel && !rec.text ? 'Double-click to type…' : '';
        children.push(h('div', {
          class: `olayer__content${placeholder ? ' is-placeholder' : ''}`,
          style: textStyle(rec),
        }, rec.text || placeholder));
      }

      if (isCropping) {
        children.push(h('div', { class: 'olayer__crop-thirds', 'aria-hidden': 'true' }));
        for (const name of HANDLES) children.push(h('span', { class: `olayer__handle olayer__handle--crop olayer__handle--${name}`, dataset: { handle: `crop:${name}`, oid: rec.id } }));
      } else if (isSel && !isEdit) {
        for (const name of isImage ? CORNERS : HANDLES) children.push(h('span', { class: `olayer__handle olayer__handle--${name}`, dataset: { handle: name, oid: rec.id } }));
        children.push(...boxHandles(rec));
      }

      nodes.push(h('div', {
        class: `olayer__box${isImage ? ' olayer__box--image' : ''}${isSel ? ' is-selected' : ''}${isEdit ? ' is-editing' : ''}${isCropping ? ' is-cropping' : ''}`,
        dataset: { oid: rec.id },
        tabindex: 0,
        style: `left:${x0}px;top:${y0}px;width:${x1 - x0}px;height:${y1 - y0}px;transform:rotate(${rec.rotation}deg);--inv-zoom:${1 / zoom};`,
      }, ...children));
    }
    L.root.replaceChildren(...nodes);
    if (keepFocus) focusBox(L, keepFocus);
    if (draft?.focused) L.root.querySelector('.olayer__editor')?.focus();
  }

  // Live preview while dragging: move the one box in place instead of rebuilding the layer on every pointer event.
  function paintBox(L, id, pdfRect) {
    const el = L.root.querySelector(`[data-oid="${id}"]`);
    if (!el) { render(L); return; }
    const [x0, y0, x1, y1] = L.t.rectToScreen(pdfRect);
    Object.assign(el.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
  }

  function removeSelected(docId) {
    const id = selectedByDoc.get(docId);
    if (!id || !repo.get(docId, id)) return false;
    repo.remove(docId, id);
    onDirty(docId);
    return true;
  }

  const layerPoint = (L, e) => {
    const r = L.root.getBoundingClientRect();
    const k = L.t.width / (r.width || L.t.width);
    return [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
  };

  function onDown(L, e) {
    if (e.button !== 0 || !active()) return;
    const boxEl = e.target.closest?.('[data-oid]');
    if (!boxEl) return;
    const id = boxEl.dataset.oid;
    const rec = repo.get(L.docId, id);
    if (!rec) return;
    if (editing && editing.id !== id) commitEditing();
    if (editing?.id === id) return;
    e.preventDefault();
    e.stopPropagation();
    setSelected(L.docId, id);
    const part = e.target.closest?.('[data-handle], [data-act]');
    const act = part?.dataset.act;
    if (act) { if (act === 'del') removeSelected(L.docId); else onReplaceImage(L.docId, id); return; }
    const handle = part?.dataset.handle || null;
    if (!handle && L.lastDown?.id === id && e.timeStamp - L.lastDown.t < 450) { // double-click, detected here: pointer capture keeps the browser's dblclick off the box
      L.lastDown = null;
      if (rec.type === 'text') startEdit(L.docId, id); else if (rec.type === 'image') onReplaceImage(L.docId, id);
      return;
    }
    L.lastDown = { id, t: e.timeStamp };
    const isCropDrag = cropState?.docId === L.docId && cropState?.id === id;
    const baseRect = isCropDrag ? cropState.draftRect : rec.rect;
    const sr = L.t.rectToScreen(baseRect);
    L.drag = {
      id, handle, center: [(sr[0] + sr[2]) / 2, (sr[1] + sr[3]) / 2], pointerId: e.pointerId, start: layerPoint(L, e),
      baseRect, rotation: rec.rotation, locked: rec.type !== 'text', moved: false,
      crop: isCropDrag ? { fullScreen: fullFrameFromCrop(sr, cropState.draftCrop), startCrop: [...cropState.draftCrop], aspectRatio: ratioValue(cropState.aspectKey, rec.naturalWidth, rec.naturalHeight), flipX: rec.flipX, flipY: rec.flipY } : null,
    };
    L.root.setPointerCapture(e.pointerId);
    focusBox(L, id);
  }

  function onMove(L, e) {
    const d = L.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const p = layerPoint(L, e);
    if (!d.moved && Math.hypot(p[0] - d.start[0], p[1] - d.start[1]) * zoom < 3) return;
    d.moved = true;
    if (d.crop) {
      Object.assign(cropState, stepCropDrag(d, L, p));
      render(L);
      return;
    }
    if (d.handle === 'rotate') { // angle of the pointer around the box centre, 0° = straight up
      let a = (Math.atan2(p[1] - d.center[1], p[0] - d.center[0]) * 180) / Math.PI + 90;
      a = ((((a + 180) % 360) + 360) % 360) - 180;
      d.rot = clamp(e.shiftKey ? Math.round(a / 15) * 15 : (ROT_SNAPS.find((q) => Math.abs(a - q) < 3) ?? Math.round(a)), -180, 180);
      L.root.querySelector(`[data-oid="${d.id}"]`)?.style.setProperty('transform', `rotate(${d.rot}deg)`);
      return;
    }
    let next;
    if (d.handle) {
      const sr = L.t.rectToScreen(d.baseRect);
      next = L.t.rectToPage(d.locked
        ? resizeLocked(sr, d.handle, p, d.rotation, [L.t.width, L.t.height])
        : resizeScreenRect(sr, d.handle, p, L.t.width, L.t.height));
    } else {
      const [ax, ay] = L.t.toPage(...d.start);
      const [bx, by] = L.t.toPage(...p);
      const [x0, y0, x1, y1] = d.baseRect;
      const dx = clamp(bx - ax, L.box[0] - x0, L.box[2] - x1);
      const dy = clamp(by - ay, L.box[1] - y0, L.box[3] - y1);
      next = [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
    }
    L.preview.set(d.id, next);
    paintBox(L, d.id, next);
  }

  function onUp(L, e, commitIt) {
    const d = L.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    L.drag = null;
    if (d.crop) { render(L); focusBox(L, d.id); return; }
    if (commitIt && d.handle === 'rotate' && d.moved && d.rot !== undefined) { repo.update(L.docId, d.id, { rotation: d.rot }); onDirty(L.docId); }
    const next = L.preview.get(d.id);
    L.preview.delete(d.id);
    if (commitIt && d.moved && next) {
      repo.update(L.docId, d.id, { rect: next });
      onDirty(L.docId);
    }
    render(L);
    focusBox(L, d.id);
  }

  function onKey(L, e) {
    if (!active() || e.target.closest?.('input, select, textarea')) return;
    if (cropState?.docId === L.docId) {
      if (e.key === 'Escape') { e.preventDefault(); exitCrop(false); return; }
      if (e.key === 'Enter') { e.preventDefault(); exitCrop(true); return; }
    }
    const selId = selectedByDoc.get(L.docId);
    if (!selId) return;
    if (e.key === 'Escape') { setSelected(L.docId, null); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (repo.get(L.docId, selId)?.type === 'image') onReplaceImage(L.docId, selId);
      else if (repo.get(L.docId, selId)?.type === 'text') startEdit(L.docId, selId);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeSelected(L.docId);
    }
  }

  const drop = (docId, page) => {
    const k = `${docId}:${page}`;
    layers.get(k)?.off();
    layers.delete(k);
  };

  bus.on('page:rendered', ({ docId, page, viewport, annotationLayer }) => {
    drop(docId, page);
    let t;
    try { t = fromViewport(viewport, 1); } catch { return; }
    const pageEl = annotationLayer.parentElement;
    const root = h('div', { class: 'page__overlays', role: 'group', 'aria-label': `Text overlays, page ${page}` });
    pageEl.append(root);
    const L = { docId, page, t, box: normalizeRect(viewport.viewBox), pageEl, root, preview: new Map(), drag: null, off: () => {} };
    const offs = [
      on(root, 'pointerdown', (e) => onDown(L, e)),
      on(root, 'pointermove', (e) => onMove(L, e)),
      on(root, 'pointerup', (e) => onUp(L, e, true)),
      on(root, 'pointercancel', (e) => onUp(L, e, false)),
      on(root, 'keydown', (e) => onKey(L, e)),
      on(pageEl, 'pointerdown', (e) => { if (active() && !e.target.closest?.('.olayer__box')) { commitEditing(); setSelected(docId, null); } }),
    ];
    L.off = () => { offs.forEach((off) => off()); root.remove(); };
    layers.set(`${docId}:${page}`, L);
    render(L);
  });

  bus.on('page:released', ({ docId, page }) => drop(docId, page));
  bus.on('overlays:changed', ({ docId }) => {
    if (cropState?.docId === docId && !repo.get(docId, cropState.id)) { cropState = null; bus.emit('overlays:crop', { docId, id: null, active: false }); }
    const sel = selectedByDoc.get(docId);
    if (sel && !repo.get(docId, sel)) { selectedByDoc.set(docId, null); bus.emit('overlays:selected', { docId, id: null }); }
    renderDoc(docId);
  });
  bus.on('doc:closed', (id) => { selectedByDoc.delete(id); revokeDocImages(id); if (editing?.docId === id) editing = null; if (cropState?.docId === id) cropState = null; });

  return {
    setZoom(z) { if (z !== zoom) { zoom = z; layers.forEach(render); } },
    select(docId, id, edit = false) { if (edit) startEdit(docId, id); else setSelected(docId, id); },
    selected: (docId) => selectedByDoc.get(docId) ?? null,
    removeSelected,
    enterCrop,
    exitCrop,
    setCropAspect,
    cropInfo: (docId) => (cropState?.docId === docId ? { id: cropState.id, aspectKey: cropState.aspectKey } : null),
    focusEditor: () => editing && editorOf(editing.docId, editing.id)?.focus(), // back to typing after a ribbon select or size field
    getLayer: (docId, page) => layers.get(`${docId}:${page}`) ?? null,
  };
}
