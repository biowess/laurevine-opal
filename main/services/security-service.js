// Main-process PDF encryption and decryption behind document:protect / document:decrypt (shared/contracts.js).
// Runs qpdf via stdin (@-) on the registered original and writes atomically to a user-chosen new file.
// Passwords are never persisted, logged, or placed in command-line arguments; references are cleared after use.
import { dialog } from 'electron';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER, assertNotOriginal, fail } from './file-service.js';

const { NOT_FOUND, PROCESS_FAILED } = ERROR_CODES;

export async function startProtectJob({ rec, dest, currentPassword, userPassword, ownerPassword, encryption, allow, qpdf }) {
  await assertNotOriginal(rec, dest);
  return qpdf.encrypt({ input: rec.path, output: dest, currentPassword, userPassword, ownerPassword, encryption, allow });
}

export async function startDecryptJob({ rec, dest, password, qpdf }) {
  await assertNotOriginal(rec, dest);
  return qpdf.decrypt({ input: rec.path, output: dest, password });
}

export function createSecurityService({ registry, qpdf }) {
  async function runSecurityJob(id, suffix, suggestedName, { win, sender }, startJob) {
    const rec = registry.lookup(id, sender.id);
    const { name } = path.parse(rec.name);
    const base = suggestedName ?? `${name} ${suffix}.pdf`;
    const res = await dialog.showSaveDialog(win ?? undefined, {
      defaultPath: path.join(path.dirname(rec.path), base),
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed while saving');
    const dest = path.resolve(res.filePath);
    try {
      await assertNotOriginal(rec, dest);
      const job = startJob(rec.path, dest);
      const result = await job.done;
      if (result.error) throw new ContractError(result.error.code || PROCESS_FAILED, result.error.message || 'security operation failed');
      return {
        canceled: false,
        name: path.basename(dest),
        size: result.output?.size ?? 0,
        warnings: (result.warnings ?? []).slice(0, LIMITS.MAX_WARNINGS).map((w) => String(w).slice(0, LIMITS.MAX_MESSAGE_LENGTH)),
      };
    } catch (err) {
      throw fail(err);
    }
  }

  async function protect(payload, ctx) {
    let { currentPassword, userPassword, ownerPassword } = payload;
    try {
      return await runSecurityJob(payload.id, 'protected', payload.suggestedName, ctx, (input, output) =>
        qpdf.encrypt({ input, output, currentPassword, userPassword, ownerPassword, encryption: payload.encryption, allow: payload.allow }));
    } finally {
      currentPassword = '';
      userPassword = '';
      ownerPassword = '';
    }
  }

  async function decrypt(payload, ctx) {
    let { password } = payload;
    try {
      return await runSecurityJob(payload.id, 'unlocked', payload.suggestedName, ctx, (input, output) =>
        qpdf.decrypt({ input, output, password }));
    } finally {
      password = '';
    }
  }

  return {
    [CHANNELS.documentProtect]: protect,
    [CHANNELS.documentDecrypt]: decrypt,
  };
}
