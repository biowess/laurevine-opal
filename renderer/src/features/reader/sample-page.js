import { h } from '../../core/dom.js';
import { icon } from '../../ui/icons.js';

const COPY = [
  'Revenue grew 14 percent year over year, led by subscription renewals and a stronger enterprise mix. Operating margin widened by two points as infrastructure costs fell.',
  'Net retention reached 118 percent, the highest level in five years. Expansion revenue from existing customers contributed more than half of new bookings for the first time.',
  'Headcount rose 9 percent, concentrated in engineering and customer success. Hiring slowed in the second half as the company prioritized productivity over scale.',
  'Cash and equivalents closed the year at $186 million. The board approved a modest buyback and left capacity untouched for acquisitions in the analytics segment.',
  'Looking ahead, management expects growth to moderate toward 11 percent as comparisons harden, while margin gains continue through disciplined infrastructure spending.',
];
const HEADS = ['Financial performance', 'Customers and retention', 'People and operations', 'Capital allocation'];
const METRICS = [['Revenue', '$412M', '+14%'], ['Operating margin', '21.4%', '+2.0 pt'], ['Net retention', '118%', '+3 pt'], ['Cash', '$186M', '+$22M']];

const figure = () => h('figure', { class: 'pg-fig' },
  h('div', { class: 'pg-bars' }, [0, 1, 2, 3].map(() => h('i'))),
  h('div', { class: 'pg-axis' }, ['Q1', 'Q2', 'Q3', 'Q4'].map((q) => h('span', {}, q))),
  h('figcaption', {}, 'Figure 1. Quarterly revenue, FY2026.'));

const table = () => h('table', { class: 'pg-table' },
  h('thead', {}, h('tr', {}, ['Metric', 'FY26', 'Change'].map((t) => h('th', {}, t)))),
  h('tbody', {}, METRICS.map((r) => h('tr', {}, r.map((c) => h('td', {}, c))))),
  h('caption', {}, 'Table 1. Key metrics.'));

/** One page of the simulated document. Every page uses the same template; page 1 adds the title block and sample markup. */
export function pageEl(n, doc) {
  const first = n === 1;
  const title = doc.name.replace(/\.pdf$/i, '');
  const lead = first
    ? ['Revenue grew ', h('mark', { class: 'pg-hl' }, '14 percent year over year'), ', led by subscription renewals and a stronger enterprise mix. Operating ',
      h('span', { class: 'pg-ul' }, 'margin widened by two points'), ' as infrastructure costs fell.']
    : COPY[0];
  return h('article', { class: 'page', dataset: { page: n }, 'aria-label': `Page ${n}` },
    h('header', { class: 'page__run' }, h('span', {}, 'Meridian Analytics'), h('span', {}, title)),
    first
      ? [h('p', { class: 'pg-kicker' }, 'Fiscal year 2026'), h('h1', { class: 'pg-title' }, title),
        h('p', { class: 'pg-deck' }, 'A year of durable growth, wider margins and a stronger balance sheet.')]
      : h('h2', { class: 'pg-h2' }, `${n}. ${HEADS[n % HEADS.length]}`),
    h('div', { class: 'pg-cols' }, h('p', {}, lead), COPY.slice(1).map((t) => h('p', {}, t))),
    h('div', { class: 'pg-row' }, figure(), table()),
    h('footer', { class: 'page__foot' }, h('span', {}, 'Confidential. For internal use.'), h('span', {}, n)),
    first && h('span', { class: 'pg-note', 'aria-hidden': 'true' }, icon('message-square', 'ic--sm')));
}
