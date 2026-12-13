// Validated IPC surface. Every channel is listed here and mirrored in preload/preload.cjs.
// Channel names, limits and payload validators live in shared/contracts.js.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { WINDOW_BACKGROUND } from '../shared/constants.js';
import { CHANNELS, ContractError, ERROR_CODES, EVENTS, LIMITS, validateBatchEvent, validateJobEvent, validators } from '../shared/contracts.js';
import { createBatchOperationRegistry } from './services/batch-operation-registry.js';
import { createBatchQueue } from './services/batch-queue.js';
import { createDocumentRegistry } from './services/document-registry.js';
import { createAnnotationStore, loadKeyAliases } from './services/annotation-store.js';
import { createResearchStore } from './services/research-store.js';
import { createOverlayStore } from './services/overlay-store.js';
import { createSignatureStore } from './services/signature-store.js';
import { createFileService } from './services/file-service.js';
import { createMergeService } from './services/merge-service.js';
import { createMetadataService } from './services/metadata-service.js';
import { createFormService } from './services/form-service.js';
import { createSecurityService } from './services/security-service.js';
import { createCompressionService } from './services/compression-service.js';
import { createComparisonService } from './services/comparison-service.js';
import { createImageOptimizationService } from './services/image-optimization-service.js';
import { createPageOperationService } from './services/page-operation-service.js';
import { createPdfExportService } from './services/pdf-export-service.js';
import { createOverlayExportService } from './services/overlay-export-service.js';
import { createPageFurnitureService } from './services/page-furniture-service.js';
import { createWatermarkService } from './services/watermark-service.js';
import { createPrintService } from './services/print-service.js';
import { createSplitService } from './services/split-service.js';
import { createPdfcpuService } from './services/pdfcpu-service.js';
import { createProcessRunner } from './services/process-runner.js';
import { createQpdfService } from './services/qpdf-service.js';
import { appVersions, getMainWindow } from './window.js';

const winOf = (event) => BrowserWindow.fromWebContents(event.sender);

// Only the top-level frame of the main window may call in. security.js blocks navigation, popups and
// webviews, and the CSP forbids frames, so that frame only ever holds our own renderer page.
function assertTrustedSender(event) {
  const win = getMainWindow();
  const frame = event.senderFrame;
  if (!win || win.isDestroyed() || event.sender !== win.webContents || !frame || frame !== event.sender.mainFrame || !frame.url.startsWith('file:')) {
    throw new ContractError(ERROR_CODES.FORBIDDEN, 'untrusted sender');
  }
}
const trusted = (fn) => (event, ...args) => { assertTrustedSender(event); return fn(event, ...args); };

// Channels with a validator accept exactly one payload object and hand the handler a sanitised copy.
function handle(channel, fn) {
  const validate = validators[channel];
  ipcMain.handle(channel, trusted((event, ...args) => {
    if (args.length !== 1) throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, 'expected exactly one payload argument');
    return fn(event, validate(args[0]));
  }));
}

