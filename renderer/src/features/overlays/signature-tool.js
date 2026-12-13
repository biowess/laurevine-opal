// Visual signature workflow: draw on a bounded canvas, import PNG/JPEG (browse or drop), or reuse/delete locally saved signatures.
// Places a normal visual overlay in PDF coordinates (not cryptographically signed, verified, or tamper-evident). UI blocks: insert-ui.js, signature-pad.js.
import { status } from '../../core/bus.js';
import { clamp, h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { F, showDialog } from '../../app/dialog.js';
import { overlays as overlaysIpc, signatures as signaturesIpc } from '../../services/ipc.js';
import { fromViewport } from '../annotations/coordinates.js';
import { placeImageOnTransform, placeImageRect } from './image-overlay-tool.js';
import { dropZone, fileCard, formatBytes, pagePreview, placementPad, section, slider, tabStrip } from './insert-ui.js';
import { createSignaturePad, trimCanvasToPngBytes } from './signature-pad.js';

const METHODS = ['draw', 'import', 'saved'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // main enforces the same cap; checking here gives a clear message before reading a dropped file
const VISUAL_DISCLAIMER = 'Visual signature only: places an image on the page. It is not cryptographically signed, not identity-verified, and not tamper-evident.';

export function mountSignatureTool({ repo, overlayLayer, activeDoc, pageViewport = null, onDirty = () => {}, activateSelect = () => {} }) {
  function requireReady() {
    const d = activeDoc();
    if (!d || d.sample) { status('Open a PDF document to insert a visual signature'); return null; }
    if (!repo.has(d.id)) { status('Overlays are still loading for this document'); return null; }
    return d;
  }

  function openDialog(preset = {}) {
    const d = requireReady();
    if (!d) return;

    const st = { method: METHODS.includes(preset.method) ? preset.method : 'draw', pos: 'Bottom right', width: 25, opacity: 100, save: false, label: '' };
    let dlgApi = null;
    let closed = false;
    let picked = null; // asset of the imported image: { assetId, mime, width, height, orientation, size }
    let pickedUrl = null;
    let drawUrl = null;
    let drawDims = null;
    let drawSeq = 0;
    let drawTimer = 0;
    let savedList = [];
    let savedLoaded = false;
    let selectedSigId = null;
    let armedId = null; // saved signature waiting for a second click to confirm deletion
    let armedTimer = 0;
    const savedUrls = new Map();
    const revoke = (url) => { if (url) URL.revokeObjectURL(url); };

    // ---- Preview and placement ----
    let pageTransform = overlayLayer.getLayer(d.id, d.page)?.t ?? null;
    const preview = pagePreview({ place: placeImageRect });
    const source = () => {
      if (st.method === 'draw') return drawUrl && drawDims ? { url: drawUrl, natW: drawDims.w, natH: drawDims.h } : null;
      if (st.method === 'import') return picked && pickedUrl ? { url: pickedUrl, natW: picked.width, natH: picked.height } : null;
      const sig = savedList.find((x) => x.id === selectedSigId);
      const url = sig && savedUrls.get(sig.id);
      return url ? { url, natW: sig.width, natH: sig.height } : null;
    };
    const refresh = () => {
      const tr = overlayLayer.getLayer(d.id, d.page)?.t ?? pageTransform;
      preview.set({ ...(source() ?? {}), widthPct: st.width, pos: st.pos, opacity: st.opacity / 100, ...(tr && { pageW: tr.width, pageH: tr.height }) });
      dlgApi?.update();
    };
    if (!pageTransform && pageViewport) {
      pageViewport(d.id, d.page).then((vp) => {
        if (closed || !vp) return;
        pageTransform = fromViewport(vp, 1);
        refresh();
      }).catch(() => {});
    }
    const placePad = placementPad({ value: st.pos, onChange: (v) => { st.pos = v; refresh(); } });
    const widthCtl = slider({ label: 'Width (% of page)', unit: '%', min: 1, max: 100, value: st.width, onChange: (v) => { st.width = v; refresh(); } });
    const opacityCtl = slider({ label: 'Opacity', unit: '%', min: 0, max: 100, value: st.opacity, onChange: (v) => { st.opacity = v; refresh(); } });

    // ---- Draw ----
    const pad = createSignaturePad({
      onChange: () => {
        clearTimeout(drawTimer);
        drawTimer = setTimeout(async () => {
          const seq = ++drawSeq;
          const t = pad.hasInk() ? await trimCanvasToPngBytes(pad.canvas) : null;
          if (closed || seq !== drawSeq) return;
          revoke(drawUrl);
          drawUrl = t ? URL.createObjectURL(new Blob([t.bytes], { type: 'image/png' })) : null;
          drawDims = t ? { w: t.width, h: t.height } : null;
          refresh();
        }, 60);
        dlgApi?.update();
      },
    });

    // ---- Import ----
    const importCard = fileCard({ onReplace: () => chooseImage() });
    const drop = dropZone({
      title: 'Drop a PNG or JPEG here, or browse',
      hint: 'A transparent PNG of a scanned signature works best · up to 20 MB',
      onBrowse: () => chooseImage(),
      onFile: (file) => importFile(file),
    });
    const paintImport = () => {
      importCard.set({
        url: pickedUrl,
        alt: 'Signature image preview',
        chips: picked ? [picked.mime === 'image/png' ? 'PNG' : 'JPEG', `${picked.width} × ${picked.height} px`, formatBytes(picked.size)] : [],
      });
      drop.el.classList.toggle('is-compact', Boolean(picked));
    };
    async function adopt(res) {
      const data = await overlaysIpc.readImage(d.id, res.assetId);
      if (closed) return;
      revoke(pickedUrl);
      pickedUrl = URL.createObjectURL(new Blob([data.bytes], { type: data.mime }));
      picked = { ...res, size: data.bytes.byteLength };
      drop.error('');
      paintImport();
      refresh();
    }
    async function chooseImage() {
      try {
        const res = await overlaysIpc.pickImage(d.id);
        if (!res.canceled) await adopt(res);
      } catch (err) { drop.error(err?.message ?? 'Could not load signature image'); }
    }
    async function importFile(file) {
      if (!/^image\/(png|jpeg)$/.test(file.type)) { drop.error('Only PNG and JPEG images can be used.'); return; }
      if (file.size > MAX_IMAGE_BYTES) { drop.error('That image is larger than 20 MB.'); return; }
      try { await adopt(await overlaysIpc.saveImageBytes(d.id, new Uint8Array(await file.arrayBuffer()))); } catch (err) { drop.error(err?.message ?? 'Could not read that image'); }
    }

    // ---- Saved ----
    const savedPanel = h('div', { class: 'ins-saved' }, h('p', { class: 'hint ins-empty' }, 'Loading saved signatures…'));
    const disarm = () => { clearTimeout(armedTimer); armedId = null; };
    async function deleteSaved(sig) {
      try {
        await signaturesIpc.delete(sig.id);
        revoke(savedUrls.get(sig.id));
        savedUrls.delete(sig.id);
        savedList = savedList.filter((x) => x.id !== sig.id);
        if (selectedSigId === sig.id) selectedSigId = savedList[0]?.id ?? null;
        disarm();
        renderSaved();
        refresh();
        status('Deleted saved signature');
      } catch (err) { status(err?.message ?? 'Could not delete saved signature'); }
    }
    function renderSaved() {
      if (!savedLoaded) return;
      if (!savedList.length) {
        savedPanel.replaceChildren(h('div', { class: 'ins-empty' }, icon('bookmark', 'ic--lg'),
          h('strong', {}, 'No saved signatures yet'),
          h('span', { class: 'hint' }, 'Draw or import a signature and choose “Save for reuse” to keep it on this computer.')));
        return;
      }
      const cards = savedList.map((sig) => {
        const on = sig.id === selectedSigId;
        const url = savedUrls.get(sig.id);
        const armed = armedId === sig.id;
        const pick = h('button', { class: `ins-sig${on ? ' is-on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(on), onclick: () => { selectedSigId = sig.id; disarm(); renderSaved(); refresh(); } },
          h('span', { class: 'ins-sig__thumb' }, url ? h('img', { src: url, alt: `${sig.label} preview` }) : h('span', { class: 'ins-sig__ph' }, '…')),
          h('span', { class: 'ins-sig__label' }, sig.label),
          h('span', { class: 'ins-sig__meta' }, `${sig.width} × ${sig.height} px`),
          on && h('span', { class: 'ins-sig__check' }, icon('check', 'ic--sm')));
        const del = h('button', { class: `ins-sig__del${armed ? ' is-armed' : ''}`, type: 'button', title: armed ? 'Click again to delete' : 'Delete saved signature', 'aria-label': armed ? `Confirm deleting ${sig.label}` : `Delete ${sig.label}`,
          onclick: () => {
            if (armed) { deleteSaved(sig); return; }
            disarm();
            armedId = sig.id;
            armedTimer = setTimeout(() => { armedId = null; renderSaved(); }, 3000);
            renderSaved();
          } }, icon(armed ? 'circle-alert' : 'trash-2', 'ic--sm'), armed && h('span', {}, 'Delete?'));
        return h('div', { class: 'ins-sig-wrap' }, pick, del);
      });
      savedPanel.replaceChildren(h('div', { class: 'ins-sigs', role: 'radiogroup', 'aria-label': 'Saved signatures' }, cards));
    }
    const loadSaved = async () => {
      try {
        const res = await signaturesIpc.list();
        savedList = res?.signatures ?? [];
        savedLoaded = true;
        if (!selectedSigId && savedList.length > 0) selectedSigId = savedList[0].id;
        renderSaved();
        refresh();
        for (const sig of savedList) {
          signaturesIpc.read(sig.id).then((data) => {
            if (closed || !savedList.some((x) => x.id === sig.id)) return;
            savedUrls.set(sig.id, URL.createObjectURL(new Blob([data.bytes], { type: data.mime })));
            renderSaved();
            refresh();
          }).catch(() => {});
        }
      } catch {
        savedLoaded = true;
        savedPanel.replaceChildren(h('p', { class: 'hint ins-empty' }, 'Could not load saved signatures.'));
      }
    };

    // ---- Layout ----
    const panels = { draw: pad.el, import: h('div', { class: 'ins-import' }, importCard.el, drop.el), saved: savedPanel };
    const showMethod = () => {
      for (const [k, el] of Object.entries(panels)) el.hidden = k !== st.method;
      saveRow.hidden = st.method === 'saved';
    };
    const tabs = tabStrip({
      label: 'Signature source',
      tabs: [['draw', 'Draw', 'pen-tool'], ['import', 'Import', 'file-input'], ['saved', 'Saved', 'bookmark']],
      value: st.method,
      onChange: (v) => { st.method = v; showMethod(); refresh(); },
    });
    const labelIn = h('input', { class: 'input', type: 'text', maxlength: 60, placeholder: 'Name, e.g. Full name or Initials', 'aria-label': 'Saved signature name', hidden: true, oninput: (e) => { st.label = e.target.value; } });
    const saveRow = h('div', { class: 'ins-save' },
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', onchange: (e) => { st.save = e.target.checked; labelIn.hidden = !st.save; if (st.save) labelIn.focus(); } }), h('span', {}, 'Save for reuse on this computer')),
      labelIn,
      h('p', { class: 'hint ins-save__hint' }, 'Stored privately on this device. It is never uploaded.'));
    const root = h('div', { class: 'ins' },
      h('div', { class: 'ins-grid' },
        h('div', { class: 'ins-col' }, section('Signature', tabs.el, ...Object.values(panels), saveRow)),
        h('div', { class: 'ins-col' }, section('Placement',
          h('div', { class: 'ins-place' }, preview.el, h('div', { class: 'ins-place__side' }, h('span', { class: 'ins-sec__sub' }, 'Position'), placePad.el)),
          widthCtl.el, opacityCtl.el))),
      h('p', { class: 'hint note note--warn' }, icon('triangle-alert', 'ic--sm'), h('span', {}, VISUAL_DISCLAIMER)));
    showMethod();

    dlgApi = showDialog({
      title: 'Visual Signature',
      icon: 'signature',
      ok: 'Place signature',
      wide: true,
      cls: 'dlg--insert',
      fields: () => [F.node(() => root)],
      valid: () => {
        if (!(st.width >= 1 && st.width <= 100)) return false;
        if (st.method === 'draw') return pad.hasInk();
        if (st.method === 'import') return Boolean(picked);
        return Boolean(selectedSigId);
      },
      onClose: () => {
        closed = true;
        clearTimeout(drawTimer);
        disarm();
        for (const u of [pickedUrl, drawUrl, ...savedUrls.values()]) revoke(u);
        savedUrls.clear();
      },
      done: async () => {
        try {
          let asset = null;
          if (st.method === 'draw') {
            const trimmed = pad.hasInk() && await trimCanvasToPngBytes(pad.canvas);
            if (!trimmed) { status('Draw a signature first'); return; }
            asset = await overlaysIpc.saveImageBytes(d.id, trimmed.bytes);
            if (st.save) await signaturesIpc.save(trimmed.bytes, st.label.trim());
          } else if (st.method === 'import') {
            if (!picked) return;
            asset = picked;
            if (st.save) {
              const data = await overlaysIpc.readImage(d.id, picked.assetId);
              await signaturesIpc.save(data.bytes, st.label.trim());
            }
          } else {
            if (!selectedSigId) return;
            const data = await signaturesIpc.read(selectedSigId);
            asset = await overlaysIpc.saveImageBytes(d.id, data.bytes);
          }

          const t = overlayLayer.getLayer(d.id, d.page)?.t ?? pageTransform;
          const rect = placeImageOnTransform(t, st.pos, Number(st.width) || 25, asset.width, asset.height);
          const rec = repo.add(d.id, {
            type: 'signature',
            pageIndex: d.page - 1,
            rect,
            rotation: 0,
            opacity: clamp(st.opacity / 100, 0, 1),
            assetId: asset.assetId,
            mime: asset.mime,
            naturalWidth: asset.width,
            naturalHeight: asset.height,
            orientation: asset.orientation ?? 1,
          });
          onDirty(d.id);
          activateSelect();
          overlayLayer.select(d.id, rec.id, false);
          status('Inserted visual signature (not cryptographically signed). Drag to move, drag a corner to resize, Delete to remove.');
        } catch (err) {
          status(err?.message ?? 'Could not insert visual signature');
        }
      },
    });

    loadSaved();
  }

  return { openDialog };
}
