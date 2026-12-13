// Minimal event bus for decoupled modules (ribbon, tabs, workspaces will talk through it).
export function createBus() {
  const handlers = new Map();
  return {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(fn);
      return () => handlers.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of [...(handlers.get(event) || [])]) {
        try { fn(payload); } catch (err) { console.error(`[bus] handler for "${event}" failed`, err); }
      }
    },
  };
}

export const bus = createBus();

/** Transient message for the status bar. */
export const status = (message) => bus.emit('status', message);
