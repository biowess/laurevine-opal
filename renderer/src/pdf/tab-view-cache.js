// Bounded LRU cache of mounted Reader tab views so switching between recent PDFs is instant.
export function createTabViewCache({ max = 5 } = {}) {
  const views = new Map(); // docId -> view

  const disposeView = (v, next) => { // `next` reuses its predecessor's renderer and .pages element on a layout change: those must outlive it
    if (!v) return;
    if (v.renderer !== next?.renderer) v.renderer?.dispose();
    if (v.pagesEl !== next?.pagesEl) v.pagesEl?.remove();
  };

  return {
    get(id) {
      const v = views.get(id);
      if (!v) return null;
      views.delete(id);
      views.set(id, v);
      return v;
    },
    set(id, view) {
      const prev = views.get(id);
      if (prev && prev !== view) disposeView(prev, view);
      views.delete(id);
      views.set(id, view);
      while (views.size > max) {
        const oldestKey = views.keys().next().value;
        const oldest = views.get(oldestKey);
        views.delete(oldestKey);
        disposeView(oldest);
      }
    },
    peek(id) { return views.get(id) ?? null; },
    drop(id) {
      const v = views.get(id);
      if (!v) return;
      views.delete(id);
      disposeView(v);
    },
    clear() {
      for (const v of views.values()) disposeView(v);
      views.clear();
    },
  };
}
