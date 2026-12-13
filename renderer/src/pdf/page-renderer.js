// Lazy PDF.js page rendering for the Reader. One renderer per displayed document: it owns the page elements, render
// tasks and canvases it creates, and dispose() releases all of them. It never owns the PDFDocumentProxy (pdf-engine.js does).
// Layer contract: each rendered page holds a `.page__text` PDF.js text layer (selectable text, filled by features/reader/text-layer.js)
// and an empty `.page__notes` container, both in scale-1 CSS px (the page's CSS zoom scales them; --scale-factor is 1). bus 'page:rendered' {docId, page, viewport, proxy,
// textLayer, annotationLayer} fires when a page gets its canvas; 'page:text' {docId, page} when its text spans exist;
// 'page:released' {docId, page} fires before its layers are cleared.
import { RenderingCancelledException } from '../../vendor/pdfjs/build/pdf.mjs';
import { bus } from '../core/bus.js';
import { h } from '../core/dom.js';
import { clearTextLayer, fillTextLayer, releaseTextLayers } from '../features/reader/text-layer.js';
import { getRenderQuality } from '../features/settings/settings-controller.js';

const MARGIN = '60% 0px'; // prefetch window: renders near viewport, LRU keeps recently scrolled-past pages
const MAX_PIXELS = 4096 * 4096; // canvas area cap; past it the render scale drops and CSS stretches the canvas
const PREVIEW_PIXELS = 512 * 512; // fast first-pass preview cap (~1 MB RGBA) to eliminate white pages during fast scroll
const MAX_CONCURRENT = 2; // bounded concurrent PDF.js page renders
const MAX_CACHED_PAGES = 16; // LRU cap for rendered page canvases/layers kept outside the prefetch window
const MAX_CACHED_PIXELS = 24 * 1024 * 1024; // pixel budget (~96 MB RGBA) so high-DPI pages cannot hoard gigabytes
const ZOOM_DELAY = 120; // ms; zoom is applied by CSS at once, the sharp re-render waits for it to settle
const SCROLL_SETTLE_MS = 140; // ms of scroll idle before upgrading previews to full DPI and prefetching margins

/** Renders a single PDF.js page onto a detached canvas at `scale`, clamped to `maxPixels`. Caller must zero `canvas` dimensions after use. */
export async function renderPageAtScale(pdf, pageNumber, { scale = 1, maxPixels = MAX_PIXELS, background = null, signal = null } = {}) {
  if (signal?.aborted) throw new RenderingCancelledException('aborted');
  const page = await pdf.getPage(pageNumber);
  const canvas = h('canvas');
  let task = null;
  const onAbort = () => task?.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw new RenderingCancelledException('aborted');
    const view = page.getViewport({ scale: 1 });
    const maxScale = Math.sqrt(maxPixels / Math.max(1, view.width * view.height));
    const actualScale = Math.min(Math.max(0.1, scale), maxScale);
    const vp = page.getViewport({ scale: actualScale });
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    if (background) {
      const ctx = canvas.getContext('2d');
      if (ctx) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    }
    task = page.render({ canvas, viewport: vp });
    await task.promise;
    if (signal?.aborted) throw new RenderingCancelledException('aborted');
    return { canvas, width: canvas.width, height: canvas.height, scale: actualScale, clamped: actualScale < scale - 1e-4 };
  } catch (err) {
    canvas.width = canvas.height = 0;
    canvas.remove();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    task?.cancel();
    page.cleanup();
  }
}

