// Document tab strip: one tab per open document, with close controls, drag/Alt+Arrow reordering, an open button and a
// context menu (right-click or the Menu key) with Save, Save As, Save a Copy, Reveal in Folder, Close and Close Others.
import { h, on } from '../core/dom.js';
import { revealDoc, saveDoc, saveDocAs, saveDocCopy } from '../features/documents/save-controller.js';
import { icon } from '../ui/icons.js';
import { openMenu } from '../ui/menu.js';
import { closeDoc, closeOthers, docs, moveDoc, openFile, setActive } from './docs.js';

// The dot means "not in a saved PDF". The tooltip adds where the annotations are: autosaved in the sidecar (d.sidecar, set by annotation autosave) or not.
const DOT_TITLE = { saved: 'Annotations autosaved beside the document; not yet in a saved PDF', pending: 'Autosaving annotations…', failed: 'Annotation autosave failed; recent changes are not saved' };

// Menu for one tab (ui/menu.js; focus returns to the tab). File actions need a real file (not a sample tab); Close Others needs another tab.
function openTabMenu(e, d, tab) {
  e.preventDefault();
  const real = !d.sample;
  openMenu({
    x: e.clientX, y: e.clientY, label: d.name, restore: () => tab.isConnected && tab.focus(),
    items: [{ label: 'Save', icon: 'save', run: () => saveDoc(d.id), disabled: !real }, { label: 'Save As…', icon: 'save-all', run: () => saveDocAs(d.id), disabled: !real },
      { label: 'Save a Copy…', icon: 'copy-plus', run: () => saveDocCopy(d.id), disabled: !real }, { label: 'Reveal in Folder', icon: 'folder-open', run: () => revealDoc(d.id), disabled: !real }, '|',
      { label: 'Close', icon: 'x', run: () => closeDoc(d.id) }, { label: 'Close Others', icon: 'x', run: () => closeOthers(d.id), disabled: docs.get().items.length < 2 }],
  });
}

export function mountDocTabs(el) {
  el.setAttribute('role', 'tablist');
  let key = '';
  let dragId = null; // tab being dragged
  let focusId = null; // tab to refocus after a keyboard move re-renders the strip
  const indexOf = (id) => docs.get().items.findIndex((d) => d.id === id);

  // Tabs persist between renders (one entry per document), so the selected colour fades like the ribbon tabs' instead of snapping.
  const entries = new Map(); // doc id -> { el, name, dot, close, d, dirty }
  const build = (id) => {
    const e = { d: null, dirty: false };
    const close = (ev) => { ev.stopPropagation(); closeDoc(id); };
    e.name = h('span', { class: 'doctab__name' });
    e.dot = h('span', { class: 'doctab__dot' });
    e.close = h('button', { class: 'doctab__close', type: 'button', title: 'Close', tabindex: '-1', onclick: close }, icon('x', 'ic--sm'));
    e.end = h('span', { class: 'doctab__end' }, e.close);
    e.el = h('div', {
      class: 'doctab', role: 'tab', tabindex: '0', draggable: 'true', dataset: { id },
      onclick: () => setActive(id),
      oncontextmenu: (ev) => openTabMenu(ev, e.d, ev.currentTarget),
      onauxclick: (ev) => { if (ev.button === 1) close(ev); },
      onkeydown: (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setActive(id); }
        else if (ev.altKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { ev.preventDefault(); focusId = id; moveDoc(id, indexOf(id) + (ev.key === 'ArrowLeft' ? -1 : 1)); }
      },
      ondragstart: (ev) => { dragId = id; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('application/x-opal-tab', id); },
      ondragover: (ev) => { if (dragId) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; } },
      ondrop: (ev) => { ev.preventDefault(); if (dragId && dragId !== id) moveDoc(dragId, indexOf(id)); dragId = null; },
      ondragend: () => { dragId = null; },
    }, e.name, e.end);
    return e;
  };

  const patch = (d, active) => {
    let e = entries.get(d.id);
    if (!e) entries.set(d.id, e = build(d.id));
    e.d = d;
    e.el.classList.toggle('is-active', active);
    e.el.classList.toggle('is-dirty', Boolean(d.dirty));
    e.el.setAttribute('aria-selected', String(active));
    e.el.title = d.name;
    e.name.textContent = d.name;
    e.close.setAttribute('aria-label', `Close ${d.name}`);
    e.dot.title = DOT_TITLE[d.sidecar] ?? 'Unsaved changes';
    if (e.dirty !== Boolean(d.dirty)) { // only touch the end cell when it changes, so a button under the pointer is never swapped out mid-click
      e.dirty = Boolean(d.dirty);
      e.end.replaceChildren(...(e.dirty ? [e.dot] : []), e.close);
    }
    return e.el;
  };

  const add = h('button', { class: 'icon-btn doctab-add', type: 'button', title: 'Open document', 'aria-label': 'Open document', onclick: openFile }, icon('plus'));

  const render = (s) => {
    // Page scrolling updates the store constantly; only rebuild when the strip itself changes.
    const k = s.items.map((d) => `${d.id}${d.name}${d.dirty}${d.sidecar}`).join('|') + s.active;
    if (k === key) return;
    key = k;
    const tabs = s.items.map((d) => patch(d, d.id === s.active));
    for (const [id, e] of entries) if (!s.items.some((d) => d.id === id)) { e.el.remove(); entries.delete(id); }
    tabs.forEach((t, i) => { if (el.children[i] !== t) el.insertBefore(t, el.children[i] ?? null); }); // moves only what is out of place
    if (el.lastChild !== add) el.append(add);
    const sel = el.querySelector('.is-active'); // scrolls the strip only: scrollIntoView also scrolls every ancestor, and a tab mid-spring is a pixel larger than its row
    if (sel) el.scrollLeft = Math.min(sel.offsetLeft, Math.max(el.scrollLeft, sel.offsetLeft + sel.offsetWidth - el.clientWidth));
    if (focusId) { el.querySelector(`[data-id="${focusId}"]`)?.focus({ preventScroll: true }); focusId = null; }
  };
  render(docs.get());
  docs.subscribe(render);
}
