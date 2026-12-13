// Attachments panel: lists a document's embedded files and saves one to a place the user picks. Embedded files are
// untrusted: names are cleaned before display or use, the bytes only ever go to the destination the user chooses in
// the native save dialog (main), and nothing is opened or run. Uses the public PDF.js getAttachments/getAttachmentContent.
import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

const MAX_LISTED = 200;
const MAX_BYTES = 64 * 1024 * 1024; // keep equal to LIMITS.MAX_ATTACHMENT_BYTES in shared/contracts.js
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i; // Windows device names
// Control, bidi override/isolate and zero-width characters can disguise a name ("gpj.exe" shown as "exe.jpg").
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Untrusted text made printable: invisible/control characters removed, trimmed, cut to `max` characters. */
export const cleanText = (s, max = 200) => Array.from(String(s ?? '').replace(INVISIBLE, '').trim()).slice(0, max).join('');

/** A file name that is safe to show and to suggest: no path, no characters Windows rejects, no device name, never empty. */
export function safeName(raw) {
  const n = cleanText(String(raw ?? '').split(/[\\/]/).pop(), 400).replace(/[<>:"|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  const dot = n.lastIndexOf('.');
  const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : '';
  const stem = cleanText(n.slice(0, n.length - ext.length), 120 - ext.length);
  return stem ? `${RESERVED.test(stem) ? '_' : ''}${stem}${ext}` : 'attachment';
}

const kind = (name) => { const e = name.slice(name.lastIndexOf('.') + 1); return name.includes('.') && /^[A-Za-z0-9]{1,5}$/.test(e) ? `${e.toUpperCase()} file` : 'File'; };
const bytesText = (b) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`);
const detail = (err) => /[A-Z][A-Z_]+: (.+)$/.exec(err?.message ?? '')?.[1] ?? 'unexpected error';
const note = (text) => h('p', { class: 'panel__empty' }, text);

// Fills `host`; returns a cleanup function. `save(name, bytes)` resolves to { canceled, name? } (main shows the dialog).
export function mountAttachments(host, { pdf, save, notify }) {
  let dead = false;
  host.replaceChildren(note('Reading attachments…'));

  const row = (id, filename) => {
    const name = safeName(filename);
    const meta = h('span', { class: 'list__text' }, kind(name));
    const btn = h('button', { class: 'icon-btn', type: 'button', title: `Save ${name} as…`, 'aria-label': `Save ${name} as`, onclick: () => extract() }, icon('download', 'ic--sm'));
    async function extract() {
      btn.disabled = true;
      try {
        const bytes = await pdf.getAttachmentContent(id); // fetched per file, only when asked
        if (!(bytes instanceof Uint8Array)) throw new Error('INVALID: the attachment could not be read');
        if (bytes.length > MAX_BYTES) throw new Error(`LIMIT: larger than ${bytesText(MAX_BYTES)}`);
        const res = await save(name, bytes);
        if (!res.canceled) notify(`Saved ${res.name}`);
      } catch (err) {
        notify(`Could not save ${name}: ${detail(err)}`);
      } finally {
        if (!dead) btn.disabled = false;
      }
    }
    const li = h('li', { class: 'list__row' }, icon('paperclip', 'ic--sm'), h('span', { class: 'list__main' }, h('span', { class: 'list__name', title: name }, name), meta), btn);
    // The PDF does not state a size, so it is learned by reading the file once (see resolveSizes); only the length is kept.
    li.setSize = (size) => {
      meta.textContent = size == null ? `${kind(name)} · unreadable` : `${kind(name)} · ${bytesText(size)}`;
      if (size == null || size > MAX_BYTES) { btn.disabled = true; btn.title = size == null ? 'This attachment cannot be read' : `Larger than ${bytesText(MAX_BYTES)}; it cannot be saved here`; }
    };
    return li;
  };

  // shortcut: sizes come from decoding each file once, one at a time (bytes are dropped); upgrade if PDF.js reports a size.
  async function resolveSizes(rows) {
    for (const [id, li] of rows) {
      if (dead) return;
      let size = null;
      try { size = (await pdf.getAttachmentContent(id))?.length ?? null; } catch { /* unreadable: shown as such */ }
      if (!dead) li.setSize(size);
    }
  }

  pdf.getAttachments().then((found) => {
    if (dead) return;
    const all = found instanceof Map ? [...found] : []; // [id, { filename, description }] per PDF.js 6.5
    if (!all.length) return host.replaceChildren(note('This document has no attachments.'));
    const rows = all.slice(0, MAX_LISTED).map(([id, a]) => [id, row(id, a?.filename)]);
    host.replaceChildren(h('div', {}, h('ul', { class: 'list' }, rows.map(([, li]) => li)),
      all.length > MAX_LISTED && h('p', { class: 'hint' }, `Showing the first ${MAX_LISTED} of ${all.length} attachments.`)));
    resolveSizes(rows);
  }, () => { if (!dead) host.replaceChildren(note('The attachments could not be read.')); });

  return () => { dead = true; host.replaceChildren(); };
}
