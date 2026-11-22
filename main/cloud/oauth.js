/* ============================================================================
   Cloud Explorer: OAuth 2.0 authorization code flow with PKCE.

   Desktop OAuth has four ways to go wrong, and this module is shaped around
   them:

   1. **The redirect is intercepted.** The app opens the system browser, the
      provider redirects to `http://127.0.0.1:<port>/oauth/callback`, and this
      module's server answers exactly one request and then closes. Nothing is
      accepted from a page that is not that redirect.

   2. **The code is replayed or forged.** Every start generates a fresh
      `state` and a fresh PKCE `code_verifier`; the callback must carry the
      state that this process issued, compared in constant time, or the attempt
      is refused and the browser is told so. The verifier never leaves this
      module until the token exchange.

   3. **A token is written down.** The exchange result goes straight to the
      vault; this module never logs it, never returns it to a caller above
      `CloudService`, and never puts it in an error.

   4. **The flow hangs forever.** A five-minute deadline, a cancel() that a
      disconnect can trigger, and a single in-flight attempt per provider: two
      clicks on "Connect" cannot start two servers or burn two codes.

   The token endpoints and authorization URLs live on the provider adapters
   (`adapter.oauth`), because they are the provider's business. This module
   only knows the protocol.
   ========================================================================== */

const http = require('node:http');
const crypto = require('node:crypto');
const { CloudError } = require('./errors');
const { ERROR_CODES } = require('./constants');

const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const REFRESH_SKEW_MS = 90 * 1000;

