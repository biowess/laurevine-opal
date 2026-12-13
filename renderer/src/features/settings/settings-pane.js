// Enterprise Settings UI: category navigation, grouped option cards, sleek switches,
// clearly badged unintegrated options, and Mint-style light/dark theme palette picker.
import { bus, status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { prefersStill } from '../../core/motion.js';
import { THEMES as THEME_LIST, findTheme } from '../../models/themes.js';
import { currentThemeId, setThemeId } from '../../app/theme.js';
import { clearRecent } from '../../app/docs.js';
import { clearCache, getSettings, resetWorkspaceLayout, updateSettings } from './settings-controller.js';
import { settingsRepo } from './settings-repository.js';
import { icon } from '../../ui/icons.js';

const CATS = [
  ['general', 'General', 'sliders-horizontal', 'Workspace panels, startup behavior, and recent history'],
  ['appearance', 'Appearance', 'palette', 'Theme mode, color palettes, contrast, and motion'],
  ['reading', 'Reading', 'book-open', 'Default zoom, page layout, reading direction, and canvas'],
  ['annotations', 'Annotations', 'highlighter', 'Default markup color, pen stroke, opacity, and author'],
  ['performance', 'Performance', 'gauge', 'PDF rendering quality and local cache controls'],
  ['privacy', 'Privacy', 'shield-check', 'Local history management and diagnostics'],
];

function sw(checked, onChange, disabled = false) {
  return h('label', { class: `sw-t${disabled ? ' is-disabled' : ''}` },
    h('input', { type: 'checkbox', checked, disabled, onchange: (e) => !disabled && onChange(e.target.checked) }),
    h('span', { class: 'sw-t__track' }, h('span', { class: 'sw-t__thumb' })));
}

function row({ title, desc, control, badge, disabled = false }) {
  return h('div', { class: `set-row${disabled ? ' is-unavailable' : ''}` },
    h('div', { class: 'set-row__meta' },
      h('div', { class: 'set-row__title' }, title, badge && h('span', { class: 'set-badge' }, badge)),
      desc && h('div', { class: 'set-row__desc' }, desc)),
    h('div', { class: 'set-row__ctrl' }, control));
}

function sel(val, opts, onChange, disabled = false) {
  return h('select', {
    class: 'input set-select',
    disabled,
    onchange: (e) => !disabled && onChange(e.target.value),
  }, opts.map(([v, label]) => h('option', { value: String(v), selected: String(v) === String(val) }, label)));
}

function paletteGrid(activeId, onPick) {
  const light = THEME_LIST.filter((t) => !t.dark);
  const dark = THEME_LIST.filter((t) => t.dark);
  const card = (th) => {
    const active = th.id === activeId;
    const { t } = th;
    return h('button', {
      type: 'button',
      class: `tp__item${active ? ' is-active' : ''}`,
      dataset: { themeId: th.id },
      'aria-pressed': String(active),
      onclick: () => onPick(th.id),
    },
    h('span', { class: 'tp__pal', style: `background:${t['app-bg']};border-color:${t.border}` },
      h('span', { class: 'tp__sw', style: `background:${t.surface}` }),
      h('span', { class: 'tp__sw', style: `background:${t.accent}` }),
      h('span', { class: 'tp__sw', style: `background:${t.text}` })),
    h('span', { class: 'tp__name' }, th.name),
    active && h('span', { class: 'tp__check', 'aria-hidden': 'true' }, icon('check', 'ic--sm')));
  };
  return h('div', { class: 'tp-wrap' },
    h('div', { class: 'tp-group' },
      h('div', { class: 'tp-group__label' }, `Light themes (${light.length})`),
      h('div', { class: 'tp-grid' }, light.map(card))),
    h('div', { class: 'tp-group' },
      h('div', { class: 'tp-group__label' }, `Dark themes (${dark.length})`),
      h('div', { class: 'tp-grid' }, dark.map(card))));
}

function buildCategory(cat, s, activeThemeId) {
  const set = (patch) => updateSettings(patch);
  if (cat === 'general') {
    return [
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Default panels & startup'),
        row({
          title: 'Default navigation panel',
          desc: 'Initial tab shown in the left sidebar.',
          control: sel(s.leftPanel, [['thumbs', 'Thumbnails'], ['marks', 'Bookmarks'], ['files', 'Attachments']], (v) => set({ leftPanel: v })),
        }),
        row({
          title: 'Default contextual panel',
          desc: 'Initial tab shown in the right sidebar.',
          control: sel(s.rightPanel, [['props', 'Properties'], ['annots', 'Annotations'], ['notes', 'Comments']], (v) => set({ rightPanel: v })),
        }),
        row({
          title: 'Startup behavior',
          desc: 'Action when Opal launches.',
          control: sel(s.startup, [['last', 'Restore last session'], ['empty', 'Open empty workspace'], ['open', 'Show Open dialog']], (v) => set({ startup: v })),
        }),
        row({
          title: 'Restore open documents on startup',
          desc: 'Reopen documents from your previous session automatically.',
          control: sw(s.restore, (v) => set({ restore: v })),
        })),
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Files & workspace'),
        row({
          title: 'Recent files limit',
          desc: 'Maximum number of recent documents remembered locally.',
          control: sel(s.recent, [['5', '5 files'], ['10', '10 files'], ['20', '20 files']], (v) => set({ recent: v })),
        }),
        row({
          title: 'Workspace layout',
          desc: 'Restore default left and right sidebar visibility and widths.',
          control: h('button', { class: 'btn', type: 'button', onclick: resetWorkspaceLayout }, icon('rotate-ccw', 'ic--sm'), 'Reset layout'),
        }),
        row({
          title: 'Default save behavior',
          desc: 'Always prompt or default to saving a copy.',
          badge: 'Not integrated',
          disabled: true,
          control: sel(s.saveMode, [['ask', 'Ask each time'], ['copy', 'Save as copy']], () => {}, true),
        })),
    ];
  }
  if (cat === 'appearance') {
    const active = findTheme(activeThemeId);
    return [
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Theme mode & accessibility'),
        row({
          title: 'Appearance mode',
          desc: `Follow system preference or lock to light/dark (${active.name}).`,
          control: sel(s.theme, [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], (v) => set({ theme: v })),
        }),
        row({
          title: 'High contrast borders',
          desc: 'Increase border and focus ring contrast across controls.',
          control: sw(s.highContrast, (v) => set({ highContrast: v })),
        }),
        row({
          title: 'Reduce motion',
          desc: 'Disable theme transitions, page glides, and animations.',
          control: sw(s.reduceMotion, (v) => set({ reduceMotion: v })),
        })),
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Color palettes'),
        paletteGrid(activeThemeId, (id) => setThemeId(id))),
    ];
  }
  if (cat === 'reading') {
    return [
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Default document view'),
        row({
          title: 'Default zoom',
          desc: 'Initial zoom level for newly opened documents.',
          control: sel(s.zoom, [['width', 'Fit width'], ['page', 'Fit page'], ['1', '100%'], ['1.25', '125%'], ['1.5', '150%']], (v) => set({ zoom: v })),
        }),
        row({
          title: 'Default page layout',
          desc: 'How pages are arranged in the Reader canvas.',
          control: sel(s.layout, [['continuous', 'Continuous'], ['single', 'Single page'], ['two-page', 'Two-page spread']], (v) => set({ layout: v })),
        }),
        row({
          title: 'Default reading direction',
          desc: 'Page order for Two-page spread views.',
          control: sel(s.direction, [['ltr', 'Left-to-Right'], ['rtl', 'Right-to-Left']], (v) => set({ direction: v })),
        }),
        row({
          title: 'Page background',
          desc: 'Canvas surface behind PDF pages.',
          control: sel(s.bg, [['paper', 'Warm paper'], ['neutral', 'Neutral gray'], ['dark', 'Dark']], (v) => set({ bg: v })),
        }),
        row({
          title: 'Smooth scrolling',
          desc: 'Smoothly animate programmatic page scrolling.',
          control: sw(s.smooth, (v) => set({ smooth: v })),
        })),
    ];
  }
  if (cat === 'annotations') {
    const opValue = h('output', { class: 'rng__out' }, `${s.opacity}%`);
    const paintFill = (el) => el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min || 1)) * 100}%`);
    const opInput = h('input', {
      type: 'range', min: 10, max: 100, step: 5, value: s.opacity,
      oninput: (e) => { opValue.textContent = `${e.target.value}%`; paintFill(e.target); },
      onchange: (e) => set({ opacity: Number(e.target.value) }),
    });
    paintFill(opInput);
    return [
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Markup & comment defaults'),
        row({
          title: 'Default highlight color',
          desc: 'Color selected for new highlights and notes.',
          control: sel(s.highlight, [['yellow', 'Yellow'], ['green', 'Green'], ['blue', 'Blue'], ['pink', 'Pink']], (v) => set({ highlight: v })),
        }),
        row({
          title: 'Default pen stroke width',
          desc: 'Line thickness for freehand ink and shape tools.',
          control: sel(s.stroke, [[1, '1 px'], [2, '2 px'], [3, '3 px'], [5, '5 px']], (v) => set({ stroke: Number(v) })),
        }),
        row({
          title: 'Default markup opacity',
          desc: 'Transparency applied to new highlights and ink.',
          control: h('div', { class: 'rng set-range' }, opInput, opValue),
        }),
        row({
          title: 'Author name for comments',
          desc: 'Name attached to new sticky notes and text comments.',
          control: h('input', {
            type: 'text', class: 'input set-input', value: s.author, maxlength: 80,
            onchange: (e) => set({ author: e.target.value }),
          }),
        })),
    ];
  }
  if (cat === 'performance') {
    return [
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Rendering & cache'),
        row({
          title: 'Rendering quality',
          desc: 'Balance sharpness against memory and render speed.',
          control: sel(s.quality, [['balanced', 'Balanced'], ['fast', 'Fast'], ['high', 'High']], (v) => set({ quality: v })),
        }),
        row({
          title: 'Page & UI caches',
          desc: 'Clear rendered page bitmaps and transient UI caches.',
          control: h('button', { class: 'btn', type: 'button', onclick: clearCache }, icon('trash-2', 'ic--sm'), 'Clear cache'),
        })),
      h('div', { class: 'set-card' },
        h('div', { class: 'set-card__head' }, 'Engine options'),
        row({
          title: 'Memory cache limit',
          desc: 'Maximum RAM reserved for decoded PDF pages.',
          badge: 'Not integrated',
          disabled: true,
          control: sel(s.cache, [['64 MB', '64 MB'], ['128 MB', '128 MB'], ['256 MB', '256 MB'], ['512 MB', '512 MB']], () => {}, true),
        }),
        row({
          title: 'Pre-render adjacent pages',
          desc: 'Decode neighboring pages ahead of scroll.',
          badge: 'Not integrated',
          disabled: true,
          control: sw(s.background, () => {}, true),
        }),
        row({
          title: 'Hardware acceleration',
          desc: 'Use GPU compositing for PDF canvas rendering (applies to newly opened documents).',
          control: sw(s.gpu, (v) => set({ gpu: v })),
        })),
    ];
  }
  return [
    h('div', { class: 'set-card' },
      h('div', { class: 'set-card__head' }, 'Local history & diagnostics'),
      row({
        title: 'Keep recent files history',
        desc: 'Record recently opened PDFs in local storage.',
        control: sw(s.history, (v) => set({ history: v })),
      }),
      row({
        title: 'Recent files list',
        desc: 'Remove all entries from your local recent files list.',
        control: h('button', {
          class: 'btn', type: 'button',
          onclick: () => { clearRecent(); status('Recent files history cleared'); },
        }, icon('trash-2', 'ic--sm'), 'Clear history'),
      }),
      row({
        title: 'Diagnostic logging',
        desc: 'Write detailed internal diagnostics to a local log.',
        badge: 'Not integrated',
        disabled: true,
        control: sw(s.log, () => {}, true),
      })),
  ];
}

export function mountSettingsPane(host) {
  let activeCat = 'general';
  const navItems = new Map();
  const pill = h('span', { class: 'set-nav__pill', 'aria-hidden': 'true', hidden: true }); // the selected tab's highlight: one box that springs between tabs, like the sidebar rails
  const navEl = h('div', { class: 'set-nav', role: 'tablist', 'aria-orientation': 'vertical' },
    pill,
    ...CATS.map(([id, label, ic]) => {
      const btn = h('button', {
        type: 'button',
        role: 'tab',
        class: 'set-nav__item',
        onclick: () => { if (activeCat !== id) { activeCat = id; syncNav(true); renderBody(); } },
      }, icon(ic, 'ic--sm'), h('span', {}, label));
      navItems.set(id, btn);
      return btn;
    }),
    h('div', { class: 'set-nav__foot' },
      h('button', {
        type: 'button', class: 'btn set-reset',
        onclick: () => { settingsRepo.reset(); status('Settings reset to defaults'); },
      }, icon('rotate-ccw', 'ic--sm'), 'Reset defaults')),
  );
  const bodyEl = h('div', { class: 'set-main' });
  const root = h('div', { class: 'set-shell' }, navEl, bodyEl);
  host.replaceChildren(root);

  let at;
  const movePill = (animate) => {
    const to = navItems.get(activeCat);
    if (!to.offsetHeight) return; // not attached yet: the observer below places it on arrival
    const jump = !animate || !at || prefersStill();
    pill.hidden = false;
    pill.style.transition = jump ? 'none' : '';
    Object.assign(pill.style, { width: `${to.offsetWidth}px`, height: `${to.offsetHeight}px`, translate: `${to.offsetLeft}px ${to.offsetTop}px` });
    if (jump) { pill.getBoundingClientRect(); pill.style.transition = ''; } // flush, so the jump itself is not animated
    else if (at !== to) { // tips and stretches in 3D toward where it is heading
      const tip = at.offsetTop < to.offsetTop ? -38 : 38;
      pill.animate({ transform: ['perspective(120px)', `perspective(120px) rotateX(${tip}deg) scale(0.9, 1.16)`, 'perspective(120px)'], offset: [0, 0.28, 1] }, { duration: 480, easing: 'ease-out' });
    }
    at = to;
  };
  const syncNav = (animate = false) => {
    for (const [id, btn] of navItems) {
      const cur = id === activeCat;
      btn.classList.toggle('is-active', cur);
      btn.setAttribute('aria-selected', String(cur));
    }
    movePill(animate);
  };
  const watch = new ResizeObserver(() => movePill(false)); // attach and resize: place the pill without a slide
  watch.observe(navEl);

  let shown = { cat: null, on: [] }; // switch states last drawn: a rebuilt switch starts from these, so it can slide
  const renderBody = () => {
    const s = getSettings();
    const activeThemeId = currentThemeId();
    const catMeta = CATS.find((c) => c[0] === activeCat) || CATS[0];
    bodyEl.replaceChildren(
      h('div', { class: 'set-head' },
        h('h2', { class: 'set-head__title' }, catMeta[1]),
        h('p', { class: 'set-head__desc' }, catMeta[3])),
      h('div', { class: 'set-groups' }, ...buildCategory(activeCat, s, activeThemeId)),
    );
    const inputs = [...bodyEl.querySelectorAll('.sw-t input')];
    inputs.forEach((el, n) => {
      const was = shown.cat === activeCat ? shown.on[n] : undefined;
      if (was === undefined || was === el.checked || !el.isConnected) return;
      const now = el.checked;
      el.checked = was;
      el.nextElementSibling.getBoundingClientRect(); // flush, so the old state is the transition's start
      el.checked = now;
    });
    shown = { cat: activeCat, on: inputs.map((el) => el.checked) };
  };

  const syncTheme = () => {
    if (activeCat !== 'appearance') return;
    const activeThemeId = currentThemeId();
    const active = findTheme(activeThemeId);
    const desc = bodyEl.querySelector('.set-row__desc');
    if (desc) desc.textContent = `Follow system preference or lock to light/dark (${active.name}).`;
    for (const btn of bodyEl.querySelectorAll('.tp__item')) {
      const on = btn.dataset.themeId === activeThemeId;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
      const chk = btn.querySelector('.tp__check');
      if (on && !chk) btn.append(h('span', { class: 'tp__check', 'aria-hidden': 'true' }, icon('check', 'ic--sm')));
      else if (!on && chk) chk.remove();
    }
  };

  syncNav();
  renderBody();
  const unsubRepo = settingsRepo.subscribe(renderBody);
  const unsubTheme = bus.on('theme:changed', syncTheme);
  return () => { unsubRepo(); unsubTheme(); watch.disconnect(); };
}
