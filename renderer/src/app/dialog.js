// Reusable dialog. A dialog is plain data: { title, icon, ok, fields, valid, done }. Category dialogs (Settings) give pages() instead of fields().
// Fields come from the F builders below; every control reuses the shared .btn / .input / .seg / .list styles.
// shortcut: values only live in the dialog (and in storage for def.persist), nothing is read from or written to a file yet.
import { status } from '../core/bus.js';
import { h, qs } from '../core/dom.js';
import { fadeOutScrim } from '../core/motion.js';
import { storage } from '../core/storage.js';
import { colorSwatch } from '../ui/color-picker.js';
import { icon } from '../ui/icons.js';

const opts = (list) => list.map((o) => (Array.isArray(o) ? o : [o, o]));
const field = (type, k, label, value, o) => ({ type, k, label, value, ...o });

/** Field builders. o: { half, show(values), placeholder, readonly, min, max, step, unit, rows, accept, multiple, live(value) }. */
export const F = {
  text: (k, label, value = '', o) => field('text', k, label, value, o),
  pass: (k, label, o) => field('text', k, label, '', { password: true, ...o }),
  num: (k, label, value, o) => field('num', k, label, value, o),
  area: (k, label, value = '', o) => field('area', k, label, value, o),
  sel: (k, label, list, value, o) => field('sel', k, label, value ?? opts(list)[0]?.[0] ?? '', { options: opts(list), ...o }),
  seg: (k, label, list, value, o) => field('seg', k, label, value ?? opts(list)[0][0], { options: opts(list), ...o }),
  chk: (k, label, value = false, o) => field('chk', k, label, value, o),
  rng: (k, label, value, o) => field('rng', k, label, value, o),
  color: (k, label, value, o) => field('color', k, label, value, o),
  list: (k, label, items, o) => field('list', k, label, '', { items, ...o }), // items: [value, label, meta]
  checks: (k, label, items, o) => field('checks', k, label, items.map((i) => i[0]), { items, ...o }), // items: [value, label]
  file: (k, label, o) => field('file', k, label, [], o), // keeps file names only; contents are never read
  pad: (k, label, o) => field('pad', k, label, false, o),
  kv: (rows, o) => field('kv', null, null, null, { rows, ...o }), // load(): Promise of rows
  note: (text, o) => field('note', null, null, null, { text, ...o }),
  btn: (label, run, o) => field('btn', null, label, null, { run, ...o }),
  node: (make, o) => field('node', null, null, null, { make, ...o }), // make(): Element
};

