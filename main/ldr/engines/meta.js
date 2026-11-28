/* ============================================================================
   LDR engine: Meta Search (controlled fan-out / source agreement).

   Contract: main/ldr/engines/<id>.js. This engine owns no network stack of
   its own: it delegates to concrete engines through `ctx.engines.getEngine`
   and only aggregates what they actually returned.

   Guarantees:
     - never throws across IPC (returns [] + ctx.log on total failure);
     - per-engine try/catch: one broken source cannot poison the others;
     - dedupes by a normalized URL (utm_* params, hash, trailing slash, host
       case), merging the distinct engine ids that saw the same URL;
     - `agreement` is the real count of distinct engines — never a fabricated
       relevance percentage;
     - honours ctx.signal between engine calls;
     - skips keyed engines when no credential is configured.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'meta';
const LABEL = 'Meta Search';
const DEFAULT_SOURCES = Object.freeze(['wikipedia', 'github', 'wikinews', 'guardian']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function log(ctx, message) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(`[ldr:${ID}] ${message}`); } catch (_) { /* logging is optional */ }
  }
}

function errText(error) {
  if (error instanceof Error) return error.message || String(error);
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return String(error || 'unknown error');
}

function cleanText(raw, max) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function limitOf(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value)));
}

function queryOf(raw) {
  const query = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return query && query.length <= 500 ? query : '';
}

function aborted(ctx) {
  return !!(ctx && ctx.signal && ctx.signal.aborted);
}

/**
 * Mirror the service config adapter: try the whole dotted key as a collection
 * name first, then walk a nested object rooted at the first path segment.
 * Both `config.get(k)` and a plain object are accepted; a throwing getter is
 * tolerated so a keyless boot never breaks the engine list.
 */
function readConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const getter = typeof source.get === 'function' ? (key) => source.get(key) : null;

  function raw(key) {
    if (getter) {
      try {
        const value = getter(key);
        if (value !== undefined && value !== null && value !== '') return value;
      } catch (_) { /* fall through to the object shape */ }
    }
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  }

  return function read(path, fallback) {
    const direct = raw(path);
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const parts = String(path).split('.');
    let node = raw(parts[0]);
    for (let i = 1; i < parts.length && node && typeof node === 'object'; i += 1) {
      node = node[parts[i]];
    }
    return node !== undefined && node !== null && node !== '' ? node : fallback;
  };
}

