// Progress window for a running split job: live bar, cancel with confirmation, then the result list.
// X, Escape and a click outside never drop the job; they ask to continue or cancel.
import { closeDialog, F, showDialog } from '../../app/dialog.js';
import { status } from '../../core/bus.js';
import { h } from '../../core/dom.js';
import { detail } from '../../app/docs.js';
import { jobs } from '../../services/ipc.js';

const MAX_ROWS = 200;
const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function showSplitProgress(d, outputs, jobId) {
  const total = outputs.length;
  const started = Date.now();
  let done = 0;
  let cancelling = false;
  let unsubscribe = null;
  let finished = false;

  const percent = h('strong', { class: 'split-run__pct' }, '0%');
  const headline = h('span', { class: 'split-run__head', 'aria-live': 'polite' }, 'Starting…');
  const fill = h('div', { class: 'split-run__fill' });
  const bar = h('div', { class: 'split-run__bar', role: 'progressbar', 'aria-label': 'Split progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
  const current = h('span', { class: 'split-run__file' });
  const timing = h('span', { class: 'split-run__time' });

  const keepBtn = h('button', { class: 'btn btn--primary', type: 'button', onclick: () => ask(false) }, 'Continue splitting');
  const stopBtn = h('button', { class: 'btn split-run__stop', type: 'button', onclick: () => {
    cancelling = true;
    ask(false);
    paint();
    jobs.cancel(jobId).catch(() => {});
  } }, 'Cancel split');
  const question = h('p', {});
  const confirm = h('div', { class: 'split-run__confirm', role: 'alertdialog', 'aria-label': 'Cancel the split?', hidden: true },
    h('strong', {}, 'Cancel the split?'), question, h('div', { class: 'split-run__actions' }, stopBtn, keepBtn));
  const cancelBtn = h('button', { class: 'btn', type: 'button', onclick: () => ask(true) }, 'Cancel');

  function ask(open) {
    if (open && cancelling) return;
    confirm.hidden = !open;
    foot.hidden = open;
    (open ? keepBtn : cancelBtn).focus();
  }

  function paint() {
    const pct = Math.floor((done / total) * 100);
    percent.textContent = `${pct}%`;
    fill.style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
    headline.textContent = cancelling ? 'Cancelling…' : `Writing file ${Math.min(done + 1, total)} of ${total}`;
    current.textContent = outputs[Math.min(done, total - 1)].name;
    const elapsed = Date.now() - started;
    timing.textContent = `${clock(elapsed)} elapsed${done && !cancelling && elapsed > 2000 ? ` · about ${clock((elapsed / done) * (total - done))} left` : ''}`;
    question.textContent = `${done} of ${total} files are finished and will be kept. The rest will not be written.`;
    cancelBtn.disabled = cancelling;
  }

  const finish = () => {
    finished = true;
    clearInterval(tick);
    unsubscribe?.().catch?.(() => {});
    closeDialog();
  };

  const onEvent = (ev) => {
    if (finished) return;
    if (ev.type === 'progress') {
      done = Number(ev.stage.split('/')[0]) || done;
      paint();
      return;
    }
    finish();
    if (ev.type === 'error') {
      const message = cancelling ? 'Split cancelled. No files were written.' : `Split failed: ${ev.error.message}. No files were written.`;
      status(message);
      showDialog({ title: cancelling ? 'Split cancelled' : 'Split failed', icon: 'split', ok: null, fields: () => [F.note(message, { warn: true })] });
    } else showResult(d, outputs, ev, cancelling);
  };

  const ui = h('div', { class: 'split-run' },
    h('div', { class: 'split-run__top' }, headline, percent), bar,
    h('div', { class: 'split-run__meta' }, current, timing),
    h('p', { class: 'hint' }, `Splitting ${d.name}. Large documents can take a while.`),
    confirm);
  const { body } = showDialog({ title: 'Splitting PDF', icon: 'split', ok: null, dismiss: () => ask(true), fields: () => [F.node(() => ui)] });
  const foot = body.parentElement.querySelector('.dlg__foot');
  foot.replaceChildren(cancelBtn);
  cancelBtn.focus();
  const tick = setInterval(paint, 1000);
  paint();

  jobs.subscribe(jobId, onEvent)
    .then((off) => { unsubscribe = off; if (finished) off(); })
    .catch((err) => {
      if (finished) return;
      finish();
      status(`Split is running, but progress is unavailable: ${detail(err)}`);
    });
}

function showResult(d, outputs, { summary, warnings }, cancelled) {
  const { total, succeeded, failures } = summary;
  const processed = succeeded + failures.length;
  const stopped = cancelled && processed < total;
  const errors = new Map(failures.map((f) => [f.name, f.error]));
  const message = stopped
    ? `Cancelled. ${succeeded} of ${total} files were written and kept; the rest were not written.`
    : failures.length
      ? `${succeeded} of ${total} output files succeeded; ${failures.length} failed. Temporary fragments for failed outputs were removed.`
      : `Created ${succeeded} PDF file${succeeded === 1 ? '' : 's'}. ${d.name} was not modified.`;
  status(`Split ${d.name}: ${message}`);
  const meta = (o, i) => {
    if (errors.has(o.name)) return `Failed: ${errors.get(o.name)}`;
    return i < processed ? `${o.pages.length} p.` : 'Not written';
  };
  showDialog({
    title: stopped ? 'Split cancelled' : failures.length ? 'Split completed with errors' : 'Split PDF complete',
    icon: 'split',
    ok: null,
    fields: () => [
      F.note(message, { warn: stopped || failures.length > 0 }),
      F.node(() => h('div', { class: 'dlg-list' }, outputs.slice(0, MAX_ROWS).map((o, i) => h('div', { class: 'list__row' },
        h('span', { class: 'list__main' }, o.name),
        h('span', { class: 'list__meta' }, meta(o, i)))))),
      ...warnings.map((w) => F.note(w, { warn: true })),
    ],
  });
}
