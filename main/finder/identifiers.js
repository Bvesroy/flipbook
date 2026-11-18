/* ============================================================================
   PDF Finder: turning a Flipbook row into identifiers.

   A book row knows its title, author, publisher, year and possibly a remote
   identifier; a saved arXiv paper additionally carries a `paper_meta` row with
   a DOI, an arXiv id and a canonical PDF URL. That is already most of what the
   open-access APIs need, so this module reads it and issues no request of its
   own. A DOI that is genuinely absent is recovered once, later, by the Crossref
   source — not by re-asking every provider in turn.

   The rule that keeps the pipeline honest: an aggregator URL (Google Scholar,
   ResearchGate, a library catalogue) is never used as a download source. Those
   pages link to papers; they do not serve them.
   ========================================================================== */

const { AGGREGATOR_HOSTS, SAFE_OA_HOSTS } = require('./constants');
const { hostMatches, normalizeHost } = require('./security');

const DOI_IN_TEXT = /(?:doi\.org\/|doi:\s*|DOI:\s*)(10\.\d{4,9}\/[^\s"'<>,;]+)/i;
const BARE_DOI = /\b(10\.\d{4,9}\/[^\s"'<>,;]+)/;
const ARXIV_NEW = /(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)(\d{4}\.\d{4,5}(?:v\d+)?)/i;
const ARXIV_OLD = /(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)([a-z][a-z.-]+\/\d{7}(?:v\d+)?)/i;
const PMID_IN_TEXT = /PMID:?\s*(\d{4,9})/i;
const PMCID_IN_TEXT = /PMCID:?\s*(PMC\d{4,9})/i;
const ISBN_IN_TEXT = /(?:ISBN(?:-1[03])?:?\s*)((?:97[89][-\s]?)?\d[\d\-\s]{8,16}[\dXx])/i;

/**
 * Strip a DOI's URL/prefix decoration and trailing punctuation and lower-case it.
 * DOIs are case-insensitive by specification, so lower case is the only safe
 * canonical form: it is what makes `10.1109/CVPR.2016.90` from a publisher page
 * and `10.1109/cvpr.2016.90` from a citation the same key in the cache.
 */
function normalizeDoi(value) {
  let doi = String(value || '').trim();
  doi = doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  doi = doi.replace(/^doi:\s*/i, '');
  doi = doi.replace(/[.,;)\]}'"]+$/, '');
  return doi.trim().toLowerCase();
}

/** True for a plausible DOI body (`10.<registrant>/<suffix>`). */
function isDoi(value) {
  return /^10\.\d{4,9}\/\S+$/.test(normalizeDoi(value));
}

/** `hep-th/9901001` or `2301.00001` or `2301.00001v2`. */
function normalizeArxivId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  // The version suffix is dropped: arXiv serves the current version at
  // /pdf/<id> and every identity check (paper_meta, finder_downloads, dedupe)
  // is about the paper, not about which revision happened to be cited.
  const newStyle = raw.match(/(\d{4}\.\d{4,5})(?:v\d+)?/);
  if (newStyle) return newStyle[1];
  const oldStyle = raw.match(/([a-z][a-z.-]+\/\d{7})(?:v\d+)?/i);
  if (oldStyle) return oldStyle[1];
  return '';
}

/** The version an identifier string carried, when it carried one. */
function arxivVersionOf(value) {
  const match = String(value || '').match(/\d{4}\.\d{4,5}(v\d+)|([a-z][a-z.-]+\/\d{7})(v\d+)/i);
  if (!match) return '';
  return match[1] || match[3] || '';
}

/** ISBN-10 or ISBN-13, hyphenated or not; returns the bare digits. */
function normalizeIsbn(value) {
  const digits = String(value || '').replace(/[^0-9Xx]/g, '');
  if (digits.length === 10) return digits.toUpperCase();
  if (digits.length === 13) return digits;
  return '';
}

/** PMID is a bare integer. */
function normalizePmid(value) {
  const match = String(value || '').match(/(\d{4,9})/);
  return match ? match[1] : '';
}

/** PMCID is `PMC` plus digits. */
function normalizePmcid(value) {
  const match = String(value || '').match(/PMC\s?(\d{4,9})/i);
  return match ? `PMC${match[1]}` : '';
}

/** The publisher host implied by a DOI prefix, when it is a well-known one. */
const DOI_PREFIX_HOSTS = {
  '10.1002': 'onlinelibrary.wiley.com',
  '10.1006': 'sciencedirect.com',
  '10.1007': 'link.springer.com',
  '10.1016': 'sciencedirect.com',
  '10.1021': 'pubs.acs.org',
  '10.1023': 'link.springer.com',
  '10.1038': 'nature.com',
  '10.1039': 'pubs.rsc.org',
  '10.1053': 'sciencedirect.com',
  '10.1056': 'nejm.org',
  '10.1063': 'pubs.aip.org',
  '10.1073': 'pnas.org',
  '10.1080': 'tandfonline.com',
  '10.1084': 'rupress.org',
  '10.1088': 'iopscience.iop.org',
  '10.1093': 'academic.oup.com',
  '10.1097': 'journals.lww.com',
  '10.1098': 'royalsocietypublishing.org',
  '10.1103': 'journals.aps.org',
  '10.1109': 'ieeexplore.ieee.org',
  '10.1111': 'onlinelibrary.wiley.com',
  '10.1126': 'science.org',
  '10.1136': 'bmj.com',
  '10.1145': 'dl.acm.org',
  '10.1146': 'annualreviews.org',
  '10.1152': 'journals.physiology.org',
  '10.1161': 'ahajournals.org',
  '10.1172': 'jci.org',
  '10.1177': 'journals.sagepub.com',
  '10.1186': 'biomedcentral.com',
  '10.1242': 'journals.biologists.com',
  '10.1371': 'journals.plos.org',
  '10.15252': 'embopress.org',
  '10.1534': 'academic.oup.com',
  '10.16966': 'scitechnol.com',
  '10.2460': 'avmajournals.avma.org',
  '10.3389': 'frontiersin.org',
  '10.3390': 'mdpi.com',
  '10.3410': 'f1000research.com',
  '10.7554': 'elifesciences.org'
};

function publisherHostForDoi(doi) {
  const value = normalizeDoi(doi);
  for (const [prefix, host] of Object.entries(DOI_PREFIX_HOSTS)) {
    if (value === prefix || value.startsWith(`${prefix}/`)) return host;
  }
  return '';
}

function isAggregatorHost(host) {
  return hostMatches(host, AGGREGATOR_HOSTS);
}

function isSafeOaHost(host) {
  return hostMatches(host, SAFE_OA_HOSTS);
}

/** Hostname of a URL, or '' when it cannot be parsed. */
function domainOf(raw) {
  try {
    return normalizeHost(new URL(String(raw)).hostname);
  } catch (_) {
    return '';
  }
}

/** The first four-digit year in a date-ish string. */
function yearOf(value) {
  const match = String(value || '').match(/(?:^|\D)(1[5-9]\d{2}|20\d{2})(?:\D|$)/);
  return match ? match[1] : '';
}

/**
 * Read identifiers out of one book row.
 *
 * @param {object} book              - a `books` row
 * @param {object} [extra]
 * @param {object} [extra.paper]     - the `paper_meta` row, when present
 * @param {object} [extra.metadata]  - enriched metadata (unused fields are ignored)
 * @returns {object} identifiers, never null
 */
function extractIdentifiers(book, extra = {}) {
  const row = book || {};
  const paper = extra.paper || null;
  const metadata = extra.metadata || null;

  const haystack = [
    row.title,
    row.description,
    row.publisher,
    row.path,
    row.remote_url,
    row.remote_id,
    row.subject,
    row.category,
    paper ? paper.doi : '',
    paper ? paper.arxiv_id : '',
    paper ? paper.abstract : '',
    paper ? paper.comment : '',
    paper ? paper.journal_ref : '',
    metadata ? metadata.doi : '',
    metadata ? metadata.url : ''
  ].filter(Boolean).join('\n');

  const ids = {
    bookId: row.id == null ? null : Number(row.id),
    title: String(row.title || (paper && paper.arxiv_id ? `arXiv ${paper.arxiv_id}` : '') || '').trim(),
    authors: String(row.author || '').trim(),
    year: yearOf(row.published_at) || yearOf(paper && paper.published) || '',
    publisher: String(row.publisher || '').trim(),
    doi: '',
    arxivId: '',
    pmid: '',
    pmcid: '',
    isbn: '',
    itemUrl: '',
    url: '',
    pdfUrl: '',
    absUrl: ''
  };

  // ---- DOI: the row, the paper row, then free text -------------------------
  let doi = normalizeDoi(paper && paper.doi);
  if (!isDoi(doi)) {
    const explicit = String(row.remote_provider || '').toLowerCase() === 'doi' ? row.remote_id : '';
    doi = normalizeDoi(explicit) || normalizeDoi(row.doi);
  }
  if (!isDoi(doi)) {
    const match = haystack.match(DOI_IN_TEXT) || haystack.match(BARE_DOI);
    if (match) doi = normalizeDoi(match[1]);
  }
  if (isDoi(doi)) ids.doi = doi;

  // ---- arXiv ---------------------------------------------------------------
  ids.arxivId = normalizeArxivId(paper && paper.arxiv_id);
  if (!ids.arxivId && String(row.remote_provider || '').toLowerCase() === 'arxiv') {
    ids.arxivId = normalizeArxivId(row.remote_id);
  }
  if (!ids.arxivId) {
    const match = (paper && paper.abs_url ? String(paper.abs_url) : '') + '\n' + haystack;
    const hit = match.match(ARXIV_NEW) || match.match(ARXIV_OLD);
    if (hit) ids.arxivId = normalizeArxivId(hit[1]);
  }

  // ---- PMID / PMCID --------------------------------------------------------
  ids.pmcid = normalizePmcid(haystack.match(PMCID_IN_TEXT) ? haystack.match(PMCID_IN_TEXT)[1] : '');
  ids.pmid = normalizePmid(haystack.match(PMID_IN_TEXT) ? haystack.match(PMID_IN_TEXT)[1] : '');

  // ---- ISBN (books, not articles) -----------------------------------------
  const isbnMatch = haystack.match(ISBN_IN_TEXT);
  if (isbnMatch) ids.isbn = normalizeIsbn(isbnMatch[1]);

  // ---- URLs ---------------------------------------------------------------
  const storedPdf = paper ? String(paper.pdf_url || '') : '';
  const absUrl = paper ? String(paper.abs_url || '') : '';

  // The item URL is the reader's own URL. It is only useful when it is a real
  // page on a real host — and never when it is an aggregator.
  const rawItemUrl = [row.remote_provider === 'arxiv' ? '' : row.remote_url, row.path]
    .map((value) => String(value || '').trim())
    .find((value) => /^https?:\/\//i.test(value)) || '';
  if (rawItemUrl && !isAggregatorHost(domainOf(rawItemUrl))) {
    ids.itemUrl = rawItemUrl;
  }

  if (/^https?:\/\//i.test(storedPdf)) ids.pdfUrl = storedPdf;
  if (/^https?:\/\//i.test(absUrl)) ids.absUrl = absUrl;

  // The canonical "search from here" URL. A DOI is the strongest handle, so it
  // wins; otherwise the arXiv abstract page, then the item URL.
  if (ids.doi) ids.url = `https://doi.org/${ids.doi}`;
  else if (ids.arxivId) ids.url = `https://arxiv.org/abs/${ids.arxivId}`;
  else if (ids.itemUrl) ids.url = ids.itemUrl;

  return ids;
}

/**
 * True when an identifier set can produce at least one legal source attempt.
 * A book with no DOI, no arXiv id, no PMID/PMCID and no usable URL cannot be
 * searched, and saying so immediately is better than six empty API calls.
 */
function canSearch(ids, { allowIsbn = false } = {}) {
  if (!ids) return false;
  if (ids.doi || ids.arxivId || ids.pmid || ids.pmcid) return true;
  if (allowIsbn && ids.isbn) return true;
  return Boolean(ids.itemUrl);
}

/**
 * Merge Crossref's answer into an identifier set without inventing fields.
 * Only non-empty values are copied, and the DOI is normalised like any other.
 */
function mergeIdentifiers(ids, patch = {}) {
  const out = { ...ids };
  for (const key of ['doi', 'arxivId', 'pmid', 'pmcid', 'isbn', 'itemUrl', 'url', 'title', 'authors', 'year', 'publisher', 'pdfUrl']) {
    const value = patch[key];
    if (value == null || value === '') continue;
    if (key === 'doi' && !isDoi(value)) continue;
    if (key === 'arxivId' && !normalizeArxivId(value)) continue;
    out[key] = value;
  }
  if (out.doi) out.url = `https://doi.org/${out.doi}`;
  return out;
}

/**
 * Compare two titles by their long words. Used to accept a Crossref hit only
 * when it is unmistakably the same work: a loose match would attach the wrong
 * paper's PDF to the reader's row.
 *
 * @returns {{match: boolean, score: number}} score is Jaccard over words >= 4 chars
 */
function titleSimilarity(left, right) {
  const words = (value) => new Set(
    String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[-\u2013\u2014]/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= 4)
  );
  const a = words(left);
  const b = words(right);
  if (!a.size || !b.size) return { match: false, score: 0 };
  let overlap = 0;
  for (const word of a) if (b.has(word)) overlap += 1;
  const union = a.size + b.size - overlap;
  const score = union > 0 ? overlap / union : 0;
  const smallest = Math.min(a.size, b.size);
  const threshold = smallest <= 3 ? 0.8 : smallest <= 6 ? 0.65 : 0.6;
  return { match: score >= threshold, score };
}

module.exports = {
  extractIdentifiers,
  canSearch,
  mergeIdentifiers,
  normalizeDoi,
  normalizeArxivId,
  arxivVersionOf,
  normalizeIsbn,
  normalizePmid,
  normalizePmcid,
  isDoi,
  isAggregatorHost,
  isSafeOaHost,
  publisherHostForDoi,
  domainOf,
  yearOf,
  titleSimilarity,
  DOI_PREFIX_HOSTS
};
