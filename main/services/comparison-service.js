// Main-process text comparison service using diff@9.0.0 inside a worker thread.
// Keeps expensive line/word diffing off both the renderer and main event loops and supports cancellation.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { diffLines } from 'diff';
import { CHANNELS, ContractError, ERROR_CODES } from '../../shared/contracts.js';

const { CANCELLED, IO_ERROR } = ERROR_CODES;
const MAX_SNIPPET = 240;

const clip = (s, max = MAX_SNIPPET) => {
  const t = String(s ?? '').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
};
const tail = (s, n) => (n > 0 && s ? s.slice(-n).replace(/^\s+/, '') : '');
const head = (s, n) => (n > 0 && s ? s.slice(0, n).replace(/\s+$/, '') : '');

function makeLabel(changeType, oldPage, newPage, oldText, newText) {
  if (changeType === 'modification') return `Modified text on page ${newPage}`;
  if (changeType === 'addition') return oldPage === null ? `Unmatched page ${newPage} added` : `Added text on page ${newPage}`;
  return newPage === null ? `Unmatched page ${oldPage} removed` : `Removed text on page ${oldPage}`;
}

export function diffPages({ oldPages, newPages, options = {} }) {
  const ignoreWhitespace = Boolean(options.ignoreWhitespace);
  const contextChars = Number.isSafeInteger(options.contextChars) ? options.contextChars : 60;
  const maxRecords = Number.isSafeInteger(options.maxRecords) ? options.maxRecords : 2000;
  const minLen = Math.min(oldPages.length, newPages.length);
  const records = [];
  let additions = 0;
  let removals = 0;
  let modifications = 0;
  let truncated = false;

  const push = (rec) => {
    if (records.length >= maxRecords) {
      truncated = true;
      return false;
    }
    records.push({ id: records.length, ...rec });
    if (rec.changeType === 'addition') additions++;
    else if (rec.changeType === 'removal') removals++;
    else if (rec.changeType === 'modification') modifications++;
    return true;
  };

  for (let i = 0; i < minLen && !truncated; i++) {
    const oldText = oldPages[i];
    const newText = newPages[i];
    if (oldText === newText) continue;
    const hunks = diffLines(oldText, newText, { ignoreWhitespace });
    const pageNum = i + 1;
    let before = '';

    for (let h = 0; h < hunks.length && !truncated; h++) {
      const cur = hunks[h];
      if (!cur.added && !cur.removed) {
        before = cur.value;
        continue;
      }
      const next = hunks[h + 1];
      if (cur.removed && next?.added) {
        const after = hunks[h + 2] && !hunks[h + 2].added && !hunks[h + 2].removed ? hunks[h + 2].value : '';
        push({
          changeType: 'modification',
          scope: 'text',
          page: pageNum,
          oldPage: pageNum,
          newPage: pageNum,
          oldText: clip(cur.value),
          newText: clip(next.value),
          contextBefore: tail(before, contextChars),
          contextAfter: head(after, contextChars),
          label: makeLabel('modification', pageNum, pageNum, cur.value, next.value),
        });
        h++;
        continue;
      }
      const changeType = cur.added ? 'addition' : 'removal';
      const after = next && !next.added && !next.removed ? next.value : '';
      push({
        changeType,
        scope: 'text',
        page: pageNum,
        oldPage: pageNum,
        newPage: pageNum,
        oldText: cur.removed ? clip(cur.value) : '',
        newText: cur.added ? clip(cur.value) : '',
        contextBefore: tail(before, contextChars),
        contextAfter: head(after, contextChars),
        label: makeLabel(changeType, pageNum, pageNum, cur.value, cur.value),
      });
    }
  }

  for (let p = minLen + 1; p <= newPages.length && !truncated; p++) {
    push({
      changeType: 'addition',
      scope: 'page',
      page: p,
      oldPage: null,
      newPage: p,
      oldText: '',
      newText: clip(newPages[p - 1]),
      contextBefore: '',
      contextAfter: '',
      label: makeLabel('addition', null, p, '', newPages[p - 1]),
    });
  }
  for (let p = minLen + 1; p <= oldPages.length && !truncated; p++) {
    push({
      changeType: 'removal',
      scope: 'page',
      page: p,
      oldPage: p,
      newPage: null,
      oldText: clip(oldPages[p - 1]),
      newText: '',
      contextBefore: '',
      contextAfter: '',
      label: makeLabel('removal', p, null, oldPages[p - 1], ''),
    });
  }

  return {
    summary: {
      oldPageCount: oldPages.length,
      newPageCount: newPages.length,
      comparedPages: minLen,
      unmatchedOldPages: Math.max(0, oldPages.length - minLen),
      unmatchedNewPages: Math.max(0, newPages.length - minLen),
      totalChanges: records.length,
      additions,
      removals,
      modifications,
      truncated,
    },
    records,
  };
}

if (!isMainThread && parentPort) {
  try {
    parentPort.postMessage({ ok: true, result: diffPages(workerData) });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: err?.message ?? 'comparison failed' });
  }
}

export function createComparisonService() {
  const active = new Map(); // compareId -> { ownerId, cancel }
  const visualWorkerUrl = new URL('../workers/visual-compare-worker.js', import.meta.url);

  function runWorker(compareId, ownerId, payload, workerUrl = new URL(import.meta.url)) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl, { workerData: payload });
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        active.delete(compareId);
        fn(val);
      };
      active.set(compareId, {
        ownerId,
        cancel: () => {
          worker.terminate().catch(() => {});
          finish(reject, new ContractError(CANCELLED, 'comparison cancelled'));
        },
      });
      worker.once('message', (msg) => {
        if (msg?.ok) finish(resolve, msg.result);
        else finish(reject, new ContractError(IO_ERROR, msg?.error || 'comparison failed'));
      });
      worker.once('error', (err) => finish(reject, new ContractError(IO_ERROR, err?.message || 'comparison worker failed')));
      worker.once('exit', (code) => {
        if (!settled && code !== 0) finish(reject, new ContractError(IO_ERROR, `comparison worker exited with ${code}`));
      });
    });
  }

  return {
    async [CHANNELS.compareText]({ compareId, oldPages, newPages, options }, { sender }) {
      active.get(compareId)?.cancel();
      return runWorker(compareId, sender.id, { oldPages, newPages, options });
    },
    async [CHANNELS.compareVisual]({ compareId, width, height, oldRgba, newRgba, options }, { sender }) {
      active.get(compareId)?.cancel();
      return runWorker(compareId, sender.id, { width, height, oldRgba, newRgba, options }, visualWorkerUrl);
    },
    async [CHANNELS.compareCancel]({ compareId }, { sender }) {
      const entry = active.get(compareId);
      if (!entry || entry.ownerId !== sender.id) return { cancelled: false };
      entry.cancel();
      return { cancelled: true };
    },
  };
}
