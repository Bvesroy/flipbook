/* ============================================================================
   Unified connector registry.

   Aggregates the existing read-only main/research/sources connectors (via
   adapter.js) with the new discovery-unified connectors. Search is a stream of
   INTERFACE.md §3 events: a fast source emits its results before a slow source
   finishes; one failure is reported and the rest of the fan-out continues.
   ========================================================================== */

'use strict';

const S = require('./support');
const { createExistingConnectors } = require('./adapter');
const { availabilityNoteFor } = require('./availability');

const ConnectorError = S.ConnectorError;

/** New connector factories, loaded lazily so a missing file degrades honestly. */
const NEW_FACTORIES = [
  ['googlebooks', 'createGoogleBooksConnector'],
  ['wikisource', 'createWikisourceConnector'],
  ['wikidata', 'createWikidataConnector'],
  ['wikimedia-commons', 'createWikimediaCommonsConnector'],
  ['github', 'createGithubConnector'],
  ['nasa-ntrs', 'createNasaNtrsConnector'],
  ['hathitrust', 'createHathiTrustConnector'],
  ['annas-legal', 'createAnnasLegalConnector'],
  ['wikipedia', 'createWikipediaConnector'],
  ['searxng', 'createSearxngConnector'],
  ['wikinews', 'createWikinewsConnector'],
  ['wayback', 'createWaybackConnector'],
  ['annas-openlib', 'createAnnasOpenlibConnector']
];

function loadNewConnectors(config) {
  const out = [];
  for (const [file, factoryName] of NEW_FACTORIES) {
    try {
      const mod = require(`./sources/${file}`); // eslint-disable-line global-require
      if (typeof mod[factoryName] === 'function') out.push(mod[factoryName]({ config }));
    } catch (err) {
      if (config.onLoadError) config.onLoadError({ id: file, error: err && err.message ? err.message : String(err) });
    }
  }
  return out;
}

function normalizeConnectors(connectors) {
  if (!connectors) return [];
  if (Array.isArray(connectors)) return connectors.filter(Boolean);
  if (typeof connectors === 'object') {
    return Object.keys(connectors).map((id) => {
      const value = connectors[id];
      return value && value.id ? value : Object.assign({}, value, { id });
    });
  }
  return [];
}

function isAborted(signal) {
  return Boolean(signal && signal.aborted);
}

function errorEvent(error) {
  if (!error) return 'unknown error';
  return error instanceof Error ? error.message : String(error);
}

function statusForError(err, connector, ctx) {
  if (isAborted(ctx && ctx.signal) || (err && err.code === 'ABORTED')) return 'cancelled';
  if (err && err.code === 'UNAUTHORIZED') return 'unavailable';
  if (err && err.status === 'unavailable') return 'unavailable';
  return 'failed';
}

/**
 * @param {{existingRegistry?:object, connectors?:Array|object, config?:object}} options
 */
