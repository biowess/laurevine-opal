// Main-process page operations behind document:pageOperation (shared/contracts.js): commit the staged reorder, delete, duplicate,
// rotate or insert a blank page, always as a NEW file. The registered original is read through its open handle and never written; the
// worker (main/workers/pdf-lib-worker.js, task 'pages') builds the new PDF from copied pages; this module writes it atomically to a
// user-chosen path that does not exist yet, then opens it as a normal handle so the renderer can switch to it only after success.
// Sidecar annotations and Research notes: main never reads or edits them. The new file has its own sidecar key (a hash of its path,
// annotation-store.js), so the original's notes can never attach to the wrong page of the copy; they stay with the original, and the
// result's pageMap lets the renderer carry them over explicitly (rules in docs/features/organizer.md).
import { dialog } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { NOT_FOUND, FORBIDDEN } = ERROR_CODES;
const SUFFIX = { reorder: 'reordered', delete: 'pages removed', duplicate: 'pages duplicated', rotate: 'rotated', insertBlank: 'with blank page', crop: 'cropped', permanentCrop: 'permanently cropped', insertPages: 'with inserted pages' };
const PRESETS = { a4: [595.28, 841.89], letter: [612, 792] }; // points
const NOTES = 'Annotations and Research notes stay with the original file; the new copy starts without them.';
const IMPORT_NOTES = 'Only PDF page content was imported; annotations and Research notes on both the original and source documents stay with their original files.';

export function createPageOperationService({ registry }) {
  async function pageOperation({ suggestedName, size, ...job }, { win, sender }) {
    const rec = registry.lookup(job.id, sender.id);
    const srcRec = job.op === 'insertPages' ? registry.lookup(job.sourceId, sender.id) : null;
    const { name } = path.parse(rec.name);
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), suggestedName ?? `${name} ${SUFFIX[job.rasters ? 'permanentCrop' : job.op]}.pdf`), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    if (srcRec?.closed) throw new ContractError(NOT_FOUND, 'source document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      // shortcut: check-then-rename, so a file created in between is replaced. A new path also keeps a stale sidecar (keyed by path) from attaching to the copy.
      if (await fs.stat(dest).then(() => true, () => false)) throw new ContractError(FORBIDDEN, 'destination already exists; choose a new file name');
      const out = await runWorker({
        task: 'pages',
        source: await readSource(rec),
        ...(srcRec && { insertSource: await readSource(srcRec) }),
        ...job,
        size: typeof size === 'string' ? PRESETS[size] : size && [size.width, size.height],
      }, job.rasters && { timeoutMs: LIMITS.MAX_PROCESS_TIMEOUT_MS }); // embedding page images is slow
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
      const warnings = [...out.warnings, job.op === 'insertPages' ? IMPORT_NOTES : NOTES];
      let document = null; // saved but not openable: report it, the file exists
      try {
        document = await registry.describe(await registry.open(dest, sender.id));
      } catch { warnings.push('The new copy was saved but could not be opened; open it from the file dialog.'); }
      return {
        canceled: false, name: path.basename(dest), size: out.bytes.byteLength, pageCount: out.pageMap.length, pageMap: out.pageMap, document,
        warnings: warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentPageOperation]: pageOperation };
}
