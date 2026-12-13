import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from '@cantoo/pdf-lib';
import { ContractError, ERROR_CODES } from '../shared/contracts.js';
import { createProcessRunner } from '../main/services/process-runner.js';
import { createQpdfService } from '../main/services/qpdf-service.js';
import { compressFile } from '../main/services/compression-service.js';
import { startDecryptJob, startProtectJob } from '../main/services/security-service.js';
import { createDocumentRegistry } from '../main/services/document-registry.js';
import { withTempDir, writePdfFile } from './helpers/pdf-fixtures.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_ROOT = path.join(REPO_ROOT, 'resources', 'bin');
const sender = { id: 202 };

function makeRunner(dir) {
  return createProcessRunner({
    binRoot: BIN_ROOT,
    configDir: path.join(dir, 'tool-home'),
    onEvent: () => {},
  });
}

test('compressFile produces a valid non-empty PDF via bundled qpdf and preserves the original', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const srcPath = path.join(dir, 'input.pdf');
    const destPath = path.join(dir, 'compressed.pdf');
    const originalBytes = await writePdfFile(srcPath, { pages: 3 });

    const rec = await registry.open(srcPath, sender.id);
    const qpdf = createQpdfService(makeRunner(dir));
    const { job, originalSize } = await compressFile({ rec, dest: destPath, preset: 'balanced', qpdf });
    assert.equal(originalSize, originalBytes.length);

    const res = await job.done;
    assert.equal(res.error, undefined);
    assert.ok(res.output?.size > 0);

    const checkDoc = await PDFDocument.load(await fs.readFile(destPath));
    assert.equal(checkDoc.getPageCount(), 3);
    assert.deepEqual(await fs.readFile(srcPath), Buffer.from(originalBytes));
  });
});

test('compressFile refuses encrypted PDFs and refuses overwriting the open original', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const srcPath = path.join(dir, 'doc.pdf');
    await writePdfFile(srcPath, { pages: 1 });
    const rec = await registry.open(srcPath, sender.id);
    const qpdf = createQpdfService(makeRunner(dir));

    await assert.rejects(
      () => compressFile({ rec, dest: srcPath, preset: 'light', qpdf }),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.FORBIDDEN,
    );

    rec.encrypted = true;
    await assert.rejects(
      () => compressFile({ rec, dest: path.join(dir, 'out.pdf'), preset: 'light', qpdf }),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.UNSUPPORTED_FILE,
    );
  });
});

test('qpdf.check validates good PDFs and reports redacted errors on corrupted PDFs', async (t) => {
  await withTempDir(t, async (dir) => {
    const qpdf = createQpdfService(makeRunner(dir));
    const validPath = path.join(dir, 'valid.pdf');
    const badPath = path.join(dir, 'corrupt.pdf');
    await writePdfFile(validPath, { pages: 1 });
    await fs.writeFile(badPath, '%PDF-1.7\n%corrupted-body\n', 'utf8');

    const okRes = await qpdf.check(validPath).done;
    assert.equal(okRes.error, undefined);

    const badRes = await qpdf.check(badPath).done;
    assert.ok(badRes.error);
    assert.equal(badRes.error.code, ERROR_CODES.PROCESS_FAILED);
    assert.equal(badRes.error.message.includes(dir), false, 'error message must redact absolute directory paths');
  });
});

test('startProtectJob and startDecryptJob encrypt and decrypt a PDF round-trip via qpdf @-', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const plainPath = path.join(dir, 'plain.pdf');
    const encPath = path.join(dir, 'protected.pdf');
    const decPath = path.join(dir, 'unlocked.pdf');
    await writePdfFile(plainPath, { pages: 2 });

    const qpdf = createQpdfService(makeRunner(dir));
    const plainRec = await registry.open(plainPath, sender.id);

    const encJob = await startProtectJob({
      rec: plainRec,
      dest: encPath,
      userPassword: 'secret-pass',
      encryption: 'aes-256',
      allow: { print: true, copy: false, edit: false },
      qpdf,
    });
    const encRes = await encJob.done;
    assert.equal(encRes.error, undefined);

    await assert.rejects(
      async () => PDFDocument.load(await fs.readFile(encPath)),
      (err) => /encrypted/i.test(err?.message ?? ''),
    );

    const encRec = await registry.open(encPath, sender.id);
    const decJob = await startDecryptJob({
      rec: encRec,
      dest: decPath,
      password: 'secret-pass',
      qpdf,
    });
    const decRes = await decJob.done;
    assert.equal(decRes.error, undefined);

    const unlockedDoc = await PDFDocument.load(await fs.readFile(decPath));
    assert.equal(unlockedDoc.getPageCount(), 2);
  });
});
