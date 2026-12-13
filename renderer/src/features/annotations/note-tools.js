// Sticky note, Text comment and Callout tools: creation by a click on a page, and the small plain-text editor all three share.
//
// Anchor vs popup: a record stores only its page anchor in PDF points (note: `point`; comment: `rect`; callout: `rect` for the box and
// `line` [attach, tip] for the leader, see models/annotation.js). The editor popup is separate UI state: it is a child of #app (never of the
// page's CSS-zoomed element), is placed from the anchor through the layer's shared page transform (coordinates.js) and is never stored.
// A new annotation is only added to the repository on Save, so Cancel leaves nothing behind. Text is plain text, drawn with textContent;
// it is annotation body data and is unrelated to Research notes.
// Also answers bus 'annotations:reveal' (the Annotations / Comments panels): select, scroll to and optionally edit a record.
// shortcut: the popup follows the anchor on scroll and window resize but not on a zoom change; reopen it, or scroll, to re-place it.
import { bus, status } from '../../core/bus.js';
import { clamp, h, on, qs } from '../../core/dom.js';
import { fadeOutEl } from '../../core/motion.js';
import { storage } from '../../core/storage.js';
import { bindColorPopover } from '../../ui/color-picker.js';
import { NOTE, TEXTED, attach, boundsOf } from './annotation-selection.js';
import { geometryToScreen } from './coordinates.js';
import { COMMENT_SWATCHES } from './margin-comments.js';
import { PALETTE, colorHex } from './text-markup-tools.js';

const CREATE = new Set(['note', 'comment', 'callout']); // tool ids equal the annotation types
const TITLES = { note: 'Sticky note', comment: 'Text comment', callout: 'Callout' };
const BOX = [170, 64]; // default text box, layer px at 100%
const LEAD = [36, 24]; // callout: the box sits this far right of and above its tip
const MAX_TEXT = 20000; // = MAX_TEXT in models/annotation.js, which truncates anyway
const GAP = 8; // popup margin, screen px

// Geometry of a new annotation for a click at layer point [x, y]: the box is kept on the page, the tip is the clicked point.
function draftGeometry(L, type, [x, y]) {
  const { width: W, height: H } = L.t;
  if (type === 'note') return { point: L.t.toPage(clamp(x, 0, W - NOTE), clamp(y, 0, H - NOTE)) };
  const [w, bh] = BOX;
  const left = clamp(type === 'comment' ? x : x + LEAD[0], 0, Math.max(0, W - w));
  const top = clamp(type === 'comment' ? y : y - LEAD[1] - bh, 0, Math.max(0, H - bh));
  const rect = L.t.rectToPage([left, top, left + w, top + bh]);
  if (type === 'comment') return { rect };
  const tip = L.t.toPage(x, y);
  return { rect, line: [attach(rect, tip), tip] };
}

