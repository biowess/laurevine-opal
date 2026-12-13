// Organizer page operations, renderer side: checks the request, shows a preview + confirmation, calls `document:pageOperation`
// and reports what the service said. The service always writes a NEW file, so nothing here touches the open original; the caller
// (app/organizer.js) switches tabs only after `runPageOperation` resolves with a saved result.
// Page numbers are 1-based SOURCE page numbers (the selection's numbers), never positions in the staged sequence.
// Annotations and Research notes: they stay with the original and the copy starts without them (main enforces it, organizer.md), so a note
// can never attach to a moved, duplicated or deleted page. The confirmation says so, with the count the original keeps.
import { status } from '../../core/bus.js';
import { F, showDialog } from '../../app/dialog.js';
import { detail } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';

const TITLE = { reorder: ['Apply page order', 'layout-grid'], delete: ['Delete pages', 'trash-2'], duplicate: ['Duplicate pages', 'copy-plus'], rotate: ['Rotate pages', 'rotate-cw'], insertBlank: ['Insert blank page', 'file-plus'], crop: ['Crop pages', 'crop'], insertPages: ['Insert pages from PDF', 'file-input'] };
const KEPT = 'Bookmarks, page labels, named destinations, tagged structure, layers, fillable form fields and digital signatures are not carried into the copy, and links to pages are removed. After saving, Opal lists which of these this file had. If the PDF cannot be processed, nothing is written and the original stays as it is.';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = (ns) => ns.slice(0, 12).join(', ') + (ns.length > 12 ? ', …' : '');

/** The output sequence the service will build (mirrors its plan, for the preview only): [{ from, copy? }], from 0 = blank page. */
export function planPages(count, { op, order, pages = [], side = 'after' }) {
  const sel = new Set(pages);
  let steps = (order ?? Array.from({ length: count }, (_, i) => i + 1)).map((from) => ({ from }));
  if (op === 'delete') steps = steps.filter((s) => !sel.has(s.from));
  if (op === 'duplicate') steps = steps.flatMap((s) => (sel.has(s.from) ? [s, { ...s, copy: true }] : [s]));
  if (op === 'insertBlank') { const at = steps.findIndex((s) => s.from === pages[0]); if (at >= 0) steps.splice(side === 'before' ? at : at + 1, 0, { from: 0 }); }
  return steps;
}

/** Why the request cannot run (a sentence for the status bar), or '' when it can. */
export function problem(count, req) {
  const { op, order, pages = [] } = req;
  if (op === 'reorder') return order ? '' : 'The page order is unchanged, so there is nothing to apply.';
  if (op !== 'insertPages' && !pages.length) return 'Select the pages first.';
  if (op === 'insertBlank' && pages.length !== 1) return 'Select one page; the blank page is inserted after it.';
  if (op === 'delete' && !planPages(count, req).length) return 'A document needs at least one page; keep at least one page unselected.';
  if (op === 'crop' && (req.cropBoxes?.length !== pages.length || !req.cropBoxes.every((b) => b?.length === 4))) return 'Choose a valid crop rectangle first.';
  if (op === 'insertPages' && (!req.sourceId || !Array.isArray(req.sourcePages) || !req.sourcePages.length)) return 'Choose a source PDF and at least one page.';
  return '';
}

const summary = ({ op, pages = [], direction, sourcePages = [], sourceName = 'source PDF' }) => ({
  reorder: 'Write the staged page order to a new copy.',
  delete: `Delete ${plural(pages.length, 'page')} (${list(pages)}) from a new copy.`,
  duplicate: `Duplicate ${plural(pages.length, 'page')} (${list(pages)}) in a new copy; each duplicate follows its original.`,
  rotate: `Rotate ${plural(pages.length, 'page')} (${list(pages)}) ${direction === 'cw' ? 'clockwise' : 'counterclockwise'} in a new copy.`,
  insertBlank: `Insert a blank page after page ${pages[0]} in a new copy.`,
  crop: `Crop ${plural(pages.length, 'page')} (${list(pages)}) in a new copy.`,
  insertPages: `Insert ${plural(sourcePages.length, 'page')} from ${sourceName} into a new copy.`,
})[op];

function confirm(doc, req, notes) {
  const steps = planPages(doc.pages, req);
  const shown = steps.slice(0, 40).map((s) => (s.from ? `${s.from}${s.copy ? ' (copy)' : ''}` : 'blank')).join(', ') + (steps.length > 40 ? ', …' : '');
  const kept = notes ? ` ${plural(notes.total, 'annotation')} in this document stay there${req.op === 'delete' || req.op === 'duplicate' ? `; ${notes.affected} of them are on the selected pages` : ''}.` : '';
  return new Promise((resolve) => {
    let yes = false;
    showDialog({
      title: TITLE[req.op][0], icon: TITLE[req.op][1], ok: 'Save as new copy…', focusOk: true,
      fields: () => [
        F.note(`${summary(req)} ${doc.name} is not changed.`),
        F.note(`New copy: ${plural(steps.length, 'page')} (was ${doc.pages}). Source pages in order: ${shown}.`),
        F.note(`Annotations and Research notes stay with ${doc.name}; the new copy starts without them, so none can attach to the wrong page.${kept}`, { warn: true }),
        F.note(KEPT, { warn: true }),
      ],
      done: () => { yes = true; },
      onClose: () => setTimeout(() => resolve(yes)), // after `done` has set the answer
    });
  });
}

let busy = false; // one operation (and one native save dialog) at a time

/**
 * Confirms, then asks main for the new file. Resolves with the service result when a copy was saved, otherwise null (invalid,
 * declined, cancelled in the save dialog, or failed: the status bar says which, and the document and staged order stay as they were).
 * `notes` = { total, affected } annotations of the original, or null when they are not loaded.
 */
export async function runPageOperation({ doc, op, pages = [], order = null, direction, side = 'after', cropBoxes = null, rasters = null, sourceId = null, sourcePages = [], insertAt = null, sourceName = null, notes = null, skipConfirm = false }) {
  const req = { op, pages, order, direction, side, cropBoxes, sourceId, sourcePages, insertAt, sourceName };
  const bad = problem(doc.pages, req);
  if (bad) { status(bad); return null; }
  if (busy) { status('A page operation is already running'); return null; }
  busy = true;
  try {
    if (!skipConfirm && !(await confirm(doc, req, notes))) { status(`${TITLE[op][0]} cancelled; ${doc.name} is unchanged`); return null; }
    const spec = {
      op,
      ...(order && { order }),
      ...(op !== 'reorder' && op !== 'insertPages' && { pages }),
      ...(op === 'rotate' && { direction }),
      ...(op === 'insertBlank' && { side }),
      ...(op === 'crop' && { cropBoxes, ...(rasters && { rasters }) }),
      ...(op === 'insertPages' && { sourceId, sourcePages, insertAt }),
    };
    const res = await documents.pageOperation(doc.id, spec);
    if (res.canceled) { status(`${TITLE[op][0]} cancelled; ${doc.name} is unchanged`); return null; }
    showDialog({ title: 'New copy saved', icon: 'save', ok: null, fields: () => [F.note(`Saved ${res.name} (${plural(res.pageCount, 'page')}). ${doc.name} is unchanged.`), ...res.warnings.map((w) => F.note(w, { warn: true }))] });
    return res;
  } catch (err) {
    status(`Could not save the new copy: ${detail(err)}. ${doc.name} is unchanged`);
    return null;
  } finally {
    busy = false;
  }
}
