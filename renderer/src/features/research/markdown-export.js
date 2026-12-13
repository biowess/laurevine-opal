// Markdown export of a document's Research notes and linked highlights. `buildResearchMarkdown` is pure and
// deterministic; `exportResearchMarkdown` reads the Research repository, asks main to save UTF-8 text via a
// native dialog (`document:saveText`), and leaves the PDF, sidecar, and Research notes untouched.
import { detail } from '../../app/docs.js';
import { status } from '../../core/bus.js';
import { compareResearchNotes } from '../../models/research-note.js';
import { documents } from '../../services/ipc.js';
import { clean, line, quote, stamp } from '../annotations/markdown-export.js';

const EMPTY = 'There are no research notes to export in this document.';

/** Builds a collision-safe suggested filename for a Research notes export. */
export function exportResearchFileName(docName) {
  const base = clean(docName || '').replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\n]/g, '_').slice(0, 120).replace(/^[.\s]+|[.\s]+$/g, '');
  return `${base || 'document'} research notes.md`;
}

function formatHighlightLink(note, resolveAnnotation) {
  if (!note.annotationId) return null;
  const ann = typeof resolveAnnotation === 'function' ? resolveAnnotation(note.annotationId) : null;
  const broken = note.linkState === 'broken' || note.linkBroken === true || (typeof resolveAnnotation === 'function' && !ann);
  if (broken) return `Broken link (highlight \`${line(note.annotationId)}\` no longer exists)`;
  if (ann) {
    const label = ann.type ? line(ann.type) : 'highlight';
    const color = ann.color ? ` (${line(ann.color)})` : '';
    return `${label}${color} — \`${line(note.annotationId)}\``;
  }
  return `Linked (\`${line(note.annotationId)}\`)`;
}

/** Pure, deterministic Markdown builder for Research notes and highlight associations. */
export function buildResearchMarkdown({ name, pages, notes, resolveAnnotation = null, now = Date.now() }) {
  const sorted = [...notes].sort(compareResearchNotes);
  const out = [
    `# Research Notes: ${line(name.replace(/\.pdf$/i, ''))}`,
    '',
    `- **Document:** ${line(name)}`,
    `- **Pages:** ${pages}`,
    `- **Research Notes:** ${sorted.length}`,
    `- **Exported:** ${stamp(now)}`,
  ];

  let page = -1;
  let n = 0;
  for (const note of sorted) {
    if (note.pageIndex !== page) {
      page = note.pageIndex;
      n = 0;
      out.push('', `## Page ${page + 1}`);
    }
    n += 1;
    const heading = note.collection ? `${n}. ${line(note.collection)}` : `${n}. Research Note`;
    out.push('', `### ${heading}`, '', `- **Reference:** [Page ${page + 1}](#page-${page + 1})`);
    if (note.collection) out.push(`- **Collection:** ${line(note.collection)}`);
    out.push(`- **Created:** ${stamp(note.created)}`);
    if (note.modified !== note.created) out.push(`- **Modified:** ${stamp(note.modified)}`);

    const linkDesc = formatHighlightLink(note, resolveAnnotation);
    if (linkDesc) out.push(`- **Linked Highlight:** ${linkDesc}`);
    if (note.quote) out.push('', '**Highlight Context**', '', quote(note.quote));
    if (note.text) out.push('', '**Note**', '', quote(note.text));
  }

  return `${out.join('\n')}\n`;
}

const busy = new Set();

/** Exports a document's Research notes and linked highlights as UTF-8 Markdown via main's native save dialog. */
export async function exportResearchMarkdown(doc, { repo, annotations = null, api = documents, now = Date.now } = {}) {
  if (!doc || doc.sample || !repo) {
    status(`The research notes of ${doc?.name ?? 'this document'} are not available to export`);
    return 'unavailable';
  }
  if (!repo.has(doc.id)) {
    try {
      const loaded = await repo.load(doc.id);
      if (loaded?.missingDocument) {
        status(`The research notes of ${doc.name} are not available to export`);
        return 'unavailable';
      }
    } catch (err) {
      status(`Could not load research notes: ${detail(err)}`);
      return 'failed';
    }
  }
  const notes = repo.list(doc.id);
  if (!notes.length) {
    status(EMPTY);
    return 'empty';
  }
  if (busy.has(doc.id)) {
    status(`${doc.name} is already being exported`);
    return 'busy';
  }
  busy.add(doc.id);
  try {
    const resolveAnnotation = annotations?.has?.(doc.id) ? (id) => annotations.get(doc.id, id) : null;
    const markdown = buildResearchMarkdown({ name: doc.name, pages: doc.pages, notes, resolveAnnotation, now: now() });
    const res = await api.saveText(doc.id, exportResearchFileName(doc.name), markdown);
    if (res.canceled) return 'canceled';
    status(`Exported ${notes.length} research note${notes.length === 1 ? '' : 's'} to ${res.name}`);
    return 'saved';
  } catch (err) {
    status(`Could not export research notes: ${detail(err)}`);
    return 'failed';
  } finally {
    busy.delete(doc.id);
  }
}

