/* Batch 5 / sticky-notes — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'sticky-notes',
  version: 1,
  migrate(db) { return core.makeAdapter('sticky-notes').migrate(db); },
  createService(ctx) { return core.createService('sticky-notes', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('sticky-notes').registerIpc(options); }
};
