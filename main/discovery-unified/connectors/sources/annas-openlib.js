/* Anna's Archive / OpenlibExtended — delegates to injected local annasService. */
'use strict';

const S = require('../support');

const ID = 'annas-openlib';
const NAME = "Anna's Archive / OpenlibExtended";
const SOURCE_NAME = "Anna's Archive (OpenlibExtended)";
const NOTE = "Searches Anna's Archive / OpenlibExtended through the configured local acquisition service when an account key is present. Emits bibliographic metadata and preview links; unavailable without an active service and key.";

function resolveService(config, ctx) {
  return (ctx && ctx.annasService) ||
    (ctx && ctx.config && ctx.config.annasService) ||
    (config && config.annasService) ||
    null;
}

function normalizeAuthors(row) {
  if (Array.isArray(row && row.authors)) {
    return row.authors
      .map((a) => (typeof a === 'string' ? { name: a.trim() } : (a && a.name ? { name: String(a.name).trim() } : null)))
      .filter((a) => a && a.name);
  }
  if (row && typeof row.author === 'string' && row.author.trim()) {
    return [{ name: row.author.trim() }];
  }
  return [];
}

function normalizeFormats(row) {
  if (Array.isArray(row && row.fileFormats) && row.fileFormats.length) {
    return row.fileFormats.filter((f) => typeof f === 'string' && f).map((f) => f.replace(/^\./, '').toLowerCase());
  }
  const single = row && (row.format || row.extension);
  if (typeof single === 'string' && single.trim()) {
    return [single.trim().replace(/^\./, '').toLowerCase()];
  }
  return [];
}

function recordDoc(row) {
  const md5 = row && row.md5 ? String(row.md5).trim() : null;
  const isbn = (row && (row.isbn || (row.metadata && row.metadata.isbn))) || null;
  const url = (row && (row.sourceUrl || row.url)) || (md5 ? `https://annas-archive.org/md5/${encodeURIComponent(md5)}` : null);
  const previewUrl = (row && row.previewUrl) || url;
  const thumbnailUrl = (row && (row.thumbnailUrl || row.coverUrl)) || null;
  const yearNum = Number(row && row.year);
  const year = Number.isFinite(yearNum) && yearNum > 0 ? Math.trunc(yearNum) : null;
  const description = (row && (row.description || (row.metadata && row.metadata.description))) || '';
  const identifiers = {};
  if (md5) identifiers.md5 = md5;
  if (isbn) identifiers.isbn = String(isbn);

  return {
    id: `${ID}:${md5 || (row && row.id) || (row && row.title) || 'record'}`,
    kind: 'book',
    title: (row && row.title) || '',
    authors: normalizeAuthors(row),
    year,
    isbn: isbn ? String(isbn) : null,
    abstract: description,
    description,
    source: ID,
    sourceName: SOURCE_NAME,
    sourceUrl: url || 'https://annas-archive.org',
    sourceCategory: 'books',
    url,
    previewUrl,
    downloadUrl: null,
    thumbnailUrl,
    fileFormats: normalizeFormats(row),
    availability: 'preview',
    openAccess: false,
    identifiers,
    raw: row
  };
}

function unavailableError(message) {
  return new S.ConnectorError(message || NOTE, 'UNAUTHORIZED', {
    status: 'unavailable',
    availabilityNote: NOTE
  });
}

function createAnnasOpenlibConnector(options = {}) {
  const config = (options && options.config) || {};

  const connector = S.makeConnector({
    id: ID,
    name: NAME,
    category: 'books',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: true,
    authEnv: null,
    rateLimit: { requests: 1, perMs: 1000 },
    timeoutMs: 12000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const service = resolveService(config, ctx);
      if (!service || typeof service.search !== 'function') {
        throw unavailableError("Anna's Archive / OpenlibExtended service is not configured or ready.");
      }
      if (typeof service.keyStatus === 'function') {
        let ks = null;
        try { ks = await service.keyStatus(); } catch (_) { ks = null; }
        if (ks && ks.configured === false) {
          throw unavailableError(ks.message || "Anna's Archive account key is not configured.");
        }
      }
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const limit = Math.min(S.limitFor(query, ctx, 20), 50);

      let response;
      try {
        response = await service.search({ query: text, limit });
      } catch (err) {
        if (err && (err.code === 'auth' || err.status === 401 || err.code === 'UNAUTHORIZED')) {
          throw unavailableError(err.message || "Anna's Archive authentication required.");
        }
        if (err instanceof S.ConnectorError) throw err;
        throw new S.ConnectorError(err && err.message ? err.message : "Anna's Archive search failed", 'UPSTREAM');
      }

      const rows = Array.isArray(response)
        ? response
        : (response && Array.isArray(response.results) ? response.results : null);
      if (!rows) throw new S.ConnectorError("Unexpected Anna's Archive response", 'INVALID_RESPONSE');

      const docs = rows
        .filter((row) => row && typeof row === 'object' && row.title)
        .map((row) => {
          const doc = S.normalizeRecord(row, ID, recordDoc(row));
          doc.provenance = S.provenance(S.childCtx(ctx, ID, query), null, NOTE);
          return doc;
        });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      const service = resolveService(config, ctx);
      if (!service || typeof service.search !== 'function') {
        return {
          ok: false,
          status: 'unavailable',
          availabilityNote: NOTE,
          detail: "Anna's Archive / OpenlibExtended service is not configured."
        };
      }
      if (typeof service.keyStatus === 'function') {
        try {
          const ks = await service.keyStatus();
          if (ks && ks.configured === false) {
            return {
              ok: false,
              status: 'unavailable',
              availabilityNote: NOTE,
              detail: ks.message || "Anna's Archive account key is not configured."
            };
          }
        } catch (err) {
          return { ok: false, status: 'unavailable', availabilityNote: NOTE, detail: err.message };
        }
      }
      return { ok: true, status: 'ok', detail: "Anna's Archive / OpenlibExtended service ready." };
    },

    normalize(payload) {
      return S.normalizeRecord(payload, ID, recordDoc(payload));
    }
  });

  connector.isEnabled = (settings, _secrets, _overrides, ctx) => Boolean(
    resolveService(config, ctx) || (settings && settings.annasService)
  );

  return connector;
}

module.exports = { createAnnasOpenlibConnector };
