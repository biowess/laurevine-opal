// Interface themes: Opal Default & Dark plus 34 palettes migrated from Mint (Loto built-ins + Mint pair).
// Opal Default and Opal Dark are driven by tokens.css (:root / :root[data-theme='dark']), so applying them clears inline overrides.

const ORDER = ['app-bg', 'workspace', 'surface', 'code-bg', 'text', 'text-2', 'border', 'border-2', 'hover', 'pressed', 'sel-bg', 'sel-border', 'accent', 'accent-d', 'accent-l', 'k-cmd', 'k-math', 'k-arg', 'k-env'];

// [id, name, isDark, 19 hex colours in ORDER]
const ROWS = [
  ['plum-classic', 'Plum Classic Light', 0, 'F5F6F8 E8EAEF FFFFFF FBFAFD 292A2D 6F7075 DEE0E8 CCCED9 E7E9F1 D8DAE9 E8EAF5 B9BEDD 313A75 252D5E 7882BA 313A75 A2562C 3F5F8F 2F6F73'],
  ['paper', 'Paper', 0, 'FAF9F6 F0EEE8 FFFFFF FAF9F5 292822 77756C DEDBD1 C8C5BB EAE8DE DDDAC9 EAE7D6 C8C3A8 6C6950 544F3A 9A977E 5C5840 8B5E20 4A5E7A 3D6B52'],
  ['porcelain', 'Porcelain', 0, 'F7F9FB EDF1F5 FFFFFF F6F8FB 263343 708091 D7DFE8 C4CFD9 E1EAF3 D3E1EE DCEAF8 ABCAED 3E668F 2D4F70 6B90B5 2E5A80 8B5A2A 3D5F90 2A7068'],
  ['rosewater', 'Rosewater', 0, 'FCF7F7 F5EBED FFFFFF FCF7F8 38292F 8C737D E8D7DD D9C4CB F0DDE4 EAD1D9 F4DFE7 DEB9C7 9A4D68 7A3A52 BE7D97 8A3C5C 8B4A20 4A4880 2A6B60'],
  ['sage', 'Sage', 0, 'F7F9F5 EDF1E8 FFFFFF F6F9F4 29332A 758174 D9E1D4 C6D2C0 E2EBDC D5E2CE DFEBDD AECBAB 52734F 3D583B 7E9F7B 406040 7A5A20 3A5A7A 2A6B5A'],
  ['lavender-mist', 'Lavender Mist', 0, 'F8F7FC EFECF8 FFFFFF F7F6FC 302B42 7C7495 DFD8EF CEC6E4 EAE5F6 E0D8F2 E7E0FA C4B5F0 7761B5 5E4A99 9E8ED0 6550A0 8A5A20 4050A0 3A6B7A'],
  ['arctic', 'Arctic', 0, 'F5F8FA EAF0F4 FFFFFF F4F8FA 26333B 71838D D5E0E6 C1D0D8 DDE9EF D0E1E9 D7EDF2 9ED4DF 397F91 2A6070 65A5B5 2A6F82 8A5A2A 3A5A8A 2A7065'],
  ['mint', 'Mint Leaf', 0, 'F5FAF7 E8F3ED FFFFFF F4FAF6 23382F 6D887A D2E5D9 BDD6C6 DAF0E5 CBE8DA D8F0E3 8FD4B2 287A60 1A5E49 52A488 1E6850 7A5820 3A5A7A 1A7060'],
  ['terracotta', 'Terracotta', 0, 'FBF7F3 F3EAE0 FFFFFF FBF7F2 382E27 8C7868 E6D8C9 D9C7B4 EFE1D3 E8D7C6 F4E0D1 E1BBA4 A65E3F 82492F C98468 904E32 8A5A18 4A4A7A 3A6B52'],
  ['olive-grove', 'Olive Grove', 0, 'F8F8F1 EFEFE2 FFFFFF F8F8F0 333427 7E8068 DDDDCB CECDB8 E7E7D5 DDDDC6 E9E9CC CECE9F 70752D 565A20 9CA058 606022 8A5C18 3A527A 3A6B48'],
  ['ocean', 'Ocean', 0, 'F4F9FB E7F1F5 FFFFFF F3F8FB 20353F 6B8490 D1E1E8 BBCFD9 D8EDF4 C9E4EE D4EBF5 92CBE4 247D9A 196179 50A3BF 187088 8A5A28 3A4A8A 1E7068'],
  ['amber', 'Amber', 0, 'FCF9F1 F5EFDF FFFFFF FCF9EF 383022 8C8067 E7DDC6 D9CEAF EEE5CE E7DCC3 F5E8C5 E2CB8E 996A16 77520F C09040 885A10 8A4A18 3A4A7A 3A6B52'],
  ['blush', 'Blush', 0, 'FFF7FA F9EAF0 FFFFFF FFF7FA 402A35 957789 EBD5E0 DFC3D0 F5E1EB EFD5E4 F6DCE8 E7AECB B44D78 8E3B5E D47898 A03C68 8A4A20 4A4A8A 3A6B60'],
  ['eucalyptus', 'Eucalyptus', 0, 'F5F9F7 E9F1ED FFFFFF F4F9F6 283832 71847A D5E3DA C0D4CB DDEEE7 CEE5DB DCEEE4 A5CFBA 467B67 33604F 6EA090 366858 7A5820 3A5078 267065'],
  ['cobalt', 'Cobalt', 0, 'F7F8FC EBEFF8 FFFFFF F6F8FC 252D42 737E9A D7DEEF C4CDEA DDE4F5 D1DAEF DCE5FC ADBDFA 345AC5 2644A3 6080DC 2448B0 8A5820 3A50B0 2A6A7A'],
  ['lilac', 'Lilac', 0, 'FBF8FC F2EAF6 FFFFFF FBF8FC 382C40 8B7695 E5D7ED D9C6E4 EDE0F6 E6D6F2 EEDDF7 D6AEED 9459AD 74438A B47EC8 8448A0 8A5820 4848A0 3A6B7A'],
  ['coffee', 'Coffee', 0, 'F9F6F2 EFE6DD FFFFFF F9F6F1 332A24 847367 E0D3C6 D2C2B3 EAE0D4 E3D6C8 EBDDCF D3C0A8 79533C 5D3F2D A07B62 68432C 8A4A18 3A487A 3A6B52'],
  ['glacier', 'Glacier', 0, 'F4FAFC E8F3F7 FFFFFF F3FAFB 253640 728B96 D1E3E9 BBD4DC D9EFF5 CAE7F0 D9EDF5 9ACFE3 438CA5 316D82 69AEBC 327890 8A5A28 3A4A8A 2A7068'],
  ['high-contrast-light', 'High Contrast Light', 0, 'FFFFFF F0F0F0 FFFFFF FFFFFF 171717 505050 A0A0A0 888888 E0E0E0 CCCCCC D1E1FF 6090E0 174FB5 0E3A8C 3D6FCC 0A3A9A 8A3A00 003A8A 006060'],
  ['monochrome', 'Monochrome', 0, 'FAFAFA F0F0F0 FFFFFF FAFAFA 202020 686868 D2D2D2 BFBFBF E8E8E8 DCDCDC E1E1E1 B8B8B8 414141 2A2A2A 686868 2A2A2A 444444 303030 383838'],
  ['plum-midnight', 'Plum Midnight', 1, '1C1E27 14161D 232532 191B24 E6E4EE A19EB0 30333F 3E4254 2C2E3E 35384A 303455 4B548B 97A2E3 AFB7EF 6F79B8 A4ADEC E3A074 8FB0E6 7FC4C8'],
  ['nightshade', 'Nightshade', 1, '282A36 21232E 343746 1E2029 F8F8F2 B4B8CE 4A4D60 5A5E75 3A3D50 44475A 44475A 6272A4 BD93F9 9E77E0 D4BBFB BD93F9 FFB86C 8BE9FD 50FA7B'],
  ['northwind', 'Northwind', 1, '2E3440 252B36 3B4252 252B36 ECEFF4 B0BAC9 4C566A 5E6A7F 3F4759 465568 465568 5E7289 88C0D0 6AAABB A8D8E8 81A1C1 EBCB8B 8FBCBB 88C0D0'],
  ['mocha', 'Mocha', 1, '211E1B 191714 2B2622 19170F F0E4D6 B4A392 4A3D33 5A4B3E 352E28 554031 554031 7A5A43 D8A16E BF8854 EBC08E D8A16E E4C07A 8FAFD8 7FC4B0'],
  ['forest-dark', 'Forest', 1, '171F1A 121A14 202B23 121A14 E3EDE3 9FB5A1 3A4C3D 4A5E4D 263229 304D39 304D39 4B7059 8FCB9B 70B07C AFDEBB 8FCB9B E0C070 80B0D8 78C8B0'],
  ['ocean-deep', 'Ocean Deep', 1, '111E29 0C1720 192B38 0C1720 E0EDF4 98B2C2 304958 3E5A6C 1E3547 25485C 25485C 3A6478 65BDD5 4BA3BB 88D0E4 65BDD5 E0C070 7898D8 60C8B0'],
  ['burgundy-dark', 'Burgundy', 1, '21171D 1A1016 2D2028 1A1016 F1E4E9 BCA0AC 4A3440 5A4050 372028 513041 513041 714058 DC8AA7 C26F8E F0A8C0 DC8AA7 E0B870 90A8E0 80C8B0'],
  ['amber-terminal', 'Amber Terminal', 1, '201C14 18150E 2B261A 18150E F2E8CE B5A77E 4B412A 5C5234 352F1E 504324 504324 705C30 E4B95F CC9E44 F0CC82 E4B95F E09060 88B0D8 88C8A8'],
  ['carbon', 'Carbon', 1, '181818 121212 222222 121212 F0F0F0 AAAAAA 414141 525252 2D2D2D 3B3B3B 3B3B3B 5A5A5A C5C5C5 ABABAB DEDEDE C8C8C8 D8C080 A0C0E0 A0D0B8'],
  ['high-contrast-dark', 'High Contrast Dark', 1, '101010 090909 1A1A1A 090909 FFFFFF D0D0D0 777777 888888 252525 263F61 263F61 4A6FA0 8AB4FF 6898EE AAC8FF 8AB4FF FFD060 80D8FF 50E0B0'],
];

