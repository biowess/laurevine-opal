// Annotation autosave: decides WHEN the repository writes its sidecar (annotation-repository.js `flush`). Only committed changes
// count: the repository raises 'annotations:changed' after add/update/remove/restore, never for drags or previews.
// Policy: write after DEBOUNCE_MS of quiet, but never later than MAX_WAIT_MS after the first unsaved change (so a long burst
// is coalesced into few writes yet cannot sit in memory forever). A failed write is retried every RETRY_MS and reported once.
// "Saved" here means the sidecar beside the document, not a PDF: the PDF is never written by autosave (docs/features/annotations.md).
// Close paths use bounded flushes (`flushDoc`, `flushAll`): they wait at most FLUSH_TIMEOUT_MS and report failure instead of hanging.
import { bus, status } from '../../core/bus.js';

export const DEBOUNCE_MS = 800;
export const MAX_WAIT_MS = 5000;
export const RETRY_MS = 10000;
export const FLUSH_TIMEOUT_MS = 3000; // keep below the 4 s main waits for the window-close flush (main/ipc.js)

// onState(docId, 'saved' | 'pending' | 'failed') is the tab's sidecar state; 'pending' covers waiting and writing.
export function createAnnotationAutosave({ repo, onState = () => {}, report = () => {}, timeout = FLUSH_TIMEOUT_MS }) {
  const docs = new Map(); // docId -> { timer, since (first unsaved change), state, reported, warned }
  const shown = (s) => (s === 'saving' ? 'pending' : s);
  const entry = (id) => { let e = docs.get(id); if (!e) docs.set(id, e = { timer: 0, since: 0, state: 'saved', reported: false, warned: false }); return e; };
  const set = (id, e, state) => { const before = shown(e.state); e.state = state; if (shown(state) !== before) onState(id, shown(state)); };
  const arm = (id, e, ms) => { clearTimeout(e.timer); e.timer = setTimeout(() => { saveNow(id); }, ms); };

  // Writes now. Resolves true when saved (or nothing to save), false when the write failed; never rejects.
  async function saveNow(id) {
    const e = entry(id);
    clearTimeout(e.timer);
    e.timer = 0;
    if (!repo.has(id)) return true;
    set(id, e, 'saving');
    try {
      await repo.flush(id);
    } catch (err) {
      console.error('[annotations] save failed', err);
      set(id, e, 'failed');
      if (!e.reported) { e.reported = true; report('Annotations could not be saved. Opal keeps retrying; recent changes are not protected yet.'); }
      arm(id, e, RETRY_MS);
      return false;
    }
    if (e.reported) report('Annotations saved.');
    e.reported = false;
    e.warned = false;
    if (!e.timer) { e.since = 0; set(id, e, 'saved'); } // a timer here means a newer change arrived during the write
    return true;
  }

  function changed(id) {
    const e = entry(id);
    const t = Date.now();
    e.since ||= t;
    set(id, e, 'pending');
    arm(id, e, Math.max(0, Math.min(DEBOUNCE_MS, e.since + MAX_WAIT_MS - t)));
  }

  // The model was (re)loaded from disk: nothing is unsaved.
  function loaded(id) {
    const e = entry(id);
    clearTimeout(e.timer);
    Object.assign(e, { timer: 0, since: 0, reported: false, warned: false });
    set(id, e, 'saved');
  }

  function forget(id) { clearTimeout(docs.get(id)?.timer); docs.delete(id); }

  // `work` never rejects; `late` is the answer when it does not finish in time.
  const bounded = (work, late) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(late), timeout);
    work.then((v) => { clearTimeout(t); resolve(v); });
  });
  const flushDoc = (id) => bounded(saveNow(id), false);
  const unsaved = () => [...docs].filter(([, e]) => e.state !== 'saved').map(([id]) => id);

  // Bounded flush of every document with unsaved or in-flight changes. Resolves to the number of documents NOT saved
  // (a timeout counts them all), so the caller can report an explicit failure.
  function flushAll() {
    const ids = unsaved();
    return bounded(Promise.all(ids.map(saveNow)).then((ok) => ok.filter((x) => !x).length), ids.length);
  }

  // Tab-close guard (docs.js onBeforeClose): true when closing loses nothing. A failed flush keeps the tab open once and says why;
  // closing it again accepts the loss.
  async function beforeClose(id) {
    const e = docs.get(id);
    if (!e || e.state === 'saved') return true;
    if (await flushDoc(id)) return true;
    if (e.warned) return true;
    e.warned = true;
    report('Annotations for this document could not be saved. Close the tab again to discard them.');
    return false;
  }

  return { changed, loaded, forget, flushDoc, flushAll, beforeClose, state: (id) => shown(docs.get(id)?.state ?? 'saved') };
}

// Wires autosave to the app: the repository's change events, tab close (`beforeClose` registers a guard with the tab store),
// and main's window-close request (`ipc` is services/ipc.js `annotations`). `setSync(docId, state)` publishes the tab's sidecar state.
export function mountAnnotationAutosave({ repo, setSync, beforeClose, ipc, report = status }) {
  const auto = createAnnotationAutosave({ repo, onState: setSync, report });
  bus.on('annotations:changed', (e) => (e.source === 'load' ? auto.loaded(e.docId) : auto.changed(e.docId)));
  bus.on('doc:closed', (id) => auto.forget(id));
  beforeClose(auto.beforeClose);
  ipc.onFlushRequest(async () => { await ipc.flushed(await auto.flushAll()).catch(() => { /* main times out and closes anyway */ }); });
  return auto;
}
