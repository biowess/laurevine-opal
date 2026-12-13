// Single global shortcut registry and keydown dispatcher to prevent conflicting handlers across modules.
import { on, qs } from '../../core/dom.js';
import { platform } from '../../services/ipc.js';

const isMac = platform === 'darwin';

const KEY_ALIASES = {
  '+': '=',
  add: '=',
  subtract: '-',
  esc: 'escape',
  ' ': 'space',
};

function normalizeKey(raw) {
  const k = String(raw || '').trim().toLowerCase();
  return KEY_ALIASES[k] ?? k;
}

export function normalizeCombo(combo) {
  const parts = String(combo || '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return '';
  let mod = false, ctrl = false, meta = false, alt = false, shift = false, key = '';
  for (const p of parts) {
    if (p === 'mod') mod = true;
    else if (p === 'ctrl' || p === 'control') ctrl = true;
    else if (p === 'meta' || p === 'cmd' || p === 'command') meta = true;
    else if (p === 'alt' || p === 'option') alt = true;
    else if (p === 'shift') shift = true;
    else key = normalizeKey(p);
  }
  if (!key) return '';
  return [mod && 'mod', ctrl && 'ctrl', meta && 'meta', alt && 'alt', shift && 'shift', key].filter(Boolean).join('+');
}

function eventToCombo(e) {
  const k = normalizeKey(e.key);
  if (!k || k === 'control' || k === 'meta' || k === 'alt' || k === 'shift') return '';
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const ctrl = !isMac ? false : e.ctrlKey;
  const meta = isMac ? false : e.metaKey;
  return [mod && 'mod', ctrl && 'ctrl', meta && 'meta', e.altKey && 'alt', e.shiftKey && 'shift', k].filter(Boolean).join('+');
}

export function formatShortcut(combo) {
  if (!combo) return '';
  return String(combo).split('+').map((part) => {
    const p = part.trim();
    const low = p.toLowerCase();
    if (low === 'mod') return isMac ? 'Cmd' : 'Ctrl';
    if (low === 'ctrl' || low === 'control') return 'Ctrl';
    if (low === 'meta' || low === 'cmd') return 'Cmd';
    if (low === 'alt') return isMac ? 'Option' : 'Alt';
    if (low === 'shift') return 'Shift';
    if (low === 'pageup') return 'PgUp';
    if (low === 'pagedown') return 'PgDn';
    return p.length === 1 ? p.toUpperCase() : p;
  }).join('+');
}

export function toAriaKeyshortcuts(combo) {
  if (!combo) return '';
  return formatShortcut(combo)
    .replace(/\bCtrl\b/g, 'Control')
    .replace(/\bCmd\b/g, 'Meta')
    .replace(/\bPgUp\b/g, 'PageUp')
    .replace(/\bPgDn\b/g, 'PageDown');
}

const isEditable = (target) =>
  Boolean(target?.closest?.('input, textarea, select, [contenteditable], [contenteditable="true"]'));

const isOverlayOpen = () =>
  Boolean(qs('.dlg-scrim') || qs('.cmd-scrim') || !qs('#backstage')?.hidden);

export function createShortcutManager() {
  const bindings = new Map();
  let off = null;

  function register(combo, handler, opts = {}) {
    const norm = normalizeCombo(combo);
    if (!norm) throw new Error(`Invalid shortcut "${combo}"`);
    if (bindings.has(norm)) {
      const existing = bindings.get(norm);
      throw new Error(`Shortcut conflict for "${combo}" (${norm}): already bound by "${existing.id}"`);
    }
    bindings.set(norm, {
      id: opts.id || norm,
      combo,
      handler,
      allowInInput: Boolean(opts.allowInInput),
      when: opts.when || null,
    });
    return () => {
      if (bindings.get(norm)?.handler === handler) bindings.delete(norm);
    };
  }

  function mount() {
    if (off) return off;
    off = on(document, 'keydown', (e) => {
      if (e.defaultPrevented || isOverlayOpen()) return;
      const norm = eventToCombo(e);
      if (!norm) return;
      const b = bindings.get(norm);
      if (!b) return;
      if (!b.allowInInput && isEditable(e.target)) return;
      if (b.when && !b.when(e)) return;
      e.preventDefault();
      b.handler(e);
    });
    return off;
  }

  function list() {
    return [...bindings.entries()].map(([norm, b]) => ({ norm, id: b.id, combo: b.combo }));
  }

  return { register, mount, list };
}

export const shortcuts = createShortcutManager();
