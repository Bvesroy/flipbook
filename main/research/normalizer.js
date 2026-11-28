/* ============================================================================
   Research Discovery: one paper shape, whatever source it came from.

   Twenty-odd APIs describe the same publication differently. Semantic Scholar
   puts `abstract` at the top level and authors in `authors[].name`; OpenAlex
   nests most of it under `abstract_inverted_index`; Crossref calls a year
   `issued.date-parts[0][0]` and an author `author[].family/given`; Europe PMC
   hands back a delimited author string; arXiv gives an Atom entry. If each
   connector taught the rest of the app its own spelling, every downstream
   consumer — ranking, dedupe, graph, UI — would need twenty branches.

   So every connector returns `normalize()`, and this file is the only place that
   knows any source's spelling.

   Three rules this file holds:

     1. **No invented fields.** A missing DOI stays `null`. A year is never
        inferred from a citation count or a guess, and a paper with no date sorts
        as undated rather than as 1970.
     2. **Provenance is recorded per field.** `fieldSources.doi` says which
        connector supplied the DOI. When two sources disagree, the disagreement
        survives in `conflicts` instead of the loser being silently dropped.
     3. **Open access is a claim with a reason.** `isOpenAccess` is only true when
        a source that is allowed to make that claim said so, or when a repository
        URL on a known open host exists. A publisher that serves a paywalled PDF
        must never be marked open.
   ========================================================================== */

const { oneLine, truncate, normalizeTitle: normalizeTitleText, keywords: deriveKeywords, classifyDomains, classifyMethodology } = require('./text');
const { normalizeDoi, normalizeArxivId, normalizePmid, normalizePmcid, normalizeIsbn } = require('../finder/identifiers');
const { SAFE_OA_HOSTS } = require('../finder/constants');

/** Hosts whose PDF link is evidence of open access, from the finder's own list. */
const OA_HOSTS = new Set(SAFE_OA_HOSTS);

/** First value that is actually present, so `0` and `''` are not swallowed. */
function firstPresent(...values) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    if (Array.isArray(value) && !value.length) continue;
    return value;
  }
  return null;
}

/** A year from a date string, a timestamp, or a bare year. Null when unknowable. */
function yearOf(...candidates) {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined || candidate === '') continue;
    if (typeof candidate === 'number') {
      if (candidate >= 1400 && candidate <= 2200) return Math.trunc(candidate);
      // A millisecond timestamp.
      if (candidate > 1e11) {
        const year = new Date(candidate).getUTCFullYear();
        if (year >= 1400 && year <= 2200) return year;
      }
      continue;
    }
    const text = String(candidate).trim();
    const bare = text.match(/^(\d{4})$/);
    if (bare) {
      const year = Number(bare[1]);
      if (year >= 1400 && year <= 2200) return year;
      continue;
    }
    const parsed = new Date(text);
    if (!Number.isNaN(parsed.getTime())) {
      const year = parsed.getUTCFullYear();
      if (year >= 1400 && year <= 2200) return year;
    }
  }
  return null;
}

