// Compare workspace coordinator: mounts the two-document Comparison workspace and exposes
// ribbon/dialog entry points (`stepDiff`, `configureCompare`). Keeps Reader tab state untouched.
import { bus } from '../core/bus.js';
import { createComparisonWorkspace } from '../features/compare/comparison-workspace.js';
import { mountView, workspace } from './workspace.js';

let instance = null;

/** Switches to Compare (if needed) and steps to the next or previous difference. */
export function stepDiff(dir) {
  instance?.stepDiff(dir);
}

/** Applies options from the Compare Documents dialog and runs comparison. */
export function configureCompare(opts) {
  instance?.configureCompare(opts);
}

/** Returns a read-only snapshot of the current comparison state and results. */
export function getComparisonSnapshot() {
  return instance?.getSnapshot() ?? null;
}

export function mountCompare() {
  instance = createComparisonWorkspace();
  const { head, body } = instance.mount();
  mountView('compare', head, body);

  let prevMode = workspace.get().mode;
  let backstageOpen = false;
  const syncActive = () => instance?.setActive(workspace.get().mode === 'compare' && !backstageOpen);
  syncActive();
  workspace.subscribe(({ mode }) => {
    if (prevMode === 'compare' && mode !== 'compare') {
      instance?.cancelComparison();
    }
    prevMode = mode;
    syncActive();
  });
  bus.on('backstage:changed', (open) => { backstageOpen = Boolean(open); syncActive(); });
}
