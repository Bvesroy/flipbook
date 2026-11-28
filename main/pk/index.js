/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: public entry point.

   main/ipc.js requires this module once, constructs one service over the
   library's existing SQLite handle, and registers one IPC namespace. Nothing
   here creates a second database or a second graph.
   ========================================================================== */

const { createPkService } = require('./service');
const { registerPkIpc, CHANNELS } = require('./ipc');

module.exports = { createPkService, registerPkIpc, CHANNELS };
