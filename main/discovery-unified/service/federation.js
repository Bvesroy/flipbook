'use strict';

/**
 * Federated search service (INTERFACE.md §2, §3, §10):
 *   createFederatedSearch({contracts,runtime,query,ranking,registry,localSearch,
 *                          telemetry,config})
 *     -> { search(query,ctx) -> AsyncIterable<SearchEvent>, cancel(searchId),
 *          status() }
 *
 * Query parse/expand -> concurrent fan-out (external registry + local library)
 * -> contract normalization -> fingerprint dedupe -> hybrid rank -> progressive
 * events. One failing source never breaks the others: each source reports its
 * own status and `done.partial` tells the caller which run was incomplete.
 *
 * Events are pushed into a small async queue by the producer and yielded by the
 * generator as they arrive; the first `results` never waits for slow sources.
 * CommonJS, zero dependencies, no Electron, all side effects injected.
 */

const END = Symbol('federation.end');

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function finite(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}
function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error.message === 'string') return error.message;
  return String(error == null ? 'unknown error' : error);
}
function isAbort(error, signal) {
  return Boolean(signal && signal.aborted) || Boolean(error && error.name === 'AbortError');
}

/** Single-consumer async queue: pushes never wait, the generator wakes on demand. */
function createQueue() {
  const pending = [];
  let wake = null;
  return {
    push(value) {
      pending.push(value);
      if (wake) { const resolve = wake; wake = null; resolve(); }
    },
    take() {
      if (pending.length > 0) return Promise.resolve(pending.shift());
      return new Promise((resolve) => { wake = resolve; });
    }
  };
}

/**
 * Collect documents from arrays, promises, sync/async iterables, event streams
 * and single objects. Legacy `results` events are unwrapped to their documents.
 */
async function collectDocuments(source, fallbackSource) {
  const out = [];
  let value = source;
  if (value && typeof value.then === 'function') value = await value;
  if (Array.isArray(value)) {
    for (const item of value) out.push(item);
    return out;
  }
  if (isObject(value) && Array.isArray(value.documents)) {
    for (const item of value.documents) out.push(item);
    return out;
  }
  if (value && typeof value[Symbol.asyncIterator] === 'function') {
    for await (const item of value) {
      if (isObject(item) && Array.isArray(item.documents)) out.push.apply(out, item.documents);
      else if (!isObject(item) || !item.type) out.push(item);
    }
    return out;
  }
  if (value && typeof value[Symbol.iterator] === 'function' && typeof value !== 'string') {
    for (const item of value) out.push(item);
    return out;
  }
  if (isObject(value)) out.push(value);
  return out;
}