// Document channels delegate to services keyed by channel name: services[channel](payload, { win, sender }).
// `sender` (the calling WebContents) owns any handle the service issues. Defaults to the file service;
// a channel without a service rejects with NOT_IMPLEMENTED.
const DOCUMENT_CHANNELS = [CHANNELS.documentOpen, CHANNELS.documentInfo, CHANNELS.documentReadRange, CHANNELS.documentSave, CHANNELS.documentSaveAttachment, CHANNELS.documentSaveText, CHANNELS.documentClose,
  CHANNELS.documentSessionSave, CHANNELS.documentRestore, CHANNELS.documentReveal, CHANNELS.documentRename, CHANNELS.documentRecent,
  CHANNELS.annotationsLoad, CHANNELS.annotationsSave, CHANNELS.documentExportAnnotated,
  CHANNELS.researchLoad, CHANNELS.researchSave,
  CHANNELS.overlaysLoad, CHANNELS.overlaysSave, CHANNELS.overlaysPickImage, CHANNELS.overlaysReadImage, CHANNELS.overlaysSaveImageBytes, CHANNELS.documentExportOverlays, CHANNELS.documentWatermark, CHANNELS.documentPageFurniture,
  CHANNELS.signaturesList, CHANNELS.signaturesSave, CHANNELS.signaturesRead, CHANNELS.signaturesDelete,
  CHANNELS.documentPageOperation, CHANNELS.documentMerge, CHANNELS.documentSplit, CHANNELS.documentExtract, CHANNELS.documentSaveMetadata, CHANNELS.documentSaveForm, CHANNELS.documentProtect, CHANNELS.documentDecrypt, CHANNELS.documentCompress, CHANNELS.documentInspectImages, CHANNELS.documentOptimizeImages, CHANNELS.documentPrinters, CHANNELS.documentPrint, CHANNELS.documentPickExportDir, CHANNELS.documentSaveExportedImage,
  CHANNELS.batchPickInputs, CHANNELS.batchAddInputs, CHANNELS.batchPickOutputDir, CHANNELS.batchStart, CHANNELS.batchCancel, CHANNELS.batchCancelItem, CHANNELS.batchStatus, CHANNELS.batchRevealOutput,
  CHANNELS.compareText, CHANNELS.compareVisual, CHANNELS.compareCancel];

// WebContents -> Set of jobIds it listens to. Entries go away on terminal events, unsubscribe or destroy.
const jobSubs = new Map();

function subscribeJob(contents, jobId) {
  let ids = jobSubs.get(contents);
  if (!ids) {
    ids = new Set();
    jobSubs.set(contents, ids);
    contents.once('destroyed', () => jobSubs.delete(contents));
  }
  if (!ids.has(jobId) && ids.size >= LIMITS.MAX_JOB_SUBSCRIPTIONS) {
    throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'too many job subscriptions');
  }
  ids.add(jobId);
}

// Terminal events of the most recent jobs. The renderer learns a jobId only after the start call returns, so a
// fast job can finish before it subscribes; subscribeJob replays the terminal event in that case.
const MAX_FINISHED_JOBS = 64;
const finished = new Map();

const jobProgressListeners = new Map(); // jobId -> listener (used by main-side batch queue)
function subscribeJobProgress(jobId, listener) {
  jobProgressListeners.set(jobId, listener);
  return () => { if (jobProgressListeners.get(jobId) === listener) jobProgressListeners.delete(jobId); };
}

// For main-side code that runs jobs. Throws on a malformed event; only subscribed renderers receive it.
export function publishJobEvent(event) {
  const e = validateJobEvent(event);
  if (e.type !== 'progress') {
    finished.set(e.jobId, e);
    if (finished.size > MAX_FINISHED_JOBS) finished.delete(finished.keys().next().value);
    jobProgressListeners.delete(e.jobId);
  } else {
    try { jobProgressListeners.get(e.jobId)?.(e); } catch { /* listener failure must not break job */ }
  }
  for (const [contents, ids] of jobSubs) {
    if (!ids.has(e.jobId)) continue;
    if (!contents.isDestroyed()) contents.send(EVENTS.jobEvent, e);
    if (e.type !== 'progress') ids.delete(e.jobId);
  }
}

// Main-side job dispatch. The runner's events go through publishJobEvent to subscribed renderers. No IPC channel
// starts a job yet, so the renderer cannot run anything; later features call these from their own main-side handlers.
const runner = createProcessRunner({ onEvent: publishJobEvent });
export const tools = Object.freeze({ qpdf: createQpdfService(runner), pdfcpu: createPdfcpuService(runner) });

const activeJobs = new Map();
function registerJob(ownerId, job) {
  activeJobs.set(job.jobId, { ownerId, cancel: job.cancel });
  job.done.finally(() => activeJobs.delete(job.jobId));
}

