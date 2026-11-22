/* ============================================================================
   Knowledge Graph: a process-wide handle.

   Background workers a feature runs (the AI librarian, a cloud sync, an import
   queue) need to propose or confirm an edge without owning a renderer. They also
   must not construct a second graph service — two services would fight over the
   same build signature and each would think its own snapshot was current.

   `registerIpc()` constructs the one service and this holder exposes it. Callers
   resolve it lazily, at the moment they need it, so requiring this file from a
   module that loads before IPC registration is safe.
   ========================================================================== */

let current = null;

/** @param {ReturnType<typeof import('./index').createGraphService> | null} service */
function setGraphService(service) {
  current = service || null;
  return current;
}

/** @returns {ReturnType<typeof import('./index').createGraphService> | null} */
function getGraphService() {
  return current;
}

/** Only used by tests, to prove a second construction replaces the first. */
function resetGraphService() {
  current = null;
}

module.exports = { setGraphService, getGraphService, resetGraphService };
