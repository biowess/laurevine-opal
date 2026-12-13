// Main-process "apply headers, footers, and page numbers to a new PDF copy" behind document:pageFurniture (shared/contracts.js).
// Reads the registered original through its open handle, resolves the export-time date (local YYYY-MM-DD),
// runs main/workers/pdf-lib-worker.js (task: 'pageFurniture'), and writes atomically to a user-chosen new file.
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND } = ERROR_CODES;

// Explicit date policy: local system timezone at export time, ISO calendar date YYYY-MM-DD (WinAnsi-safe).
function formatExportDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function pageFurnitureFile({ rec, dest, payload, signal }) {
  await assertNotOriginal(rec, dest);
  const exportDate = formatExportDate();
  const out = await runWorker({ task: 'pageFurniture', source: await readSource(rec), config: payload, exportDate }, { signal });
  await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
  return {
    name: path.basename(dest),
    size: out.bytes.byteLength,
    appliedPages: out.appliedPages,
    warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
  };
}

export function createPageFurnitureService({ registry }) {
  async function pageFurniture(payload, { win, sender }) {
    const rec = registry.lookup(payload.id, sender.id);
    const { name } = path.parse(rec.name);
    const base = payload.suggestedName ?? `${name} headers-footers.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), base), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while exporting');
    const dest = path.resolve(res.filePath);
    try {
      return { canceled: false, ...(await pageFurnitureFile({ rec, dest, payload })) };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentPageFurniture]: pageFurniture };
}
