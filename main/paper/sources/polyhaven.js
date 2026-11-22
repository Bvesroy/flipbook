/* ============================================================================
   Poly Haven.

   A small, hand-made, entirely CC0 library. Its API is keyless but asks that
   every client name itself in a User-Agent — the shared HTTP client already
   sends one — and asks for visible credit where the content is shown to people,
   which the source chip in the UI provides.

   API: GET https://api.polyhaven.com/assets?type=textures
        GET https://api.polyhaven.com/files/<id>
        GET https://cdn.polyhaven.com/asset_img/thumbs/<id>.png?width=320...
   Docs: https://polyhaven.com/our-api
   ========================================================================== */

const { result, failureEnvelope, matchesCategory, looksLikePaper } = require('./normalize');

const ASSETS = 'https://api.polyhaven.com/assets';
const FILES = 'https://api.polyhaven.com/files/';
const THUMBS = 'https://cdn.polyhaven.com/asset_img/thumbs';
const PAGE_SIZE = 24;
const ASSET_TTL_MS = 60 * 60 * 1000;
/** Preference order for a page background: mid resolution, JPG. */
const RESOLUTIONS = ['2k', '1k', '4k', '8k'];

function thumbUrl(id, width = 320) {
  return `${THUMBS}/${encodeURIComponent(id)}.png?width=${width}&height=${width}&format=webp`;
}

function adapt(id, asset, sourceId) {
  if (!asset) return null;
  const tags = Array.isArray(asset.tags) ? asset.tags.filter(Boolean) : [];
  const category = String(asset.category || '');
  return result({
    sourceId,
    id,
    title: asset.name || id,
    creator: asset.authors ? Object.keys(asset.authors).join(', ') : 'Poly Haven',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    pageUrl: `https://polyhaven.com/a/${encodeURIComponent(id)}`,
    previewUrl: asset.thumbnail_url || thumbUrl(id, 320),
    thumbUrl: asset.thumbnail_url || thumbUrl(id, 320),
    width: Array.isArray(asset.dimensions) ? asset.dimensions[0] : null,
    height: Array.isArray(asset.dimensions) ? asset.dimensions[1] : null,
    mime: 'image/jpeg',
    tags: [...tags, ...category.split('/')].filter(Boolean),
    category: null,
    kind: 'material'
  });
}

/** Walk the files tree for the diffuse/colour map at the best available size. */
function pickDiffuse(files) {
  if (!files || typeof files !== 'object') return null;
  const mapKeys = Object.keys(files);
  const diffuseKey = mapKeys.find((key) => /^diff(use)?$/i.test(key))
    || mapKeys.find((key) => /^colou?r$/i.test(key))
    || mapKeys[0];
  const byResolution = files[diffuseKey];
  if (!byResolution || typeof byResolution !== 'object') return null;
  const resolutionKeys = Object.keys(byResolution);
  const ordered = [
    ...RESOLUTIONS.filter((value) => resolutionKeys.includes(value)),
    ...resolutionKeys.filter((value) => !RESOLUTIONS.includes(value))
  ];
  for (const resolution of ordered) {
    const formats = byResolution[resolution];
    if (!formats || typeof formats !== 'object') continue;
    for (const format of ['jpg', 'jpeg', 'png']) {
      const entry = formats[format];
      if (!entry || !entry.url) continue;
      return { url: entry.url, mime: format === 'png' ? 'image/png' : 'image/jpeg', resolution, size: entry.size || null };
    }
  }
  return null;
}

function createPolyHaven({ http, pageSize = PAGE_SIZE } = {}) {
  const sourceId = 'polyhaven';

  async function allTextures() {
    const body = await http.getJson(`${ASSETS}?type=textures`, { cacheTtlMs: ASSET_TTL_MS });
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Poly Haven answered with an unexpected shape.');
    }
    return body;
  }

  async function search({ query = '', page = 1, category = null } = {}) {
    try {
      const assets = await allTextures();
      const needle = String(query || '').trim().toLowerCase();
      const entries = Object.entries(assets)
        .map(([id, asset]) => adapt(id, asset, sourceId))
        .filter(Boolean)
        .filter((item) => (needle ? `${item.title} ${item.tags.join(' ')}`.toLowerCase().includes(needle) : true))
        .filter((item) => matchesCategory(item, category))
        // Paper-adjacent surfaces first, then the rest of the library: a texture
        // grid for a notebook should not open on a rock.
        .sort((a, b) => Number(looksLikePaper(b)) - Number(looksLikePaper(a)));

      const pageNumber = Math.max(1, Math.trunc(Number(page) || 1));
      const slice = entries.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      return {
        sourceId,
        query: needle,
        page: pageNumber,
        pageSize,
        pageCount: Math.max(1, Math.ceil(entries.length / pageSize)),
        total: entries.length,
        results: slice,
        notice: slice.length ? null : 'Poly Haven has no texture matching that filter.'
      };
    } catch (err) {
      return failureEnvelope({ sourceId, query, page, error: err, pageSize });
    }
  }

  async function prepare(item) {
    const body = await http.getJson(`${FILES}${encodeURIComponent(item.id)}`, { cacheTtlMs: ASSET_TTL_MS });
    const chosen = pickDiffuse(body);
    if (!chosen) throw new Error('Poly Haven did not offer a colour map for that texture.');
    return { url: chosen.url, mime: chosen.mime, name: item.title, archive: null };
  }

  return { id: sourceId, search, prepare, resolve: prepare };
}

module.exports = { createPolyHaven, pickDiffuse, thumbUrl, ASSETS, FILES };
