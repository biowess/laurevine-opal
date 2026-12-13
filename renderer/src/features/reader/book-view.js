// Reading mode "Book view": a two-page spread with a WebGL2 page curl. Pages are rasterised at their exact on-screen device-pixel
// size (flat pages map one texel to one pixel); mipmaps, anisotropy and MSAA keep the turning page sharp without shimmer.
import { clamp, h, qs } from '../../core/dom.js';
import { renderPageAtScale } from '../../pdf/page-renderer.js';
import { icon } from '../../ui/icons.js';

const COLS = 128, ROWS = 160, SIDE = 64, TOP = 24, BOTTOM = 56; // margins in CSS px; BOTTOM clears the HUD
const CURL = 0.14, SPRING = 11; // curl radius as a share of page width; stiffness of the released page
// The leaf is wrapped round a cylinder along the fold line dot(P, n) = c, so paper never stretches. P is in page pixels: x out from
// the spine on the turning side, y down.
const VS = `#version 300 es
in vec2 p; uniform vec2 view, spine, size, n; uniform float side, turn, c, r; uniform bool leaf;
out vec2 uv, at; out float th;
void main() {
  vec2 P = p * size; at = vec2(P.x * side * turn, P.y);
  float q = leaf ? dot(P, n) - c : 0., z = 0.; th = 0.;
  if (q > 0.) {
    float rr = max(r, 1e-3), arc = 3.14159265 * rr; th = min(q / rr, 3.14159265);
    P += n * ((q < arc ? rr * sin(th) : arc - q) - q); z = rr * (1. - cos(th));
  }
  float d = size.x * 6., w = (d - z) / d;
  uv = p;
  gl_Position = vec4((spine / view * 2. - 1.) * vec2(1, -1) * w + vec2(side * P.x, .5 * size.y - P.y) * 2. / view, -(z + max(q, 0.) * .01) / d * w, w);
}`;
const FS = `#version 300 es
precision highp float;
in vec2 uv, at; in float th; uniform sampler2D front, back; uniform vec2 n, size; uniform float c, r, dark; uniform bool leaf; out vec4 o;
void main() {
  vec3 col = gl_FrontFacing ? texture(front, uv, -.5).rgb : texture(back, vec2(1. - uv.x, uv.y), -.5).rgb;
  float l = 1. - .1 * exp(-uv.x * 30.) - .2 * sin(th);
  if (!leaf && dark > 0.) { // soft shadow beside the fold and around the lifted flap
    float q = dot(at, n) - c, soft = size.x * .07;
    vec2 Q = at + n * (3.14159265 * r - 2. * q);
    l -= dark * (q > r ? exp((r - q) / soft) : 1. - smoothstep(0., soft, length(max(max(-Q, Q - size), 0.))));
  }
  o = vec4(col * l, 1);
}`;

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/; // Hebrew, Arabic and related scripts
const directions = new WeakMap(); // pdf -> Promise<boolean>

// Right-to-left book? The PDF's own viewer preference wins, then the majority of letters on pages sampled across it.
async function readsRtl(pdf) {
  if ((await pdf.getViewerPreferences())?.Direction === 'R2L') return true;
  const n = Math.min(12, pdf.numPages);
  const texts = await Promise.all(Array.from({ length: n }, async (_, i) => (await pdf.getPage(1 + Math.floor((i * pdf.numPages) / n))).getTextContent()));
  const letters = texts.flatMap((c) => c.items.map((item) => item.str ?? '')).join('').match(/\p{L}/gu);
  if (letters) return letters.filter((ch) => RTL.test(ch)).length > letters.length / 2;
  const { info } = await pdf.getMetadata(); // scanned pages: nothing to read, so go by the declared language or title
  return /^(ar|he|iw|fa|ur|yi)\b/i.test(info?.Language ?? '') || RTL.test(info?.Title ?? '');
}

