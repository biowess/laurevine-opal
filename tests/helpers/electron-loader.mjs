// Minimal test-only Electron stub for Node.js ESM imports.
const STUB_SOURCE = `
import os from 'node:os';
export const app = {
  isPackaged: false,
  getPath: () => os.tmpdir(),
  once: () => {},
};
export const dialog = {
  showSaveDialog: async () => ({ canceled: true }),
  showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
};
export const shell = {
  showItemInFolder: () => {},
  openPath: async () => '',
};
export const ipcMain = { handle: () => {} };
export const BrowserWindow = { fromWebContents: () => null };
export const nativeTheme = { themeSource: 'system' };
`;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'electron') {
    return { shortCircuit: true, url: 'opal-test://electron-stub' };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === 'opal-test://electron-stub') {
    return { shortCircuit: true, format: 'module', source: STUB_SOURCE };
  }
  return nextLoad(url, context);
}
