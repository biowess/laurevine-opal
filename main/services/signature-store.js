// Main-process private local store for reusable visual signature images under userData/signatures/.
// Stores PNG/JPEG assets and an atomic index.json; never exposes filesystem paths or logs image contents.
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { fail, writeFileAtomic } from './file-service.js';
import { inspectImage, readOverlayAsset } from './overlay-store.js';

const { LIMIT_EXCEEDED, NOT_FOUND } = ERROR_CODES;
const MAX_SAVED_SIGNATURES = 50;

export function createSignatureStore({ dir }) {
  const indexFile = path.join(dir, 'index.json');
  let queue = Promise.resolve();

  const serializeQueue = (fn) => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };

  async function readIndex() {
    try {
      const raw = await fs.readFile(indexFile, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.signatures) ? parsed.signatures.filter((s) => s && typeof s.id === 'string' && LIMITS.ID_PATTERN.test(s.id)) : [];
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw fail(err);
    }
  }

  async function writeIndex(signatures) {
    await fs.mkdir(dir, { recursive: true });
    await writeFileAtomic(indexFile, (fh) => fh.writeFile(JSON.stringify({ version: 1, signatures }), 'utf8'));
  }

  return {
    async [CHANNELS.signaturesList]() {
      return { signatures: await readIndex() };
    },

    [CHANNELS.signaturesSave]({ bytes, label }) {
      return serializeQueue(async () => {
        const current = await readIndex();
        if (current.length >= MAX_SAVED_SIGNATURES) {
          throw new ContractError(LIMIT_EXCEEDED, `maximum of ${MAX_SAVED_SIGNATURES} saved signatures reached`);
        }
        const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const meta = inspectImage(buf);
        const id = `sig_${randomBytes(12).toString('hex')}`;
        const dest = path.join(dir, `${id}.${meta.ext}`);
        try {
          await fs.mkdir(dir, { recursive: true });
          await writeFileAtomic(dest, (fh) => fh.writeFile(buf));
        } catch (err) { throw fail(err); }
        const signature = {
          id,
          label: label || `Signature ${current.length + 1}`,
          mime: meta.mime,
          width: meta.width,
          height: meta.height,
          orientation: meta.orientation,
          created: Date.now(),
        };
        await writeIndex([signature, ...current]);
        return { signature };
      });
    },

    async [CHANNELS.signaturesRead]({ sigId }) {
      return readOverlayAsset(dir, sigId);
    },

    [CHANNELS.signaturesDelete]({ sigId }) {
      return serializeQueue(async () => {
        const current = await readIndex();
        const next = current.filter((s) => s.id !== sigId);
        let unlinked = false;
        for (const ext of ['png', 'jpg']) {
          try {
            await fs.unlink(path.join(dir, `${sigId}.${ext}`));
            unlinked = true;
          } catch (err) {
            if (err?.code !== 'ENOENT') throw fail(err);
          }
        }
        if (next.length === current.length && !unlinked) throw new ContractError(NOT_FOUND, 'saved signature not found');
        await writeIndex(next);
        return { deleted: true };
      });
    },
  };
}
