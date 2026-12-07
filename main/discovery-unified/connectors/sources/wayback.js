/* Wayback Machine — CDX snapshot lookup for URLs/domains & Archive.org search for keywords. */
'use strict';

const S = require('../support');

const ID = 'wayback';
const DEFAULT_CDX = 'https://web.archive.org/cdx/search/cdx';
const DEFAULT_SEARCH = 'https://archive.org/advancedsearch.php';
const NOTE = 'Wayback Machine queries CDX snapshots for URL/domain inputs and archive.org metadata for keyword searches; emits preview/source links only.';

function looksLikeUrlOrDomain(text) {
  const q = String(text || '').trim();
  if (!q) return false;
  if (/^https?:\/\//i.test(q)) return true;
  if (/\s/.test(q)) return false;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[:/?#][^\s]*)?$/i.test(q);
}

function isoDate(timestamp) {
  if (!/^\d{14}$/.test(String(timestamp || ''))) return null;
  const ts = String(timestamp);
  const iso = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function describeOriginal(original) {
  try {
    const parsed = new URL(original);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.slice(0, 200);
  } catch (_) {
    return String(original || '').slice(0, 200);
  }
}

function snapshotDoc(timestamp, original, raw) {
  const ts = String(timestamp || '').trim();
  const orig = String(original || '').trim();
  if (!/^\d{14}$/.test(ts) || !/^https?:\/\//i.test(orig)) return null;
  const snapshotUrl = `https://web.archive.org/web/${ts}/${orig}`;
  const publishedAt = isoDate(ts);
  const year = Number(ts.slice(0, 4)) || null;
  const snippet = `Archived snapshot of ${orig} captured ${publishedAt ? publishedAt.slice(0, 10) : ts}.`;

  return {
    id: `${ID}:${ts}:${orig}`,
    kind: 'webpage',
    title: describeOriginal(orig) || orig,
    abstract: snippet,
    description: snippet,
    year,
    publishedAt,
    source: ID,
    sourceName: 'Wayback Machine',
    sourceUrl: snapshotUrl,
    sourceCategory: 'general',
    url: snapshotUrl,
    previewUrl: snapshotUrl,
    availability: 'preview',
    openAccess: false,
    fileFormats: ['html'],
    identifiers: { waybackTimestamp: ts, originalUrl: orig },
    raw: raw || { timestamp: ts, original: orig }
  };
}

function archiveItemDoc(item) {
  const identifier = item && item.identifier ? String(item.identifier).trim() : '';
  if (!identifier) return null;
  const titleRaw = Array.isArray(item.title) ? item.title[0] : item.title;
  const title = String(titleRaw || identifier).replace(/\s+/g, ' ').trim();
  const descRaw = Array.isArray(item.description) ? item.description.join(' ') : item.description;
  const description = String(descRaw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const creators = Array.isArray(item.creator) ? item.creator : (item.creator ? [item.creator] : []);
  const authors = creators.map((c) => ({ name: String(c || '').trim() })).filter((a) => a.name);
  const itemUrl = `https://archive.org/details/${encodeURIComponent(identifier)}`;
  const media = String(item.mediatype || '').toLowerCase();
  const kind = media === 'texts' ? 'book' : (media === 'audio' ? 'audio' : (media === 'image' ? 'image' : 'document'));
  const year = Number(item.year) || (item.date ? (Number(String(item.date).slice(0, 4)) || null) : null);

  return {
    id: `${ID}:item:${identifier}`,
    kind,
    title,
    authors,
    year: Number.isFinite(year) && year > 0 ? year : null,
    publishedAt: typeof item.date === 'string' ? item.date : null,
    abstract: description,
    description,
    source: ID,
    sourceName: 'Wayback Machine',
    sourceUrl: itemUrl,
    sourceCategory: 'general',
    url: itemUrl,
    previewUrl: itemUrl,
    thumbnailUrl: `https://archive.org/services/img/${encodeURIComponent(identifier)}`,
    availability: 'preview',
    openAccess: false,
    fileFormats: ['html'],
    identifiers: { archiveIdentifier: identifier },
    raw: item
  };
}

function parseCdxOrAvailable(json, limit) {
  const docs = [];
  if (Array.isArray(json)) {
    const hasHeader = Array.isArray(json[0]) && String(json[0][0]) === 'timestamp';
    for (let i = hasHeader ? 1 : 0; i < json.length && docs.length < limit; i += 1) {
      const row = json[i];
      if (!Array.isArray(row)) continue;
      const mapped = snapshotDoc(row[0], row[1], { timestamp: row[0], original: row[1], row });
      if (mapped) docs.push(mapped);
    }
    return docs;
  }
  const closest = json && json.archived_snapshots && json.archived_snapshots.closest;
  if (closest && closest.available && closest.url) {
    const match = /\/web\/(\d{14})\/(.+)$/.exec(closest.url);
    const ts = closest.timestamp || (match && match[1]);
    const orig = (match && match[2]) || json.url;
    const mapped = snapshotDoc(ts, orig, closest);
    if (mapped) docs.push(mapped);
  }
  return docs;
}

function createWaybackConnector(options = {}) {
  const config = (options && options.config) || {};
  const cdxApi = config.waybackCdxApi || DEFAULT_CDX;
  const searchApi = config.archiveSearchApi || DEFAULT_SEARCH;

  return S.makeConnector({
    id: ID,
    name: 'Wayback Machine',
    category: 'general',
    capabilities: ['search', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 1, perMs: 1000 },
    timeoutMs: 10000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const limit = Math.min(S.limitFor(query, ctx, 10), 50);

      if (looksLikeUrlOrDomain(text)) {
        const url = `${cdxApi}?url=${encodeURIComponent(text)}&output=json&filter=statuscode:200&collapse=urlkey&fl=timestamp,original&limit=${limit}`;
        const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 10000 });
        const mapped = parseCdxOrAvailable(res.json, limit);
        const docs = mapped.map((item) => {
          const doc = S.normalizeRecord(item.raw, ID, Object.assign({}, item, { endpoint: url }));
          doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
          return doc;
        });
        if (docs.length) yield docs;
        return;
      }

      const params = new URLSearchParams({
        q: text,
        output: 'json',
        rows: String(limit)
      });
      const url = `${searchApi}?${params.toString()}&fl[]=identifier,title,creator,date,year,description,mediatype`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 10000 });
      const rawDocs = res.json && res.json.response && Array.isArray(res.json.response.docs)
        ? res.json.response.docs
        : [];
      const docs = [];
      for (const row of rawDocs) {
        if (docs.length >= limit) break;
        const mapped = archiveItemDoc(row);
        if (!mapped) continue;
        const doc = S.normalizeRecord(row, ID, Object.assign({}, mapped, { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
        docs.push(doc);
      }
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `https://archive.org/wayback/available?url=example.com`, { timeoutMs: 5000 });
          return { ok: true, detail: 'Wayback Machine API reachable' };
        } catch (err) {
          return { ok: false, detail: err.message, code: err.code };
        }
      }
      return { ok: true, status: 'ok', detail: 'Public Wayback Machine API configured; network not probed. ' + NOTE };
    },

    normalize(payload) {
      if (Array.isArray(payload)) {
        const mapped = snapshotDoc(payload[0], payload[1], { timestamp: payload[0], original: payload[1], row: payload });
        return S.normalizeRecord({ timestamp: payload[0], original: payload[1], row: payload }, ID, mapped || { row: payload });
      }
      if (payload && payload.identifier) {
        const mapped = archiveItemDoc(payload);
        return S.normalizeRecord(payload, ID, mapped || payload);
      }
      return S.normalizeRecord(payload, ID, payload);
    }
  });
}

module.exports = { createWaybackConnector, looksLikeUrlOrDomain };
