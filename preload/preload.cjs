'use strict';
// Sandboxed preloads cannot import project modules, so the channel lists live here and in main/ipc.js.
// Document and job channels (shared/contracts.js) are reachable only through the named methods below,
// never through the generic invoke(). Main validates every payload; this file only fixes the channel.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE = ['app:info', 'app:legal', 'window:minimize', 'window:toggleMaximize', 'window:close', 'window:isMaximized', 'window:toggleFullscreen', 'window:isFullscreen', 'window:setTheme'];
const EVENTS = ['window:maximizedChanged', 'window:fullscreenChanged'];

const invoke = (channel, payload) => (INVOKE.includes(channel)
  ? ipcRenderer.invoke(channel, payload)
  : Promise.reject(new Error(`IPC channel not allowed: ${String(channel)}`)));

const on = (channel, listener) => {
  if (!EVENTS.includes(channel)) throw new Error(`IPC event not allowed: ${String(channel)}`);
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
};

const documents = Object.freeze({
  open: () => ipcRenderer.invoke('document:open', {}),
  info: (payload) => ipcRenderer.invoke('document:info', payload),
  readRange: (payload) => ipcRenderer.invoke('document:readRange', payload),
  save: (payload) => ipcRenderer.invoke('document:save', payload),
  saveAttachment: (payload) => ipcRenderer.invoke('document:saveAttachment', payload),
  saveText: (payload) => ipcRenderer.invoke('document:saveText', payload),
  close: (payload) => ipcRenderer.invoke('document:close', payload),
  sessionSave: (payload) => ipcRenderer.invoke('document:sessionSave', payload),
  restore: (payload) => ipcRenderer.invoke('document:restore', payload),
  reveal: (payload) => ipcRenderer.invoke('document:reveal', payload),
  rename: (payload) => ipcRenderer.invoke('document:rename', payload),
  recent: (payload) => ipcRenderer.invoke('document:recent', payload),
  exportAnnotated: (payload) => ipcRenderer.invoke('document:exportAnnotated', payload),
  exportOverlays: (payload) => ipcRenderer.invoke('document:exportOverlays', payload),
  watermark: (payload) => ipcRenderer.invoke('document:watermark', payload),
  pageFurniture: (payload) => ipcRenderer.invoke('document:pageFurniture', payload),
  pageOperation: (payload) => ipcRenderer.invoke('document:pageOperation', payload),
  merge: (payload) => ipcRenderer.invoke('document:merge', payload),
  split: (payload) => ipcRenderer.invoke('document:split', payload),
  extract: (payload) => ipcRenderer.invoke('document:extract', payload),
  saveMetadata: (payload) => ipcRenderer.invoke('document:saveMetadata', payload),
  saveForm: (payload) => ipcRenderer.invoke('document:saveForm', payload),
  protect: (payload) => ipcRenderer.invoke('document:protect', payload),
  decrypt: (payload) => ipcRenderer.invoke('document:decrypt', payload),
  compress: (payload) => ipcRenderer.invoke('document:compress', payload),
  inspectImages: (payload) => ipcRenderer.invoke('document:inspectImages', payload),
  optimizeImages: (payload) => ipcRenderer.invoke('document:optimizeImages', payload),
  printers: () => ipcRenderer.invoke('document:printers', {}),
  print: (payload) => ipcRenderer.invoke('document:print', payload),
  pickExportDir: (payload) => ipcRenderer.invoke('document:pickExportDir', payload),
  saveExportedImage: (payload) => ipcRenderer.invoke('document:saveExportedImage', payload),
});

const annotations = Object.freeze({
  load: (payload) => ipcRenderer.invoke('annotations:load', payload),
  save: (payload) => ipcRenderer.invoke('annotations:save', payload),
  flushed: (payload) => ipcRenderer.invoke('annotations:flushed', payload),
  // Main asks for a flush before it closes the window; the listener gets no payload. Returns an unsubscribe function.
  onFlushRequest: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    const wrapped = () => listener();
    ipcRenderer.on('annotations:flush', wrapped);
    return () => ipcRenderer.removeListener('annotations:flush', wrapped);
  },
});

// Resolves to an unsubscribe function. The listener is attached before main is told, so no event is missed
// once the subscription exists. Terminal events (result/error) end the subscription on the main side.
const subscribeJob = async (jobId, listener) => {
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  const wrapped = (_event, payload) => { if (payload && payload.jobId === jobId) listener(payload); };
  ipcRenderer.on('job:event', wrapped);
  try {
    await ipcRenderer.invoke('job:subscribe', { jobId });
  } catch (err) {
    ipcRenderer.removeListener('job:event', wrapped);
    throw err;
  }
  let active = true;
  return () => {
    if (!active) return Promise.resolve();
    active = false;
    ipcRenderer.removeListener('job:event', wrapped);
    return ipcRenderer.invoke('job:unsubscribe', { jobId });
  };
};
const jobs = Object.freeze({
  subscribe: subscribeJob,
  cancel: (payload) => ipcRenderer.invoke('job:cancel', payload),
});

const batch = Object.freeze({
  pickInputs: () => ipcRenderer.invoke('batch:pickInputs', {}),
  addDroppedFiles: (files) => {
    const paths = Array.from(files ?? [])
      .map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } })
      .filter((p) => typeof p === 'string' && p.length > 0);
    if (!paths.length) return Promise.resolve({ items: [], skipped: [] });
    return ipcRenderer.invoke('batch:addInputs', { paths });
  },
  pickOutputDir: () => ipcRenderer.invoke('batch:pickOutputDir', {}),
  start: (payload) => ipcRenderer.invoke('batch:start', payload),
  cancel: (payload) => ipcRenderer.invoke('batch:cancel', payload),
  cancelItem: (payload) => ipcRenderer.invoke('batch:cancelItem', payload),
  status: (payload) => ipcRenderer.invoke('batch:status', payload),
  revealOutput: (payload) => ipcRenderer.invoke('batch:revealOutput', payload),
  onEvent: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on('batch:event', wrapped);
    return () => ipcRenderer.removeListener('batch:event', wrapped);
  },
});

const overlays = Object.freeze({
  load: (payload) => ipcRenderer.invoke('overlays:load', payload),
  save: (payload) => ipcRenderer.invoke('overlays:save', payload),
  pickImage: (payload) => ipcRenderer.invoke('overlays:pickImage', payload),
  readImage: (payload) => ipcRenderer.invoke('overlays:readImage', payload),
  saveImageBytes: (payload) => ipcRenderer.invoke('overlays:saveImageBytes', payload),
});

const signatures = Object.freeze({
  list: () => ipcRenderer.invoke('signatures:list', {}),
  save: (payload) => ipcRenderer.invoke('signatures:save', payload),
  read: (payload) => ipcRenderer.invoke('signatures:read', payload),
  delete: (payload) => ipcRenderer.invoke('signatures:delete', payload),
});

const compare = Object.freeze({
  text: (payload) => ipcRenderer.invoke('compare:text', payload),
  visual: (payload) => ipcRenderer.invoke('compare:visual', payload),
  cancel: (payload) => ipcRenderer.invoke('compare:cancel', payload),
});

const research = Object.freeze({
  load: (payload) => ipcRenderer.invoke('research:load', payload),
  save: (payload) => ipcRenderer.invoke('research:save', payload),
});

const dev = process.argv.includes('--dev');

contextBridge.exposeInMainWorld('opal', Object.freeze({ platform: process.platform, dev, invoke, on, documents, annotations, research, overlays, signatures, compare, jobs, batch }));