/** Opens the book over the Reader canvas; returns close(), which returns a page number of the spread on screen. close.ready settles once a spread is drawn. Throws without WebGL2. */
export function openBook({ pdf, size, page, onPage, onLost }) {
  const canvas = h('canvas', { class: 'book__gl', 'aria-hidden': 'true' });
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl) throw new Error('WebGL2 is not available');
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = Object.fromEntries(['view', 'spine', 'size', 'n', 'side', 'turn', 'c', 'r', 'leaf', 'front', 'back', 'dark'].map((n) => [n, gl.getUniformLocation(prog, n)]));
  gl.uniform1i(U.front, 0); gl.uniform1i(U.back, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const verts = [], tris = [];
  for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= COLS; i++) verts.push(i / COLS, j / ROWS);
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    const a = j * (COLS + 1) + i, b = a + COLS + 1;
    tris.push(a, b, a + 1, b, b + 1, a + 1);
  }
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(tris), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');

  const count = pdf.numPages, last = Math.floor(count / 2);
  const cache = new Map(); // page number -> { ready, tex }
  let flow = 1, closed = false; // flow -1: right-to-left, everything mirrored
  let drawn; const painted = new Promise((resolve) => { drawn = resolve; }); // settles at the first finished spread, or on close
  let at = Math.floor(page / 2), turn = null, raf = 0, timer = 0, gen = 0, busy = false, pw = 0, ph = 0, spine = [0, 0];

  const nav = (side, ic) => h('button', { class: `book__nav book__nav--${ic}`, type: 'button', onclick: () => flip(side * flow) }, icon(`chevron-${ic}`));
  const leftNav = nav(-1, 'left'), rightNav = nav(1, 'right');
  let prev = leftNav, next = rightNav;
  const shade = h('div', { class: 'book__shadow' });
  const idle = h('canvas', { class: 'book__gl', 'aria-hidden': 'true' });
  const root = h('div', { class: 'book', tabindex: '-1', role: 'group', 'aria-label': 'Book view' }, shade, idle, canvas, leftNav, rightNav);
  // A live WebGL layer can blink when the OS window loses or regains focus. At rest the finished frame is shown from a plain
  // 2D canvas instead, and the WebGL canvas is on screen only while a page moves.
  const show = (moving) => { canvas.style.visibility = moving ? '' : 'hidden'; idle.style.visibility = moving ? 'hidden' : ''; };
  const present = () => {
    draw();
    // resized here, not in layout(), so the old frame stays up until the new one is ready
    if (idle.width !== canvas.width || idle.height !== canvas.height) { idle.width = canvas.width; idle.height = canvas.height; }
    const ctx = idle.getContext('2d');
    ctx.clearRect(0, 0, idle.width, idle.height);
    ctx.drawImage(canvas, 0, 0); // same task as the draw, same size: pixel for pixel
    show(false);
    drawn();
  };
  show(false);

  const spread = (i) => [2 * i, 2 * i + 1].filter((n) => n >= 1 && n <= count);

  // The book's drop shadow, only under sides that hold a page in every spread given.
  function cast(...ids) {
    const first = ids.every((i) => i > 0), second = ids.every((i) => 2 * i + 1 <= count);
    const l = (flow > 0 ? first : second) ? pw : 0, r = (flow > 0 ? second : first) ? pw : 0, dpr = window.devicePixelRatio || 1;
    Object.assign(shade.style, { left: `${(spine[0] - l) / dpr}px`, top: `${(spine[1] - ph / 2) / dpr}px`, width: `${(l + r) / dpr}px`, height: `${ph / dpr}px` });
  }

  function load(n) {
    let e = cache.get(n);
    if (e) return e.ready;
    cache.set(n, (e = { tex: null }));
    const g = gen, w = pw, hgt = ph;
    e.ready = (async () => {
      const box = h('canvas');
      box.width = w; box.height = hgt;
      const ctx = box.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hgt);
      try {
        const v = (await pdf.getPage(n)).getViewport({ scale: 1 });
        const r = await renderPageAtScale(pdf, n, { scale: Math.min(w / v.width, hgt / v.height) });
        ctx.drawImage(r.canvas, Math.floor((w - r.width) / 2), Math.floor((hgt - r.height) / 2)); // never rescaled
        r.canvas.width = r.canvas.height = 0;
      } catch (err) { console.error('[book] page render failed', err); }
      if (g !== gen || cache.get(n) !== e) return; // dropped while rendering
      e.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, box);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
      box.width = box.height = 0;
    })();
    return e.ready;
  }

  const drop = (keep = []) => { for (const [n, e] of cache) if (!keep.includes(n)) { gl.deleteTexture(e.tex); cache.delete(n); } };

  function sheet(front, back, side, leaf) {
    if (!cache.get(front)?.tex) return;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, cache.get(back).tex);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, cache.get(front).tex);
    gl.uniform1f(U.side, side); gl.uniform1i(U.leaf, leaf);
    gl.drawElements(gl.TRIANGLES, COLS * ROWS * 6, gl.UNSIGNED_SHORT, 0);
  }

  // Fold that carries the grabbed edge point G to T. The crease is never allowed to cross the spine, so the page stays bound.
  function fold() {
    const flat = { n: [1, 0], c: pw, r: 0 };
    if (!turn) return flat;
    const { G, T } = turn, dx = Math.max(0, G[0] - T[0]);
    const dy = clamp(G[1] - T[1], -dx, dx), d = Math.hypot(dx, dy); // fold tilts 45° at most, so hand jitter cannot flip it
    if (d < 0.5) return flat;
    const n = [dx / d, dy / d];
    const done = clamp(dx / (2 * pw), 0, 1), min = 0.025 * pw * clamp(8 * (1 - done), 0, 1); // too tight a curl shows the mesh
    const r = Math.min(d / Math.PI, Math.max(min, CURL * pw * Math.sin(Math.PI * done)));
    return { n, r, c: Math.max(G[0] * n[0] + G[1] * n[1] - (d + Math.PI * r) / 2, 0, n[1] * ph) };
  }

  // At rest: the spread `at`. Turning: the leaf between spreads lo and lo+1, peeled from the right (side 1) or left (-1).
  function draw() {
    const lo = turn?.lo ?? at, side = turn?.side ?? 1, { n, c, r } = fold();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(U.view, canvas.width, canvas.height); gl.uniform2f(U.spine, ...spine); gl.uniform2f(U.size, pw, ph);
    gl.uniform2f(U.n, ...n); gl.uniform1f(U.c, c); gl.uniform1f(U.r, r); gl.uniform1f(U.turn, side);
    gl.uniform1f(U.dark, 0.22 * Math.min(1, r / (pw * 0.05)));
    gl.disable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const near = 2 * lo, far = turn ? 2 * lo + 3 : 2 * lo + 1; // static pages before and after the leaf
    sheet(near, near, -flow, false);
    sheet(far, far, flow, false);
    if (!turn) return;
    gl.enable(gl.DEPTH_TEST);
    const faces = [2 * lo + 1, 2 * lo + 2];
    if (flow < 0) faces.reverse(); // [face seen lying right, face seen lying left]
    sheet(...faces, side, true);
  }

  async function rest() {
    const g = gen, i = at;
    prev.disabled = i === 0; next.disabled = i === last;
    onPage(spread(i).join('–'), count);
    cast(i);
    await Promise.all(spread(i).map(load));
    if (g !== gen || i !== at || turn) return;
    present();
    const near = [i - 1, i, i + 1].flatMap((j) => (j < 0 || j > last ? [] : spread(j)));
    drop(near);
    near.forEach(load); // neighbours are ready before the next turn
  }

  const settled = () => (turn && turn.target[0] < 0 ? turn.to : at);

  function finish() {
    if (!turn) return;
    cancelAnimationFrame(raf);
    at = settled(); turn = null;
    rest();
  }

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  function tick(now) {
    const dt = Math.min(0.032, (now - (turn.t ?? now)) / 1000), { T, v, target } = turn;
    turn.t = now;
    if (!turn.drag) {
      if (still.matches || document.documentElement.dataset.reduceMotion === 'true') return finish();
      for (const i of [0, 1]) { // critically damped spring: keeps the hand's momentum, no bounce
        v[i] += (SPRING * SPRING * (target[i] - T[i]) - 2 * SPRING * v[i]) * dt;
        T[i] += v[i] * dt;
      }
      if (Math.abs(T[0]) > pw) { T[0] = clamp(T[0], -pw, pw); v[0] = 0; }
      if (Math.hypot(target[0] - T[0], target[1] - T[1]) < pw * 0.005 && Math.abs(v[0]) < pw * 0.05) return finish();
    }
    draw();
    show(true);
    raf = requestAnimationFrame(tick);
  }

  const pagesFor = (to) => [...spread(at), ...spread(to)];

  function begin(dir, gy) {
    turn = { lo: Math.min(at, at + dir), to: at + dir, side: dir * flow, G: [pw, gy], T: [pw, gy], v: [0, 0], target: [pw, gy], drag: false, t: null };
    cast(at, at + dir);
    raf = requestAnimationFrame(tick);
  }

  async function flip(dir) {
    if (turn?.drag) return;
    finish(); // a new press completes the running turn at once
    const to = at + dir, g = gen;
    if (busy || !pw || to < 0 || to > last) return;
    busy = true;
    await Promise.all(pagesFor(to).map(load));
    busy = false;
    if (g !== gen || turn) return;
    begin(dir, ph); // buttons and keys lift the bottom corner
    turn.target = [-pw, ph]; turn.v = [0, -4 * ph];
  }

  // Pointer position in page pixels: x from the spine, y from the page top.
  const point = (e) => {
    const box = root.getBoundingClientRect(), k = canvas.width / box.width;
    return [(e.clientX - box.left) * k - spine[0], (e.clientY - box.top) * k - (spine[1] - ph / 2)];
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || turn?.drag || e.target.closest('button')) return;
    e.preventDefault(); // no native selection or drag alongside ours
    finish();
    const [x, y] = point(e), side = x < 0 ? -1 : 1, dir = side * flow, to = at + dir;
    if (Math.abs(x) > pw || y < 0 || y > ph || to < 0 || to > last || !pagesFor(to).every((n) => cache.get(n)?.tex)) return;
    root.setPointerCapture(e.pointerId);
    begin(dir, y);
    // Grabbed at the edge, the paper follows the pointer 1:1; grabbed further in, it is geared up so a drag across still turns it.
    Object.assign(turn, { drag: true, x: x * side, y, gain: pw / Math.max(x * side, pw * 0.35), moved: e.timeStamp });
  });

  root.addEventListener('pointermove', (e) => {
    if (!turn?.drag) return;
    const [x, y] = point(e), { T, v, G } = turn, dt = Math.max(8, e.timeStamp - turn.moved) / 1000;
    const next = [clamp(pw + (x * turn.side - turn.x) * turn.gain, -pw, pw), clamp(G[1] + y - turn.y, -0.3 * ph, 1.3 * ph)];
    for (const i of [0, 1]) { v[i] = 0.5 * v[i] + 0.5 * ((next[i] - T[i]) / dt); T[i] = next[i]; }
    turn.moved = e.timeStamp;
  });

  const release = (e) => {
    if (!turn?.drag) return;
    turn.drag = false;
    if (e.timeStamp - turn.moved > 80) turn.v = [0, 0]; // held still before letting go
    const over = e.type === 'pointerup' && turn.T[0] + turn.v[0] * 0.15 < 0; // where the flick is heading
    turn.target = [over ? -pw : pw, turn.G[1]];
  };
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('lostpointercapture', release); // switching apps mid-drag may never send pointerup

  const KEYS = { PageUp: -1, PageDown: 1, ' ': 1 };
  const onKey = (e) => { // capture phase: runs before the app shortcuts, which would move the page underneath
    const dir = e.key === 'ArrowLeft' ? -flow : e.key === 'ArrowRight' ? flow : KEYS[e.key];
    if (!dir || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, dialog, [role="dialog"], [role="menu"]')) return;
    if (e.key === ' ' && e.target.closest?.('button')) return;
    e.preventDefault(); e.stopPropagation();
    flip(e.shiftKey && e.key === ' ' ? -1 : dir);
  };

  function layout(vw, vht) {
    gen++; busy = false; cancelAnimationFrame(raf);
    at = settled(); turn = null;
    show(false);
    drop();
    canvas.width = vw; canvas.height = vht;
    const dpr = window.devicePixelRatio || 1, maxH = vht - (TOP + BOTTOM) * dpr, aspect = size.w / size.h;
    ph = Math.max(2, Math.floor(Math.min(maxH, (vw / 2 - SIDE * dpr) / aspect) / 2) * 2); // even, so the page edges land on whole pixels
    pw = Math.max(1, Math.floor(ph * aspect));
    const x = Math.round(vw / 2), y = Math.floor(TOP * dpr + (maxH - ph) / 2);
    spine = [x, y + ph / 2];
    rest();
  }

  const ro = new ResizeObserver(([entry]) => {
    const { inlineSize: w, blockSize: ht } = entry.devicePixelContentBoxSize[0]; // exact device pixels: no browser resampling
    clearTimeout(timer);
    // A minimised or unchanged window keeps its textures: rebuilding them blanks the book for a moment.
    if (!w || !ht || (pw && w === canvas.width && ht === canvas.height)) return;
    timer = setTimeout(() => layout(w, ht), pw ? 120 : 0);
  });


  qs('#workspace').append(root);
  if (!directions.has(pdf)) directions.set(pdf, readsRtl(pdf).catch(() => false));
  directions.get(pdf).then((rtl) => {
    if (closed) return;
    if (rtl) { flow = -1; prev = rightNav; next = leftNav; }
    for (const [button, label] of [[prev, 'Previous pages'], [next, 'Next pages']]) { button.title = label; button.setAttribute('aria-label', label); }
    ro.observe(canvas, { box: 'device-pixel-content-box' });
  });
  window.addEventListener('keydown', onKey, true);
  canvas.addEventListener('webglcontextlost', onLost);
  root.focus();

  const close = () => {
    const shown = settled();
    closed = true;
    drawn();
    gen++;
    cancelAnimationFrame(raf); clearTimeout(timer); ro.disconnect();
    window.removeEventListener('keydown', onKey, true);
    canvas.removeEventListener('webglcontextlost', onLost);
    drop();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    root.remove();
    return Math.floor(page / 2) === shown ? page : Math.max(1, 2 * shown);
  };
  close.ready = painted;
  return close;
}
