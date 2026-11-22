/* ============================================================================
   The built-in catalogue.

   Twenty-four papers, six per family, each one a recipe rather than a file. The
   renderer paints them; this module only guarantees that the catalogue is
   complete, well-formed and stable enough to address by id.

   `validate()` exists because an id is persisted in the database and used as a
   foreign key by `paper_appearance`. A duplicated or malformed recipe would
   silently repaint somebody's journal, so the catalogue is checked once at load
   and a broken entry is dropped rather than shipped.
   ========================================================================== */

const { PAPER_CATEGORIES, STYLE_FIELDS, NEUTRAL_STYLE } = require('./constants');

const FAMILIES = {
  vintage: require('./catalog/vintage'),
  academic: require('./catalog/academic'),
  everyday: require('./catalog/everyday'),
  creative: require('./catalog/creative')
};

/** Fields every paint recipe may carry, and the numeric range each must obey. */
const PAINT_NUMERIC = ['fiber', 'mottle', 'speck', 'tooth', 'vignette'];

const HEX = /^#[0-9a-f]{6}$/i;

function defaultStyleFor(field) {
  return field.default;
}

/** The style a paper starts from: the neutral baseline plus its own opinion. */
function initialStyle(paper) {
  const style = { ...NEUTRAL_STYLE };
  for (const field of STYLE_FIELDS) style[field.id] = defaultStyleFor(field);
  // A paper's recipe decides how strongly it wants to be shown; the neutral
  // intensity/grain of 0 would make every built-in look like blank stock.
  style.intensity = paper.recommended && paper.recommended.intensity != null
    ? paper.recommended.intensity
    : 0.5;
  style.grain = paper.recommended && paper.recommended.grain != null
    ? paper.recommended.grain
    : 0.4;
  if (paper.recommended && paper.recommended.edge) style.edge = paper.recommended.edge;
  if (paper.recommended && paper.recommended.edgeStrength != null) style.edgeStrength = paper.recommended.edgeStrength;
  if (paper.recommended && paper.recommended.thickness != null) style.thickness = paper.recommended.thickness;
  return style;
}

/**
 * Check one recipe. Returns the paper with a normalised `recommended` block, or
 * `null` when the recipe cannot be painted safely.
 */
function shape(entry, categoryId, seen) {
  if (!entry || typeof entry.id !== 'string' || !entry.id) return null;
  if (!/^[a-z0-9-]{3,64}$/.test(entry.id)) return null;
  if (seen.has(entry.id)) return null;
  if (!entry.paint || typeof entry.paint !== 'object') return null;
  if (!HEX.test(String(entry.paint.base || ''))) return null;
  for (const key of PAINT_NUMERIC) {
    const value = entry.paint[key];
    if (value == null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null;
  }
  seen.add(entry.id);
  const recommended = {
    intensity: 0.5,
    grain: 0.4,
    ...(entry.recommended || {})
  };
  return {
    id: entry.id,
    name: String(entry.name || entry.id),
    category: categoryId,
    blurb: String(entry.blurb || ''),
    tags: Array.isArray(entry.tags) ? entry.tags.map(String).slice(0, 12) : [],
    builtin: true,
    paint: entry.paint,
    recommended
  };
}

function build() {
  const seen = new Set();
  const papers = [];
  for (const category of PAPER_CATEGORIES) {
    const family = FAMILIES[category.id] || [];
    for (const raw of family) {
      const paper = shape(raw, category.id, seen);
      if (paper) papers.push(paper);
    }
  }
  return papers;
}

const PAPERS = build();

/** Index by id, for the O(1) lookup every apply path needs. */
const BY_ID = new Map(PAPERS.map((paper) => [paper.id, paper]));

/** Ids in catalogue order. */
const IDS = PAPERS.map((paper) => paper.id);

/** Counts per family, for the UI's category chips. */
function counts() {
  const out = {};
  for (const category of PAPER_CATEGORIES) out[category.id] = 0;
  for (const paper of PAPERS) out[paper.category] += 1;
  return out;
}

/**
 * A built-in paper with the style it should be rendered with. `style` is the
 * paper's recommendation; the caller merges any saved overrides on top.
 */
function getPaper(id) {
  const paper = BY_ID.get(String(id || ''));
  if (!paper) return null;
  return { ...paper, style: initialStyle(paper) };
}

/**
 * Parse a paper reference. The renderer addresses either a built-in (`vintage-
 * aged-yellow`) or a texture row (`tex:12`), and the two live in different
 * tables, so the prefix is the discriminator and is never guessed.
 */
function parseRef(ref) {
  const value = String(ref || '').trim();
  if (!value) return null;
  const textureMatch = value.match(/^tex:([0-9a-f]{8,64})$/i);
  if (textureMatch) return { kind: 'texture', id: textureMatch[1].toLowerCase(), ref: `tex:${textureMatch[1].toLowerCase()}` };
  if (BY_ID.has(value)) return { kind: 'builtin', id: value, ref: value };
  return null;
}

/** A full catalogue payload: papers, families, style contract, counts. */
function catalog() {
  return {
    papers: PAPERS.map((paper) => ({ ...paper, style: initialStyle(paper) })),
    categories: PAPER_CATEGORIES.map((category) => ({ ...category, count: counts()[category.id] })),
    styleFields: STYLE_FIELDS,
    counts: counts()
  };
}

/** Free-text search over the built-ins, used by the library's search field. */
function search(query, { category = null } = {}) {
  const needle = String(query || '').trim().toLowerCase();
  return PAPERS.filter((paper) => {
    if (category && paper.category !== category) return false;
    if (!needle) return true;
    const haystack = [paper.name, paper.blurb, paper.category, ...paper.tags].join(' ').toLowerCase();
    return haystack.includes(needle);
  });
}

module.exports = {
  PAPERS,
  IDS,
  BY_ID,
  catalog,
  getPaper,
  parseRef,
  initialStyle,
  search,
  counts
};
