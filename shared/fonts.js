// Fonts offered for text boxes, watermarks and page furniture. Files and licences: renderer/fonts/<dir>/.
// files are [normal, bold, italic, boldItalic]; Noto Sans Arabic has no italic, so it stays upright.
export const FONTS = Object.freeze({
  'TeX Gyre Heros': { dir: 'tex-gyre-heros', generic: 'sans-serif', files: ['texgyreheros-regular.otf', 'texgyreheros-bold.otf', 'texgyreheros-italic.otf', 'texgyreheros-bolditalic.otf'] },
  'TeX Gyre Termes': { dir: 'tex-gyre-termes', generic: 'serif', files: ['texgyretermes-regular.ttf', 'texgyretermes-bold.ttf', 'texgyretermes-italic.ttf', 'texgyretermes-bolditalic.ttf'] },
  'Inter': { dir: 'inter', generic: 'sans-serif', files: ['Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-Italic-Regular.ttf', 'Inter-Italic-Bold.ttf'] },
  'Lato': { dir: 'lato', generic: 'sans-serif', files: ['Lato-Regular.ttf', 'Lato-Bold.ttf', 'Lato-Italic.ttf', 'Lato-BoldItalic.ttf'] },
  'EB Garamond': { dir: 'eb-garamond', generic: 'serif', files: ['EBGaramond-Regular.ttf', 'EBGaramond-Bold.ttf', 'EBGaramond-Italic-Regular.ttf', 'EBGaramond-Italic-Bold.ttf'] },
  'Playfair Display': { dir: 'playfair-display', generic: 'serif', files: ['PlayfairDisplay-Regular.ttf', 'PlayfairDisplay-Bold.ttf', 'PlayfairDisplay-Italic-Regular.ttf', 'PlayfairDisplay-Italic-Bold.ttf'] },
  'JetBrains Mono': { dir: 'jetbrains-mono', generic: 'monospace', files: ['JetBrainsMono-Regular.ttf', 'JetBrainsMono-Bold.ttf', 'JetBrainsMono-Italic-Regular.ttf', 'JetBrainsMono-Italic-Bold.ttf'] },
  'OpenDyslexic': { dir: 'open-dyslexic', generic: 'sans-serif', files: ['OpenDyslexic-Regular.ttf', 'OpenDyslexic-Bold.ttf', 'OpenDyslexic-Italic.ttf', 'OpenDyslexic-BoldItalic.ttf'] },
  'Noto Sans Arabic': { dir: 'noto-sans-arabic', generic: 'sans-serif', arabic: true, files: ['NotoSansArabic-Regular.ttf', 'NotoSansArabic-Bold.ttf', 'NotoSansArabic-Regular.ttf', 'NotoSansArabic-Bold.ttf'] },
  'Amiri': { dir: 'amiri', generic: 'serif', arabic: true, files: ['Amiri-Regular.ttf', 'Amiri-Bold.ttf', 'Amiri-Italic.ttf', 'Amiri-BoldItalic.ttf'] },
});
export const FONT_FAMILIES = Object.freeze(Object.keys(FONTS));
export const DEFAULT_FONT = 'TeX Gyre Heros';

// Names saved by earlier builds (records, presets) map to the closest replacement.
const LEGACY = { Helvetica: 'TeX Gyre Heros', Times: 'TeX Gyre Termes', Courier: 'JetBrains Mono' };
export const fontName = (name) => (Object.hasOwn(LEGACY, name) ? LEGACY[name] : name);
const resolve = (name) => (Object.hasOwn(FONTS, fontName(name)) ? fontName(name) : DEFAULT_FONT);
export const fontCss = (name) => `'${resolve(name)}', ${FONTS[resolve(name)].generic}`;

// Rough pre-export check for the dialogs: letters outside Latin (or Arabic in an Arabic font) may export as '?'.
export const hasMissingGlyphs = (text, name) => [...String(text ?? '')].some((c) => /\p{L}/u.test(c)
  && !/\p{Script=Latin}/u.test(c) && !(FONTS[resolve(name)].arabic && /\p{Script=Arabic}/u.test(c)));
