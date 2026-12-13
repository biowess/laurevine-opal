// Bookmarks panel: the PDF outline as an expandable tree. Children are built when a branch is first opened, so a large
// outline costs one row per visible entry. Navigation resolves the destination through the public PDF.js destination API.
// Titles are untrusted text (cleaned, set as text only). Only entries with an internal destination navigate: links to
// web addresses, files or other actions are shown disabled and are never opened.
import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';
import { cleanText } from './attachments.js';

const MAX_DEPTH = 12;
const note = (text) => h('p', { class: 'panel__empty' }, text);

/** One-based page a destination points at, or null. `dest` is a named destination (string) or an explicit destination array. */
export async function destPage(pdf, dest) {
  const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(d) || d.length === 0) return null;
  const i = Number.isInteger(d[0]) ? d[0] : await pdf.getPageIndex(d[0]); // a page reference, or (rarely) a plain index
  return Number.isInteger(i) && i >= 0 && i < pdf.numPages ? i + 1 : null;
}

// shortcut: navigation goes to the destination's page, not to the position (x/y, zoom) on it; upgrade with a Reader scroll-to-point API.
export function mountOutline(host, { pdf, go, notify }) {
  let dead = false;
  host.replaceChildren(note('Reading bookmarks…'));

  async function open(item) {
    let page = null;
    try { page = await destPage(pdf, item.dest); } catch { /* unreadable destination */ }
    if (dead) return;
    if (page) go(page); else notify('This bookmark does not point to a page in the document.');
  }

  function node(item, depth) {
    const title = cleanText(item?.title, 300) || 'Untitled';
    const kids = depth < MAX_DEPTH && Array.isArray(item?.items) && item.items.length ? item.items : null;
    const li = h('li');
    let sub = null;
    const setOpen = (on) => {
      if (on && !sub) { sub = h('ul', { class: 'tree' }, kids.map((k) => node(k, depth + 1))); li.append(sub); }
      if (sub) sub.hidden = !on;
      toggle.setAttribute('aria-expanded', String(on));
    };
    const toggle = kids
      ? h('button', { class: 'tree__tw', type: 'button', 'aria-label': 'Expand or collapse', 'aria-expanded': 'false', onclick: () => setOpen(!sub || sub.hidden) }, icon('chevron-down', 'ic--sm'))
      : h('span', { class: 'tree__tw' });
    const goes = item?.dest != null;
    li.prepend(h('div', { class: 'tree__row' }, toggle,
      h('button', { class: 'tree__link', type: 'button', disabled: !goes, title: goes ? null : 'This bookmark does not link to a page', onclick: () => open(item) }, h('span', {}, title))));
    if (kids && depth === 0) setOpen(true);
    return li;
  }

  pdf.getOutline().then((items) => {
    if (dead) return;
    host.replaceChildren(Array.isArray(items) && items.length ? h('ul', { class: 'tree' }, items.map((i) => node(i, 0))) : note('This document has no bookmarks.'));
  }, () => { if (!dead) host.replaceChildren(note('The bookmarks could not be read.')); });

  return () => { dead = true; host.replaceChildren(); };
}
