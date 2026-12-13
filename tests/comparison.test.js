import test from 'node:test';
import assert from 'node:assert/strict';
import { diffPages } from '../main/services/comparison-service.js';
import { comparePagePixels } from '../main/workers/visual-compare-worker.js';

test('diffPages detects modifications, additions, removals, and unmatched pages', () => {
  const result = diffPages({
    oldPages: ['alpha\nbeta\ngamma', 'removed page'],
    newPages: ['alpha\nbeta-edited\ngamma', 'removed page', 'brand new page'],
  });

  assert.equal(result.summary.modifications, 1);
  assert.equal(result.summary.additions, 1);
  assert.equal(result.summary.removals, 0);
  assert.equal(result.summary.totalChanges, 2);
  assert.equal(result.records[0].changeType, 'modification');
  assert.equal(result.records[0].page, 1);
  assert.equal(result.records[1].scope, 'page');
  assert.equal(result.records[1].newPage, 3);
});

test('comparePagePixels reports zero diff for identical frames and isolates changed regions', () => {
  const width = 32;
  const height = 32;
  const base = new Uint8Array(width * height * 4).fill(255);
  const changed = new Uint8Array(base);

  const same = comparePagePixels({ oldRgba: base, newRgba: base, width, height });
  assert.equal(same.diffPixels, 0);
  assert.equal(same.regions.length, 0);

  // Paint a 6x6 block near (4, 4)
  for (let y = 4; y < 10; y++) {
    for (let x = 4; x < 10; x++) {
      const idx = (y * width + x) * 4;
      changed[idx] = 0;
      changed[idx + 1] = 0;
      changed[idx + 2] = 0;
    }
  }

  const diff = comparePagePixels({ oldRgba: base, newRgba: changed, width, height });
  assert.equal(diff.diffPixels, 36);
  assert.equal(diff.regions.length, 1);
  assert.ok(diff.regions[0].pixelCount >= 36);
  assert.ok(diff.mask instanceof Uint8Array);
});