const LOTO_GOLD = { 'app-bg': '#F8F7F3', workspace: '#F0EFE9', surface: '#FDFCFA', paper: '#FBFAF6', text: '#292823', 'text-2': '#625F58', border: '#E3E0D6', 'border-2': '#D3CFC2', hover: '#EFEBE0', pressed: '#E6DFCB', 'sel-bg': '#F1EBDD', 'sel-border': '#D9CBA7', accent: '#876B3E', 'accent-d': '#725B32', 'accent-l': '#B79F72', danger: '#B3261E' };
const LOTO_DARK = { 'app-bg': '#201F1B', workspace: '#171613', surface: '#262521', paper: '#2B2A25', text: '#E8E4DA', 'text-2': '#ABA699', border: '#35332D', 'border-2': '#47443B', hover: '#302E28', pressed: '#3B382E', 'sel-bg': '#3A3424', 'sel-border': '#5C4F30', accent: '#B39560', 'accent-d': '#C9AE7C', 'accent-l': '#8E774A', danger: '#F4918A' };
const DANGER = { 0: LOTO_GOLD.danger, 1: LOTO_DARK.danger };

const fromRow = ([id, name, dark, row]) => {
  const c = Object.fromEntries(row.split(' ').map((v, i) => [ORDER[i], '#' + v]));
  return {
    id, name, dark,
    k: [c['k-math'], c['k-arg'], c['k-env']], // three accent hues that sit well with this palette
    t: {
      'app-bg': c['app-bg'], workspace: c.workspace, surface: c.surface, paper: c['code-bg'],
      text: c.text, 'text-2': c['text-2'], border: c.border, 'border-2': c['border-2'],
      hover: c.hover, pressed: c.pressed, 'sel-bg': c['sel-bg'], 'sel-border': c['sel-border'],
      accent: c.accent, 'accent-d': c['accent-d'], 'accent-l': c['accent-l'], danger: DANGER[dark],
    },
  };
};

