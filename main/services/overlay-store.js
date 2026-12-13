// Main-process overlay sidecar and image asset store behind overlays:* channels (shared/contracts.js).
// Mirrors annotation-store.js: one JSON file per document in app data keyed by SHA-256 of canonical path,
// written atomically via temp file + rename with .prev/.bak recovery. Image assets live in `assets/<assetId>.(png|jpg)`.
import { dialog } from 'electron';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { documentKeyOf } from './annotation-store.js';
import { fail, writeFileAtomic } from './file-service.js';

const { INVALID_ARGUMENT, LIMIT_EXCEEDED, NOT_FOUND, UNSUPPORTED_FILE } = ERROR_CODES;
const IMAGE_FILTER = [{ name: 'Images (PNG, JPEG)', extensions: ['png', 'jpg', 'jpeg'] }];
const MAX_DIM = 32768;
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function readExifOrientation(buf, tiff, end) {
  if (tiff + 8 > end) return 1;
  const endian = buf.toString('ascii', tiff, tiff + 2);
  if (endian !== 'II' && endian !== 'MM') return 1;
  const u16 = (o) => (endian === 'II' ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (endian === 'II' ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  if (u16(tiff + 2) !== 42) return 1;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = Math.min(u16(ifd), 128);
  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) break;
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) {
      const val = u16(entry + 8);
      return val >= 1 && val <= 8 ? val : 1;
    }
  }
  return 1;
}

export function inspectImage(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a && buf.toString('ascii', 12, 16) === 'IHDR') {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0 && width <= MAX_DIM && height <= MAX_DIM) {
      return { mime: 'image/png', ext: 'png', width, height, orientation: 1 };
    }
    throw new ContractError(UNSUPPORTED_FILE, 'PNG dimensions are invalid');
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let pos = 2;
    let width = 0;
    let height = 0;
    let orientation = 1;
    while (pos + 1 < buf.length) {
      while (pos < buf.length && buf[pos] === 0xff) pos += 1;
      if (pos >= buf.length) break;
      const marker = buf[pos];
      pos += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(pos);
      if (segLen < 2 || pos + segLen > buf.length) break;
      if (marker === 0xe1 && segLen >= 16 && buf.toString('ascii', pos + 2, pos + 8) === 'Exif\0\0') {
        orientation = readExifOrientation(buf, pos + 8, pos + segLen);
      } else if (SOF_MARKERS.has(marker) && segLen >= 7) {
        height = buf.readUInt16BE(pos + 3);
        width = buf.readUInt16BE(pos + 5);
      }
      pos += segLen;
      if (width > 0 && height > 0 && orientation !== 1) break;
    }
    if (width > 0 && height > 0 && width <= MAX_DIM && height <= MAX_DIM) {
      const swap = orientation >= 5 && orientation <= 8;
      return { mime: 'image/jpeg', ext: 'jpg', width: swap ? height : width, height: swap ? width : height, orientation };
    }
    throw new ContractError(UNSUPPORTED_FILE, 'JPEG dimensions could not be read');
  }
  throw new ContractError(UNSUPPORTED_FILE, 'only PNG and JPEG images are supported');
}

export async function readOverlayAsset(assetsDir, assetId) {
  for (const [ext, mime] of [['png', 'image/png'], ['jpg', 'image/jpeg']]) {
    const file = path.join(assetsDir, `${assetId}.${ext}`);
    const stat = await fs.stat(file).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(fail(err))));
    if (!stat) continue;
    if (!stat.isFile() || stat.size === 0 || stat.size > LIMITS.MAX_IMAGE_BYTES) {
      throw new ContractError(UNSUPPORTED_FILE, 'image asset is not readable');
    }
    const buf = await fs.readFile(file);
    return { mime, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  }
  throw new ContractError(NOT_FOUND, 'image asset not found');
}

export function createOverlayStore({ registry, dir }) {
  const fileOf = (key) => path.join(dir, `${key}.json`);
  const assetsDir = path.join(dir, 'assets');
  let writes = Promise.resolve();
  let swept = false;

  const sweepTemps = async () => {
    for (const f of await fs.readdir(dir)) if (/^\.opal-[0-9a-f]{12}\.tmp$/.test(f)) await fs.unlink(path.join(dir, f)).catch(() => {});
    swept = true;
  };

  return {
    async [CHANNELS.overlaysLoad]({ id, source }, { sender }) {
      const key = documentKeyOf(registry.lookup(id, sender.id).path);
      const file = source === 'previous' ? `${fileOf(key)}.prev` : fileOf(key);
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > LIMITS.MAX_OVERLAY_SIDECAR_BYTES) {
          throw new ContractError(ERROR_CODES.UNSUPPORTED_FILE, 'overlay sidecar is not readable');
        }
        return { documentKey: key, json: await fs.readFile(file, 'utf8') };
      } catch (err) {
        if (err?.code === 'ENOENT') return { documentKey: key, json: null };
        throw fail(err);
      }
    },

    [CHANNELS.overlaysSave]({ id, json, backup }, { sender }) {
      const rec = registry.lookup(id, sender.id);
      if (Buffer.byteLength(json, 'utf8') > LIMITS.MAX_OVERLAY_SIDECAR_BYTES) {
        throw new ContractError(ERROR_CODES.LIMIT_EXCEEDED, 'overlay sidecar is too large');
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

    async [CHANNELS.overlaysPickImage]({ id }, { win, sender }) {
      registry.lookup(id, sender.id);
      const res = await dialog.showOpenDialog(win ?? undefined, { properties: ['openFile'], filters: IMAGE_FILTER });
      if (res.canceled || !res.filePaths[0]) return { canceled: true };
      const chosen = path.resolve(res.filePaths[0]);
      let buf;
      try {
        const stat = await fs.stat(chosen);
        if (!stat.isFile() || stat.size === 0) throw new ContractError(UNSUPPORTED_FILE, 'selected image file is empty');
        if (stat.size > LIMITS.MAX_IMAGE_BYTES) {
          throw new ContractError(LIMIT_EXCEEDED, `image exceeds ${Math.round(LIMITS.MAX_IMAGE_BYTES / (1024 * 1024))} MiB limit`);
        }
        buf = await fs.readFile(chosen);
      } catch (err) { throw fail(err); }
      const meta = inspectImage(buf);
      const assetId = `img_${randomBytes(12).toString('hex')}`;
      const dest = path.join(assetsDir, `${assetId}.${meta.ext}`);
      try {
        await fs.mkdir(assetsDir, { recursive: true });
        await writeFileAtomic(dest, (fh) => fh.writeFile(buf));
      } catch (err) { throw fail(err); }
      return { canceled: false, assetId, mime: meta.mime, width: meta.width, height: meta.height, orientation: meta.orientation };
    },

    async [CHANNELS.overlaysReadImage]({ id, assetId }, { sender }) {
      registry.lookup(id, sender.id);
      return readOverlayAsset(assetsDir, assetId);
    },

    async [CHANNELS.overlaysSaveImageBytes]({ id, bytes }, { sender }) {
      registry.lookup(id, sender.id);
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const meta = inspectImage(buf);
      const assetId = `img_${randomBytes(12).toString('hex')}`;
      const dest = path.join(assetsDir, `${assetId}.${meta.ext}`);
      try {
        await fs.mkdir(assetsDir, { recursive: true });
        await writeFileAtomic(dest, (fh) => fh.writeFile(buf));
      } catch (err) { throw fail(err); }
      return { assetId, mime: meta.mime, width: meta.width, height: meta.height, orientation: meta.orientation };
    },
  };
}
