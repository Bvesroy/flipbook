/* Legal, metadata-only bibliographic interface. No auth/paywall/DRM bypass. */
'use strict';

const S = require('../support');
const ID = 'annas-legal';
const AUTH_ENV = 'ANNAS_LEGAL_METADATA_TOKEN';
const SOURCE_LINK = 'https://annas-archive.org';
const NOTE = 'Metadata-only through an explicitly configured, legally accessible interface. This connector never bypasses authentication, paywalls or DRM; it never resolves a download and emits source/preview links only. Disabled unless enableAnnasLegalMetadata is set in config.';

function unavailable() {
  return {
    ok: false,
    status: 'unavailable',
    availabilityNote: NOTE,
    sourceUrl: SOURCE_LINK,
    detail: `No legal metadata interface configured. Source: ${SOURCE_LINK}. Metadata only; no download path exists in this connector.`
  };
}

function interfaceFor(config, ctx) {
  const injected = config.annasLegalClient || (ctx && ctx.config && ctx.config.annasLegalClient);
  if (injected && typeof injected.search === 'function') return injected;
  const url = config.annasLegalMetadataUrl || (ctx && ctx.config && ctx.config.annasLegalMetadataUrl);
  if (!url || typeof url !== 'string') return null;
  return {
    async search(params) {
      const token = S.envValue(AUTH_ENV, ctx);
      const headers = token ? { authorization: `Bearer ${token}` } : {};
      const res = await S.request(ctx, `${url}?q=${encodeURIComponent(params.query)}&limit=${params.limit}`, { timeoutMs: 8000, headers });
      const rows = Array.isArray(res.json) ? res.json : (res.json && res.json.results);
      if (!Array.isArray(rows)) throw new S.ConnectorError('Unexpected legal metadata response', 'INVALID_RESPONSE');
      return { results: rows };
    }
  };
}

/** A link is a *preview/source* link only if it does not look like a file. */
function safeLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  if (/download|fast-download|\.(pdf|epub|mobi|azw3)(?:$|\?)/i.test(value)) return null;
  return value;
}

function metadataDoc(row) {
  const preview = safeLink(row.previewUrl || row.preview || row.sourceUrl || row.url);
  const source = safeLink(row.sourceUrl || row.url || row.landingUrl) || SOURCE_LINK;
  return {
    id: `${ID}:${row.id || row.md5 || row.title}`,
    kind: 'book',
    title: row.title || '',
    authors: (row.authors || []).map((a) => ({ name: typeof a === 'string' ? a : (a && a.name) || '' })).filter((a) => a.name),
    year: Number(row.year) || null,
    isbn: row.isbn || null,
    sourceName: 'Anna’s Archive (legal metadata)',
    sourceUrl: source,
    sourceCategory: 'books',
    url: source,
    previewUrl: preview,
    downloadUrl: null,
    license: null,
    rights: 'Bibliographic metadata only; consult the linked source for rights',
    availability: 'preview',
    openAccess: false,
    fileFormats: [],
    identifiers: row.md5 ? { md5: String(row.md5) } : {},
    raw: row
  };
}

function createAnnasLegalConnector(options = {}) {
  const config = (options && options.config) || {};
  function legal(ctx) {
    if (config.enableAnnasLegalMetadata !== true && !(ctx && ctx.config && ctx.config.enableAnnasLegalMetadata === true)) return null;
    return interfaceFor(config, ctx);
  }
  return S.makeConnector({
    id: ID,
    name: 'Anna’s Archive (legal metadata)',
    category: 'books',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: true,
    authEnv: AUTH_ENV,
    rateLimit: { requests: 1, perMs: 2000 },
    timeoutMs: 8000,
    enabledByDefault: false,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const iface = legal(ctx);
      if (!iface) {
        const note = unavailable();
        throw new S.ConnectorError(note.detail, 'UNAUTHORIZED', { status: 'unavailable', availabilityNote: note.availabilityNote, sourceUrl: note.sourceUrl });
      }
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const page = await iface.search({ query: text, limit: S.limitFor(query, ctx, 20), page: 1, includeDownloads: false });
      const rows = page && (page.results || page.records);
      if (!Array.isArray(rows)) throw new S.ConnectorError('Unexpected metadata interface response', 'INVALID_RESPONSE');
      const docs = rows.filter((row) => row && typeof row === 'object').map((row) => {
        const doc = S.normalizeRecord(row, ID, metadataDoc(row));
        doc.downloadUrl = null; // hard invariant: no file handle can leave this connector
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), null, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (!legal(ctx)) return unavailable();
      return { ok: true, status: 'ok', detail: 'Legal metadata interface configured; preview/source links only, no download path.' };
    },

    normalize(payload) {
      const doc = S.normalizeRecord(payload, ID, metadataDoc(payload));
      doc.downloadUrl = null;
      return doc;
    }
  });
}

module.exports = { createAnnasLegalConnector, unavailable, safeLink };