function createFederatedSearch(dependencies) {
  const deps = isObject(dependencies) ? dependencies : {};
  const contracts = deps.contracts || {};
  const queryModule = deps.query || {};
  const ranking = deps.ranking || {};
  const registry = deps.registry || {};
  const localSearch = typeof deps.localSearch === 'function' ? deps.localSearch : null;
  const telemetry = deps.telemetry || {};
  const config = isObject(deps.config) ? deps.config : {};
  const runtime = isObject(deps.runtime) ? deps.runtime : {};

  const active = new Map();
  let sequence = 0;
  let completedCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;

  /** Contract-built event when available; complete fallback otherwise. */
  function makeEvent(type, fields) {
    try {
      if (typeof contracts.makeSearchEvent === 'function') return contracts.makeSearchEvent(type, fields);
    } catch (_) { /* fall through to the local, contract-shaped fallback */ }
    const f = isObject(fields) ? fields : {};
    if (type === 'status') {
      const event = { type: 'status', source: typeof f.source === 'string' ? f.source : '' };
      event.status = ['searching', 'complete', 'failed', 'unavailable', 'cancelled'].indexOf(f.status) !== -1 ? f.status : 'searching';
      if (Number.isFinite(f.count)) event.count = f.count;
      if (Number.isFinite(f.ms)) event.ms = f.ms;
      if (typeof f.error === 'string') event.error = f.error;
      return event;
    }
    if (type === 'results') return { type: 'results', source: typeof f.source === 'string' ? f.source : '', documents: Array.isArray(f.documents) ? f.documents.slice() : [] };
    if (type === 'dedupe') return { type: 'dedupe', removed: finite(f.removed, 0) };
    if (type === 'ranked') return { type: 'ranked', documents: Array.isArray(f.documents) ? f.documents.slice() : [] };
    if (type === 'done') return { type: 'done', total: finite(f.total, 0), elapsedMs: finite(f.elapsedMs, 0), partial: f.partial === true };
    return { type };
  }

  function note(event, fields) {
    try {
      for (const name of ['emit', 'log', 'record', 'track', 'event']) {
        if (typeof telemetry[name] === 'function') { telemetry[name](event, fields || {}); return; }
      }
    } catch (_) { /* telemetry must never break search */ }
  }

  /** runtime.cache may be the cache itself or a factory-compatible holder. */
  function resolveCache() {
    if (isObject(runtime.cache)) return runtime.cache;
    if (isObject(runtime.runtime) && isObject(runtime.runtime.cache)) return runtime.runtime.cache;
    if (typeof runtime.createCache === 'function') {
      try { return runtime.createCache(isObject(config.cache) ? config.cache : {}); } catch (_) { return null; }
    }
    if (isObject(deps.cache)) return deps.cache;
    return null;
  }
  const cache = resolveCache();

  function cacheKey(q) {
    return 'fde:v1:' + JSON.stringify({
      text: q.text, expanded: q.expanded, scope: q.scope, sources: q.sources,
      filters: q.filters, operators: q.operators, sort: q.sort
    });
  }

  function parse(input, ctx) {
    // Accept overrides both nested (ctx.params / ctx.overrides) and at the top
    // level of ctx — the IPC integration passes scope/sources/filters directly.
    const direct = isObject(ctx) ? {
      scope: ctx.scope, sources: ctx.sources, sort: ctx.sort, filters: ctx.filters
    } : {};
    const overrides = Object.assign({},
      direct,
      isObject(ctx && ctx.params) ? ctx.params : {},
      isObject(ctx && ctx.overrides) ? ctx.overrides : {});
    const raw = !isObject(input) ? { text: input == null ? '' : String(input) } : input;
    let q;
    try {
      if (typeof queryModule.expandQuery === 'function') q = queryModule.expandQuery(raw, isObject(config.query) ? config.query : {});
      else if (typeof queryModule.parseQuery === 'function') q = queryModule.parseQuery(raw.text || '');
      else throw new TypeError('no query module');
    } catch (_) {
      q = {
        text: typeof raw.text === 'string' ? raw.text : '',
        expanded: Array.isArray(raw.expanded) ? raw.expanded.slice() : [],
        intent: typeof raw.intent === 'string' ? raw.intent : 'keyword',
        operators: isObject(raw.operators) ? Object.assign({}, raw.operators) : {},
        filters: isObject(raw.filters) ? Object.assign({}, raw.filters) : {},
        scope: typeof raw.scope === 'string' ? raw.scope : 'all',
        sources: Array.isArray(raw.sources) ? raw.sources.slice() : [],
        sort: typeof raw.sort === 'string' ? raw.sort : 'relevance',
        advanced: isObject(raw.advanced) ? Object.assign({}, raw.advanced) : {}
      };
    }
    q = Object.assign({}, q);
    for (const key of ['scope', 'sources', 'sort', 'filters']) {
      if (overrides[key] !== undefined) q[key] = overrides[key];
    }
    if (['all', 'external', 'library'].indexOf(q.scope) === -1) q.scope = 'all';
    if (!Array.isArray(q.sources)) q.sources = [];
    if (!isObject(q.filters)) q.filters = {};
    if (!isObject(q.operators)) q.operators = {};
    if (!Array.isArray(q.expanded)) q.expanded = [];
    return q;
  }

  function normalizeDocument(raw, sourceHint) {
    let doc = null;
    try {
      const canonical = isObject(raw) &&
        (Object.prototype.hasOwnProperty.call(raw, 'provenance') ||
         Object.prototype.hasOwnProperty.call(raw, 'availability') ||
         Object.prototype.hasOwnProperty.call(raw, 'fingerprint'));
      if (canonical && typeof contracts.makeUnifiedDocument === 'function') {
        doc = contracts.makeUnifiedDocument(raw);
      } else if (typeof contracts.normalizeLegacyResult === 'function') {
        doc = contracts.normalizeLegacyResult(raw, sourceHint);
      } else if (typeof contracts.makeUnifiedDocument === 'function') {
        doc = contracts.makeUnifiedDocument(raw);
      } else {
        doc = Object.assign({}, raw);
      }
    } catch (_) {
      try { doc = isObject(raw) ? Object.assign({}, raw) : null; } catch (__) { doc = null; }
    }
    if (!isObject(doc)) return null;
    if (typeof doc.source !== 'string' || !doc.source) doc.source = sourceHint || 'unknown';
    if (typeof doc.fingerprint !== 'string' || !doc.fingerprint) {
      try {
        doc.fingerprint = typeof contracts.computeFingerprint === 'function'
          ? contracts.computeFingerprint(doc)
          : 'sha256:' + JSON.stringify([doc.title, doc.year, doc.source, (doc.authors || [])[0]]);
      } catch (_) { doc.fingerprint = 'sha256:' + String(doc.id || doc.title || sourceHint); }
    }
    return doc;
  }

  function enabledConnector(entry) {
    if (!isObject(entry)) return false;
    if (entry.enabled === false || entry.disabled === true) return false;
    if (entry.enabledByDefault === false) {
      const allowed = Array.isArray(config.enabledSources) ? config.enabledSources : [];
      if (allowed.indexOf(entry.id) === -1) return false;
    }
    return true;
  }

  function sortDocuments(documents, sort) {
    const list = documents.slice();
    if (sort === 'date') {
      list.sort((a, b) => (
        finite(Date.parse(b.publishedAt), finite(b.year, 0) * 1e9) -
        finite(Date.parse(a.publishedAt), finite(a.year, 0) * 1e9)
      ));
    } else if (sort === 'citations') {
      list.sort((a, b) => finite(b.citationCount, 0) - finite(a.citationCount, 0));
    } else if (sort === 'title') {
      list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    }
    return list;
  }

  async function* search(input, ctx) {
    const context = isObject(ctx) ? ctx : {};
    sequence += 1;
    const searchId = (typeof context.searchId === 'string' && context.searchId)
      ? context.searchId : ('fde-' + sequence + '-' + Date.now());
    const controller = new AbortController();
    const signal = controller.signal;
    const started = Date.now();
    const q = parse(input, context);
    const record = {
      searchId, controller, startedAt: started, query: q.text, scope: q.scope,
      sources: [], state: 'running'
    };
    active.set(searchId, record);
    const queue = createQueue();
    const externalSignal = context.signal && typeof context.signal.addEventListener === 'function' ? context.signal : null;
    const onExternalAbort = () => { if (!signal.aborted) controller.abort(); };
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    // Start immediately; the generator yields queued events while tasks run.
    const producer = produce({ searchId, q, context, controller, record, queue, started })
      .catch((error) => { note('federation.producer.error', { searchId, error: messageOf(error) }); })
      .then(() => { queue.push(END); });

    note('federation.search.start', { searchId, text: q.text, scope: q.scope, sources: q.sources.length });
    try {
      for (;;) {
        const event = await queue.take();
        if (event === END) break;
        if (!event) continue; // defensive: never emit an empty envelope to callers
        yield event;
      }
    } finally {
      if (!signal.aborted) controller.abort();
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      active.delete(searchId);
      void producer;
    }
  }

  async function produce(state) {
    const { searchId, q, context, controller, record, queue, started } = state;
    const signal = controller.signal;
    const push = (event) => { if (!signal.aborted || event.type === 'status' || event.type === 'done' || event.type === 'dedupe') queue.push(event); };
    const startedSources = [];
    const seen = new Map();
    const collected = [];
    let removed = 0;
    let reportedRemoved = 0;
    let partial = false;
    let cancelledLocal = false;

    const taskContext = Object.assign({}, context, {
      searchId, signal, query: q, config,
      timeoutMs: finite(context.timeoutMs, finite(config.timeoutMs, 8000)),
      telemetry, cache
    });

    function status(source, value, extra) {
      if (startedSources.indexOf(source) === -1 && value !== 'searching') startedSources.push(source);
      record.sources = startedSources.slice();
      return makeEvent('status', Object.assign({ source, status: value }, extra || {}));
    }

    function handleBatch(rawDocs, source) {
      if (signal.aborted) return;
      const fresh = [];
      const docs = Array.isArray(rawDocs) ? rawDocs : [];
      for (const raw of docs) {
        const doc = normalizeDocument(raw, source);
        if (!doc) continue;
        const fingerprint = doc.fingerprint;
        if (seen.has(fingerprint)) { removed += 1; continue; }
        seen.set(fingerprint, doc);
        collected.push(doc);
        fresh.push(doc);
      }
      if (fresh.length) push(makeEvent('results', { source, documents: fresh }));
      if (removed > reportedRemoved) {
        reportedRemoved = removed;
        push(makeEvent('dedupe', { removed }));
      }
    }

    function fail(source, error) {
      if (isAbort(error, signal)) {
        cancelledLocal = true;
        push(status(source, 'cancelled'));
        return;
      }
      partial = true;
      failedCount += 1;
      push(status(source, 'failed', { error: messageOf(error) }));
      note('federation.source.failed', { searchId, source, error: messageOf(error) });
    }

    // --- cache first: a hit still emits a complete progressive event sequence -
    let cached = null;
    if (cache && typeof cache.get === 'function') {
      try {
        const value = await cache.get(cacheKey(q));
        if (Array.isArray(value)) cached = value;
        else if (isObject(value) && Array.isArray(value.documents)) cached = value.documents;
      } catch (_) { /* cache failure is not a search failure */ }
    }
    if (cached && !signal.aborted) {
      push(status('cache', 'complete', { count: cached.length, ms: 0 }));
      push(makeEvent('ranked', { documents: cached }));
      push(makeEvent('done', { total: cached.length, elapsedMs: Date.now() - started, partial: false }));
      completedCount += 1;
      record.state = 'complete';
      return;
    }

    const tasks = [];
    const useExternal = q.scope !== 'library';
    const useLocal = q.scope !== 'external' && typeof localSearch === 'function';

    if (useExternal) {
      if (typeof registry.search === 'function') {
        startedSources.push('registry');
        record.sources = startedSources.slice();
        push(status('registry', 'searching'));
        tasks.push((async () => {
          let count = 0;
          try {
            const stream = await registry.search(q, taskContext);
            if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
              const docs = await collectDocuments(stream, 'external');
              count = docs.length; handleBatch(docs, 'external');
            } else {
              for await (const item of stream) {
                if (signal.aborted) throw new Error('search cancelled');
                if (Array.isArray(item)) { count += item.length; handleBatch(item, 'external'); continue; }
                if (!isObject(item)) continue;
                if (item.type === 'status') {
                  push(status(typeof item.source === 'string' ? item.source : 'registry',
                    typeof item.status === 'string' ? item.status : 'searching',
                    { count: item.count, ms: item.ms, error: item.error }));
                } else if (item.type === 'results' || Array.isArray(item.documents)) {
                  const source = typeof item.source === 'string' && item.source ? item.source : 'external';
                  const docs = await collectDocuments(item.documents, source);
                  count += docs.length; handleBatch(docs, source);
                }
              }
            }
            if (!signal.aborted) push(status('registry', 'complete', { count, ms: Date.now() - started }));
          } catch (error) { fail('registry', error); }
        })());
      } else {
        let connectors = [];
        if (typeof registry.list === 'function') {
          try {
            const listed = await registry.list();
            if (Array.isArray(listed)) connectors = listed;
          } catch (error) { fail('registry', error); }
        }
        if (connectors.length === 0 && !partial) push(status('registry', 'unavailable', { detail: 'no enabled external sources' }));
        for (const entry of connectors) {
          const id = typeof entry === 'string' ? entry : (isObject(entry) ? entry.id : null);
          if (typeof id !== 'string' || !id || !enabledConnector(isObject(entry) ? entry : { id })) continue;
          if (q.sources.length > 0 && q.sources.indexOf(id) === -1) continue;
          const connector = isObject(entry) ? entry : { id };
          startedSources.push(id);
          record.sources = startedSources.slice();
          push(status(id, 'searching'));
          tasks.push((async () => {
            const began = Date.now();
            let count = 0;
            try {
              if (typeof connector.search !== 'function') throw new Error('connector has no search()');
              const stream = await connector.search(q, taskContext);
              if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
                const docs = await collectDocuments(stream, id);
                count = docs.length; handleBatch(docs, id);
              } else {
                for await (const item of stream) {
                  if (signal.aborted) throw new Error('search cancelled');
                  if (Array.isArray(item)) { count += item.length; handleBatch(item, id); continue; }
                  if (isObject(item) && (item.type === 'results' || Array.isArray(item.documents))) {
                    const docs = await collectDocuments(item.documents, id);
                    count += docs.length; handleBatch(docs, id);
                  } else if (isObject(item) && item.type === 'status') {
                    push(status(id, typeof item.status === 'string' ? item.status : 'searching', { error: item.error }));
                  }
                }
              }
              if (!signal.aborted) push(status(id, 'complete', { count, ms: Date.now() - began }));
            } catch (error) { fail(id, error); }
          })());
        }
      }
    }

    if (useLocal) {
      startedSources.push('library');
      record.sources = startedSources.slice();
      push(status('library', 'searching'));
      tasks.push((async () => {
        const began = Date.now();
        try {
          const docs = await collectDocuments(await localSearch(q, taskContext), 'library');
          handleBatch(docs, 'library');
          if (!signal.aborted) push(status('library', 'complete', { count: docs.length, ms: Date.now() - began }));
        } catch (error) { fail('library', error); }
      })());
    }

    if (tasks.length === 0) {
      push(status('registry', 'unavailable', { detail: 'no sources for this scope' }));
      partial = true;
    }

    await Promise.allSettled(tasks);
    if (signal.aborted) {
      cancelledLocal = true;
      for (const source of startedSources) push(status(source, 'cancelled'));
    }
    if (removed > reportedRemoved) push(makeEvent('dedupe', { removed }));
    // Cancellations are counted once, in cancel(), never double-counted here.

    // --- rank ----------------------------------------------------------------
    const weights = isObject(context.weights) ? context.weights : (isObject(config.weights) ? config.weights : {});
    const signals = Object.assign({}, isObject(config.signals) ? config.signals : {}, isObject(context.signals) ? context.signals : {});
    let ranked;
    try {
      if (typeof ranking.hybridRank !== 'function') throw new TypeError('hybridRank unavailable');
      ranked = ranking.hybridRank(collected, q, weights, signals);
      if (!Array.isArray(ranked)) throw new TypeError('hybridRank returned no array');
    } catch (error) {
      note('federation.ranking.fallback', { searchId, error: messageOf(error) });
      ranked = collected.map((doc) => Object.assign({}, doc, {
        score: finite(doc.score, null),
        explanations: Array.isArray(doc.explanations) && doc.explanations.length
          ? doc.explanations.slice()
          : [{ factor: 'fallback', weight: 0, detail: 'ranking unavailable; source order preserved' }]
      }));
    }
    ranked = sortDocuments(ranked, q.sort);
    push(makeEvent('ranked', { documents: ranked }));

    if (cache && typeof cache.set === 'function' && ranked.length > 0) {
      try { cache.set(cacheKey(q), { documents: ranked, ts: Date.now(), query: q.text }); } catch (_) { /* ignore */ }
    }
    push(makeEvent('done', {
      total: ranked.length,
      elapsedMs: Date.now() - started,
      partial: partial || cancelledLocal
    }));
    if (partial) failedCount += 0; // failures counted once in fail()
    completedCount += 1;
    record.state = cancelledLocal ? 'cancelled' : 'complete';
    note('federation.search.done', { searchId, total: ranked.length, partial: partial || cancelledLocal });
  }

  function cancel(searchId) {
    const record = active.get(searchId);
    if (!record) return false;
    if (!record.controller.signal.aborted) record.controller.abort();
    record.state = 'cancelled';
    cancelledCount += 1;
    note('federation.cancel', { searchId });
    return true;
  }

  function status() {
    return {
      active: Array.from(active.values(), (entry) => ({
        searchId: entry.searchId,
        startedAt: entry.startedAt,
        query: entry.query,
        scope: entry.scope,
        sources: entry.sources.slice(),
        state: entry.state,
        cancelled: entry.controller.signal.aborted
      })),
      counts: {
        started: sequence,
        completed: completedCount,
        failed: failedCount,
        cancelled: cancelledCount
      },
      cache: cache && typeof cache.stats === 'function' ? (() => { try { return cache.stats(); } catch (_) { return null; } })() : null
    };
  }

  return { search, cancel, status };
}

module.exports = { createFederatedSearch, END };
