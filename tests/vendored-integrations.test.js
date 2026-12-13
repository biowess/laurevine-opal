import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from '@cantoo/pdf-lib';
import { FONTS } from '../shared/fonts.js';
import { createProcessRunner } from '../main/services/process-runner.js';
import { createPdfcpuService, parseImagesList, skipReason } from '../main/services/pdfcpu-service.js';
import { makePdfBytes, withTempDir, writePdfFile } from './helpers/pdf-fixtures.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_ROOT = path.join(REPO_ROOT, 'resources', 'bin');
const PDFJS_ROOT = path.join(REPO_ROOT, 'renderer', 'vendor', 'pdfjs');

test('pdfcpu parseImagesList, skipReason, and bundled pdfcpu binary integration', async (t) => {
  const sampleTable = [
    'Page Obj# Id  Type   Width Height ColorSpace Comp bpc Interp  Size  SMask ImgMask',
    '   1    5 Im0 image    800    600 DeviceRGB     3   8  -      120KB     -       -',
    '   2    9 Im1 image    400    300 DeviceCMYK    4   8  -       80KB     -       -',
    '   2   12 Im2 image    200    200 DeviceRGB     3   8  -       10KB   yes       -',
  ].join('\n');

  const parsed = parseImagesList(sampleTable);
  assert.equal(parsed.length, 3);
  assert.equal(skipReason(parsed[0]), null);
  assert.match(skipReason(parsed[1]), /color space DeviceCMYK/);
  assert.match(skipReason(parsed[2]), /mask/);

  await withTempDir(t, async (dir) => {
    const pdfPath = path.join(dir, 'sample.pdf');
    await writePdfFile(pdfPath, { pages: 1 });
    const runner = createProcessRunner({
      binRoot: BIN_ROOT,
      configDir: path.join(dir, 'tool-home'),
      onEvent: () => {},
    });
    const pdfcpu = createPdfcpuService(runner);
    const res = await pdfcpu.listImages({ input: pdfPath }).done;
    assert.equal(res.error, undefined);
    assert.equal(typeof res.data?.text, 'string');
  });
});

test('vendored pdfjs-dist module resolves and exports expected PDF.js APIs', async () => {
  const pdfjs = await import('../renderer/vendor/pdfjs/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../renderer/vendor/pdfjs/build/pdf.worker.mjs', import.meta.url).href;

  assert.equal(typeof pdfjs.getDocument, 'function');
  assert.equal(typeof pdfjs.PDFWorker, 'function');
  assert.ok(pdfjs.PasswordResponses && typeof pdfjs.PasswordResponses.INCORRECT_PASSWORD === 'number');
  assert.match(pdfjs.GlobalWorkerOptions.workerSrc, /pdf\.worker\.mjs$/);
});

test('vendored pdfjs-dist worker and decoder asset directories resolve and are non-empty', async () => {
  await fs.access(path.join(PDFJS_ROOT, 'build', 'pdf.mjs'));
  await fs.access(path.join(PDFJS_ROOT, 'build', 'pdf.worker.mjs'));
  await fs.access(path.join(PDFJS_ROOT, 'build', 'pdf.renderer.mjs')); // missing file = silent fallback to main-thread painting
  for (const dir of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
    const entries = await fs.readdir(path.join(PDFJS_ROOT, dir));
    assert.ok(entries.length > 0, `expected vendored pdfjs/${dir} to be non-empty`);
  }
});

test('bundled fonts and @cantoo/fontkit embed cleanly into PDFDocument', async () => {
  const fontkit = await import('@cantoo/fontkit');
  const defaultEntry = FONTS['TeX Gyre Heros'];
  const fontPath = path.join(REPO_ROOT, 'renderer', 'fonts', defaultEntry.dir, defaultEntry.files[0]);
  const fontBytes = await fs.readFile(fontPath);

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embedded = await doc.embedFont(fontBytes);
  const page = doc.addPage([200, 200]);
  page.drawText('Fontkit check', { x: 20, y: 100, size: 12, font: embedded });
  const saved = await doc.save();
  assert.ok(saved.length > 0);
});
