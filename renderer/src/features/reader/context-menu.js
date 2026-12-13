// Right-click menu for selected PDF text: Copy, Select All, Highlight (colour submenu), Underline, Strikethrough, Add Comment and Search Selected Text.
// It implements none of these: each item calls the existing tool through `actions` (wired in app/reader.js), and the popup itself is ui/menu.js.
// The selection survives because the menu cancels mouse-down; the Range is also kept here and put back if the selection was lost before an item runs.
// Opens only when the right-click lands on the selected text, or from the keyboard (Menu key / Shift+F10) while text is selected.
// actions: { canAnnotate(), copy(), selectAll(), isAllSelected(), search(text), markup(type, colorId), comment(range) }
import { on } from '../../core/dom.js';
import { PALETTE } from '../annotations/text-markup-tools.js';
import { COLORS } from '../../models/document.js';
import { openMenu } from '../../ui/menu.js';
import { formatShortcut } from '../commands/shortcut-manager.js';

const MAX_QUERY = 200; // longer selections are cut for the Find box

export function mountReaderContextMenu({ root, actions }) {
  return on(root, 'contextmenu', (e) => {
    const sel = getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || !root.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
    const range = sel.getRangeAt(0).cloneRange();
    const text = range.toString().replace(/\s+/g, ' ').trim();
    const boxes = [...range.getClientRects()].filter((r) => r.width && r.height);
    if (!text || !boxes.length) return;
    const hit = boxes.some((r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2);
    if (!hit && (e.clientX || e.clientY)) return; // a right-click beside the selection keeps the default behaviour
    e.preventDefault();
    const end = boxes[boxes.length - 1];
    const [x, y] = hit ? [e.clientX, e.clientY] : [end.left, end.bottom]; // keyboard: under the end of the selection

    const run = (fn) => () => {
      if (getSelection().isCollapsed && !range.collapsed) { getSelection().removeAllRanges(); getSelection().addRange(range); }
      fn();
    };
    const all = actions.isAllSelected(); // marking up or searching a whole-document selection would silently cover only the rendered pages
    const off = !actions.canAnnotate() || all; // annotations of this document are not loaded yet
    const mark = (label, icon, type) => ({ label, icon, run: run(() => actions.markup(type)), disabled: off });
    openMenu({
      x, y, label: 'Selected text',
      items: [
        { label: 'Copy', icon: 'copy', hint: formatShortcut('Mod+C'), run: run(actions.copy) },
        { label: 'Select All', icon: 'square-check-big', run: actions.selectAll },
        '|',
        { label: 'Highlight', icon: 'highlighter', disabled: off,
          items: COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), swatch: PALETTE[c], run: run(() => actions.markup('highlight', c)) })) },
        mark('Underline', 'underline', 'underline'),
        mark('Strikethrough', 'strikethrough', 'strike'),
        { label: 'Add Comment', icon: 'message-square', run: run(() => actions.comment(range)), disabled: off },
        '|',
        { label: 'Search Selected Text', icon: 'search', hint: formatShortcut('Mod+F'), disabled: all, run: run(() => actions.search(text.slice(0, MAX_QUERY))) },
      ],
    });
  });
}
