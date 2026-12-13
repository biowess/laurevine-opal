// Batch Operations controller: coordinates multi-file selection, drag/drop, operation settings,
// main-process batch execution, throttled progress events, cancellation, and folder reveal inside Backstage.
import { bus, status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { activeDoc, detail, docs } from '../../app/docs.js';
import { batch, overlays } from '../../services/ipc.js';
import { colorSwatch } from '../../ui/color-picker.js';
import { BATCH_OPS, createBatchView } from './batch-view.js';
import { DEFAULT_FONT, FONT_FAMILIES } from '../../../../shared/fonts.js';

function defaultSettings(op) {
  return {
    compress: { preset: 'balanced', compressStreams: true, recompressFlate: true, objectStreams: 'generate', linearize: false, optimizeImages: false },
    optimizeImages: { preset: 'balanced', maxDimension: 2048, quality: 82, format: 'preserve' },
    watermark: { kind: 'text', text: 'CONFIDENTIAL', fontFamily: DEFAULT_FONT, color: '#26211d', assetId: '', mime: 'image/png', orientation: 1, position: 'Center', customX: 50, customY: 50, size: 60, rotation: -45, opacity: 30, repeat: false, pagesText: '' },
    pageFurniture: { where: 'footer', left: '', center: 'Page {page} of {pages}', right: '', marginX: 36, marginY: 36, fontFamily: DEFAULT_FONT, fontStyle: 'normal', fontSize: 10, color: '#26211d', numberFormat: '1', startNumber: 1, prefix: '', suffix: '', excludeFirstPage: false, pagesText: '' },
    saveMetadata: { title: '', author: '', subject: '', keywords: '', creationDate: '', modificationDate: '' },
    rotate: { angle: 90, pagesText: '' },
    protect: { currentPassword: '', userPassword: '', confirmPassword: '', ownerPassword: '', encryption: 'aes-256', print: true, copy: true, edit: true },
    decrypt: { password: '' },
  }[op];
}

function parsePageNumbers(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { pages: undefined };
  if (!/^[1-9]\d{0,5}(-[1-9]\d{0,5})?(,[1-9]\d{0,5}(-[1-9]\d{0,5})?)*$/.test(raw.replace(/\s+/g, ''))) {
    return { error: 'Page range must look like "1-3, 5".' };
  }
  const out = new Set();
  for (const part of raw.replace(/\s+/g, '').split(',')) {
    const [a, b = a] = part.split('-').map(Number);
    if (a > b || b > 100000) return { error: 'Page range start must be <= end.' };
    for (let p = a; p <= b; p += 1) {
      out.add(p);
      if (out.size > 100000) return { error: 'Too many pages selected.' };
    }
  }
  return { pages: [...out] };
}

function buildPayloadSettings(op, s) {
  if (op === 'compress') {
    if (s.preset !== 'custom') return { settings: { preset: s.preset } };
    return { settings: { preset: 'custom', options: { compressStreams: s.compressStreams, recompressFlate: s.recompressFlate, objectStreams: s.objectStreams, linearize: s.linearize, optimizeImages: s.optimizeImages } } };
  }
  if (op === 'optimizeImages') {
    if (s.preset !== 'custom') return { settings: { preset: s.preset } };
    const maxDim = Number(s.maxDimension), qual = Number(s.quality);
    if (!Number.isSafeInteger(maxDim) || (maxDim !== 0 && maxDim < 16) || maxDim > 10000) return { error: 'Max dimension must be 0 or 16..10000.' };
    if (!Number.isSafeInteger(qual) || qual < 10 || qual > 100) return { error: 'Quality must be 10..100.' };
    return { settings: { preset: 'custom', options: { maxDimension: maxDim, quality: qual, format: s.format } } };
  }
  if (op === 'watermark') {
    const parsed = parsePageNumbers(s.pagesText);
    if (parsed.error) return { error: parsed.error };
    if (s.kind === 'text' && !s.text.trim()) return { error: 'Watermark text is required.' };
    if (s.kind === 'image' && !s.assetId) return { error: 'Choose a PNG or JPEG watermark image.' };
    const out = { kind: s.kind, position: s.position, size: Number(s.size) || 60, rotation: Number(s.rotation) || 0, opacity: Number(s.opacity) ?? 30, repeat: Boolean(s.repeat) };
    if (s.kind === 'text') Object.assign(out, { text: s.text, fontFamily: s.fontFamily, color: s.color });
    else Object.assign(out, { assetId: s.assetId, mime: s.mime, orientation: s.orientation || 1 });
    if (s.position === 'Custom') Object.assign(out, { customX: Number(s.customX) || 50, customY: Number(s.customY) || 50 });
    if (parsed.pages) out.pages = parsed.pages;
    return { settings: out };
  }
  if (op === 'pageFurniture') {
    const parsed = parsePageNumbers(s.pagesText);
    if (parsed.error) return { error: parsed.error };
    if (!s.left.trim() && !s.center.trim() && !s.right.trim()) return { error: 'Enter text in at least one header/footer slot.' };
    const out = { where: s.where, slots: { left: s.left, center: s.center, right: s.right }, marginX: Number(s.marginX) || 0, marginY: Number(s.marginY) || 0, fontFamily: s.fontFamily, fontStyle: s.fontStyle, fontSize: Number(s.fontSize) || 10, color: s.color, numberFormat: s.numberFormat, startNumber: Number(s.startNumber) || 1, prefix: s.prefix, suffix: s.suffix, excludeFirstPage: Boolean(s.excludeFirstPage) };
    if (parsed.pages) out.pages = parsed.pages;
    return { settings: out };
  }
  if (op === 'saveMetadata') {
    const updates = {};
    for (const k of ['title', 'author', 'subject', 'keywords', 'creationDate', 'modificationDate']) {
      if (s[k].trim()) updates[k] = s[k].trim();
    }
    if (!Object.keys(updates).length) return { error: 'Enter at least one metadata field to update.' };
    return { settings: { updates } };
  }
  if (op === 'rotate') {
    const out = { angle: Number(s.angle) };
    const clean = s.pagesText.replace(/\s+/g, '');
    if (clean) {
      if (!/^[1-9]\d{0,5}(-[1-9]\d{0,5})?(,[1-9]\d{0,5}(-[1-9]\d{0,5})?)*$/.test(clean)
        || !clean.split(',').every((p) => { const [a, b = a] = p.split('-').map(Number); return a <= b; })) {
        return { error: 'Page range must look like "1-3,5".' };
      }
      out.pages = clean;
    }
    return { settings: out };
  }
  if (op === 'protect') {
    if (!s.userPassword) return { error: 'Open password is required.' };
    if (s.userPassword !== s.confirmPassword) return { error: 'Open passwords do not match.' };
    const out = { userPassword: s.userPassword, encryption: s.encryption, allow: { print: s.print, copy: s.copy, edit: s.edit } };
    if (s.currentPassword) out.currentPassword = s.currentPassword;
    if (s.ownerPassword) out.ownerPassword = s.ownerPassword;
    return { settings: out };
  }
  if (op === 'decrypt') {
    if (!s.password) return { error: 'Password is required to unlock PDFs.' };
    return { settings: { password: s.password } };
  }
  return { error: 'Unsupported operation.' };
}

function renderOpSettings(host, op, s, locked, onSync, onPickImage) {
  const row = (label, ctrl, half = false) => h('label', { class: `field${half ? ' field--half' : ''}` }, h('span', { class: 'field__label' }, label), ctrl);
  const inp = (val, type, set, extra = {}) => h('input', { class: 'input', type, value: val, disabled: locked, ...extra, oninput: (e) => { set(type === 'number' ? e.target.valueAsNumber : e.target.value); onSync(); } });
  const sel = (opts, val, set) => h('select', { class: 'input', disabled: locked, onchange: (e) => { set(e.target.value); onSync(); } }, opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(val) }, t)));
  const chk = (label, val, set) => h('label', { class: 'chk field' }, h('input', { type: 'checkbox', checked: val, disabled: locked, onchange: (e) => { set(e.target.checked); onSync(); } }), h('span', {}, label));

  const nodes = [];
  if (op === 'compress') {
    nodes.push(row('Compression Preset', sel([['light', 'Light'], ['balanced', 'Balanced'], ['strong', 'Strong'], ['custom', 'Custom']], s.preset, (v) => { s.preset = v; renderOpSettings(host, op, s, locked, onSync, onPickImage); })));
    if (s.preset === 'custom') {
      nodes.push(
        row('Object Streams', sel([['preserve', 'Preserve'], ['generate', 'Generate'], ['disable', 'Disable']], s.objectStreams, (v) => { s.objectStreams = v; }), true),
        chk('Compress streams', s.compressStreams, (v) => { s.compressStreams = v; }),
        chk('Recompress Flate streams', s.recompressFlate, (v) => { s.recompressFlate = v; }),
        chk('Optimize images (qpdf)', s.optimizeImages, (v) => { s.optimizeImages = v; }),
        chk('Linearize (fast web view)', s.linearize, (v) => { s.linearize = v; }),
      );
    }
  } else if (op === 'optimizeImages') {
    nodes.push(row('Optimization Preset', sel([['balanced', 'Balanced (2048px, Q82)'], ['strong', 'Strong (1280px, Q65)'], ['custom', 'Custom']], s.preset, (v) => { s.preset = v; renderOpSettings(host, op, s, locked, onSync, onPickImage); })));
    if (s.preset === 'custom') {
      nodes.push(
        row('Max Dimension (px, 0 = off)', inp(s.maxDimension, 'number', (v) => { s.maxDimension = v; }, { min: 0, max: 10000 }), true),
        row('Quality (10-100)', inp(s.quality, 'number', (v) => { s.quality = v; }, { min: 10, max: 100 }), true),
        row('Output Format', sel([['preserve', 'Preserve'], ['jpeg', 'JPEG'], ['png', 'PNG']], s.format, (v) => { s.format = v; })),
      );
    }
  } else if (op === 'watermark') {
    nodes.push(row('Watermark Type', sel([['text', 'Text'], ['image', 'Image (PNG/JPEG)']], s.kind, (v) => { s.kind = v; renderOpSettings(host, op, s, locked, onSync, onPickImage); }), true));
    nodes.push(row('Position', sel(['Center', 'Top left', 'Top center', 'Top right', 'Bottom left', 'Bottom center', 'Bottom right', 'Custom'].map((p) => [p, p]), s.position, (v) => { s.position = v; renderOpSettings(host, op, s, locked, onSync, onPickImage); }), true));
    if (s.kind === 'text') {
      nodes.push(row('Watermark Text', inp(s.text, 'text', (v) => { s.text = v; })));
      nodes.push(row('Font', sel(FONT_FAMILIES.map((f) => [f, f]), s.fontFamily, (v) => { s.fontFamily = v; }), true));
      nodes.push(row('Color', colorSwatch({ value: s.color, label: 'Watermark color', auto: '#26211d', disabled: locked, onChange: (v) => { s.color = v; onSync(); } }), true));
    } else {
      const hasOpen = docs.get().items.some((d) => !d.sample);
      nodes.push(h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Watermark Image'),
        h('div', { class: 'file' }, h('button', { class: 'btn', type: 'button', disabled: locked || !hasOpen, onclick: onPickImage }, 'Choose Image…'),
          h('span', { class: 'file__name' }, s.assetId ? `Selected (${s.mime})` : (hasOpen ? 'No image selected' : 'Open a PDF first to pick an image')))));
    }
    if (s.position === 'Custom') {
      nodes.push(row('Custom X (%)', inp(s.customX, 'number', (v) => { s.customX = v; }, { min: 0, max: 100 }), true));
      nodes.push(row('Custom Y (%)', inp(s.customY, 'number', (v) => { s.customY = v; }, { min: 0, max: 100 }), true));
    }
    nodes.push(
      row('Size (%)', inp(s.size, 'number', (v) => { s.size = v; }, { min: 1, max: 200 }), true),
      row('Rotation (°)', inp(s.rotation, 'number', (v) => { s.rotation = v; }, { min: -180, max: 180 }), true),
      row('Opacity (%)', inp(s.opacity, 'number', (v) => { s.opacity = v; }, { min: 0, max: 100 }), true),
      row('Pages (optional)', inp(s.pagesText, 'text', (v) => { s.pagesText = v; }, { placeholder: 'All pages, or 1-3, 5' }), true),
      chk('Tile / repeat across page', s.repeat, (v) => { s.repeat = v; }),
    );
  } else if (op === 'pageFurniture') {
    nodes.push(
      row('Placement', sel([['header', 'Header'], ['footer', 'Footer']], s.where, (v) => { s.where = v; }), true),
      row('Number Format', sel([['1', '1, 2, 3'], ['i', 'i, ii, iii'], ['I', 'I, II, III'], ['a', 'a, b, c']], s.numberFormat, (v) => { s.numberFormat = v; }), true),
      row('Left Slot', inp(s.left, 'text', (v) => { s.left = v; }, { placeholder: 'Optional' })),
      row('Center Slot', inp(s.center, 'text', (v) => { s.center = v; }, { placeholder: 'e.g. Page {page} of {pages}' })),
      row('Right Slot', inp(s.right, 'text', (v) => { s.right = v; }, { placeholder: 'Optional ({date})' })),
      row('Start Number', inp(s.startNumber, 'number', (v) => { s.startNumber = v; }, { min: 0, max: 100000 }), true),
      row('Pages (optional)', inp(s.pagesText, 'text', (v) => { s.pagesText = v; }, { placeholder: 'All pages' }), true),
      chk('Exclude first page', s.excludeFirstPage, (v) => { s.excludeFirstPage = v; }),
    );
  } else if (op === 'saveMetadata') {
    nodes.push(
      row('Title', inp(s.title, 'text', (v) => { s.title = v; }), true),
      row('Author', inp(s.author, 'text', (v) => { s.author = v; }), true),
      row('Subject', inp(s.subject, 'text', (v) => { s.subject = v; }), true),
      row('Keywords', inp(s.keywords, 'text', (v) => { s.keywords = v; }), true),
      row('Creation Date', inp(s.creationDate, 'text', (v) => { s.creationDate = v; }, { placeholder: 'YYYY-MM-DD' }), true),
      row('Modification Date', inp(s.modificationDate, 'text', (v) => { s.modificationDate = v; }, { placeholder: 'YYYY-MM-DD' }), true),
    );
  } else if (op === 'rotate') {
    nodes.push(
      row('Angle', sel([['90', '90° clockwise'], ['180', '180°'], ['270', '90° counterclockwise']], s.angle, (v) => { s.angle = Number(v); }), true),
      row('Pages (optional)', inp(s.pagesText, 'text', (v) => { s.pagesText = v; }, { placeholder: 'All pages, or 1-3,5' }), true),
    );
  } else if (op === 'protect') {
    nodes.push(
      row('Open Password', inp(s.userPassword, 'password', (v) => { s.userPassword = v; }), true),
      row('Confirm Password', inp(s.confirmPassword, 'password', (v) => { s.confirmPassword = v; }), true),
      row('Permissions Password (optional)', inp(s.ownerPassword, 'password', (v) => { s.ownerPassword = v; }), true),
      row('Current Password (if encrypted)', inp(s.currentPassword, 'password', (v) => { s.currentPassword = v; }), true),
      row('Encryption', sel([['aes-256', 'AES-256'], ['aes-128', 'AES-128']], s.encryption, (v) => { s.encryption = v; })),
      chk('Allow printing', s.print, (v) => { s.print = v; }),
      chk('Allow copying text', s.copy, (v) => { s.copy = v; }),
      chk('Allow editing & annotating', s.edit, (v) => { s.edit = v; }),
    );
  } else if (op === 'decrypt') {
    nodes.push(row('Current Password', inp(s.password, 'password', (v) => { s.password = v; })));
  }
  host.replaceChildren(...nodes);
}