const loto = ROWS.map(fromRow);

const OPAL_DEFAULT = {
  id: 'opal-light', name: 'Opal Default', dark: 0,
  t: { 'app-bg': '#FFF7F0', workspace: '#FFEBDD', surface: '#FFFBF7', paper: '#FFFFFF', text: '#2A1810', 'text-2': '#6E5648', border: '#EBD3C0', 'border-2': '#C4A894', hover: '#FFEBDD', pressed: '#F5DFCE', 'sel-bg': '#FFE4CE', 'sel-border': '#FFC08C', accent: '#F06D20', 'accent-d': '#B94712', 'accent-l': '#FF8B42', danger: '#B3261E' },
};
const OPAL_DARK = {
  id: 'opal-dark', name: 'Opal Dark', dark: 1,
  t: { 'app-bg': '#1C1410', workspace: '#140E0B', surface: '#2B1F19', paper: '#241914', text: '#F8ECE2', 'text-2': '#BDA595', border: '#3F2F26', 'border-2': '#5A463A', hover: '#3A2A22', pressed: '#4D372C', 'sel-bg': '#4A2F20', 'sel-border': '#B94712', accent: '#F06D20', 'accent-d': '#FF8B42', 'accent-l': '#F58A35', danger: '#F2877F' },
};
const MINT_DEFAULT = {
  id: 'mint-default', name: 'Mint', dark: 0,
  t: { 'app-bg': '#F2F0E9', workspace: '#E6E5DC', surface: '#FAF9F5', paper: '#FFFFFF', text: '#0A2D36', 'text-2': '#4F686E', border: '#DCDACE', 'border-2': '#C9C7BA', hover: '#E8EDE7', pressed: '#DCE7E2', 'sel-bg': '#E3EDE9', 'sel-border': '#83B5B2', accent: '#155D6B', 'accent-d': '#104C5B', 'accent-l': '#267C85', danger: '#A8352B' },
};
const MINT_DARK = {
  id: 'mint-dark', name: 'Mint Dark', dark: 1,
  t: { 'app-bg': '#0C262D', workspace: '#081C21', surface: '#11323B', paper: '#15363F', text: '#E4EEEB', 'text-2': '#9FB8B9', border: '#1F414A', 'border-2': '#2E5560', hover: '#17363F', pressed: '#1E444F', 'sel-bg': '#1B4048', 'sel-border': '#3B6F76', accent: '#4DABA9', 'accent-d': '#86D2CE', 'accent-l': '#62C7C7', danger: '#F0877D' },
};
const GOLD = { id: 'loto-gold', name: 'Loto Gold', dark: 0, t: LOTO_GOLD };
const GOLD_DARK = { id: 'loto-dark', name: 'Loto Gold Dark', dark: 1, t: LOTO_DARK };

