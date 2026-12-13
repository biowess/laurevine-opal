// Save, Save As, Save a Copy, Reveal in Folder and the unsaved-changes prompt for open documents.
// Outcomes are strings so callers can tell what really happened: 'saved' | 'copied' | 'noop' | 'canceled' | 'unavailable' | 'busy' | 'failed' | 'revealed' | 'gone'.
// A tab is marked clean only when main reports `includesEdits: true`. Until the processing task writes edited output
// main saves a byte copy of the original, so a dirty document stays dirty after a save ('copied').
import { status } from '../../core/bus.js';
import { docs, detail, patchDoc } from '../../app/docs.js';
import { closeDialog, F, showDialog } from '../../app/dialog.js';
import { documents } from '../../services/ipc.js';

const find = (id) => docs.get().items.find((d) => d.id === id);
const busy = new Set(); // one native save at a time per document

// Shared guard: sample tabs have no file, a document is never saved twice at once, and failures reach the status bar.
async function run(id, verb, work) {
  const d = find(id);
  if (!d) return 'gone';
  if (d.sample) { status(`${d.name} is a sample document with no file behind it`); return 'unavailable'; }
  if (busy.has(id)) { status(`${d.name} is already being saved`); return 'busy'; }
  busy.add(id);
  try { return await work(d); } catch (err) { status(`Could not ${verb} ${d.name}: ${detail(err)}`); return 'failed'; } finally { busy.delete(id); }
}

// The destination is chosen in main's native dialog, which refuses the open original.
async function writeAs(d, suggestedName) {
  const res = await documents.save(d.id, 'save-as', suggestedName);
  if (res.canceled) return 'canceled';
  if (res.includesEdits === true) { patchDoc({ dirty: false }, d.id); status(`Saved ${res.name}`); return 'saved'; }
  if (find(d.id)?.dirty) { status(`Saved a copy of the original as ${res.name}. Your changes are not in it yet, so ${d.name} is still unsaved`); return 'copied'; }
  status(`Saved ${res.name}`); // shortcut: the tab keeps pointing at the original after Save As; retarget it when edited output exists
  return 'saved';
}

// Save never writes over the opened file: an unchanged document reports a no-op, a modified one goes through Save As.
export const saveDoc = (id) => run(id, 'save', (d) => {
  if (d.dirty) return writeAs(d);
  status(`${d.name} has no changes to save`);
  return 'noop';
});

export const saveDocAs = (id, suggestedName) => run(id, 'save', (d) => writeAs(d, suggestedName));

export const saveDocCopy = (id, suggestedName) => run(id, 'save a copy of', async (d) => {
  const res = await documents.save(d.id, 'copy', suggestedName); // a copy never changes the tab or its dirty state
  if (res.canceled) return 'canceled';
  status(`Saved a copy as ${res.name}; ${d.name} is unchanged`);
  return 'copied';
});

export const revealDoc = (id) => run(id, 'show', async (d) => {
  await documents.reveal(d.id);
  status(`Showing ${d.name} in its folder`);
  return 'revealed';
});

// Save / Don't save / Cancel. Escape, the close button and Cancel all mean "keep the document open".
function ask(d) {
  return new Promise((resolve) => {
    let answer = 'cancel';
    showDialog({
      title: 'Unsaved changes', icon: 'save', ok: d.sample ? null : 'Save', focusOk: true,
      fields: () => [
        F.note(`${d.name} has changes that are not in a saved PDF. Annotation edits are autosaved beside the document and reopen with it; anything else is discarded.`, { warn: true }),
        F.btn("Don't save", () => { answer = 'discard'; closeDialog(); }),
      ],
      done: () => { answer = 'save'; },
      onClose: () => setTimeout(() => resolve(answer)), // after `done` has set the answer
    });
  });
}

/** True when every listed tab may now be closed. Only dirty tabs ask; a failed or copy-only save keeps its tab (and everything is left open). */
export async function confirmDiscard(ids) {
  for (const id of ids) {
    if (!find(id)?.dirty) continue;
    const answer = await ask(find(id));
    if (answer === 'discard' || (answer === 'save' && (await saveDoc(id)) === 'saved')) continue;
    return false;
  }
  return true;
}
