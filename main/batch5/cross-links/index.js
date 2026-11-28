/* Batch 5 / cross-links — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'cross-links',
  version: 1,
  migrate(db) { return core.makeAdapter('cross-links').migrate(db); },
  createService(ctx) { return core.createService('cross-links', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('cross-links').registerIpc(options); }
};