// Ten base colours of the colour picker's Theme Colors grid for a theme: white, black, then colours of the theme itself.
// Palettes migrated from Loto carry their own three accent hues; the others borrow the same ones (light or dark set).
const K_LIGHT = ['#A2562C', '#3F5F8F', '#2F6F73'];
const K_DARK = ['#E3A074', '#8FB0E6', '#7FC4C8'];
export function themePalette(th) {
  const { t, dark } = th || OPAL_DEFAULT;
  const k = th?.k ?? (dark ? K_DARK : K_LIGHT);
  return [
    ['White', '#FFFFFF'], ['Black', '#000000'], ['Background', t.workspace], ['Text', t.text], ['Accent', t.accent],
    ['Accent 2', k[0]], ['Accent 3', k[1]], ['Accent 4', k[2]], ['Accent 5', t['accent-l']], ['Alert', t.danger],
  ].map(([name, hex]) => ({ name, hex: hex.toLowerCase() }));
}

export const DEFAULT_LIGHT_THEME = OPAL_DEFAULT.id;
export const DEFAULT_DARK_THEME = OPAL_DARK.id;

export const THEMES = [
  OPAL_DEFAULT, MINT_DEFAULT, GOLD, ...loto.filter((x) => !x.dark),
  OPAL_DARK, MINT_DARK, GOLD_DARK, ...loto.filter((x) => x.dark),
];