// `layers()` yields the overlay layers { docId, page (1-based), t, svg } of annotation-layer.js; `tools` is the reader's tool store;
// `select(docId, record)` selects a record in the overlay. Returns { edit(layer, id) }.
export function mountNoteTools({ repo, tools, layers, select }) {
  let editor = null; // the one open popup: { docId, dirty(), focus(), close() }

  function openEditor(L, { rec, draft }) {
    if (editor?.dirty()) { editor.focus(); status('Save or cancel the open note first.'); return; } // never drop typed text silently
    editor?.close();
    const type = rec?.type ?? draft.type;
    const opener = document.activeElement;
    const start = rec?.text ?? '';
    const startColor = (rec?.color ?? colorHex(tools?.get()?.color) ?? PALETTE.yellow).toLowerCase();
    let chosenColor = startColor;
    let armed = null; // 'cancel' | 'delete': the second press confirms

    const text = () => area.value.trim();
    const dirty = () => area.value !== start || (Boolean(rec) && chosenColor !== startColor);
    const area = h('textarea', { class: 'input input--area nedit__text', rows: 5, maxlength: MAX_TEXT, placeholder: 'Type text…', 'aria-label': `${TITLES[type]} text`, 'aria-describedby': 'nedit-hint', oninput: refresh }, start);
    const hint = h('p', { class: 'nedit__hint', id: 'nedit-hint', role: 'status' });
    const saveBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: save }, 'Save');
    const cancelBtn = h('button', { class: 'btn', type: 'button', onclick: cancel }, 'Cancel');
    const delBtn = rec && h('button', { class: 'btn', type: 'button', onclick: remove }, 'Delete');

    const swatchBtns = [];
    const customDot = h('button', { class: 'nedit__custom', type: 'button', title: 'More colors', 'aria-label': 'More comment colors' }, h('i', { class: 'nedit__rainbow' }));
    bindColorPopover(customDot, { get: () => chosenColor, auto: COMMENT_SWATCHES[0], onPick: setColor });
    function setColor(hex) {
      chosenColor = hex.toLowerCase();
      el.style.setProperty('--c', chosenColor);
      const isPreset = COMMENT_SWATCHES.includes(chosenColor);
      swatchBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.color === chosenColor)));
      customDot.classList.toggle('is-active', !isPreset);
      if (!isPreset) customDot.style.setProperty('--c', chosenColor);
      else customDot.style.removeProperty('--c');
      refresh();
    }
    const colorBar = h('div', { class: 'nedit__colors', role: 'group', 'aria-label': 'Comment color' },
      COMMENT_SWATCHES.map((c) => {
        const b = h('button', { class: 'nedit__swatch', type: 'button', dataset: { color: c }, title: `Color ${c}`, 'aria-label': `Color ${c}`, onclick: () => setColor(c) });
        b.style.setProperty('--c', c);
        swatchBtns.push(b);
        return b;
      }),
      customDot);

    function refresh() { // validation and the two-step confirmations share one message line
      armed = null;
      saveBtn.disabled = !text();
      hint.textContent = text() ? '' : 'Enter some text to save.';
      cancelBtn.textContent = 'Cancel';
      if (delBtn) delBtn.textContent = 'Delete';
    }
    function arm(what, button, label, message) {
      armed = what;
      button.textContent = label;
      hint.textContent = message;
    }
    function save() {
      if (!text()) return refresh();
      try {
        if (rec) { if (!repo.update(L.docId, rec.id, { text: text(), color: chosenColor })) throw new Error('annotation no longer exists'); }
        else {
          const author = String(storage.get('settings', {})?.author ?? '').trim();
          const added = repo.add(L.docId, { ...draft, text: text(), color: chosenColor, author: author || undefined });
          tools?.set({ tool: 'select' }); // placed: back to Select, with the new annotation selected
          select(L.docId, added);
        }
      } catch (err) {
        console.error('[annotations] note save failed', err);
        status('Could not save the note. Annotations may still be loading.');
        return; // the popup stays open, so the text is not lost
      }
      close();
    }
    function cancel() {
      if (dirty() && armed !== 'cancel') return arm('cancel', cancelBtn, 'Discard', 'Unsaved text will be lost. Discard it?');
      close();
    }
    function remove() {
      if (armed !== 'delete') return arm('delete', delBtn, 'Confirm delete', 'This removes the annotation. Delete it?');
      try { repo.remove(L.docId, rec.id); } catch (err) {
        console.error('[annotations] note delete failed', err);
        status('Could not delete the note.');
        return;
      }
      close();
    }

    const meta = rec && [rec.author, new Date(rec.modified).toLocaleString()].filter(Boolean).join(' · ');
    const el = h('div', {
      class: 'nedit', role: 'dialog', 'aria-label': `${rec ? 'Edit' : 'New'} ${TITLES[type].toLowerCase()}`,
      onkeydown: (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
      },
    }, h('div', { class: 'nedit__head' }, h('b', {}, TITLES[type]), meta && h('span', { class: 'nedit__meta' }, meta)), colorBar, area, hint,
    h('div', { class: 'nedit__foot' }, delBtn, h('span', { class: 'nedit__gap' }), cancelBtn, saveBtn));
    qs('#app').append(el); // outside the page element: the page's CSS zoom never scales or clips it

    // Placement comes from the anchor's screen box (layer px through the shared transform) mapped to client px; never stored.
    function place() {
      if (!L.svg.isConnected) return; // page released while editing: keep the last position
      const r = L.svg.getBoundingClientRect();
      const k = r.width / L.t.width || 1;
      const b = boundsOf(geometryToScreen((rec && repo.get(L.docId, rec.id))?.geometry ?? rec?.geometry ?? draft.geometry, L.t));
      if (type === 'note') { b[2] += NOTE; b[3] += NOTE; }
      const [w, ph] = [el.offsetWidth, el.offsetHeight];
      const below = r.top + b[3] * k + GAP;
      const anchorLeft = type === 'note' ? r.right + 10 : r.left + b[0] * k;
      el.style.left = `${clamp(anchorLeft, GAP, Math.max(GAP, innerWidth - w - GAP))}px`;
      el.style.top = `${below + ph + GAP > innerHeight ? Math.max(GAP, r.top + b[1] * k - GAP - ph) : below}px`;
    }
    const offs = [on(window, 'resize', place), on(qs('#canvas'), 'scroll', place, { passive: true })];
    function close() {
      offs.forEach((off) => off());
      fadeOutEl(el);
      editor = null;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    }

    editor = { docId: L.docId, dirty, close, focus: () => area.focus() };
    setColor(startColor);
    refresh();
    place();
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }

  // New annotation of `type` anchored at client point (x, y) of layer L; its editor opens, and nothing is stored until Save. `extra` adds record fields (quote).
  function create(L, type, x, y, extra) {
    if (!repo.has(L.docId)) { status('Annotations are still loading for this document.'); return false; }
    const r = L.svg.getBoundingClientRect();
    const k = L.t.width / (r.width || L.t.width);
    openEditor(L, { draft: { type, pageIndex: L.page - 1, ...extra, geometry: draftGeometry(L, type, [(x - r.left) * k, (y - r.top) * k]) } });
    return true;
  }

  // A click on a rendered page with a note tool active places a new annotation there and opens its editor.
  if (tools) {
    on(document, 'click', (e) => {
      const type = tools.get().tool;
      if (!CREATE.has(type) || e.button !== 0 || editor || !getSelection().isCollapsed) return;
      const L = [...layers()].find((l) => l.svg.parentElement.parentElement.contains(e.target));
      if (!L) return;
      create(L, type, e.clientX, e.clientY);
    });
  }
  bus.on('doc:closed', (id) => { if (editor?.docId === id) editor.close(); });

  // Panel entry point (annotation-panel.js): select the record, scroll it into view and, for `edit`, open its text editor. The page may
  // not be rendered yet (the panel has just navigated), so the work waits for its 'page:rendered' (at most 5 s, newest request wins).
  let stopWait = null;
  bus.on('annotations:reveal', ({ docId, id, edit }) => {
    stopWait?.();
    const rec = repo.has(docId) ? repo.get(docId, id) : null;
    if (!rec) return;
    tools?.set({ tool: 'select' });
    select(docId, rec);
    const show = () => {
      const L = [...layers()].find((l) => l.docId === docId && l.page === rec.pageIndex + 1);
      if (!L) return false;
      L.svg.querySelector(`.alayer__a[data-id="${id}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      if (edit && TEXTED.has(rec.type)) openEditor(L, { rec });
      return true;
    };
    if (show()) return;
    const off = bus.on('page:rendered', (e) => { if (e.docId === docId && e.page === rec.pageIndex + 1 && show()) stopWait?.(); });
    const timer = setTimeout(() => stopWait?.(), 5000);
    stopWait = () => { off(); clearTimeout(timer); stopWait = null; };
  });

  return {
    edit(L, id) { const rec = repo.get(L.docId, id); if (rec) openEditor(L, { rec }); },
    // "Add Comment" on selected text: a sticky note at the start of the selection that keeps the selected text as its quote. Selection is a DOM Range.
    commentOn(range) {
      const boxes = [...range.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
      const b = boxes[0];
      const [x, y] = b ? [b.left + 1, b.top + b.height / 2] : [0, 0];
      const L = b && [...layers()].find((l) => { const r = l.svg.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
      if (!L) { status('Select text on a page to add a comment.'); return false; }
      const r = L.svg.getBoundingClientRect();
      const k = L.t.width / (r.width || L.t.width);
      const rects = boxes.filter((c) => c.top >= r.top - 4 && c.bottom <= r.bottom + 4)
        .map((c) => L.t.rectToPage([(c.left - r.left) * k, (c.top - r.top) * k, (c.right - r.left) * k, (c.bottom - r.top) * k]));
      if (!repo.has(L.docId)) { status('Annotations are still loading for this document.'); return false; }
      const point = L.t.toPage(clamp((b.left - r.left) * k, 0, L.t.width), clamp((y - r.top) * k, 0, L.t.height));
      openEditor(L, {
        draft: {
          type: 'note', pageIndex: L.page - 1,
          quote: range.toString().replace(/\s+/g, ' ').trim(),
          geometry: rects.length ? { point, rects } : { point },
        },
      });
      return true;
    },
  };
}
