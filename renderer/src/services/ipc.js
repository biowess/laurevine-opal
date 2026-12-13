// The only module that touches window.opal. Everything else asks for named operations.
const bridge = window.opal;
if (!bridge) throw new Error('Opal preload bridge is unavailable.');

export const platform = bridge.platform;
export const isDev = Boolean(bridge.dev);

export const appInfo = () => bridge.invoke('app:info');
export const appLegal = (kind) => bridge.invoke('app:legal', { kind });

export const windowControls = {
  minimize: () => bridge.invoke('window:minimize'),
  toggleMaximize: () => bridge.invoke('window:toggleMaximize'),
  close: () => bridge.invoke('window:close'),
  isMaximized: () => bridge.invoke('window:isMaximized'),
  toggleFullscreen: () => bridge.invoke('window:toggleFullscreen'),
  isFullscreen: () => bridge.invoke('window:isFullscreen'),
  setTheme: (mode) => bridge.invoke('window:setTheme', mode),
  onMaximizedChanged: (fn) => bridge.on('window:maximizedChanged', ({ maximized }) => fn(maximized)),
  onFullscreenChanged: (fn) => bridge.on('window:fullscreenChanged', ({ fullscreen }) => fn(fullscreen)),
};

// Document lifecycle. Ids are opaque and issued by main; the renderer never sees or supplies a path.
// Errors reject with a "CODE: detail" message (codes in shared/contracts.js).
export const documents = {
  open: () => bridge.documents.open(),
  info: (id) => bridge.documents.info({ id }),
  readRange: (id, offset, length) => bridge.documents.readRange({ id, offset, length }),
  save: (id, mode, suggestedName) => bridge.documents.save({ id, mode, suggestedName }),
  // Save a copy with the annotation records (sidecar JSON text) embedded as PDF annotations; main picks the destination via a native dialog.
  exportAnnotated: (id, json, suggestedName) => bridge.documents.exportAnnotated({ id, json, suggestedName }),
  // Save a copy with Opal text overlays rendered into page content via @cantoo/pdf-lib.
  exportOverlays: (id, json, suggestedName) => bridge.documents.exportOverlays({ id, json, suggestedName }),
  // Save a copy with a text or image watermark rendered into selected pages via @cantoo/pdf-lib.
  watermark: (id, options, suggestedName) => bridge.documents.watermark({ id, ...options, ...(suggestedName && { suggestedName }) }),
  // Save a copy with headers, footers, or page numbers rendered into selected pages via @cantoo/pdf-lib.
  pageFurniture: (id, options, suggestedName) => bridge.documents.pageFurniture({ id, ...options, ...(suggestedName && { suggestedName }) }),
  // Save a page-edited copy (reorder/delete/duplicate/rotate/insertBlank) through main's save dialog; the original is never written. `spec` is
  // { op, order?, pages?, direction?, side?, size?, suggestedName? } (shared/contracts.js, document:pageOperation), page numbers are source page numbers.
  // Resolves with { canceled: true } or { canceled: false, name, size, pageCount, pageMap, warnings, document }; switch tabs only on success.
  pageOperation: (id, spec) => bridge.documents.pageOperation({ id, ...spec }),
  merge: (sources, suggestedName) => bridge.documents.merge({ sources, ...(suggestedName && { suggestedName }) }),
  split: (id, outputs) => bridge.documents.split({ id, outputs }),
  extract: (id, pages, suggestedName) => bridge.documents.extract({ id, pages, ...(suggestedName && { suggestedName }) }),
  saveMetadata: (id, updates, suggestedName) => bridge.documents.saveMetadata({ id, updates, ...(suggestedName && { suggestedName }) }),
  saveForm: (id, fields, { flatten = false, suggestedName } = {}) => bridge.documents.saveForm({ id, fields, flatten, ...(suggestedName && { suggestedName }) }),
  protect: (id, options) => bridge.documents.protect({ id, ...options }),
  decrypt: (id, password, suggestedName) => bridge.documents.decrypt({ id, password, ...(suggestedName && { suggestedName }) }),
  compress: (id, spec) => bridge.documents.compress({ id, ...spec }),
  inspectImages: (id) => bridge.documents.inspectImages({ id }),
  optimizeImages: (id, spec) => bridge.documents.optimizeImages({ id, ...spec }),
  printers: () => bridge.documents.printers(),
  print: (id, options) => bridge.documents.print({ id, ...options }),
  pickExportDir: (id) => bridge.documents.pickExportDir({ id }),
  saveExportedImage: (id, payload) => bridge.documents.saveExportedImage({ id, ...payload }),
  saveAttachment: (id, name, bytes) => bridge.documents.saveAttachment({ id, name, bytes }),
  // Save UTF-8 text (annotations Markdown) through main's native save dialog; `name` only seeds the dialog.
  saveText: (id, name, text) => bridge.documents.saveText({ id, name, text }),
  close: (id) => bridge.documents.close({ id }),
  // Session restore: main keeps the paths. `ids` are open tabs in order; enabled=false makes main delete its session file.
  sessionSave: (enabled, ids) => bridge.documents.sessionSave({ enabled, ids }),
  restore: (keys) => bridge.documents.restore({ keys }),
  reveal: (id) => bridge.documents.reveal({ id }),
  rename: (id, name) => bridge.documents.rename({ id, name }),
  // Recent list lives in main (it holds the paths); the renderer sees names and opaque keys only.
  recentAdd: (id) => bridge.documents.recent({ op: 'add', id }),
  recentList: () => bridge.documents.recent({ op: 'list' }),
  recentOpen: (key) => bridge.documents.recent({ op: 'open', key }),
  recentClear: () => bridge.documents.recent({ op: 'clear' }),
};

