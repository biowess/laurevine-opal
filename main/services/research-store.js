// Main-process Research note sidecar store behind research:load / research:save (shared/contracts.js).
// Research notes live in app data (userData/research), one JSON file per document, named by the same stable key
// main derives from the file's canonical path (documentKeyOf). The renderer only passes a document handle.
// Sidecar files are written atomically through temporary files with .prev / .bak recovery backups.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { documentKeyOf } from './annotation-store.js';
import { fail, writeFileAtomic } from './file-service.js';

export function createResearchStore({ registry, dir }) {
  const fileOf = (key) => path.join(dir, `${key}.json`);
  let writes = Promise.resolve();
  let swept = false;

  const sweepTemps = async () => {
    for (const f of await fs.readdir(dir)) if (/^\.opal-[0-9a-f]{12}\.tmp$/.test(f)) await fs.unlink(path.join(dir, f)).catch(() => {});
    swept = true;
  };

  return {
    async [CHANNELS.researchLoad]({ id, source }, { sender }) {
      const key = documentKeyOf(registry.lookup(id, sender.id).path);
      const file = source === 'previous' ? `${fileOf(key)}.prev` : fileOf(key);
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > LIMITS.MAX_RESEARCH_SIDECAR_BYTES) {
          throw new ContractError(ERROR_CODES.UNSUPPORTED_FILE, 'research sidecar is not readable');
        }
        return { documentKey: key, json: await fs.readFile(file, 'utf8') };
      } catch (err) {
        if (err?.code === 'ENOENT') return { documentKey: key, json: null };
        throw fail(err);
      }
    },

    [CHANNELS.researchSave]({ id, json, backup }, { sender }) {
      const rec = registry.lookup(id, sender.id);
      if (Buffer.byteLength(json, 'utf8') > LIMITS.MAX_RESEARCH_SIDECAR_BYTES) {
        throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'research sidecar is too large');
      }
      try { JSON.parse(json); } catch { throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, 'json is not valid JSON'); }
      const dest = fileOf(documentKeyOf(rec.path));
      const run = async () => {
        try {
          await fs.mkdir(dir, { recursive: true });
          if (!swept) await sweepTemps();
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
