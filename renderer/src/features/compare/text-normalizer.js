// Page-aware text reconstruction and normalization for PDF comparison.
// Preserves page boundaries, reading order, and source page references while normalizing only
// clearly irrelevant differences (line endings, repeated whitespace, optional hyphenation policy).

/** Reconstructs ordered text lines from PDF.js TextContent items, preserving hasEOL breaks. */
export function extractLinesFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lines = [];
  let cur = '';
  for (const it of items) {
    if (typeof it?.str !== 'string') continue;
    cur += it.str;
    if (it.hasEOL) {
      lines.push(cur);
      cur = '';
    }
  }
  if (cur.length > 0) lines.push(cur);
  return lines.join('\n');
}

/** Normalizes extracted page text according to the comparison policy. */
export function normalizePageText(rawText, options = {}) {
  if (typeof rawText !== 'string' || rawText.length === 0) return '';
  const {
    normalizeLineEndings = true,
    collapseWhitespace = true,
    dehyphenate = false,
  } = options;

  let text = rawText;
  if (normalizeLineEndings) {
    text = text.replace(/\r\n?/g, '\n');
  }
  if (dehyphenate) {
    text = text.replace(/\u00AD/g, '').replace(/([A-Za-z])-\n([a-z])/g, '$1$2');
  }
  if (collapseWhitespace) {
    text = text
      .split('\n')
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  return text;
}

/** Extracts and normalizes one PDF.js page's text items while tracking whether text exists. */
export function buildNormalizedPage(pageNumber, items, options = {}) {
  const raw = extractLinesFromItems(items);
  const text = normalizePageText(raw, options);
  return {
    pageNumber,
    text,
    rawCharCount: raw.length,
    hasText: text.trim().length > 0,
  };
}