/** Configured source ids: strings only, no duplicates, never recurse into meta. */
function sourceIds(raw) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : DEFAULT_SOURCES);
  const ids = [];
  const seen = new Set();
  for (const entry of list) {
    const id = typeof entry === 'string' ? entry.trim() : (entry && typeof entry.id === 'string' ? entry.id.trim() : '');
    if (!id || id === ID || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Does a config value count as an actual credential? */
function hasKey(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  return value !== undefined && value !== null && value !== false;
}

/**
 * Key lookup follows the patterns used across the LDR engines/providers:
 * `engines.<id>.apiKey|key|token`, `apiKeys.<id>` and a key-bag object.
 */
function hasConfiguredKey(id, read) {
  const paths = [
    `engines.${id}.apiKey`,
    `engines.${id}.key`,
    `engines.${id}.token`,
    `engines.${id}.api_key`,
    `apiKeys.${id}`,
    `api-keys.${id}`,
    `keys.${id}`,
    `${id}.apiKey`,
    `${id}.key`,
    `${id}.token`
  ];
  for (const path of paths) {
    try { if (hasKey(read(path, undefined))) return true; } catch (_) { /* keep looking */ }
  }
  for (const bag of ['apiKeys', 'api-keys', 'keys', 'engines.keys', 'engines.apiKeys', 'provider-config.apiKeys']) {
    let value;
    try { value = read(bag, undefined); } catch (_) { value = undefined; }
    if (value && typeof value === 'object' && hasKey(value[id])) return true;
  }
  return false;
}

/** The module's own descriptor wins; the registry descriptor is the fallback. */
function requiresKeyFor(id, engine, ctx) {
  if (engine && typeof engine.requiresKey === 'boolean') return engine.requiresKey;
  const registry = ctx && ctx.engines;
  if (registry && typeof registry.listEngines === 'function') {
    try {
      const list = registry.listEngines();
      const descriptor = Array.isArray(list) && list.find((entry) => entry && entry.id === id);
      if (descriptor && typeof descriptor.requiresKey === 'boolean') return descriptor.requiresKey;
    } catch (_) { /* no usable registry descriptor */ }
  }
  return false;
}

/**
 * Return { url, key } for dedup, or null for an invalid/private URL.
 * `url` is a real, validated URL from a source engine; `key` is only an
 * internal comparison string (hash + utm_* + trailing slash + host case).
 */
function normalizeUrl(raw) {
  let asserted;
  try { asserted = assertPublicUrl(raw); } catch (_) { return null; }
  let parsed;
  try { parsed = new URL(asserted); } catch (_) { return null; }

  parsed.hash = '';
  for (const name of Array.from(parsed.searchParams.keys())) {
    if (/^utm_/i.test(name)) parsed.searchParams.delete(name);
  }
  if (parsed.pathname.length > 1) {
    const trimmed = parsed.pathname.replace(/\/+$/, '');
    parsed.pathname = trimmed || '/';
  }
  parsed.hostname = String(parsed.hostname).toLowerCase();
  return { url: asserted, key: parsed.toString() };
}

function compare(a, b) {
  // Source agreement is the strongest honest signal: more independent
  // engines returning the same URL outranks any single-source result.
  const agreement = b.origins.length - a.origins.length;
  if (agreement) return agreement;
  // Only ever use a score an engine actually reported; never synthesise one.
  const score = b.score - a.score;
  if (score) return score;
  // Stable, deterministic tie-breakers: configured source order, then arrival.
  const source = a.sourceIndex - b.sourceIndex;
  if (source) return source;
  return a.arrival - b.arrival;
}

async function search(query, ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  try {
    const q = queryOf(query);
    if (!q) {
      log(c, 'skipped: empty query.');
      return [];
    }
    if (aborted(c)) {
      log(c, 'stopped: signal already aborted.');
      return [];
    }

    const registry = c.engines && typeof c.engines === 'object' ? c.engines : null;
    if (!registry || typeof registry.getEngine !== 'function') {
      log(c, 'skipped: no ctx.engines.getEngine was supplied.');
      return [];
    }

    const read = readConfig(c.config);
    let sources;
    try { sources = sourceIds(read('engines.meta.sources', DEFAULT_SOURCES)); }
    catch (_) { sources = DEFAULT_SOURCES.slice(); }
    if (!sources.length) {
      log(c, 'skipped: no Meta sources configured.');
      return [];
    }
    const limit = limitOf(c.limit);

    const aggregated = new Map();
    let arrival = 0;

    for (let index = 0; index < sources.length; index += 1) {
      const id = sources[index];
      if (aborted(c)) {
        log(c, `stopped: signal aborted before '${id}'.`);
        break;
      }

      let engine = null;
      try { engine = registry.getEngine(id); }
      catch (err) { log(c, `source '${id}' could not be loaded: ${errText(err)}`); continue; }
      if (!engine || typeof engine.search !== 'function') {
        log(c, `source '${id}' is unavailable.`);
        continue;
      }
      if (requiresKeyFor(id, engine, c) && !hasConfiguredKey(id, read)) {
        log(c, `source '${id}' skipped: requires a key and none is configured.`);
        continue;
      }

      let rows;
      try {
        rows = await engine.search(q, c);
      } catch (err) {
        log(c, `source '${id}' failed: ${errText(err)}`);
        continue;
      }
      if (!Array.isArray(rows)) continue;

      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const normalized = normalizeUrl(row.url);
        if (!normalized) continue;

        const title = cleanText(row.title, 300);
        const snippet = cleanText(row.snippet, 600);
        const reported = Number(row.score);
        const score = Number.isFinite(reported) ? reported : 0;
        let entry = aggregated.get(normalized.key);

        if (!entry) {
          entry = {
            title: title || normalized.url,
            url: normalized.url,
            snippet,
            score,
            sourceIndex: index,
            arrival: arrival++,
            origins: [],
            originSet: new Set()
          };
          aggregated.set(normalized.key, entry);
        } else {
          if (!title && entry.title === entry.url) entry.title = normalized.url;
          else if (title && (!entry.title || entry.title === entry.url)) entry.title = title;
          if (!entry.snippet && snippet) entry.snippet = snippet;
          if (score > entry.score) entry.score = score;
        }
        if (!entry.originSet.has(id)) {
          entry.originSet.add(id);
          entry.origins.push(id);
        }
        if (index < entry.sourceIndex) entry.sourceIndex = index;
      }
    }

    const ranked = Array.from(aggregated.values()).sort(compare);
    return ranked.slice(0, limit).map((entry) => ({
      title: entry.title,
      url: entry.url,
      snippet: entry.snippet,
      source: ID,
      origins: entry.origins.slice(),
      agreement: entry.origins.length
    }));
  } catch (err) {
    log(c, `search failed: ${errText(err)}`);
    return [];
  }
}

module.exports = {
  id: ID,
  label: LABEL,
  kind: 'meta',
  public: true,
  requiresKey: false,
  search
};
