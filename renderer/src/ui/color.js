// Colour maths for the colour picker (ui/color-picker.js): #rrggbb <-> RGB / HSL / HSV, WCAG contrast and Word-style tints and shades.
// Pure functions, no DOM. RGB channels are 0-255, H is 0-360, S / L / V are 0-100 unless a name says otherwise.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** '#rrggbb' (lower case) for '#rgb', 'rgb', '#rrggbb' or 'RRGGBB'; null for anything else. */
export function normalizeHex(value) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const s = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${s.toLowerCase()}`;
}

export const hexToRgb = (hex) => {
  const n = parseInt((normalizeHex(hex) ?? '#000000').slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const rgbToHex = ([r, g, b]) => `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;

export function rgbToHsl([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [h, s * 100, l * 100];
}

export function hslToRgb([h, s, l]) {
  const S = clamp(s, 0, 100) / 100, L = clamp(l, 0, 100) / 100;
  const k = (n) => (n + (((h % 360) + 360) % 360) / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

export function rgbToHsv([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : (d / max) * 100, max * 100];
}

export function hsvToRgb([h, s, v]) {
  const S = clamp(s, 0, 100) / 100, V = clamp(v, 0, 100) / 100;
  const f = (n) => { const k = (n + (((h % 360) + 360) % 360) / 60) % 6; return (V - V * S * Math.max(0, Math.min(k, 4 - k, 1))) * 255; };
  return [f(5), f(3), f(1)];
}

/** Relative luminance (WCAG), 0-1. */
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours, 1-21. */
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export const grade = (ratio) => (ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : ratio >= 3 ? 'AA Large' : 'Fail');

/** Black or white, whichever reads better on `hex`. */
export const inkOn = (hex) => (luminance(hex) > 0.4 ? '#000000' : '#ffffff');

/** Word-style tint (amount > 0: lighter, 0.8 = 80 % lighter) or shade (amount < 0: darker, -0.25 = 25 % darker) of a colour, via lightness. */
export function shade(hex, amount) {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  return rgbToHex(hslToRgb([h, s, amount >= 0 ? l * (1 - amount) + 100 * amount : l * (1 + amount)]));
}

/** The five shades under a base colour of the Theme Colors grid. Near-white colours only darken, near-black ones only lighten, like Word's first two columns. */
export function shadeRamp(hex) {
  const l = rgbToHsl(hexToRgb(hex))[2];
  if (l >= 90) return [-0.05, -0.15, -0.25, -0.35, -0.5].map((a) => shade(hex, a));
  if (l <= 10) return [0.5, 0.35, 0.25, 0.15, 0.05].map((a) => shade(hex, a));
  return [0.8, 0.6, 0.4, -0.25, -0.5].map((a) => shade(hex, a));
}
