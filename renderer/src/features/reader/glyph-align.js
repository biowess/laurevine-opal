// Puts the text layer's characters on the PDF's own glyph positions. PDF.js only fits the total width of each text item to its
// fallback font, so inside an item that font decides where characters sit, and selection, search and markup inherit the error.
// Glyph advances are read from the page's operator list, and each character is padded (letter-spacing) to its PDF advance.
import { AnnotationMode, OPS, Util } from '../../../vendor/pdfjs/build/pdf.mjs';

const apply = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];

// Every glyph of the page with its baseline start and end in PDF user space. Mirrors the text state of PDF.js's canvas painter.
async function readGlyphs({ fnArray, argsArray }, getFont) {
  const out = [], stack = [], identity = [1, 0, 0, 1, 0, 0];
  let s = { ctm: identity, tm: identity, x: 0, y: 0, lx: 0, ly: 0, font: null, size: 0, dir: 1, char: 0, word: 0, h: 1, lead: 0, rise: 0 };
  const move = (x, y) => { s.x = s.lx += x; s.y = s.ly += y; };
  const setFont = async (ref, size) => { s.font = await getFont(ref); s.size = Math.abs(size); s.dir = size < 0 ? -1 : 1; };
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: stack.push({ ...s }); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: s = stack.pop() ?? s; break;
      case OPS.transform: s.ctm = Util.transform(s.ctm, args); break;
      case OPS.paintFormXObjectBegin: stack.push({ ...s }); if (args[0]) s.ctm = Util.transform(s.ctm, args[0]); break;
      case OPS.beginText: s.tm = identity; s.x = s.y = s.lx = s.ly = 0; break;
      case OPS.setTextMatrix: s.tm = args[0]; s.x = s.y = s.lx = s.ly = 0; break;
      case OPS.moveText: move(args[0], args[1]); break;
      case OPS.setLeadingMoveText: s.lead = args[1]; move(args[0], args[1]); break;
      case OPS.setLeading: s.lead = -args[0]; break;
      case OPS.nextLine: move(0, s.lead); break;
      case OPS.setCharSpacing: s.char = args[0]; break;
      case OPS.setWordSpacing: s.word = args[0]; break;
      case OPS.setHScale: s.h = args[0] / 100; break;
      case OPS.setTextRise: s.rise = args[0]; break;
      case OPS.setFont: await setFont(args[0], args[1]); break;
      case OPS.setGState: for (const [key, value] of args[0]) if (key === 'Font') await setFont(value[0], value[1]); break;
      case OPS.showText: {
        if (!s.font || s.font.vertical) break;
        const m = Util.transform(s.ctm, s.tm), h = s.h * s.dir, unit = s.size * (s.font.fontMatrix?.[0] ?? 0.001);
        let adv = 0;
        for (const g of args[0]) {
          if (typeof g === 'number') { adv -= (g * s.size) / 1000; continue; }
          const width = g.width * unit;
          out.push({ u: g.unicode, p: apply(m, s.x + adv * h, s.y + s.rise), q: apply(m, s.x + (adv + width) * h, s.y + s.rise) });
          adv += width + ((g.isSpace ? s.word : 0) + s.char) * s.dir;
        }
        s.x += adv * h;
        break;
      }
      default:
    }
  }
  return out.sort((a, b) => a.p[1] - b.p[1]);
}

// Splits one text item into [characters, advance along the baseline] pairs; null when its glyphs cannot be matched to its string.
function split({ str, width, transform: [a, b, c, d, e, f] }, glyphs) {
  const len = Math.hypot(a, b), size = Math.hypot(c, d);
  if (!str || !len || !size) return null;
  const ux = a / len, uy = b / len, near = size * 0.1;
  let lo = 0, hi = glyphs.length; // glyphs are sorted by y: jump to the item's band
  const minY = Math.min(f, f + uy * width) - near, maxY = Math.max(f, f + uy * width) + near;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (glyphs[mid].p[1] < minY) lo = mid + 1; else hi = mid; }
  const hits = [];
  for (let i = lo; i < glyphs.length && glyphs[i].p[1] <= maxY; i++) {
    const { u, p, q } = glyphs[i], dx = p[0] - e, dy = p[1] - f, at = dx * ux + dy * uy;
    if (Math.abs(dy * ux - dx * uy) <= near && at >= -near && at < width - near / 2) hits.push({ u, at, end: (q[0] - e) * ux + (q[1] - f) * uy });
  }
  hits.sort((x, y) => x.at - y.at);
  const parts = []; // [from, start]
  let i = 0, j = 0, end = 0, last = null;
  while (i < str.length) {
    const g = hits[j];
    if (g && last && g.u === last.u && g.at - last.at < size * 0.05) j++; // the same glyph painted twice (faux bold, shadow)
    else if (g?.u && str.startsWith(g.u, i)) { parts.push([i, g.at]); i += g.u.length; end = g.end; last = g; j++; }
    else if (/\s/.test(str[i])) parts.push([i++, end]); // a space PDF.js inserted for a gap
    else if (g && !g.u?.trim()) j++;
    else return null;
  }
  parts[0][1] = 0;
  return parts.map(([from, start], k) => [str.slice(from, parts[k + 1]?.[0]), (parts[k + 1]?.[1] ?? (end > start ? end : width)) - start]);
}

const MAX_WIDTH_CACHE = 4096;
const widthCache = new Map();
let measureCtx = null;

function getMeasureCtx() {
  if (!measureCtx) {
    measureCtx = document.createElement('canvas').getContext('2d');
    measureCtx.fontKerning = 'none';
  }
  return measureCtx;
}

function measureChar(ctx, font, ch) {
  const key = `${font}\0${ch}`;
  let w = widthCache.get(key);
  if (w !== undefined) return w;
  w = ctx.measureText(ch).width;
  if (widthCache.size >= MAX_WIDTH_CACHE) widthCache.clear();
  widthCache.set(key, w);
  return w;
}

// `divs[i]` is the span of `content.items[i]`. Items that cannot be matched (and right-to-left or vertical text) keep PDF.js's fit.
export async function alignTextLayer(proxy, { items, styles }, divs, container) {
  const list = await proxy.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const fontCache = new Map();
  const getFont = (ref) => {
    const hit = fontCache.get(ref);
    if (hit) return hit;
    const p = new Promise((resolve) => proxy.commonObjs.get(ref, (obj) => { fontCache.set(ref, obj); resolve(obj); }));
    fontCache.set(ref, p);
    return p;
  };
  const glyphs = await readGlyphs(list, getFont);
  const ctx = getMeasureCtx();
  const min = Number(container.style.getPropertyValue('--min-font-size')) || 1; // PDF.js enlarges, then scales down by this
  items.forEach((item, n) => {
    const span = divs[n];
    if (!span?.parentNode || item.dir !== 'ltr' || styles[item.fontName]?.vertical) return;
    const parts = split(item, glyphs);
    if (!parts) return;
    const font = `${parseFloat(span.style.getPropertyValue('--font-height')) * min}px ${span.style.fontFamily}`;
    ctx.font = font;
    span.replaceChildren(...parts.map(([text, advance]) => {
      const el = document.createElement('o-g'); // not a span: PDF.js's span rules must not apply to it
      const chars = [...text];
      el.textContent = text;
      let measured = 0;
      for (let i = 0; i < chars.length; i++) measured += measureChar(ctx, font, chars[i]);
      el.style.letterSpacing = `${(advance * min - measured) / chars.length}px`;
      return el;
    }));
    span.style.setProperty('--scale-x', 1);
    span.style.fontKerning = 'none';
    span.style.fontVariantLigatures = 'none';
  });
}
