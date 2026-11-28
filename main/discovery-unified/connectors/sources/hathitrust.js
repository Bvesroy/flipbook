/* HathiTrust — authorized-only identifier lookup; unavailable without a credential. */
'use strict';

const S = require('../support');
const ID = 'hathitrust';
const AUTH_ENV = 'HATHITRUST_API_KEY';
const NOTE = 'HathiTrust Bib API is identifier-based and authorized-use only. Without a configured HATHITRUST_API_KEY this connector is unavailable and fabricates nothing. With a credential it queries brief bibliographic records only; no full text is fetched and no access-control or paywall bypass is attempted.';
const SOURCE_LINK = 'https://catalog.hathitrust.org';

function credential(ctx) {
  return S.envValue(AUTH_ENV, ctx) || S.envValue('HATHITRUST_API_TOKEN', ctx);
}

function unavailable(ctx) {
  const detail = `HathiTrust requires a configured ${AUTH_ENV}; source link: ${SOURCE_LINK}. ${NOTE}`;
  if (ctx && ctx.connectorId === ID) return detail;
  return detail;
}

function identifierOf(text) {
  const isbn = /(?:^|\s)(97[89]\d{10}|\d{9}[\dXx])/.exec(text);
  if (isbn) return { type: 'isbn', value: isbn[1] };
  const oclc = /(?:^|\s)(?:oclc[:#]?\s*)?(\d{7,10})/i.exec(text);
  if (oclc) return { type: 'oclc', value: oclc[1] };
  const lccn = /lccn[:#]?\s*([0-9]{4,8})/i.exec(text);
  if (lccn) return { type: 'lccn', value: lccn[1] };
  return null;
}

function recordDoc(record, key) {
  const meta = record && record.metadata ? record.metadata : record;
  const title = meta && (meta.title || (meta.titles && meta.titles[0])) || '';
  return {
    id: `${ID}:${key.type}:${key.value}`,
    kind: 'book',
    title: String(title),
    authors: Array.isArray(meta && meta.authors) ? meta.authors.map((a) => ({ name: String(a) })) : [],
    sourceName: 'HathiTrust',
    sourceUrl: `${SOURCE_LINK}/Record/${encodeURIComponent(key.value)}`,
    sourceCategory: 'books',
    url: `${SOURCE_LINK}/Record/${encodeURIComponent(key.value)}`,
    identifiers: { [key.type]: String(key.value) },
    availability: 'restricted',
    openAccess: false,
    license: null,
    rights: 'Access governed by HathiTrust authorization; this connector exposes metadata only',
    fileFormats: [],
    raw: record
  };
}

function createHathiTrustConnector(options = {}) {
  const config = (options && options.config) || {};
  return S.makeConnector({
    id: ID,
    name: 'HathiTrust (authorized)',
    category: 'books',
    capabilities: ['metadata', 'preview'],
    requiresAuth: true,
    authEnv: AUTH_ENV,
    rateLimit: { requests: 2, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: false,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      if (!credential(ctx)) {
        throw new S.ConnectorError(unavailable(ctx), 'UNAUTHORIZED', { status: 'unavailable', availabilityNote: NOTE, sourceUrl: SOURCE_LINK });
      }
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      const key = identifierOf(text);
      // The Bib API has no keyword search; returning nothing here is honest.
      if (!key) return;
      await S.waitForSlot(ctx, ID);
      const endpoint = `${SOURCE_LINK}/api/volumes/brief/${key.type}/${encodeURIComponent(key.value)}.json`;
      const res = await S.request(ctx, endpoint, {
        timeoutMs: Number(ctx && ctx.timeoutMs) || 8000,
        headers: { authorization: `Bearer ${credential(ctx)}` }
      });
      if (!res.json || typeof res.json !== 'object') throw new S.ConnectorError('Unexpected HathiTrust response', 'INVALID_RESPONSE');
      const records = Object.keys(res.json.records || res.json).map((k) => res.json.records[k] || res.json[k]).filter((r) => r && typeof r === 'object');
      const docs = records.map((record) => {
        const doc = S.normalizeRecord(record, ID, Object.assign({}, recordDoc(record, key), { endpoint }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), endpoint, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (!credential(ctx)) return { ok: false, status: 'unavailable', availabilityNote: NOTE, detail: unavailable(ctx), sourceUrl: SOURCE_LINK };
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${SOURCE_LINK}/api/volumes/brief/status.json`, { timeoutMs: 5000 });
          return { ok: true, detail: 'Credential present; Bib API reachable' };
        } catch (err) { return { ok: false, status: 'unavailable', detail: err.message, code: err.code, availabilityNote: NOTE }; }
      }
      return { ok: true, status: 'ok', detail: 'Credential configured; no identifier lookup or network probe performed.' };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, recordDoc(payload, identifierOf(payload && payload.title ? payload.title : '') || { type: 'isbn', value: 'unknown' })); }
  });
}

module.exports = { createHathiTrustConnector, unavailable };
