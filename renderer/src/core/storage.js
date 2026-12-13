// Namespaced, failure-tolerant localStorage for renderer preferences.
// Documents never go here; the session keeps only safe view metadata (no paths) and only with the user's consent.
const PREFIX = 'opal.';

export const storage = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
  remove(key) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* storage unavailable */ }
  },
};

// Sidebar preferences are saved per side (layout.left / layout.right: open, panel, width) so the two sides never overwrite each other.
// The older single `layout` key is read as a fallback and dropped on the first save. Values are returned unvalidated; layout.js checks them.
const obj = (v) => (v && typeof v === 'object' ? v : {});
const SIDES = ['left', 'right'];

export function loadLayout() {
  const old = obj(storage.get('layout'));
  const saved = {};
  for (const side of SIDES) {
    const s = obj(storage.get(`layout.${side}`));
    saved[`${side}Open`] = s.open ?? old[`${side}Open`];
    saved[`${side}Panel`] = s.panel ?? old[`${side}Panel`];
    saved[`${side}Width`] = s.width ?? old[`${side}Width`];
  }
  return saved;
}

export function saveLayout(state) {
  for (const side of SIDES) storage.set(`layout.${side}`, { open: state[`${side}Open`], panel: state[`${side}Panel`], width: state[`${side}Width`] });
  storage.remove('layout');
}
