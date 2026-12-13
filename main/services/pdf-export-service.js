// Main-process "save a copy with annotations" behind document:exportAnnotated (shared/contracts.js).
// Reads the registered original through its open handle, has main/workers/pdf-lib-worker.js embed the supported annotation records
// as standard PDF annotations, and writes the result to a user-chosen new file atomically (writeFileAtomic). The original, its
// sidecar and every other file are never written, and the destination may not be the open original. Nothing is flattened or
// rasterised: records the worker cannot represent faithfully come back as warnings and stay in the sidecar.
import { dialog } from 'electron';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';

const { INVALID_ARGUMENT, NOT_FOUND, IO_ERROR, LIMIT_EXCEEDED, PROCESS_FAILED, TIMEOUT, CANCELLED } = ERROR_CODES;
const WORKER = new URL('../workers/pdf-lib-worker.js', import.meta.url);
const MAX_RECORDS = 20000; // keep equal to MAX_ANNOTATIONS in renderer/src/models/annotation.js

// The whole source is held in memory (pdf-lib parses it fully), hence MAX_EXPORT_BYTES. Rejects if the file changes while it is read.
export async function readSource(rec) {
  const { size } = await rec.fh.stat();
  if (size > LIMITS.MAX_EXPORT_BYTES) throw new ContractError(LIMIT_EXCEEDED, `file is too large for this operation (limit ${LIMITS.MAX_EXPORT_BYTES / 1024 / 1024} MB)`);
  const buf = new Uint8Array(size);
  for (let got = 0; got < size;) {
    const { bytesRead } = await rec.fh.read(buf, got, size - got, got);
    if (bytesRead === 0) throw new ContractError(IO_ERROR, 'source changed during export');
    got += bytesRead;
  }
  if ((await rec.fh.stat()).size !== size) throw new ContractError(IO_ERROR, 'source changed during export');
  return buf.buffer;
}

// Runs the worker once (also used by page-operation-service.js and batch). `data.source` (and `data.insertSource` if present) are transferred, not copied. Resolves with the worker's { bytes, ... }.
export function runWorker(data, { signal, timeoutMs = LIMITS.PROCESS_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(new ContractError(CANCELLED, 'cancelled'));
  return new Promise((resolve, reject) => {
    const transferList = [
      ...(data.source ? [data.source] : []),
      ...(data.insertSource ? [data.insertSource] : []),
      ...(data.sources ? data.sources.map((s) => s.buffer) : []),
    ];
    const worker = new Worker(WORKER, { workerData: data, transferList, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
    const onAbort = () => settle(reject, new ContractError(CANCELLED, 'cancelled'));
    const settle = (fn, value) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); worker.terminate(); fn(value); }; // later calls are no-ops: a promise settles once
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => settle(reject, new ContractError(TIMEOUT, 'the PDF worker took too long')), timeoutMs);
    worker.once('message', (m) => settle(...(m?.ok ? [resolve, m] : [reject, new ContractError(ERROR_CODES[m?.code] ?? PROCESS_FAILED, String(m?.message ?? 'export failed').slice(0, 200))])));
    worker.once('error', () => settle(reject, new ContractError(PROCESS_FAILED, 'the PDF worker failed')));
    worker.once('exit', () => settle(reject, new ContractError(PROCESS_FAILED, 'the PDF worker stopped')));
  });
}

export function createPdfExportService({ registry }) {
  async function exportAnnotated({ id, json, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    let records;
    try { records = JSON.parse(json)?.annotations; } catch { records = null; }
    if (!Array.isArray(records)) throw new ContractError(INVALID_ARGUMENT, 'json is not an annotation sidecar');
    if (records.length > MAX_RECORDS) throw new ContractError(LIMIT_EXCEEDED, 'too many annotations');

    const { name } = path.parse(rec.name);
    const base = suggestedName ?? `${name} annotated.pdf`; // never default to the original's own name
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), base), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while exporting');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      const out = await runWorker({ source: await readSource(rec), records });
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
      return {
        canceled: false, name: path.basename(dest), size: out.bytes.byteLength, embedded: out.embedded, replaced: out.replaced, skipped: out.skipped,
        warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentExportAnnotated]: exportAnnotated };
}
