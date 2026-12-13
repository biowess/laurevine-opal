// Pure DOM Markdown renderer for local documentation and legal notices (zero innerHTML, CSP-safe).
// External links copy the URL to the clipboard instead of navigating, keeping security boundaries intact.
import { status } from '../core/bus.js';
import { h } from '../core/dom.js';

const INLINE_RE = /(\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|`[^`\n]+?`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

function copyUrl(url) {
  navigator.clipboard?.writeText(url)
    .then(() => status(`Copied URL: ${url}`))
    .catch(() => status(url));
}

function renderInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) out.push(h('strong', {}, ...renderInline(tok.slice(2, -2))));
    else if (tok.startsWith('*')) out.push(h('em', {}, ...renderInline(tok.slice(1, -1))));
    else if (tok.startsWith('`')) out.push(h('code', { class: 'md-inline-code' }, tok.slice(1, -1)));
    else if (tok.startsWith('[')) {
      const split = tok.indexOf('](');
      const label = tok.slice(1, split);
      const url = tok.slice(split + 2, -1);
      out.push(h('button', { class: 'md-link', type: 'button', title: `Copy URL: ${url}`, onclick: () => copyUrl(url) }, label));
    } else {
      out.push(h('button', { class: 'md-link', type: 'button', title: `Copy URL: ${tok}`, onclick: () => copyUrl(tok) }, tok));
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isTableSep = (line) => /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
const isListLine = (line) => /^\s*(?:[-*]|\d+\.)\s+/.test(line);

export function renderMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const root = h('article', { class: 'md-doc' });
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (/^```/.test(line.trim())) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) code.push(lines[i++]);
      if (i < lines.length) i++;
      root.append(h('pre', { class: 'md-code' }, h('code', {}, code.join('\n'))));
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      root.append(h(`h${heading[1].length}`, { class: `md-h${heading[1].length}` }, ...renderInline(heading[2].trim())));
      i++;
      continue;
    }

    if (/^\s*(?:---|\*\*\*)\s*$/.test(line)) {
      root.append(h('hr', { class: 'md-hr' }));
      i++;
      continue;
    }

    if (line.trim().startsWith('>')) {
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      root.append(h('blockquote', { class: 'md-quote' }, ...renderInline(quote.join(' '))));
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) bodyRows.push(splitRow(lines[i++]));
      root.append(h('div', { class: 'md-table-wrap' }, h('table', { class: 'md-table' },
        h('thead', {}, h('tr', {}, headers.map((c) => h('th', {}, ...renderInline(c))))),
        h('tbody', {}, bodyRows.map((row) => h('tr', {}, headers.map((_, idx) => h('td', {}, ...renderInline(row[idx] ?? '')))))))));
      continue;
    }

    if (isListLine(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && isListLine(lines[i])) {
        items.push(h('li', {}, ...renderInline(lines[i++].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''))));
      }
      root.append(h(ordered ? 'ol' : 'ul', { class: 'md-list' }, items));
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(?:#{1,4}\s|```|>|---|\*\*\*)/.test(lines[i].trim())
      && !isListLine(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
      para.push(lines[i++].trim());
    }
    root.append(h('p', { class: 'md-p' }, ...renderInline(para.join(' '))));
  }

  return root;
}

export function renderPlainDocument(text) {
  return h('div', { class: 'md-doc' }, h('pre', { class: 'legal-doc__plain' }, String(text ?? '')));
}
