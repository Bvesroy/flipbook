/* ============================================================================
   Feature 3 barrel.

   One require for every consumer: the engine, its vocabulary, and the pure
   helpers that tests and the benchmark harness use directly.
   ========================================================================== */

const contracts = require('./contracts');
const engine = require('./engine');
const native = require('./native');
const classify = require('./classify');
const geometry = require('./geometry');
const search = require('./search');
const cache = require('./cache');
const fingerprint = require('./fingerprint');
const render = require('./render');
const ocr = require('./ocr');
const vision = require('./ocr/vision-bridge');
const tesseract = require('./ocr/tesseract');
const assemble = require('./ocr/assemble');
const merge = require('./ocr/merge');

module.exports = {
  ...contracts,
  createTextEngine: engine.createTextEngine,
  createQueue: engine.createQueue,
  pageBytes: engine.pageBytes,
  native,
  classify,
  geometry,
  search,
  cache,
  fingerprint,
  render,
  ocr,
  vision,
  tesseract,
  assemble,
  merge
};
