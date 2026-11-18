/* ============================================================================
   Where AI provider credentials live: the macOS Keychain, one item per provider.

   This is a thin, provider-parameterized use of the same secret store that holds
   the Anna's Archive key (`main/annas/keychain.js`), for the same reasons: the
   `security` tool writes the secret through stdin so it never appears in `ps`,
   the item is per-provider so removing one key cannot remove another, and a
   Keychain that refuses the write degrades to memory *for the session* and says
   so rather than dropping a plaintext key on disk.

   Nothing in this module returns a key to the renderer. `describe()` returns a
   masked hint, which is enough for the settings pane to show "a key is saved"
   without ever transmitting it back.
   ========================================================================== */

const { createSecretStore, normalizeKey } = require('../annas/keychain');

const SERVICE_PREFIX = 'com.flipbook.ai';
const ACCOUNT = 'api-key';

function serviceFor(providerId) {
  return `${SERVICE_PREFIX}.${String(providerId || 'default')}`;
}

function createCredentialStore({ runner = null, platform = process.platform, log = () => {}, stores = new Map() } = {}) {
  function storeFor(providerId) {
    const service = serviceFor(providerId);
    if (!stores.has(service)) {
      stores.set(service, createSecretStore({ service, account: ACCOUNT, runner, platform, log }));
    }
    return stores.get(service);
  }

  async function get(providerId) {
    const store = storeFor(providerId);
    const key = await store.get();
    return key || null;
  }

  async function set(providerId, value) {
    const store = storeFor(providerId);
    const normalized = normalizeKey(value);
    if (!normalized) return { ok: false, message: 'Enter an API key first.' };
    return store.set(normalized);
  }

  async function remove(providerId) {
    return storeFor(providerId).remove();
  }

  /** Never includes the key. `hint` is two characters, one ellipsis, two more. */
  async function describe(providerId) {
    const store = storeFor(providerId);
    const info = await store.describe();
    return { configured: info.configured, hint: info.hint, backend: info.backend, warning: info.warning };
  }

  async function clearAll(providerIds = []) {
    const results = [];
    for (const id of providerIds) results.push({ id, ...(await remove(id)) });
    return results;
  }

  return { get, set, remove, describe, clearAll, serviceFor };
}

module.exports = { createCredentialStore, serviceFor, SERVICE_PREFIX, ACCOUNT };
