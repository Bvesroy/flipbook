/* ============================================================================
   Batch 5 / Feature 45 — barrel. Exact export shape from CONTRACT §2.
   ========================================================================== */
'use strict';

const store = require('./store');
const service = require('./service');
const ipc = require('./ipc');

module.exports = {
  name: 'selection-toolbar',
  version: 1,
  migrate(db) { return store.migrate(db); },
  createService(ctx) { return service.createService(ctx); },
  registerIpc(args) { return ipc.registerIpc(args); }
};
