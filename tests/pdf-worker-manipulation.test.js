import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { ContractError, ERROR_CODES } from '../shared/contracts.js';
import { runWorker } from '../main/services/pdf-export-service.js';
import { makePdfBytes } from './helpers/pdf-fixtures.mjs';

const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

test('pdf-lib worker pages op reorders and deletes pages with accurate pageMap', async () => {
  const sourceBytes = await makePdfBytes({ pages: 3 });

  const reordered = await runWorker({
    task: 'pages',
    source: toArrayBuffer(sourceBytes),
    op: 'reorder',
    order: [3, 1, 2],
  });
  assert.deepEqual(reordered.pageMap, [{ from: 3 }, { from: 1 }, { from: 2 }]);
  const reorderedDoc = await PDFDocument.load(reordered.bytes);
  assert.equal(reorderedDoc.getPageCount(), 3);

  const deleted = await runWorker({
    task: 'pages',
    source: toArrayBuffer(sourceBytes),
    op: 'delete',
    pages: [2],
  });
  assert.deepEqual(deleted.pageMap, [{ from: 1 }, { from: 3 }]);
  const deletedDoc = await PDFDocument.load(deleted.bytes);
  assert.equal(deletedDoc.getPageCount(), 2);
});

test('pdf-lib worker pages op rotates pages and inserts blank pages', async () => {
  const sourceBytes = await makePdfBytes({ pages: 2 });

  const rotated = await runWorker({
    task: 'pages',
    source: toArrayBuffer(sourceBytes),
    op: 'rotate',
    pages: [1],
    direction: 'cw',
  });
  const rotatedDoc = await PDFDocument.load(rotated.bytes);
  assert.equal(rotatedDoc.getPage(0).getRotation().angle, 90);
  assert.equal(rotatedDoc.getPage(1).getRotation().angle, 0);

  const withBlank = await runWorker({
    task: 'pages',
    source: toArrayBuffer(sourceBytes),
    op: 'insertBlank',
    pages: [1],
    side: 'after',
    size: [595.28, 841.89],
  });
  const blankDoc = await PDFDocument.load(withBlank.bytes);
  assert.equal(blankDoc.getPageCount(), 3);
  assert.deepEqual(withBlank.pageMap, [{ from: 1 }, { from: 0 }, { from: 2 }]);
});

test('pdf-lib worker merge combines selected pages from multiple PDFs', async () => {
  const docA = await makePdfBytes({ pages: 2, title: 'Doc A' });
  const docB = await makePdfBytes({ pages: 3, title: 'Doc B' });

  const merged = await runWorker({
    task: 'merge',
    sources: [
      { name: 'a.pdf', buffer: toArrayBuffer(docA), pages: [1, 2] },
      { name: 'b.pdf', buffer: toArrayBuffer(docB), pages: [2, 3] },
    ],
  });
  assert.equal(merged.pageCount, 4);
  const outDoc = await PDFDocument.load(merged.bytes);
  assert.equal(outDoc.getPageCount(), 4);
  assert.equal(outDoc.getTitle(), 'Doc A');
});

test('pdf-lib worker extract outputs only selected 1-based pages', async () => {
  const sourceBytes = await makePdfBytes({ pages: 4, title: 'Source' });

  const extracted = await runWorker({
    task: 'extract',
    source: toArrayBuffer(sourceBytes),
    pages: [2, 4],
  });
  assert.equal(extracted.pageCount, 2);
  const outDoc = await PDFDocument.load(extracted.bytes);
  assert.equal(outDoc.getPageCount(), 2);
});

test('pdf-lib worker embeds annotations, updates metadata, and rejects corrupted PDFs', async () => {
  const sourceBytes = await makePdfBytes({ pages: 1 });

  const exported = await runWorker({
    source: toArrayBuffer(sourceBytes),
    records: [
      {
        id: 'annot_1234',
        pageIndex: 0,
        type: 'highlight',
        geometry: { rects: [[20, 300, 120, 320]] },
        text: 'Key passage',
        author: 'Reviewer',
        color: '#ffeb3b',
        opacity: 0.5,
      },
    ],
  });
  assert.equal(exported.embedded, 1);
  assert.equal(exported.skipped, 0);
  const annotatedDoc = await PDFDocument.load(exported.bytes);
  const annots = annotatedDoc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  assert.ok(annots && annots.size() === 1, 'exported page should contain 1 embedded annotation');

  const meta = await runWorker({
    task: 'metadata',
    source: toArrayBuffer(sourceBytes),
    updates: { title: 'Updated Title', author: 'Opal QA' },
  });
  const metaDoc = await PDFDocument.load(meta.bytes, { updateMetadata: false });
  assert.equal(metaDoc.getTitle(), 'Updated Title');
  assert.equal(metaDoc.getAuthor(), 'Opal QA');

  const corrupt = new TextEncoder().encode('not a pdf file').buffer;
  await assert.rejects(
    () => runWorker({ task: 'extract', source: corrupt, pages: [1] }),
    (err) => err instanceof ContractError && err.code === ERROR_CODES.UNSUPPORTED_FILE,
  );
});
