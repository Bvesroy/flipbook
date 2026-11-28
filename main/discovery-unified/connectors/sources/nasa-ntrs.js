/* NASA NTRS citation search — metadata links only. */
'use strict';

const S = require('../support');
const ID = 'nasa-ntrs';
const URL = 'https://ntrs.nasa.gov/api/citations/search';
const NOTE = 'NASA NTRS citation metadata is public. The POST search endpoint follows the documented contract but its response envelope has varied across deployments; an unrecognised shape is reported as INVALID_RESPONSE rather than turned into empty results. Full-text links are emitted as links only; nothing is downloaded here.';

function extractRows(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json.results)) return json.results;
  if (json.data && Array.isArray(json.data.results)) return json.data.results;
  if (json._embedded && Array.isArray(json._embedded.results)) return json._embedded.results;
  return null;
}

function firstString(...values) {
  for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

function reportDoc(row) {
  const id = firstString(row.id, row.citationKey, row.title) || '';
  const title = firstString(row.title, row.name) || '';
  const landing = firstString(row.landingUrl, row.url, row.downloads && row.downloads[0] && row.downloads[0].links && row.downloads[0].links[0] && row.downloads[0].links[0].url);
  const abstract = firstString(row.abstract, row.description) || '';
  return {
    id: `${ID}:${id}`,
    kind: 'paper',
    title,
    abstract,
    description: abstract,
    sourceName: 'NASA NTRS',
    sourceUrl: landing || 'https://ntrs.nasa.gov',
    sourceCategory: 'scientific',
    url: landing,
    year: Number(row.publicationDate && String(row.publicationDate).slice(0, 4)) || null,
    publishedAt: firstString(row.publicationDate, row.created),
    previewUrl: landing,
    license: null,
    availability: 'unknown',
    openAccess: false,
    identifiers: id ? { ntrsId: String(id) } : {},
    fileFormats: [],
    raw: row
  };
}

function createNasaNtrsConnector(options = {}) {
  const config = (options && options.config) || {};
  const endpoint = config.nasaNtrsApi || URL;
  return S.makeConnector({
    id: ID,
    name: 'NASA NTRS',
    category: 'scientific',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 5, perMs: 1000 },
    timeoutMs: 10000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const res = await S.request(ctx, endpoint, {
        method: 'POST',
        timeoutMs: Number(ctx && ctx.timeoutMs) || 10000,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q: text, searchText: text, page: 1, pageSize: S.limitFor(query, ctx, 20) })
      });
      const rows = extractRows(res.json);
      if (!rows) throw new S.ConnectorError('Unrecognised NTRS response envelope', 'INVALID_RESPONSE');
      const docs = rows.filter((row) => row && typeof row === 'object').map((row) => {
        const doc = S.normalizeRecord(row, ID, Object.assign({}, reportDoc(row), { endpoint }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), endpoint, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          const res = await S.request(ctx, endpoint, {
            method: 'POST',
            timeoutMs: 6000,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ q: 'test', page: 1, pageSize: 1 })
          });
          const ok = Boolean(extractRows(res.json));
          return { ok, detail: ok ? 'NTRS search endpoint reachable' : 'NTRS returned an unrecognised envelope' };
        } catch (err) { return { ok: false, detail: err.message, code: err.code }; }
      }
      return { ok: true, status: 'ok', detail: 'Endpoint configured; response shape not probed. ' + NOTE };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, reportDoc(payload)); }
  });
}

module.exports = { createNasaNtrsConnector };
