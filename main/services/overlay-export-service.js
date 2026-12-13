// Main-process "export text overlays to a new PDF copy" behind document:exportOverlays (shared/contracts.js).
// Reads the registered original through its open handle, runs main/workers/pdf-lib-worker.js (task: 'overlays'),
// and writes the result atomically to a user-chosen new file (never the open original).
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { readOverlayAsset } from './overlay-store.js';
import { readSource, runWorker } from './pdf-export-service.js';

const { INVALID_ARGUMENT, NOT_FOUND, LIMIT_EXCEEDED } = ERROR_CODES;
const MAX_OVERLAYS = 10000;

let sharpLoader = null;
async function loadSharp() {
  if (sharpLoader) return sharpLoader;
  const mod = await import('sharp');
  sharpLoader = mod.default ?? mod;
  return sharpLoader;
}

function hasImageEdits(o) {
  if (o?.type !== 'image') return false;
  const c = o.crop;
  const cropped = Array.isArray(c) && c.length === 4 && (Math.abs(c[0]) > 1e-4 || Math.abs(c[1]) > 1e-4 || Math.abs(1 - c[2]) > 1e-4 || Math.abs(1 - c[3]) > 1e-4);
  const a = o.adjustments ?? {};
  const adjusted = (a.brightness ?? 100) !== 100 || (a.contrast ?? 100) !== 100 || (a.saturation ?? 100) !== 100 || (a.preset && a.preset !== 'none');
  return cropped || o.flipX === true || o.flipY === true || adjusted;
}

export async function bakeImageAsset(sharp, asset, o) {
  let pipe = sharp(Buffer.from(asset.bytes), { failOn: 'none' }).rotate();
  const meta = await pipe.metadata();
  const w = Math.max(1, meta.width || o.naturalWidth || 1);
  const h = Math.max(1, meta.height || o.naturalHeight || 1);

  if (Array.isArray(o.crop) && o.crop.length === 4) {
    const left = Math.max(0, Math.min(w - 1, Math.round(o.crop[0] * w)));
    const top = Math.max(0, Math.min(h - 1, Math.round(o.crop[1] * h)));
    const width = Math.max(1, Math.min(w - left, Math.round((o.crop[2] - o.crop[0]) * w)));
    const height = Math.max(1, Math.min(h - top, Math.round((o.crop[3] - o.crop[1]) * h)));
    if (width < w || height < h || left > 0 || top > 0) pipe = pipe.extract({ left, top, width, height });
  }
  if (o.flipX) pipe = pipe.flop();
  if (o.flipY) pipe = pipe.flip();

  const a = o.adjustments ?? {};
  const preset = a.preset ?? 'none';
  const brightness = ((a.brightness ?? 100) / 100) * (preset === 'vivid' ? 1.04 : 1);
  const saturation = ((a.saturation ?? 100) / 100) * (preset === 'vivid' ? 1.32 : 1);
  const contrast = ((a.contrast ?? 100) / 100) * (preset === 'vivid' ? 1.12 : preset === 'bw' ? 1.45 : 1);

  if (brightness !== 1 || (saturation !== 1 && preset !== 'grayscale' && preset !== 'bw')) {
    pipe = pipe.modulate({ brightness, saturation: preset === 'grayscale' || preset === 'bw' ? 1 : saturation });
  }
  if (contrast !== 1) pipe = pipe.linear(contrast, -(128 * (contrast - 1)));
  if (preset === 'grayscale' || preset === 'bw') pipe = pipe.grayscale();
  if (preset === 'sepia') {
    pipe = pipe.recomb([
      [0.393, 0.769, 0.189],
      [0.349, 0.686, 0.168],
      [0.272, 0.534, 0.131],
    ]);
  }
  const buf = asset.mime === 'image/png' ? await pipe.png().toBuffer() : await pipe.jpeg({ quality: 92 }).toBuffer();
  return { mime: asset.mime, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
}

export function createOverlayExportService({ registry, assetsDir }) {
  async function exportOverlays({ id, json, suggestedName }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    let overlays;
    try { overlays = JSON.parse(json)?.overlays; } catch { overlays = null; }
    if (!Array.isArray(overlays)) throw new ContractError(INVALID_ARGUMENT, 'json is not an overlay sidecar');
    if (overlays.length > MAX_OVERLAYS) throw new ContractError(LIMIT_EXCEEDED, 'too many overlays');

    const assets = {};
    let exportOverlaysList = overlays;
    if (assetsDir) {
      for (const o of overlays) {
        if ((o?.type !== 'image' && o?.type !== 'signature') || typeof o.assetId !== 'string' || !LIMITS.ID_PATTERN.test(o.assetId) || Object.hasOwn(assets, o.assetId)) continue;
        try { assets[o.assetId] = await readOverlayAsset(assetsDir, o.assetId); } catch { /* worker reports missing asset */ }
      }
      if (overlays.some(hasImageEdits)) {
        const sharp = await loadSharp().catch(() => null);
        if (sharp) {
          exportOverlaysList = await Promise.all(overlays.map(async (o) => {
            if (!hasImageEdits(o) || !assets[o.assetId]) return o;
            const key = `${o.assetId}__${o.id}`;
            try {
              assets[key] = await bakeImageAsset(sharp, assets[o.assetId], o);
              return { ...o, assetId: key, orientation: 1 };
            } catch {
              return o;
            }
          }));
        }
      }
    }

    const { name } = path.parse(rec.name);
    const base = suggestedName ?? `${name} overlays.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, { defaultPath: path.join(path.dirname(rec.path), base), filters: PDF_FILTER });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while exporting');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      const out = await runWorker({ task: 'overlays', source: await readSource(rec), overlays: exportOverlaysList, assets });
      await writeFileAtomic(dest, (fh) => fh.writeFile(out.bytes));
      return {
        canceled: false,
        name: path.basename(dest),
        size: out.bytes.byteLength,
        drawn: out.drawn,
        skipped: out.skipped,
        warnings: out.warnings.slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  return { [CHANNELS.documentExportOverlays]: exportOverlays };
}
