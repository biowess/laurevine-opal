// qpdf adapter: explicitly enumerated structural & security operations (TOOL_OPERATIONS.qpdf), each with a fixed
// argument shape built here from validated values. Nothing generic is exposed. Every call returns a job
// ({ jobId, cancel, done }) from the process runner; outputs go through its temp-file + rename path and are
// checked with `qpdf --check` before they replace anything. Inputs are never modified.
// Encryption/decryption passes arguments via `qpdf @-` (stdin) so passwords never appear in process argv;
// residual limitation: passwords exist transiently in main-process JS memory/pipe and cannot contain CR/LF/NUL.
import { promises as fs } from 'node:fs';
import { ContractError, ENCRYPTION_ALGORITHMS, ERROR_CODES, LIMITS, OBJECT_STREAM_MODES, ROTATE_ANGLES, pageRange } from '../../shared/contracts.js';
import { assertPath, firstLine, redact } from './process-runner.js';

// qpdf exit codes: 0 ok, 2 errors, 3 finished with warnings (output was still written).
const OK = [0, 3];
const note = (r, what) => (r.code === 3 ? [`qpdf reported warnings while ${what}: ${firstLine(r.stderr)}`] : []);
// [1,2,3,7] -> "1-3,7": consecutive runs keep the range short however large the part is.
const toRanges = (pages) => pages.reduce((runs, n) => {
  const last = runs.at(-1);
  if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
  return runs;
}, []).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
const invalid = (detail) => { throw new ContractError(ERROR_CODES.INVALID_ARGUMENT, detail); };
const checkSecret = (v, what) => {
  if (typeof v !== 'string' || v.length === 0 || v.length > LIMITS.MAX_PASSWORD_LENGTH || /[\r\n\u0000]/.test(v)) {
    invalid(`${what} must be a non-empty single-line password`);
  }
  return v;
};

export async function verifyPdf(ctx, file, { password } = {}) {
  const r = password
    ? await ctx.exec('qpdf', ['@-'], { okCodes: OK, stdin: [`--password=${password}`, '--check', file].join('\n') })
    : await ctx.exec('qpdf', ['--check', file], { okCodes: OK });
  return note(r, 'checking the output');
}

