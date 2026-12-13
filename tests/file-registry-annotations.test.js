import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ContractError, ERROR_CODES } from '../shared/contracts.js';
import { createDocumentRegistry } from '../main/services/document-registry.js';
import { assertNotOriginal, createFileService, writeFileAtomic } from '../main/services/file-service.js';
import { createAnnotationStore } from '../main/services/annotation-store.js';
import { withTempDir, writePdfFile } from './helpers/pdf-fixtures.mjs';

const sender = { id: 101 };

test('document-registry opens valid PDFs, enforces duplicate-open policy, and rejects non-PDFs', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const pdfPath = path.join(dir, 'sample.pdf');
    await writePdfFile(pdfPath, { pages: 2 });

    const rec1 = await registry.open(pdfPath, sender.id);
    const rec2 = await registry.open(pdfPath, sender.id);
    assert.equal(rec1.id, rec2.id, 'opening the same file twice for the same owner reuses the handle');

    const info = await registry.describe(rec1);
    assert.equal(info.name, 'sample.pdf');
    assert.ok(info.size > 0);
    assert.equal('path' in info, false, 'DocumentInfo must never leak filesystem paths');

    const badPath = path.join(dir, 'not-a-pdf.pdf');
    await fs.writeFile(badPath, 'hello plain text', 'utf8');
    await assert.rejects(
      () => registry.open(badPath, sender.id),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.UNSUPPORTED_FILE,
    );
  });
});

test('file-service readRange returns exact slices, clamps EOF, and rejects out-of-bounds offset', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const pdfPath = path.join(dir, 'range.pdf');
    const raw = await writePdfFile(pdfPath, { pages: 1 });
    const rec = await registry.open(pdfPath, sender.id);
    const fileSvc = createFileService({ registry });

    const head = await fileSvc['document:readRange']({ id: rec.id, offset: 0, length: 5 }, { sender });
    assert.equal(head.offset, 0);
    assert.equal(Buffer.from(head.bytes).toString('ascii'), '%PDF-');
    assert.equal(head.eof, false);

    const tail = await fileSvc['document:readRange']({ id: rec.id, offset: raw.length - 4, length: 100 }, { sender });
    assert.equal(tail.bytes.length, 4);
    assert.equal(tail.eof, true);

    await assert.rejects(
      () => fileSvc['document:readRange']({ id: rec.id, offset: raw.length + 1, length: 10 }, { sender }),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
    );
  });
});

test('writeFileAtomic leaves no temp files and assertNotOriginal blocks overwriting open original', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const pdfPath = path.join(dir, 'orig.pdf');
    await writePdfFile(pdfPath, { pages: 1 });
    const rec = await registry.open(pdfPath, sender.id);

    const outPath = path.join(dir, 'atomic.txt');
    await writeFileAtomic(outPath, (fh) => fh.writeFile('clean-write', 'utf8'));
    assert.equal(await fs.readFile(outPath, 'utf8'), 'clean-write');

    const entries = await fs.readdir(dir);
    assert.equal(entries.some((name) => name.endsWith('.tmp')), false);

    await assert.rejects(
      () => assertNotOriginal(rec, pdfPath),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.FORBIDDEN,
    );
  });
});

test('annotation-store saves sidecars atomically and preserves .prev recovery copy', async (t) => {
  await withTempDir(t, async (dir) => {
    const registry = createDocumentRegistry({
      sessionFile: path.join(dir, 'session.json'),
      recentFile: path.join(dir, 'recent.json'),
    });
    t.after(() => registry.closeAll());

    const pdfPath = path.join(dir, 'annotated.pdf');
    await writePdfFile(pdfPath, { pages: 1 });
    const rec = await registry.open(pdfPath, sender.id);

    const store = createAnnotationStore({ registry, dir: path.join(dir, 'annotations') });
    const empty = await store['annotations:load']({ id: rec.id }, { sender });
    assert.equal(empty.json, null);

    const v1 = JSON.stringify({ version: 1, annotations: [{ id: 'a1' }] });
    const v2 = JSON.stringify({ version: 1, annotations: [{ id: 'a1' }, { id: 'a2' }] });
    await store['annotations:save']({ id: rec.id, json: v1 }, { sender });
    await store['annotations:save']({ id: rec.id, json: v2 }, { sender });

    const current = await store['annotations:load']({ id: rec.id }, { sender });
    const previous = await store['annotations:load']({ id: rec.id, source: 'previous' }, { sender });
    assert.equal(current.json, v2);
    assert.equal(previous.json, v1);

    assert.throws(
      () => store['annotations:save']({ id: rec.id, json: '{invalid-json' }, { sender }),
      (err) => err instanceof ContractError && err.code === ERROR_CODES.INVALID_ARGUMENT,
    );
  });
});
