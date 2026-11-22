/* ============================================================================
   ambientCG.

   CC0 PBR materials. Everything is a texture *set*: the download is a ZIP that
   holds `_Color`, `_NormalGL`, `_Roughness`, `_Displacement` and a preview. For
   paper, the colour map is the paper — the rest describes a surface under light
   the page never sees — so the import extracts `_Color` and discards the rest.

   API: GET https://ambientcg.com/api/v2/full_json
        ?type=Material&q=paper&limit=24&offset=0
        &include=downloadData,previewData,displayData,tagData
   Docs: https://docs.ambientcg.com/api/v2/full_json/
   ========================================================================== */

const { result, failureEnvelope, buildQuery } = require('./normalize');

const ENDPOINT = 'https://ambientcg.com/api/v2/full_json';
const PAGE_SIZE = 24;
/** Prefer the 1K set: a page background is not a 8K hero render. */
const RESOLUTION_PREFERENCE = ['1K-JPG', '1K-PNG', '2K-JPG', '2K-PNG'];

/** ambientCG returns previews as a map of `"256-PNG" -> url`. */
function pickPreview(previewImage) {
  if (!previewImage || typeof previewImage !== 'object') return { preview: null, thumb: null };
  const keys = Object.keys(previewImage);
  const bySize = (size, format) => keys.find((key) => key.startsWith(String(size)) && key.includes(format));
  const preview = previewImage[bySize(512, 'PNG')] || previewImage[bySize(1024, 'PNG')] || previewImage[keys[0]];
  const thumb = previewImage[bySize(256, 'PNG')] || previewImage[bySize(512, 'PNG')] || preview;
  return { preview, thumb };
}

/** Walk the download tree without assuming more than one level of shape. */
function downloadCandidates(asset) {
  const out = [];
  const folders = asset && asset.downloadFolders;
  if (!folders || typeof folders !== 'object') return out;
  for (const folder of Object.values(folders)) {
    const categories = folder && folder.downloadFiletypeCategories;
    if (!categories || typeof categories !== 'object') continue;
    for (const [formatKey, formatValue] of Object.entries(categories)) {
      const downloads = (formatValue && formatValue.downloads) || [];
      for (const entry of downloads) {
        if (!entry || !entry.downloadLink) continue;
        out.push({
          attribute: String(entry.attribute || ''),
          url: String(entry.downloadLink),
          fileName: entry.fileName || null,
          size: Number(entry.size) || null,
          format: formatKey
        });
      }
    }
  }
  return out;
}

function adapt(asset, sourceId) {
  if (!asset || !asset.assetId) return null;
  const { preview, thumb } = pickPreview(asset.previewImage);
  return result({
    sourceId,
    id: asset.assetId,
    title: asset.displayName || asset.assetId,
    creator: 'ambientCG',
    // Every ambientCG asset is CC0; the field is stated so the licence gate
    // reads a fact rather than trusting this adapter's intent.
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    pageUrl: `https://ambientcg.com/view?id=${encodeURIComponent(asset.assetId)}`,
    previewUrl: preview,
    thumbUrl: thumb,
    tags: Array.isArray(asset.tags) ? asset.tags : [],
    width: null,
    height: null,
    mime: 'image/jpeg',
    kind: 'material'
  });
}

function createAmbientCg({ http, pageSize = PAGE_SIZE } = {}) {
  const sourceId = 'ambientcg';

  async function search({ query = '', page = 1, category = null } = {}) {
    // The material library has no "paper" category, so the family filter becomes
    // part of the query instead: paper-like materials are found by keyword.
    const base = buildQuery(query, category);
    const pageNumber = Math.max(1, Math.trunc(Number(page) || 1));
    const params = new URLSearchParams({
      type: 'Material',
      q: base,
      limit: String(pageSize),
      offset: String((pageNumber - 1) * pageSize),
      include: 'downloadData,previewData,displayData,tagData'
    });
    try {
      const body = await http.getJson(`${ENDPOINT}?${params.toString()}`, { cacheTtlMs: 15 * 60 * 1000 });
      const assets = body && Array.isArray(body.foundAssets) ? body.foundAssets : [];
      const results = assets.map((asset) => adapt(asset, sourceId)).filter(Boolean);
      const total = Number(body && body.numberOfResults) || results.length;
      return {
        sourceId,
        query: base,
        page: pageNumber,
        pageSize,
        pageCount: Math.max(1, Math.ceil(total / pageSize)),
        total,
        results,
        notice: results.length ? null : 'ambientCG has no material matching that query.'
      };
    } catch (err) {
      return failureEnvelope({ sourceId, query: base, page: pageNumber, error: err, pageSize });
    }
  }

  /**
   * Resolve the colour map: the smallest JPG/PNG set the asset offers, marked as
   * an archive so the importer knows to extract.
   */
  async function prepare(item) {
    const params = new URLSearchParams({ id: item.id, include: 'downloadData,previewData,displayData' });
    const body = await http.getJson(`${ENDPOINT}?${params.toString()}`, { cacheTtlMs: 30 * 60 * 1000 });
    const asset = body && Array.isArray(body.foundAssets) ? body.foundAssets[0] : null;
    const candidates = downloadCandidates(asset);
    if (!candidates.length) throw new Error('ambientCG did not offer a downloadable file for that material.');
    const ranked = [...candidates].sort((a, b) => {
      const ai = RESOLUTION_PREFERENCE.findIndex((prefix) => a.attribute.toUpperCase().includes(prefix));
      const bi = RESOLUTION_PREFERENCE.findIndex((prefix) => b.attribute.toUpperCase().includes(prefix));
      const score = (index) => (index === -1 ? 99 : index);
      return score(ai) - score(bi);
    });
    const chosen = ranked[0];
    return {
      url: chosen.url,
      archive: /\.zip$/i.test(chosen.fileName || chosen.url) || /zip/i.test(chosen.format) ? 'zip' : null,
      name: `${item.title} ${chosen.attribute}`.trim(),
      mime: /png/i.test(chosen.attribute) ? 'image/png' : 'image/jpeg'
    };
  }

  return { id: sourceId, search, prepare, resolve: prepare };
}

module.exports = { createAmbientCg, ENDPOINT, downloadCandidates, pickPreview };