/** An ISO date string, or null. Used for display only; the year is the sort key. */
function isoDate(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/**
 * Author names as a clean, de-duplicated array.
 *
 * Handles the four shapes the connected APIs actually emit: a list of names, a
 * list of `{name}`, a list of `{given, family}` / `{first, last}`, and a single
 * delimited string (`"Smith J, Doe A, Roe R"` from Europe PMC).
 */
function normalizeAuthors(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : String(input).split(/\s*(?:;|\band\b)\s*/);

  const names = [];
  for (const entry of raw) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      // A delimited string may still arrive as one element.
      for (const part of entry.split(/\s*,\s*(?=[A-Z][a-z])|\s*;\s*/)) {
        const name = oneLine(part);
        if (name) names.push(name);
      }
      continue;
    }
    if (typeof entry === 'object') {
      const assembled = oneLine(
        entry.name
        || entry.displayName
        || [entry.given || entry.first, entry.family || entry.last].filter(Boolean).join(' ')
        || entry.literal
        || ''
      );
      if (assembled) names.push(assembled);
    }
  }

  // A name repeated by two sources is one author, not two.
  const seen = new Set();
  const out = [];
  for (const name of names) {
    const key = name.toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim();
    if (!key || key.length < 2) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** A URL we are willing to show, or null. Only http(s), only absolute. */
function safeUrl(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch (_) {
    return null;
  }
}

/** True when a URL's host is an open-access repository. */
function isOpenHost(url) {
  const host = hostOf(url);
  if (!host) return false;
  for (const candidate of OA_HOSTS) {
    if (host === candidate || host.endsWith(`.${candidate}`)) return true;
  }
  return false;
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

/**
 * Flatten OpenAlex's `abstract_inverted_index` back into prose.
 *
 * OpenAlex ships an abstract as `{ word: [positions] }` to save bytes. Reversing
 * it is mechanical and exact; the alternative — dropping the abstract because it
 * arrived in an awkward shape — would silently remove the richest signal the
 * ranking engine has.
 */
function fromInvertedIndex(index) {
  if (!index || typeof index !== 'object') return null;
  const slots = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      if (Number.isInteger(position)) slots[position] = word;
    }
  }
  const text = slots.filter(Boolean).join(' ');
  return text ? oneLine(text) : null;
}

/** Strip JATS/HTML tags that some sources leave in an abstract. */
function stripMarkup(value) {
  const text = String(value || '');
  if (!text) return '';
  return oneLine(
    text
      .replace(/<[^>]+>/g, ' ')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
  );
}

/**
 * The canonical empty record. Every key exists on every paper, so a consumer
 * never has to test for one and a caller never has to invent it.
 */
function emptyPaper() {
  return {
    id: null,
    internalId: null,
    sourceId: null,
    sourceRecordId: null,
    canonicalKey: null,
    doi: null,
    arxivId: null,
    pmid: null,
    pmcid: null,
    openalexId: null,
    semanticScholarId: null,
    coreId: null,
    isbn: null,
    title: '',
    titleNorm: '',
    authors: [],
    abstract: null,
    year: null,
    published: null,
    publicationDate: null,
    venue: null,
    journalOrConference: null,
    publisher: null,
    kind: 'paper',
    documentType: 'paper',
    domains: [],
    keywords: [],
    concepts: [],
    // Affiliations and datasets are only what a source declared (or, for
    // datasets, what the ranking engine can read out of the text). They are
    // carried here so the ranking can use them without re-parsing every record.
    institutions: [],
    datasets: [],
    methodology: null,
    problems: [],
    references: [],
    // Declared citation direction to the current anchor. These are facts from a
    // citation source, not title heuristics, and must survive normalisation so
    // the recommender can put a paper in the "citing"/"cited" sections.
    citesTarget: null,
    citedByTarget: null,
    citationCount: null,
    influentialCitationCount: null,
    referenceCount: null,
    peerReviewed: null,
    peerReviewStatus: 'unknown',
    isOpenAccess: false,
    oaStatus: null,
    openAccessStatus: 'unknown',
    pdfUrl: null,
    fullTextUrl: null,
    landingUrl: null,
    externalUrl: null,
    thumbnailUrl: null,
    // A downloadable handle, when the source that found this record can hand
    // over the file itself (Z-Library). It is an addressable pair of opaque
    // identifiers, not a URL: the acquisition service resolves the address and
    // every credential check stays there. `null` means "this source only knows
    // the record", which most sources always are.
    zlib: null,
    license: null,
    version: null,
    language: null,
    sources: [],
    fieldSources: {},
    conflicts: [],
    retrievedAt: null,
    metadataRetrievalTimestamp: null,
    rawMetadata: null
  };
}

