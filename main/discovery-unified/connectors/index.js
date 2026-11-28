/* Barrel for the additive connector subsystem. No side effects at load time. */

'use strict';

const { createConnectorRegistry } = require('./registry');
const adapter = require('./adapter');
const availability = require('./availability');
const support = require('./support');

/** New connector factories; each require is lazy-safe (missing file = absent entry). */
const SOURCE_FACTORIES = {
  googlebooks: 'createGoogleBooksConnector',
  wikisource: 'createWikisourceConnector',
  wikidata: 'createWikidataConnector',
  'wikimedia-commons': 'createWikimediaCommonsConnector',
  github: 'createGithubConnector',
  'nasa-ntrs': 'createNasaNtrsConnector',
  hathitrust: 'createHathiTrustConnector',
  'annas-legal': 'createAnnasLegalConnector'
};

const newConnectors = Object.create(null);
for (const [id, factoryName] of Object.entries(SOURCE_FACTORIES)) {
  try {
    const mod = require(`./sources/${id}`); // eslint-disable-line global-require
    if (typeof mod[factoryName] === 'function') newConnectors[id] = mod[factoryName];
  } catch (_) { /* absent connector degrades to an unavailable source */ }
}

module.exports = {
  createConnectorRegistry,
  wrapExistingSource: adapter.wrapExistingSource,
  createExistingConnectors: adapter.createExistingConnectors,
  EXISTING_FACTORIES: adapter.EXISTING_FACTORIES,
  availability: availability.AVAILABILITY_MATRIX,
  listAvailability: availability.listAvailability,
  getAvailability: availability.getAvailability,
  availabilityNoteFor: availability.availabilityNoteFor,
  normalizeRecord: support.normalizeRecord,
  ConnectorError: support.ConnectorError,
  newConnectors
};
