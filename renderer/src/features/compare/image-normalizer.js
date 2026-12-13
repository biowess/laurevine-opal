// Normalizes PDF.js page viewports and renders pages to equal-sized white-backed RGBA buffers.
// Respects /Rotate and default page boxes without stretching mismatched page dimensions.

export const DEFAULT_COMPARE_SCALE = 1.5;
export const MAX_COMPARE_PIXELS = 2048 * 2048;

const normalizeRotation = (deg) => (((Math.round(deg) || 0) % 360) + 360) % 360;

function defaultCreateCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Computes a common render scale and padded pixel dimensions for a corresponding page pair. */
export function computeNormalizedPairLayout(oldVp1, newVp1, { scale = DEFAULT_COMPARE_SCALE, maxPixels = MAX_COMPARE_PIXELS } = {}) {
  if (!(oldVp1?.width > 0 && oldVp1?.height > 0 && newVp1?.width > 0 && newVp1?.height > 0)) {
    throw new Error('INVALID_ARGUMENT: page viewport has invalid dimensions');
  }
  const requestedScale = Number.isFinite(scale) && scale > 0 ? scale : DEFAULT_COMPARE_SCALE;
  const maxW1 = Math.max(oldVp1.width, newVp1.width);
  const maxH1 = Math.max(oldVp1.height, newVp1.height);
  const effectiveScale = Math.min(requestedScale, Math.sqrt(maxPixels / (maxW1 * maxH1)));

  const oldWidth = Math.max(1, Math.floor(oldVp1.width * effectiveScale));
  const oldHeight = Math.max(1, Math.floor(oldVp1.height * effectiveScale));
  const newWidth = Math.max(1, Math.floor(newVp1.width * effectiveScale));
  const newHeight = Math.max(1, Math.floor(newVp1.height * effectiveScale));

  const oldRot = normalizeRotation(oldVp1.rotation);
  const newRot = normalizeRotation(newVp1.rotation);

  return {
    scale: effectiveScale,
    requestedScale,
    oldWidth,
    oldHeight,
    newWidth,
    newHeight,
    targetWidth: Math.max(oldWidth, newWidth),
    targetHeight: Math.max(oldHeight, newHeight),
    sizeMismatch: Math.abs(oldVp1.width - newVp1.width) > 0.5 || Math.abs(oldVp1.height - newVp1.height) > 0.5,
    rotationMismatch: oldRot !== newRot,
    oldDimensions: { width: oldVp1.width, height: oldVp1.height, rotation: oldRot },
    newDimensions: { width: newVp1.width, height: newVp1.height, rotation: newRot },
  };
}

/** Renders a PDF.js page proxy at `scale` onto a white-backed (targetWidth x targetHeight) RGBA buffer. */
export async function renderPageToNormalizedRgba(pageProxy, {
  scale,
  targetWidth,
  targetHeight,
  createCanvas = defaultCreateCanvas,
  signal,
} = {}) {
  if (signal?.aborted) throw Object.assign(new Error('CANCELLED: comparison cancelled'), { name: 'AbortError' });

  const vp = pageProxy.getViewport({ scale });
  const renderW = Math.max(1, Math.floor(vp.width));
  const renderH = Math.max(1, Math.floor(vp.height));

  const renderCanvas = createCanvas(renderW, renderH);
  const targetCanvas = createCanvas(targetWidth, targetHeight);
  let task = null;
  const onAbort = () => { task?.cancel?.(); };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    task = pageProxy.render({ canvas: renderCanvas, viewport: vp });
    await task.promise;
    if (signal?.aborted) throw Object.assign(new Error('CANCELLED: comparison cancelled'), { name: 'AbortError' });

    const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(renderCanvas, 0, 0);

    const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
    return new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    renderCanvas.width = 0;
    renderCanvas.height = 0;
    targetCanvas.width = 0;
    targetCanvas.height = 0;
  }
}
