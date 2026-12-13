// Main-process file service behind the document:* channels (shared/contracts.js).
// The renderer only ever holds opaque ids. Paths come from native dialogs, stay in main and never cross IPC.
// Handles, descriptors, the duplicate-open policy and session restore live in document-registry.js; this module
// owns the native dialogs, bounded range reads and save/copy.
import { app, dialog, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES } from '../../shared/contracts.js';

const { INVALID_ARGUMENT, NOT_FOUND, IO_ERROR, FORBIDDEN } = ERROR_CODES;
const COPY_CHUNK = 1024 * 1024;
const MAX_EXPORT_DIRS = 16;
export const PDF_FILTER = [{ name: 'PDF documents', extensions: ['pdf'] }];
const TEXT_FILTER = [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }];

// Error text carries a code only (e.g. "IO_ERROR: ENOSPC"), never a filesystem path.
export const fail = (err) => (err instanceof ContractError ? err
  : new ContractError(err?.code === 'ENOENT' ? NOT_FOUND : IO_ERROR, err?.code ?? 'I/O failure'));

async function syncDir(dir) {
  if (process.platform === 'win32') return; // directories cannot be opened for fsync there
  let d;
  try { d = await fs.open(dir, 'r'); await d.sync(); } catch { /* best effort */ } finally { await d?.close().catch(() => {}); }
}

// Write `dest` via a temporary sibling: exclusive create, write(fh), fsync, close, rename over dest.
// On any failure the temp file is removed and an existing dest is left untouched.
export async function writeFileAtomic(dest, write) {
  const dir = path.dirname(dest);
  const tmp = path.join(dir, `.opal-${randomBytes(6).toString('hex')}.tmp`);
  let fh = null;
  let created = false;
  try {
    fh = await fs.open(tmp, 'wx', 0o666);
    created = true;
    await write(fh);
    await fh.sync();
    await fh.close();
    fh = null;
    await fs.rename(tmp, dest); // shortcut: no retry when Windows has the destination open elsewhere (fails as IO_ERROR), add one if users hit it
  } catch (err) {
    await fh?.close().catch(() => {});
    if (created) await fs.unlink(tmp).catch(() => {});
    throw fail(err);
  }
  await syncDir(dir);
}

// Refuses a destination that is the open original (same path or same file), so saving never overwrites the only copy.
export async function assertNotOriginal(rec, dest) {
  const existing = await fs.stat(dest, { bigint: true }).catch(() => null);
  if (dest === rec.path || (existing && existing.dev === rec.dev && existing.ino === rec.ino)) {
    throw new ContractError(FORBIDDEN, 'destination is the open original; choose another file');
  }
}

