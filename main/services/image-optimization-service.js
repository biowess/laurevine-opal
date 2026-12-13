// Main-process embedded-image optimization behind document:inspectImages and document:optimizeImages.
// Enumerates and extracts embedded images with pdfcpu 0.16.4, resizes/re-encodes eligible images
// with sharp 0.35.6, updates image objects on a temp PDF with pdfcpu, verifies with qpdf --check,
// and writes the final output atomically while preserving the original document.
import { dialog } from 'electron';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';
import { buildUpdateImageArgs, parseImagesList, skipReason } from './pdfcpu-service.js';
import { verifyPdf } from './qpdf-service.js';

const { NOT_FOUND, UNSUPPORTED_FILE, UNSUPPORTED_PLATFORM, CANCELLED } = ERROR_CODES;

const PRESET_OPTIONS = Object.freeze({
  balanced: Object.freeze({ maxDimension: 2048, quality: 82, format: 'preserve' }),
  strong: Object.freeze({ maxDimension: 1280, quality: 65, format: 'preserve' }),
});

const SUPPORTED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff']);
const JPEG_EXTS = new Set(['.jpg', '.jpeg']);

let sharpLoader = null;
async function loadSharp() {
  if (sharpLoader) return sharpLoader;
  try {
    const mod = await import('sharp');
    sharpLoader = mod.default ?? mod;
    return sharpLoader;
  } catch {
    throw new ContractError(UNSUPPORTED_PLATFORM, 'image engine unavailable (sharp could not be loaded)');
  }
}

function findExtractedFile(files, img) {
  if (!img.id) return { file: null, reason: 'image resource id is unknown' };
  const suffix = `_${img.page}_${img.id}.`.toLowerCase();
  const matches = files.filter((f) => f.toLowerCase().includes(suffix));
  if (matches.length === 0) return { file: null, reason: 'extracted image file was not found' };
  if (matches.length > 1) return { file: null, reason: 'extracted image mapping was ambiguous' };
  const file = matches[0];
  const ext = path.extname(file).toLowerCase();
  if (!SUPPORTED_EXTS.has(ext)) return { file: null, reason: `format ${ext || 'unknown'} is not supported for re-encoding` };
  return { file, reason: null };
}

function chooseOutputFormat(requestedFormat, sourceExt) {
  if (requestedFormat === 'jpeg') return 'jpeg';
  if (requestedFormat === 'png') return 'png';
  return JPEG_EXTS.has(sourceExt) ? 'jpeg' : 'png';
}