// Persistent state survives switching Backstage tabs or closing/reopening Backstage.
const state = {
  inputs: [],
  op: 'compress',
  settingsByOp: { compress: defaultSettings('compress') },
  outDirId: null,
  outDirLabel: '',
  outputSuffix: 'compressed',
  suffixTouched: false,
  concurrency: 1,
  batchId: null,
  batchStatus: null,
  items: [],
  summary: { total: 0, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
};

let unsubEvents = null;
let mountedSync = null;

function ensureEventSubscription() {
  if (unsubEvents) return;
  unsubEvents = batch.onEvent((ev) => {
    if (ev.batchId !== state.batchId) return;
    state.summary = ev.summary;
    if (ev.type === 'item') {
      const idx = state.items.findIndex((i) => i.itemId === ev.item.itemId);
      if (idx >= 0) state.items[idx] = ev.item;
    } else if (ev.type === 'summary') {
      state.batchStatus = ev.status;
      status(`Batch ${ev.status}: ${ev.summary.succeeded} succeeded, ${ev.summary.failed} failed`);
    }
    mountedSync?.();
  });
}

const getSettings = () => (state.settingsByOp[state.op] ??= defaultSettings(state.op));

const addUniqueInputs = (list) => {
  const seen = new Set(state.inputs.map((i) => i.id));
  for (const item of list) {
    if (!seen.has(item.id) && state.inputs.length < 100) {
      seen.add(item.id);
      state.inputs.push(item);
    }
  }
};

export function mountBatchPane(host) {
  const sync = () => {
    const isRunning = state.batchStatus === 'running';
    const hasBatch = Boolean(state.batchId);
    const locked = hasBatch;
    const built = buildPayloadSettings(state.op, getSettings());
    const validSuffix = state.outputSuffix.trim().length > 0 && !/[\\/\u0000-\u001f\u007f<>:"|?*]/.test(state.outputSuffix.trim());
    view.setError(built.error && state.inputs.length ? built.error : (!validSuffix ? 'Enter a valid filename suffix.' : ''));
    view.renderInputs(state.inputs, locked);
    view.renderQueue(state.items, state.summary, (itemId) => {
      if (state.batchId) batch.cancelItem(state.batchId, itemId).catch(() => {});
    });
    view.setNamingPreview(state.inputs[0]?.name, state.outputSuffix);
    view.setControlsState({
      locked, canStart: state.inputs.length > 0 && !built.error && validSuffix,
      isRunning, hasBatch, hasOutput: hasBatch,
    });
  };

  const renderSettings = () => renderOpSettings(view.settingsHost, state.op, getSettings(), Boolean(state.batchId), sync, async () => {
    const doc = activeDoc() ?? docs.get().items.find((d) => !d.sample);
    if (!doc) return;
    try {
      const res = await overlays.pickImage(doc.id);
      if (!res.canceled) {
        Object.assign(getSettings(), { assetId: res.assetId, mime: res.mime, orientation: res.orientation });
        renderSettings();
        sync();
      }
    } catch (err) { view.setError(detail(err)); }
  });

  const view = createBatchView({
    onPickFiles: async () => {
      try {
        const res = await batch.pickInputs();
        if (res.canceled) return;
        addUniqueInputs(res.items ?? []);
        view.setSkipped(res.skipped);
        sync();
      } catch (err) { view.setError(detail(err)); }
    },
    onAddOpen: () => {
      const openDocs = docs.get().items.filter((d) => !d.sample);
      addUniqueInputs(openDocs.map((d) => ({ id: d.id, name: d.name, size: d.size })));
      view.setSkipped([]);
      sync();
    },
    onDropFiles: async (files) => {
      try {
        const res = await batch.addDroppedFiles(files);
        addUniqueInputs(res.items ?? []);
        view.setSkipped(res.skipped);
        sync();
      } catch (err) { view.setError(detail(err)); }
    },
    onClearInputs: () => { state.inputs = []; view.setSkipped([]); sync(); },
    onRemoveInput: (id) => { state.inputs = state.inputs.filter((i) => i.id !== id); sync(); },
    onOpChange: (op) => {
      state.op = op;
      if (!state.suffixTouched) {
        state.outputSuffix = BATCH_OPS.find((o) => o.id === op)?.suffix ?? 'processed';
        view.suffixInput.value = state.outputSuffix;
      }
      renderSettings();
      sync();
    },
    onPickFolder: async () => {
      try {
        const res = await batch.pickOutputDir();
        if (res.canceled) return;
        state.outDirId = res.outDirId;
        state.outDirLabel = res.label;
        view.setFolderLabel(res.label);
      } catch (err) { view.setError(detail(err)); }
    },
    onSuffixChange: (val) => { state.suffixTouched = true; state.outputSuffix = val; sync(); },
    onConcurrencyChange: (n) => { state.concurrency = n; },
    onStart: async () => {
      const built = buildPayloadSettings(state.op, getSettings());
      if (built.error) { view.setError(built.error); return; }
      try {
        ensureEventSubscription();
        const res = await batch.start(
          state.op,
          state.inputs.map((i) => ({ id: i.id })),
          built.settings,
          { concurrency: state.concurrency, outputSuffix: state.outputSuffix.trim(), ...(state.outDirId && { outDirId: state.outDirId }) },
        );
        if (res.canceled) return;
        state.batchId = res.batchId;
        state.batchStatus = 'running';
        state.items = res.items;
        state.summary = res.summary;
        renderSettings();
        sync();
      } catch (err) { view.setError(detail(err)); }
    },
    onCancelAll: () => { if (state.batchId) batch.cancel(state.batchId).catch(() => {}); },
    onRevealOutput: () => { if (state.batchId) batch.revealOutput(state.batchId).catch((err) => view.setError(detail(err))); },
    onReset: () => {
      state.batchId = null;
      state.batchStatus = null;
      state.items = [];
      state.summary = { total: 0, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
      renderSettings();
      sync();
    },
  });

  view.opSelect.value = state.op;
  view.suffixInput.value = state.outputSuffix;
  view.concurrencySelect.value = String(state.concurrency);
  view.setFolderLabel(state.outDirLabel);
  renderSettings();
  sync();
  mountedSync = sync;
  host.replaceChildren(view.root);
  return () => { if (mountedSync === sync) mountedSync = null; };
}

/** Routes Batch callers into the Backstage Batch Operations pane. */
export function openBatchDialog(preset = {}) {
  if (!state.batchId && BATCH_OPS.some((o) => o.id === preset.op)) {
    state.op = preset.op;
    if (!state.suffixTouched) state.outputSuffix = BATCH_OPS.find((o) => o.id === preset.op).suffix;
  }
  bus.emit('backstage:open', 'batch');
}
