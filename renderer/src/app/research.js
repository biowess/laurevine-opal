// Research workspace coordinator: mounts the two-document Research workspace using Reader's
// renderer/annotation system and the Research note repository. Preserves Reader tab state.
import { bus } from '../core/bus.js';
import { createResearchRepository } from '../features/research/research-repository.js';
import { createResearchWorkspace } from '../features/research/research-workspace.js';
import { annotationRepo } from './reader.js';
import { mountView, workspace } from './workspace.js';

export const researchRepo = createResearchRepository({ annotations: annotationRepo });

let instance = null;

/** Steps to the next or previous Research note reference across the open Research documents. */
export function stepResearchNote(dir = 1) {
  instance?.stepReference(dir);
}

/** Opens the Research workspace and focuses the quick-add note composer. */
export function openResearchNoteForm(side) {
  instance?.openComposer(side);
}

export function mountResearch() {
  instance = createResearchWorkspace({ annotationRepo, researchRepo });
  const { head, body } = instance.mount();
  mountView('research', head, body);

  let prevMode = workspace.get().mode;
  let backstageOpen = false;
  const syncActive = () => instance?.setActive(workspace.get().mode === 'research' && !backstageOpen);
  syncActive();
  workspace.subscribe(({ mode }) => {
    if (prevMode === 'research' && mode !== 'research') {
      instance?.flushAll();
    }
    prevMode = mode;
    syncActive();
  });
  bus.on('backstage:changed', (open) => { backstageOpen = Boolean(open); syncActive(); });
}
