// Borderless splash shown while the main window loads. It stays up at least SPLASH.minMs after it appears, longer if the app is not ready.
import { BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import { PRODUCT_NAME, SPLASH, WINDOW_BACKGROUND } from '../shared/constants.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

export function createSplash() {
  const win = new BrowserWindow({
    width: SPLASH.width,
    height: SPLASH.height,
    useContentSize: true,
    title: PRODUCT_NAME,
    icon: here('../renderer/assets/icons/opal.png'),
    frame: false,
    show: false,
    center: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: WINDOW_BACKGROUND.dark,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: false },
  });

  // Resolves once the splash has been visible for minMs. A splash that fails to load must never hold the app back.
  const minElapsed = new Promise((resolve) => {
    win.once('ready-to-show', () => { win.show(); setTimeout(resolve, SPLASH.minMs); });
    win.webContents.once('did-fail-load', resolve);
  });
  win.loadFile(here('../renderer/splash.html'));

  // destroy(), not close(): the app-wide close hook would wait for an annotation flush this window cannot answer.
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  return { minElapsed, close };
}
