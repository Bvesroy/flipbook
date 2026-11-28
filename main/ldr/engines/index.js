/* ============================================================================
   LDR engine registry and fan-out.

   Descriptors are static so the UI can list engines without loading any
   network module. Module lookup is lazy and id-checked against contracts.ENGINES.
   searchMany isolates engines with Promise.allSettled, validates every URL,
   de-duplicates, ranks and caps — and never throws across the bridge.
   ========================================================================== */
'use strict';

const contracts = require('../contracts');

const DESCRIPTORS = Object.freeze([
  { id: 'wikipedia', label: 'Wikipedia', kind: 'web', public: true, requiresKey: false },
  { id: 'searxng', label: 'SearXNG', kind: 'web', public: true, requiresKey: false },
  { id: 'brave', label: 'Brave Search', kind: 'web', public: true, requiresKey: true },
  { id: 'google', label: 'Google', kind: 'web', public: true, requiresKey: true },
  { id: 'tavily', label: 'Tavily', kind: 'web', public: true, requiresKey: true },
  { id: 'wayback', label: 'Wayback Machine', kind: 'web', public: true, requiresKey: false },
  { id: 'github', label: 'GitHub', kind: 'web', public: true, requiresKey: false },
  { id: 'guardian', label: 'The Guardian', kind: 'web', public: true, requiresKey: true },
  { id: 'wikinews', label: 'Wikinews', kind: 'web', public: true, requiresKey: false },
  { id: 'elasticsearch', label: 'Elasticsearch', kind: 'web', public: true, requiresKey: false },
  { id: 'local-docs', label: 'Local documents', kind: 'local', public: false, requiresKey: false },
  { id: 'meta', label: 'Meta search', kind: 'web', public: true, requiresKey: false },
  { id: 'arxiv', label: 'arXiv', kind: 'web', public: true, requiresKey: false, academic: true },
  { id: 'pubmed', label: 'PubMed', kind: 'web', public: true, requiresKey: false, academic: true },
  { id: 'semantic-scholar', label: 'Semantic Scholar', kind: 'web', public: true, requiresKey: false, academic: true }
].map(Object.freeze));

const ALLOWED = new Set(contracts.ENGINES);
const DESCRIPTOR_BY_ID = new Map(DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]));

function listEngines() {
  return DESCRIPTORS.slice();
}

/** Load one engine module. Unknown/unloadable ids simply resolve to null. */
function getEngine(id) {
  if (typeof id !== 'string' || !ALLOWED.has(id)) return null;
  try {
    const module = require(`./${id}.js`);
    if (module && typeof module.search === 'function') return module;
  } catch (_) {
    return null;
  }
  return null;
}

function errorText(reason) {
  if (reason instanceof Error) return reason.message || String(reason);
  if (reason && typeof reason === 'object' && typeof reason.message === 'string') return reason.message;
  return String(reason || 'The engine failed.');
}

function limitOf(primary, fallback) {
  const value = Number(primary != null ? primary : fallback);
  if (!Number.isFinite(value) || value <= 0) return 10;
  return Math.max(1, Math.min(100, Math.floor(value)));
}

function requestedIds(params, fallback) {
  const raw = Array.isArray(params.engines) ? params.engines : fallback;
  const ids = [];
  const seen = new Set();
  for (const entry of raw) {
    const id = entry && typeof entry === 'object' ? entry.id : entry;
    if (typeof id !== 'string' || !ALLOWED.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Validate and normalise one engine row. Returns null when it must be dropped. */
function normalizeRow(item, engineId, sourceIndex, arrival) {
  if (!item || typeof item !== 'object') return null;
  let url;
  try {
    url = contracts.assertPublicUrl(item.url);
  } catch (_) {
    return null;
  }
  const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 300) : url;
  const snippet = typeof item.snippet === 'string' ? item.snippet.slice(0, 1000) : '';
  const source = typeof item.source === 'string' && item.source.trim() ? item.source.trim() : engineId;
  const score = Number.isFinite(Number(item.score)) ? Number(item.score) : 0;
  const publishedAt = typeof item.publishedAt === 'string' && item.publishedAt ? item.publishedAt : null;
  return {
    title,
    url,
    snippet,
    source,
    publishedAt,
    score,
    sourceIndex,
    arrival
  };
}

/**
 * Fan a query out to engines in isolation.
 * Returns { results, failed: [{ id, error }], count }.
 */
async function searchMany(params) {
  const output = { results: [], failed: [], count: 0 };
  try {
    const p = params && typeof params === 'object' ? params : {};
    const query = typeof p.query === 'string' ? p.query.trim() : '';
    if (!query) return output;

    const ctx = p.ctx && typeof p.ctx === 'object' ? p.ctx : {};
    const ids = requestedIds(p, DESCRIPTORS.map((descriptor) => descriptor.id));
    if (!ids.length) return output;
    const limit = limitOf(p.limit, ctx.limit);

    const settled = await Promise.allSettled(ids.map(async (id) => {
      const engine = getEngine(id);
      if (!engine) throw new Error(`Engine '${id}' is unavailable.`);
      const engineCtx = Object.assign({}, ctx, { limit });
      const found = await engine.search(query, engineCtx);
      return Array.isArray(found) ? found : [];
    }));

    const sourceOrder = new Map(ids.map((id, index) => [id, index]));
    const seen = new Set();
    const collected = [];
    let arrival = 0;

    settled.forEach((outcome, index) => {
      const id = ids[index];
      if (outcome.status === 'rejected') {
        output.failed.push({ id, error: errorText(outcome.reason) });
        return;
      }
      const rows = outcome.value;
      for (const item of rows) {
        const row = normalizeRow(item, id, sourceOrder.get(id) == null ? index : sourceOrder.get(id), arrival++);
        if (!row || seen.has(row.url)) continue;
        seen.add(row.url);
        collected.push(row);
      }
    });

    collected.sort((a, b) =>
      (b.score - a.score) || (a.sourceIndex - b.sourceIndex) || (a.arrival - b.arrival)
    );

    output.results = collected.slice(0, limit).map((row) => {
      const result = {
        title: row.title,
        url: row.url,
        snippet: row.snippet,
        source: row.source
      };
      if (row.publishedAt) result.publishedAt = row.publishedAt;
      if (row.score) result.score = row.score;
      return result;
    });
    output.count = output.results.length;
    return output;
  } catch (err) {
    if (typeof (p && p.ctx && p.ctx.log) === 'function') {
      try { p.ctx.log(`[ldr:engines] searchMany failed: ${(err && err.message) || String(err)}`); } catch (_) { /* ignore */ }
    }
    return output;
  }
}

module.exports = { listEngines, getEngine, searchMany };
