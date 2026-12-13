import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncScrollController } from '../renderer/src/features/research/synchronized-scroll.js';

// Minimal scroller: `offset` is where its box sits in the viewport (the toolbar and pane header above it), pages are 100 tall and 10 apart.
function fakePane(count, offset) {
  const scroller = { scrollTop: 0, clientHeight: 250, scrollHeight: count * 110, listeners: {}, getBoundingClientRect: () => ({ top: offset }), addEventListener(t, f) { this.listeners[t] = f; }, removeEventListener() {}, querySelectorAll: () => scroller.pages, querySelector: (q) => scroller.pages.find((p) => q.includes(`"${p.dataset.page}"`)) };
  scroller.pages = Array.from({ length: count }, (_, i) => ({ dataset: { page: String(i + 1) }, offsetHeight: 100, offsetTop: offset + 5 + i * 110, getBoundingClientRect: () => ({ top: offset + 5 + i * 110 - scroller.scrollTop }) }));
  return scroller;
}

test('page number follows the scroller, not the toolbar above it, and a programmatic scroll does not echo back', async () => {
  const raf = [];
  globalThis.requestAnimationFrame = (f) => raf.push(f);
  globalThis.cancelAnimationFrame = () => {};
  const seen = [];
  const a = fakePane(10, 120), b = fakePane(20, 120);
  const ctrl = createSyncScrollController({ getEnabled: () => true, onPageChange: (side, page) => seen.push([side, page]) });
  ctrl.attach(a, b);
  const flush = () => { while (raf.length) raf.shift()(); };

  a.scrollTop = 200; // page 2 fills the top (it starts at 115, page 3 at 225); offsetTop, which includes the 120 above the scroller, said page 1
  a.listeners.scroll(); flush();
  assert.deepEqual(seen[0], ['primary', 2]);
  assert.ok(b.scrollTop > 0, 'the paired pane followed');

  const before = a.scrollTop;
  b.listeners.scroll(); flush(); // the paired pane's own scroll event reports its page but must not move `a`
  assert.equal(a.scrollTop, before);
  assert.equal(seen.at(-1)[0], 'secondary');

  ctrl.scrollToPage(b, 7);
  b.listeners.scroll(); flush();
  assert.deepEqual(seen.at(-1), ['secondary', 7]);
  assert.equal(a.scrollTop, before, 'a page jump does not drag the other pane');
});
