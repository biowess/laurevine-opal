import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dialog } from 'electron';
import { PDFDocument } from '@cantoo/pdf-lib';
import { CHANNELS, validateJobEvent } from '../shared/contracts.js';
import { createProcessRunner } from '../main/services/process-runner.js';
import { createQpdfService } from '../main/services/qpdf-service.js';
import { createSplitService } from '../main/services/split-service.js';
import { createDocumentRegistry } from '../main/services/document-registry.js';
import { withTempDir, writePdfFile } from './helpers/pdf-fixtures.mjs';

const BIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'bin');
const sender = { id: 303, once: () => {}, on: () => {} };

async function setup(t, dir, pages, outputs, onEvent = () => {}) {
  const registry = createDocumentRegistry({ sessionFile: path.join(dir, 's.json'), recentFile: path.join(dir, 'r.json') });
  t.after(() => registry.closeAll());
  const src = path.join(dir, 'input.pdf');
  await writePdfFile(src, { pages });
  const rec = await registry.open(src, sender.id);
  const out = path.join(dir, 'out');
  await fs.mkdir(out);
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: [out] }));
  const events = [];
  let job;
  const runner = createProcessRunner({ binRoot: BIN_ROOT, configDir: path.join(dir, 'home'), onEvent: (e) => { events.push(validateJobEvent(e)); onEvent(e, job); } });
  const service = createSplitService({ registry, qpdf: createQpdfService(runner), registerJob: (_o, j) => { job = j; } });
  const res = await service[CHANNELS.documentSplit]({ id: rec.id, outputs }, { sender });
  assert.equal(res.jobId, job.jobId);
  const done = await job.done;
  return { out, events, done };
}
const parts = (count, size) => Array.from({ length: count }, (_, i) => ({ name: `p-${i + 1}.pdf`, pages: Array.from({ length: size }, (_, k) => i * size + k + 1) }));

test('split writes every part (30 pages into 15), with progress and no temp files', async (t) => {
  await withTempDir(t, async (dir) => {
    const { out, events } = await setup(t, dir, 30, parts(15, 2));
    const result = events.at(-1);
    assert.equal(result.type, 'result');
    assert.deepEqual(result.summary, { total: 15, succeeded: 15, failures: [] });
    assert.deepEqual(events.filter((e) => e.stage?.includes('/')).map((e) => e.stage), Array.from({ length: 15 }, (_, i) => `${i}/15`));
    const names = await fs.readdir(out);
    assert.equal(names.length, 15);
    assert.equal((await PDFDocument.load(await fs.readFile(path.join(out, 'p-15.pdf')))).getPageCount(), 2);
  });
});

test('cancelling a split keeps finished parts and leaves no temp files', async (t) => {
  await withTempDir(t, async (dir) => {
    const { out, events } = await setup(t, dir, 40, parts(40, 1), (e, job) => { if (e.stage === '3/40') job.cancel(); });
    const { summary } = events.at(-1);
    assert.equal(summary.succeeded, 3);
    assert.deepEqual(summary.failures, []);
    assert.deepEqual((await fs.readdir(out)).sort(), ['p-1.pdf', 'p-2.pdf', 'p-3.pdf']);
  });
});

test('one bad part is reported and the others are still written', async (t) => {
  await withTempDir(t, async (dir) => {
    const outputs = [...parts(2, 1), { name: 'bad.pdf', pages: [99] }, { name: 'last.pdf', pages: [3] }];
    const { out, events } = await setup(t, dir, 3, outputs);
    const { summary } = events.at(-1);
    assert.equal(summary.succeeded, 3);
    assert.equal(summary.failures[0].name, 'bad.pdf');
    assert.ok(!summary.failures[0].error.includes(dir));
    assert.equal((await fs.readdir(out)).length, 3);
  });
});