// The registry owns handles and paths; its session file lives in userData and is main-only. The annotation store shares
// the registry so a sidecar is only reachable through a handle this window opened.
function defaultServices() {
  const userData = app.getPath('userData');
  const assetsDir = path.join(userData, 'overlays', 'assets');
  loadKeyAliases(path.join(userData, 'document-keys.json'));
  const registry = createDocumentRegistry({ sessionFile: path.join(userData, 'session.json'), recentFile: path.join(userData, 'recent.json') });
  const operationRegistry = createBatchOperationRegistry({ qpdf: tools.qpdf, runner, assetsDir, subscribeJobProgress });
  const batchQueue = createBatchQueue({
    registry,
    operationRegistry,
    sendEvent: (contents, event) => {
      if (!contents.isDestroyed()) contents.send(EVENTS.batchEvent, validateBatchEvent(event));
    },
  });
  app.on('before-quit', () => { batchQueue.cancelAll(); });
  return { ...createFileService({ registry }), ...createAnnotationStore({ registry, dir: path.join(userData, 'annotations') }), ...createResearchStore({ registry, dir: path.join(userData, 'research') }), ...createOverlayStore({ registry, dir: path.join(userData, 'overlays') }), ...createSignatureStore({ dir: path.join(userData, 'signatures') }), ...createPdfExportService({ registry }), ...createOverlayExportService({ registry, assetsDir }), ...createWatermarkService({ registry, assetsDir }), ...createPageFurnitureService({ registry }), ...createPageOperationService({ registry }), ...createMergeService({ registry }), ...createSplitService({ registry, qpdf: tools.qpdf, registerJob }), ...createMetadataService({ registry }), ...createFormService({ registry }), ...createSecurityService({ registry, qpdf: tools.qpdf }), ...createCompressionService({ registry, qpdf: tools.qpdf, registerJob }), ...createImageOptimizationService({ registry, pdfcpu: tools.pdfcpu, runner, registerJob }), ...createPrintService({ registry }), ...createComparisonService(), ...batchQueue.handlers };
}

// Window close: ask the renderer to flush annotation autosave first and wait at most FLUSH_WAIT_MS (a hung renderer cannot block
// quit). Some documents failing to save asks the user; a timeout or crashed renderer just closes (the last good sidecar is intact).
const FLUSH_WAIT_MS = 4000; // the renderer's own bounded flush is shorter (annotation-autosave.js FLUSH_TIMEOUT_MS)
const flushAcks = new Map(); // WebContents id -> resolve(failedCount)
const flushed = new WeakSet(); // windows whose flush is done, so the re-issued close goes through
const flushing = new WeakSet();
let quitting = false;
app.on('before-quit', () => { quitting = true; });

export function flushBeforeClose(event, win) {
  const wc = win.webContents;
  if (flushed.has(win) || wc.isDestroyed() || wc.isCrashed() || wc.isLoading()) return;
  event.preventDefault();
  if (flushing.has(win)) return;
  flushing.add(win);
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(-1), FLUSH_WAIT_MS);
    flushAcks.set(wc.id, (failed) => { clearTimeout(timer); resolve(failed); });
    wc.send(EVENTS.annotationsFlush);
  });
  done.then(async (failed) => {
    flushAcks.delete(wc.id);
    flushing.delete(win);
    if (win.isDestroyed()) return;
    if (failed < 0) console.warn('[annotations] renderer did not confirm the flush; closing');
    if (failed > 0) {
      const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Keep open', 'Close anyway'], defaultId: 0, cancelId: 0, message: 'Some annotations could not be saved.',
        detail: `${failed} document${failed === 1 ? '' : 's'} could not be written to disk. Closing now loses the latest annotation changes in ${failed === 1 ? 'it' : 'them'}; earlier saved annotations are kept.` });
      if (response === 0) { quitting = false; return; }
    }
    flushed.add(win);
    win.close();
    if (quitting) app.quit(); // Cmd+Q / app.quit(): the cancelled close stopped the quit, so repeat it
  });
}

