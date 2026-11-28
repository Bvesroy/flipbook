/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: public entry point.

   All wiring into the existing app is a small additive change in main/ipc.js:
   construct this service with the already-created store/search/knowledge/
   intelligence/graph/scheduler instances and register the kintel channels.
   Removing those lines leaves the rest of Flipbook untouched.
   ========================================================================== */

const { createKintelService, ENGINES, SCHEMA_VERSION } = require('./service');
const { registerKintelIpc, KINTEL_CHANNELS } = require('./ipc');
const { ensureKintelSchema } = require('./schema');
const { createKintelStore } = require('./store');
const contracts = require('./contracts');

module.exports = {
  createKintelService,
  registerKintelIpc,
  ensureKintelSchema,
  createKintelStore,
  contracts,
  ENGINES,
  KINTEL_CHANNELS,
  SCHEMA_VERSION
};