export const DARK_OF = {
  'opal-light': 'opal-dark',
  'mint-default': 'mint-dark',
  'loto-gold': 'loto-dark',
  amber: 'amber-terminal',
  'plum-classic': 'plum-midnight',
  ocean: 'ocean-deep',
  'high-contrast-light': 'high-contrast-dark',
  monochrome: 'carbon',
  coffee: 'mocha',
  terracotta: 'mocha',
  sage: 'forest-dark',
  eucalyptus: 'forest-dark',
  'olive-grove': 'forest-dark',
  rosewater: 'burgundy-dark',
  blush: 'burgundy-dark',
  arctic: 'northwind',
  glacier: 'northwind',
  porcelain: 'northwind',
  'lavender-mist': 'nightshade',
  lilac: 'nightshade',
};

export const LIGHT_OF = {};
Object.entries(DARK_OF).forEach(([l, d]) => { LIGHT_OF[d] = LIGHT_OF[d] || l; });

export function findTheme(id) {
  return THEMES.find((x) => x.id === id) || OPAL_DEFAULT;
}

export function resolveTheme(themeId, mode, systemIsDark) {
  const wantDark = mode === 'dark' || (mode === 'system' && systemIsDark);
  const th = findTheme(themeId);
  if (Boolean(th.dark) === wantDark) return th;
  const pairedId = wantDark ? (DARK_OF[th.id] || DEFAULT_DARK_THEME) : (LIGHT_OF[th.id] || DEFAULT_LIGHT_THEME);
  return findTheme(pairedId);
}

export function pairedThemeId(themeId) {
  const th = findTheme(themeId);
  return th.dark ? (LIGHT_OF[th.id] || DEFAULT_LIGHT_THEME) : (DARK_OF[th.id] || DEFAULT_DARK_THEME);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

function mixHex(a, b, ratio) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  return rgbToHex([0, 1, 2].map((i) => ca[i] * (1 - ratio) + cb[i] * ratio));
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Compute Opal semantic token overrides for a theme. Default Opal themes rely on tokens.css directly.
export function themeTokens(th) {
  if (!th || th.id === OPAL_DEFAULT.id || th.id === OPAL_DARK.id) return {};
  const { dark, t } = th;
  // Dark themes use bright accents meant for dark surfaces; deepen them for the solid Backstage rail & File tab so white text stays crisp.
  const baseRail = dark ? mixHex(t.accent, t.workspace, 0.55) : t['accent-d'];
  const fileBg = luminance(baseRail) > 0.24 ? mixHex(baseRail, '#000000', 0.35) : baseRail;
  const onAccent = luminance(t.accent) > 0.42 ? '#111111' : '#FFFFFF';
  return {
    '--bg-app': t['app-bg'],
    '--bg-surface': t.surface,
    '--bg-workspace': t.workspace,
    '--bg-hover': t.hover,
    '--bg-pressed': t.pressed,
    '--bg-selected': t['sel-bg'],
    '--text': t.text,
    '--text-soft': t['text-2'],
    '--text-on-accent': onAccent,
    '--text-accent': dark ? t.accent : t['accent-d'],
    '--line': t.border,
    '--line-strong': t['border-2'],
    '--line-selected': t['sel-border'],
    '--line-control': t['border-2'],
    '--file-bg': fileBg,
    '--file-bg-hover': mixHex(fileBg, '#FFFFFF', 0.08),
    '--file-bg-pressed': mixHex(fileBg, '#000000', 0.14),
    '--file-text': '#FFFFFF',
    '--accent': t.accent,
    '--accent-hover': t['accent-d'],
    '--accent-pressed': t['accent-l'],
    '--accent-soft': t['sel-border'],
    '--focus-ring': dark ? t['accent-l'] : t['accent-d'],
    '--danger': t.danger,
    '--success': dark ? '#94C27B' : '#3F6B2B',
    '--warning': t.accent,
    '--scrim': dark ? 'rgb(0 0 0 / 0.6)' : 'rgb(0 0 0 / 0.32)',
    '--shadow-pop': dark ? '0 6px 18px rgb(0 0 0 / 0.5), 0 1px 3px rgb(0 0 0 / 0.4)' : '0 6px 18px rgb(0 0 0 / 0.14), 0 1px 3px rgb(0 0 0 / 0.08)',
  };
}
