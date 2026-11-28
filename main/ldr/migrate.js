/* ============================================================================
   LDR config migration.

   The `config` collection is the single source of truth for engine, egress,
   strategy and provider defaults. Its shape grew across three schema versions;

   this module walks it forward one step at a time. Every step is pure, additive
   and idempotent: it may fill in a missing default, never rewrite a value the
   user (or a newer build) already chose. Before a step changes config, the
   pre-change document is copied to `config.backup.v<target>`.

   Backups are diagnostic only — nothing on the startup path requires one to be
   readable. A truncated or hand-edited backup is replaced on the next real
   migration and is otherwise ignored, so it can never block the app opening.
   ========================================================================== */

'use strict';

const { EGRESS_SCOPES, DEFAULT_EGRESS, ENGINES, STRATEGIES } = require('./contracts');

const CONFIG_KEY = 'config';
const CURRENT_VERSION = 3;

/** Engines that need no operator-supplied credentials. */
const DEFAULT_ENGINES = ENGINES.filter((id) => !['google', 'elasticsearch', 'brave', 'tavily'].includes(id));
const DEFAULT_PROVIDERS = ['ollama', 'lmstudio', 'llamacpp', 'openai-compatible', 'anthropic-compatible'];
const DEFAULT_ENDPOINTS = {
  ollama: 'http://127.0.0.1:11434',
  lmstudio: 'http://127.0.0.1:1234/v1',
  llamacpp: 'http://127.0.0.1:8080/v1'
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

/** Key-order-independent comparison, for idempotence checks. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  const json = JSON.stringify(value);
  return json === undefined ? 'null' : json;
}

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function backupName(version) {
  return `${CONFIG_KEY}.backup.v${Number(version)}`;
}

/**
 * Ordered and append-only. `apply` receives a clone of the whole config and
 * returns the next config; it never sets `version` and never relies on being
 * called exactly once.
 */
const MIGRATIONS = [
  {
    from: 1,
    to: 2,
    description: 'engine defaults and egress scope',
    apply(config) {
      if (!isPlainObject(config.engines)) config.engines = {};
      const engines = config.engines;
      if (!Array.isArray(engines.enabled) || engines.enabled.length === 0) {
        engines.enabled = DEFAULT_ENGINES.slice();
      }
      if (!Array.isArray(engines.disabled)) engines.disabled = [];
      if (!positiveNumber(engines.defaultLimit)) engines.defaultLimit = 20;
      if (!positiveNumber(engines.timeoutMs)) engines.timeoutMs = 15000;
      if (typeof engines.metaSearch !== 'boolean') engines.metaSearch = true;
      if (!positiveNumber(engines.maxConcurrent)) engines.maxConcurrent = 4;

      if (!isPlainObject(config.egress)) config.egress = {};
      if (!EGRESS_SCOPES.includes(config.egress.scope)) config.egress.scope = DEFAULT_EGRESS;
      return config;
    }
  },
  {
    from: 2,
    to: 3,
    description: 'strategy defaults and provider defaults',
    apply(config) {
      if (!isPlainObject(config.strategy)) config.strategy = {};
      const strategy = config.strategy;
      if (!STRATEGIES.includes(strategy.default)) strategy.default = 'detailed-research';
      if (!positiveNumber(strategy.maxSteps)) strategy.maxSteps = 12;
      if (!positiveNumber(strategy.diminishingReturnsWindow)) strategy.diminishingReturnsWindow = 3;
      if (typeof strategy.includeSources !== 'boolean') strategy.includeSources = true;
      if (typeof strategy.stream !== 'boolean') strategy.stream = true;

      if (!isPlainObject(config.providers)) config.providers = {};
      const providers = config.providers;
      if (!DEFAULT_PROVIDERS.includes(providers.default)) providers.default = 'ollama';
      if (!isPlainObject(providers.endpoints)) providers.endpoints = {};
      for (const [id, endpoint] of Object.entries(DEFAULT_ENDPOINTS)) {
        if (!providers.endpoints[id]) providers.endpoints[id] = endpoint;
      }
      if (!positiveNumber(providers.timeoutMs)) providers.timeoutMs = 30000;
      if (typeof providers.fallbackToDeterministic !== 'boolean') providers.fallbackToDeterministic = true;
      return config;
    }
  }
];

/** Stored version, defaulting to the v1 baseline for absent/invalid config. */
function readVersion(config) {
  if (!isPlainObject(config)) return 1;
  const parsed = Number.parseInt(config.version, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * @param {object} options
 * @param {object} options.store  a collection store with read()/write()
 * @param {function} [options.log]
 */
function createMigrator({ store, log = () => {} } = {}) {
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function') {
    throw new Error('createMigrator needs a store with read() and write()');
  }

  function loadConfig() {
    const raw = store.read(CONFIG_KEY, null);
    return isPlainObject(raw) ? clone(raw) : {};
  }

  function currentVersion() {
    return readVersion(loadConfig());
  }

  /**
   * Read a backup for diagnostics or collision checks. Corrupt content is
   * indistinguishable from a missing backup here and is never fatal.
   */
  function readBackup(version) {
    const raw = store.read(backupName(version), null);
    return isPlainObject(raw) ? raw : null;
  }

  /** Walk config forward. Returns a report; it never throws on bad stored data. */
  function migrate() {
    const config = loadConfig();
    const from = readVersion(config);
    const report = { from, to: from, applied: [], backups: [], warnings: [] };
    let working = config;

    if (from > CURRENT_VERSION) {
      report.warnings.push(
        `config schema ${from} is newer than this build (${CURRENT_VERSION}); leaving it untouched`
      );
      return report;
    }

    const pending = MIGRATIONS.filter((step) => step.to > from).sort((a, b) => a.to - b.to);
    for (const step of pending) {
      let next;
      try {
        next = step.apply(clone(working));
      } catch (error) {
        report.warnings.push(`v${step.to}: transform failed: ${error && error.message ? error.message : String(error)}`);
        break;
      }
      if (!isPlainObject(next)) {
        report.warnings.push(`v${step.to}: transform produced an invalid config`);
        break;
      }
      next.version = step.to;
      if (canonical(next) === canonical(working)) {
        working = next;
        continue;
      }

      // Snapshot the pre-change document. A corrupt existing backup is treated
      // as absent, so startup continues and a usable backup is written.
      const key = backupName(step.to);
      if (!readBackup(step.to)) {
        try {
          store.write(key, clone(working));
          report.backups.push(key);
        } catch (error) {
          report.warnings.push(`v${step.to}: backup write failed: ${error && error.message ? error.message : String(error)}`);
        }
      }

      try {
        store.write(CONFIG_KEY, next);
      } catch (error) {
        report.warnings.push(`v${step.to}: config write failed: ${error && error.message ? error.message : String(error)}`);
        break;
      }
      working = next;
      report.applied.push(step.to);
      log(`ldr: migrated config v${step.from} → v${step.to} (${step.description})`);
    }

    report.to = readVersion(working);
    return report;
  }

  return { currentVersion, migrate, readBackup };
}

module.exports = {
  CURRENT_VERSION,
  CONFIG_KEY,
  MIGRATIONS,
  createMigrator,
  backupName,
  readVersion,
  DEFAULT_ENGINES,
  DEFAULT_PROVIDERS,
  DEFAULT_ENDPOINTS
};
