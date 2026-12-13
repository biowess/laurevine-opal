// Open-document lifecycle. `docs` is `{ items, active }`: the tab list and the active tab id. The active document is
// independent of the ribbon tab (ribbon.js, key `ribbonTab`) and of the workspace mode. Each tab keeps its own page,
// zoom, fit, layout, reading mode, panel preference and dirty flag. Real tabs wrap a handle issued by main
// (document-registry.js); the renderer never holds a path. There is still no PDF behind a tab (Phase 3).
import { bus, status } from '../core/bus.js';
import { clamp, on } from '../core/dom.js';
import { storage } from '../core/storage.js';
import { createStore } from '../core/store.js';
import { confirmDiscard } from '../features/documents/save-controller.js';
import { getDefaultView, getSettings } from '../features/settings/settings-controller.js';
import { createDocument, toSessionEntry } from '../models/document.js';
import { documents } from '../services/ipc.js';
import { layout } from './layout.js';

const PANEL_KEYS = ['leftOpen', 'rightOpen', 'leftPanel', 'rightPanel'];
const panelsOf = (l) => Object.fromEntries(PANEL_KEYS.map((k) => [k, l[k]]));

export const docs = createStore({ items: [], active: null });

export const activeDoc = (s = docs.get()) => s.items.find((d) => d.id === s.active) ?? null;

export const patchDoc = (patch, id = docs.get().active) => {
  const s = docs.get();
  docs.set({ items: s.items.map((d) => (d.id === id ? { ...d, ...patch } : d)) });
};

// The hook for features that modify a document: `dirty` means Opal holds changes no saved file contains yet.
// Only save-controller.js clears it, and only after a save whose output includes the edits. Nothing sets it on a real tab yet.
export const setDirty = (id, dirty) => patchDoc({ dirty: Boolean(dirty) }, id);

// Renames the file on disk (a sample tab has none, so only its label). Deliberately not part of undo history.
export async function renameDoc(id, input) {
  const d = docs.get().items.find((x) => x.id === id);
  let name = input.trim();
  if (!d || !name || name === d.name) return;
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  if (name === d.name || name.toLowerCase() === '.pdf') return;
  try {
    if (!d.sample) name = (await documents.rename(id, name)).name;
    sent = null; // main's saved session still holds the old path; send it again
    patchDoc({ name }, id);
    status(`Renamed to ${name}`);
  } catch (err) {
    status(`Could not rename ${d.name}: ${detail(err)}`);
  }
}

// Errors arrive as "CODE: detail" (shared/contracts.js); the detail never holds a path.
export const detail = (err) => /[A-Z][A-Z_]+: (.+)$/.exec(err?.message ?? '')?.[1] ?? 'unexpected error';

// Remembers an opened file in main's recent list unless the user turned history off (Settings > Privacy; on by default).
// Main keeps name and path in its own file; failures here never affect the open.
const remember = (id) => { if (getSettings().history !== false) documents.recentAdd(id).catch(() => { /* the recent list is a convenience */ }); };

// Duplicate policy: main returns the existing handle for a file this window already holds, so that tab is focused
// instead of a second one being added.
export function adopt(info) {
  const s = docs.get();
  if (s.items.some((d) => d.id === info.id)) {
    docs.set({ active: info.id });
    status(`${info.name} is already open`);
  } else {
    docs.set({ items: [...s.items, createDocument(info, getDefaultView(), panelsOf(layout.get()))], active: info.id });
    status(`Opened ${info.name}`);
  }
  remember(info.id);
}

// Real open: main shows the native dialog and registers the file.
export async function openFile() {
  try {
    const res = await documents.open();
    if (!res.canceled) { adopt(res.document); return true; }
  } catch (err) {
    status(`Could not open the document: ${detail(err)}`); // no tab is added on failure
  }
  return false;
}

// Empties main's recent list (also reachable from Settings > Privacy). Resolves either way; the outcome goes to the status bar.
export const clearRecent = () => documents.recentClear().then(() => status('Recent documents cleared'), (err) => status(`Could not clear recent documents: ${detail(err)}`));

// Reopens an entry of main's recent list by its opaque key; a file that is gone is dropped from the list by main.
export async function openRecent(key) {
  try {
    adopt((await documents.recentOpen(key)).document);
  } catch (err) {
    status(/NOT_FOUND|UNSUPPORTED_FILE/.test(err?.message ?? '') ? 'That document is no longer available and was removed from Recent' : `Could not open the document: ${detail(err)}`);
  }
}

// Drops the tab, then releases main's handle (the user's decision is already made). The file is never touched.
function removeDoc(id) {
  const s = docs.get();
  const i = s.items.findIndex((d) => d.id === id);
  if (i < 0) return;
  const gone = s.items[i];
  const items = s.items.filter((d) => d.id !== id);
  docs.set({ items, active: s.active === id ? (items[i] ?? items[i - 1])?.id ?? null : s.active });
  if (!gone.sample) documents.close(id).catch(() => { /* main also drops handles on reload/quit */ });
  bus.emit('doc:closed', id); // annotation/organizer stores keyed by document id clean up on this
}

