/* Google Books volumes API — metadata and preview/source links only. */
'use strict';

const S = require('../support');
const ID = 'googlebooks';
const NOTE = 'Google Books volumes API: bibliographic metadata and preview/source links only; no full text. Unkeyed low-volume access is quota-limited. The legacy books.js source owns the unaliased id; the registry aliases this direct connector.';

function volumeDoc(volume) {
  const info = volume.volumeInfo || {};
  const raw = volume;
  const ids = Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : [];
  const isbn = (ids.find((x) => x && x.type === 'ISBN_13') || ids.find((x) => x && x.type === 'ISBN_10') || {}).identifier || null;
  return S.normalizeRecord(raw, ID, {
    id: `${ID}:${volume.id}`,
    kind: 'book',
    title: info.title || '',
    subtitle: info.subtitle || null,
    authors: (info.authors || []).map((name) => ({ name })),
    year: info.publishedDate ? Number(String(info.publishedDate).slice(0, 4)) || null : null,
    publishedAt: info.publishedDate || null,
    abstract: info.description ? String(info.description).replace(/<[^>]+>/g, ' ').trim() : '',
    description: info.description ? String(info.description).replace(/<[^>]+>/g, ' ').trim() : '',
    sourceName: 'Google Books',
    sourceUrl: info.infoLink || info.canonicalVolumeLink || `https://books.google.com/books?id=${encodeURIComponent(volume.id || '')}`,
    sourceCategory: 'books',
    isbn,
    url: info.infoLink || info.canonicalVolumeLink || null,
    previewUrl: info.previewLink || null,
    thumbnailUrl: info.imageLinks && (info.imageLinks.thumbnail || info.imageLinks.smallThumbnail) || null,
    keywords: Array.isArray(info.categories) ? info.categories : [],
    language: info.language || null,
    availability: 'preview',
    openAccess: false,
    fileFormats: []
  });
}

function createGoogleBooksConnector(options = {}) {
  const config = (options && options.config) || {};
  return S.makeConnector({
    id: ID,
    name: 'Google Books (direct)',
    category: 'books',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 10, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: false,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const limit = S.limitFor(query, ctx, 20);
      const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(text)}&maxResults=${Math.min(limit, 40)}`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      if (!res.json || !Array.isArray(res.json.items)) throw new S.ConnectorError('Unexpected volumes response', 'INVALID_RESPONSE');
      const docs = res.json.items.filter((v) => v && v.volumeInfo && v.volumeInfo.title).map(volumeDoc);
      for (const doc of docs) {
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
      }
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, 'https://www.googleapis.com/books/v1/volumes?q=test&maxResults=1', { timeoutMs: 5000 });
          return { ok: true, detail: 'Volumes API reachable' };
        } catch (err) {
          return { ok: false, detail: err.message, code: err.code };
        }
      }
      return { ok: true, status: 'ok', detail: 'No credential required; network not probed. ' + NOTE };
    },

    normalize(payload) { return volumeDoc(payload); }
  });
}

module.exports = { createGoogleBooksConnector };
