// Main-process "apply text or image watermark to a new PDF copy" behind document:watermark (shared/contracts.js).
// Reads the registered original through its open handle, runs main/workers/pdf-lib-worker.js (task: 'watermark'),
// and writes the result atomically to a user-chosen new file (never the open original).
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readOverlayAsset } from './overlay-store.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND } = ERROR_CODES;

export async function watermarkFile({ rec, dest, payload, assetsDir, signal }) {
  let asset = null;
  if (payload.kind === 'image') {
    if (!assetsDir) throw new ContractError(NOT_FOUND, 'watermark image asset store is unavailable');
    asset = await readOverlayAsset(assetsDir, payload.assetId);
  }
  await assertNotOriginal(rec, dest);
  const out = await runWorker({ task: 'watermark', source: await readSource(rec), watermark: payload, asset }, { signal });
  await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
  return {
    name: path.basename(dest),
    size: out.bytes.byteLength,
    appliedPages: out.appliedPages,
    warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
  };
}

export function createWatermarkService({ registry, assetsDir }) {
  async function watermark(payload, { win, sender }) {
    const rec = registry.lookup(payload.id, sender.id);
    if (payload.kind === 'image' && !assetsDir) throw new ContractError(NOT_FOUND, 'watermark image asset store is unavailable');
    if (payload.kind === 'image') {
      try { await readOverlayAsset(assetsDir, payload.assetId); } catch (err) { throw fail(err); }
    }

    const { name } = path.parse(rec.name);
    const base = payload.suggestedName ?? `${name} watermarked.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), base), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while exporting');
    const dest = path.resolve(res.filePath);
    try {
      return { canceled: false, ...(await watermarkFile({ rec, dest, payload, assetsDir })) };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentWatermark]: watermark };
}
