/* ============================================================================
   What every online source must produce.

   Five very different APIs — a CC search index, a MediaWiki endpoint, two
   material libraries and a photo API — are normalised into one record here, so
   the browse grid, the licence gate, the downloader and the database never learn
   five shapes.

   The record is deliberately *flat and complete*: a result that loses its
   licence on the way to the UI is a result that can be imported by accident.
   ========================================================================== */

const licence = require('../license');
const { SOURCES } = require('../constants');

const SOURCE_BY_ID = new Map(SOURCES.map((source) => [source.id, source]));

/** Keyword sets that turn a built-in family into a sensible source query. */
const CATEGORY_QUERIES = {
  vintage: ['aged paper texture', 'parchment texture', 'old paper background', 'manuscript page'],
  academic: ['graph paper texture', 'ruled notebook page', 'grid paper texture', 'lined paper'],
  everyday: ['blank paper texture', 'notebook paper texture', 'white paper background', 'cream paper'],
  creative: ['watercolor paper texture', 'handmade paper texture', 'linen fabric texture', 'sketchbook paper']
};

/** Keywords that bias a free search toward paper rather than anything else. */
const PAPER_HINTS = ['paper', 'parchment', 'paper texture', 'notebook page', 'vellum', 'cardboard', 'kraft'];

function isHttps(value) {
  return typeof value === 'string' && /^https:\/\//i.test(value);
}

/** Strip markup and collapse whitespace; sources embed HTML in creator fields. */
function text(value) {
  return licence.plainText(value).slice(0, 400);
}

function number(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

/** Category inference from a title/tag soup, used for the style filter. */
function inferCategory(haystack) {
  const hay = String(haystack || '').toLowerCase();
  if (/parchment|antique|vintage|aged|old|manuscript|foxed|sepia|1800|1900|ancient|historical/.test(hay)) return 'vintage';
  if (/graph|grid|millimet|blueprint|engineer|lab|ruled|lined|college|exam|math|notebook page/.test(hay)) return 'academic';
  if (/watercolou?r|handmade|linen|canvas|cotton|rag|sketch|deckle|paint/.test(hay)) return 'creative';
  return 'everyday';
}

/**
 * Build the canonical result. Every adapter calls this and nothing else, which
 * is what keeps the licence gate in exactly one place.
 *
 * @param {object} input
 * @returns {object}
 */
function result(input = {}) {
  const source = SOURCE_BY_ID.get(input.sourceId) || { id: input.sourceId, label: input.sourceId, homepage: null };
  const gate = licence.gate({
    license: input.license,
    licenseVersion: input.licenseVersion,
    licenseUrl: input.licenseUrl,
    usageTerms: input.usageTerms
  });
  const id = String(input.id == null ? '' : input.id);
  const title = text(input.title) || 'Untitled texture';
  const creator = text(input.creator);
  const tags = Array.isArray(input.tags) ? input.tags.map((tag) => text(tag)).filter(Boolean).slice(0, 16) : [];
  const category = input.category || inferCategory(`${title} ${tags.join(' ')}`);

  return {
    key: `${source.id}:${id}`,
    sourceId: source.id,
    sourceLabel: source.label,
    sourceHomepage: source.homepage,
    id,
    title,
    creator: creator || null,
    creatorUrl: isHttps(input.creatorUrl) ? input.creatorUrl : null,
    license: gate.license,
    attribution: licence.attribution({
      title,
      creator,
      source: { label: source.label, name: source.label },
      license: gate.license
    }),
    licenseOk: gate.ok,
    refusal: gate.reason,
    pageUrl: isHttps(input.pageUrl) ? input.pageUrl : null,
    previewUrl: isHttps(input.previewUrl) ? input.previewUrl : null,
    /** The full-resolution file, when the source exposes one separately. */
    imageUrl: isHttps(input.imageUrl) ? input.imageUrl : null,
    thumbUrl: isHttps(input.thumbUrl) ? input.thumbUrl : (isHttps(input.previewUrl) ? input.previewUrl : null),
    width: number(input.width),
    height: number(input.height),
    mime: typeof input.mime === 'string' ? input.mime : null,
    bytes: number(input.bytes),
    tags,
    category,
    kind: input.kind || 'image'
  };
}

/** A search envelope all adapters return, including a `notice` on soft failure. */
function emptyEnvelope({ sourceId, query, page = 1, notice = null, pageSize = 24 }) {
  return { sourceId, query: query || '', page, pageSize, pageCount: 0, total: 0, results: [], notice };
}

/** Turn a hard failure into an envelope with a human sentence, never a stack. */
function failureEnvelope({ sourceId, query, page = 1, error, pageSize = 24 }) {
  const message = error && error.message ? error.message : 'That source could not be reached.';
  return emptyEnvelope({ sourceId, query, page, notice: message, pageSize });
}

/** Compose the query a source receives from the reader's text and family filter. */
function buildQuery(query, category) {
  const typed = String(query || '').trim();
  if (typed) return typed;
  if (category && CATEGORY_QUERIES[category]) return CATEGORY_QUERIES[category][0];
  return 'paper texture';
}

/** Extra keyword set applied client-side when a family filter is active. */
function categoryTerms(category) {
  return CATEGORY_QUERIES[category] || null;
}

/** Does a result match a category filter? Adapters that cannot filter server-side use this. */
function matchesCategory(item, category) {
  if (!category) return true;
  if (item.category === category) return true;
  const hay = `${item.title} ${item.tags.join(' ')}`.toLowerCase();
  const terms = CATEGORY_QUERIES[category] || [];
  const familyWords = terms.join(' ').split(/\s+/).filter((word) => word.length > 4);
  return familyWords.some((word) => hay.includes(word)) || item.category === category;
}

/** Any of the hints appearing in a title/tag makes it plausibly paper. */
function looksLikePaper(item) {
  const hay = `${item.title} ${item.tags.join(' ')}`.toLowerCase();
  return PAPER_HINTS.some((hint) => hay.includes(hint));
}

module.exports = {
  SOURCE_BY_ID,
  CATEGORY_QUERIES,
  PAPER_HINTS,
  result,
  emptyEnvelope,
  failureEnvelope,
  buildQuery,
  categoryTerms,
  matchesCategory,
  looksLikePaper,
  inferCategory,
  text,
  number,
  isHttps
};
