// Main-process runner for the bundled qpdf/pdfcpu binaries. Pure plumbing: it knows nothing about PDF operations.
// Only the REGISTRY below can be executed, always via spawn() with an argument array and no shell. Adapters
// (qpdf-service.js, pdfcpu-service.js) pass fixed argument shapes; nothing here is reachable from the renderer.
// A job is a task function run with a context ({ exec, produce, progress, signal }); the runner turns its
// outcome into job events (progress, then exactly one result or error) and redacts absolute paths from messages.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from 'electron';
import { ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';

const { INVALID_ARGUMENT, UNSUPPORTED_PLATFORM, PROCESS_FAILED, TIMEOUT, CANCELLED, IO_ERROR, NOT_FOUND, LIMIT_EXCEEDED } = ERROR_CODES;

// tool -> "<platform>-<arch>" -> path under resources/bin (same layout packaged and in the repo).
const REGISTRY = Object.freeze({
  qpdf: { 'win32-x64': 'qpdf/win32-x64/bin/qpdf.exe', 'linux-x64': 'qpdf/linux-x64/bin/qpdf' },
  pdfcpu: { 'win32-x64': 'pdfcpu/win32-x64/pdfcpu.exe', 'linux-x64': 'pdfcpu/linux-x64/pdfcpu' },
});
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WIN = process.platform === 'win32';
const same = (a, b) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);

// Absolute local path only: never relative (so it cannot read as an option), never UNC or device paths.
export function assertPath(p, what) {
  if (typeof p !== 'string' || p.length === 0 || p.length > LIMITS.MAX_PATH_LENGTH || /[\u0000-\u001f\u007f]/.test(p)
    || !path.isAbsolute(p) || /^[\\/]{2}/.test(p)) {
    throw new ContractError(INVALID_ARGUMENT, `${what} must be an absolute local path`);
  }
  return path.resolve(p);
}
export function assertPdfPath(p, what) {
  const r = assertPath(p, what);
  if (!/\.pdf$/i.test(r)) throw new ContractError(INVALID_ARGUMENT, `${what} must be a .pdf file`);
  return r;
}

async function resolveTool(tool, binRoot) {
  if (!Object.hasOwn(REGISTRY, tool)) throw new ContractError(INVALID_ARGUMENT, `unknown tool "${tool}"`);
  const key = `${process.platform}-${process.arch}`;
  const rel = REGISTRY[tool][key];
  if (!rel) throw new ContractError(UNSUPPORTED_PLATFORM, `${tool} is not bundled for ${key}`);
  const exe = path.join(binRoot, rel);
  try { await fs.access(exe, constants.X_OK); } catch { throw new ContractError(UNSUPPORTED_PLATFORM, `${tool} is missing from this installation`); }
  return exe;
}

// Minimal environment. HOME/config variables point at a private folder because pdfcpu writes a config directory.
function childEnv(exe, home) {
  const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: os.tmpdir(), TEMP: os.tmpdir(), TMP: os.tmpdir() };
  if (WIN && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  if (process.platform === 'linux') env.LD_LIBRARY_PATH = path.join(path.dirname(exe), '..', 'lib'); // qpdf's bundled libs
  return env;
}

