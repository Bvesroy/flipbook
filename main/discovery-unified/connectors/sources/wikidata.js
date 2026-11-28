/* Wikidata SPARQL — CC0 structured metadata, no content files. */
'use strict';

const S = require('../support');
const ID = 'wikidata';
const SPARQL = 'https://query.wikidata.org/sparql';
const NOTE = 'Wikidata structured data is CC0; the public SPARQL endpoint is rate limited and may time out. This connector returns entity metadata (labels, descriptions, QIDs) only, never a content file.';

function sparqlFor(text, limit) {
  const escaped = String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
SELECT ?item ?itemLabel ?description WHERE {
  ?item rdfs:label ?label .
  FILTER(CONTAINS(LCASE(STR(?label)), LCASE("${escaped}")))
  OPTIONAL { ?item schema:description ?description . FILTER(LANG(?description) = "en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
LIMIT ${limit}`;
}

function qidOf(uri) {
  const match = /Q\d+$/.exec(String(uri || ''));
  return match ? match[0] : null;
}

function bindingDoc(binding) {
  const qid = qidOf(binding.item && binding.item.value);
  const title = binding.itemLabel && binding.itemLabel.value || qid || '';
  const url = qid ? `https://www.wikidata.org/wiki/${qid}` : '';
  return {
    id: `${ID}:${qid || title}`,
    kind: 'document',
    title,
    description: binding.description && binding.description.value || '',
    abstract: binding.description && binding.description.value || '',
    sourceName: 'Wikidata',
    sourceUrl: url,
    sourceCategory: 'general',
    url: url || null,
    license: 'CC0-1.0',
    rights: 'Wikidata data is available under CC0 1.0',
    availability: 'open_access',
    openAccess: true,
    identifiers: qid ? { wikidataId: qid } : {},
    fileFormats: [],
    raw: binding
  };
}

function createWikidataConnector(options = {}) {
  const config = (options && options.config) || {};
  const endpoint = config.wikidataSparql || SPARQL;
  return S.makeConnector({
    id: ID,
    name: 'Wikidata (SPARQL)',
    category: 'general',
    capabilities: ['search', 'metadata'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 1, perMs: 2000 },
    timeoutMs: 6000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const sparql = sparqlFor(text, S.limitFor(query, ctx, 20));
      const url = `${endpoint}?query=${encodeURIComponent(sparql)}&format=json`;
      const res = await S.request(ctx, url, {
        timeoutMs: Math.min(Number(ctx && ctx.timeoutMs) || 6000, 6000),
        headers: { accept: 'application/sparql-results+json', 'user-agent': 'Flipbook-Discovery/1.0 (Wikidata SPARQL metadata)' }
      });
      const bindings = res.json && res.json.results && res.json.results.bindings;
      if (!Array.isArray(bindings)) throw new S.ConnectorError('Unexpected SPARQL response', 'INVALID_RESPONSE');
      const docs = bindings.map((b) => {
        const doc = S.normalizeRecord(b, ID, Object.assign({}, bindingDoc(b), { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), endpoint, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${endpoint}?query=${encodeURIComponent('SELECT ?s WHERE { ?s ?p ?o } LIMIT 1')}&format=json`, { timeoutMs: 5000 });
          return { ok: true, detail: 'SPARQL endpoint reachable' };
        } catch (err) { return { ok: false, detail: err.message, code: err.code }; }
      }
      return { ok: true, status: 'ok', detail: 'Public endpoint configured; network not probed. ' + NOTE };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, bindingDoc(payload)); }
  });
}

module.exports = { createWikidataConnector };
