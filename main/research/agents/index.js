/* ============================================================================
   Deep Research: assembly.

   One factory turns the pieces into a running feature:

     research service ─┐
     AI providers ─────┼─→ tools, model router, verifier, scorer
     session store ────┘            │
                                    ▼
                              orchestrator ──→ agents:* IPC
                                    │
                                    └──→ agents:event (broadcast to the window)

   Everything is injected. A test builds the same object graph with a fake
   registry and a fake provider; the app builds it with the real ones. Nothing
   here reads a credential into memory it does not need, and the renderer never
   receives a provider, a client or a key.
   ========================================================================== */

const { createOrchestrator } = require('./orchestrator');
const { createSessionStore } = require('./session-store');
const { registerAgentIpc } = require('./ipc');

/**
 * Source ids that accept an API key, and the Keychain service each one uses.
 *
 * This mirrors the discovery service deliberately: the agent layer reads the
 * *same* Keychain items rather than introducing a second place for a source
 * credential. A key added in Settings → Research works here with no migration.
 */
const KEYED_SOURCES = ['openalex', 'semanticscholar', 'core', 'nasaads', 'ieee', 'openaire'];
const KEYCHAIN_SERVICE = 'com.flipbook.research-discovery';

/**
 * Build the Keychain-backed secrets provider.
 *
 * Returns `{}` rather than throwing when the Keychain is unavailable (headless,
 * Linux, a test): keyed sources then stay off and the keyless ones carry the
 * run, which the agent reports as "n databases answered".
 */
function createSecretsProvider({ log = () => {} } = {}) {
  const stores = new Map();
  let cache = null;
  let pending = null;

  function storeFor(sourceId) {
    if (stores.has(sourceId)) return stores.get(sourceId);
    let created = null;
    try {
      const { createSecretStore } = require('../../annas/keychain');
      created = createSecretStore({
        service: `${KEYCHAIN_SERVICE}.${sourceId}`,
        account: 'api-key',
        log
      });
    } catch (err) {
      log(`no secret store for ${sourceId}: ${err && err.message}`);
      created = null;
    }
    stores.set(sourceId, created);
    return created;
  }

  async function load() {
    if (cache) return cache;
    if (pending) return pending;
    pending = (async () => {
      const out = {};
      for (const sourceId of KEYED_SOURCES) {
        const store = storeFor(sourceId);
        if (!store) continue;
        try {
          const key = await store.get();
          if (key) out[sourceId] = key;
        } catch (err) {
          log(`could not read the ${sourceId} key: ${err && err.message}`);
        }
      }
      cache = out;
      pending = null;
      return out;
    })();
    return pending;
  }

  load.refresh = () => {
    cache = null;
    pending = null;
  };
  return load;
}

/**
 * @param {object} options
 * @param {object} options.research - the discovery service
 * @param {object} [options.ai] - `{ providers }` holder (may be a getter)
 * @param {string} options.userData
 * @param {Function} [options.broadcast]
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 * @param {object} [options.http]
 * @param {object} [options.limiter]
 * @param {Function} [options.secretsProvider]
 */
function createDeepResearch(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const research = options.research || null;
  const ai = options.ai || null;

  if (!research) throw new TypeError('Deep research needs the research service');

  const sessionStore = options.sessionStore || createSessionStore({
    userData: options.userData || process.cwd(),
    log
  });

  // The provider manager is read lazily: main/ipc.js constructs the AI service
  // after the discovery service, and a getter keeps this factory safe either way.
  const providers = {
    resolve: async (providerId) => {
      const manager = ai && ai.providers ? ai.providers : null;
      if (!manager) {
        const err = new Error('Flipbook AI is not available in this session.');
        err.code = 'no-provider';
        throw err;
      }
      return manager.resolve(providerId);
    }
  };

  const orchestrator = createOrchestrator({
    research,
    providers,
    store: sessionStore,
    broadcast: options.broadcast,
    secretsProvider: options.secretsProvider || createSecretsProvider({ log }),
    http: options.http,
    limiter: options.limiter,
    now: options.now,
    log
  });

  return {
    orchestrator,
    sessionStore,
    registerIpc: ({ ipcMain }) => registerAgentIpc({ ipcMain, orchestrator, log }),
    dispose: () => orchestrator.dispose()
  };
}

module.exports = {
  createDeepResearch,
  createSecretsProvider,
  KEYED_SOURCES,
  KEYCHAIN_SERVICE
};
