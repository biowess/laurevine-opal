// Per-document AcroForm inspection, in-memory field state, validation, and atomic copy saving.
// Never logs field values (especially password fields). Embedded PDF JavaScript is never executed.
import { detail } from '../../app/docs.js';
import { closeDialog, F, showDialog } from '../../app/dialog.js';
import { documents } from '../../services/ipc.js';

const MAX_VALUE = 50000;

function classifyField(name, widgets) {
  const w = widgets[0] ?? {};
  const ft = w.type; // PDF.js getFieldObjects(): 'text' | 'checkbox' | 'radiobutton' | 'combobox' | 'listbox' | 'button' | 'signature'
  if (ft === 'signature') return { unsupported: { name, reason: 'Digital signature fields are not editable' } };
  if (ft === 'button') return { unsupported: { name, reason: 'Push buttons are not fillable' } };

  const readOnly = Boolean(w.readOnly);
  if (ft === 'text') {
    const val = typeof w.value === 'string' ? w.value : '';
    const maxLen = Number.isInteger(w.maxLen) && w.maxLen > 0 ? w.maxLen : null;
    return {
      field: {
        name, kind: 'text', value: val, initialValue: val, readOnly,
        maxLen, multiLine: Boolean(w.multiline), password: Boolean(w.password),
      },
    };
  }
  if (ft === 'checkbox') {
    const checked = w.value !== undefined && w.value !== null && w.value !== '' && w.value !== 'Off' && w.value !== false;
    return { field: { name, kind: 'checkbox', value: checked, initialValue: checked, readOnly } };
  }
  if (ft === 'radiobutton') {
    const options = [...new Set(widgets.map((x) => x.exportValues).filter((v) => typeof v === 'string' && v !== '' && v !== 'Off'))];
    const val = typeof w.value === 'string' && w.value !== 'Off' ? w.value : '';
    return { field: { name, kind: 'radio', value: val, initialValue: val, options, readOnly } };
  }
  if (ft === 'combobox' || ft === 'listbox') {
    const options = Array.isArray(w.items)
      ? w.items.map((it) => ({ value: String(it.exportValue ?? it.displayValue ?? ''), label: String(it.displayValue ?? it.exportValue ?? '') }))
      : [];
    const multiSelect = Boolean(w.multiSelect);
    const val = multiSelect
      ? (Array.isArray(w.value) ? w.value.map(String) : (w.value ? [String(w.value)] : []))
      : (Array.isArray(w.value) ? String(w.value[0] ?? '') : String(w.value ?? ''));
    return { field: { name, kind: 'select', value: val, initialValue: Array.isArray(val) ? [...val] : val, options, multiSelect, readOnly } };
  }
  return { unsupported: { name, reason: `Unsupported field type (${String(ft ?? 'unknown')})` } };
}

const sameValue = (a, b) => (Array.isArray(a) && Array.isArray(b)
  ? a.length === b.length && a.every((v, i) => v === b[i])
  : a === b);

function confirmFlatten(docName) {
  return new Promise((resolve) => {
    let ok = false;
    showDialog({
      title: 'Flatten & save form copy', icon: 'file-check', ok: 'Flatten & Save', focusOk: true,
      fields: () => [
        F.note(`Flattening "${docName}" permanently bakes the filled values into the page content of the new copy. Form fields will no longer be editable in the saved file. The original file is not modified.`, { warn: true }),
      ],
      done: () => { ok = true; },
      onClose: () => setTimeout(() => resolve(ok)),
    });
  });
}

