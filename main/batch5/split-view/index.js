/* Batch 5 / split-view — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'split-view',
  version: 1,
  migrate(db) { return core.makeAdapter('split-view').migrate(db); },
  createService(ctx) { return core.createService('split-view', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('split-view').registerIpc(options); }
};
