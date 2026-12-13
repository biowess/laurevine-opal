// Deterministic local blank-page detection over a PDFDocumentProxy without mutating the file.
// A page is blank when it has no non-whitespace text items and no painting/drawing/image operators.
import { OPS } from '../../../vendor/pdfjs/build/pdf.mjs';

const DRAW_OPS = new Set([
  OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
  OPS.closeFillStroke, OPS.closeEOFillStroke, OPS.shadingFill, OPS.rawFillPath,
  OPS.paintXObject, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup,
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup,
  OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask,
].filter((v) => typeof v === 'number'));

export function hasDrawingOperator(fnArray, drawOps = DRAW_OPS) {
  for (let i = 0; i < fnArray.length; i += 1) {
    if (drawOps.has(fnArray[i])) return true;
  }
  return false;
}

export function hasVisibleText(textContent) {
  return Boolean(textContent?.items?.some((item) => typeof item?.str === 'string' && item.str.trim().length > 0));
}

/** Returns a sorted array of 1-based page numbers that have no visible text or drawing/image operations. */
export async function detectBlankPages(pdf) {
  const blank = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    try {
      const text = await page.getTextContent();
      if (hasVisibleText(text)) continue;
      const ops = await page.getOperatorList();
      if (!hasDrawingOperator(ops?.fnArray ?? [])) blank.push(n);
    } finally {
      page.cleanup();
    }
  }
  return blank;
}
