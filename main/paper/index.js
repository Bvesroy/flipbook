'use strict';

/* The paper texture library, in one import.

   `main/ipc.js` needs three things from here: the service (constructed with the
   library store and the userData directory), the bridge, and the defaults the
   renderer's first paint uses before any IPC answer arrives. */

const constants = require('./constants');
const style = require('./style');
const catalog = require('./catalog');
const repo = require('./repo');
const library = require('./library');
const sync = require('./sync');
const sources = require('./sources');
const { createPaperService, DEFAULT_PAPER_REF } = require('./service');
const { registerPaperIpc, CHANNELS } = require('./ipc');

module.exports = {
  constants,
  style,
  catalog,
  repo,
  library,
  sync,
  sources,
  createPaperService,
  registerPaperIpc,
  CHANNELS,
  DEFAULT_PAPER_REF
};
