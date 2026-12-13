// Sidebar visibility and widths. Persisted per user; the same state will later drive Settings and View > Panels.
import { status } from '../core/bus.js';
import { clamp, on, qs } from '../core/dom.js';
import { setSidebar } from '../core/motion.js';
import { createStore } from '../core/store.js';
import { loadLayout, saveLayout } from '../core/storage.js';
import { LEFT_PANELS, RIGHT_PANELS } from '../models/document.js';
import { workspace } from './workspace.js';

const LIMITS = { left: [188, 440], right: [220, 460] };
const RAIL = 40;
const MIN_CANVAS = 360; // reading area kept when the window is narrow
let lastSide = 'left'; // when both sidebars cannot fit, the one used last stays

const PANELS = { left: LEFT_PANELS, right: RIGHT_PANELS };

// Defaults overlaid with the saved preferences; each saved value is kept only if it is valid (stored data is not trusted).
function initialState() {
  const state = { leftOpen: true, rightOpen: true, leftWidth: 248, rightWidth: 288, leftPanel: 'thumbs', rightPanel: 'props' };
  const saved = loadLayout();
  for (const side of ['left', 'right']) {
    if (typeof saved[`${side}Open`] === 'boolean') state[`${side}Open`] = saved[`${side}Open`];
    if (PANELS[side].includes(saved[`${side}Panel`])) state[`${side}Panel`] = saved[`${side}Panel`];
    if (Number.isFinite(saved[`${side}Width`])) state[`${side}Width`] = Math.round(clamp(saved[`${side}Width`], ...LIMITS[side]));
  }
  return state;
}

export const layout = createStore(initialState());

const root = document.documentElement;

/** Sidebars open only in the Reader workspace outside Reading mode. */
export const sidebarsLocked = () => workspace.get().mode !== 'reader' || root.dataset.readingMode === 'true';

function blocked() {
  if (!sidebarsLocked()) return false;
  status('Sidebars are not available in this view');
  return true;
}

function render(state, animate = false) {
  // Other workspaces only hide the sidebars; the saved preference is untouched, so returning restores it.
  // Reading mode is left to its CSS: nothing re-renders on leaving it.
  const reader = workspace.get().mode === 'reader';
  const room = innerWidth - MIN_CANVAS;
  const width = (side) => Math.max(120, Math.min(state[`${side}Width`], room - RAIL)); // the saved width is untouched; only what is drawn shrinks
  const open = { left: reader && state.leftOpen, right: reader && state.rightOpen };
  if (open.left && open.right && 2 * RAIL + width('left') + width('right') > room) open[lastSide === 'left' ? 'right' : 'left'] = false;
  for (const side of ['left', 'right']) {
    setSidebar(qs(`#sidebar-${side}`), open[side], animate);
    qs(`#resizer-${side}`).hidden = !open[side];
    root.style.setProperty(`--sidebar-${side}-w`, `${width(side)}px`);
  }
}

export const toggleSidebar = (side) => {
  if (blocked()) return;
  lastSide = side;
  layout.set({ [`${side}Open`]: !layout.get()[`${side}Open`] });
};

/** Show a panel in a sidebar (opening it). With toggle, selecting the visible panel closes the sidebar. */
export function showPanel(side, id, toggle = false) {
  if (blocked()) return;
  const s = layout.get();
  lastSide = side;
  const hide = toggle && s[`${side}Open`] && s[`${side}Panel`] === id;
  layout.set({ [`${side}Open`]: !hide, [`${side}Panel`]: id });
}

function bindResizer(side) {
  const handle = qs(`#resizer-${side}`);
  const [min, max] = LIMITS[side];
  const key = `${side}Width`;
  const setWidth = (w) => layout.set({ [key]: Math.round(clamp(w, min, max)) });

  on(handle, 'pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('is-resizing');
    const body = qs('#body').getBoundingClientRect();
    const move = (ev) => setWidth(side === 'left' ? ev.clientX - body.left - RAIL : body.right - ev.clientX - RAIL);
    const stop = () => {
      handle.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  });

  handle.tabIndex = 0;
  on(handle, 'keydown', (e) => {
    const step = e.shiftKey ? 48 : 16;
    const dir = side === 'left' ? 1 : -1;
    if (e.key === 'ArrowRight') setWidth(layout.get()[key] + step * dir);
    else if (e.key === 'ArrowLeft') setWidth(layout.get()[key] - step * dir);
    else return;
    e.preventDefault();
  });
}

export function initLayout() {
  render(layout.get());
  layout.subscribe((state) => { render(state, true); saveLayout(state); }); // a switch of workspace below does not animate: the whole view changes
  workspace.subscribe(() => render(layout.get()));
  on(window, 'resize', () => render(layout.get()));
  bindResizer('left');
  bindResizer('right');
}
