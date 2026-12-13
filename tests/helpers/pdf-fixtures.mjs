// Deterministic PDF fixture and temp-directory helpers for tests.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';

export async function withTempDir(t, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opal-test-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return fn(dir);
}

export async function makePdfBytes({ pages = 1, title = 'Opal Test', labels = [] } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([300, 400]);
    const text = labels[i] ?? `Page ${i + 1}`;
    page.drawText(text, { x: 24, y: 340, size: 16, font, color: rgb(0.1, 0.1, 0.1) });
  }
  return doc.save();
}

export async function writePdfFile(filePath, opts) {
  const bytes = await makePdfBytes(opts);
  await fs.writeFile(filePath, bytes);
  return bytes;
}
