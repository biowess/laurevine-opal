// Modal Command Palette: fast local search, keyboard navigation, shortcut hints, and safe command execution.
import { h, qs } from '../../core/dom.js';
import { fadeOutScrim } from '../../core/motion.js';
import { icon } from '../../ui/icons.js';
import { formatShortcut } from './shortcut-manager.js';

let current = null;

export const isCommandPaletteOpen = () => Boolean(current);

export function closeCommandPalette({ restoreFocus = true } = {}) {
  if (!current) return;
  const { scrim, opener, onFocusIn } = current;
  current = null;
  document.removeEventListener('focusin', onFocusIn, true);
  fadeOutScrim(scrim);
  for (const el of qs('#app').children) el.removeAttribute('aria-hidden');
  if (restoreFocus && opener?.isConnected) opener.focus();
}

export function openCommandPalette(registry) {
  if (!registry) return;
  if (current) { closeCommandPalette(); return; }
  if (qs('.dlg-scrim') || !qs('#backstage')?.hidden) return;

  const opener = document.activeElement;
  let results = registry.search('');
  let activeId = results.find((r) => r.ok)?.cmd.id ?? null;

  const list = h('div', { class: 'cmd-list', id: 'cmd-list', role: 'listbox', 'aria-label': 'Commands' });
  const hint = h('span', { class: 'hint' }, '↑↓ to navigate · Enter to run · Esc to close');
  const input = h('input', {
    class: 'cmd-input', type: 'text', placeholder: 'Type a command or search…',
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': 'cmd-list',
    'aria-label': 'Search commands',
  });

  const runItem = (item) => {
    if (!item?.ok) {
      if (item?.reason) hint.textContent = item.reason;
      return;
    }
    closeCommandPalette({ restoreFocus: true });
    registry.safeRun(item.cmd);
  };

  let itemEls = [];
  const optIdOf = (id) => `cmd-opt-${id.replace(/[^a-z0-9_-]/gi, '-')}`;

  function paintSelection() {
    let activeEl = null;
    for (const { el, id, ok } of itemEls) {
      const on = ok && id === activeId;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', el.id);
        activeEl = el;
      }
    }
    if (!activeEl) input.removeAttribute('aria-activedescendant');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }

  function paint() {
    if (!results.some((r) => r.ok && r.cmd.id === activeId)) {
      activeId = results.find((r) => r.ok)?.cmd.id ?? null;
    }
    if (!results.length) {
      itemEls = [];
      input.removeAttribute('aria-activedescendant');
      list.replaceChildren(h('p', { class: 'hint cmd-empty' }, 'No matching commands.'));
      return;
    }
    itemEls = results.map((r) => {
      const shortcutText = r.cmd.shortcut ? formatShortcut(r.cmd.shortcut) : '';
      const el = h('button', {
        class: `cmd-item${r.ok ? '' : ' is-disabled'}`,
        id: optIdOf(r.cmd.id), type: 'button', role: 'option',
        'aria-selected': 'false',
        'aria-disabled': String(!r.ok),
        title: r.ok ? r.cmd.label : (r.reason || 'Unavailable'),
        onclick: () => runItem(r),
      },
      icon(r.cmd.icon || 'command', 'ic--sm'),
      h('span', { class: 'cmd-item__main' },
        h('span', { class: 'cmd-item__label' }, r.cmd.label),
        !r.ok && r.reason && h('span', { class: 'cmd-item__reason' }, r.reason)),
      h('span', { class: 'cmd-item__cat' }, r.cmd.category),
      shortcutText && h('kbd', { class: 'cmd-kbd' }, shortcutText));
      return { el, id: r.cmd.id, ok: r.ok };
    });
    list.replaceChildren(...itemEls.map((x) => x.el));
    paintSelection();
  }

  const move = (step) => {
    const enabled = results.filter((r) => r.ok);
    if (!enabled.length) return;
    const idx = enabled.findIndex((r) => r.cmd.id === activeId);
    const next = idx === -1 ? (step > 0 ? 0 : enabled.length - 1) : (idx + step + enabled.length) % enabled.length;
    activeId = enabled[next].cmd.id;
    paintSelection();
  };

  input.addEventListener('input', () => {
    results = registry.search(input.value);
    paint();
  });

  const dlg = h('div', { class: 'dlg cmd-palette', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Command palette' },
    h('div', { class: 'cmd-head' }, icon('search', 'ic--sm'), input),
    list,
    h('footer', { class: 'cmd-foot' }, hint));

  const scrim = h('div', {
    class: 'dlg-scrim cmd-scrim',
    onpointerdown: (e) => { if (e.target === scrim) closeCommandPalette(); },
    onkeydown: (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCommandPalette(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Home') { e.preventDefault(); const first = results.find((r) => r.ok); if (first) { activeId = first.cmd.id; paintSelection(); } }
      else if (e.key === 'End') { e.preventDefault(); const last = [...results].reverse().find((r) => r.ok); if (last) { activeId = last.cmd.id; paintSelection(); } }
      else if (e.key === 'Enter') { e.preventDefault(); runItem(results.find((r) => r.cmd.id === activeId)); }
      else if (e.key === 'Tab') { e.preventDefault(); input.focus(); }
    },
  }, dlg);

  const app = qs('#app');
  const titlebar = qs('#titlebar');
  const onFocusIn = (e) => {
    if (!scrim.contains(e.target) && !titlebar?.contains(e.target)) input.focus();
  };
  app.append(scrim);
  for (const el of app.children) if (el !== scrim && el.id !== 'titlebar') el.setAttribute('aria-hidden', 'true');
  document.addEventListener('focusin', onFocusIn, true);
  current = { scrim, opener, onFocusIn };
  paint();
  input.focus();
}
