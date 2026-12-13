// pdfcpu adapter: image list / extract / update only (TOOL_OPERATIONS.pdfcpu). Fixed argument shapes, validated
// values, jobs from the process runner. Results carry main-side `data` (never sent to the renderer).
// The argument shapes follow pdfcpu's documented CLI (`images list`, `extract -mode image`, `images update`) as
// recalled for 0.16.4; they were not run or checked against the binary yet.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContractError, ERROR_CODES, LIMITS, pageRange } from '../../shared/contracts.js';
import { assertPath } from './process-runner.js';
import { verifyPdf } from './qpdf-service.js';

// DEPENDENCIES.md safety contract: update only plain single-reference images in these color spaces.
export const SAFE_COLOR_SPACES = Object.freeze(['DeviceGray', 'DeviceRGB']);

const FALSE_MASK_TOKENS = new Set(['-', 'false', 'no', 'n', '0', 'none', 'n/a']);

function isMaskPresent(token) {
  if (token === undefined) return undefined;
  return !FALSE_MASK_TOKENS.has(String(token).trim().toLowerCase());
}

function findColumnIndex(headers, candidates) {
  return headers.findIndex((h) => candidates.includes(h));
}

// Parses `pdfcpu images list` table output into structured image records.
// Missing or ambiguous fields remain undefined/unsafe so skipReason() never guesses.
export function parseImagesList(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let cols = null;
  const rows = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^[-=|+:\s]+$/.test(line)) continue;
    const tokens = line.split(/\s+/);
    const lower = tokens.map((t) => t.toLowerCase());

    if (!cols) {
      const pageIdx = findColumnIndex(lower, ['page', 'pg']);
      const objIdx = findColumnIndex(lower, ['obj#', 'objnr', 'obj']);
      if (pageIdx !== -1 && objIdx !== -1) {
        cols = {
          page: pageIdx,
          objNr: objIdx,
          id: findColumnIndex(lower, ['id', 'name']),
          softMask: findColumnIndex(lower, ['softmask', 'smask']),
          imgMask: findColumnIndex(lower, ['imgmask', 'imagemask', 'mask']),
          width: findColumnIndex(lower, ['width', 'w']),
          height: findColumnIndex(lower, ['height', 'h']),
          colorSpace: findColumnIndex(lower, ['colorspace', 'cs']),
          size: findColumnIndex(lower, ['size']),
        };
      }
      continue;
    }

    const page = Number.parseInt(tokens[cols.page], 10);
    const objNr = Number.parseInt(tokens[cols.objNr], 10);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(objNr) || objNr < 1) continue;

    const smask = cols.softMask !== -1 ? isMaskPresent(tokens[cols.softMask]) : undefined;
    const imask = cols.imgMask !== -1 ? isMaskPresent(tokens[cols.imgMask]) : undefined;
    const hasMask = (smask === undefined && imask === undefined)
      ? undefined
      : (smask === true || imask === true);

    const width = cols.width !== -1 ? Number.parseInt(tokens[cols.width], 10) : NaN;
    const height = cols.height !== -1 ? Number.parseInt(tokens[cols.height], 10) : NaN;

    rows.push({
      page,
      objNr,
      id: cols.id !== -1 ? (tokens[cols.id] || null) : null,
      width: Number.isSafeInteger(width) && width > 0 ? width : null,
      height: Number.isSafeInteger(height) && height > 0 ? height : null,
      colorSpace: cols.colorSpace !== -1 ? (tokens[cols.colorSpace] || 'unknown') : 'unknown',
      hasMask,
      sizeText: cols.size !== -1 ? (tokens[cols.size] || null) : null,
      references: 0,
    });
  }

  const counts = new Map();
  for (const r of rows) counts.set(r.objNr, (counts.get(r.objNr) ?? 0) + 1);
  for (const r of rows) r.references = counts.get(r.objNr) ?? 0;
  return rows;
}

export function buildUpdateImageArgs(input, replacement, output, objNr) {
  return ['images', 'update', input, replacement, output, String(objNr)];
}

// null when the image may be updated, else the reason it is skipped. Describes one image from a (future) parse of
// `images list`: { objNr, colorSpace, hasMask, references }. Missing facts count as unsafe.
export function skipReason(img) {
  if (img.hasMask !== false) return 'it has, or may have, a mask (/SMask, /Mask or stencil)';
  if (!SAFE_COLOR_SPACES.includes(img.colorSpace)) return `color space ${img.colorSpace ?? 'unknown'} is not supported`;
  if (img.references !== 1) return 'its image object is shared or its use is unknown';
  return null;
}

export function createPdfcpuService(runner) {
  const pagesArgs = (pages, flag) => (pages === undefined ? [] : [flag, pageRange(pages)]);

  return Object.freeze({
    // data: { text } is pdfcpu's own listing, redacted and size-bounded; parsing it is the caller's job.
    listImages({ input, pages }) {
      const file = assertPath(input, 'input');
      const args = ['images', 'list', ...pagesArgs(pages, '-pages'), file];
      return runner.start(async (ctx) => {
        ctx.track(file);
        const r = await ctx.exec('pdfcpu', args);
        const cut = Buffer.byteLength(r.stdout) >= LIMITS.MAX_PROCESS_OUTPUT_BYTES;
        return { output: null, warnings: cut ? ['The image listing was cut at the size limit.'] : [], data: { text: r.stdout } };
      });
    },

    // Extracts embedded images into a new private temp folder. data: { dir, files }. The caller owns and removes dir.
    // shortcut: no cap on extracted bytes (a hostile PDF can inflate); add one when the compression task sets volumes.
    extractImages({ input, pages }) {
      const file = assertPath(input, 'input');
      const range = pagesArgs(pages, '-pages');
      return runner.start(async (ctx) => {
        ctx.track(file);
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opal-img-'));
        ctx.track(dir);
        try {
          await ctx.exec('pdfcpu', ['extract', '-mode', 'image', ...range, file, dir]);
          const files = (await fs.readdir(dir)).sort();
          return { output: null, warnings: files.length ? [] : ['No embedded images were found.'], data: { dir, files } };
        } catch (err) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
      });
    },

    // Replaces one image object with `image` (a main-side file). `target` is checked against skipReason first; an
    // unsafe image starts a job that runs nothing, ends with a warning naming the reason, and writes no output.
    updateImage({ input, image, output, target }) {
      const file = assertPath(input, 'input');
      const replacement = assertPath(image, 'image');
      const objNr = target?.objNr;
      if (!Number.isSafeInteger(objNr) || objNr < 1 || objNr > 99999999) throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, 'target.objNr must be a positive integer');
      const reason = skipReason(target);
      if (reason) {
        return runner.start(async () => ({ output: null, warnings: [`Image object ${objNr} was skipped: ${reason}.`], data: { skipped: true, reason } }));
      }
      return runner.start(async (ctx) => {
        ctx.track(replacement);
        const run = await ctx.produce({
          tool: 'pdfcpu', dest: output, inputs: [file], verify: verifyPdf,
          build: (tmp) => buildUpdateImageArgs(file, replacement, tmp, objNr),
        });
        return { output: run.output, warnings: run.notes, data: { skipped: false } };
      });
    },
  });
}
