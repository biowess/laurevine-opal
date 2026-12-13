// Main-process worker for pixelmatch@8.0.0 visual page comparison and diff-region grouping.
// Runs in a Node worker_threads Worker (invoked by comparison-service.js) to keep pixel work off the main/UI threads.
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import pixelmatch from 'pixelmatch';

const CELL_SIZE = 16;
const DIFF_COLOR = [220, 38, 38]; // red for changed/removed pixels
const DIFF_COLOR_ALT = [22, 163, 74]; // green for darker additions in revised page

/** Groups non-transparent diff-mask pixels into 8-connected coarse-grid bounding regions. */
export function extractDiffRegions(mask, width, height, { minRegionPixels = 4, maxRegions = 100 } = {}) {
  const cols = Math.ceil(width / CELL_SIZE);
  const rows = Math.ceil(height / CELL_SIZE);
  const cellCount = cols * rows;
  const counts = new Uint32Array(cellCount);
  const minX = new Uint16Array(cellCount).fill(0xffff);
  const minY = new Uint16Array(cellCount).fill(0xffff);
  const maxX = new Uint16Array(cellCount);
  const maxY = new Uint16Array(cellCount);

  for (let y = 0; y < height; y++) {
    const cy = (y / CELL_SIZE) | 0;
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[(rowBase + x) * 4 + 3] === 0) continue;
      const cell = cy * cols + ((x / CELL_SIZE) | 0);
      counts[cell]++;
      if (x < minX[cell]) minX[cell] = x;
      if (x > maxX[cell]) maxX[cell] = x;
      if (y < minY[cell]) minY[cell] = y;
      if (y > maxY[cell]) maxY[cell] = y;
    }
  }

  const visited = new Uint8Array(cellCount);
  const queue = [];
  const regions = [];

  for (let start = 0; start < cellCount; start++) {
    if (counts[start] === 0 || visited[start]) continue;
    visited[start] = 1;
    queue.push(start);
    let pixelCount = 0;
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;

    for (let head = 0; head < queue.length; head++) {
      const idx = queue[head];
      pixelCount += counts[idx];
      if (minX[idx] < x0) x0 = minX[idx];
      if (minY[idx] < y0) y0 = minY[idx];
      if (maxX[idx] > x1) x1 = maxX[idx];
      if (maxY[idx] > y1) y1 = maxY[idx];

      const cx = idx % cols;
      const cy = (idx / cols) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= cols || (dx === 0 && dy === 0)) continue;
          const nIdx = ny * cols + nx;
          if (counts[nIdx] > 0 && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }
    }
    queue.length = 0;

    if (pixelCount < minRegionPixels) continue;
    const rw = x1 - x0 + 1;
    const rh = y1 - y0 + 1;
    regions.push({
      x: x0,
      y: y0,
      width: rw,
      height: rh,
      nx: x0 / width,
      ny: y0 / height,
      nw: rw / width,
      nh: rh / height,
      pixelCount,
    });
  }

  regions.sort((a, b) => a.y - b.y || a.x - b.x);
  const regionsTruncated = regions.length > maxRegions;
  const bounded = regionsTruncated ? regions.slice(0, maxRegions) : regions;
  return {
    regions: bounded.map((r, id) => ({ id, ...r })),
    regionsTruncated,
  };
}

/** Runs pixelmatch@8.0.0 on two equal-sized RGBA buffers and returns metrics, regions, and optional mask. */
export function comparePagePixels({ oldRgba, newRgba, width, height, options = {} }) {
  const threshold = Number.isFinite(options.threshold) ? options.threshold : 0.1;
  const includeAA = Boolean(options.includeAA);
  const alpha = Number.isFinite(options.alpha) ? options.alpha : 0.1;
  const includeMask = options.includeMask !== false;
  const minRegionPixels = Number.isSafeInteger(options.minRegionPixels) ? options.minRegionPixels : 4;
  const maxRegions = Number.isSafeInteger(options.maxRegions) ? options.maxRegions : 100;

  const diffOut = new Uint8Array(width * height * 4);
  const diffPixels = pixelmatch(oldRgba, newRgba, diffOut, width, height, {
    threshold,
    includeAA,
    alpha,
    diffMask: true,
    diffColor: DIFF_COLOR,
    diffColorAlt: DIFF_COLOR_ALT,
  });

  const totalPixels = width * height;
  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  const { regions, regionsTruncated } = diffPixels > 0
    ? extractDiffRegions(diffOut, width, height, { minRegionPixels, maxRegions })
    : { regions: [], regionsTruncated: false };

  return {
    diffPixels,
    totalPixels,
    diffRatio,
    changed: diffPixels > 0,
    regions,
    regionsTruncated,
    mask: includeMask && diffPixels > 0 ? diffOut : null,
  };
}

if (!isMainThread && parentPort) {
  try {
    const result = comparePagePixels(workerData);
    const transfer = result.mask ? [result.mask.buffer] : [];
    parentPort.postMessage({ ok: true, result }, transfer);
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err?.message ?? 'visual comparison failed' });
  }
}