export function createQpdfService(runner) {
  // One job that writes `output` from `inputs`; `build(tmp)` returns the fixed argument array.
  const writeJob = (inputs, output, build, what, { stdin = null, verify = verifyPdf } = {}) => runner.start(async (ctx) => {
    const run = await ctx.produce({ tool: 'qpdf', dest: output, inputs, build, stdin, okCodes: OK, verify });
    return { output: run.output, warnings: [...note(run, what), ...run.notes] };
  });

  return Object.freeze({
    check(input) {
      const file = assertPath(input, 'input');
      return runner.start(async (ctx) => {
        ctx.track(file);
        const r = await ctx.exec('qpdf', ['--check', file], { okCodes: OK });
        return { output: null, warnings: note(r, 'checking') };
      });
    },

    // inputs: [{ path, pages? }], 2..MAX_MERGE_INPUTS; pages is a range like "1-3,5" (default: all pages).
    merge({ inputs, output }) {
      if (!Array.isArray(inputs) || inputs.length < 2 || inputs.length > LIMITS.MAX_MERGE_INPUTS) invalid(`merge needs 2..${LIMITS.MAX_MERGE_INPUTS} inputs`);
      const parts = inputs.map((i) => ({ file: assertPath(i?.path, 'input'), pages: i.pages === undefined ? null : pageRange(i.pages) }));
      const args = (tmp) => ['--empty', '--pages', ...parts.flatMap((p) => (p.pages ? [p.file, p.pages] : [p.file])), '--', tmp];
      return writeJob(parts.map((p) => p.file), output, args, 'merging');
    },

    // Keeps only the listed pages, in the listed order, as a new file.
    extractPages({ input, pages, output }) {
      const file = assertPath(input, 'input');
      const range = pageRange(pages);
      return writeJob([file], output, (tmp) => ['--empty', '--pages', file, range, '--', tmp], 'extracting pages');
    },

    // Writes every part ({ name, pages, dest }) from `input` as one cancellable job. qpdf reads from disk, so source size is not
    // limited by memory. A failed part is recorded and the rest continue; on cancel, finished parts are kept.
    split({ input, parts, notes = [] }) {
      const file = assertPath(input, 'input');
      const timeoutMs = LIMITS.MAX_PROCESS_TIMEOUT_MS;
      return runner.start(async (ctx) => {
        ctx.track(file);
        // exit 0 = encrypted, 2 = not. Refused so a split never silently strips a PDF's restrictions.
        const probe = await ctx.exec('qpdf', ['--is-encrypted', file], { okCodes: [0, 2], timeoutMs });
        if (probe.code === 0) throw new ContractError(ERROR_CODES.UNSUPPORTED_FILE, 'the PDF is encrypted; unlock a copy before splitting');

        const warnings = new Set(notes);
        const failures = [];
        let succeeded = 0;
        for (const [i, part] of parts.entries()) {
          if (ctx.signal.aborted) break;
          ctx.progress(i / parts.length, `${i}/${parts.length}`);
          try {
            const run = await ctx.produce({
              tool: 'qpdf', dest: part.dest, inputs: [file], okCodes: OK, timeoutMs, report: () => {},
              build: (tmp) => ['--empty', '--pages', file, pageRange(toRanges(part.pages)), '--', tmp],
              verify: async (c, tmp) => {
                const r = await c.exec('qpdf', ['--show-npages', tmp], { okCodes: OK });
                if (Number(r.stdout.trim()) !== part.pages.length) throw new ContractError(ERROR_CODES.PROCESS_FAILED, 'the output PDF did not have the expected pages');
              },
            });
            for (const w of note(run, 'splitting')) warnings.add(w);
            succeeded += 1;
          } catch (err) {
            if (ctx.signal.aborted) break;
            failures.push({ name: part.name, error: redact(err.message, [file, part.dest]).slice(0, LIMITS.MAX_MESSAGE_LENGTH) });
          }
        }
        return { warnings: [...warnings], summary: { total: parts.length, succeeded, failures } };
      });
    },

    // Rotates by angle (90|180|270, clockwise, relative to the current rotation) on `pages`, or on every page if omitted.
    rotate({ input, angle, pages, output }) {
      const file = assertPath(input, 'input');
      if (!ROTATE_ANGLES.includes(angle)) invalid(`angle must be one of: ${ROTATE_ANGLES.join(', ')}`);
      const spec = `--rotate=+${angle}${pages === undefined ? '' : `:${pageRange(pages)}`}`;
      return writeJob([file], output, (tmp) => [file, tmp, spec], 'rotating');
    },

    // Encrypts `input` into `output` using `qpdf @-` stdin arguments so passwords never appear in argv.
    encrypt({ input, output, currentPassword, userPassword, ownerPassword, encryption = 'aes-256', allow = {} }) {
      const file = assertPath(input, 'input');
      if (!ENCRYPTION_ALGORITHMS.includes(encryption)) invalid(`encryption must be one of: ${ENCRYPTION_ALGORITHMS.join(', ')}`);
      const user = checkSecret(userPassword, 'userPassword');
      const owner = ownerPassword !== undefined ? checkSecret(ownerPassword, 'ownerPassword') : user;
      const current = currentPassword !== undefined ? checkSecret(currentPassword, 'currentPassword') : null;
      const bits = encryption === 'aes-128' ? '128' : '256';
      const stdin = (tmp) => [
        ...(current ? [`--password=${current}`] : []),
        '--encrypt', user, owner, bits,
        ...(encryption === 'aes-128' ? ['--use-aes=y'] : []),
        `--print=${allow.print ? 'full' : 'none'}`,
        `--extract=${allow.copy ? 'y' : 'n'}`,
        `--modify=${allow.edit ? 'all' : 'none'}`,
        '--', file, tmp,
      ].join('\n');
      return writeJob([file], output, () => ['@-'], 'encrypting', {
        stdin,
        verify: (ctx, tmp) => verifyPdf(ctx, tmp, { password: user }),
      });
    },

    // Removes encryption from `input` into `output` only when the user supplies the required password.
    decrypt({ input, output, password }) {
      const file = assertPath(input, 'input');
      const secret = checkSecret(password, 'password');
      const stdin = (tmp) => [`--password=${secret}`, '--decrypt', file, tmp].join('\n');
      return writeJob([file], output, () => ['@-'], 'decrypting', { stdin });
    },

    // Structural optimization via documented qpdf flags; never downsamples images or modifies the input.
    compress({ input, output, compressStreams = true, recompressFlate = false, objectStreams = 'preserve', linearize = false, optimizeImages = false }) {
      const file = assertPath(input, 'input');
      if (!OBJECT_STREAM_MODES.includes(objectStreams)) invalid(`objectStreams must be one of: ${OBJECT_STREAM_MODES.join(', ')}`);
      const args = (tmp) => [
        `--compress-streams=${compressStreams ? 'y' : 'n'}`,
        ...(compressStreams && recompressFlate ? ['--recompress-flate'] : []),
        `--object-streams=${objectStreams}`,
        ...(linearize ? ['--linearize'] : []),
        ...(optimizeImages ? ['--optimize-images'] : []),
        '--', file, tmp,
      ];
      const verify = async (ctx, tmp) => {
        const { size } = await fs.stat(tmp);
        if (size === 0) throw new ContractError(ERROR_CODES.PROCESS_FAILED, 'qpdf produced an empty output file');
        return verifyPdf(ctx, tmp);
      };
      return writeJob([file], output, args, 'compressing', { verify });
    },
  });
}
