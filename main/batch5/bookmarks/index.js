/* Batch 5 / bookmarks — contract adapter (coordinator backfill).
   Exports the exact §2 shape. Storage is the shared additive batch5 core;
   no pre-existing table or module is modified. */
'use strict';

const core = require('../core');

module.exports = {
  name: 'bookmarks',
  version: 1,
  migrate(db) { return core.makeAdapter('bookmarks').migrate(db); },
  createService(ctx) { return core.createService('bookmarks', ctx || {}); },
  registerIpc(options) { return core.makeAdapter('bookmarks').registerIpc(options); }
};