async function processOneImage(sharp, srcPath, outDir, img, opts) {
  const sourceExt = path.extname(srcPath).toLowerCase();
  const outFmt = chooseOutputFormat(opts.format, sourceExt);
  const outPath = path.join(outDir, `opt-${img.objNr}.${outFmt === 'jpeg' ? 'jpg' : 'png'}`);

  let pipeline = sharp(srcPath, { failOn: 'error' });
  if (opts.maxDimension > 0) {
    pipeline = pipeline.resize({
      width: opts.maxDimension,
      height: opts.maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }
  if (img.colorSpace === 'DeviceGray') pipeline = pipeline.grayscale();

  if (outFmt === 'jpeg') {
    pipeline = pipeline.jpeg({ quality: opts.quality, mozjpeg: true });
  } else {
    pipeline = pipeline.png({ compressionLevel: 9, palette: true, quality: opts.quality });
  }

  await pipeline.toFile(outPath);
  const [origStat, nextStat] = await Promise.all([fs.stat(srcPath), fs.stat(outPath)]);
  if (nextStat.size >= origStat.size) {
    await fs.unlink(outPath).catch(() => {});
    return { path: null, skippedReason: 're-encoded image was not smaller than the original' };
  }
  return { path: outPath, skippedReason: null };
}

async function copyFileToAtomicDest(srcPath, dest) {
  await writeFileAtomic(dest, async (outFh) => {
    const fh = await fs.open(srcPath, 'r');
    try {
      const buf = Buffer.alloc(1024 * 1024);
      let pos = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (bytesRead === 0) break;
        await outFh.writeFile(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } finally {
      await fh.close().catch(() => {});
    }
  });
}

export async function optimizeImagesFile({ rec, dest, preset, options, runner }) {
  if (rec.encrypted === true) {
    throw new ContractError(UNSUPPORTED_FILE, 'encrypted PDFs cannot be optimized; unlock a copy first');
  }
  await assertNotOriginal(rec, dest);
  const { size: originalSize } = await rec.fh.stat();
  const opts = PRESET_OPTIONS[preset] ?? options;

  const job = runner.start(async (ctx) => {
    ctx.track(rec.path, dest);
    const sharp = await loadSharp();
    ctx.progress(0.05, 'listing');

    const listRun = await ctx.exec('pdfcpu', ['images', 'list', rec.path]);
    const parsed = parseImagesList(listRun.stdout);
    const warnings = [];
    const eligible = [];
    let skippedCount = 0;

    for (const img of parsed) {
      const reason = skipReason(img);
      if (reason) {
        skippedCount += 1;
        if (warnings.length < LIMITS.MAX_WARNINGS) {
          warnings.push(`Skipped page ${img.page} obj ${img.objNr}: ${reason}.`);
        }
      } else {
        eligible.push(img);
      }
    }

    if (eligible.length === 0) {
      return {
        output: null,
        warnings: ['No safe supported images were found; output was not written.', ...warnings],
      };
    }

    const extractDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opal-img-extract-'));
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opal-img-work-'));
    ctx.track(extractDir, workDir);

    try {
      ctx.progress(0.2, 'extracting');
      await ctx.exec('pdfcpu', ['extract', '-mode', 'image', rec.path, extractDir]);
      const files = await fs.readdir(extractDir);

      const replacements = [];
      for (let i = 0; i < eligible.length; i += 1) {
        if (ctx.signal.aborted) throw new ContractError(CANCELLED, 'cancelled');
        const img = eligible[i];
        const mapped = findExtractedFile(files, img);
        if (!mapped.file) {
          skippedCount += 1;
          warnings.push(`Skipped page ${img.page} obj ${img.objNr}: ${mapped.reason}.`);
          continue;
        }
        ctx.progress(0.25 + (0.3 * (i + 1)) / eligible.length, 'reencoding');
        const processed = await processOneImage(sharp, path.join(extractDir, mapped.file), workDir, img, opts);
        if (!processed.path) {
          skippedCount += 1;
          warnings.push(`Skipped page ${img.page} obj ${img.objNr}: ${processed.skippedReason}.`);
          continue;
        }
        replacements.push({ img, file: processed.path });
      }

      if (replacements.length === 0) {
        return {
          output: null,
          warnings: ['No eligible image produced a smaller file; output was not written.', ...warnings],
        };
      }

      let currentPdf = rec.path;
      for (let i = 0; i < replacements.length; i += 1) {
        if (ctx.signal.aborted) throw new ContractError(CANCELLED, 'cancelled');
        const { img, file } = replacements[i];
        const nextPdf = path.join(workDir, `step-${i}.pdf`);
        ctx.progress(0.55 + (0.3 * (i + 1)) / replacements.length, 'updating');
        await ctx.exec('pdfcpu', buildUpdateImageArgs(currentPdf, file, nextPdf, img.objNr));
        if (currentPdf !== rec.path) await fs.unlink(currentPdf).catch(() => {});
        currentPdf = nextPdf;
      }

      ctx.progress(0.88, 'verifying');
      const checkNotes = await verifyPdf(ctx, currentPdf);
      if (ctx.signal.aborted) throw new ContractError(CANCELLED, 'cancelled');

      ctx.progress(0.95, 'saving');
      await copyFileToAtomicDest(currentPdf, dest);
      const { size } = await fs.stat(dest);
      const summary = `Updated ${replacements.length} image(s); skipped ${skippedCount} image(s).`;

      return {
        output: { name: path.basename(dest), size },
        warnings: [summary, ...checkNotes, ...warnings],
      };
    } finally {
      await Promise.all([
        fs.rm(extractDir, { recursive: true, force: true }).catch(() => {}),
        fs.rm(workDir, { recursive: true, force: true }).catch(() => {}),
      ]);
    }
  });

  return { job, originalSize };
}

export function createImageOptimizationService({ registry, pdfcpu, runner, registerJob }) {
  async function inspectImages(payload, { sender }) {
    const rec = registry.lookup(payload.id, sender.id);
    if (rec.encrypted === true) {
      throw new ContractError(UNSUPPORTED_FILE, 'encrypted PDFs cannot be inspected for image optimization; unlock a copy first');
    }

    const { size: originalSize } = await rec.fh.stat();
    const job = pdfcpu.listImages({ input: rec.path });
    const res = await job.done;
    if (res.error) throw new ContractError(res.error.code, res.error.message);

    const parsed = parseImagesList(res.data?.text ?? '');
    let eligible = 0;
    let skipped = 0;
    const items = [];

    for (const img of parsed) {
      const reason = skipReason(img);
      const isEligible = reason === null;
      if (isEligible) eligible += 1;
      else skipped += 1;
      if (items.length < LIMITS.MAX_IMAGE_SUMMARY_ITEMS) {
        items.push({ ...img, eligible: isEligible, reason });
      }
    }

    const warnings = [...(res.warnings ?? [])];
    if (parsed.length > LIMITS.MAX_IMAGE_SUMMARY_ITEMS) {
      warnings.push(`Preview summary capped at ${LIMITS.MAX_IMAGE_SUMMARY_ITEMS} of ${parsed.length} image entries.`);
    }
    if (parsed.length === 0) {
      warnings.push('No embedded XObject images were found. Inline images (if any) are not modified.');
    } else if (eligible === 0) {
      warnings.push('No safe supported images were found; all detected images would be skipped.');
    }

    return { originalSize, total: parsed.length, eligible, skipped, items, warnings };
  }

  async function optimizeImages(payload, { win, sender }) {
    const rec = registry.lookup(payload.id, sender.id);
    if (rec.encrypted === true) {
      throw new ContractError(UNSUPPORTED_FILE, 'encrypted PDFs cannot be optimized; unlock a copy first');
    }

    const { name } = path.parse(rec.name);
    const suggested = payload.suggestedName ?? `${name}-optimized.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), suggested),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');

    const dest = path.resolve(res.filePath);
    try {
      const { job, originalSize } = await optimizeImagesFile({ rec, dest, preset: payload.preset, options: payload.options, runner });
      registerJob?.(sender.id, job);
      return { canceled: false, jobId: job.jobId, originalSize };
    } catch (err) {
      throw fail(err);
    }
  }

  return {
    [CHANNELS.documentInspectImages]: inspectImages,
    [CHANNELS.documentOptimizeImages]: optimizeImages,
  };
}
