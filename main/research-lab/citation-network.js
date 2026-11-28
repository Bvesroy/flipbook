/* ============================================================================
   Research Lab: citation network explorer.

   Builds an expandable citation graph from verified identifiers. Every
   `cites` / `cited-by` edge comes from an actual citation record returned by
   an academic source (OpenAlex, Semantic Scholar, OpenCitations, Europe PMC).
   Locally computed textual similarity is emitted only as `semantic-similarity`
   and is never allowed to masquerade as a citation.

   Results are cached by (source, identifier) in the lab citation cache so a
   second expansion of the same neighbourhood does not re-query the network.
   A source that fails contributes an `errors` entry and marks the graph
   `incomplete`; it never receives fabricated edges.
   ========================================================================== */

const {
  CEILINGS, clampInt, id: makeId, nowIso, oneLine, tokenize,
  safeJson, ok, fail
} = require('./contracts');

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const clone = (v) => {
  if (v == null) return v;
  try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; }
};
const aborted = (signal) => Boolean(signal && signal.aborted);
const asArray = (v) => {
  if (Array.isArray(v)) return v;
  if (!v || typeof v !== 'object') return [];
  for (const k of ['records', 'results', 'items', 'works', 'data', 'nodes']) {
    if (Array.isArray(v[k])) return v[k];
  }
  if (Array.isArray(v.papers)) return v.papers;
  return [];
};

function recordIdentifiers(record = {}) {
  const out = {};
  const pairs = {
    doi: ['doi', 'DOI'],
    openalex: ['openalexId', 'openalex_id', 'openalex'],
    arxiv: ['arxivId', 'arxiv_id', 'arxiv'],
    semanticScholar: ['semanticScholarId', 'paperId', 'paper_id'],
    pmid: ['pmid', 'PMID'],
    pmcid: ['pmcid', 'PMCID']
  };
  for (const [kind, keys] of Object.entries(pairs)) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) { out[kind] = value.trim(); break; }
      if (typeof value === 'number' && Number.isFinite(value)) { out[kind] = String(value); break; }
    }
  }
  return out;
}

function normalizeNode(record = {}, source = 'unknown') {
  const ids = recordIdentifiers(record);
  const title = oneLine(record.title || record.name || record.display_name);
  const key = ids.doi || ids.openalex || ids.arxiv || ids.semanticScholar || ids.pmid || record.id || title.toLowerCase();
  return {
    id: String(key || makeId('node')),
    label: title || String(key),
    year: (record.year || record.publicationYear || record.published || '') ?
      String(record.year || record.publicationYear || record.published).slice(0, 4) : null,
    authors: Array.isArray(record.authors)
      ? record.authors.map((a) => (typeof a === 'string' ? a : a && (a.name || a.fullName))).filter(Boolean)
      : [],
    identifiers: ids,
    source: String(record.source || source),
    type: String(record.type || record.kind || 'paper'),
    abstract: oneLine(record.abstract || record.summary || '') || null
  };
}

function nodeKey(node) {
  const ids = node.identifiers || {};
  return ids.doi || ids.openalex || ids.arxiv || ids.semanticScholar || ids.pmid || node.id;
}

function similarity(a, b) {
  const ta = new Set(tokenize(`${a.label || ''} ${a.abstract || ''}`));
  const tb = new Set(tokenize(`${b.label || ''} ${b.abstract || ''}`));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / Math.min(ta.size, tb.size);
}

