// Main-process "save a copy with updated metadata" behind document:saveMetadata (shared/contracts.js).
// Reads the registered original through its open handle, updates only the user-edited standard PDF Info fields
// in main/workers/pdf-lib-worker.js, and writes the result to a user-chosen new file atomically (writeFileAtomic).
// The original is never modified.
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND } = ERROR_CODES;

export async function saveMetadataFile({ rec, dest, updates, signal }) {
  await assertNotOriginal(rec, dest);
  const out = await runWorker({ task: 'metadata', source: await readSource(rec), updates }, { signal });
  await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
  return {
    name: path.basename(dest),
    size: out.bytes.byteLength,
    warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
  };
}

export function createMetadataService({ registry }) {
  async function saveMetadata({ id, updates, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const { name } = path.parse(rec.name);
    const base = suggestedName ?? `${name} metadata.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), base),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      return { canceled: false, ...(await saveMetadataFile({ rec, dest, updates })) };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentSaveMetadata]: saveMetadata };
}
