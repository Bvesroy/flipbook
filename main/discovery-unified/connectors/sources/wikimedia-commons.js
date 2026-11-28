/* Wikimedia Commons — per-file licensed metadata and links, never a download. */
'use strict';

const S = require('../support');
const ID = 'wikimedia-commons';
const API = 'https://commons.wikimedia.org/w/api.php';
const NOTE = 'Commons files carry per-file licences read from extmetadata. This connector emits source/preview links only; it never downloads a file and never assumes a licence when extmetadata is absent.';

function licenseOf(info) {
  const ext = (info && info.extmetadata) || {};
  const value = ext.LicenseShortName && ext.LicenseShortName.value;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function fileDoc(page) {
  const info = (page.imageinfo && page.imageinfo[0]) || {};
  const licenseValue = licenseOf(info);
  const url = info.descriptionurl || info.url || '';
  return {
    id: `${ID}:${page.pageid || page.title}`,
    kind: 'image',
    title: page.title || '',
    description: info.extmetadata && info.extmetadata.ImageDescription && info.extmetadata.ImageDescription.value || '',
    sourceName: 'Wikimedia Commons',
    sourceUrl: url,
    sourceCategory: 'general',
    url: url || null,
    previewUrl: info.thumburl || info.url || null,
    thumbnailUrl: info.thumburl || null,
    license: licenseValue,
    rights: licenseValue ? `Per-file licence: ${licenseValue}` : null,
    availability: licenseValue ? 'open_access' : 'unknown',
    openAccess: Boolean(licenseValue),
    fileFormats: [],
    identifiers: page.pageid ? { commonsPageId: String(page.pageid) } : {},
    raw: page
  };
}

function createWikimediaCommonsConnector(options = {}) {
  const config = (options && options.config) || {};
  const api = config.commonsApi || API;
  return S.makeConnector({
    id: ID,
    name: 'Wikimedia Commons',
    category: 'general',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 1, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const url = `${api}?action=query&generator=search&gsrsearch=${encodeURIComponent(text)}`
        + `&gsrnamespace=6&gsrlimit=${S.limitFor(query, ctx, 20)}`
        + '&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=400&format=json&formatversion=2';
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      const pages = res.json && res.json.query && res.json.query.pages;
      if (!Array.isArray(pages)) throw new S.ConnectorError('Unexpected Commons search response', 'INVALID_RESPONSE');
      const docs = pages.filter((page) => page && Array.isArray(page.imageinfo) && page.imageinfo.length).map((page) => {
        const doc = S.normalizeRecord(page, ID, Object.assign({}, fileDoc(page), { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${api}?action=query&meta=siteinfo&format=json`, { timeoutMs: 5000 });
          return { ok: true, detail: 'Commons API reachable' };
        } catch (err) { return { ok: false, detail: err.message, code: err.code }; }
      }
      return { ok: true, status: 'ok', detail: 'Public API configured; network not probed. ' + NOTE };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, fileDoc(payload)); }
  });
}

module.exports = { createWikimediaCommonsConnector };
