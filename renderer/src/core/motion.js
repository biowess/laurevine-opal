// Shared motion: the reduced-motion test and the press feedback every button gets.
import { bus } from './bus.js';

export const prefersStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion === 'true';

/** Fades a closed dialog scrim out, then removes it. It stops matching `.dlg-scrim` at once, so "is a dialog open" checks stay truthful. */
export function fadeOutScrim(scrim, ms = 120) {
  scrim.classList.replace('dlg-scrim', 'dlg-leaving');
  scrim.inert = true;
  if (prefersStill()) { scrim.remove(); return; }
  const timing = { duration: ms, easing: 'ease-in', fill: 'forwards' };
  scrim.firstElementChild?.animate({ transform: ['none', 'translateY(4px)'] }, timing);
  scrim.animate({ opacity: [1, 0] }, timing).onfinish = () => scrim.remove();
}

/** Fades a popover or editor out, then removes it. Inert at once, so it takes no clicks or focus while it goes. */
export function fadeOutEl(el, ms = 100) {
  el.inert = true;
  if (prefersStill()) { el.remove(); return; }
  el.animate({ opacity: [1, 0], transform: ['none', 'translateY(-4px) scale(0.98)'] }, { duration: ms, easing: 'ease-in', fill: 'forwards' }).onfinish = () => el.remove();
}

let applying = false; // true while a crossfade's change is running: nested switches apply at once
let latest = null;    // the newest crossfade, the one that owns [data-view-fade]

/** Applies a workspace or Reading mode switch as one crossfade of the whole window: the old frame fades out as the new one fades in,
 *  so ribbon, sidebars and content change together with opacity only (no movement or scale; styles in base.css).
 *  The change runs inside the transition, about a frame late; the promise settles once it has run (and, if it returns a promise, once that settles: the old frame
 *  stays up until then, so keep it short), for callers that need the new view.
 *  Applied at once when nested, hidden, under Reduce motion, or without View Transitions. */
export function crossfade(change) {
  const root = document.documentElement;
  if (applying || prefersStill() || document.visibilityState !== 'visible' || !document.startViewTransition) { change(); return Promise.resolve(); }
  root.dataset.viewFade = '';
  const run = latest = document.startViewTransition(() => { applying = true; try { return change(); } finally { applying = false; } });
  const done = () => { if (run === latest) delete root.dataset.viewFade; };
  run.ready.catch(() => {}); // a newer transition skips this one
  run.finished.then(done, done);
  return run.updateCallbackDone;
}

/** Moves a selection pill from slot `at` (undefined: not placed yet) to slot `to`, `step` apart; it tips and stretches in 3D toward where it is heading.
 *  The travel itself is the CSS `translate` transition on .rail-pill. */
export function springPill(pill, at, to, step, horizontal = false) {
  const move = `calc(${to} * ${step})`;
  pill.style.translate = horizontal ? `${move} 0` : `0 ${move}`;
  if (at === undefined || at === to || prefersStill()) return;
  const tip = (at < to) === horizontal ? 38 : -38;
  const lean = horizontal ? `rotateY(${tip}deg) scale(1.16, 0.9)` : `rotateX(${tip}deg) scale(0.9, 1.16)`;
  pill.animate({ transform: ['perspective(120px)', `perspective(120px) ${lean}`, 'perspective(120px)'], offset: [0, 0.28, 1] }, { duration: 480, easing: 'ease-out' });
}

const sidebars = new WeakMap(); // sidebar -> { open, anim }: where it is heading, and what is moving it

/** Opens or closes a sidebar as a drawer: its width eases between 0 and full, so the workspace glides with it and the contents stay attached to the moving edge.
 *  `.is-moving` holds back page re-fitting until `sidebar:settled`. `animate` false, or reduced motion, just switches. */
export function setSidebar(el, open, animate = true) {
  const prev = sidebars.get(el);
  if (prev?.open === open) return;
  const was = prev ? prev.open : el.dataset.open === 'true';
  const from = el.getBoundingClientRect().width; // measured before cancelling, so a reversal carries on from where it is
  prev?.anim?.cancel();
  el.classList.remove('is-moving');
  el.inert = !open;
  const entry = { open, anim: null };
  sidebars.set(el, entry);
  if (was === open || !animate || prefersStill()) { el.dataset.open = String(open); return; }
  el.dataset.open = 'true';
  const to = open ? el.getBoundingClientRect().width : 0;
  const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  el.classList.add('is-moving');
  entry.anim = el.animate({ width: [`${from}px`, `${to}px`] }, {
    duration: parseFloat(token(open ? '--dur-slow' : '--dur-base')), // tokens are in ms; closing is quicker than opening
    easing: token(open ? '--ease-out' : '--ease-in-out'),
    fill: 'forwards',
  });
  entry.anim.onfinish = () => {
    el.dataset.open = String(open);
    entry.anim.cancel();
    entry.anim = null;
    el.classList.remove('is-moving');
    bus.emit('sidebar:settled');
  };
}

/** Buttons dip while held and spring back on release. Animates `scale` only, so it never fights a button's own transitions or transforms. */
export function mountPressFeedback() {
  const running = new WeakMap(); // button -> its latest press or release animation
  let held = null;

  const run = (el, frames, options) => {
    running.get(el)?.cancel();
    const animation = el.animate(frames, options);
    running.set(el, animation);
    return animation;
  };

  const release = () => {
    if (!held) return;
    const { el, depth, down } = held;
    held = null;
    const easing = getComputedStyle(document.documentElement).getPropertyValue('--ease-spring').trim();
    // Waiting for the dip to finish keeps a very quick click visible.
    down.finished.then(() => run(el, { scale: [depth, '1'] }, { duration: 520, easing }), () => { /* pressed again */ });
  };

  const press = (target) => {
    release();
    const el = target.closest?.('button, [role="button"], [role="tab"]');
    if (!el || el.matches(':disabled, [aria-disabled="true"], .window-controls__btn, .atool .icon-btn') || el.closest('select') || prefersStill()) return;
    // About 3 px of travel per side at any size: small buttons dip visibly, wide rows only slightly.
    const depth = String(Math.min(0.992, Math.max(0.92, 1 - 6 / Math.max(1, el.offsetWidth, el.offsetHeight))));
    const from = getComputedStyle(el).scale;
    held = { el, depth, down: run(el, { scale: [from === 'none' ? '1' : from, depth] }, { duration: 110, easing: 'ease-out', fill: 'forwards' }) };
  };

  const isKey = (e) => e.key === 'Enter' || e.key === ' ';
  document.addEventListener('pointerdown', (e) => { if (e.button === 0) press(e.target); }, true);
  document.addEventListener('keydown', (e) => { if (isKey(e) && !e.repeat) press(e.target); }, true);
  for (const type of ['pointerup', 'pointercancel', 'dragstart', 'keyup']) window.addEventListener(type, release, true);
  window.addEventListener('blur', release); // the window only: a captured blur also fires when a press moves focus
}
