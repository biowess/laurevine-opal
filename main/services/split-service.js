// Main-process Split PDF and Extract Pages service behind document:split and document:extract (shared/contracts.js).
// Extract reads the source through its open handle and builds the output in main/workers/pdf-lib-worker.js (task 'extract').
// Split runs as a cancellable qpdf job (qpdf-service.js split): progress and the per-part summary arrive as job events.
// Originals and their annotation sidecars are never modified; existing destinations and path traversal are refused.
import { dialog } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { INVALID_ARGUMENT, NOT_FOUND, FORBIDDEN } = ERROR_CODES;
const SPLIT_NOTES = 'Only PDF page content was written; annotations and Research notes stay with the original file.';

const boundWarnings = (set) => [...set].slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH));

export function createSplitService({ registry, qpdf, registerJob }) {
  async function extract({ id, pages, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed before extracting`);

    const { name } = path.parse(rec.name);
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), suggestedName ?? `${name}-extract.pdf`),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed while saving`);

    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      if (await fs.stat(dest).then(() => true, () => false)) {
        throw new ContractError(FORBIDDEN, 'destination already exists; choose a new file name');
      }

      const source = await readSource(rec);
      const out = await runWorker({ task: 'extract', source, pages });
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));

      const warnings = new Set([...out.warnings, SPLIT_NOTES]);
      let document = null;
      try {
        document = await registry.describe(await registry.open(dest, sender.id));
      } catch {
        warnings.add('The extracted PDF was saved but could not be opened; open it from the file dialog.');
      }

      return {
        canceled: false,
        name: path.basename(dest),
        size: out.bytes.byteLength,
        pageCount: out.pageCount,
        document,
        warnings: boundWarnings(warnings),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  async function split({ id, outputs }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed before splitting`);

    const res = await dialog.showOpenDialog(win ?? undefined, {
      defaultPath: path.dirname(rec.path),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, `"${rec.name}" was closed while saving`);

    const dir = path.resolve(res.filePaths[0]);
    const targets = [];
    const seen = new Set();

    try {
      for (const o of outputs) {
        const dest = path.resolve(dir, o.name);
        if (path.dirname(dest) !== dir || path.basename(dest) !== o.name) {
          throw new ContractError(FORBIDDEN, `invalid output file name "${o.name}"`);
        }
        const key = process.platform === 'win32' || process.platform === 'darwin' ? dest.toLowerCase() : dest;
        if (seen.has(key)) throw new ContractError(INVALID_ARGUMENT, `duplicate output file name "${o.name}"`);
        seen.add(key);
        await assertNotOriginal(rec, dest);
        if (await fs.stat(dest).then(() => true, () => false)) {
          throw new ContractError(FORBIDDEN, `destination "${o.name}" already exists; choose an empty folder or another pattern`);
        }
        targets.push({ name: o.name, pages: o.pages, dest });
      }

      // qpdf reads by path, so make sure the path still is the file that was opened.
      const now = await fs.stat(rec.path, { bigint: true });
      if (now.dev !== rec.dev || now.ino !== rec.ino) throw new ContractError(NOT_FOUND, 'the file changed on disk; reopen it before splitting');

      const job = qpdf.split({ input: rec.path, parts: targets, notes: [SPLIT_NOTES] });
      registerJob?.(sender.id, job);
      return { canceled: false, jobId: job.jobId };
    } catch (err) {
      throw fail(err);
    }
  }

  return {
    [CHANNELS.documentSplit]: split,
    [CHANNELS.documentExtract]: extract,
  };
}
