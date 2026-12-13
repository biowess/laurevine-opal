// Page-relative synchronized scrolling between two independent PDF scrollers.
// Maps (pageIndex + withinPageFraction) / srcPageCount to the paired pane's pageCount,
// ignoring the scroll event of a position the code itself set, so programmatic scrolls never feed back into the source pane.
import { clamp } from '../../core/dom.js';

const PROBE_PAD = 16;

// Page top in the scroller's own scroll coordinates. offsetTop is measured from the nearest positioned ancestor (the whole Research view), not the scroller.
const topOf = (scroller, el) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

function measurePosition(scroller, pages) {
  if (!pages.length) return null;
  const topScroll = scroller.scrollTop;
  if (topScroll > 0 && topScroll + scroller.clientHeight >= scroller.scrollHeight - 2) { // scrollTop 0 is page 1 even when every page fits
    return { page: Number(pages[pages.length - 1].dataset.page) || pages.length, frac: 1, pages };
  }
  const probe = topScroll + PROBE_PAD;
  let lo = 0, hi = pages.length - 1, idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (topOf(scroller, pages[mid]) <= probe) { idx = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  const cur = pages[idx];
  const page = Number(cur.dataset.page) || 1;
  const height = Math.max(1, cur.offsetHeight);
  const frac = clamp((topScroll - topOf(scroller, cur)) / height, 0, 1);
  return { page, frac, pages };
}

export function createSyncScrollController({ getEnabled, onPageChange }) {
  let offs = [];
  // A timed lock released before the paired pane's scroll event arrived, so the pair echoed each other. Instead: remember what code set, and skip the event that reports it.
  const echo = new WeakMap(); // scroller -> the scrollTop code set
  const setTop = (el, top) => { el.scrollTop = top; echo.set(el, el.scrollTop); }; // read back: the browser rounds and clamps it
  const isEcho = (el) => { const t = echo.get(el); echo.delete(el); return t !== undefined && Math.abs(el.scrollTop - t) < 1; };

  function syncPane(src, dst, srcPages, dstPages, srcSide, dstSide) {
    const pos = measurePosition(src, srcPages);
    if (!pos) return;
    onPageChange?.(srcSide, pos.page);
    if (isEcho(src) || !getEnabled() || !dstPages.length) return;

    const srcCount = Math.max(1, pos.pages.length);
    const dstCount = Math.max(1, dstPages.length);
    const rel = clamp((pos.page - 1 + pos.frac) / srcCount, 0, 1);
    const dstPos = rel * dstCount;
    const dstIdx = clamp(Math.floor(dstPos), 0, dstCount - 1);
    const dstFrac = clamp(dstPos - dstIdx, 0, 1);
    const targetEl = dstPages[dstIdx];
    if (!targetEl) return;

    setTop(dst, topOf(dst, targetEl) + dstFrac * targetEl.offsetHeight); // dst reports its own page when its scroll event arrives
  }

  return {
    attach(primaryEl, secondaryEl) {
      this.detach();
      if (!primaryEl || !secondaryEl) return;
      const primaryPages = [...primaryEl.querySelectorAll('.page[data-page]')];
      const secondaryPages = [...secondaryEl.querySelectorAll('.page[data-page]')];
      let rafPrimary = 0, rafSecondary = 0;
      const onPrimary = () => {
        if (rafPrimary) return;
        rafPrimary = requestAnimationFrame(() => { rafPrimary = 0; syncPane(primaryEl, secondaryEl, primaryPages, secondaryPages, 'primary', 'secondary'); });
      };
      const onSecondary = () => {
        if (rafSecondary) return;
        rafSecondary = requestAnimationFrame(() => { rafSecondary = 0; syncPane(secondaryEl, primaryEl, secondaryPages, primaryPages, 'secondary', 'primary'); });
      };
      primaryEl.addEventListener('scroll', onPrimary, { passive: true });
      secondaryEl.addEventListener('scroll', onSecondary, { passive: true });
      offs = [
        () => { cancelAnimationFrame(rafPrimary); primaryEl.removeEventListener('scroll', onPrimary); },
        () => { cancelAnimationFrame(rafSecondary); secondaryEl.removeEventListener('scroll', onSecondary); },
      ];
    },
    scrollToPage(scroller, pageNum) {
      const el = scroller?.querySelector(`.page[data-page="${pageNum}"]`);
      if (el) setTop(scroller, topOf(scroller, el));
    },
    detach() {
      offs.forEach((off) => off());
      offs = [];
    },
  };
}
