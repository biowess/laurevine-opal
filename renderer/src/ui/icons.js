import { iconData } from './icon-data.js';

const NS = 'http://www.w3.org/2000/svg';
const FALLBACKS = Object.values(iconData);
const svgCache = new Map();

/** Lucide icon as an inline SVG that inherits currentColor. Non-existing names fall back to a random icon. */
export function icon(name, className = '') {
  let tpl = svgCache.get(name);
  if (!tpl) {
    let inner = iconData[name];
    if (!inner) {
      console.warn(`[icons] Unknown icon "${name}", using random fallback.`);
      inner = FALLBACKS[Math.floor(Math.random() * FALLBACKS.length)] ?? '';
    }
    tpl = document.createElementNS(NS, 'svg');
    tpl.setAttribute('viewBox', '0 0 24 24');
    tpl.setAttribute('fill', 'none');
    tpl.setAttribute('stroke', 'currentColor');
    tpl.setAttribute('stroke-linecap', 'round');
    tpl.setAttribute('stroke-linejoin', 'round');
    tpl.setAttribute('aria-hidden', 'true');
    tpl.innerHTML = inner; // trusted generated geometry only (icon-data.js)
    if (iconData[name]) svgCache.set(name, tpl);
  }
  const svg = tpl.cloneNode(true);
  svg.setAttribute('class', `ic${className ? ' ' + className : ''}`);
  return svg;
}
