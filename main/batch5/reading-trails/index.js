/* Batch 5 / reading-trails — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'reading-trails',
  version: 1,
  migrate(db) { return core.makeAdapter('reading-trails').migrate(db); },
  createService(ctx) { return core.createService('reading-trails', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('reading-trails').registerIpc(options); }
};
