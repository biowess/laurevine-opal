// Main-process PDF merge service behind document:merge (shared/contracts.js).
// Reads each registered source through its open handle, merges selected pages in main/workers/pdf-lib-worker.js
// (task 'merge') via copied pages, and writes the result atomically to a new user-chosen path.
// Originals and their annotation sidecars are never modified; any source failure aborts the merge.
import { dialog } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND, FORBIDDEN } = ERROR_CODES;
const MERGE_NOTES = 'Only PDF page content was merged; annotations and Research notes on the source documents stay with their original files.';

export function createMergeService({ registry }) {
  async function merge({ sources, suggestedName }, { win, sender }) {
    const recs = sources.map((s) => ({ src: s, rec: registry.lookup(s.id, sender.id) }));
    for (const { rec } of recs) {
      if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed before merging`);
    }

    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(recs[0].rec.path), suggestedName ?? 'Merged.pdf'),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };

    for (const { rec } of recs) {
      if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed while saving`);
    }

    const dest = path.resolve(res.filePath);
    try {
      for (const { rec } of recs) await assertNotOriginal(rec, dest);
      if (await fs.stat(dest).then(() => true, () => false)) {
        throw new ContractError(FORBIDDEN, 'destination already exists; choose a new file name');
      }

      const workerSources = [];
      for (const { src, rec } of recs) {
        try {
          workerSources.push({ name: rec.name, buffer: await readSource(rec), pages: src.pages });
        } catch (err) {
          const e = fail(err);
          throw new ContractError(e.code, `${rec.name}: ${e.message.replace(/^[A-Z_]+:\s*/, '')}`);
        }
      }

      const out = await runWorker({ task: 'merge', sources: workerSources });
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));

      const warnings = [...out.warnings, MERGE_NOTES];
      let document = null;
      try {
        document = await registry.describe(await registry.open(dest, sender.id));
      } catch {
        warnings.push('The merged PDF was saved but could not be opened; open it from the file dialog.');
      }

      return {
        canceled: false,
        name: path.basename(dest),
        size: out.bytes.byteLength,
        pageCount: out.pageCount,
        document,
        warnings: warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentMerge]: merge };
}
