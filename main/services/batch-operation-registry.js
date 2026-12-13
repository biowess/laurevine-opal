// Registry of batch-eligible document operations. Accepts only explicitly registered operation IDs and
// validated settings (shared/contracts.js), delegating execution to the exact same service functions as
// standalone operations. Interactive/per-file operations (merge, split, extract, pageOperation, saveForm,
// exportAnnotated, exportOverlays, print, and interactive password prompts) are excluded from batching.
import { ContractError, ERROR_CODES } from '../../shared/contracts.js';
import { compressFile } from './compression-service.js';
import { assertNotOriginal } from './file-service.js';
import { optimizeImagesFile } from './image-optimization-service.js';
import { saveMetadataFile } from './metadata-service.js';
import { pageFurnitureFile } from './page-furniture-service.js';
import { startDecryptJob, startProtectJob } from './security-service.js';
import { watermarkFile } from './watermark-service.js';

const { INVALID_ARGUMENT, PROCESS_FAILED, CANCELLED } = ERROR_CODES;

export function createBatchOperationRegistry({ qpdf, runner, assetsDir, subscribeJobProgress }) {
  async function awaitJob(job, { signal, onProgress }) {
    if (signal?.aborted) {
      job.cancel();
      throw new ContractError(CANCELLED, 'cancelled');
    }
    const onAbort = () => job.cancel();
    signal?.addEventListener('abort', onAbort, { once: true });
    const unsub = subscribeJobProgress?.(job.jobId, (ev) => {
      if (ev.type === 'progress') onProgress?.(ev.fraction, ev.stage);
    });
    try {
      const res = await job.done;
      if (res.error) throw new ContractError(res.error.code || PROCESS_FAILED, res.error.message || 'operation failed');
      return { output: res.output ?? null, warnings: res.warnings ?? [] };
    } finally {
      unsub?.();
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async function runWorkerOp(fn, onProgress) {
    onProgress?.(0.1, 'processing');
    const res = await fn();
    onProgress?.(1, 'done');
    return { output: { name: res.name, size: res.size }, warnings: res.warnings ?? [] };
  }

  const ops = Object.freeze({
    compress: Object.freeze({
      id: 'compress',
      suffix: 'compressed',
      hasSecrets: false,
      async execute({ rec, dest, settings, signal, onProgress }) {
        const { job } = await compressFile({ rec, dest, preset: settings.preset, options: settings.options, qpdf });
        return awaitJob(job, { signal, onProgress });
      },
    }),

    optimizeImages: Object.freeze({
      id: 'optimizeImages',
      suffix: 'optimized',
      hasSecrets: false,
      async execute({ rec, dest, settings, signal, onProgress }) {
        const { job } = await optimizeImagesFile({ rec, dest, preset: settings.preset, options: settings.options, runner });
        return awaitJob(job, { signal, onProgress });
      },
    }),

    watermark: Object.freeze({
      id: 'watermark',
      suffix: 'watermarked',
      hasSecrets: false,
      execute({ rec, dest, settings, signal, onProgress }) {
        return runWorkerOp(() => watermarkFile({ rec, dest, payload: settings, assetsDir, signal }), onProgress);
      },
    }),

    pageFurniture: Object.freeze({
      id: 'pageFurniture',
      suffix: 'headers-footers',
      hasSecrets: false,
      execute({ rec, dest, settings, signal, onProgress }) {
        return runWorkerOp(() => pageFurnitureFile({ rec, dest, payload: settings, signal }), onProgress);
      },
    }),

    saveMetadata: Object.freeze({
      id: 'saveMetadata',
      suffix: 'metadata',
      hasSecrets: false,
      execute({ rec, dest, settings, signal, onProgress }) {
        return runWorkerOp(() => saveMetadataFile({ rec, dest, updates: settings.updates, signal }), onProgress);
      },
    }),

    rotate: Object.freeze({
      id: 'rotate',
      suffix: 'rotated',
      hasSecrets: false,
      async execute({ rec, dest, settings, signal, onProgress }) {
        await assertNotOriginal(rec, dest);
        const job = qpdf.rotate({ input: rec.path, angle: settings.angle, pages: settings.pages, output: dest });
        return awaitJob(job, { signal, onProgress });
      },
    }),

    protect: Object.freeze({
      id: 'protect',
      suffix: 'protected',
      hasSecrets: true,
      scrubSecrets(settings) {
        if (!settings) return;
        settings.currentPassword = '';
        settings.userPassword = '';
        settings.ownerPassword = '';
      },
      async execute({ rec, dest, settings, signal, onProgress }) {
        const job = await startProtectJob({
          rec,
          dest,
          currentPassword: settings.currentPassword,
          userPassword: settings.userPassword,
          ownerPassword: settings.ownerPassword,
          encryption: settings.encryption,
          allow: settings.allow,
          qpdf,
        });
        return awaitJob(job, { signal, onProgress });
      },
    }),

    decrypt: Object.freeze({
      id: 'decrypt',
      suffix: 'unlocked',
      hasSecrets: true,
      scrubSecrets(settings) {
        if (!settings) return;
        settings.password = '';
      },
      async execute({ rec, dest, settings, signal, onProgress }) {
        const job = await startDecryptJob({ rec, dest, password: settings.password, qpdf });
        return awaitJob(job, { signal, onProgress });
      },
    }),
  });

  function get(opId) {
    if (typeof opId !== 'string' || !Object.hasOwn(ops, opId)) {
      throw new ContractError(INVALID_ARGUMENT, `unsupported batch operation "${String(opId)}"`);
    }
    return ops[opId];
  }

  return Object.freeze({ get, list: () => Object.keys(ops) });
}
