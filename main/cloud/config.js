/* ============================================================================
   Cloud Explorer: non-secret configuration.

   OAuth *client ids* are not secrets for the three desktop providers (they are
   public clients using PKCE), so they live in a readable config file and in
   the environment. Client *secrets* do not exist in this design at all — a
   desktop app cannot keep one, and shipping one would be worse than not
   supporting the provider.

   Resolution order, per provider:
     1. environment variable (FLIPBOOK_GOOGLE_CLIENT_ID, ...)
     2. userData/cloud/config.json  { clients: { "google-drive": { clientId, scopes } } }
     3. nothing -> the provider reports `not-configured` with the registration
        URL, instead of opening a browser at a URL that will be rejected.

   The loopback ports are fixed rather than ephemeral because two of the three
   providers require the redirect URI to be registered exactly. A fixed port is
   also the only way the setup instructions can name a URI the user can paste
   into a console.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { CloudError } = require('./errors');
const { ERROR_CODES, OAUTH_CLIENTS, PROVIDERS } = require('./constants');

/** Fixed loopback ports. Chosen high and adjacent so they are memorable. */
const DEFAULT_PORTS = Object.freeze({
  [PROVIDERS.GOOGLE_DRIVE]: 53682,
  [PROVIDERS.DROPBOX]: 53683,
  [PROVIDERS.ONEDRIVE]: 53684
});

const REDIRECT_PATH = '/oauth/callback';

function configFileFor(dir) {
  return path.join(dir, 'config.json');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} options
 * @param {string} options.dir userData/cloud
 * @param {object} [options.env]
 * @param {object} [options.log]
 */
function createConfig(options = {}) {
  const dir = options.dir;
  const env = options.env || process.env;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const file = configFileFor(dir);
  const stored = readJson(file) || {};
  const ports = { ...DEFAULT_PORTS, ...(stored.ports || {}) };
  const clients = stored.clients || {};

  /**
   * The public client configuration for a provider.
   * @returns {{ clientId: string, scopes: string[], redirectUri: string, port: number, helpUrl: string } | null}
   */
  function clientFor(provider, { write = false } = {}) {
    const spec = OAUTH_CLIENTS[provider];
    if (!spec) return null;
    const fromEnv = env[spec.env];
    const fromFile = clients[provider] && clients[provider].clientId;
    const clientId = String(fromEnv || fromFile || '').trim();
    if (!clientId) return null;
    const port = Number(ports[provider]) || DEFAULT_PORTS[provider];
    const requested = (clients[provider] && clients[provider].scopes) || null;
    const scopes = Array.isArray(requested) && requested.length
      ? requested
      : (write ? spec.scopes.write : spec.scopes.read);
    return {
      provider,
      clientId,
      scopes,
      port,
      redirectUri: `http://127.0.0.1:${port}${REDIRECT_PATH}`,
      helpUrl: spec.helpUrl,
      label: spec.label
    };
  }

  /** True when the user can start an authorization for this provider. */
  function configured(provider) {
    return Boolean(clientFor(provider));
  }

  /** Every provider's configuration state, for the "Add account" sheet. */
  function describe() {
    return Object.values(OAUTH_CLIENTS).map((spec) => {
      const provider = Object.keys(OAUTH_CLIENTS).find((key) => OAUTH_CLIENTS[key] === spec);
      const client = clientFor(provider);
      return {
        provider,
        label: spec.label,
        configured: Boolean(client),
        redirectUri: client ? client.redirectUri : `http://127.0.0.1:${DEFAULT_PORTS[provider]}${REDIRECT_PATH}`,
        envVar: spec.env,
        helpUrl: spec.helpUrl,
        writeScopes: spec.scopes.write
      };
    }).concat([{
      provider: PROVIDERS.ICLOUD,
      label: 'iCloud Drive',
      configured: process.platform === 'darwin',
      local: true,
      helpUrl: null
    }]);
  }

  /**
   * Persist a client id or a scope override. Client ids are public; this file
   * is written 0600 anyway because it sits beside the vault and there is no
   * reason for another account on the machine to read the setup.
   */
  async function setClient(provider, { clientId, scopes } = {}) {
    if (!OAUTH_CLIENTS[provider]) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, `${provider} does not use an OAuth client.`);
    }
    const clean = String(clientId || '').trim();
    if (!clean) throw new CloudError(ERROR_CODES.NOT_CONFIGURED, 'A client id is required.');
    if (!OAUTH_CLIENTS[provider].clientIdPattern.test(clean)) {
      throw new CloudError(ERROR_CODES.NOT_CONFIGURED, 'That does not look like the client id for this provider.');
    }
    clients[provider] = {
      clientId: clean,
      ...(Array.isArray(scopes) && scopes.length ? { scopes } : {})
    };
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ ...stored, clients, ports }, null, 2), { mode: 0o600 });
    await fsp.rename(tmp, file);
    stored.clients = clients;
    log('cloud: client configuration updated');
    return describe();
  }

  async function clearClient(provider) {
    delete clients[provider];
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ ...stored, clients, ports }, null, 2), { mode: 0o600 });
    await fsp.rename(tmp, file);
    stored.clients = clients;
    return describe();
  }

  return { clientFor, configured, describe, setClient, clearClient, file, redirectPath: REDIRECT_PATH };
}

module.exports = { createConfig, DEFAULT_PORTS, REDIRECT_PATH };
