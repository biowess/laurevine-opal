// Pure screen-space geometry for the overlay layer (overlay-layer.js). No DOM, no repository: rects are [x0, y0, x1, y1] in the layer's
// scale-1 CSS px (y down), the space coordinates.js maps PDF rects into, so the result is correct at any zoom and page rotation.
export const MIN_PX = 16;

export const rotateAbout = ([x, y], [cx, cy], deg) => {
  const t = (deg * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t);
  const dx = x - cx, dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]; // CSS rotate(): clockwise on screen
};

/**
 * Resizes `rect` by dragging the corner `handle` (nw | ne | se | sw) to pointer `p`, keeping the rect's aspect ratio. The opposite corner
 * stays put: for a rotated box (CSS rotate about the centre, `deg`) the pointer is taken into the box's own frame and the result is shifted
 * back so that corner does not move on screen. `bounds` = [width, height] of the page keeps an unrotated box on the page.
 */
export function resizeLocked(rect, handle, p, deg = 0, bounds = null) {
  const [x0, y0, x1, y1] = rect;
  const bw = Math.max(1e-6, x1 - x0), bh = Math.max(1e-6, y1 - y0);
  const centre = [(x0 + x1) / 2, (y0 + y1) / 2];
  const sx = handle.includes('e') ? 1 : -1;
  const sy = handle.includes('s') ? 1 : -1;
  const anchor = [sx > 0 ? x0 : x1, sy > 0 ? y0 : y1];
  const q = deg ? rotateAbout(p, centre, -deg) : p;
  // Scale factor = projection of the pointer's offset from the anchor onto the box diagonal (smooth, never flips the aspect ratio).
  let s = (((q[0] - anchor[0]) * sx) * bw + ((q[1] - anchor[1]) * sy) * bh) / (bw * bw + bh * bh);
  const min = Math.max(MIN_PX / bw, MIN_PX / bh);
  let max = Infinity;
  if (bounds && !deg) max = Math.min((sx > 0 ? bounds[0] - anchor[0] : anchor[0]) / bw, (sy > 0 ? bounds[1] - anchor[1] : anchor[1]) / bh);
  s = Math.min(Math.max(s, min), Math.max(min, max));
  const w = bw * s, h = bh * s;
  const left = sx > 0 ? anchor[0] : anchor[0] - w;
  const top = sy > 0 ? anchor[1] : anchor[1] - h;
  let out = [left, top, left + w, top + h];
  if (deg) {
    const before = rotateAbout(anchor, centre, deg);
    const after = rotateAbout(anchor, [left + w / 2, top + h / 2], deg);
    const [dx, dy] = [before[0] - after[0], before[1] - after[1]];
    out = [out[0] + dx, out[1] + dy, out[2] + dx, out[3] + dy];
  }
  return out;
}