// Spawns one process. stdout/stderr keep only the first maxBytes each. Timeout or abort kills it (SIGKILL).
function runChild(exe, args, { env, timeoutMs, signal, maxBytes, label, stdin = null }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ContractError(CANCELLED, 'cancelled'));
    let child;
    try { child = spawn(exe, args, { shell: false, windowsHide: true, stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], env, cwd: os.tmpdir() }); }
    catch (err) { return reject(new ContractError(UNSUPPORTED_PLATFORM, `${label} could not be started (${err?.code ?? 'spawn failed'})`)); }
    if (stdin !== null) {
      child.stdin.on('error', () => {}); // ignore EPIPE if child exits before consuming stdin
      child.stdin.end(stdin, 'utf8');
      stdin = null; // drop reference once handed to stream
    }
    const chunks = { stdout: [], stderr: [] };
    const sizes = { stdout: 0, stderr: 0 };
    const collect = (name) => (buf) => {
      const room = maxBytes - sizes[name];
      if (room <= 0) return;
      const part = buf.length > room ? buf.subarray(0, room) : buf;
      chunks[name].push(part);
      sizes[name] += part.length;
    };
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    let failure = null;
    const stop = (err) => { failure ??= err; child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop(new ContractError(TIMEOUT, `${label} did not finish within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    const onAbort = () => stop(new ContractError(CANCELLED, 'cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    const settle = (fn, value) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); fn(value); };
    child.once('error', (err) => settle(reject, new ContractError(UNSUPPORTED_PLATFORM, `${label} could not be started (${err?.code ?? 'spawn failed'})`)));
    child.once('close', (code, sig) => {
      if (failure) return settle(reject, failure);
      const text = (name) => Buffer.concat(chunks[name]).toString('utf8');
      settle(resolve, { code, signal: sig, stdout: text('stdout'), stderr: text('stderr') });
    });
  });
}

// Known paths first (they may contain spaces), then any leftover absolute path is cut to its base name.
export function redact(text, known = []) {
  let out = String(text);
  for (const k of [...known].sort((a, b) => b.length - a.length)) if (k) out = out.split(k).join(path.basename(k) || '…');
  return out
    .replace(/(?<![\w.])[A-Za-z]:\\(?:[^\s\\/:*?"<>|]+\\)*([^\s\\/:*?"<>|]+)/g, '$1')
    .replace(/(?<![\w.])\/(?:[^\s/:"']+\/)+([^\s/:"']+)/g, '$1');
}

function jobError(err, known) {
  const code = err instanceof ContractError ? err.code : IO_ERROR;
  const detail = err instanceof ContractError ? err.message.slice(code.length + 2) : (err?.code ?? 'unexpected failure');
  return { code, message: redact(detail, known).trim().slice(0, LIMITS.MAX_MESSAGE_LENGTH) || 'failed' };
}

export const firstLine = (text) => text.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 300) ?? '';

export function createProcessRunner({ onEvent, binRoot, configDir } = {}) {
  const root = binRoot ?? (app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(REPO_ROOT, 'resources', 'bin'));
  const home = () => configDir ?? path.join(app.getPath('userData'), 'tool-home');
  const active = new Set();

  // Returns { jobId, cancel(), done }. `done` always resolves, with the terminal event's content (plus the task's
  // main-side `data`); it never rejects.
  function start(task) {
    if (active.size >= LIMITS.MAX_ACTIVE_JOBS) throw new ContractError(LIMIT_EXCEEDED, 'too many running jobs');
    const jobId = randomBytes(12).toString('base64url');
    const ac = new AbortController();
    const known = [root, os.tmpdir()];
    const emit = (e) => { try { onEvent?.({ jobId, ...e }); } catch { /* a failing listener must not break the job */ } };
    const progress = (fraction, stage) => emit({ type: 'progress', fraction: Math.min(1, Math.max(0, fraction)), stage });

    async function exec(tool, args, { okCodes = [0], timeoutMs = LIMITS.PROCESS_TIMEOUT_MS, maxBytes = LIMITS.MAX_PROCESS_OUTPUT_BYTES, stdin = null } = {}) {
      if (!Array.isArray(args) || args.length > LIMITS.MAX_PROCESS_ARGS || args.some((a) => typeof a !== 'string' || a.includes('\u0000'))) {
        throw new ContractError(INVALID_ARGUMENT, 'invalid process arguments');
      }
      if (stdin !== null && (typeof stdin !== 'string' || stdin.includes('\u0000'))) {
        throw new ContractError(INVALID_ARGUMENT, 'invalid process stdin');
      }
      const exe = await resolveTool(tool, root);
      const dir = home();
      known.push(dir);
      await fs.mkdir(dir, { recursive: true });
      const r = await runChild(exe, args, {
        env: childEnv(exe, dir), signal: ac.signal, label: tool, maxBytes, stdin,
        timeoutMs: Math.min(timeoutMs, LIMITS.MAX_PROCESS_TIMEOUT_MS),
      });
      if (!okCodes.includes(r.code)) {
        const why = firstLine(redact(r.stderr || r.stdout, known));
        throw new ContractError(PROCESS_FAILED, `${tool} exited with ${r.code ?? r.signal}${why ? `: ${why}` : ''}`);
      }
      return { code: r.code, stdout: redact(r.stdout, known), stderr: redact(r.stderr, known) };
    }

    // Writes `dest` through a temporary sibling: run, optionally verify, then rename over dest. The temp file is
    // always removed on failure and dest is untouched until the rename. dest must not be one of the inputs.
    // verify(ctx, tmp) may run a check on the temp file (throw to reject it) and returns warning strings.
    async function produce({ tool, dest, inputs = [], build, stdin = null, okCodes, verify, timeoutMs, report = progress }) {
      const final = assertPdfPath(dest, 'output');
      const tmp = path.join(path.dirname(final), `.opal-${randomBytes(6).toString('hex')}.tmp.pdf`);
      known.push(final, tmp, ...inputs);
      try {
        const target = path.join(await fs.realpath(path.dirname(final)), path.basename(final));
        for (const input of inputs) {
          // shortcut: hard links to an input are not detected (rename replaces the name, never the original's data)
          if (same(await fs.realpath(input), target)) throw new ContractError(INVALID_ARGUMENT, 'output must differ from every input');
        }
        report(0.1, 'processing');
        const inputData = typeof stdin === 'function' ? stdin(tmp) : stdin;
        const run = await exec(tool, build(tmp), { okCodes, stdin: inputData, timeoutMs });
        report(0.7, 'verifying');
        const notes = (await verify?.(ctx, tmp)) ?? [];
        if (ac.signal.aborted) throw new ContractError(CANCELLED, 'cancelled');
        report(0.95, 'saving');
        const { size } = await fs.stat(tmp);
        await fs.rename(tmp, final); // shortcut: no retry if Windows has dest open elsewhere (IO_ERROR), add one if users hit it
        return { output: { name: path.basename(final), size }, code: run.code, stderr: run.stderr, notes };
      } catch (err) {
        throw err instanceof ContractError ? err : new ContractError(err?.code === 'ENOENT' ? NOT_FOUND : IO_ERROR, err?.code ?? 'I/O failure');
      } finally { await fs.unlink(tmp).catch(() => {}); }
    }

    const ctx = { signal: ac.signal, progress, exec, produce, track: (...paths) => known.push(...paths) };
    active.add(jobId);
    const done = (async () => {
      try {
        progress(0, 'starting');
        const { output = null, warnings = [], data, summary } = await task(ctx);
        const w = warnings.slice(0, LIMITS.MAX_WARNINGS).map((m) => redact(m, known).slice(0, LIMITS.MAX_MESSAGE_LENGTH));
        emit({ type: 'result', output, warnings: w, ...(summary && { summary }) });
        return { jobId, output, warnings: w, data }; // data stays in main; only output/warnings reach the renderer
      } catch (err) {
        const error = jobError(err, known);
        emit({ type: 'error', error });
        return { jobId, error };
      } finally { active.delete(jobId); }
    })();
    return { jobId, cancel: () => ac.abort(), done };
  }

  return { start };
}
