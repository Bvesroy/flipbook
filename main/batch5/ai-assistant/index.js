/* Batch 5 / ai-assistant — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'ai-assistant',
  version: 1,
  migrate(db) { return core.makeAdapter('ai-assistant').migrate(db); },
  createService(ctx) { return core.createService('ai-assistant', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('ai-assistant').registerIpc(options); }
};