function createConnectorRegistry(options = {}) {
  const config = Object.assign({
    includeExisting: true,
    includeNew: true,
    preferNewConnectors: false,
    aliasSuffix: '-unified',
    concurrency: 4,
    enabled: {},
    disabledSources: [],
    enabledSources: []
  }, options.config || {});
  config.enabled = Object.assign({}, config.enabled);
  const overrides = Object.assign({}, config, { enabled: config.enabled });

  const existing = config.includeExisting
    ? createExistingConnectors({ existingRegistry: options.existingRegistry, config: overrides })
    : [];
  let added = normalizeConnectors(options.connectors);
  if (config.includeNew) {
    const defaults = loadNewConnectors(overrides);
    const ids = new Set(added.map((c) => c && c.id));
    added = added.concat(defaults.filter((c) => c && !ids.has(c.id)));
  }

  const byId = new Map();
  for (const connector of existing) if (connector && connector.id) byId.set(connector.id, connector);
  for (const connector of added) {
    if (!connector || !connector.id) continue;
    let target = connector;
    if (byId.has(connector.id)) {
      if (!config.preferNewConnectors) {
        const alias = `${connector.id}${config.aliasSuffix}`;
        target = Object.assign({}, connector, {
          id: alias,
          name: `${connector.name || connector.id} (direct)`,
          aliasOf: connector.id,
          availabilityNote: `${connector.availabilityNote || ''} ${availabilityNoteFor(alias)}`.trim(),
          sourceType: 'new'
        });
      } else {
        byId.delete(connector.id);
      }
    } else {
      target = Object.assign({}, connector, { sourceType: connector.sourceType || 'new' });
    }
    if (target && target.id) byId.set(target.id, target);
  }

  function descriptor(connector) {
    if (!connector) return null;
    const enabled = isEnabled(connector);
    return {
      id: connector.id,
      name: connector.name || connector.id,
      category: connector.category || 'additional',
      capabilities: Array.isArray(connector.capabilities) ? connector.capabilities.slice() : [],
      requiresAuth: Boolean(connector.requiresAuth),
      enabled,
      availabilityNote: connector.availabilityNote || availabilityNoteFor(connector.id),
      enabledByDefault: connector.enabledByDefault !== false,
      sourceType: connector.sourceType || 'new',
      aliasOf: connector.aliasOf || null,
      rateLimit: Object.assign({ requests: 1, perMs: 1000 }, connector.rateLimit || {}),
      timeoutMs: Number(connector.timeoutMs) || 8000
    };
  }

  function isEnabled(connector, ctx) {
    if (!connector) return false;
    const merged = Object.assign({}, overrides.enabled, (ctx && ctx.config && ctx.config.enabled) || {});
    if (Object.prototype.hasOwnProperty.call(merged, connector.id)) return Boolean(merged[connector.id]);
    const settings = Object.assign({}, config, (ctx && ctx.settings) || {}, (ctx && ctx.config) || {});
    const disabled = Array.isArray(settings.disabledSources) ? settings.disabledSources : config.disabledSources || [];
    if (disabled.indexOf(connector.id) !== -1) return false;
    const whitelist = Array.isArray(settings.enabledSources) ? settings.enabledSources : config.enabledSources || [];
    if (whitelist.length && whitelist.indexOf(connector.id) === -1) return false;
    if (typeof connector.isEnabled === 'function') {
      try { return Boolean(connector.isEnabled(settings, ctx && ctx.secrets, { enabled: merged }, ctx)); } catch (_) { return false; }
    }
    if (connector.enabledByDefault === false) return false;
    if (connector.requiresAuth && !S.envValue(connector.authEnv, ctx)) return false;
    return true;
  }

  function list() {
    return Array.from(byId.values()).map(descriptor);
  }

  function get(id) {
    return byId.get(String(id)) || null;
  }

  function enable(id, on) {
    const connector = get(id);
    if (!connector) return null;
    config.enabled[connector.id] = Boolean(on);
    overrides.enabled = config.enabled;
    return descriptor(connector);
  }

  function selected(query, ctx) {
    const requested = query && Array.isArray(query.sources) ? query.sources.filter(Boolean) : [];
    const all = Array.from(byId.values());
    if (requested.length) return all.filter((c) => requested.indexOf(c.id) !== -1);
    return all.filter((c) => isEnabled(c, ctx));
  }

  /**
   * Progressive fan-out. Each worker emits directly into the event queue, so
   * results are yielded as soon as a source answers instead of after the slowest.
   */
  async function* search(query, ctx) {
    const startedAt = Date.now();
    const external = ctx && ctx.signal;
    const internal = new AbortController();
    const onExternalAbort = () => internal.abort(external.reason);
    if (external) {
      if (external.aborted) internal.abort(external.reason);
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }
    const searchCtx = Object.assign({}, ctx || {}, { signal: internal.signal });
    const queue = [];
    const waiters = [];
    let finished = 0;
    let partial = false;
    let total = 0;
    const seen = new Set();
    let duplicates = 0;

    function emit(event) {
      if (waiters.length) waiters.shift()(event);
      else queue.push(event);
    }
    function next() {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve) => waiters.push(resolve));
    }
    function status(source, statusValue, fields) {
      emit(Object.assign({ type: 'status', source, status: statusValue }, fields || {}));
    }

    const targets = selected(query, searchCtx);
    const limit = Math.max(1, Number((ctx && ctx.concurrency) || config.concurrency) || 4);
    let cursor = 0;

    async function runOne(connector) {
      const id = connector.id;
      if (isAborted(internal.signal)) {
        partial = true;
        status(id, 'cancelled');
        return;
      }
      if (!isEnabled(connector, searchCtx)) {
        status(id, 'unavailable', { availabilityNote: connector.availabilityNote || availabilityNoteFor(id) });
        partial = true;
        return;
      }
      const t0 = Date.now();
      status(id, 'searching');
      const call = async () => {
        let count = 0;
        const child = Object.assign({}, searchCtx, {
          timeoutMs: Number((ctx && ctx.timeoutMs) || connector.timeoutMs) || 8000,
          connectorId: id
        });
        for await (const batch of connector.search(query, child)) {
          if (!Array.isArray(batch)) throw new ConnectorError('connector yielded a non-array batch', 'INVALID_RESPONSE');
          const documents = [];
          for (const doc of batch) {
            if (!doc || typeof doc !== 'object') continue;
            const key = doc.fingerprint || doc.id;
            if (seen.has(key)) { duplicates += 1; continue; }
            seen.add(key);
            documents.push(doc);
          }
          total += documents.length;
          if (documents.length) emit({ type: 'results', source: id, documents });
          count += documents.length;
        }
        return count;
      };
      try {
        let count;
        const breaker = ctx && ctx.circuitBreaker;
        if (breaker && typeof breaker.call === 'function') count = await breaker.call(id, call);
        else count = await call();
        status(id, 'complete', { count, ms: Date.now() - t0 });
      } catch (err) {
        partial = true;
        const state = statusForError(err, connector, searchCtx);
        const fields = { ms: Date.now() - t0, error: errorEvent(err) };
        if (err && err.code) fields.code = err.code;
        if (state === 'unavailable') fields.availabilityNote = connector.availabilityNote || availabilityNoteFor(id);
        status(id, state, fields);
      }
    }

    const runners = Array.from({ length: Math.min(limit, Math.max(1, targets.length)) }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= targets.length) return;
        try { await runOne(targets[index]); } catch (err) {
          partial = true;
          status(targets[index].id, 'failed', { error: errorEvent(err) });
        }
      }
    }).map((p) => p.then(() => { finished += 1; if (finished === runners.length) emit(null); }));

    try {
      while (finished < runners.length || queue.length) {
        const event = await next();
        if (event) yield event;
      }
      if (duplicates > 0) emit({ type: 'dedupe', removed: duplicates });
      while (queue.length) yield queue.shift();
      yield { type: 'done', total, elapsedMs: Date.now() - startedAt, partial };
    } finally {
      internal.abort();
      if (external) external.removeEventListener('abort', onExternalAbort);
    }
  }

  async function health(ctx) {
    const results = [];
    for (const connector of byId.values()) {
      const enabled = isEnabled(connector, ctx);
      let item = { id: connector.id, name: connector.name || connector.id, enabled, requiresAuth: Boolean(connector.requiresAuth), availabilityNote: connector.availabilityNote || availabilityNoteFor(connector.id) };
      try {
        const res = await connector.health(Object.assign({}, ctx || {}, { timeoutMs: Number((ctx && ctx.timeoutMs) || connector.timeoutMs) || 8000, connectorId: connector.id }));
        item = Object.assign(item, res && typeof res === 'object' ? res : { ok: Boolean(res), detail: String(res) });
        item.ok = Boolean(item.ok);
      } catch (err) {
        item.ok = false;
        item.status = 'failed';
        item.detail = errorEvent(err);
      }
      results.push(item);
    }
    return { ok: results.every((r) => r.ok), count: results.length, sources: results, failed: results.filter((r) => !r.ok) };
  }

  return { list, get, enable, search, health };
}

module.exports = { createConnectorRegistry };
