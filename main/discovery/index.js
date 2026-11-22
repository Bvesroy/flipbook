/* ============================================================================
   Discovery: barrel.
   ========================================================================== */

const { createDiscoveryService } = require('./service');
const { registerDiscoveryIpc, CHANNELS } = require('./ipc');
const { createDownloadQueue } = require('./queue');
const { createHubSearch, normalizePaper, normalizeBook } = require('./search');
const { createAssistant } = require('./assistant');
const { createReader, extractText } = require('./reader');
const { createBrowserHost, normalizeUrl, resolveAddress } = require('./browse');
const constants = require('./constants');

module.exports = {
  createDiscoveryService,
  registerDiscoveryIpc,
  CHANNELS,
  createDownloadQueue,
  createHubSearch,
  createAssistant,
  createReader,
  createBrowserHost,
  normalizePaper,
  normalizeBook,
  extractText,
  normalizeUrl,
  resolveAddress,
  constants
};
