// Main-process "save a filled AcroForm copy" behind document:saveForm (shared/contracts.js).
// Reads the registered original through its open handle, applies validated form field values
// in main/workers/pdf-lib-worker.js, and writes the result to a user-chosen new file atomically (writeFileAtomic).
// The original is never modified, and field values (including password fields) are never logged.
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND } = ERROR_CODES;

export function createFormService({ registry }) {
  async function saveForm({ id, fields, flatten, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const { name } = path.parse(rec.name);
    const base = suggestedName ?? `${name} filled.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), base),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      const out = await runWorker({ task: 'form', source: await readSource(rec), fields, flatten: Boolean(flatten) });
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
      return {
        canceled: false,
        name: path.basename(dest),
        size: out.bytes.byteLength,
        applied: out.applied,
        skipped: out.skipped,
        warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentSaveForm]: saveForm };
}
