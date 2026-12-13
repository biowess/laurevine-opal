// Bootstrap only: wires the single-purpose modules together.
import { app, BrowserWindow } from 'electron';
import { APP_ID } from '../shared/constants.js';
import { applySecurityPolicy } from './security.js';
import { applyGpuPolicy } from './gpu.js';
import { flushBeforeClose, registerIpc } from './ipc.js';
import { createMainWindow, focusMainWindow } from './window.js';

const dev = process.argv.includes('--dev');

applyGpuPolicy();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  applySecurityPolicy();
  registerIpc();

  app.on('second-instance', () => focusMainWindow());
  app.on('browser-window-created', (_e, win) => win.on('close', (e) => flushBeforeClose(e, win))); // flush annotation autosave before the window goes
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow({ dev }); });

  app.whenReady().then(() => createMainWindow({ dev }));
}