// Annotation sidecars. Main picks the file from the handle's stable key; the renderer sends and receives JSON text only.
// load(id, 'previous') reads the sidecar as it was before the last autosave (recovery). Main asks the renderer to flush before the
// window closes: onFlushRequest(fn) runs fn on that request, and `flushed(failedCount)` is the reply (main waits only a few seconds).
export const annotations = {
  load: (id, source) => bridge.annotations.load({ id, ...(source && { source }) }),
  save: (id, json, backup = false) => bridge.annotations.save({ id, json, backup }),
  onFlushRequest: (fn) => bridge.annotations.onFlushRequest(fn),
  flushed: (failed) => bridge.annotations.flushed({ failed }),
};

export const research = {
  load: (id, source) => bridge.research.load({ id, ...(source && { source }) }),
  save: (id, json, backup = false) => bridge.research.save({ id, json, backup }),
};

export const overlays = {
  load: (id, source) => bridge.overlays.load({ id, ...(source && { source }) }),
  save: (id, json, backup = false) => bridge.overlays.save({ id, json, backup }),
  pickImage: (id) => bridge.overlays.pickImage({ id }),
  readImage: (id, assetId) => bridge.overlays.readImage({ id, assetId }),
  saveImageBytes: (id, bytes) => bridge.overlays.saveImageBytes({ id, bytes }),
};

export const signatures = {
  list: () => bridge.signatures.list(),
  save: (bytes, label = '') => bridge.signatures.save({ bytes, ...(label && { label }) }),
  read: (sigId) => bridge.signatures.read({ sigId }),
  delete: (sigId) => bridge.signatures.delete({ sigId }),
};

export const compare = {
  text: (compareId, oldPages, newPages, options) => bridge.compare.text({ compareId, oldPages, newPages, ...(options && { options }) }),
  visual: (compareId, payload) => bridge.compare.visual({ compareId, ...payload }),
  cancel: (compareId) => bridge.compare.cancel({ compareId }),
};

// subscribe(jobId, fn) resolves to an unsubscribe function; fn receives progress/result/error events.
export const jobs = {
  subscribe: (jobId, fn) => bridge.jobs.subscribe(jobId, fn),
  cancel: (jobId) => bridge.jobs.cancel({ jobId }),
};

export const batch = {
  pickInputs: () => bridge.batch.pickInputs(),
  addDroppedFiles: (files) => bridge.batch.addDroppedFiles(files),
  pickOutputDir: () => bridge.batch.pickOutputDir(),
  start: (op, items, settings, options = {}) => bridge.batch.start({ op, items, settings, ...options }),
  cancel: (batchId) => bridge.batch.cancel({ batchId }),
  cancelItem: (batchId, itemId) => bridge.batch.cancelItem({ batchId, itemId }),
  status: (batchId) => bridge.batch.status({ batchId }),
  revealOutput: (batchId) => bridge.batch.revealOutput({ batchId }),
  onEvent: (fn) => bridge.batch.onEvent(fn),
};
