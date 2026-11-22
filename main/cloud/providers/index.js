/* ============================================================================
   The provider registry.

   One place that answers "which adapters exist", so the service, the IPC layer
   and the renderer's "Add account" sheet cannot disagree. Adding a provider is
   a new module plus one line here; nothing else in the feature knows the list.
   ========================================================================== */

const googleDrive = require('./google-drive');
const dropbox = require('./dropbox');
const oneDrive = require('./onedrive');
const icloud = require('./icloud');
const { PROVIDERS, PROVIDER_LIST } = require('../constants');
const { CloudError } = require('../errors');
const { ERROR_CODES } = require('../constants');

const ADAPTERS = Object.freeze({
  [PROVIDERS.GOOGLE_DRIVE]: googleDrive,
  [PROVIDERS.DROPBOX]: dropbox,
  [PROVIDERS.ONEDRIVE]: oneDrive,
  [PROVIDERS.ICLOUD]: icloud
});

/** @returns {object} adapter or throws `provider-unsupported`. */
function adapterFor(provider) {
  const adapter = ADAPTERS[provider];
  if (!adapter) {
    throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, `${provider} is not a provider Flipbook supports.`, {
      details: { provider }
    });
  }
  return adapter;
}

function has(provider) {
  return Boolean(ADAPTERS[provider]);
}

function list() {
  return PROVIDER_LIST.map((provider) => {
    const adapter = ADAPTERS[provider];
    return {
      id: adapter.id,
      label: adapter.label,
      authKind: adapter.authKind,
      capabilities: adapter.capabilities,
      delta: Boolean(adapter.delta !== false && adapter.capabilities.includes('delta')),
      write: adapter.capabilities.includes('upload')
    };
  });
}

module.exports = { ADAPTERS, adapterFor, has, list, PROVIDER_LIST };