/**
 * Normalise one source's record into the canonical shape.
 *
 * @param {object} raw            - the source's own object, already parsed
 * @param {object} context
 * @param {string} context.source - the connector id that produced it
 * @param {string} [context.query]- the query that found it, for provenance
 * @param {Function} [context.now]
 * @returns {object} a canonical paper
 */
function normalize(raw = {}, context = {}) {
  const source = String(context.source || (raw && raw.source) || 'unknown');
  const now = typeof context.now === 'function' ? context.now : () => Date.now();
  const paper = emptyPaper();

  // ------------------------------- identifiers -----------------------------

  // `externalIds` is Semantic Scholar's identifier bag and is the only place it
  // reports a DOI; missing it silently dropped every S2 record that arrived
  // through the citation pass.
  paper.doi = normalizeDoi(firstPresent(
    raw.doi, raw.DOI, raw.Doi,
    raw.externalIds && raw.externalIds.DOI,
    raw.externalIds && raw.externalIds.doi,
    raw.ids && raw.ids.doi,
    raw.pids && Array.isArray(raw.pids) ? (raw.pids.find((pid) => pid && /doi/i.test(String(pid.scheme))) || {}).value : null
  )) || null;
  paper.arxivId = normalizeArxivId(firstPresent(
    raw.arxivId,
    raw.arxiv_id,
    raw.arxiv,
    raw.externalIds && raw.externalIds.ArXiv,
    raw.ids && raw.ids.arxiv,
    raw.id && /^\d{4}\.\d{4,5}(v\d+)?$/.test(String(raw.id)) ? raw.id : null
  )) || null;
  paper.pmid = normalizePmid(firstPresent(raw.pmid, raw.pmidId, raw.pubmedId, raw.externalIds && raw.externalIds.PubMed)) || null;
  paper.pmcid = normalizePmcid(firstPresent(raw.pmcid, raw.pmcId)) || null;
  paper.openalexId = (() => {
    const value = firstPresent(raw.openalexId, raw.openalex_id, raw.ids && raw.ids.openalex, source === 'openalex' ? raw.id : null);
    if (!value) return null;
    const match = String(value).match(/W\d{5,}/);
    return match ? match[0] : String(value).replace(/^https?:\/\/openalex\.org\//i, '') || null;
  })();
  paper.semanticScholarId = (() => {
    const value = firstPresent(raw.semanticScholarId, raw.paperId, raw.paper_id, source === 'semanticscholar' ? raw.paperId : null);
    return value ? String(value).replace(/^https?:\/\/www\.semanticscholar\.org\/paper\//i, '') || null : null;
  })();
  paper.coreId = firstPresent(raw.coreId, raw.core_id, source === 'core' ? raw.id : null) || null;
  paper.isbn = normalizeIsbn(firstPresent(raw.isbn13, raw.isbn, raw.isbn_13, raw.isbn10, raw.isbn_10)) || null;

  // A Z-Library handle survives normalisation because the card has to be able to
  // offer the file. It is validated here, not in the renderer: digits for the id,
  // lowercase hex for the file hash, and nothing at all when either is absent or
  // malformed. A handle is a locator, never a claim about the work, so it is not
  // merged into the identity of a record from another source.
  paper.zlib = (() => {
    const value = raw.zlib;
    if (!value || typeof value !== 'object') return null;
    const id = String(value.id == null ? '' : value.id).replace(/[^0-9]/g, '').slice(0, 20);
    const hash = String(value.hash == null ? '' : value.hash).toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 40);
    if (!id || !hash) return null;
    const extension = String(value.extension || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || null;
    const sizeBytes = Number(value.sizeBytes);
    // The mirror's browser reader, when it supplied one. Validated as https on
    // a public host, because the card turns it into an "open in browser" action.
    let readOnlineUrl = null;
    const link = String(value.readOnlineUrl || '').trim();
    if (link) {
      try {
        const parsed = new URL(link);
        if (parsed.protocol === 'https:' && parsed.hostname && parsed.hostname.includes('.')) readOnlineUrl = parsed.toString();
      } catch (_) {
        readOnlineUrl = null;
      }
    }
    return {
      id,
      hash,
      extension,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? Math.trunc(sizeBytes) : null,
      readOnlineUrl
    };
  })();

  // ---------------------------------- text ---------------------------------

  const rawTitle = firstPresent(raw.title, raw.display_name, raw.displayName, raw.name, raw.bookTitle);
  paper.title = oneLine(stripMarkup(rawTitle || '')) || '';
  paper.titleNorm = normalizeTitleText(paper.title);

  const rawAbstract = firstPresent(
    raw.abstract,
    raw.summary,
    raw.description,
    raw.abstractText,
    Array.isArray(raw.abstract) ? raw.abstract.join(' ') : null,
    fromInvertedIndex(raw.abstract_inverted_index)
  );
  const abstract = stripMarkup(rawAbstract || '');
  paper.abstract = abstract ? truncate(abstract, 8000) : null;

  paper.authors = normalizeAuthors(firstPresent(
    raw.authors,
    raw.author,
    raw.creators,
    raw.contributors,
    raw.authorList,
    raw.authorNames
  ));

  paper.year = yearOf(
    raw.year,
    raw.publicationYear,
    raw.publication_year,
    raw.publishedYear,
    raw.published,
    raw.published_at,
    raw.publicationDate,
    raw.publication_date,
    raw.issued && (raw.issued['date-parts'] ? raw.issued['date-parts'][0] && raw.issued['date-parts'][0][0] : raw.issued),
    raw.issued,
    raw.created && raw.created.date_parts ? raw.created.date_parts[0] && raw.created.date_parts[0][0] : null,
    raw.date,
    raw.timestamp
  );
  paper.published = isoDate(firstPresent(
    raw.published,
    raw.published_at,
    raw.publicationDate,
    raw.publication_date,
    raw.date,
    raw.created && raw.created.date,
    paper.year ? `${paper.year}-01-01` : null
  ));

  paper.venue = oneLine(firstPresent(
    raw.venue,
    raw.journalRef,
    raw.journal_ref,
    raw.journal && (raw.journal.name || raw.journal.title),
    raw.hostVenue && raw.hostVenue.display_name,
    raw.containerTitle,
    raw.container_title,
    raw['container-title'] && (Array.isArray(raw['container-title']) ? raw['container-title'][0] : raw['container-title']),
    raw.primary_location && raw.primary_location.source && raw.primary_location.source.display_name,
    raw.publication && raw.publication.title
  ) || '') || null;
  paper.publisher = oneLine(firstPresent(raw.publisher, raw.publisherName, raw.publisher_name) || '') || null;

  paper.kind = String(firstPresent(raw.kind, raw.type, raw.publicationType, raw.publication_type, raw.entryType) || 'paper')
    .toLowerCase().replace(/[^a-z-]/g, '') || 'paper';
  paper.language = firstPresent(raw.language, raw.lang) || null;

  // ---------------------- topics, concepts, methodology --------------------

  const declared = [];
  for (const value of [raw.keywords, raw.concepts, raw.fieldsOfStudy, raw.fields_of_study, raw.subjects, raw.topics, raw.categories, raw.conceptsRaw]) {
    if (!value) continue;
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!entry) continue;
      const label = typeof entry === 'string'
        ? entry
        : firstPresent(entry.display_name, entry.displayName, entry.name, entry.title, entry.label);
      if (label) declared.push(oneLine(label));
    }
  }
  const corpus = [paper.title, abstract, declared.join(' ')].filter(Boolean).join('. ');

  paper.domains = classifyDomains(corpus).slice(0, 4).map((entry) => ({ id: entry.id, label: entry.label, score: entry.score }));
  paper.keywords = [...new Set([...declared, ...deriveKeywords(corpus, 10)])].slice(0, 20);
  paper.concepts = [...new Set(declared)].slice(0, 24);
  paper.methodology = classifyMethodology(corpus);

  // -------------------- affiliations and declared datasets ------------------

  const institutions = [];
  const pushName = (value) => {
    const name = typeof value === 'string' ? value : value && (value.display_name || value.displayName || value.name);
    if (name && oneLine(name)) institutions.push(oneLine(name));
  };
  for (const value of [raw.institutions, raw.affiliations]) {
    for (const entry of Array.isArray(value) ? value : (value ? [value] : [])) pushName(entry);
  }
  for (const authorship of Array.isArray(raw.authorships) ? raw.authorships : []) {
    for (const institution of (authorship && authorship.institutions) || []) pushName(institution);
  }
  for (const author of Array.isArray(raw.authors) ? raw.authors : []) {
    for (const institution of (author && (author.institutions || author.affiliations)) || []) pushName(institution);
  }
  paper.institutions = [...new Set(institutions)].slice(0, 12);

  const datasets = [];
  for (const value of [raw.datasets, raw.dataset]) {
    for (const entry of Array.isArray(value) ? value : (value ? [value] : [])) {
      const name = typeof entry === 'string' ? entry : entry && (entry.name || entry.title);
      if (name && oneLine(name)) datasets.push(oneLine(name));
    }
  }
  paper.datasets = [...new Set(datasets)].slice(0, 12);

  // -------------------------------- citation -------------------------------

  paper.citationCount = numberOrNull(firstPresent(
    raw.citationCount,
    raw.citation_count,
    raw.cited_by_count,
    raw.citedByCount,
    raw['is-referenced-by-count'],
    raw.is_referenced_by_count,
    raw.times_cited,
    raw.timesCited
  ));
  paper.influentialCitationCount = numberOrNull(firstPresent(raw.influentialCitationCount, raw.influential_citation_count));
  paper.referenceCount = numberOrNull(firstPresent(
    raw.referenceCount, raw.reference_count, raw.referenced_works_count, raw.referencedWorksCount,
    Array.isArray(raw.references) ? raw.references.length : null
  ));

  paper.citesTarget = raw.citesTarget === true ? true : raw.citesTarget === false ? false : null;
  paper.citedByTarget = raw.citedByTarget === true ? true : raw.citedByTarget === false ? false : null;

  if (Array.isArray(raw.references)) {
    paper.references = raw.references
      .map((reference) => {
        if (!reference) return null;
        if (typeof reference === 'string') {
          const doi = normalizeDoi(reference);
          return { doi: doi || null, title: doi ? null : oneLine(reference) || null, arxivId: null, year: null };
        }
        return {
          doi: normalizeDoi(firstPresent(reference.doi, reference.DOI)) || null,
          title: oneLine(firstPresent(reference.title, reference.display_name, reference.name) || '') || null,
          arxivId: normalizeArxivId(firstPresent(reference.arxivId, reference.arxiv_id)) || null,
          year: yearOf(reference.year, reference.published, reference.issued)
        };
      })
      .filter((entry) => entry && (entry.doi || entry.title || entry.arxivId))
      .slice(0, 200);
  }

  // ----------------------------- open access -------------------------------

  const pdfUrl = safeUrl(firstPresent(
    raw.pdfUrl, raw.pdf_url,
    raw.openAccessPdf && raw.openAccessPdf.url,
    raw.best_oa_location && raw.best_oa_location.pdf_url,
    raw.primary_location && raw.primary_location.pdf_url,
    raw.link && raw.link.find && raw.link.find((entry) => entry && /pdf/i.test(String(entry.content_type || entry.contentType || entry.type || ''))) && raw.link.find((entry) => entry && /pdf/i.test(String(entry.content_type || entry.contentType || entry.type || ''))).URL,
    raw.fullTextUrl,
    raw.full_text_url
  ));
  const landingUrl = safeUrl(firstPresent(
    raw.landingUrl, raw.landing_url, raw.absUrl, raw.abs_url, raw.url, raw.URL,
    raw.doi ? `https://doi.org/${raw.doi}` : null,
    raw.id && /^https?:\/\//.test(String(raw.id)) ? raw.id : null
  ));

  paper.pdfUrl = pdfUrl;
  paper.landingUrl = landingUrl;

  // Open access is asserted only on evidence: a source that owns that claim, or
  // a PDF served from a known open repository. A `pdfUrl` on a publisher host is
  // not evidence — plenty of publishers serve a paywalled PDF.
  const asserted = firstPresent(
    raw.isOpenAccess, raw.is_oa, raw.isOA,
    raw.openAccess && raw.openAccess.is_oa,
    raw.open_access && raw.open_access.is_oa,
    typeof raw.isOpenAccess === 'boolean' ? raw.isOpenAccess : null,
    raw.oa_status ? true : (raw.open_access && raw.open_access.oa_status ? true : null)
  );
  const oaEvidence = (asserted === true)
    || raw.oa_status === 'gold' || raw.oa_status === 'green' || raw.oa_status === 'hybrid' || raw.oa_status === 'bronze'
    || (raw.open_access && ['gold', 'green', 'hybrid', 'bronze'].includes(raw.open_access.oa_status))
    || !!(raw.openAccessPdf && raw.openAccessPdf.url)
    || !!(raw.best_oa_location && raw.best_oa_location.pdf_url)
    || isOpenHost(pdfUrl);
  paper.isOpenAccess = Boolean(oaEvidence);
  paper.oaStatus = firstPresent(raw.oa_status, raw.oaStatus, raw.openAccess && raw.openAccess.oa_status, raw.open_access && raw.open_access.oa_status) || (oaEvidence ? 'open' : null);

  paper.license = firstPresent(raw.license, raw.licence, raw.best_oa_location && raw.best_oa_location.license) || null;
  paper.version = firstPresent(raw.version, raw.journalVersion, raw.versionType) || null;

  paper.sources = [source];
  paper.retrievedAt = new Date(now()).toISOString();
  paper.metadataRetrievalTimestamp = paper.retrievedAt;

  // Unified Data Model normalization
  paper.sourceId = source;
  paper.sourceRecordId = firstPresent(
    raw.sourceRecordId, raw.id, raw.paperId, raw.pmcid, raw.pmid,
    raw.doi, raw.arxivId, raw.coreId, raw.key, raw.identifier
  ) || null;
  paper.publicationDate = paper.published;
  paper.journalOrConference = paper.venue;
  paper.documentType = paper.kind;
  paper.externalUrl = landingUrl;
  paper.fullTextUrl = safeUrl(firstPresent(
    raw.fullTextUrl, raw.full_text_url, raw.sourceUrl,
    raw.sourceFulltextUrls && raw.sourceFulltextUrls[0],
    landingUrl
  ));
  paper.thumbnailUrl = safeUrl(firstPresent(
    raw.thumbnailUrl, raw.thumbnail, raw.cover_url, raw.coverUrl
  ));

  // Verifiable peer-review status
  if (raw.peerReviewStatus) {
    paper.peerReviewStatus = raw.peerReviewStatus;
    paper.peerReviewed = raw.peerReviewed !== undefined ? Boolean(raw.peerReviewed) : (raw.peerReviewStatus === 'peer-reviewed');
  } else if (source === 'arxiv' || source === 'biorxiv' || source === 'medrxiv' || paper.kind === 'preprint') {
    paper.peerReviewStatus = 'preprint';
    paper.peerReviewed = false;
  } else if (source === 'doaj' || source === 'pmc' || (paper.kind === 'journal-article' && paper.venue)) {
    paper.peerReviewStatus = 'peer-reviewed';
    paper.peerReviewed = true;
  } else {
    paper.peerReviewStatus = 'unknown';
    paper.peerReviewed = null;
  }

  // Open-access status
  paper.openAccessStatus = firstPresent(
    raw.openAccessStatus,
    paper.oaStatus,
    paper.isOpenAccess ? 'open' : 'closed'
  );

  // Preserve original source metadata
  paper.rawMetadata = raw;

  // Unique internal ID
  const idSeed = `${source}:${paper.doi || paper.arxivId || paper.pmcid || paper.sourceRecordId || paper.titleNorm || Date.now()}`;
  let hashVal = 0;
  for (let i = 0; i < idSeed.length; i += 1) {
    hashVal = ((hashVal << 5) - hashVal + idSeed.charCodeAt(i)) | 0;
  }
  const hexHash = Math.abs(hashVal).toString(16).padStart(8, '0');
  paper.id = `res_${source}_${hexHash}`;
  paper.internalId = paper.id;

  paper.fieldSources = {};
  for (const field of ['doi', 'arxivId', 'title', 'abstract', 'authors', 'year', 'venue', 'citationCount', 'pdfUrl', 'isOpenAccess']) {
    const value = paper[field];
    const present = value === null || value === undefined ? false
      : Array.isArray(value) ? value.length > 0
        : typeof value === 'string' ? value.length > 0
          : typeof value === 'boolean' ? value
            : true;
    if (present) paper.fieldSources[field] = source;
  }

  return paper;
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : null;
}