export function createFormController({ onDirty = () => {}, onStatus = () => {}, getDocName = () => 'document.pdf' } = {}) {
  const docs = new Map(); // docId -> { fields: Map, summary }
  const subs = new Set();
  const notify = (docId) => subs.forEach((fn) => fn(docId));

  async function inspect(docId, pdf) {
    const isXfa = Boolean(pdf?.isPureXfa);
    const hasJS = await pdf?.hasJSActions?.().catch(() => false);
    const raw = isXfa ? null : await pdf?.getFieldObjects?.().catch(() => null);

    const fields = new Map();
    const unsupported = [];
    if (raw && typeof raw === 'object') {
      for (const [name, widgets] of Object.entries(raw)) {
        if (!Array.isArray(widgets) || widgets.length === 0) continue;
        const res = classifyField(name, widgets);
        if (res.field) fields.set(name, res.field);
        if (res.unsupported) unsupported.push(res.unsupported);
      }
    }

    const warnings = [];
    if (isXfa) warnings.push('This PDF uses an XFA form, which is not supported for filling or saving.');
    if (hasJS) warnings.push('Embedded PDF form scripts are disabled for safety.');
    if (unsupported.length > 0) {
      warnings.push(`${unsupported.length} unsupported or non-editable field${unsupported.length === 1 ? '' : 's'} detected.`);
    }

    const editableCount = [...fields.values()].filter((f) => !f.readOnly).length;
    const hasForm = isXfa || fields.size > 0 || unsupported.length > 0;
    docs.set(docId, {
      fields,
      summary: { hasForm, isXfa, hasJS: Boolean(hasJS), supportedCount: fields.size, editableCount, unsupported, dirty: false, saving: false, warnings },
    });
    notify(docId);
    if (isXfa) onStatus('XFA form detected: viewing only, form filling is not supported.');
    else if (hasJS) onStatus('Form detected. Embedded PDF scripts are disabled.');
  }

  function setValue(docId, name, rawValue) {
    const entry = docs.get(docId);
    const field = entry?.fields.get(name);
    if (!field || field.readOnly) return;

    let next = rawValue;
    if (field.kind === 'text') {
      if (typeof next !== 'string') return;
      next = next.slice(0, field.maxLen ? Math.min(field.maxLen, MAX_VALUE) : MAX_VALUE);
    } else if (field.kind === 'checkbox') {
      next = Boolean(next);
    } else if (field.kind === 'radio') {
      if (typeof next !== 'string') return;
    } else if (field.kind === 'select') {
      next = field.multiSelect ? (Array.isArray(next) ? next.map(String) : [String(next)]) : String(next ?? '');
    }

    if (sameValue(field.value, next)) return;
    field.value = next;
    entry.summary.dirty = [...entry.fields.values()].some((f) => !sameValue(f.value, f.initialValue));
    if (entry.summary.dirty) onDirty(docId);
    notify(docId);
  }

  async function saveForm(docId, { flatten = false, suggestedName } = {}) {
    const entry = docs.get(docId);
    if (!entry || !entry.summary.hasForm) { onStatus('This document has no fillable AcroForm fields.'); return 'unavailable'; }
    if (entry.summary.isXfa) { onStatus('XFA forms are not supported for saving.'); return 'unsupported'; }
    if (entry.summary.saving) return 'busy';

    if (flatten) {
      const confirmed = await confirmFlatten(getDocName(docId));
      if (!confirmed) return 'canceled';
    }

    const payload = [];
    for (const f of entry.fields.values()) {
      if (!f.readOnly) payload.push({ name: f.name, kind: f.kind, value: f.value });
    }
    if (payload.length === 0) { onStatus('No editable AcroForm fields were found.'); return 'unavailable'; }

    entry.summary.saving = true;
    notify(docId);
    try {
      const res = await documents.saveForm(docId, payload, { flatten, suggestedName });
      if (res.canceled) return 'canceled';
      const warnText = res.warnings?.length ? ` (${res.warnings[0]})` : '';
      onStatus(`Saved ${flatten ? 'flattened ' : ''}form copy as ${res.name}${warnText}`);
      return 'saved';
    } catch (err) {
      onStatus(`Could not save form copy: ${detail(err)}`);
      return 'failed';
    } finally {
      entry.summary.saving = false;
      notify(docId);
    }
  }

  return {
    inspect,
    getState: (docId) => docs.get(docId) ?? null,
    getValue: (docId, name) => docs.get(docId)?.fields.get(name)?.value,
    setValue,
    saveForm,
    unload: (docId) => { if (docs.delete(docId)) notify(docId); },
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
  };
}
