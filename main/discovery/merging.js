/* ============================================================================
   Search Result Merging: multi-repository deduplication and version tracking.

   Identifies duplicates across repositories using:
     - DOI (normalized)
     - arXiv ID (normalized)
     - PMID / PMCID
     - Normalized title + author or year corroboration

   Preserves:
     - All source links (`sourceLinks`)
     - Individual PDF locations (`pdfLocations`)
     - Distinction between preprints, accepted manuscripts and published versions
     - Authoritative citation counts (never invented)
   ========================================================================== */

const { normalizeDoi, normalizeArxivId, normalizePmid, normalizePmcid } = require('../finder/identifiers');
const { normalizeTitle, jaccard, tokenize, isContentWord, stem } = require('../research/text');
const { createDuplicateEngine, canonicalKeyFor } = require('../research/dedupe');

/** Clean and clamp text */
function clean(text, max = 500) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Detect version category of a record */
function detectVersion(record) {
  if (!record) return 'unknown';
  const source = String(record.source || '').toLowerCase();
  const type = String(record.type || record.kind || '').toLowerCase();
  const venue = String(record.venue || record.journal || '').toLowerCase();

  // 1. Preprints
  if (source === 'arxiv' || source === 'osf' || type.includes('preprint') || record.isPreprint) {
    return 'preprint';
  }

  // 2. Published versions
  if (record.doi || source === 'crossref' || source === 'doaj' || source === 'pubmed' ||
      type.includes('journal') || type.includes('proceedings') || venue.includes('journal') ||
      venue.includes('conference') || venue.includes('ieee') || venue.includes('acm')) {
    return 'published';
  }

  // 3. Accepted manuscript (institutional repositories)
  if (source === 'hal' || source === 'zenodo' || source === 'core' || source === 'openaire') {
    return 'acceptedManuscript';
  }

  if (type.includes('book') || source === 'annas' || source === 'googlebooks' || source === 'openlibrary') {
    return 'book';
  }

  return 'published';
}

/** Format human-readable version label */
function versionLabel(version) {
  switch (version) {
    case 'preprint': return 'Preprint';
    case 'published': return 'Published Version';
    case 'acceptedManuscript': return 'Accepted Manuscript';
    case 'book': return 'Book / Monograph';
    default: return 'Online Record';
  }
}

