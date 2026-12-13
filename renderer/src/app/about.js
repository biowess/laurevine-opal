// The About pane. Its colours are the app's default theme, scoped by data-brand (see backstage.js).
import { h } from '../core/dom.js';
import { icon } from '../ui/icons.js';

const img = (src, cls, alt = '') => h('img', { class: cls, src, alt, draggable: 'false' });

// Only what docs/SUPPORTED-FEATURES.md lists.
const CHAPTERS = [
  ['Read', 'Flexible page layouts, a reading mode, search and tabs.'],
  ['Mark up', 'Highlights, notes, pen and shapes, saved as you work.'],
  ['Arrange', 'Reorder, merge, split and compress your pages.'],
];

export function aboutPane({ info, onLicense, onNotices }) {
  const version = h('span', {}, '—');
  info().then((v) => { version.textContent = v.version ?? '—'; }).catch(() => {});
  const button = (label, run) => h('button', { class: 'btn btn--icon', type: 'button', onclick: run }, icon('file-text', 'ic--sm'), label);
  return h('article', { class: 'opal-about' },
    h('div', { class: 'about__text' },
      h('h1', {}, img('assets/about/logo-light.svg', 'about__logo about__logo--light', 'Laurevine Opal'), img('assets/about/logo-dark.svg', 'about__logo about__logo--dark', 'Laurevine Opal')),
      h('div', {},
        h('p', { class: 'about__headline' }, 'A quiet studio for the documents you live in.'),
        h('p', { class: 'about__lede' }, 'A local-first desktop PDF studio. Your files stay on this computer.')),
      h('dl', { class: 'about__chapters' }, CHAPTERS.map(([term, text]) => h('div', {}, h('dt', {}, term), h('dd', {}, text)))),
      h('footer', {},
        h('div', { class: 'bs-actions' }, button('View License', onLicense), button('Third-Party Notices', onNotices)),
        h('p', { class: 'about__colophon' }, 'Version ', version, '. Copyright © Biowess. Set in Fraunces and Bricolage Grotesque. Photograph by Suzy Hazelwood via Pexels.'))),
    h('figure', { class: 'about__plate' },
      h('div', { class: 'about__disc' },
        img('assets/about/oranges.jpg', 'about__photo', 'Halved oranges'),
        img('assets/about/biowess.svg', 'about__maker', 'Made by Biowess'))));
}
