// Main-process structural PDF compression behind document:compress (shared/contracts.js).
// Resolves preset flags, prompts for a new destination (never overwriting the open original),
// and starts a cancellable qpdf job whose progress/result/error events stream to the caller.
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail } from './file-service.js';

const { NOT_FOUND, UNSUPPORTED_FILE } = ERROR_CODES;

const PRESET_OPTIONS = Object.freeze({
  light: Object.freeze({ compressStreams: true, recompressFlate: false, objectStreams: 'preserve', linearize: false, optimizeImages: false }),
  balanced: Object.freeze({ compressStreams: true, recompressFlate: true, objectStreams: 'generate', linearize: false, optimizeImages: false }),
  strong: Object.freeze({ compressStreams: true, recompressFlate: true, objectStreams: 'generate', linearize: false, optimizeImages: true }),
});

export async function compressFile({ rec, dest, preset, options, qpdf }) {
  if (rec.encrypted === true) {
    throw new ContractError(UNSUPPORTED_FILE, 'encrypted PDFs cannot be compressed directly; unlock a copy first');
  }
  await assertNotOriginal(rec, dest);
  const { size: originalSize } = await rec.fh.stat();
  const opts = PRESET_OPTIONS[preset] ?? options;
  const job = qpdf.compress({ input: rec.path, output: dest, ...opts });
  return { job, originalSize };
}

export function createCompressionService({ registry, qpdf, registerJob }) {
  async function compress(payload, { win, sender }) {
    const rec = registry.lookup(payload.id, sender.id);
    if (rec.encrypted === true) {
      throw new ContractError(UNSUPPORTED_FILE, 'encrypted PDFs cannot be compressed directly; unlock a copy first');
    }

    const { name } = path.parse(rec.name);
    const suggested = payload.suggestedName ?? `${name}-compressed.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), suggested),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');

    const dest = path.resolve(res.filePath);
    try {
      const { job, originalSize } = await compressFile({ rec, dest, preset: payload.preset, options: payload.options, qpdf });
      registerJob?.(sender.id, job);
      return { canceled: false, jobId: job.jobId, originalSize };
    } catch (err) {
      throw fail(err);
    }
  }

  return {
    [CHANNELS.documentCompress]: compress,
  };
}
