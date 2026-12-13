// Right-click menu of the Thumbnails panel: the page operations of the Organizer, on the pages selected in the panel (the selection is
// shared with the Organizer, app/organizer.js). Every item reuses an existing command, so confirmations, the "new copy, original
// untouched" rule and error reporting are the ones the ribbon already has; none of them leaves the Reader.
import { formatShortcut } from '../features/commands/shortcut-manager.js';
import { openMenu } from '../ui/menu.js';
import { openDialog } from './dialogs.js';
import { activeDoc } from './docs.js';
import { pageCommand, selectionFor, startCrop, startImportPages } from './organizer.js';
import { showWorkspace } from './workspace.js';

export function openPageMenu({ x, y, restore }) {
  const d = activeDoc();
  if (!d) return;
  const sel = selectionFor(d), pages = sel.pages(), n = pages.length;
  const real = !d.sample && d.loadState === 'ready'; // a sample tab has no file behind it
  const run = (op, opts) => () => pageCommand(op, { ...opts, stay: true });
  openMenu({
    x, y, restore, label: 'Pages',
    items: [
      { label: n === 1 ? `Page ${pages[0]}` : `${n} pages selected`, disabled: true },
      '|',
      { label: 'Extract Pages…', icon: 'file-output', disabled: !real, run: () => openDialog('extract', { pages }) },
      { label: 'Export as Images…', icon: 'image', disabled: !real, run: () => openDialog('exportimages', { pages }) },
      { label: 'Merge with Other PDFs…', icon: 'merge', disabled: !real, run: () => openDialog('merge', { id: d.id, pages }) },
      '|',
      { label: 'Insert Blank Page After', icon: 'file-plus', disabled: !real || n !== 1, run: run('insertBlank') },
      { label: 'Insert Pages from PDF…', icon: 'file-input', disabled: !real, run: () => startImportPages({ stay: true }) },
      { label: 'Duplicate', icon: 'copy-plus', disabled: !real, run: run('duplicate') },
      { label: 'Rotate', icon: 'rotate-cw', disabled: !real, items: [
        { label: 'Clockwise', icon: 'rotate-cw', run: run('rotate', { direction: 'cw' }) },
        { label: 'Counterclockwise', icon: 'rotate-ccw', run: run('rotate', { direction: 'ccw' }) },
      ] },
      { label: 'Crop…', icon: 'crop', disabled: !real, run: () => startCrop({ stay: true }) },
      { label: 'Delete', icon: 'trash-2', hint: 'Del', disabled: !real, run: run('delete') },
      '|',
      { label: 'Select All Pages', icon: 'square-check-big', hint: formatShortcut('Mod+A'), run: () => sel.all() },
      { label: 'Invert Selection', icon: 'arrow-left-right', run: () => sel.invert() },
      { label: 'Clear Selection', icon: 'x', hint: 'Esc', disabled: !n, run: () => sel.clear() },
      '|',
      { label: 'Reorder in Organizer', icon: 'layout-grid', run: () => showWorkspace('organizer') },
    ],
  });
}