// `registry` is a document registry (document-registry.js); it issues and tracks every handle used below.
export function createFileService({ registry }) {
  app.once('will-quit', () => { registry.closeAll(); });
  const exportDirs = new Map(); // dirId -> { dirPath, senderId }
  const watchedSenders = new WeakSet();

  function trackSender(sender) {
    if (watchedSenders.has(sender)) return;
    watchedSenders.add(sender);
    sender.once('destroyed', () => {
      for (const [key, entry] of exportDirs) {
        if (entry.senderId === sender.id) exportDirs.delete(key);
      }
    });
  }

  async function readRange({ id, offset, length }, { sender }) {
    const rec = registry.lookup(id, sender.id);
    try {
      let size = rec.size ?? (rec.size = (await rec.fh.stat()).size);
      if (offset + length >= size) { size = (await rec.fh.stat()).size; rec.size = size; }
      if (offset > size) throw new ContractError(INVALID_ARGUMENT, 'offset is beyond the end of the file');
      const want = Math.min(length, size - offset);
      const buf = Buffer.alloc(want); // alloc, never allocUnsafe: pooled memory must not reach the renderer
      let got = 0;
      while (got < want) {
        const { bytesRead } = await rec.fh.read(buf, got, want - got, offset + got);
        if (bytesRead === 0) {
          size = (await rec.fh.stat()).size;
          rec.size = size;
          break; // file shrank underneath us
        }
        got += bytesRead;
      }
      const bytes = got === want ? new Uint8Array(buf.buffer, buf.byteOffset, got) : new Uint8Array(buf.subarray(0, got));
      return { offset, bytes, eof: offset + got >= size };
    } catch (err) {
      throw fail(err);
    }
  }

  // Both modes write a byte copy of the opened original for now; edited output arrives with the processing task
  // and will call writeFileAtomic with its own producer. `includesEdits` stays false until then, so the renderer
  // never marks a modified document clean after a copy of the original.
  async function save({ id, mode, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const { name } = path.parse(rec.name);
    const base = suggestedName ?? (mode === 'copy' ? `${name} copy.pdf` : `${name} saved.pdf`); // never default to the original's own name
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), base), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      await writeFileAtomic(dest, async (out) => {
        const { size } = await rec.fh.stat();
        const chunk = Buffer.alloc(COPY_CHUNK);
        for (let pos = 0; pos < size;) {
          const { bytesRead } = await rec.fh.read(chunk, 0, Math.min(COPY_CHUNK, size - pos), pos);
          if (bytesRead === 0) throw new ContractError(IO_ERROR, 'source changed during copy');
          await out.writeFile(chunk.subarray(0, bytesRead));
          pos += bytesRead;
        }
        if ((await rec.fh.stat()).size !== size) throw new ContractError(IO_ERROR, 'source changed during copy');
      });
    } catch (err) {
      throw fail(err);
    }
    return { canceled: false, name: path.basename(dest), includesEdits: false };
  }

  // Shows the file in the OS file manager. Takes a registered handle only; the path never leaves main and nothing is opened or run.
  async function reveal({ id }, { sender }) {
    const rec = registry.lookup(id, sender.id);
    await fs.stat(rec.path).catch((err) => { throw fail(err); }); // showItemInFolder fails silently on a missing file
    shell.showItemInFolder(rec.path);
    return { revealed: true };
  }

  // Embedded attachments are untrusted: the bytes only ever go to a path the user picks in the native dialog and are
  // never opened or run. `name` (a base name, validated) just seeds the dialog; the dialog confirms an overwrite.
  async function saveAttachment({ id, name, bytes }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const suggested = name.replace(/[<>:"|?*]/g, '_');
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(app.getPath('downloads'), suggested), properties: ['showOverwriteConfirmation'] });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      await writeFileAtomic(dest, (out) => out.writeFile(bytes));
    } catch (err) {
      throw fail(err);
    }
    return { canceled: false, name: path.basename(dest) };
  }

  // Renderer-built text (annotations Markdown) goes to a path the user picks; the dialog confirms an overwrite. Written as UTF-8,
  // atomically, and never over the open original.
  async function saveText({ id, name, text }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), name), filters: TEXT_FILTER, properties: ['showOverwriteConfirmation'] });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      await writeFileAtomic(dest, (out) => out.writeFile(text, 'utf8'));
    } catch (err) {
      throw fail(err);
    }
    return { canceled: false, name: path.basename(dest) };
  }

  async function pickExportDir({ id }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const res = await dialog.showOpenDialog(win ?? undefined, {
      defaultPath: path.dirname(rec.path),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while selecting folder');
    const dirPath = path.resolve(res.filePaths[0]);
    trackSender(sender);
    if (exportDirs.size >= MAX_EXPORT_DIRS) exportDirs.delete(exportDirs.keys().next().value);
    const dirId = randomBytes(12).toString('base64url');
    exportDirs.set(dirId, { dirPath, senderId: sender.id });
    return { canceled: false, dirId, name: path.basename(dirPath) || dirPath };
  }

  async function resolveUniqueDest(dirPath, rawName) {
    const parsed = path.parse(rawName);
    const stem = parsed.name.replace(/[<>:"|?*]/g, '_') || 'page';
    for (let n = 1; n <= 1000; n++) {
      const candidate = n === 1 ? `${stem}${parsed.ext}` : `${stem} (${n})${parsed.ext}`;
      const dest = path.resolve(dirPath, candidate);
      if (path.dirname(dest) !== dirPath) throw new ContractError(FORBIDDEN, 'invalid export filename');
      const exists = await fs.lstat(dest).then(() => true, () => false);
      if (!exists) return dest;
    }
    throw new ContractError(IO_ERROR, 'too many conflicting files in destination folder');
  }

  async function saveExportedImage({ id, dirId, fileName, bytes }, { sender }) {
    const rec = registry.lookup(id, sender.id);
    const entry = exportDirs.get(dirId);
    if (!entry || entry.senderId !== sender.id) {
      throw new ContractError(NOT_FOUND, 'export folder is no longer active; choose a folder again');
    }
    try {
      const dest = await resolveUniqueDest(entry.dirPath, fileName);
      await assertNotOriginal(rec, dest);
      await writeFileAtomic(dest, (out) => out.writeFile(bytes));
      return { saved: true, name: path.basename(dest) };
    } catch (err) {
      throw fail(err);
    }
  }

  return {
    async [CHANNELS.documentOpen](_payload, { win, sender }) {
      registry.attach(sender);
      const res = await dialog.showOpenDialog(win ?? undefined, { properties: ['openFile'], filters: PDF_FILTER });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      const rec = await registry.open(res.filePaths[0], sender.id);
      return { canceled: false, document: await registry.describe(rec) };
    },
    async [CHANNELS.documentInfo]({ id }, { sender }) {
      return registry.describe(registry.lookup(id, sender.id));
    },
    [CHANNELS.documentReadRange]: readRange,
    [CHANNELS.documentSave]: save,
    [CHANNELS.documentSaveAttachment]: saveAttachment,
    [CHANNELS.documentSaveText]: saveText,
    [CHANNELS.documentPickExportDir]: pickExportDir,
    [CHANNELS.documentSaveExportedImage]: saveExportedImage,
    [CHANNELS.documentReveal]: reveal,
    [CHANNELS.documentRename]: ({ id, name }, { sender }) => registry.rename(id, name, sender.id),
    async [CHANNELS.documentRecent](payload, { sender }) {
      registry.attach(sender);
      return registry.recent(payload, sender.id);
    },
    async [CHANNELS.documentClose]({ id }, { sender }) {
      return { closed: await registry.close(id, sender.id) };
    },
    async [CHANNELS.documentSessionSave](payload, { sender }) {
      return registry.saveSession(payload, sender.id);
    },
    async [CHANNELS.documentRestore](payload, { sender }) {
      registry.attach(sender); // restored handles are owned by this window like any other
      return registry.restore(payload, sender.id);
    },
  };
}
