/** Smooth/instant scroll helpers for Reader pages and search-match reveal glides. */
export function createScrollController(getCanvas) {
  let skipScroll = false;
  let quick = false;
  let glideId = 0;

  const isSkipping = () => skipScroll;
  const cancelGlide = () => { glideId++; skipScroll = false; };
  const suppress = (fn) => { skipScroll = true; try { fn(); } finally { requestAnimationFrame(() => requestAnimationFrame(() => { skipScroll = false; })); } };

  function scrollTo(el, block) {
    skipScroll = true;
    el?.scrollIntoView({ block, behavior: quick ? 'instant' : 'auto' });
    // A smooth scroll outlasts any fixed delay: keep skipping until it comes to rest, or the passing pages get reported as current.
    const id = ++glideId;
    let last = null, still = 0;
    const settle = () => {
      if (id !== glideId) return; // taken over by the user or a newer scroll
      const top = getCanvas().scrollTop;
      still = top === last ? still + 1 : 0;
      last = top;
      if (still < 6) requestAnimationFrame(settle);
      else skipScroll = false;
    };
    requestAnimationFrame(settle);
  }

  const jump = (fn) => { quick = true; try { fn(); } finally { quick = false; } };

  function reveal(el) {
    const canvas = getCanvas();
    const box = canvas.getBoundingClientRect(), r = el.getBoundingClientRect();
    let delta = r.top + r.height / 2 - (box.top + box.height / 2);
    const reach = canvas.clientHeight, id = ++glideId;
    if (Math.abs(delta) < 2) { skipScroll = false; return; }
    skipScroll = true;
    if (Math.abs(delta) > reach) { canvas.scrollBy({ top: delta - Math.sign(delta) * reach, behavior: 'instant' }); delta = Math.sign(delta) * reach; }
    const reduced = document.documentElement.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = canvas.scrollTop, t0 = performance.now(), ms = reduced ? 0 : 150 + 100 * (Math.abs(delta) / reach);
    const step = (t) => {
      const p = ms ? 1 : Math.min(1, (t - t0) / ms);
      if (id === glideId) canvas.scrollTo({ top: from + delta * (1 - (1 - p) ** 3), behavior: 'instant' });
      if (id === glideId && p < 1) requestAnimationFrame(step);
      else if (id === glideId) requestAnimationFrame(() => { skipScroll = false; });
    };
    requestAnimationFrame(step);
  }

  return { isSkipping, cancelGlide, suppress, scrollTo, jump, reveal };
}
