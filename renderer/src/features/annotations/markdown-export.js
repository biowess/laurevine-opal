// Markdown export of a document's annotations (docs/features/annotations.md, Markdown export). `buildMarkdown` is pure and
// deterministic: the same records and `now` give the same text. `exportAnnotationsMarkdown` reads the live repository, asks main
// to save the text through a native dialog (document:saveText) and writes nothing else: the PDF and the sidecar are untouched.
// Only the file name, page count and the records' own fields are exported: no path, document key or page text beyond `quote`.
import { status } from '../../core/bus.js';
import { detail } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';

const NAMES = { highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', squiggly: 'Squiggly underline', note: 'Sticky note', comment: 'Text comment', callout: 'Callout', pen: 'Pen drawing', line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse' };
const EMPTY = 'There are no annotations to export in this document.';

// Control characters and bidi overrides (they can reorder text on screen) are dropped; tabs become spaces.
export const clean = (s) => String(s).replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
// Backslash-escapes Markdown syntax; list markers are only special at the start of a line.
export const esc = (s) => s.replace(/[\\`*_[\]<>|~&#]/g, '\\$&').replace(/^(\s*)([-+]|\d+[.)])(?=\s)/gm, (m, ws, tok) => `${ws}${tok.slice(0, -1)}\\${tok.slice(-1)}`);
export const line = (s) => esc(clean(s).replace(/\s+/g, ' ').trim());
export const quote = (s) => clean(s).split('\n').map((l) => `> ${esc(l.trim())}`.trimEnd()).join('\n');
export const stamp = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ').replace(/:\d\d\.\d+Z$/, ' UTC') : 'unknown');

// "<name> annotations.md" with characters that are invalid in file names replaced.
export function exportFileName(docName) {
  const base = clean(docName).replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\n]/g, '_').slice(0, 120).replace(/^[.\s]+|[.\s]+$/g, '');
  return `${base || 'document'} annotations.md`;
}

// Pages ascending, then creation time (the Annotations panel's reading order), then id so equal times stay stable.
export function buildMarkdown({ name, pages, annotations, now }) {
  const sorted = [...annotations].sort((a, b) => a.pageIndex - b.pageIndex || a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out = [`# Annotations: ${line(name.replace(/\.pdf$/i, ''))}`, '', `- **Document:** ${line(name)}`, `- **Pages:** ${pages}`,
    `- **Annotations:** ${sorted.length}`, `- **Exported:** ${stamp(now)}`];
  let page = -1;
  let n = 0;
  for (const a of sorted) {
    if (a.pageIndex !== page) { page = a.pageIndex; n = 0; out.push('', `## Page ${page + 1}`); }
    n += 1;
    out.push('', `### ${n}. ${NAMES[a.type] ?? a.type} (${a.color})`, '', `- **Reference:** [Page ${page + 1}](#page-${page + 1})`);
    if (a.author) out.push(`- **Author:** ${line(a.author)}`);
    out.push(`- **Created:** ${stamp(a.created)}`);
    if (a.modified !== a.created) out.push(`- **Modified:** ${stamp(a.modified)}`);
    if (a.quote) out.push('', '**Quote**', '', quote(a.quote));
    if (a.text) out.push('', '**Comment**', '', quote(a.text));
  }
  return `${out.join('\n')}\n`;
}

const busy = new Set(); // one export dialog per document at a time

// Outcome strings, like features/documents/save-controller.js: 'saved' | 'empty' | 'canceled' | 'unavailable' | 'busy' | 'failed'.
export async function exportAnnotationsMarkdown(doc, { repo, api = documents, now = Date.now } = {}) {
  if (doc.sample || !repo.has(doc.id)) { status(`The annotations of ${doc.name} are not available to export`); return 'unavailable'; } // an unloaded model must not pass as "none"
  const annotations = repo.list(doc.id);
  if (!annotations.length) { status(EMPTY); return 'empty'; }
  if (busy.has(doc.id)) { status(`${doc.name} is already being exported`); return 'busy'; }
  busy.add(doc.id);
  try {
    const res = await api.saveText(doc.id, exportFileName(doc.name), buildMarkdown({ name: doc.name, pages: doc.pages, annotations, now: now() }));
    if (res.canceled) return 'canceled';
    status(`Exported ${annotations.length} annotation${annotations.length === 1 ? '' : 's'} to ${res.name}`);
    return 'saved';
  } catch (err) {
    status(`Could not export annotations: ${detail(err)}`);
    return 'failed';
  } finally { busy.delete(doc.id); }
}
