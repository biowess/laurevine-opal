// Renderer password-entry prompt (PDF.js onPassword callback) and Security / Decrypt dialogs.
// Passwords are never persisted in storage, recent history, session state, logs, or sidecars;
// local references are cleared as soon as the callback or IPC call completes.
import { status } from '../../core/bus.js';
import { F, showDialog } from '../../app/dialog.js';
import { activeDoc, detail } from '../../app/docs.js';
import { documents } from '../../services/ipc.js';
import { LIMITS } from '../../../../shared/contracts.js';

const isValidSecret = (v) => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.MAX_PASSWORD_LENGTH && !/[\r\n\u0000]/.test(v);
const hasNewline = (v) => typeof v === 'string' && /[\r\n\u0000]/.test(v);

function requireReadyDoc() {
  const doc = activeDoc();
  if (!doc) return null;
  if (doc.sample) { status('Sample documents have no PDF security settings.'); return null; }
  if (doc.loadState !== 'ready') { status('Open a valid PDF document first.'); return null; }
  return doc;
}

/** Prompts the user for a PDF open password. Resolves to the entered string, or null if canceled. */
export function requestPdfPassword({ docName = 'this document', incorrect = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => { if (!settled) { settled = true; resolve(val); } };

    showDialog({
      title: 'Password Required',
      icon: 'lock',
      ok: 'Unlock',
      fields: () => [
        F.note(`Enter the password to open ${docName}.`),
        ...(incorrect ? [F.note('Incorrect password. Please try again.', { warn: true })] : []),
        F.pass('password', 'Password'),
        F.note('Passwords cannot contain line breaks.', { warn: true, show: (v) => hasNewline(v.password) }),
        F.note('Passwords are never saved or stored by Opal.'),
      ],
      valid: (v) => isValidSecret(v.password),
      done: (v) => {
        const secret = String(v.password ?? '');
        v.password = '';
        finish(secret);
      },
      // closeDialog() runs synchronously before done(), so defer cancellation to let done() settle first.
      onClose: () => queueMicrotask(() => finish(null)),
    });
  });
}

/** Opens the Password Protection export dialog for the active document. */
export function openSecurityDialog() {
  const doc = requireReadyDoc();
  if (!doc) return;
  const encrypted = doc.encrypted === true;

  showDialog({
    title: 'Password Protection',
    icon: 'lock',
    ok: 'Save Protected Copy…',
    fields: () => [
      ...(encrypted ? [
        F.pass('current', 'Current password'),
        F.note('Supply the authorized password for this encrypted PDF to change its protection.'),
      ] : []),
      F.pass('user', 'Open password'),
      F.pass('confirm', 'Confirm open password'),
      F.note('The open passwords do not match.', { warn: true, show: (v) => v.confirm && v.user !== v.confirm }),
      F.note('Passwords cannot contain line breaks.', { warn: true, show: (v) => hasNewline(v.user) || hasNewline(v.owner) || hasNewline(v.current) }),
      F.pass('owner', 'Permissions password (optional)'),
      F.note('Open password is required to view the PDF. Permissions password controls printing, copying, and editing; if left blank, the open password is also used.'),
      F.sel('enc', 'Encryption', [['aes-256', 'AES-256'], ['aes-128', 'AES-128']]),
      F.checks('allow', 'Allowed actions', [['print', 'Printing'], ['copy', 'Copying text'], ['edit', 'Editing and annotating']]),
      F.note('A lost password cannot be recovered. Permission limits are respected by most, but not all, PDF viewers and are not enforceable by every viewer.', { warn: true }),
    ],
    valid: (v) => (!encrypted || isValidSecret(v.current))
      && isValidSecret(v.user)
      && v.user === v.confirm
      && (!v.owner || isValidSecret(v.owner)),
    done: async (v) => {
      try {
        const res = await documents.protect(doc.id, {
          ...(encrypted && { currentPassword: v.current }),
          userPassword: v.user,
          ...(v.owner && { ownerPassword: v.owner }),
          encryption: v.enc,
          allow: {
            print: v.allow.includes('print'),
            copy: v.allow.includes('copy'),
            edit: v.allow.includes('edit'),
          },
        });
        if (res.canceled) return;
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Saved protected copy as ${res.name}${warn}`);
      } catch (err) {
        status(`Could not protect ${doc.name}: ${detail(err)}`);
      } finally {
        v.current = '';
        v.user = '';
        v.confirm = '';
        v.owner = '';
      }
    },
  });
}

/** Opens the Remove Encryption export dialog for the active document. */
export function openDecryptDialog() {
  const doc = requireReadyDoc();
  if (!doc) return;

  showDialog({
    title: 'Remove Encryption',
    icon: 'lock',
    ok: 'Save Unlocked Copy…',
    fields: () => [
      F.pass('password', 'Password'),
      F.note('Passwords cannot contain line breaks.', { warn: true, show: (v) => hasNewline(v.password) }),
      F.note('Enter the required authorized password to remove encryption and save a new unlocked PDF copy. The original file is preserved.'),
    ],
    valid: (v) => isValidSecret(v.password),
    done: async (v) => {
      try {
        const res = await documents.decrypt(doc.id, v.password);
        if (res.canceled) return;
        const warn = res.warnings?.length ? ` (${res.warnings[0]})` : '';
        status(`Saved unlocked copy as ${res.name}${warn}`);
      } catch (err) {
        status(`Could not remove encryption for ${doc.name}: ${detail(err)}`);
      } finally {
        v.password = '';
      }
    },
  });
}
