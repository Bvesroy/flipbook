/* ============================================================================
   Wikimedia Commons.

   The largest CC corpus of scanned paper that exists: manuscript leaves, ledger
   pages, marbled endpapers, foxed title pages. The API is a MediaWiki generator
   query, and the licence arrives inside `extmetadata`, as an HTML-ish blob.

   Two details this adapter has to get right:

     - The Commons `extmetadata` licence fields are free text. `LicenseShortName`
       may say `CC BY-SA 4.0`, `Cc-zero`, `Public domain`, or `PD-old-100`. The
       licence module recognises all of those; this adapter passes the raw values
       through rather than guessing here.
     - A Commons file can be enormous. The thumbnail width is requested
       explicitly and the original is fetched only after the byte check.
   ========================================================================== */

const { result, failureEnvelope, buildQuery, SOURCE_BY_ID } = require('./normalize');

const ENDPOINT = 'https://commons.wikimedia.org/w/api.php';
const PAGE_SIZE = 24;
/** Thumbnail width the grid asks for; big enough for a retina tile. */
const THUMB_WIDTH = 480;

function firstValue(extmetadata, key) {
  const entry = extmetadata && extmetadata[key];
  if (!entry) return null;
  const value = typeof entry === 'object' && 'value' in entry ? entry.value : entry;
  return value == null ? null : String(value);
}

function adapt(page, sourceId) {
  const info = page && Array.isArray(page.imageinfo) ? page.imageinfo[0] : null;
  if (!info) return null;
  const meta = info.extmetadata || {};
  const title = firstValue(meta, 'ObjectName') || page.title || '';
  const tags = [];
  const categories = firstValue(meta, 'Categories');
  if (categories) for (const raw of categories.split('|')) if (raw) tags.push(raw.replace(/_/g, ' '));
  return result({
    sourceId,
    id: page.pageid == null ? info.descriptionurl : page.pageid,
    title: title.replace(/^File:/i, ''),
    creator: firstValue(meta, 'Artist') || firstValue(meta, 'Credit'),
    license: firstValue(meta, 'LicenseShortName') || firstValue(meta, 'UsageTerms'),
    licenseUrl: firstValue(meta, 'LicenseUrl'),
    pageUrl: info.descriptionurl,
    previewUrl: info.thumburl || info.url,
    thumbUrl: info.thumburl || info.url,
    imageUrl: info.url,
    width: info.width,
    height: info.height,
    mime: info.mime,
    bytes: info.size,
    tags
  });
}

function createWikimedia({ http, pageSize = PAGE_SIZE } = {}) {
  const sourceId = 'wikimedia';

  async function search({ query = '', page = 1, category = null } = {}) {
    const q = buildQuery(query, category);
    const pageNumber = Math.max(1, Math.trunc(Number(page) || 1));
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      // `filetype:bitmap` keeps PDFs, DJVUs and videos out of a texture grid.
      gsrsearch: `${q} filetype:bitmap`,
      gsrnamespace: '6',
      gsrlimit: String(pageSize),
      gsroffset: String((pageNumber - 1) * pageSize),
      generator: 'search',
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: String(THUMB_WIDTH),
      origin: '*'
    });
    const url = `${ENDPOINT}?${params.toString()}`;
    try {
      const body = await http.getJson(url, { cacheTtlMs: 10 * 60 * 1000 });
      const pages = body && body.query && Array.isArray(body.query.pages) ? body.query.pages : [];
      const results = pages.map((entry) => adapt(entry, sourceId)).filter(Boolean);
      const total = Number(body && body.query && body.query.searchinfo && body.query.searchinfo.totalhits) || results.length;
      return {
        sourceId,
        query: q,
        page: pageNumber,
        pageSize,
        pageCount: Math.max(1, Math.ceil(total / pageSize)),
        total,
        results,
        notice: results.length ? null : 'Commons has no bitmap matching that query.'
      };
    } catch (err) {
      return failureEnvelope({ sourceId, query: q, page: pageNumber, error: err, pageSize });
    }
  }

  function prepare(item) {
    const url = (item && item.imageUrl) || (item && item.previewUrl);
    if (!url) throw new Error('That Commons file has no image URL.');
    return { url, fallbackUrl: item.previewUrl || null, mime: item.mime, name: item.title, archive: null };
  }

  return { id: sourceId, search, prepare, label: SOURCE_BY_ID.get(sourceId).label, resolve: async (item) => prepare(item) };
}

module.exports = { createWikimedia, ENDPOINT, THUMB_WIDTH };