// `size` = { w, h } of page 1 at scale 1: placeholder size until a page is rendered and reports its own.
// shortcut: mixed-size documents shift a little as pages render; upgrade by reading every page size up front.
export function createPageRenderer({ docId, scroller, size, emit = bus.emit }) {
  const pages = new Map(); // number -> { n, el, proxy, task, run, key, tier, drawingSharp, pixels, canvas, text, notes, stopText, textView }
  const live = new Set(); // pages inside the intersection margin
  const pending = new Set(); // pages waiting to render
  const cached = new Set(); // pages holding a rendered canvas, LRU order
  const textPending = new Set(); // pages waiting for idle text-layer + glyph-align build
  let pdf = null, zoom = 1, dead = false, active = true, timer = 0, running = 0;
  let scrolling = false, scrollTimer = 0, idleHandle = 0, cachedPixels = 0;

  const targetKey = () => {
    const baseDpr = window.devicePixelRatio || 1;
    const quality = getRenderQuality();
    const dpr = quality === 'fast' ? 1 : quality === 'high' ? Math.max(baseDpr, 2) : baseDpr;
    return [dpr, `${zoom}|${dpr}`];
  };

  const isVisible = (p) => {
    const top = scroller.scrollTop;
    const bottom = top + scroller.clientHeight;
    return p.el.offsetTop + p.el.offsetHeight >= top && p.el.offsetTop <= bottom;
  };

  const cancelIdleText = () => {
    if (!idleHandle) return;
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idleHandle);
    else cancelAnimationFrame(idleHandle);
    idleHandle = 0;
  };

  const release = (p) => {
    p.run++; // invalidates any draw still awaiting
    p.task?.cancel();
    p.task = null;
    p.drawingSharp = false;
    pending.delete(p.n);
    cached.delete(p.n);
    textPending.delete(p.n);
    cachedPixels = Math.max(0, cachedPixels - p.pixels);
    p.pixels = 0;
    if (p.canvas) {
      emit('page:released', { docId, page: p.n });
      p.stopText?.(); p.stopText = null;
      p.canvas.width = p.canvas.height = 0; // frees the pixel buffer now instead of at GC
      p.canvas.remove(); p.text.remove(); p.notes.remove();
      p.canvas = p.text = p.notes = null;
    }
    p.key = '';
    p.tier = '';
    p.textView = null;
    p.proxy?.cleanup(); // drops the page proxy's parsed data; getPage rebuilds it when the page comes back
    p.proxy = null;
    delete p.el.dataset.state;
  };

  const evict = (limit = MAX_CACHED_PAGES) => {
    for (const n of cached) {
      if (cached.size <= limit && (limit === 0 || cachedPixels <= MAX_CACHED_PIXELS)) return;
      if (live.has(n)) continue;
      const p = pages.get(n);
      if (p) release(p);
      else cached.delete(n);
    }
  };

  const flushText = () => {
    idleHandle = 0;
    if (dead || !active || scrolling || pending.size > 0 || running > 0 || textPending.size === 0) return;
    let pick = null;
    for (const n of textPending) {
      const p = pages.get(n);
      if (!p || !live.has(n) || p.stopText || !p.proxy || !p.text || !p.textView) { textPending.delete(n); continue; }
      pick = p;
      if (isVisible(p)) break;
    }
    if (pick) {
      textPending.delete(pick.n);
      pick.stopText = fillTextLayer({ proxy: pick.proxy, container: pick.text, viewport: pick.textView }, () => emit('page:text', { docId, page: pick.n }));
    }
    if (textPending.size > 0) queueTextFlush();
  };

  const queueTextFlush = () => {
    if (idleHandle || dead || !active || scrolling || pending.size > 0 || running > 0 || textPending.size === 0) return;
    idleHandle = typeof requestIdleCallback === 'function'
      ? requestIdleCallback(flushText, { timeout: 250 })
      : requestAnimationFrame(flushText);
  };

  const scheduleText = (p, view) => {
    if (p.stopText || !p.proxy || !p.text) return;
    p.textView = view;
    textPending.add(p.n);
    queueTextFlush();
  };

  async function draw(p) {
    const [dpr, key] = targetKey();
    if (p.key === key && p.tier === 'sharp') {
      cached.delete(p.n); cached.add(p.n);
      return;
    }
    if (scrolling && p.canvas) return;
    p.task?.cancel();
    const run = ++p.run;
    let canvas = null;
    try {
      p.proxy ??= await pdf.getPage(p.n);
      if (dead || !active || run !== p.run) return;
      const view = p.proxy.getViewport({ scale: 1 }); // honours the page's own /Rotate
      const area = Math.max(1, view.width * view.height);
      const sharpScale = Math.min(zoom * dpr, Math.sqrt(MAX_PIXELS / area));
      const previewScale = Math.min(sharpScale, Math.sqrt(PREVIEW_PIXELS / area));
      const pass = !p.canvas && previewScale < sharpScale * 0.85 ? 'preview' : 'sharp';
      if (scrolling && pass === 'sharp' && p.canvas) return;
      const scale = pass === 'preview' ? previewScale : sharpScale;
      p.drawingSharp = pass === 'sharp';
      const vp = p.proxy.getViewport({ scale });
      canvas = h('canvas', { class: 'page__canvas' });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      p.task = p.proxy.render({ canvas, viewport: vp });
      await p.task.promise;
      if (dead || !active || run !== p.run) throw new RenderingCancelledException('superseded');
      p.task = null;
      p.drawingSharp = false;
      if (p.pw !== view.width) { p.pw = view.width; p.el.style.setProperty('--pw', `${view.width}px`); }
      if (p.ph !== view.height) { p.ph = view.height; p.el.style.setProperty('--ph', `${view.height}px`); }
      delete p.el.dataset.state;
      const first = !p.canvas;
      if (first) {
        p.text = h('div', { class: 'page__text' });
        p.notes = h('div', { class: 'page__notes' });
        p.el.append(canvas, p.text, p.notes);
      } else {
        p.canvas.replaceWith(canvas); // swap after rendering so a re-render never flashes blank
        p.canvas.width = p.canvas.height = 0;
      }
      cachedPixels = Math.max(0, cachedPixels - p.pixels) + canvas.width * canvas.height;
      p.pixels = canvas.width * canvas.height;
      p.canvas = canvas;
      canvas = null;
      p.key = key;
      p.tier = pass;
      cached.delete(p.n);
      cached.add(p.n);
      evict();
      if (first) {
        emit('page:rendered', { docId, page: p.n, viewport: view, proxy: p.proxy, textLayer: p.text, annotationLayer: p.notes });
        scheduleText(p, view);
      }
      if (pass === 'preview' && live.has(p.n) && !scrolling) pending.add(p.n);
    } catch (err) {
      p.drawingSharp = false;
      if (canvas) canvas.width = canvas.height = 0;
      if (err instanceof RenderingCancelledException || dead || run !== p.run) return;
      p.task = null;
      p.el.dataset.state = 'error'; // one bad page must not take the document down
    }
  }

  function nextPending() {
    const center = scroller.scrollTop + scroller.clientHeight / 2;
    let best = null, bestRank = Infinity, bestDist = Infinity;
    for (const n of pending) {
      const p = pages.get(n);
      if (!p || !live.has(n)) { pending.delete(n); continue; }
      const vis = isVisible(p);
      if (scrolling && (!vis || p.canvas)) continue; // while scrolling fast, only paint blank visible pages
      const rank = (vis ? 0 : 2) + (p.canvas ? 1 : 0);
      const dist = Math.abs(p.el.offsetTop + p.el.offsetHeight / 2 - center);
      if (rank < bestRank || (rank === bestRank && dist < bestDist)) {
        best = p; bestRank = rank; bestDist = dist;
      }
    }
    if (best) pending.delete(best.n);
    return best;
  }

  function pump() {
    if (dead || !active) return;
    while (running < MAX_CONCURRENT && pending.size > 0) {
      const p = nextPending();
      if (!p) break;
      running++;
      draw(p).finally(() => { running--; pump(); });
    }
    if (running === 0 && pending.size === 0) queueTextFlush();
  }

  // A text layer holds one element per glyph, so cached pages outside the window keep only their canvas (a selection keeps its pages' text).
  const dropOffscreenText = () => {
    const sel = getSelection(), range = sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    for (const n of cached) {
      const p = pages.get(n);
      if (!p?.stopText || live.has(n) || range?.intersectsNode(p.text)) continue;
      p.stopText(); p.stopText = null;
      clearTextLayer(p.text);
    }
  };

  const enqueue = (n) => {
    const p = pages.get(n);
    if (!p || !active) return;
    if (p.textView) scheduleText(p, p.textView); // rebuilds a dropped (or never built) text layer; no-op when it exists
    const [, key] = targetKey();
    if (p.key === key && (p.tier === 'sharp' || scrolling)) { cached.delete(n); cached.add(n); return; }
    pending.add(n);
  };

  const onScroll = () => {
    if (!active || dead) return;
    scrolling = true;
    cancelIdleText();
    for (const n of live) {
      const p = pages.get(n);
      if (p?.drawingSharp && !isVisible(p)) { p.run++; p.task?.cancel(); p.task = null; p.drawingSharp = false; }
    }
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrolling = false;
      if (!active || dead) return;
      for (const n of live) enqueue(n);
      pump();
      queueTextFlush();
    }, SCROLL_SETTLE_MS);
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });

  const redraw = () => {
    clearTimeout(timer);
    if (!active) return;
    timer = setTimeout(() => {
      for (const n of live) enqueue(n);
      pump();
    }, ZOOM_DELAY);
  };
  window.addEventListener('resize', redraw); // also catches a device-pixel-ratio change; unchanged pages skip via `key`

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const p = pages.get(+e.target.dataset.page);
      if (!p) continue;
      if (e.isIntersecting) {
        live.add(p.n);
        if (active) enqueue(p.n);
      } else {
        live.delete(p.n);
        pending.delete(p.n);
        textPending.delete(p.n);
        if (!p.canvas || p.drawingSharp) { p.run++; p.task?.cancel(); p.task = null; p.drawingSharp = false; } // cancel offscreen work immediately
      }
    }
    dropOffscreenText();
    if (!active) return;
    evict();
    pump();
  }, { root: scroller, rootMargin: MARGIN });

  return {
    id: docId,
    // Replaces the previous page set (releasing it) with empty placeholders for `list`; returns the elements to mount.
    build(proxy, list) {
      pdf = proxy;
      for (const p of pages.values()) { io.unobserve(p.el); release(p); }
      pages.clear(); live.clear(); pending.clear(); cached.clear(); textPending.clear();
      cachedPixels = 0;
      return list.map((n) => {
        const el = h('article', { class: 'page page--pdf', dataset: { page: n }, 'aria-label': `Page ${n}` });
        el.style.setProperty('--pw', `${size.w}px`);
        el.style.setProperty('--ph', `${size.h}px`);
        pages.set(n, { n, el, proxy: null, task: null, run: 0, key: '', tier: '', drawingSharp: false, pixels: 0, pw: size.w, ph: size.h, canvas: null, text: null, notes: null, stopText: null, textView: null });
        io.observe(el);
        return el;
      });
    },
    setZoom(z) { if (z !== zoom) { zoom = z; live.forEach((n) => pages.get(n)?.task?.cancel()); redraw(); } }, // renders at the old zoom are obsolete
    setActive(next) {
      const want = Boolean(next);
      if (want === active || dead) return;
      active = want;
      if (!active) {
        clearTimeout(timer);
        clearTimeout(scrollTimer);
        cancelIdleText();
        scrolling = false;
        for (const n of pending) {
          const p = pages.get(n);
          if (p && !p.canvas) { p.run++; p.task?.cancel(); p.task = null; }
        }
        pending.clear();
        textPending.clear();
      } else {
        for (const n of live) enqueue(n);
        pump();
      }
    },
    trimCache(limit = 0) { evict(limit); },
    dispose() {
      dead = true;
      active = false;
      clearTimeout(timer);
      clearTimeout(scrollTimer);
      cancelIdleText();
      scrolling = false;
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', redraw);
      io.disconnect();
      for (const p of pages.values()) release(p);
      pages.clear(); live.clear(); pending.clear(); cached.clear(); textPending.clear();
      cachedPixels = 0;
      releaseTextLayers();
    },
  };
}