/** base64url without padding, per RFC 7636. */
function base64url(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** A PKCE verifier: 32 random bytes, 43 characters in base64url. */
function createVerifier() {
  return base64url(crypto.randomBytes(32));
}

function challengeFor(verifier) {
  return base64url(crypto.createHash('sha256').update(verifier).digest());
}

function createState() {
  return base64url(crypto.randomBytes(24));
}

/** Constant-time comparison of two short ASCII strings. */
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** HTML page shown in the browser at the end of the flow. Deliberately plain. */
function resultPage({ ok, title, detail }) {
  const color = ok ? '#1a7f37' : '#b42318';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${ok ? 'Connected' : 'Not connected'} — Flipbook</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
         margin: 0; display: grid; place-items: center; min-height: 100vh;
         background: Canvas; color: CanvasText; }
  main { max-width: 34rem; padding: 2.5rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .5rem; color: ${color}; }
  p { margin: 0 0 1rem; color: color-mix(in srgb, CanvasText 72%, Canvas); }
  .hint { font-size: .85rem; }
</style></head>
<body><main>
  <h1>${title}</h1>
  <p>${detail}</p>
  <p class="hint">You can close this tab and return to Flipbook.</p>
</main></body></html>`;
}

/**
 * @param {object} options
 * @param {object} options.transport createTransport()
 * @param {object} options.config createConfig()
 * @param {object} options.vault CredentialVault
 * @param {Function} options.openExternal (url) => Promise
 * @param {Function} [options.log]
 */
function createOAuthManager(options = {}) {
  const { transport, config, vault, openExternal } = options;
  const log = typeof options.log === 'function' ? options.log : () => {};
  if (!transport || !config || !vault || typeof openExternal !== 'function') {
    throw new CloudError(ERROR_CODES.INTERNAL, 'The OAuth manager is missing a dependency.');
  }

  /** provider -> { cancel, promise } so two starts cannot race. */
  const inflight = new Map();
  /** accountId -> Promise, so ten concurrent 401s cause one refresh. */
  const refreshes = new Map();

  function exchangeBody({ code, verifier, client, redirectUri }) {
    const body = new URLSearchParams();
    body.set('grant_type', 'authorization_code');
    body.set('code', code);
    body.set('client_id', client.clientId);
    body.set('redirect_uri', redirectUri);
    body.set('code_verifier', verifier);
    return body;
  }

  /**
   * Run one authorization. Resolves with the token bundle (main process only).
   *
   * @param {object} adapter provider adapter with `.oauth` and `.id`
   * @param {object} [options]
   * @param {boolean} [options.write] request write scopes
   * @param {AbortSignal} [options.signal]
   */
  async function authorize(adapter, request = {}) {
    const provider = adapter.id;
    if (inflight.has(provider)) {
      throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'An authorization for this provider is already open in your browser.');
    }
    const client = config.clientFor(provider, { write: Boolean(request.write) });
    if (!client) {
      throw new CloudError(
        ERROR_CODES.NOT_CONFIGURED,
        `${adapter.oauth.label} needs a client id before Flipbook can connect.`,
        { provider, details: { envVar: adapter.oauth.envVar, helpUrl: client && client.helpUrl } }
      );
    }

    const verifier = createVerifier();
    const state = createState();
    const server = http.createServer();

    const attempt = new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;

      const finish = (err, tokens) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        inflight.delete(provider);
        try {
          server.close();
        } catch (_) {}
        if (err) reject(err);
        else resolve(tokens);
      };

      const cancelWith = (code, message) => finish(new CloudError(code, message, { provider }));

      server.on('request', (req, res) => {
        let url;
        try {
          url = new URL(req.url, `http://127.0.0.1:${client.port}`);
        } catch (_) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Bad request');
          return;
        }
        if (url.pathname !== '/oauth/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not found');
          return;
        }
        const error = url.searchParams.get('error');
        const returnedState = url.searchParams.get('state');
        if (!safeEqual(returnedState, state)) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(resultPage({
            ok: false,
            title: 'Authorization was not completed',
            detail: 'Flipbook refused a callback that did not match the request it started.'
          }));
          cancelWith(ERROR_CODES.AUTH_STATE_MISMATCH, 'The authorization callback did not match this request.');
          return;
        }
        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(resultPage({
            ok: false,
            title: 'Access was not granted',
            detail: url.searchParams.get('error_description') || `The provider reported: ${error}`
          }));
          cancelWith(ERROR_CODES.AUTH_DENIED, url.searchParams.get('error_description') || `The provider denied access (${error}).`);
          return;
        }
        const code = url.searchParams.get('code');
        if (!code) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(resultPage({ ok: false, title: 'No authorization code', detail: 'The provider did not send a code.' }));
          cancelWith(ERROR_CODES.AUTH_DENIED, 'The provider did not send an authorization code.');
          return;
        }

        // Answer the browser before the exchange so the user is not staring at
        // a spinner while a network request finishes.
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(resultPage({
          ok: true,
          title: 'Connected',
          detail: `${adapter.label} is now connected to Flipbook.`
        }));

        exchangeCode(adapter, client, code, verifier).then(
          (tokens) => finish(null, tokens),
          (err) => finish(err)
        );
      });

      server.on('error', (err) => {
        if (err && err.code === 'EADDRINUSE') {
          finish(new CloudError(
            ERROR_CODES.INTERNAL,
            `Port ${client.port} is already in use, so the browser cannot hand the authorization back to Flipbook.`,
            { provider, details: { port: client.port } }
          ));
          return;
        }
        finish(CloudError.from(err));
      });

      server.listen(client.port, '127.0.0.1', () => {
        const authorizeUrl = new URL(adapter.oauth.authorizeUrl);
        for (const [key, value] of Object.entries(adapter.oauth.authorizeParams || {})) {
          if (value != null) authorizeUrl.searchParams.set(key, String(value));
        }
        authorizeUrl.searchParams.set('client_id', client.clientId);
        authorizeUrl.searchParams.set('response_type', 'code');
        authorizeUrl.searchParams.set('redirect_uri', client.redirectUri);
        authorizeUrl.searchParams.set('scope', client.scopes.join(' '));
        authorizeUrl.searchParams.set('state', state);
        authorizeUrl.searchParams.set('code_challenge', challengeFor(verifier));
        authorizeUrl.searchParams.set('code_challenge_method', 'S256');
        if (adapter.oauth.responseMode) authorizeUrl.searchParams.set('response_mode', adapter.oauth.responseMode);

        // The URL contains the state and the challenge but no secret; the log
        // still records only the host so a support bundle cannot replay it.
        log(`cloud: opening ${adapter.oauth.authorizeUrl} for ${provider}`);
        Promise.resolve(openExternal(authorizeUrl.toString())).catch((err) => {
          cancelWith(ERROR_CODES.AUTH_REQUIRED, `The browser could not be opened: ${err && err.message}`);
        });
      });

      timer = setTimeout(() => {
        cancelWith(ERROR_CODES.AUTH_REQUIRED, 'The authorization took too long and was cancelled.');
      }, AUTH_TIMEOUT_MS);

      if (request.signal) {
        if (request.signal.aborted) cancelWith(ERROR_CODES.CANCELLED, 'The authorization was cancelled.');
        else request.signal.addEventListener('abort', () => cancelWith(ERROR_CODES.CANCELLED, 'The authorization was cancelled.'), { once: true });
      }
    });

    inflight.set(provider, {
      cancel: () => {
        try {
          server.close();
        } catch (_) {}
      }
    });
    return attempt;
  }

  /** Exchange an authorization code for tokens. Never logs the response. */
  async function exchangeCode(adapter, client, code, verifier) {
    const body = exchangeBody({ code, verifier, client, redirectUri: client.redirectUri });
    // Dropbox requires no client_secret for PKCE; Google and Microsoft tolerate
    // its absence for public clients. Sending an empty one is not the same as
    // omitting it, so it is omitted.
    const response = await transport.request(adapter.oauth.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      provider: adapter.id,
      idempotent: false,
      parse: 'json',
      timeoutMs: 30000
    });
    return normalizeTokens(response.json, adapter);
  }

  /** Map provider token JSON onto the vault's bundle shape. */
  function normalizeTokens(json, adapter) {
    if (!json || typeof json.access_token !== 'string') {
      throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'The provider did not return an access token.', { provider: adapter.id });
    }
    const expiresIn = Number(json.expires_in);
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token || null,
      tokenType: json.token_type || 'Bearer',
      scope: json.scope || '',
      // 0 means "the provider did not say", which is different from "expired".
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : 0,
      providerAccountId: json.account_id || json.user_id || null
    };
  }

  /**
   * Refresh one account's access token. Single-flight per account.
   *
   * @param {object} adapter
   * @param {string|number} accountId
   * @param {object} [options]
   * @param {boolean} [options.force] refresh even when the token looks valid
   */
  async function accessToken(adapter, accountId, opts = {}) {
    const key = `${adapter.id}:${accountId}`;
    if (refreshes.has(key)) return refreshes.get(key);
    const promise = (async () => {
      const tokens = await vault.get(accountId);
      if (!tokens || !tokens.accessToken) {
        throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'This account needs to be reconnected.', { provider: adapter.id });
      }
      const looksValid = tokens.expiresAt === 0 || tokens.expiresAt - REFRESH_SKEW_MS > Date.now();
      if (looksValid && !opts.force) return tokens.accessToken;
      if (!tokens.refreshToken) {
        throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'This account needs to be reconnected.', { provider: adapter.id });
      }
      if (!adapter.oauth || !adapter.oauth.tokenUrl) {
        throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'This account cannot refresh its access.', { provider: adapter.id });
      }
      const client = config.clientFor(adapter.id, { write: Boolean(opts.write) });
      if (!client) {
        throw new CloudError(ERROR_CODES.NOT_CONFIGURED, 'The client id for this provider is missing.', { provider: adapter.id });
      }
      const body = new URLSearchParams();
      body.set('grant_type', 'refresh_token');
      body.set('refresh_token', tokens.refreshToken);
      body.set('client_id', client.clientId);
      let json;
      try {
        const response = await transport.request(adapter.oauth.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: body.toString(),
          provider: adapter.id,
          idempotent: false,
          parse: 'json',
          timeoutMs: 30000
        });
        json = response.json;
      } catch (err) {
        if (err && err.code === ERROR_CODES.AUTH_REQUIRED) {
          throw new CloudError(ERROR_CODES.TOKEN_REFRESH_FAILED, 'The account was disconnected at the provider.', {
            provider: adapter.id, status: err.status
          });
        }
        throw err;
      }
      const next = normalizeTokens({ ...json, refresh_token: (json && json.refresh_token) || tokens.refreshToken }, adapter);
      await vault.refresh(accountId, next);
      log(`cloud: refreshed access for ${adapter.id} account ${accountId}`);
      return next.accessToken;
    })();
    refreshes.set(key, promise);
    try {
      return await promise;
    } finally {
      refreshes.delete(key);
    }
  }

  /** Cancel an in-flight authorization for a provider, if any. */
  function cancel(provider) {
    const entry = inflight.get(provider);
    if (!entry) return false;
    entry.cancel();
    inflight.delete(provider);
    return true;
  }

  /** True when a browser flow is open for this provider. */
  function pending(provider) {
    return inflight.has(provider);
  }

  return { authorize, accessToken, cancel, pending, exchangeCode, createVerifier, challengeFor };
}

module.exports = {
  createOAuthManager,
  createVerifier,
  challengeFor,
  createState,
  safeEqual,
  AUTH_TIMEOUT_MS,
  REFRESH_SKEW_MS
};
