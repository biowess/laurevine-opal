// Main-process annotation sidecar store behind annotations:load / annotations:save (shared/contracts.js).
// Annotations live in app data, one JSON file per document, named by a stable key main derives from the file's canonical
// path. The renderer only passes a document handle: it never sees a path or picks a file name. Main treats the sidecar as
// opaque JSON text (size-bounded, must parse); schema validation and migration belong to the renderer repository.
// Autosave: every write goes to a temp file and is renamed over <key>.json, so an interrupted write leaves the old sidecar
// intact. Before each write the current file is copied to <key>.json.prev; the renderer falls back to it (source 'previous')
// when it finds the current file damaged. Temp files an interrupted process left behind are removed before the first write.
// The original PDF is never opened for writing here.
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { fail, writeFileAtomic } from './file-service.js';

// A rename inside Opal keeps the sidecars (annotations, overlays, research) by aliasing the new path to the old key.
// shortcut: a PDF moved or renamed outside Opal still starts fresh; upgrade to a content fingerprint when that is needed.
let aliasFile = null;
let aliases = {}; // sha256(path) -> sidecar key
const hashOf = (canonicalPath) => createHash('sha256').update(canonicalPath).digest('hex');
export const documentKeyOf = (canonicalPath) => aliases[hashOf(canonicalPath)] ?? hashOf(canonicalPath);

export function loadKeyAliases(file) {
  aliasFile = file;
  try {
    // Keys become file names, so anything but 64 hex characters is dropped.
    aliases = Object.fromEntries(Object.entries(JSON.parse(readFileSync(file, 'utf8'))).filter(([, key]) => /^[0-9a-f]{64}$/.test(key)));
  } catch { aliases = {}; }
}

export function moveDocumentKey(from, to) {
  // The old path gets an unused key, so a different file saved there later does not inherit these sidecars.
  const next = { ...aliases, [hashOf(to)]: documentKeyOf(from), [hashOf(from)]: randomBytes(32).toString('hex') };
  if (next[hashOf(to)] === hashOf(to)) delete next[hashOf(to)];
  if (aliasFile) {
    writeFileSync(`${aliasFile}.tmp`, JSON.stringify(next));
    renameSync(`${aliasFile}.tmp`, aliasFile);
  }
  aliases = next;
}

// dir: absolute app-data folder for sidecars (created on first save).
export function createAnnotationStore({ registry, dir }) {
  const fileOf = (key) => path.join(dir, `${key}.json`); // key is hex we computed, so no separator can appear
  let writes = Promise.resolve(); // saves run one at a time so an older one cannot land last
  let swept = false;
  // Safe to delete every temp file here: writes are serialised above and the app holds the single-instance lock.
  const sweepTemps = async () => {
    for (const f of await fs.readdir(dir)) if (/^\.opal-[0-9a-f]{12}\.tmp$/.test(f)) await fs.unlink(path.join(dir, f)).catch(() => {});
    swept = true;
  };

  return {
    async [CHANNELS.annotationsLoad]({ id, source }, { sender }) {
      const key = documentKeyOf(registry.lookup(id, sender.id).path);
      const file = source === 'previous' ? `${fileOf(key)}.prev` : fileOf(key);
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > LIMITS.MAX_SIDECAR_BYTES) throw new ContractError(ERROR_CODES.UNSUPPORTED_FILE, 'sidecar is not readable');
        return { documentKey: key, json: await fs.readFile(file, 'utf8') };
      } catch (err) {
        if (err?.code === 'ENOENT') return { documentKey: key, json: null };
        throw fail(err);
      }
    },

    [CHANNELS.annotationsSave]({ id, json, backup }, { sender }) {
      const rec = registry.lookup(id, sender.id);
      if (Buffer.byteLength(json, 'utf8') > LIMITS.MAX_SIDECAR_BYTES) throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'sidecar is too large');
      try { JSON.parse(json); } catch { throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, 'json is not valid JSON'); }
      const dest = fileOf(documentKeyOf(rec.path));
      const run = async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
          if (!swept) await sweepTemps();
          // A known-damaged file goes to .bak and must not replace the .prev the renderer may have just recovered from.
          // shortcut: .prev is a full copy per save (sidecars are small); upgrade to a hard link if big sidecars make saves slow.
          await fs.copyFile(dest, `${dest}${backup ? '.bak' : '.prev'}`).catch((err) => { if (err?.code !== 'ENOENT') throw err; });
        } catch (err) { throw fail(err); }
        await writeFileAtomic(dest, (fh) => fh.writeFile(json, 'utf8'));
        return { saved: true };
      };
      const result = writes.then(run);
      writes = result.catch(() => {});
      return result;
    },
  };
}