function createCitationNetwork(options = {}) {
  const store = options.store;
  const research = options.research || null;
  const retrieval = options.retrieval || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : Date.now;

  if (!store) throw new TypeError('Citation network needs the research-lab store');

  /** Find a usable source registry from the research service or fall back. */
  function registry() {
    const internals = research && research._internals;
    if (internals && internals.registry) return internals.registry;
    if (research && research.sources && typeof research.sources.list === 'function') {
      return {
        async get(id) {
          const list = await research.sources.list();
          return Array.isArray(list) ? list.find((s) => s.id === id) || null : null;
        }
      };
    }
    return null;
  }

  /** Call a source capability through the registry's isolated runner if present. */
  async function callSource(sourceId, capability, params, signal) {
    const reg = registry();
    if (!reg) throw Object.assign(new Error('Academic sources are not available.'), { code: 'no-sources' });
    if (aborted(signal)) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
    if (typeof reg.run === 'function') {
      const output = await reg.run(capability, {}, { ...params, limit: params.limit || 40 }, { only: [sourceId], limit: params.limit || 40 });
      const failed = output && Array.isArray(output.failed) ? output.failed : [];
      if (failed.length) throw Object.assign(new Error(failed[0].reason || `${sourceId} failed`), { code: failed[0].reason || 'source_error' });
      return asArray(output);
    }
    const source = typeof reg.get === 'function' ? await reg.get(sourceId) : null;
    if (!source || typeof source[capability] !== 'function') {
      throw Object.assign(new Error(`${sourceId} does not support ${capability}.`), { code: 'unsupported' });
    }
    const result = await source[capability]({ ...params, limit: params.limit || 40 });
    if (result && result.ok === false) {
      throw Object.assign(new Error(result.reason || result.message || `${sourceId} failed`), { code: result.reason || 'source_error' });
    }
    return asArray(result);
  }

  /** Cache-aside wrapper keyed by (source, capability, identifier). */
  async function cached(sourceId, capability, params, signal) {
    const identifier = String(params.doi || params.openalexId || params.arxivId || params.semanticScholarId || params.id || '');
    const cacheKey = `${capability}:${identifier}`;
    try {
      const hit = store.getCitation(sourceId, cacheKey);
      // store.getCitation spreads the stored payload flat and adds fetchedAt;
      // it does not return a nested `payload` object.
      const cachedPayload = hit && hit.records ? hit : (hit && hit.payload ? hit.payload : null);
      if (cachedPayload && Number(now()) - Number(new Date(hit.fetchedAt).getTime() || 0) < CACHE_TTL_MS) {
        return { records: asArray(cachedPayload.records), cached: true, errors: [] };
      }
    } catch (_) { /* cache miss */ }
    try {
      const records = await callSource(sourceId, capability, params, signal);
      try { store.setCitation(sourceId, cacheKey, { records, fetchedAt: new Date(now()).toISOString() }); } catch (_) {}
      return { records, cached: false, errors: [] };
    } catch (err) {
      return {
        records: [],
        cached: false,
        errors: [{
          source: sourceId,
          capability,
          message: (err && err.message) || `${sourceId} unavailable.`,
          code: (err && err.code) || 'source_error'
        }]
      };
    }
  }

  async function build(params = {}) {
    const signal = params.signal;
    const limit = clampInt(params.depth, 1, 3, 1);
    const seeds = Array.isArray(params.identifiers) ? params.identifiers : (params.paperId ? [params.paperId] : []);
    const identifiers = {};
    for (const raw of seeds) {
      if (aborted(signal)) break;
      if (typeof raw === 'string') {
        if (/^10\.\d{4,9}\//i.test(raw)) identifiers.doi = raw;
        else if (/^\d+$/.test(raw)) identifiers.openalexId = raw;
        else if (/^\d{4}\.\d{4,5}(v\d+)?$/i.test(raw)) identifiers.arxivId = raw;
      } else if (raw && typeof raw === 'object') {
        if (typeof raw.doi === 'string') identifiers.doi = raw.doi;
        if (typeof raw.openalex === 'string' || typeof raw.openalexId === 'string') identifiers.openalexId = raw.openalex || raw.openalexId;
        if (typeof raw.arxiv === 'string' || typeof raw.arxivId === 'string') identifiers.arxivId = raw.arxiv || raw.arxivId;
        if (typeof raw.semanticScholar === 'string' || typeof raw.semanticScholarId === 'string') identifiers.semanticScholarId = raw.semanticScholar || raw.semanticScholarId;
      }
    }

    const errors = [];
    const nodeMap = new Map();
    const edgeMap = new Map();
    const results = [];

    if (!Object.keys(identifiers).length) {
      return {
        ok: true,
        id: makeId('citation-graph'),
        nodes: [], edges: [], errors: [{ source: 'identifiers', message: 'No verified identifier was supplied.', code: 'no-identifier' }],
        incomplete: true, createdAt: new Date(now()).toISOString()
      };
    }

    const sources = [
      { id: 'openalex', caps: ['references', 'citations'] },
      { id: 'semanticscholar', caps: ['references', 'citations'] },
      { id: 'opencitations', caps: ['references', 'citations'] },
      { id: 'europepmc', caps: ['citations'] }
    ];

    for (const source of sources) {
      if (aborted(signal)) break;
      for (const capability of source.caps) {
        const paramsForCall = {
          doi: identifiers.doi,
          openalexId: identifiers.openalexId,
          arxivId: identifiers.arxivId,
          semanticScholarId: identifiers.semanticScholarId,
          limit: clampInt(params.limit, 1, CEILINGS.externalResults, 40)
        };
        const response = await cached(source.id, capability, paramsForCall, signal);
        errors.push(...response.errors);
        results.push(...response.records);
      }
    }

    // Also include the library's own stored citation edges, which are real
    // citation records from earlier verified runs.
    try {
      if (research && research.graph && typeof research.graph.around === 'function') {
        const around = await Promise.resolve(research.graph.around(
          identifiers.doi || identifiers.openalexId || identifiers.arxivId || '', { limit: 40 }
        ));
        for (const edge of asArray(around && (around.edges || around))) {
          if (!edge || !['cites', 'cited-by'].includes(edge.kind)) continue;
          edgeMap.set(`${edge.from_key || edge.source}|${edge.to_key || edge.target}|${edge.kind}`, {
            source: String(edge.from_key || edge.source),
            target: String(edge.to_key || edge.target),
            kind: edge.kind,
            sourceApi: 'library-research-graph',
            evidenceId: null
          });
        }
      }
    } catch (err) {
      errors.push({ source: 'library-research-graph', message: (err && err.message) || 'Library citation graph unavailable.', code: 'source_error' });
    }

    for (const raw of results) {
      if (aborted(signal)) break;
      if (!raw || typeof raw !== 'object') continue;
      const node = normalizeNode(raw, raw.source || 'external');
      if (!node.label || node.label === String(node.id)) continue;
      if (!nodeMap.has(nodeKey(node))) nodeMap.set(nodeKey(node), node);

      // Citation direction is read from the record, never inferred from text.
      const relation = oneLine(raw.relation || raw.citationType || raw.kind || '').toLowerCase();
      const citingId = raw.citing || raw.citingDoi || raw.sourceId;
      const citedId = raw.cited || raw.citedDoi || raw.targetId || raw.references;
      const seedKey = identifiers.doi || identifiers.openalexId || identifiers.arxivId || identifiers.semanticScholarId;
      if (citingId && citedId) {
        edgeMap.set(`${citingId}|${citedId}|cites`, {
          source: String(citingId), target: String(citedId), kind: 'cites',
          sourceApi: raw.source || 'external', evidenceId: null
        });
      } else if (seedKey && (relation === 'references' || relation === 'reference' || relation === 'cites')) {
        edgeMap.set(`${seedKey}|${nodeKey(node)}|cites`, {
          source: String(seedKey), target: String(nodeKey(node)), kind: 'cites',
          sourceApi: raw.source || 'external', evidenceId: null
        });
      } else if (seedKey && (relation === 'cited-by' || relation === 'is cited by' || relation === 'citations')) {
        edgeMap.set(`${nodeKey(node)}|${seedKey}|cites`, {
          source: String(nodeKey(node)), target: String(seedKey), kind: 'cites',
          sourceApi: raw.source || 'external', evidenceId: null
        });
      }
    }

    const nodes = Array.from(nodeMap.values()).slice(0, clampInt(params.maxNodes, 10, CEILINGS.evidence, 200));
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const score = similarity(nodes[i], nodes[j]);
        if (score < 0.45) continue;
        edgeMap.set(`${nodes[i].id}|${nodes[j].id}|semantic-similarity`, {
          source: nodes[i].id, target: nodes[j].id, kind: 'semantic-similarity',
          weight: Math.round(score * 1000) / 1000, sourceApi: 'local', evidenceId: null
        });
      }
    }

    const graph = {
      id: makeId('citation-graph'),
      query: { identifiers },
      nodes,
      edges: Array.from(edgeMap.values()),
      errors,
      incomplete: errors.length > 0,
      createdAt: new Date(now()).toISOString()
    };
    try {
      store.createReport({
        id: graph.id,
        title: oneLine(params.title) || 'Citation network',
        format: 'citation-graph',
        content: '',
        payload: graph
      });
    } catch (err) {
      log(`[research-lab] could not persist citation graph: ${err && err.message}`);
    }
    return graph;
  }

  function neighborhood(params = {}) {
    const graph = params.graph || (params.id ? safeJson((store.getReport(params.id) || {}).content, null) : null);
    const payload = graph && graph.payload ? graph.payload : graph;
    const nodeId = String(params.nodeId || (payload && payload.query && nodeKey(payload.query)) || '');
    if (!payload || !Array.isArray(payload.edges)) {
      return { nodes: [], edges: [], expandable: false, incomplete: true, errors: [{ source: 'graph', message: 'No stored citation graph was found.' }] };
    }
    const edges = payload.edges.filter((e) => e.source === nodeId || e.target === nodeId);
    const ids = new Set([nodeId]);
    for (const e of edges) { ids.add(String(e.source)); ids.add(String(e.target)); }
    const nodes = (payload.nodes || []).filter((n) => ids.has(String(nodeKey(n))));
    return {
      nodeId,
      nodes,
      edges,
      expandable: edges.length > 0,
      incomplete: Boolean(payload.incomplete),
      errors: payload.errors || [],
      createdAt: new Date(now()).toISOString()
    };
  }

  function timeline(params = {}) {
    const payload = params.graph && params.graph.payload ? params.graph.payload : params.graph;
    if (!payload || !Array.isArray(payload.nodes)) return { events: [], incomplete: false, createdAt: new Date(now()).toISOString() };
    const events = payload.nodes
      .map((node) => ({ ...node, year: node.year || null }))
      .filter((node) => node.year && /^\d{4}$/.test(node.year))
      .sort((a, b) => Number(a.year) - Number(b.year))
      .map((node) => ({
        year: node.year,
        nodeId: node.id,
        label: node.label,
        identifiers: node.identifiers || {},
        kind: 'publication'
      }));
    return { events, incomplete: Boolean(payload.incomplete), createdAt: new Date(now()).toISOString() };
  }

  function get(id) {
    const report = store.getReport(id);
    if (!report) return { ok: false, code: 'not_found', message: 'That citation graph was not found.' };
    return { ...(report.payload || {}), id: report.id, createdAt: report.createdAt };
  }

  return {
    build,
    neighborhood,
    timeline,
    get,
    status() { return { available: Boolean(research), cacheTtlMs: CACHE_TTL_MS }; },
    _internals: { normalizeNode, recordIdentifiers, similarity, CACHE_TTL_MS }
  };
}

module.exports = { createCitationNetwork };
