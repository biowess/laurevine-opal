// PDF.js loading facade: opens a document by its opaque id through the range transport. Page rendering lives in page-renderer.js.
// The Reader calls loadPdf when a real tab is first shown; the one PDFDocumentProxy per id is reused until closePdf.
import { getDocument, GlobalWorkerOptions, PasswordResponses, PDFWorker } from '../../vendor/pdfjs/build/pdf.mjs';
import { bus } from '../core/bus.js';
import { requestPdfPassword } from '../features/documents/password-controller.js';
import { getGpuAcceleration } from '../features/settings/settings-controller.js';
import { documents } from '../services/ipc.js';
import { OpalRangeTransport } from './pdf-range-transport.js';

GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs/build/pdf.worker.mjs', import.meta.url).href; // same origin, under script-src 'self'
// Without rendererSrc PDF.js paints every page on the main thread (images, scaling, drawImage). With it, painting runs in an OffscreenCanvas worker.
// A failed start falls back to main-thread painting on its own, so the file must stay vendored (tests/vendored-integrations.test.js).
GlobalWorkerOptions.rendererSrc = new URL('../../vendor/pdfjs/build/pdf.renderer.mjs', import.meta.url).href;
const INITIAL_BYTES = 64 * 1024;
const MAX_SHARED_WORKERS = 2;
const asset = (dir) => new URL(`../../vendor/pdfjs/${dir}/`, import.meta.url).href; // vendored data folders, trailing slash required
const loads = new Map(); // id -> { promise, transport, task, closed }
const encryptedDocs = new Set();
const workerPool = [];
let nextWorker = 0;

function getSharedWorker() {
  if (workerPool.length < MAX_SHARED_WORKERS) {
    const w = new PDFWorker();
    workerPool.push(w);
    return w;
  }
  const idx = nextWorker++ % workerPool.length;
  if (workerPool[idx]?.destroyed) workerPool[idx] = new PDFWorker();
  return workerPool[idx];
}

const fail = (code, detail) => new Error(`${code}: ${detail}`);

export const isPdfEncrypted = (id) => encryptedDocs.has(id);

// Resolves to a PDFDocumentProxy. Rejects with "CODE: detail" (NOT_FOUND for a stale or closed id).
// `onError` receives a range failure that happens after loading finished; the document is then closed.
export function loadPdf(id, onError = () => {}) {
  const existing = loads.get(id);
  if (existing) return existing.promise;
  const entry = { closed: false, transport: null, task: null, promise: null };
  let failure = null;
  const abort = (err) => { failure ??= err; onError(err); closePdf(id); };
  entry.promise = (async () => {
    try {
      const { size, name } = await documents.info(id); // fresh size; rejects NOT_FOUND for a stale id
      if (!Number.isSafeInteger(size) || size <= 0) throw fail('IO_ERROR', 'the file is empty');
      const first = await documents.readRange(id, 0, Math.min(size, INITIAL_BYTES));
      if (entry.closed) throw fail('CANCELLED', 'document closed while loading');
      if (first?.offset !== 0 || !(first.bytes instanceof Uint8Array) || first.bytes.length === 0) throw fail('IO_ERROR', 'unexpected range response');
      entry.transport = new OpalRangeTransport(size, first.bytes, (offset, length) => documents.readRange(id, offset, length), abort);
      entry.task = getDocument({
        range: entry.transport, worker: getSharedWorker(), cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'),
        iccUrl: asset('iccs'), wasmUrl: asset('wasm'), enableScripting: false, isEvalSupported: false, enableHWA: getGpuAcceleration(),
      });
      const pdf = await new Promise((resolve, reject) => {
        entry.task.onPassword = (updatePassword, reason) => {
          encryptedDocs.add(id);
          requestPdfPassword({ docId: id, docName: name, incorrect: reason === PasswordResponses.INCORRECT_PASSWORD })
            .then((secret) => {
              if (entry.closed || secret === null) {
                reject(Object.assign(new Error('password cancelled'), { name: 'PasswordException', cancelled: true }));
                entry.task?.destroy().catch(() => {});
                return;
              }
              updatePassword(secret);
            })
            .catch(reject);
        };
        entry.task.promise.then(resolve, reject);
      });
      const perms = await pdf.getPermissions().catch(() => null);
      if (perms !== null) encryptedDocs.add(id);
      return pdf;
    } catch (err) {
      if (loads.get(id) === entry) closePdf(id);
      throw failure ?? err;
    }
  })();
  loads.set(id, entry);
  return entry.promise;
}

// User-facing sentence for a loadPdf rejection or onError. Never echoes PDF.js messages (untrusted); our own "CODE: detail" errors carry no path.
export function loadErrorText(err) {
  if (err?.name === 'PasswordException') {
    return err.cancelled
      ? 'Password entry was canceled. This PDF requires a password to open.'
      : 'This PDF is password-protected and requires a valid password to open.';
  }
  if (err?.name === 'InvalidPDFException') return 'This file is not a valid PDF, or it is damaged.';
  const detail = /^[A-Z][A-Z_]+: (.+)$/.exec(err?.message ?? '')?.[1];
  if (detail) return detail.replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, '.');
  return 'This PDF could not be opened. It may use a feature that is not supported.';
}

// Safe to call any time, repeatedly. Stops pending range requests, drops the transport callbacks, destroys the PDF.js task.
export function closePdf(id) {
  encryptedDocs.delete(id);
  const entry = loads.get(id);
  if (!entry) return;
  loads.delete(id);
  entry.closed = true;
  entry.transport?.close();
  entry.task?.destroy().catch(() => {});
}

bus.on('doc:closed', closePdf); // emitted by app/docs.js when a tab closes