/** Extract reliable PDF location if present */
function extractPdfLocation(record) {
  if (!record) return null;
  const url = record.pdfUrl || (record.raw && record.raw.pdfUrl);
  if (!url || !/^https?:\/\//i.test(String(url))) return null;

  return {
    source: record.source || 'unknown',
    url: String(url),
    version: detectVersion(record),
    versionLabel: versionLabel(detectVersion(record))
  };
}

/** Extract repository landing link */
function extractSourceLink(record) {
  if (!record) return null;
  const source = record.source || 'unknown';
  let url = record.landingUrl || record.url;
  if (!url) {
    if (record.doi) url = `https://doi.org/${encodeURIComponent(record.doi)}`;
    else if (record.arxivId) url = `https://arxiv.org/abs/${encodeURIComponent(record.arxivId)}`;
    else if (record.pmid) url = `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(record.pmid)}`;
    else if (record.md5) url = `https://annas-archive.org/md5/${encodeURIComponent(record.md5)}`;
  }
  if (!url) return null;

  return {
    source,
    url: String(url),
    version: detectVersion(record),
    id: record.id || record.arxivId || record.doi || record.md5 || null
  };
}

/** Merge a group of duplicate records into one unified paper */
function mergeGroup(members) {
  if (!Array.isArray(members) || !members.length) return null;
  if (members.length === 1) {
    const single = members[0];
    const version = detectVersion(single);
    const pdfLoc = extractPdfLocation(single);
    const srcLink = extractSourceLink(single);

    return {
      ...single,
      canonicalKey: canonicalKeyFor(single) || single.id || `item:${clean(single.title).slice(0, 40)}`,
      sources: [single.source || 'unknown'],
      sourceCount: 1,
      sourceLinks: srcLink ? [srcLink] : [],
      pdfLocations: pdfLoc ? [pdfLoc] : [],
      versions: [{ source: single.source, version, label: versionLabel(version), url: srcLink ? srcLink.url : null }],
      primaryVersion: version,
      isPreprint: version === 'preprint',
      hasPublishedVersion: version === 'published'
    };
  }

  // Multiple records to merge!
  // Determine primary record: prefer one with DOI/published, or most complete abstract
  let primary = members[0];
  for (const m of members.slice(1)) {
    if (!primary.doi && m.doi) primary = m;
    else if ((!primary.abstract || primary.abstract.length < 100) && m.abstract && m.abstract.length > 100) {
      primary = m;
    }
  }

  const merged = { ...primary };

  // Aggregate identifiers
  for (const m of members) {
    if (!merged.doi && m.doi) merged.doi = m.doi;
    if (!merged.arxivId && m.arxivId) merged.arxivId = m.arxivId;
    if (!merged.pmid && m.pmid) merged.pmid = m.pmid;
    if (!merged.pmcid && m.pmcid) merged.pmcid = m.pmcid;
    if (!merged.year && m.year) merged.year = m.year;
    if (!merged.venue && (m.venue || m.journal)) merged.venue = m.venue || m.journal;
    if (!merged.publisher && m.publisher) merged.publisher = m.publisher;
    if (m.abstract && (!merged.abstract || m.abstract.length > merged.abstract.length * 1.15)) {
      merged.abstract = m.abstract;
    }
  }

  // Citation counts: take authoritative maximum
  let maxCitations = null;
  let citationSource = null;
  for (const m of members) {
    if (Number.isFinite(Number(m.citationCount))) {
      const count = Number(m.citationCount);
      if (maxCitations === null || count > maxCitations) {
        maxCitations = count;
        citationSource = m.source;
      }
    }
  }
  if (maxCitations !== null) {
    merged.citationCount = maxCitations;
    merged.citationSource = citationSource;
  }

  // Aggregate sources and source links
  const sourcesSet = new Set();
  const sourceLinks = [];
  const seenUrls = new Set();

  for (const m of members) {
    const s = m.source || 'unknown';
    sourcesSet.add(s);
    const link = extractSourceLink(m);
    if (link && !seenUrls.has(link.url)) {
      seenUrls.add(link.url);
      sourceLinks.push(link);
    }
  }
  merged.sources = [...sourcesSet];
  merged.sourceCount = sourcesSet.size;
  merged.sourceLinks = sourceLinks;

  // Aggregate all PDF locations
  const pdfLocations = [];
  const seenPdfUrls = new Set();
  for (const m of members) {
    const loc = extractPdfLocation(m);
    if (loc && !seenPdfUrls.has(loc.url)) {
      seenPdfUrls.add(loc.url);
      pdfLocations.push(loc);
    }
  }
  merged.pdfLocations = pdfLocations;
  if (!merged.pdfUrl && pdfLocations.length > 0) {
    merged.pdfUrl = pdfLocations[0].url;
  }

  // Track distinct versions
  const versions = [];
  const versionTypes = new Set();
  for (const m of members) {
    const ver = detectVersion(m);
    versionTypes.add(ver);
    const srcLink = extractSourceLink(m);
    versions.push({
      source: m.source,
      version: ver,
      label: versionLabel(ver),
      url: srcLink ? srcLink.url : null,
      pdfUrl: m.pdfUrl || null
    });
  }
  merged.versions = versions;
  merged.isPreprint = versionTypes.has('preprint');
  merged.hasPublishedVersion = versionTypes.has('published');
  merged.primaryVersion = merged.hasPublishedVersion ? 'published' : (merged.isPreprint ? 'preprint' : 'acceptedManuscript');

  // Open Access: sticky-true
  if (members.some((m) => m.isOpenAccess || m.openAccess || Boolean(m.pdfUrl))) {
    merged.isOpenAccess = true;
    merged.openAccess = true;
  }

  // Authors: pick longest author list
  let bestAuthors = merged.authors || [];
  for (const m of members) {
    if (Array.isArray(m.authors) && m.authors.length > bestAuthors.length) {
      bestAuthors = m.authors;
    }
  }
  merged.authors = bestAuthors;

  // Canonical key
  merged.canonicalKey = canonicalKeyFor(merged) || members[0].id || `merged:${digest(merged.title)}`;

  return merged;
}

function digest(str) {
  let h = 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h = Math.imul(31, h) + s.charCodeAt(i) | 0;
  }
  return Math.abs(h).toString(36);
}

/**
 * Deduplicate and merge an array of search items from multiple sources.
 *
 * @param {Array<object>} items
 * @returns {Array<object>} merged items
 */
function mergeSearchResults(items) {
  if (!Array.isArray(items) || !items.length) return [];

  const dedupeEngine = createDuplicateEngine();
  const groups = dedupeEngine.group(items);

  return groups.map((g) => mergeGroup(g.members)).filter(Boolean);
}

module.exports = {
  detectVersion,
  versionLabel,
  extractPdfLocation,
  extractSourceLink,
  mergeGroup,
  mergeSearchResults
};
