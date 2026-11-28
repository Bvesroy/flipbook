/* ============================================================================
   Local Deep Research bridge — egress guard.

   A best-effort policy rail over the egress scope persisted in the `egress`
   collection. All vocabulary and the base resolver come from contracts.js;
   this module adds the per-call authorisation decisions and never throws
   across the bridge. It is a guard rail, not an air gap.
   ========================================================================== */
'use strict';

const contracts = require('./contracts');

const COLLECTION = 'egress';
const UNPROTECTED_ENV = 'LDR_ALLOW_UNPROTECTED_EGRESS';

const LOCAL_ENGINES = new Set(['local-docs']);
const WEB_ENGINES = new Set(contracts.ENGINES.filter((id) => !LOCAL_ENGINES.has(id)));

const LABELS = Object.freeze({
  private: 'Private',
  strict: 'Strict',
  adaptive: 'Adaptive',
  public: 'Public',
  unprotected: 'Unprotected'
});

const DESCRIPTIONS = Object.freeze({
  private: 'Local engines and local inference only; no public result fetches.',
  strict: 'One primary engine, local inference only, no public result fetches.',
  adaptive: 'Follows the selected engine: local engines stay private, web engines use public egress.',
  public: 'Configured web engines and cloud inference are allowed; result URLs are validated.',
  unprotected: `All destinations permitted, but only when ${UNPROTECTED_ENV}=1 is set.`
});

const LOCAL_INFERENCE = new Set(['local', 'ollama', 'lmstudio', 'llamacpp', 'none']);
const CLOUD_INFERENCE = new Set(['cloud', 'remote', 'openai', 'anthropic', 'openai-compatible', 'anthropic-compatible']);

function normalizeScope(raw) {
  return contracts.EGRESS_SCOPES.includes(raw) ? raw : contracts.DEFAULT_EGRESS;
}

/** Engine kind: trust an explicit local kind unless the id is a known web engine. */
function classifyEngine(engine, engineKind) {
  if (engine && LOCAL_ENGINES.has(engine)) return 'local';
  if (engine && WEB_ENGINES.has(engine)) return 'web';
  return engineKind === 'local' ? 'local' : 'web';
}

/** 'none' | 'local' | 'cloud'. Unknown providers are treated as cloud (fail-safe). */
function classifyInference(raw) {
  if (raw == null || raw === '') return 'none';
  const value = String(raw).trim().toLowerCase();
  if (LOCAL_INFERENCE.has(value)) return 'local';
  if (CLOUD_INFERENCE.has(value)) return 'cloud';
  if (/ollama|lmstudio|llama|local/i.test(value)) return 'local';
  return 'cloud';
}

/** Reject non-http(s), credentialed and loopback/private destinations twice. */
function validatePublicUrl(raw) {
  const normalized = contracts.assertPublicUrl(raw);
  let host = '';
  try {
    host = new URL(normalized).hostname;
  } catch (_) {
    throw Object.assign(new Error('That is not a URL.'), { code: contracts.CODES.invalid });
  }
  if (contracts.isPrivateHost(host)) {
    throw Object.assign(new Error('That link points at a local or private address.'), { code: contracts.CODES.blocked });
  }
  return normalized;
}

function makeGet(store) {
  return function get() {
    try {
      if (!store || typeof store.read !== 'function') return contracts.DEFAULT_EGRESS;
      const raw = store.read(COLLECTION, contracts.DEFAULT_EGRESS);
      const candidate = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.scope : raw;
      return normalizeScope(candidate);
    } catch (_) {
      return contracts.DEFAULT_EGRESS;
    }
  };
}

function makeSet(store) {
  return function set(scope) {
    const value = normalizeScope(scope);
    if (store && typeof store.write === 'function') {
      store.write(COLLECTION, value);
    }
    return value;
  };
}

function makeAuthorize(store) {
  const get = makeGet(store);

  return function authorize(params) {
    let descriptor = null;
    try {
      const p = params && typeof params === 'object' ? params : {};
      const rawEngines = Array.isArray(p.engines)
        ? p.engines
        : Array.isArray(p.engine)
          ? p.engine
          : (typeof p.engine === 'string' && p.engine ? [p.engine] : []);
      const engines = rawEngines.filter((item) => typeof item === 'string' && item);
      const engine = engines[0] || undefined;
      const kind = classifyEngine(engine, p.engineKind);
      const scope = get();

      descriptor = contracts.resolveEgress(scope, engine, kind);
      const effective = descriptor.effective;
      const deny = (reason) => ({ allowed: false, reason, descriptor, scope, code: contracts.CODES.blocked });

      // `unprotected` is opt-in per process, never persisted as a capability.
      if (effective === 'unprotected') {
        if (process.env[UNPROTECTED_ENV] !== '1') {
          return deny(`Unprotected egress is disabled. Set ${UNPROTECTED_ENV}=1 to enable it.`);
        }
        if (p.url != null && p.url !== '') {
          try {
            validatePublicUrl(p.url);
          } catch (err) {
            return deny(`Blocked result URL: ${err.message}`);
          }
        }
        return {
          allowed: true,
          reason: 'Unprotected egress is enabled for this process.',
          descriptor,
          scope,
          code: undefined
        };
      }

      // `strict` allows exactly one primary engine (never the meta aggregator).
      if (effective === 'strict' && (engines.length > 1 || engines.includes('meta'))) {
        return deny('Strict egress permits a single primary engine only.');
      }

      // `private` (and adaptive with a local engine) permits local engines only.
      if (effective === 'private' && engines.length > 0 && kind !== 'local') {
        return deny('Private egress permits local engines only.');
      }

      const inference = classifyInference(p.inference);
      if ((effective === 'private' || effective === 'strict') && inference === 'cloud') {
        return deny(
          `${effective === 'strict' ? 'Strict' : 'Private'} egress does not allow cloud inference.`
        );
      }

      if (p.url != null && p.url !== '') {
        if (effective === 'private' || effective === 'strict') {
          return deny(
            `${effective === 'strict' ? 'Strict' : 'Private'} egress does not allow public result fetches.`
          );
        }
        try {
          validatePublicUrl(p.url);
        } catch (err) {
          return deny(`Blocked result URL: ${err.message}`);
        }
      }

      return {
        allowed: true,
        reason: `Allowed under ${scope} egress (effective: ${effective}).`,
        descriptor,
        scope,
        code: undefined
      };
    } catch (err) {
      if (!descriptor) {
        try {
          descriptor = contracts.resolveEgress(contracts.DEFAULT_EGRESS);
        } catch (_) {
          descriptor = null;
        }
      }
      return {
        allowed: false,
        reason: `Egress authorisation failed: ${(err && err.message) || String(err)}`,
        descriptor,
        code: contracts.CODES.blocked
      };
    }
  };
}

function createEgressGuard(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  return {
    get: makeGet(store),
    set: makeSet(store),
    authorize: makeAuthorize(store)
  };
}

/** Static scope metadata for the settings UI. */
function describeScopes() {
  return contracts.EGRESS_SCOPES.map((scope) => ({
    scope,
    label: LABELS[scope] || scope,
    description: DESCRIPTIONS[scope] || '',
    requiresOptIn: scope === 'unprotected',
    optInEnabled: scope === 'unprotected' ? process.env[UNPROTECTED_ENV] === '1' : undefined,
    descriptor: contracts.resolveEgress(scope)
  }));
}

module.exports = { createEgressGuard, describeScopes };