const CONTROLS = {
  text: (f, v, set) => h('input', { class: 'input', type: f.password ? 'password' : 'text', value: v, placeholder: f.placeholder, readonly: f.readonly, disabled: f.disabled, oninput: (e) => set(e.target.value) }),
  num: (f, v, set) => h('input', { class: 'input', type: 'number', value: v, min: f.min, max: f.max, step: f.step, disabled: f.disabled, oninput: (e) => set(e.target.valueAsNumber) }),
  area: (f, v, set) => h('textarea', { class: 'input input--area', rows: f.rows ?? 3, placeholder: f.placeholder, disabled: f.disabled, oninput: (e) => set(e.target.value) }, v),
  sel: (f, v, set) => h('select', { class: 'input', disabled: f.disabled, onchange: (e) => set(e.target.value) },
    f.options.map(([val, label]) => h('option', { value: val, selected: val === v }, label))),
  color: (f, v, set) => colorSwatch({ value: v, label: f.label ?? 'Color', auto: f.auto, disabled: f.disabled, onChange: set }), // f.auto: '#rrggbb' of the popover's Automatic row
  chk: (f, v, set) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: v, disabled: f.disabled, onchange: (e) => set(e.target.checked) }), h('span', {}, f.label)),
  rng: (f, v, set) => {
    const unit = f.unit ?? '%';
    const out = h('output', { class: 'rng__out' }, `${v}${unit}`);
    const fill = (el) => el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min || 1)) * 100}%`); // filled part of the track
    const input = h('input', { type: 'range', min: f.min ?? 0, max: f.max ?? 100, step: f.step ?? 1, value: v, disabled: f.disabled, oninput: (e) => { out.textContent = `${e.target.value}${unit}`; fill(e.target); set(+e.target.value); } });
    fill(input);
    return h('div', { class: 'rng' }, input, out);
  },
  seg: (f, v, set) => {
    const btns = f.options.map(([val, label]) => h('button', { class: 'btn', type: 'button', disabled: f.disabled, onclick: () => { set(val); paint(val); } }, label));
    const paint = (x) => btns.forEach((b, i) => b.setAttribute('aria-pressed', String(f.options[i][0] === x)));
    paint(v);
    return h('div', { class: 'seg' }, btns);
  },
  checks: (f, v, set) => {
    const on = new Set(v);
    if (!f.items.length) return h('p', { class: 'hint dlg-list__empty dlg-list' }, 'No open documents.');
    return h('div', { class: 'dlg-list' }, f.items.map(([val, label]) => h('label', { class: 'chk dlg-list__row' },
      h('input', { type: 'checkbox', checked: on.has(val), onchange: (e) => { e.target.checked ? on.add(val) : on.delete(val); set(f.items.map((i) => i[0]).filter((x) => on.has(x))); } }),
      h('span', {}, label))));
  },
  list: (f, v, set) => {
    const rows = f.items.map(([val, label, meta]) => h('button', { class: 'list__row list__row--btn', type: 'button', 'aria-pressed': 'false', dataset: { v: val },
      onclick: () => { for (const r of rows) { const on = r.dataset.v === val; r.classList.toggle('is-current', on); r.setAttribute('aria-pressed', String(on)); } set(val); } },
    icon('file-text', 'ic--sm'), h('span', { class: 'list__main' }, label), meta && h('span', { class: 'list__meta' }, meta)));
    return h('div', { class: 'dlg-list' }, rows);
  },
  file: (f, v, set) => {
    const name = h('span', { class: 'file__name' }, 'No file chosen');
    const input = h('input', { type: 'file', hidden: true, accept: f.accept, multiple: f.multiple, onchange: () => {
      const names = [...input.files].map((x) => x.name);
      name.textContent = names.join(', ') || 'No file chosen';
      set(names);
    } });
    return h('div', { class: 'file' }, h('button', { class: 'btn', type: 'button', onclick: () => input.click() }, 'Browse…'), name, input);
  },
  pad: (f, v, set) => {
    const c = h('canvas', { class: 'pad', width: 440, height: 120, style: 'touch-action: none;', 'aria-label': 'Signature drawing area' });
    f.onCanvas?.(c);
    const g = c.getContext('2d');
    const at = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      Object.assign(g, { lineWidth: 2.5, lineCap: 'round', lineJoin: 'round', strokeStyle: getComputedStyle(c).getPropertyValue('--page-ink').trim() || '#1f1b18' });
      g.beginPath(); g.moveTo(...at(e)); g.lineTo(...at(e)); g.stroke();
      const move = (ev) => { g.lineTo(...at(ev)); g.stroke(); };
      const stop = () => { for (const t of ['pointermove', 'pointerup', 'pointercancel']) c.removeEventListener(t, t === 'pointermove' ? move : stop); };
      c.addEventListener('pointermove', move);
      c.addEventListener('pointerup', stop);
      c.addEventListener('pointercancel', stop);
      set(true);
    });
    return h('div', { class: 'padwrap' }, c, h('button', { class: 'btn', type: 'button', onclick: () => { g.clearRect(0, 0, c.width, c.height); set(false); } }, 'Clear'));
  },
  kv: (f) => {
    const dl = h('dl', { class: 'kv' });
    const paint = (rows) => dl.replaceChildren(...rows.flatMap(([k, x]) => [h('dt', {}, k), h('dd', {}, x)]));
    paint(f.rows ?? []);
    f.load?.().then(paint).catch(() => { /* rows stay as given */ });
    return dl;
  },
  note: (f) => h('p', { class: `hint note${f.warn ? ' note--warn' : ''}` }, icon(f.warn ? 'triangle-alert' : 'info', 'ic--sm'), h('span', {}, f.text)),
  btn: (f) => h('button', { class: 'btn', type: 'button', onclick: f.run }, f.label),
  node: (f) => f.make(),
};

const LABELLED = new Set(['text', 'num', 'area', 'sel', 'rng', 'color']); // one control: a <label> wrapper is safe
let current = null;

export function closeDialog() {
  if (!current) return;
  const { scrim, opener, onClose, onFocusIn } = current;
  current = null;
  document.removeEventListener('focusin', onFocusIn, true);
  fadeOutScrim(scrim);
  for (const el of qs('#app').children) el.removeAttribute('aria-hidden');
  if (opener?.isConnected) opener.focus();
  onClose?.(); // def.onClose: runs on every dismissal, before `done` when a dialog is confirmed (see features/documents/save-controller.js)
}

/** Builds the fields of a def (with the category column for pages() defs). Shared by dialogs and the backstage Settings/About panes.
 *  Returns { main, body, values, update }; onChange(values) runs after every update. */
export function buildForm(def, preset = {}, onChange) {
  const groups = def.pages?.(); // [[label, icon, fields]] for category dialogs
  const all = groups ? groups.flatMap(([, , fs], page) => fs.map((f) => ({ ...f, page }))) : def.fields();
  const saved = def.persist ? storage.get(def.persist, {}) : {};
  const values = {};
  for (const f of all) if (f.k) values[f.k] = f.live ? f.value : (preset[f.k] ?? saved[f.k] ?? f.value);
  let page = 0;

  const setter = (f) => (x) => {
    values[f.k] = x;
    if (f.live) f.live(x);
    else if (def.persist) storage.set(def.persist, Object.fromEntries(all.filter((g) => g.k && !g.live).map((g) => [g.k, values[g.k]])));
    update();
  };

  const els = all.map((f) => {
    const control = CONTROLS[f.type](f, values[f.k], f.k ? setter(f) : () => {});
    const tag = LABELLED.has(f.type) ? 'label' : 'div';
    const grouped = tag === 'div' && f.label && f.type !== 'chk' && f.type !== 'btn';
    return [f, h(tag, { class: `field${f.half ? ' field--half' : ''}`, ...(grouped && { role: 'group', 'aria-label': f.label }) },
      f.label && f.type !== 'chk' && f.type !== 'btn' && h('span', { class: 'field__label' }, f.label), control)];
  });

  function update() {
    for (const [f, el] of els) el.hidden = (f.page !== undefined && f.page !== page) || Boolean(f.show && !f.show(values));
    onChange?.(values);
  }

  const cat = groups && h('h2', { class: 'dlg__cat' }, groups[0][0]); // heading of the current category
  const body = h('div', { class: 'dlg__body' }, cat, els.map((e) => e[1]));
  let main = body;
  if (groups) {
    const paint = () => tabs.forEach((b, i) => (i === page ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
    const tabs = groups.map(([label, ic], i) => h('button', { class: 'bs-item', type: 'button', onclick: () => { page = i; cat.textContent = label; body.scrollTop = 0; paint(); update(); } }, icon(ic), label));
    paint();
    main = h('div', { class: 'dlg__split' }, h('nav', { class: 'dlg__nav', 'aria-label': def.title }, tabs), body);
  }
  update();
  return { main, body, values, update, groups: Boolean(groups) };
}

export function showDialog(def, preset = {}) {
  closeDialog();
  const app = qs('#app');
  const opener = document.activeElement;

  const submit = () => {
    if (ok.disabled) return;
    closeDialog();
    if (def.done) def.done(form.values); else status(`${def.title} is not available yet`);
  };
  const ok = h('button', { class: 'btn btn--primary', type: 'button', onclick: def.ok ? submit : closeDialog }, def.ok ?? 'Close');
  const form = buildForm(def, preset, (values) => { ok.disabled = Boolean(def.valid && !def.valid(values)); });
  const { main, body } = form;

  const dlg = h('div', { class: `dlg${form.groups ? ' dlg--split' : ''}${def.wide ? ' dlg--wide' : ''}${def.cls ? ` ${def.cls}` : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dlg-title' },
    h('header', { class: 'dlg__head' }, icon(def.icon), h('h2', { class: 'dlg__title', id: 'dlg-title' }, def.title),
      h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: def.dismiss ?? closeDialog }, icon('x'))),
    main,
    h('footer', { class: 'dlg__foot' }, def.foot && h('p', { class: 'hint' }, def.foot), def.ok && h('button', { class: 'btn', type: 'button', onclick: closeDialog }, 'Cancel'), ok));

  // def.dismiss: a dialog with work in progress decides what X, Escape and a click outside do (they no longer just close it).
  const scrim = h('div', { class: 'dlg-scrim', onpointerdown: (e) => {
    if (def.dismiss && e.target === e.currentTarget) { e.preventDefault(); def.dismiss(); }
  }, onkeydown: (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); (def.dismiss ?? closeDialog)(); }
    else if (e.key === 'Enter' && def.ok && !e.target.closest('textarea, button, select')) { e.preventDefault(); submit(); }
    else if (e.key === 'Tab') { // keep focus inside the dialog
      const ring = [...dlg.querySelectorAll('input, select, textarea, button')].filter((el) => !el.disabled && !el.closest('[hidden]'));
      const edge = e.shiftKey ? ring[0] : ring.at(-1);
      if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? ring.at(-1) : ring[0]).focus(); }
    }
  } }, dlg);

  const titlebar = qs('#titlebar');
  const first = [...body.querySelectorAll('input, select, textarea, button')].find((el) => !el.disabled && !el.closest('[hidden]'));
  const target = def.focusOk ? ok : first ?? ok;
  const onFocusIn = (e) => {
    if (!scrim.contains(e.target) && !titlebar?.contains(e.target)) target.focus();
  };
  app.append(scrim);
  for (const el of app.children) if (el !== scrim && el.id !== 'titlebar') el.setAttribute('aria-hidden', 'true'); // the title bar keeps its window controls
  document.addEventListener('focusin', onFocusIn, true);
  current = { scrim, opener, onClose: def.onClose, onFocusIn };
  target.focus(); // focusOk: the confirm button, for prompts whose body holds a destructive button
  return form;
}