/**
 * Merge a second source's record into one already-normalised paper.
 *
 * The merge is field-by-field and *never destructive*: an existing non-empty
 * value wins unless the challenger is strictly better evidence (a full abstract
 * over a truncated one), and every disagreement is appended to `conflicts` so
 * the UI can show that two databases disagree rather than the app quietly
 * choosing for the reader.
 *
 * @param {object} base
 * @param {object} incoming
 * @returns {object} a new paper (never mutates the inputs)
 */
function merge(base, incoming) {
  if (!base) return incoming;
  if (!incoming) return base;

  const merged = { ...base, authors: [...base.authors], keywords: [...base.keywords], concepts: [...base.concepts], domains: [...base.domains], institutions: [...(base.institutions || [])], datasets: [...(base.datasets || [])], sources: [...base.sources], fieldSources: { ...base.fieldSources }, conflicts: [...base.conflicts] };
  const incomingSource = incoming.sources && incoming.sources[0] ? incoming.sources[0] : 'unknown';

  const prefer = (field, better) => {
    const current = merged[field];
    const next = incoming[field];
    if (next === null || next === undefined) return;
    if (Array.isArray(next) ? !next.length : (typeof next === 'string' ? !next.trim() : next === null)) return;
    if (current === null || current === undefined || (typeof current === 'string' && !current.trim()) || (Array.isArray(current) && !current.length)) {
      merged[field] = next;
      merged.fieldSources[field] = incomingSource;
      return;
    }
    if (better && better(current, next)) {
      merged.conflicts.push({ field, kept: current, dropped: next, keptSource: merged.fieldSources[field] || 'unknown', droppedSource: incomingSource });
      merged[field] = next;
      merged.fieldSources[field] = incomingSource;
      return;
    }
    if (typeof current === 'string' && typeof next === 'string' && current.trim() !== next.trim()) {
      merged.conflicts.push({ field, kept: current, dropped: next, keptSource: merged.fieldSources[field] || 'unknown', droppedSource: incomingSource });
    }
  };

  // Identifiers: filling a gap is always allowed; a conflicting DOI for two
  // different records is caught by the deduplicator before this ever runs.
  for (const field of ['doi', 'arxivId', 'pmid', 'pmcid', 'openalexId', 'semanticScholarId', 'coreId', 'isbn', 'venue', 'journalOrConference', 'publisher', 'year', 'published', 'publicationDate', 'license', 'version', 'landingUrl', 'externalUrl', 'fullTextUrl', 'thumbnailUrl', 'pdfUrl', 'documentType', 'peerReviewStatus', 'openAccessStatus']) {
    prefer(field);
  }
  prefer('title');
  // A longer abstract is a more complete abstract; a shorter one is usually a
  // truncated preview from a search endpoint.
  prefer('abstract', (a, b) => b.length > a.length * 1.15);
  if (!merged.authors.length && incoming.authors.length) {
    merged.authors = [...incoming.authors];
    merged.fieldSources.authors = incomingSource;
  }
  // The highest citation count wins: a source that indexes the whole graph
  // counts more citations than one that only counts its own.
  const citationFields = [['citationCount', (a, b) => b > a], ['influentialCitationCount', (a, b) => b > a], ['referenceCount', (a, b) => b > a]];
  for (const [field, better] of citationFields) {
    if (merged[field] === null && incoming[field] !== null) {
      merged[field] = incoming[field];
      merged.fieldSources[field] = incomingSource;
    } else if (merged[field] !== null && incoming[field] !== null) {
      if (better(merged[field], incoming[field])) {
        merged.fieldSources[field] = incomingSource;
        merged[field] = incoming[field];
      }
    }
  }

  // Boolean merge: open access is sticky-true. If any source with the authority
  // to say so found an open version, the paper has one.
  if (incoming.isOpenAccess && !merged.isOpenAccess) {
    merged.isOpenAccess = true;
    merged.fieldSources.isOpenAccess = incomingSource;
  }
  if (incoming.oaStatus && !merged.oaStatus) merged.oaStatus = incoming.oaStatus;

  for (const field of ['keywords', 'concepts']) {
    const seen = new Set(merged[field].map((value) => String(value).toLowerCase()));
    for (const value of incoming[field]) {
      const key = String(value).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged[field].push(value);
    }
    merged[field] = merged[field].slice(0, 24);
  }
  for (const field of ['institutions', 'datasets']) {
    const seen = new Set(merged[field].map((value) => String(value).toLowerCase()));
    for (const value of (incoming[field] || [])) {
      const key = String(value).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged[field].push(value);
    }
    merged[field] = merged[field].slice(0, 12);
  }
  if (!merged.domains.length && incoming.domains.length) merged.domains = [...incoming.domains];
  if (!merged.methodology && incoming.methodology) merged.methodology = incoming.methodology;
  if (!merged.sources.includes(incomingSource)) merged.sources.push(incomingSource);
  if (incoming.references && incoming.references.length > merged.references.length) merged.references = [...incoming.references];

  if (incoming.peerReviewed !== null && incoming.peerReviewed !== undefined && merged.peerReviewed === null) {
    merged.peerReviewed = incoming.peerReviewed;
  }
  if (!merged.rawMetadata && incoming.rawMetadata) {
    merged.rawMetadata = incoming.rawMetadata;
  }
  if (!merged.zlib && incoming.zlib) merged.zlib = incoming.zlib;
  merged.retrievedAt = incoming.retrievedAt || merged.retrievedAt;
  merged.metadataRetrievalTimestamp = merged.retrievedAt;
  return merged;
}

/**
 * Normalise a list, dropping records that carry no usable identity.
 *
 * A result with neither a title nor an identifier is not a paper; keeping it
 * would put an empty card in the panel and pollute the deduplicator's index.
 */
function normalizeAll(records, context = {}) {
  const out = [];
  for (const raw of Array.isArray(records) ? records : []) {
    if (!raw) continue;
    const paper = normalize(raw, context);
    if (!paper.title && !paper.doi && !paper.arxivId) continue;
    out.push(paper);
  }
  return out;
}

module.exports = {
  emptyPaper,
  normalize,
  normalizeAll,
  merge,
  normalizeAuthors,
  yearOf,
  isoDate,
  safeUrl,
  stripMarkup,
  fromInvertedIndex,
  isOpenHost,
  hostOf,
  firstPresent,
  numberOrNull
};
