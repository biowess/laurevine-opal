// Main-process print service behind document:printers and document:print (shared/contracts.js).
// Builds an isolated, script-free hidden BrowserWindow from renderer-provided PDF.js page PNGs in a private
// temp directory, invokes Electron's native print dialog (or printToPDF for Save as PDF), and always cleans up.
import { app, BrowserWindow, dialog } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail, writeFileAtomic } from './file-service.js';

function buildPrintCss({ orientation, color }) {
  const pageSize = orientation === 'landscape' ? 'landscape' : orientation === 'portrait' ? 'portrait' : 'auto';
  const filter = color === 'gray' ? 'filter: grayscale(100%);' : '';
  return `@page { margin: 0; size: ${pageSize}; }
html, body { margin: 0; padding: 0; background: #fff; }
.print-page { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; page-break-after: always; break-after: page; overflow: hidden; }
.print-page:last-child { page-break-after: auto; break-after: auto; }
.print-page img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: block; ${filter} }
`;
}

function buildPrintHtml(fileNames) {
  const sections = fileNames.map((f) => `<section class="print-page"><img src="${f}" alt=""></section>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self';">
  <link rel="stylesheet" href="print.css">
</head>
<body>
${sections}
</body>
</html>
`;
}

function runNativePrint(contents, options) {
  return new Promise((resolve, reject) => {
    contents.print(options, (success, failureReason) => {
      if (success) return resolve({ canceled: false });
      const reason = String(failureReason || '');
      if (/cancel/i.test(reason)) return resolve({ canceled: true });
      reject(new ContractError(ERROR_CODES.IO_ERROR, reason || 'print failed'));
    });
  });
}

export function createPrintService({ registry }) {
  async function listPrinters(_payload, { sender }) {
    if (!sender || sender.isDestroyed()) return { printers: [] };
    try {
      const list = await sender.getPrintersAsync();
      const printers = list
        .filter((p) => typeof p?.name === 'string' && p.name.length > 0 && p.name.length <= LIMITS.MAX_PRINTER_NAME_LENGTH)
        .map((p) => ({
          name: p.name,
          displayName: String(p.displayName || p.name).slice(0, LIMITS.MAX_PRINTER_NAME_LENGTH),
          isDefault: Boolean(p.isDefault),
        }));
      return { printers };
    } catch {
      return { printers: [] };
    }
  }

  async function printDocument({ id, pages, copies, orientation, color, printer }, { win, sender }) {
    const rec = registry.lookup(id, sender.id);
    const clampedCopies = Math.min(Math.max(1, copies), LIMITS.MAX_PRINT_COPIES);
    const tmpDir = await fs.mkdtemp(path.join(app.getPath('temp'), 'opal-print-'));
    let printWin = null;

    try {
      const fileNames = [];
      for (let i = 0; i < pages.length; i++) {
        const fileName = `page-${String(i + 1).padStart(4, '0')}.png`;
        await fs.writeFile(path.join(tmpDir, fileName), pages[i].bytes);
        fileNames.push(fileName);
      }
      await fs.writeFile(path.join(tmpDir, 'print.css'), buildPrintCss({ orientation, color }), 'utf8');
      await fs.writeFile(path.join(tmpDir, 'print.html'), buildPrintHtml(fileNames), 'utf8');

      printWin = new BrowserWindow({
        show: false,
        parent: win && !win.isDestroyed() ? win : undefined,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          javascript: false,
        },
      });
      await printWin.loadFile(path.join(tmpDir, 'print.html'));
      if (rec.closed) throw new ContractError(ERROR_CODES.NOT_FOUND, 'document was closed while printing');

      const landscapeOpt = orientation === 'landscape' ? { landscape: true } : orientation === 'portrait' ? { landscape: false } : {};

      if (printer === '__pdf__') {
        const { name } = path.parse(rec.name);
        const res = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, {
          defaultPath: path.join(path.dirname(rec.path), `${name} print.pdf`),
          filters: PDF_FILTER,
        });
        if (res.canceled || !res.filePath) return { canceled: true };
        const dest = path.resolve(res.filePath);
        await assertNotOriginal(rec, dest);
        const pdfBytes = await printWin.webContents.printToPDF({
          printBackground: true,
          margins: { marginType: 'none' },
          ...landscapeOpt,
        });
        await writeFileAtomic(dest, (fh) => fh.writeFile(pdfBytes));
        return { canceled: false, mode: 'pdf', name: path.basename(dest), pageCount: pages.length };
      }

      const printRes = await runNativePrint(printWin.webContents, {
        silent: false,
        printBackground: true,
        copies: clampedCopies,
        color: color !== 'gray',
        margins: { marginType: 'none' },
        ...landscapeOpt,
        ...(printer !== '__system__' ? { deviceName: printer } : {}),
      });
      if (printRes.canceled) return { canceled: true };
      return { canceled: false, mode: 'print', pageCount: pages.length };
    } catch (err) {
      throw fail(err);
    } finally {
      if (printWin && !printWin.isDestroyed()) printWin.destroy();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    [CHANNELS.documentPrinters]: listPrinters,
    [CHANNELS.documentPrint]: printDocument,
  };
}
