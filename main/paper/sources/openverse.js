/* ============================================================================
   Openverse.

   A CC search index over museum, archive and photo collections. It is the best
   single source for "a scan of aged paper" because it is the only one that
   understands a licence filter natively — and the licence filter is the reason
   this adapter exists: asking Openverse for `cc0,pdm,by,by-sa` is more reliable
   than fetching everything and discarding half of it.

   Endpoint: GET https://api.openverse.org/v1/images/
   Docs:     https://api.openverse.org/v1/
   ========================================================================== */

const { result, emptyEnvelope, failureEnvelope, buildQuery } = require('./normalize');

const ENDPOINT = 'https://api.openverse.org/v1/images/';
/** Licences Flipbook can honour. NC and ND are excluded at the source. */
const LICENSES = 'cc0,pdm,by,by-sa';
const PAGE_SIZE = 24;

function adapt(item, sourceId) {
  if (!item || typeof item !== 'object') return null;
  const preview = item.thumbnail || item.url;
  return result({
    sourceId,
    id: item.id,
    title: item.title,
    creator: item.creator,
    creatorUrl: item.creator_url,
    license: item.license,
    licenseVersion: item.license_version,
    licenseUrl: item.license_url,
    pageUrl: item.foreign_landing_url,
    previewUrl: preview,
    thumbUrl: item.thumbnail || item.url,
    imageUrl: item.url,
    width: item.width,
    height: item.height,
    mime: item.filetype ? `image/${String(item.filetype).replace(/^image\//, '')}` : null,
    bytes: item.filesize,
    tags: Array.isArray(item.tags) ? item.tags.map((tag) => (tag && tag.name) || tag) : [],
    category: item.category && item.category !== 'photograph' ? item.category : null
  });
}

/**
 * @param {object} deps
 * @param {object} deps.http
 */
function createOpenverse({ http, pageSize = PAGE_SIZE } = {}) {
  const sourceId = 'openverse';

  async function search({ query = '', page = 1, category = null, license = null, aspect = null, minWidth = null } = {}) {
    const q = buildQuery(query, category);
    const params = new URLSearchParams({
      q,
      page_size: String(pageSize),
      page: String(Math.max(1, Math.trunc(Number(page) || 1))),
      license: license === 'cc0' ? 'cc0,pdm' : LICENSES,
      mature: 'false'
    });
    if (aspect === 'landscape') params.set('aspect_ratio', 'wide');
    else if (aspect === 'portrait') params.set('aspect_ratio', 'tall');
    else if (aspect === 'square') params.set('aspect_ratio', 'square');
    if (Number.isFinite(minWidth) && minWidth > 0) params.set('size', minWidth >= 1600 ? 'large' : 'medium');

    const url = `${ENDPOINT}?${params.toString()}`;
    try {
      const body = await http.getJson(url, { cacheTtlMs: 10 * 60 * 1000 });
      const raw = Array.isArray(body && body.results) ? body.results : [];
      const results = raw.map((item) => adapt(item, sourceId)).filter(Boolean);
      const total = Number(body && body.result_count) || results.length;
      const pageCount = Number(body && body.page_count) || Math.ceil(total / pageSize) || 1;
      return {
        sourceId,
        query: q,
        page: Number(page) || 1,
        pageSize,
        pageCount,
        total,
        results,
        notice: results.length ? null : 'Openverse has nothing for that query in the licences Flipbook accepts.'
      };
    } catch (err) {
      return failureEnvelope({ sourceId, query: q, page, error: err, pageSize });
    }
  }

  /** The preview and the file are separate URLs, and only the file is imported. */
  function prepare(item) {
    const url = (item && item.imageUrl) || (item && item.previewUrl);
    if (!url) throw new Error('That result has no downloadable image.');
    return { url, fallbackUrl: item.previewUrl || null, mime: item.mime, name: item.title, archive: null };
  }

  return { id: sourceId, search, prepare, resolve: async (item) => prepare(item), emptyEnvelope };
}

module.exports = { createOpenverse, LICENSES, ENDPOINT };