export function registerIpc({ services = defaultServices() } = {}) {
  for (const channel of Object.keys(services)) {
    if (!DOCUMENT_CHANNELS.includes(channel)) throw new Error(`Unknown IPC service: ${channel}`);
  }

  const LEGAL_FILES = { license: 'LICENSE.txt', notices: 'THIRD_PARTY_NOTICES.md', notice: 'NOTICE' };
  const LEGAL_TITLES = { license: 'License', notices: 'Third-Party Notices', notice: 'Notice' };
  ipcMain.handle('app:info', trusted(() => appVersions()));
  ipcMain.handle('app:legal', trusted(async (_e, payload) => {
    const file = LEGAL_FILES[payload?.kind];
    if (!file) throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, 'unknown legal document');
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'legal', file), path.join(app.getAppPath(), file)]
      : [path.join(app.getAppPath(), file)];
    let text = null;
    for (const p of candidates) {
      try { text = await readFile(p, 'utf8'); break; } catch { /* try next candidate */ }
    }
    if (text === null) throw new ContractError(ERROR_CODES.NOT_FOUND, `legal document unavailable: ${file}`);
    return { title: LEGAL_TITLES[payload.kind], text, format: file.endsWith('.md') ? 'markdown' : 'text' };
  }));

  ipcMain.handle('window:minimize', trusted((e) => { winOf(e)?.minimize(); }));
  ipcMain.handle('window:toggleMaximize', trusted((e) => {
    const win = winOf(e);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  }));
  ipcMain.handle('window:close', trusted((e) => { winOf(e)?.close(); }));
  ipcMain.handle('window:isMaximized', trusted((e) => Boolean(winOf(e)?.isMaximized())));
  ipcMain.handle('window:toggleFullscreen', trusted((e) => {
    const win = winOf(e);
    if (!win) return false;
    win.setFullScreen(!win.isFullScreen());
    return win.isFullScreen();
  }));
  ipcMain.handle('window:isFullscreen', trusted((e) => Boolean(winOf(e)?.isFullScreen())));

  // Keeps the native window background and system UI in step with the renderer theme.
  ipcMain.handle('window:setTheme', trusted((e, theme) => {
    const mode = theme === 'dark' || theme === 'light' ? theme : 'system';
    nativeTheme.themeSource = mode;
    const dark = mode === 'dark' || (mode === 'system' && nativeTheme.shouldUseDarkColors);
    winOf(e)?.setBackgroundColor(dark ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light);
    return mode;
  }));

  for (const channel of DOCUMENT_CHANNELS) {
    handle(channel, (event, payload) => {
      const service = services[channel];
      if (!service) throw new ContractError(ERROR_CODES.NOT_IMPLEMENTED, `${channel} has no main-side service yet`);
      return service(payload, { win: winOf(event), sender: event.sender });
    });
  }

  handle(CHANNELS.annotationsFlushed, (event, { failed }) => { flushAcks.get(event.sender.id)?.(failed); return { ok: true }; });
  handle(CHANNELS.jobSubscribe, (event, { jobId }) => {
    const late = finished.get(jobId);
    if (late) {
      event.sender.send(EVENTS.jobEvent, late);
      return { subscribed: true };
    }
    subscribeJob(event.sender, jobId);
    return { subscribed: true };
  });
  handle(CHANNELS.jobUnsubscribe, (event, { jobId }) => ({ unsubscribed: Boolean(jobSubs.get(event.sender)?.delete(jobId)) }));
  handle(CHANNELS.jobCancel, (event, { jobId }) => {
    const entry = activeJobs.get(jobId);
    if (!entry || entry.ownerId !== event.sender.id) return { canceled: false };
    entry.cancel();
    return { canceled: true };
  });
}
