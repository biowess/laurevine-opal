// Main-process registry of open documents. It owns the opaque handles, descriptors and canonical paths,
// the duplicate-open policy and the optional session file. Paths stay inside this closure and the session
// file in userData; the renderer only ever sees ids and DocumentInfo (shared/contracts.js).
// No dialogs here (file-service.js) and no PDF parsing, only a cheap "%PDF-" header check.
import { randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { moveDocumentKey } from './annotation-store.js';
import { fail, writeFileAtomic } from './file-service.js';

const { INVALID_ARGUMENT, FORBIDDEN, NOT_FOUND, IO_ERROR, LIMIT_EXCEEDED, UNSUPPORTED_FILE } = ERROR_CODES;
// O_NONBLOCK keeps open() from hanging on a FIFO; the regular-file check then rejects it. Undefined on Windows.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
const newKey = () => randomBytes(12).toString('base64url');

// sessionFile: absolute path of the JSON file that remembers which documents to reopen (userData, main only).
// recentFile: the user-clearable recent list, { version: 1, entries: [{ key, path, name, opened }] }: names, paths and a timestamp, never content.
export function createDocumentRegistry({ sessionFile, recentFile }) {
  const docs = new Map(); // id -> record
  const attached = new Set(); // WebContents ids whose lifecycle events are already hooked
  let writes = Promise.resolve(); // session writes run one at a time so an older one cannot land last

  async function release(rec) {
    if (rec.closed) return;
    rec.closed = true;
    docs.delete(rec.id);
    await rec.fh.close().catch(() => {});
  }
  const closeOwner = (owner) => Promise.all([...docs.values()].filter((r) => r.owner === owner).map(release));

  // A handle is bound to the WebContents that opened it and is closed on renderer navigation/crash/destroy.
  function attach(sender) {
    if (attached.has(sender.id)) return;
    attached.add(sender.id);
    const id = sender.id;
    sender.once('destroyed', () => { attached.delete(id); closeOwner(id); });
    sender.on('render-process-gone', () => closeOwner(id));
    // A reload drops the renderer's ids, so drop the descriptors too.
    sender.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) closeOwner(id); });
  }

  // Unknown id and another session's id are indistinguishable on purpose.
  function lookup(id, owner) {
    const rec = docs.get(id);
    if (!rec || rec.owner !== owner) throw new ContractError(NOT_FOUND, 'unknown document handle');
    return rec;
  }

  // Duplicate-open policy: a file this session already holds (same device+inode, else same canonical path)
  // returns the existing record, so one file is one tab and one handle. Validates through the descriptor
  // itself (fstat), so the file cannot change type between check and use. restoreKey is passed only when a
  // saved session entry is being reopened, so the key survives restarts.
  async function open(filePath, owner, restoreKey) {
    let fh;
    let keep = false;
    try {
      fh = await fs.open(filePath, OPEN_FLAGS);
      const st = await fh.stat({ bigint: true });
      if (!st.isFile()) throw new ContractError(UNSUPPORTED_FILE, 'not a regular file');
      if (st.size > BigInt(LIMITS.MAX_FILE_BYTES)) throw new ContractError(LIMIT_EXCEEDED, 'file is too large');
      const canonical = await fs.realpath(filePath).catch(() => path.resolve(filePath));
      const key = `${st.dev}:${st.ino}`;
      const mine = [...docs.values()].filter((r) => r.owner === owner);
      const dup = mine.find((r) => r.path === canonical || (st.ino !== 0n && r.key === key));
      if (dup) return dup;
      if (mine.length >= LIMITS.MAX_OPEN_DOCUMENTS) throw new ContractError(LIMIT_EXCEEDED, 'too many open documents');
      const head = Buffer.alloc(1024);
      const { bytesRead } = await fh.read(head, 0, head.length, 0);
      if (!head.subarray(0, bytesRead).includes('%PDF-')) throw new ContractError(UNSUPPORTED_FILE, 'not a PDF file');
      const rec = { id: newKey(), restoreKey: restoreKey ?? newKey(), owner, fh, path: canonical, key, dev: st.dev, ino: st.ino, size: Number(st.size), closed: false,
        name: path.basename(filePath).slice(0, LIMITS.MAX_NAME_LENGTH) };
      docs.set(rec.id, rec);
      keep = true;
      return rec;
    } catch (err) {
      throw fail(err);
    } finally {
      if (!keep) await fh?.close().catch(() => {});
    }
  }

  // The renderer-safe view of a record: no path, no descriptor. pageCount/encrypted stay null until PDF.js reports them.
  async function describe(rec) {
    try {
      const st = await rec.fh.stat();
      return { id: rec.id, restoreKey: rec.restoreKey, name: rec.name, size: st.size, modified: Math.floor(st.mtimeMs), pageCount: null, encrypted: null };
    } catch (err) {
      throw fail(err);
    }
  }

  // ---- session file: { version: 1, entries: [{ key, path, name }] }. Written only on request, deleted when disabled. ----
  async function readSession() {
    try {
      const raw = JSON.parse(await fs.readFile(sessionFile, 'utf8'));
      if (raw?.version !== 1 || !Array.isArray(raw.entries)) return [];
      return raw.entries.slice(0, LIMITS.MAX_OPEN_DOCUMENTS).filter((e) => e && typeof e.key === 'string' && LIMITS.ID_PATTERN.test(e.key)
        && typeof e.path === 'string' && e.path.length <= LIMITS.MAX_PATH_LENGTH && path.isAbsolute(e.path));
    } catch { return []; } // missing or damaged file: nothing to restore
  }

  // `ids` are the open tabs in order. enabled=false (or no documents) deletes the file, so paths are not kept without consent.
  function saveSession({ enabled, ids }, owner) {
    const recs = enabled ? ids.map((id) => docs.get(id)).filter((r) => r && r.owner === owner && !r.closed) : [];
    const run = async () => {
      if (!recs.length) {
        await fs.unlink(sessionFile).catch((err) => { if (err?.code !== 'ENOENT') throw fail(err); });
        return { saved: 0 };
      }
      const body = JSON.stringify({ version: 1, entries: recs.map((r) => ({ key: r.restoreKey, path: r.path, name: r.name })) });
      await writeFileAtomic(sessionFile, (fh) => fh.writeFile(body));
      return { saved: recs.length };
    };
    const result = writes.then(run);
    writes = result.catch(() => {});
    return result;
  }

  // Reopens saved entries by key through the same validation as a normal open. A path that is gone, moved or no
  // longer a PDF yields an error code for that key only; the others still open. Nothing opens unless asked for by key.
  async function restore({ keys }, owner) {
    const entries = await readSession();
    const results = new Array(keys.length);
    const CONCURRENCY = 4;
    let next = 0;
    const worker = async () => {
      while (next < keys.length) {
        const i = next++;
        const key = keys[i];
        const entry = entries.find((e) => e.key === key);
        if (!entry) { results[i] = { key, error: NOT_FOUND }; continue; }
        try {
          results[i] = { key, document: await describe(await open(entry.path, owner, entry.key)) };
        } catch (err) {
          results[i] = { key, error: fail(err).code ?? IO_ERROR };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, keys.length) }, worker));
    return { results };
  }

  // ---- recent list: only the renderer's explicit `add` writes it (it checks the user's history setting first). ----
  async function readRecent() {
    try {
      const raw = JSON.parse(await fs.readFile(recentFile, 'utf8'));
      if (raw?.version !== 1 || !Array.isArray(raw.entries)) return [];
      return raw.entries.slice(0, LIMITS.MAX_RECENT).filter((e) => e && typeof e.key === 'string' && LIMITS.ID_PATTERN.test(e.key) && typeof e.name === 'string'
        && Number.isFinite(e.opened) && typeof e.path === 'string' && e.path.length <= LIMITS.MAX_PATH_LENGTH && path.isAbsolute(e.path));
    } catch { return []; } // missing or damaged file: empty list
  }

  // Read-modify-write runs on the same queue as session writes, so two updates cannot interleave.
  function updateRecent(change) {
    const result = writes.then(async () => {
      const before = await readRecent();
      const after = change(before);
      if (after.length === 0) await fs.unlink(recentFile).catch((err) => { if (err?.code !== 'ENOENT') throw fail(err); });
      else await writeFileAtomic(recentFile, (fh) => fh.writeFile(JSON.stringify({ version: 1, entries: after.slice(0, LIMITS.MAX_RECENT) })));
      return before;
    });
    writes = result.catch(() => {});
    return result;
  }

  async function recent({ op, id, key }, owner) {
    if (op === 'add') {
      const rec = lookup(id, owner);
      await updateRecent((all) => [{ key: rec.restoreKey, path: rec.path, name: rec.name, opened: Date.now() }, ...all.filter((e) => e.path !== rec.path)]);
      return { saved: true };
    }
    if (op === 'clear') { await updateRecent(() => []); return { cleared: true }; }
    if (op === 'list') return { items: (await readRecent()).map(({ key, name, opened }) => ({ key, name, opened })) };
    const entry = (await readRecent()).find((e) => e.key === key);
    if (!entry) throw new ContractError(NOT_FOUND, 'unknown recent entry');
    try {
      return { document: await describe(await open(entry.path, owner)) };
    } catch (err) {
      const e = fail(err);
      if (e.code === NOT_FOUND || e.code === UNSUPPORTED_FILE) await updateRecent((all) => all.filter((x) => x.key !== key)); // gone or no longer a PDF: forget it
      throw e;
    }
  }

  // Renames the open file inside its own folder. Never replaces another file; the handle stays valid.
  async function rename(id, name, owner) {
    const rec = lookup(id, owner);
    if (!/\.pdf$/i.test(name) || /[<>:"|?*]/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name)) {
      throw new ContractError(INVALID_ARGUMENT, 'that is not a valid PDF file name');
    }
    const from = rec.path;
    const to = path.join(path.dirname(from), name);
    if (to !== from) {
      try {
        const cur = await fs.stat(from, { bigint: true });
        if (cur.dev !== rec.dev || cur.ino !== rec.ino) throw new ContractError(NOT_FOUND, 'the file was moved or replaced');
        // shortcut: check-then-rename leaves a tiny window for another program to create `to`; use link+unlink if that matters.
        const taken = await fs.lstat(to, { bigint: true }).catch((err) => { if (err?.code === 'ENOENT') return null; throw err; });
        const caseOnly = to.toLowerCase() === from.toLowerCase() && taken?.ino === cur.ino;
        if (taken && !caseOnly) throw new ContractError(FORBIDDEN, 'a file with that name already exists');
        await fs.rename(from, to);
        try { moveDocumentKey(from, to); } catch (err) { await fs.rename(to, from); throw err; } // annotations must follow the file
      } catch (err) {
        throw fail(err);
      }
      rec.path = to;
      rec.name = name;
      await updateRecent((all) => all.map((e) => (e.path === from ? { ...e, path: to, name } : e))).catch(() => {});
    }
    return { name: rec.name };
  }

  return {
    attach,
    rename,
    lookup,
    open,
    describe,
    saveSession,
    restore,
    recent,
    async close(id, owner) {
      const rec = docs.get(id);
      if (!rec || rec.owner !== owner) return false;
      await release(rec);
      return true;
    },
    closeAll: () => Promise.all([...docs.values()].map(release)),
  };
}
