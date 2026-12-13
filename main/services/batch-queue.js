// Main-process batch-processing queue: bounded concurrency, per-item isolation, unique non-overwriting
// output naming, throttled structured progress events, safe cancellation, and ephemeral secret scrubbing.
import { dialog, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { CHANNELS, ContractError, ERROR_CODES, LIMITS } from '../../shared/contracts.js';
import { PDF_FILTER } from './file-service.js';
import { redact } from './process-runner.js';

const { NOT_FOUND, IO_ERROR, LIMIT_EXCEEDED, UNSUPPORTED_FILE, CANCELLED, FORBIDDEN } = ERROR_CODES;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
const PROGRESS_THROTTLE_MS = 100;
const MAX_STORED_BATCHES = 32;
const WIN = process.platform === 'win32';
const pathKey = (p) => (WIN ? p.toLowerCase() : p);
const newId = () => randomBytes(12).toString('base64url');

function computeSummary(items) {
  const s = { total: items.length, queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
  for (const item of items) s[item.status] += 1;
  return s;
}

function serializeItem(item) {
  return {
    itemId: item.itemId,
    inputId: item.inputId,
    name: item.name,
    status: item.status,
    fraction: item.fraction,
    stage: item.stage,
    output: item.output,
    warnings: item.warnings,
    error: item.error,
  };
}

function formatError(err, known) {
  const code = err instanceof ContractError ? err.code : IO_ERROR;
  const raw = err instanceof ContractError ? err.message.slice(code.length + 2) : (err?.code ?? 'unexpected failure');
  const message = redact(raw, known).trim().slice(0, LIMITS.MAX_MESSAGE_LENGTH) || 'failed';
  return { code, message };
}

function formatWarnings(warnings, known) {
  return (warnings ?? [])
    .slice(0, LIMITS.MAX_WARNINGS)
    .map((w) => redact(String(w), known).trim().slice(0, LIMITS.MAX_MESSAGE_LENGTH))
    .filter(Boolean);
}

async function inspectPdfCandidate(filePath) {
  let fh;
  try {
    fh = await fs.open(filePath, OPEN_FLAGS);
    const st = await fh.stat({ bigint: true });
    if (!st.isFile()) throw new ContractError(UNSUPPORTED_FILE, 'not a regular file');
    if (st.size > BigInt(LIMITS.MAX_FILE_BYTES)) throw new ContractError(LIMIT_EXCEEDED, 'file is too large');
    const head = Buffer.alloc(1024);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    if (!head.subarray(0, bytesRead).includes('%PDF-')) throw new ContractError(UNSUPPORTED_FILE, 'not a PDF file');
    const canonical = await fs.realpath(filePath).catch(() => path.resolve(filePath));
    return {
      path: canonical,
      name: path.basename(filePath).slice(0, LIMITS.MAX_NAME_LENGTH),
      size: Number(st.size),
      dev: st.dev,
      ino: st.ino,
    };
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function resolveUniqueOutput(outDir, inputName, suffix, claimed, inputPaths) {
  const stem = path.parse(inputName).name || 'document';
  const cleanSuffix = suffix.replace(/[\\/\u0000-\u001f\u007f<>:"|?*]/g, '-');
  for (let n = 1; n <= 10000; n += 1) {
    const fileName = n === 1 ? `${stem}-${cleanSuffix}.pdf` : `${stem}-${cleanSuffix}-${n}.pdf`;
    const dest = path.resolve(outDir, fileName);
    if (path.dirname(dest) !== outDir) throw new ContractError(FORBIDDEN, 'invalid output path');
    const key = pathKey(dest);
    if (claimed.has(key) || inputPaths.has(key)) continue;
    const exists = await fs.stat(dest).then(() => true, () => false);
    if (exists) continue;
    claimed.add(key);
    return dest;
  }
  throw new ContractError(LIMIT_EXCEEDED, 'could not allocate a unique output filename');
}

export function createBatchQueue({ registry, operationRegistry, sendEvent }) {
  const pickedByOwner = new Map(); // ownerId -> Map<inputId, meta>
  const outputDirsByOwner = new Map(); // ownerId -> Map<outDirId, string>
  const attachedOwners = new Set();
  const batches = new Map(); // batchId -> batch

  function ensureOwnerLifecycle(sender) {
    const ownerId = sender.id;
    if (attachedOwners.has(ownerId)) return;
    attachedOwners.add(ownerId);
    const cleanup = () => {
      pickedByOwner.delete(ownerId);
      outputDirsByOwner.delete(ownerId);
      cancelOwner(ownerId);
    };
    sender.once('destroyed', () => { attachedOwners.delete(ownerId); cleanup(); });
    sender.on('render-process-gone', cleanup);
    sender.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) cleanup(); });
  }

  function resolveInput(id, ownerId) {
    const picked = pickedByOwner.get(ownerId)?.get(id);
    if (picked) return { kind: 'picked', meta: picked };
    const rec = registry.lookup(id, ownerId);
    if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed');
    return { kind: 'open', rec };
  }

  function emit(batch, event) {
    if (batch.sender.isDestroyed()) return;
    try { sendEvent(batch.sender, event); } catch { /* listener failure must not abort queue */ }
  }

  function emitItem(batch, item) {
    emit(batch, {
      batchId: batch.batchId,
      type: 'item',
      item: serializeItem(item),
      summary: computeSummary(batch.items),
    });
  }

  function trimStoredBatches() {
    if (batches.size <= MAX_STORED_BATCHES) return;
    for (const [id, b] of batches) {
      if (b.status !== 'running') batches.delete(id);
      if (batches.size <= MAX_STORED_BATCHES) break;
    }
  }

  async function registerInputPaths(filePaths, ownerId) {
    let store = pickedByOwner.get(ownerId);
    if (!store) {
      store = new Map();
      pickedByOwner.set(ownerId, store);
    }

    const items = [];
    const skipped = [];
    for (const fp of filePaths.slice(0, LIMITS.MAX_BATCH_INPUTS)) {
      try {
        const meta = await inspectPdfCandidate(fp);
        const existing = [...store.values()].find((m) => m.path === meta.path);
        if (existing) {
          items.push({ id: existing.id, name: existing.name, size: existing.size });
          continue;
        }
        if (store.size >= LIMITS.MAX_BATCH_INPUTS) {
          skipped.push({ name: meta.name, error: LIMIT_EXCEEDED });
          continue;
        }
        const id = newId();
        store.set(id, { id, ...meta });
        items.push({ id, name: meta.name, size: meta.size });
      } catch (err) {
        const { code } = formatError(err, [fp]);
        skipped.push({ name: path.basename(fp).slice(0, LIMITS.MAX_NAME_LENGTH), error: code });
      }
    }
    return { items, skipped };
  }

  async function pickInputs(_payload, { win, sender }) {
    ensureOwnerLifecycle(sender);
    const res = await dialog.showOpenDialog(win ?? undefined, {
      properties: ['openFile', 'multiSelections'],
      filters: PDF_FILTER,
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const { items, skipped } = await registerInputPaths(res.filePaths, sender.id);
    return { canceled: false, items, skipped };
  }

  async function addInputs({ paths }, { sender }) {
    ensureOwnerLifecycle(sender);
    return registerInputPaths(paths, sender.id);
  }

  async function pickOutputDir(_payload, { win, sender }) {
    ensureOwnerLifecycle(sender);
    const res = await dialog.showOpenDialog(win ?? undefined, {
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const outDir = path.resolve(res.filePaths[0]);
    let dirs = outputDirsByOwner.get(sender.id);
    if (!dirs) {
      dirs = new Map();
      outputDirsByOwner.set(sender.id, dirs);
    }
    const outDirId = newId();
    dirs.set(outDirId, outDir);
    return { canceled: false, outDirId, label: path.basename(outDir) || outDir };
  }

  async function runItem(batch, item, opEntry, settings, outDir, inputPaths) {
    if (batch.cancelled || item.cancelled) {
      if (item.status === 'queued') {
        item.status = 'cancelled';
        item.stage = 'cancelled';
        emitItem(batch, item);
      }
      return;
    }

    item.status = 'running';
    item.fraction = 0;
    item.stage = 'starting';
    emitItem(batch, item);

    let fh = null;
    const known = [outDir];
    let lastEmitAt = 0;
    let lastStage = 'starting';

    try {
      let rec;
      if (item.source.kind === 'open') {
        rec = item.source.rec;
        if (rec.closed) throw new ContractError(NOT_FOUND, 'document was closed');
      } else {
        const m = item.source.meta;
        fh = await fs.open(m.path, OPEN_FLAGS);
        rec = { path: m.path, name: m.name, fh, dev: m.dev, ino: m.ino, closed: false };
      }
      known.push(rec.path);

      const dest = await resolveUniqueOutput(outDir, rec.name, batch.suffix, batch.claimedPaths, inputPaths);
      known.push(dest);

      const onProgress = (fraction, stage) => {
        if (item.status !== 'running') return;
        const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
        const nextStage = String(stage || 'processing').slice(0, LIMITS.MAX_STAGE_LENGTH);
        const now = Date.now();
        item.fraction = clamped;
        item.stage = nextStage;
        if (nextStage !== lastStage || now - lastEmitAt >= PROGRESS_THROTTLE_MS) {
          lastEmitAt = now;
          lastStage = nextStage;
          emitItem(batch, item);
        }
      };

      const res = await opEntry.execute({ rec, dest, settings, signal: item.ac.signal, onProgress });
      if (item.ac.signal.aborted) throw new ContractError(CANCELLED, 'cancelled');

      item.status = 'succeeded';
      item.fraction = 1;
      item.stage = 'done';
      item.output = res.output ?? null;
      item.warnings = formatWarnings(res.warnings, known);
      emitItem(batch, item);
    } catch (err) {
      const isCancelled = item.ac.signal.aborted || (err instanceof ContractError && err.code === CANCELLED);
      if (isCancelled) {
        item.status = 'cancelled';
        item.stage = 'cancelled';
      } else {
        item.status = 'failed';
        item.stage = 'failed';
        item.error = formatError(err, known);
      }
      emitItem(batch, item);
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  async function start(payload, { win, sender }) {
    ensureOwnerLifecycle(sender);
    const activeCount = [...batches.values()].filter((b) => b.ownerId === sender.id && b.status === 'running').length;
    if (activeCount >= LIMITS.MAX_ACTIVE_BATCHES) {
      throw new ContractError(LIMIT_EXCEEDED, 'too many active batches');
    }

    const opEntry = operationRegistry.get(payload.op);
    let resolved;
    try {
      resolved = payload.items.map((it) => ({
        inputId: it.id,
        source: resolveInput(it.id, sender.id),
      }));
    } catch (err) {
      opEntry.scrubSecrets?.(payload.settings);
      throw err;
    }

    let outDir;
    if (payload.outDirId) {
      outDir = outputDirsByOwner.get(sender.id)?.get(payload.outDirId);
      if (!outDir) {
        opEntry.scrubSecrets?.(payload.settings);
        throw new ContractError(NOT_FOUND, 'selected output directory is no longer available');
      }
    } else {
      const firstPath = resolved[0].source.kind === 'open' ? resolved[0].source.rec.path : resolved[0].source.meta.path;
      const res = await dialog.showOpenDialog(win ?? undefined, {
        defaultPath: path.dirname(firstPath),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled || !res.filePaths[0]) {
        opEntry.scrubSecrets?.(payload.settings);
        return { canceled: true };
      }
      outDir = path.resolve(res.filePaths[0]);
    }
    const inputPaths = new Set(resolved.map((r) => pathKey(r.source.kind === 'open' ? r.source.rec.path : r.source.meta.path)));
    const batchId = newId();
    const items = resolved.map((r) => ({
      itemId: newId(),
      inputId: r.inputId,
      name: r.source.kind === 'open' ? r.source.rec.name : r.source.meta.name,
      source: r.source,
      status: 'queued',
      fraction: 0,
      stage: 'queued',
      output: null,
      warnings: [],
      error: null,
      cancelled: false,
      ac: new AbortController(),
    }));

    const batch = {
      batchId,
      ownerId: sender.id,
      sender,
      outDir,
      op: opEntry.id,
      suffix: payload.outputSuffix ?? opEntry.suffix,
      concurrency: payload.concurrency,
      status: 'running',
      cancelled: false,
      items,
      claimedPaths: new Set(),
    };
    batches.set(batchId, batch);
    trimStoredBatches();

    let nextIdx = 0;
    const workerCount = Math.min(batch.concurrency, items.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const item = items[nextIdx];
        nextIdx += 1;
        await runItem(batch, item, opEntry, payload.settings, outDir, inputPaths);
      }
    });

    Promise.all(workers).finally(() => {
      opEntry.scrubSecrets?.(payload.settings);
      batch.status = batch.cancelled ? 'cancelled' : 'completed';
      emit(batch, {
        batchId: batch.batchId,
        type: 'summary',
        status: batch.status,
        summary: computeSummary(batch.items),
      });
    });

    return {
      canceled: false,
      batchId,
      items: items.map(serializeItem),
      summary: computeSummary(items),
    };
  }

  function cancelBatch({ batchId }, { sender }) {
    const batch = batches.get(batchId);
    if (!batch || batch.ownerId !== sender.id) return { canceled: false };
    batch.cancelled = true;
    for (const item of batch.items) {
      if (item.status === 'queued') {
        item.cancelled = true;
        item.status = 'cancelled';
        item.stage = 'cancelled';
        emitItem(batch, item);
      } else if (item.status === 'running') {
        item.cancelled = true;
        item.ac.abort();
      }
    }
    return { canceled: true };
  }

  function cancelItem({ batchId, itemId }, { sender }) {
    const batch = batches.get(batchId);
    if (!batch || batch.ownerId !== sender.id) return { canceled: false };
    const item = batch.items.find((i) => i.itemId === itemId);
    if (!item || (item.status !== 'queued' && item.status !== 'running')) return { canceled: false };
    item.cancelled = true;
    if (item.status === 'queued') {
      item.status = 'cancelled';
      item.stage = 'cancelled';
      emitItem(batch, item);
    } else {
      item.ac.abort();
    }
    return { canceled: true };
  }

  function status({ batchId }, { sender }) {
    const batch = batches.get(batchId);
    if (!batch || batch.ownerId !== sender.id) throw new ContractError(NOT_FOUND, 'unknown batch');
    return {
      batchId: batch.batchId,
      op: batch.op,
      status: batch.status,
      items: batch.items.map(serializeItem),
      summary: computeSummary(batch.items),
    };
  }

  async function revealOutput({ batchId }, { sender }) {
    const batch = batches.get(batchId);
    if (!batch || batch.ownerId !== sender.id) throw new ContractError(NOT_FOUND, 'unknown batch');
    await fs.stat(batch.outDir).catch(() => { throw new ContractError(NOT_FOUND, 'output folder no longer exists'); });
    const errMsg = await shell.openPath(batch.outDir);
    if (errMsg) throw new ContractError(IO_ERROR, 'could not open output folder');
    return { revealed: true };
  }

  function cancelOwner(ownerId) {
    for (const batch of batches.values()) {
      if (batch.ownerId === ownerId && batch.status === 'running') {
        batch.cancelled = true;
        for (const item of batch.items) {
          if (item.status === 'queued') { item.cancelled = true; item.status = 'cancelled'; item.stage = 'cancelled'; }
          else if (item.status === 'running') { item.cancelled = true; item.ac.abort(); }
        }
      }
    }
  }

  function cancelAll() {
    for (const batch of batches.values()) {
      if (batch.status === 'running') {
        batch.cancelled = true;
        for (const item of batch.items) {
          item.cancelled = true;
          if (item.status === 'running') item.ac.abort();
        }
      }
    }
  }

  return {
    handlers: {
      [CHANNELS.batchPickInputs]: pickInputs,
      [CHANNELS.batchAddInputs]: addInputs,
      [CHANNELS.batchPickOutputDir]: pickOutputDir,
      [CHANNELS.batchStart]: start,
      [CHANNELS.batchCancel]: cancelBatch,
      [CHANNELS.batchCancelItem]: cancelItem,
      [CHANNELS.batchStatus]: status,
      [CHANNELS.batchRevealOutput]: revealOutput,
    },
    cancelAll,
  };
}
