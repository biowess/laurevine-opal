// Values shared by the main process. The renderer reads them through the preload bridge (app:info).
export const PRODUCT_NAME = 'Laurevine Opal';
export const APP_ID = 'com.biowess.laurevineopal';
export const MIN_WINDOW = Object.freeze({ width: 560, height: 600 });
export const SPLASH = Object.freeze({ width: 720, height: 427, minMs: 2000 }); // 720x427 keeps the aspect ratio of renderer/assets/splash.webp
export const DEFAULT_WINDOW = Object.freeze({ width: 1360, height: 860 });
// Keep in step with --color-paper / --color-night in renderer/styles/tokens.css
export const WINDOW_BACKGROUND = Object.freeze({ light: '#FFF7F0', dark: '#1C1410' });
