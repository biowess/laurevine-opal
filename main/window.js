import { app, BrowserWindow, nativeTheme } from 'electron';
import { fileURLToPath } from 'node:url';
import { DEFAULT_WINDOW, MIN_WINDOW, PRODUCT_NAME, WINDOW_BACKGROUND } from '../shared/constants.js';
import { createSplash } from './splash.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const PRELOAD = here('../preload/preload.cjs');
const INDEX = here('../renderer/index.html');
const ICON = here('../renderer/assets/icons/opal.png');

let mainWindow = null;
export const getMainWindow = () => mainWindow;

export function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  else if (!mainWindow.isVisible()) return; // still starting behind the splash
  mainWindow.focus();
}

export function createMainWindow({ dev = false } = {}) {
  const mac = process.platform === 'darwin';
  const splash = createSplash();
  const win = new BrowserWindow({
    ...DEFAULT_WINDOW,
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    title: PRODUCT_NAME,
    icon: ICON,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUND.dark : WINDOW_BACKGROUND.light,
    // The renderer draws its own title bar and window controls (macOS keeps its traffic lights).
    titleBarStyle: 'hidden',
    ...(mac ? { trafficLightPosition: { x: 14, y: 13 } } : {}),
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: dev,
    },
  });

  mainWindow = win;
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => splash.minElapsed.then(() => { if (!win.isDestroyed()) win.show(); splash.close(); }));
  win.on('closed', () => { splash.close(); if (mainWindow === win) mainWindow = null; });

  const pushMaximized = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('window:maximizedChanged', { maximized: win.isMaximized() || win.isFullScreen() });
  };
  const pushFullscreen = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('window:fullscreenChanged', { fullscreen: win.isFullScreen() });
  };
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, pushMaximized);
  for (const ev of ['enter-full-screen', 'leave-full-screen']) win.on(ev, pushFullscreen);

  win.loadFile(INDEX);
  if (dev) win.webContents.once('did-finish-load', () => win.webContents.openDevTools({ mode: 'detach' }));
  return win;
}

export const appVersions = () => ({
  name: PRODUCT_NAME,
  version: app.getVersion(),
  electron: process.versions.electron,
  chromium: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
});
