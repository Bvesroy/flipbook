/* ============================================================================
   Unsplash.

   Photography, not scans: the useful results are camera shots of paper on a
   desk. The API needs a free access key, so this source can be present and
   unconfigured at the same time, and the UI has to say which it is rather than
   showing an empty grid.

   Two rules from the Unsplash guidelines that are implemented here, not merely
   documented:

     - `links.download_location` must be hit when a photo is downloaded for use.
       That is what the counter on the photographer's page counts.
     - The photographer and Unsplash must be credited where the photo is shown.
       `attribution` carries both into the library row and the UI.

   API: GET https://api.unsplash.com/search/photos
   Docs: https://unsplash.com/documentation
   ========================================================================== */

const { result, failureEnvelope, buildQuery } = require('./normalize');

const ENDPOINT = 'https://api.unsplash.com/search/photos';
const PAGE_SIZE = 24;

function adapt(photo, sourceId) {
  if (!photo || typeof photo !== 'object') return null;
  const urls = photo.urls || {};
  const user = photo.user || {};
  return result({
    sourceId,
    id: photo.id,
    title: photo.description || photo.alt_description || 'Paper photograph',
    creator: user.name || user.username,
    creatorUrl: user.links && user.links.html,
    license: 'Unsplash License',
    licenseUrl: 'https://unsplash.com/license',
    pageUrl: photo.links && photo.links.html,
    previewUrl: urls.small || urls.regular,
    thumbUrl: urls.thumb || urls.small,
    imageUrl: urls.full || urls.regular,
    width: photo.width,
    height: photo.height,
    mime: 'image/jpeg',
    tags: Array.isArray(photo.tags) ? photo.tags.map((tag) => (tag && tag.title) || tag) : []
  });
}

/**
 * @param {object} deps
 * @param {object} deps.http
 * @param {Function} deps.accessKey  returns the key, or null when unconfigured
 */
function createUnsplash({ http, accessKey = async () => null, pageSize = PAGE_SIZE } = {}) {
  const sourceId = 'unsplash';

  async function search({ query = '', page = 1, category = null, aspect = null } = {}) {
    let key = null;
    try {
      key = await accessKey();
    } catch (_) {
      key = null;
    }
    if (!key) {
      return {
        sourceId,
        query: buildQuery(query, category),
        page: 1,
        pageSize,
        pageCount: 0,
        total: 0,
        results: [],
        notice: 'Unsplash needs a free access key. Add one in Paper → Sources and the results appear here.',
        needsKey: true
      };
    }
    const q = buildQuery(query, category);
    const params = new URLSearchParams({
      query: q,
      per_page: String(pageSize),
      page: String(Math.max(1, Math.trunc(Number(page) || 1))),
      content_filter: 'high'
    });
    if (aspect === 'landscape') params.set('orientation', 'landscape');
    else if (aspect === 'portrait') params.set('orientation', 'portrait');
    else if (aspect === 'square') params.set('orientation', 'squarish');

    try {
      const body = await http.getJson(`${ENDPOINT}?${params.toString()}`, {
        headers: { authorization: `Client-ID ${key}` },
        cacheTtlMs: 10 * 60 * 1000
      });
      const raw = Array.isArray(body && body.results) ? body.results : [];
      const results = raw.map((photo) => adapt(photo, sourceId)).filter(Boolean);
      // Keep the download trigger for the moment of import, not of search.
      return {
        sourceId,
        query: q,
        page: Number(page) || 1,
        pageSize,
        pageCount: Number(body && body.total_pages) || 1,
        total: Number(body && body.total) || results.length,
        results,
        notice: results.length ? null : 'Unsplash has nothing for that query.'
      };
    } catch (err) {
      return failureEnvelope({ sourceId, query: q, page, error: err, pageSize });
    }
  }

  /** The download endpoint counts usage. It is called once, before the bytes. */
  async function registerDownload(item) {
    let key = null;
    try {
      key = await accessKey();
    } catch (_) {
      return false;
    }
    if (!key || !item || !item.id) return false;
    try {
      await http.fetchBytes(`https://api.unsplash.com/photos/${encodeURIComponent(item.id)}/download`, {
        headers: { authorization: `Client-ID ${key}` },
        retries: 0,
        timeoutMs: 8000,
        maxBytes: 64 * 1024
      });
      return true;
    } catch (_) {
      // A missed counter is not a reason to refuse the reader their texture.
      return false;
    }
  }

  function prepare(item) {
    const url = (item && item.imageUrl) || (item && item.previewUrl);
    if (!url) throw new Error('That photograph has no full-size file.');
    return { url, fallbackUrl: item.previewUrl || null, mime: 'image/jpeg', name: item.title, archive: null };
  }

  return { id: sourceId, search, prepare, resolve: prepare, registerDownload };
}

module.exports = { createUnsplash, ENDPOINT };
