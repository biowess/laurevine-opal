// Explicit "save a copy with annotations" from the renderer side (docs/features/annotations.md, Export). It sends the live repository
// model as sidecar JSON and reports what main embedded. Main (pdf-export-service.js) picks the destination, never overwrites the
// original, and embeds supported records as standard PDF annotations; no PDF editing, DOM or path handling happens here.
// The sidecar and the original PDF are not touched, so a repeated export simply makes another copy.
import { detail } from '../../app/docs.js';
import { status } from '../../core/bus.js';
import { documents } from '../../services/ipc.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function describeExport({ name, embedded, skipped }) {
  return `Saved ${name} with ${plural(embedded, 'annotation')} embedded${skipped ? `; ${skipped} not embedded` : ''}.`;
}

// Resolves { canceled: true } when the user dismisses the dialog, else { canceled: false, name, size, embedded, replaced, skipped, warnings, message }.
// `warnings` lists every record or document feature that could not be carried over faithfully: show them all, they are the contract.
// Rejects (message "CODE: detail") on failure; nothing is written then.
export async function exportAnnotatedCopy(docId, { repo, api = documents, suggestedName } = {}) {
  if (!repo.has(docId)) throw new Error('annotations are not loaded for this document'); // an unloaded model must not pass as "no annotations"
  if (repo.list(docId).length === 0) return { canceled: false, embedded: 0, skipped: 0, replaced: 0, warnings: [], message: 'There are no annotations to embed in this document.' };
  const res = await api.exportAnnotated(docId, repo.serialize(docId), suggestedName);
  return res.canceled ? res : { ...res, message: describeExport(res) };
}

/** UI entry point for exporting a document's annotations into a new PDF copy, reporting status and any warnings. */
export async function exportAnnotatedDoc(doc, { repo, onWarnings, suggestedName } = {}) {
  if (!doc) return;
  if (doc.sample) { status(`${doc.name} is a sample document with no file behind it`); return; }
  try {
    const res = await exportAnnotatedCopy(doc.id, { repo, suggestedName });
    if (res.canceled) return;
    status(res.message);
    if (res.warnings?.length) onWarnings?.(res);
  } catch (err) {
    status(`Could not export PDF: ${detail(err)}`);
  }
}