/** Pure, deterministic Markdown builder for cross-document Research synthesis across paired documents. */
export function buildResearchSynthesisMarkdown({ docs, notes, resolveAnnotation = null, filterLabel = '', now = Date.now() }) {
  const docList = (docs ?? []).filter(Boolean);
  const out = [
    '# Research Synthesis Notes',
    '',
    `- **Documents:** ${docList.map((d) => `${line(d.name)} (${d.pages} pp.)`).join(' · ') || 'None'}`,
    `- **Total Notes:** ${notes.length}`,
    ...(filterLabel ? [`- **Filter:** ${line(filterLabel)}`] : []),
    `- **Exported:** ${stamp(now)}`,
  ];

  for (const doc of docList) {
    const docNotes = notes.filter((n) => n.docId === doc.id).sort(compareResearchNotes);
    if (!docNotes.length) continue;
    out.push('', `## ${line(doc.name.replace(/\.pdf$/i, ''))} (${docNotes.length})`);
    let page = -1;
    let n = 0;
    for (const note of docNotes) {
      if (note.pageIndex !== page) {
        page = note.pageIndex;
        n = 0;
        out.push('', `### Page ${page + 1}`);
      }
      n += 1;
      const heading = note.collection ? `${n}. ${line(note.collection)}` : `${n}. Research Note`;
      out.push('', `#### ${heading}`, '', `- **Reference:** Page ${page + 1}`);
      if (note.collection) out.push(`- **Collection:** ${line(note.collection)}`);
      out.push(`- **Created:** ${stamp(note.created)}`);
      if (note.modified !== note.created) out.push(`- **Modified:** ${stamp(note.modified)}`);
      const linkDesc = formatHighlightLink(note, (id) => resolveAnnotation?.(doc.id, id) ?? null);
      if (linkDesc) out.push(`- **Linked Highlight:** ${linkDesc}`);
      if (note.quote) out.push('', '**Quote**', '', quote(note.quote));
      if (note.text) out.push('', '**Note**', '', quote(note.text));
    }
  }
  return `${out.join('\n')}\n`;
}

/** Exports paired Research workspace notes as a single UTF-8 Markdown synthesis document. */
export async function exportResearchSynthesis({ primaryDoc, secondaryDoc, notes, annotations = null, filterLabel = '', api = documents, now = Date.now } = {}) {
  const anchorDoc = primaryDoc || secondaryDoc;
  if (!anchorDoc || !notes?.length) {
    status(EMPTY);
    return 'empty';
  }
  if (busy.has('synthesis')) {
    status('Research synthesis is already being exported');
    return 'busy';
  }
  busy.add('synthesis');
  try {
    const resolveAnnotation = annotations ? (docId, id) => (annotations.has?.(docId) ? annotations.get(docId, id) : null) : null;
    const markdown = buildResearchSynthesisMarkdown({
      docs: [primaryDoc, secondaryDoc].filter(Boolean),
      notes,
      resolveAnnotation,
      filterLabel,
      now: now(),
    });
    const base = primaryDoc && secondaryDoc
      ? `${exportResearchFileName(primaryDoc.name).replace(/ research notes\.md$/i, '')} + ${exportResearchFileName(secondaryDoc.name).replace(/ research notes\.md$/i, '')} synthesis.md`
      : exportResearchFileName(anchorDoc.name);
    const res = await api.saveText(anchorDoc.id, base.slice(0, 160), markdown);
    if (res.canceled) return 'canceled';
    status(`Exported ${notes.length} research note${notes.length === 1 ? '' : 's'} to ${res.name}`);
    return 'saved';
  } catch (err) {
    status(`Could not export research notes: ${detail(err)}`);
    return 'failed';
  } finally {
    busy.delete('synthesis');
  }
}
