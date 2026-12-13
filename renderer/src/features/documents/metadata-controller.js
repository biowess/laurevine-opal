// Document Properties controller: reads real PDF metadata via PDF.js and saves user-edited standard fields
// to a new PDF copy via main's document:saveMetadata IPC channel (@cantoo/pdf-lib@2.11.1 worker).
import { status } from '../../core/bus.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc, detail } from '../../app/docs.js';
import { normalizeMetadata } from '../../models/document.js';
import { loadPdf } from '../../pdf/pdf-engine.js';
import { documents } from '../../services/ipc.js';

export const MAX_METADATA_TEXT = 1000;
const EDITABLE_TEXT = ['title', 'author', 'subject', 'keywords'];
const EDITABLE_DATE = ['creationDate', 'modificationDate'];

export function isValidMetadataDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return true;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return false;
  const [, y, mo, d, hh = '00', mi = '00'] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi));
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +mo - 1 && dt.getUTCDate() === +d && +hh <= 23 && +mi <= 59;
}

export const isValidMetadataText = (v) => String(v ?? '').length <= MAX_METADATA_TEXT;

export async function readDocMetadata(doc) {
  const pdf = await loadPdf(doc.id);
  const raw = await pdf.getMetadata();
  return { meta: normalizeMetadata(raw?.info), hasXmp: Boolean(raw?.metadata) };
}

function collectUpdates(values, initial) {
  const updates = {};
  for (const k of [...EDITABLE_TEXT, ...EDITABLE_DATE]) {
    const next = String(values[k] ?? '').trim();
    if (next === initial[k]) continue;
    if (EDITABLE_DATE.includes(k) && !next) continue; // pdf-lib cannot clear a date to empty string; skip blanked dates
    updates[k] = next;
  }
  return updates;
}

export async function openPropertiesDialog() {
  const doc = activeDoc();
  if (!doc) return;
  if (doc.sample) {
    status('Sample documents have no PDF properties.');
    return;
  }
  if (doc.loadState !== 'ready') {
    status('Open a valid PDF document first.');
    return;
  }

  let meta, hasXmp;
  try {
    ({ meta, hasXmp } = await readDocMetadata(doc));
  } catch (err) {
    status(`Could not read properties for ${doc.name}: ${detail(err)}`);
    return;
  }

  const initial = {
    title: meta.title ?? '',
    author: meta.author ?? '',
    subject: meta.subject ?? '',
    keywords: meta.keywords ?? '',
    creationDate: meta.created ?? '',
    modificationDate: meta.modified ?? '',
  };

  showDialog({
    title: 'Document Properties',
    icon: 'info',
    ok: 'Save Copy…',
    fields: () => [
      F.text('title', 'Title', initial.title),
      F.text('author', 'Author', initial.author),
      F.text('subject', 'Subject', initial.subject),
      F.text('keywords', 'Keywords', initial.keywords, { placeholder: 'Comma-separated keywords' }),
      F.text('creationDate', 'Created', initial.creationDate, { half: true, placeholder: 'YYYY-MM-DD or YYYY-MM-DD HH:mm' }),
      F.text('modificationDate', 'Modified', initial.modificationDate, { half: true, placeholder: 'YYYY-MM-DD or YYYY-MM-DD HH:mm' }),
      F.kv([
        ['File', doc.name],
        ['Creator', meta.creator ?? '—'],
        ['Producer', meta.producer ?? '—'],
        ['PDF version', meta.version ?? '—'],
        ['Pages', String(doc.pages)],
      ]),
      F.note(`Text fields must be ${MAX_METADATA_TEXT} characters or fewer.`, {
        warn: true,
        show: (v) => EDITABLE_TEXT.some((k) => !isValidMetadataText(v[k])),
      }),
      F.note('Dates must use YYYY-MM-DD or YYYY-MM-DD HH:mm.', {
        warn: true,
        show: (v) => EDITABLE_DATE.some((k) => !isValidMetadataDate(v[k])),
      }),
      F.note('Editing metadata does not alter visible page contents. Saving writes a new PDF copy and leaves the original untouched.'),
      F.note(
        hasXmp
          ? 'Rewriting the PDF may invalidate digital signatures. Existing XMP metadata cannot be synchronized and will be left unchanged.'
          : 'Rewriting the PDF may invalidate digital signatures or omit unsupported metadata structures.',
        { warn: true },
      ),
    ],
    valid: (v) => EDITABLE_TEXT.every((k) => isValidMetadataText(v[k]))
      && EDITABLE_DATE.every((k) => isValidMetadataDate(v[k]))
      && Object.keys(collectUpdates(v, initial)).length > 0,
    done: async (v) => {
      const updates = collectUpdates(v, initial);
      if (!Object.keys(updates).length) return;
      try {
        const res = await documents.saveMetadata(doc.id, updates);
        if (res.canceled) return;
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Saved metadata copy as ${res.name}${warn}`);
      } catch (err) {
        status(`Could not save metadata for ${doc.name}: ${detail(err)}`);
      }
    },
  });
}
