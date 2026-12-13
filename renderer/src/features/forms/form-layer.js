// Interactive AcroForm widget overlay (.page__forms) and compact workspace form bar (.form-bar).
// Mounts per-page HTML controls aligned to PDF.js widget rectangles in scale-1 CSS px (scaled by --zoom).
import { bus } from '../../core/bus.js';
import { h } from '../../core/dom.js';

const WIDGET_TYPE = 20; // PDF.js AnnotationType.WIDGET

function widgetBox(rect, viewport) {
  const [x0, y0, x1, y1] = viewport.convertToViewportRectangle(rect);
  const left = Math.min(x0, x1);
  const top = Math.min(y0, y1);
  const width = Math.max(4, Math.abs(x1 - x0));
  const height = Math.max(4, Math.abs(y1 - y0));
  return { left, top, width, height };
}

function buildWidget(annot, docId, controller, syncList) {
  const name = annot.fieldName;
  const ft = annot.fieldType;
  const field = name ? controller.getState(docId)?.fields.get(name) : null;
  const readOnly = Boolean(annot.readOnly || field?.readOnly);

  if (ft === 'Sig' || (ft === 'Btn' && annot.pushButton) || !field) {
    const label = ft === 'Sig' ? 'Signature field (not editable)'
      : annot.pushButton ? 'Push button (not supported)'
      : 'Unsupported or read-only form widget';
    return h('div', { class: 'flayer__field flayer__field--unsupported', title: label, 'aria-label': label });
  }

  if (field.kind === 'text') {
    const tag = field.multiLine ? 'textarea' : 'input';
    const el = h(tag, {
      class: 'flayer__field flayer__input',
      ...(tag === 'input' ? { type: field.password ? 'password' : 'text' } : {}),
      ...(field.maxLen ? { maxLength: field.maxLen } : {}),
      disabled: readOnly,
      'aria-label': name,
      value: field.value,
      oninput: (e) => controller.setValue(docId, name, e.target.value),
    });
    el.value = field.value;
    syncList.push(() => {
      const v = controller.getValue(docId, name) ?? '';
      if (el.value !== v) el.value = v;
    });
    return el;
  }

  if (field.kind === 'checkbox') {
    const el = h('input', {
      class: 'flayer__field flayer__check',
      type: 'checkbox',
      disabled: readOnly,
      'aria-label': name,
      onchange: (e) => controller.setValue(docId, name, e.target.checked),
    });
    el.checked = Boolean(field.value);
    syncList.push(() => {
      const v = Boolean(controller.getValue(docId, name));
      if (el.checked !== v) el.checked = v;
    });
    return el;
  }

  if (field.kind === 'radio') {
    const exportVal = typeof annot.buttonValue === 'string' ? annot.buttonValue : String(annot.exportValue ?? '');
    const el = h('input', {
      class: 'flayer__field flayer__radio',
      type: 'radio',
      name: `opal-${docId}-${name}`,
      value: exportVal,
      disabled: readOnly,
      'aria-label': `${name}: ${exportVal}`,
      onchange: (e) => { if (e.target.checked) controller.setValue(docId, name, exportVal); },
    });
    el.checked = field.value === exportVal;
    syncList.push(() => {
      const v = controller.getValue(docId, name) === exportVal;
      if (el.checked !== v) el.checked = v;
    });
    return el;
  }

  if (field.kind === 'select') {
    const el = h('select', {
      class: 'flayer__field flayer__select',
      multiple: Boolean(field.multiSelect),
      disabled: readOnly,
      'aria-label': name,
      onchange: (e) => {
        const val = field.multiSelect
          ? [...e.target.selectedOptions].map((o) => o.value)
          : e.target.value;
        controller.setValue(docId, name, val);
      },
    }, field.options.map((opt) => h('option', { value: opt.value }, opt.label)));
    const apply = () => {
      const cur = controller.getValue(docId, name);
      if (field.multiSelect && Array.isArray(cur)) {
        const set = new Set(cur);
        for (const opt of el.options) opt.selected = set.has(opt.value);
      } else {
        el.value = String(cur ?? '');
      }
    };
    apply();
    syncList.push(apply);
    return el;
  }

  return null;
}

export function mountFormLayer({ controller, activeDoc, workspaceEl }) {
  const pages = new Map(); // `${docId}:${page}` -> { el, syncList }
  const bar = h('div', { class: 'form-bar', role: 'region', 'aria-label': 'PDF Form', hidden: true });
  workspaceEl.append(bar);

  function renderBar() {
    const d = activeDoc();
    const state = d && !d.sample ? controller.getState(d.id) : null;
    if (!state || !state.summary.hasForm) { bar.hidden = true; bar.replaceChildren(); return; }

    const { summary } = state;
    const msg = summary.isXfa
      ? 'XFA form (not supported)'
      : `AcroForm: ${summary.editableCount} editable field${summary.editableCount === 1 ? '' : 's'}`
        + (summary.unsupported.length ? `, ${summary.unsupported.length} unsupported` : '')
        + (summary.hasJS ? ' · scripts disabled' : '');

    bar.hidden = false;
    bar.replaceChildren(
      h('span', { class: 'form-bar__text', title: summary.warnings.join(' ') }, msg),
      !summary.isXfa && summary.editableCount > 0 && h('button', {
        class: 'form-bar__btn form-bar__btn--primary',
        type: 'button',
        disabled: summary.saving,
        onclick: () => controller.saveForm(d.id, { flatten: false }),
      }, summary.saving ? 'Saving…' : 'Save Filled Copy…'),
      !summary.isXfa && summary.editableCount > 0 && h('button', {
        class: 'form-bar__btn',
        type: 'button',
        disabled: summary.saving,
        onclick: () => controller.saveForm(d.id, { flatten: true }),
      }, 'Flatten & Save…'),
    );
  }

  controller.subscribe((docId) => {
    for (const [k, entry] of pages) {
      if (k.startsWith(`${docId}:`)) entry.syncList.forEach((fn) => fn());
    }
    if (activeDoc()?.id === docId) renderBar();
  });

  bus.on('page:rendered', async ({ docId, page, viewport, proxy, annotationLayer }) => {
    const pageEl = annotationLayer?.parentElement;
    if (!pageEl) return;
    const key = `${docId}:${page}`;
    let annots;
    try {
      annots = await proxy.getAnnotations();
    } catch {
      return;
    }
    if (!pageEl.isConnected) return;
    const widgets = annots.filter((a) => a.annotationType === WIDGET_TYPE || a.subtype === 'Widget');
    if (widgets.length === 0) return;

    const layer = h('div', { class: 'page__forms' });
    const syncList = [];
    for (const annot of widgets) {
      if (!Array.isArray(annot.rect) || annot.rect.length !== 4) continue;
      const el = buildWidget(annot, docId, controller, syncList);
      if (!el) continue;
      const box = widgetBox(annot.rect, viewport);
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top}px`;
      el.style.width = `${box.width}px`;
      el.style.height = `${box.height}px`;
      layer.append(el);
    }
    if (layer.childElementCount === 0) return;
    pageEl.append(layer);
    pages.set(key, { el: layer, syncList });
  });

  bus.on('page:released', ({ docId, page }) => {
    const key = `${docId}:${page}`;
    const entry = pages.get(key);
    if (entry) { entry.el.remove(); pages.delete(key); }
  });

  return { refresh: renderBar };
}