// Features holding state that must reach disk before a tab goes away (annotation autosave) register `fn(id) -> Promise<boolean>`
// here. It runs after the user's decision and before removeDoc releases main's handle, which the sidecar write still needs.
// Each guard is bounded by its owner; false keeps the tab open (the guard says why).
const closeGuards = new Set();
export const onBeforeClose = (fn) => { closeGuards.add(fn); return () => closeGuards.delete(fn); };
const safeToClose = async (ids) => (await Promise.all(ids.flatMap((id) => [...closeGuards].map((fn) => fn(id))))).every(Boolean);

// Asks only when the tab holds unsaved Opal changes (confirmDiscard). Resolves to whether the tab was closed.
export async function closeDoc(id) {
  if (!(await confirmDiscard([id])) || !(await safeToClose([id]))) return false;
  removeDoc(id);
  return true;
}

// Closes every other tab. All prompts come first, so cancelling any of them leaves every tab open; the kept tab
// becomes active and its page, zoom, layout and panels are never touched.
export async function closeOthers(keepId) {
  const ids = docs.get().items.filter((d) => d.id !== keepId).map((d) => d.id);
  if (!ids.length || !(await confirmDiscard(ids)) || !(await safeToClose(ids))) return false;
  if (docs.get().active !== keepId) setActive(keepId);
  ids.forEach(removeDoc);
  return true;
}

export const setActive = (id) => docs.set({ active: id });

export function moveDoc(id, to) {
  const items = [...docs.get().items];
  const from = items.findIndex((d) => d.id === id);
  const target = clamp(to, 0, items.length - 1);
  if (from < 0 || from === target) return;
  items.splice(target, 0, items.splice(from, 1)[0]);
  docs.set({ items });
}

// ---------- Session: safe metadata only, and only when the user turned "Restore open documents" on ----------
// Consent is the explicit saved setting (`restore === true`); an untouched Settings page counts as off.
// Paths stay in main's session file (document:sessionSave); localStorage `session` holds names and view state.
const consent = () => getSettings().restore === true;
let ready = false; // false until the restore attempt finishes, so a half-restored list never overwrites the saved one
let sent = null; // what main was last told: the id list, or 'off'
let timer = 0;

function persist() {
  clearTimeout(timer);
  if (!ready) return;
  const on = consent();
  const real = docs.get().items.filter((d) => !d.sample);
  if (on) {
    const active = activeDoc();
    storage.set('session', { v: 1, active: active?.sample === false ? active.restoreKey : null, items: real.map(toSessionEntry) });
  } else {
    storage.remove('session');
  }
  const want = on ? real.map((d) => d.id).join('|') : 'off';
  if (want === sent) return;
  sent = want;
  documents.sessionSave(on, on ? real.map((d) => d.id) : []).catch(() => { sent = null; status('Could not update the saved session'); });
}
const schedule = () => { clearTimeout(timer); timer = setTimeout(persist, 750); };

async function restore() {
  if (!consent()) return; // never reopen anything without the user's setting
  const saved = storage.get('session');
  const entries = saved?.v === 1 && Array.isArray(saved.items) ? saved.items.filter((e) => e && typeof e.key === 'string') : [];
  if (!entries.length) return;
  const { results } = await documents.restore(entries.map((e) => e.key));
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const have = new Set(docs.get().items.map((d) => d.id));
  const restored = [];
  const lost = [];
  for (const r of results) {
    const entry = byKey.get(r.key);
    if (!r.document) { lost.push(String(entry?.name ?? 'a document').slice(0, 80)); continue; } // moved, deleted or no longer a PDF
    if (have.has(r.document.id)) continue;
    have.add(r.document.id);
    restored.push(createDocument(r.document, entry, panelsOf(layout.get())));
  }
  const s = docs.get();
  const active = restored.find((d) => d.restoreKey === saved.active)?.id ?? s.active;
  if (restored.length) docs.set({ items: [...s.items, ...restored], active });
  if (lost.length) status(`Could not reopen ${lost.length} document${lost.length > 1 ? 's' : ''} from the last session: ${lost.slice(0, 3).join(', ')}`);
}

// Called once from shell.js after the UI is mounted.
export function initDocs() {
  // The active tab's panel preference drives the sidebars, and sidebar changes are recorded on the active tab.
  docs.subscribe((s, prev) => { if (s.active !== prev.active) { const d = activeDoc(s); if (d) layout.set(d.panels); } });
  layout.subscribe((l) => {
    const d = activeDoc();
    if (d && PANEL_KEYS.some((k) => d.panels[k] !== l[k])) patchDoc({ panels: panelsOf(l) });
  });
  docs.subscribe(schedule);
  on(window, 'pagehide', persist);
  return restore()
    .catch((err) => status(`Could not restore the last session: ${detail(err)}`))
    .finally(() => {
      ready = true;
      persist();
      if (!docs.get().items.length && getSettings().startup === 'open') openFile(); // 'empty' and a failed restore need nothing: the empty state shows
    });
}
