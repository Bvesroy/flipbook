/* ============================================================================
   Search Filters: multi-criteria evaluation for unified research results.

   Filters:
     - Publication year range (yearFrom, yearTo)
     - Author (matches authors list)
     - Research domain (matches domain, topics, categories)
     - Repository (source id)
     - Open-access availability (isOpenAccess / openAccess)
     - PDF availability (has direct PDF link)
     - Publication type (paper, book, journal article, conference, preprint)
     - Peer-reviewed status (journal/proceedings vs preprint)
     - Language (en, fr, de, etc.)
     - Journal / Venue (substring in venue or journal)
     - Conference (matches conference proceedings)
     - License (cc, cc-by, open, etc.)

   All active filters are conjunctive (AND-ed) so they work together.
   ========================================================================== */

function cleanStr(val) {
  if (val == null) return '';
  return String(val).trim().toLowerCase();
}

/** Check if item is peer-reviewed */
function isPeerReviewed(item) {
  if (!item) return false;
  if (item.peerReviewed === true) return true;
  const kind = cleanStr(item.kind);
  const type = cleanStr(item.type);
  const venue = cleanStr(item.venue || item.journal);

  // Preprints are not peer reviewed
  if (item.source === 'arxiv' || type.includes('preprint') || item.isPreprint) {
    if (!item.doi && !venue) return false;
  }

  // Journal or conference proceedings are peer-reviewed
  if (type.includes('journal') || type.includes('proceedings') || type.includes('article')) return true;
  if (venue && (venue.includes('journal') || venue.includes('transactions') || venue.includes('conference') || venue.includes('proceedings') || venue.includes('symposium') || venue.includes('ieee') || venue.includes('acm'))) {
    return true;
  }
  return false;
}

/** Check if item matches a conference */
function isConference(item) {
  if (!item) return false;
  const venue = cleanStr(item.venue || item.journal || item.publisher);
  const type = cleanStr(item.type);
  if (type.includes('proceedings') || type.includes('conference')) return true;
  const confKeywords = ['conference', 'proceedings', 'symposium', 'workshop', 'icml', 'neurips', 'nips', 'iclr', 'cvpr', 'eccv', 'icra', 'iros', 'acl', 'emnlp', 'aaai', 'ijcai', 'kdd', 'sigcomm', 'sigmod'];
  return confKeywords.some((kw) => venue.includes(kw));
}

/** Check if item matches a license */
function matchesLicense(item, filterLicense) {
  const req = cleanStr(filterLicense);
  if (!req) return true;
  const lic = cleanStr(item.license);
  if (!lic) return false;
  if (lic.includes(req)) return true;
  if (req === 'open' && (lic.includes('cc') || lic.includes('public domain') || lic.includes('apache') || lic.includes('mit'))) return true;
  return false;
}

/** Check if item matches publication type */
function matchesPublicationType(item, filterType) {
  const req = cleanStr(filterType);
  if (!req) return true;
  const kind = cleanStr(item.kind);
  const type = cleanStr(item.type);

  if (req === 'book') return kind === 'book' || type.includes('book');
  if (req === 'preprint') return type.includes('preprint') || item.isPreprint || item.source === 'arxiv';
  if (req === 'journal-article' || req === 'journal') return type.includes('journal') || type.includes('article');
  if (req === 'conference') return isConference(item);
  if (req === 'paper') return kind === 'paper' || type.includes('article') || type.includes('preprint');
  return type.includes(req) || kind.includes(req);
}

/**
 * Filter an array of search items against user criteria.
 *
 * @param {Array<object>} items
 * @param {object} filters
 * @returns {Array<object>}
 */
function applyFilters(items, filters = {}) {
  if (!Array.isArray(items) || !items.length) return [];
  if (!filters || typeof filters !== 'object') return items.slice();

  const yearFrom = Number.isFinite(Number(filters.yearFrom)) ? Number(filters.yearFrom) : null;
  const yearTo = Number.isFinite(Number(filters.yearTo)) ? Number(filters.yearTo) : null;
  const authorQuery = cleanStr(filters.author);
  const domainQuery = cleanStr(filters.domain);
  const repository = cleanStr(filters.repository || filters.source);
  const openAccessOnly = filters.openAccessOnly === true || filters.openAccess === true;
  const hasPdfOnly = filters.hasPdf === true || filters.pdfOnly === true;
  const publicationType = cleanStr(filters.publicationType || filters.type);
  const peerReviewedOnly = filters.peerReviewed === true || filters.peerReviewedOnly === true;
  const languageQuery = cleanStr(filters.language);
  const journalQuery = cleanStr(filters.journal || filters.venue);
  const conferenceOnly = filters.conference === true || cleanStr(filters.conference).length > 0;
  const confKeyword = typeof filters.conference === 'string' ? cleanStr(filters.conference) : '';
  const licenseQuery = cleanStr(filters.license);

  // If no filters active, return copy
  const hasActiveFilters = yearFrom !== null || yearTo !== null || authorQuery || domainQuery ||
    repository || openAccessOnly || hasPdfOnly || publicationType || peerReviewedOnly ||
    languageQuery || journalQuery || conferenceOnly || licenseQuery;

  if (!hasActiveFilters) return items.slice();

  return items.filter((item) => {
    if (!item) return false;

    // 1. Year range filter
    if (yearFrom !== null || yearTo !== null) {
      const year = Number(item.year);
      if (!Number.isFinite(year)) {
        // If year bounds are specified, undated items don't match
        return false;
      }
      if (yearFrom !== null && year < yearFrom) return false;
      if (yearTo !== null && year > yearTo) return false;
    }

    // 2. Author filter
    if (authorQuery) {
      const authors = Array.isArray(item.authors) ? item.authors : [];
      const authorText = authors.map((a) => cleanStr(typeof a === 'string' ? a : a && a.name)).join(' ');
      if (!authorText.includes(authorQuery)) return false;
    }

    // 3. Domain / Subject filter
    if (domainQuery) {
      const singleDomain = cleanStr(item.domain || item.subject);
      const domains = Array.isArray(item.domains) ? item.domains.map((d) => cleanStr(d && d.label ? d.label : d)) : [];
      const categories = Array.isArray(item.categories) ? item.categories.map(cleanStr) : [];
      const topics = Array.isArray(item.topics) ? item.topics.map((t) => cleanStr(t && t.display_name ? t.display_name : t)) : [];
      const allDomains = [singleDomain, ...domains, ...categories, ...topics].join(' ');
      if (!allDomains.includes(domainQuery)) return false;
    }

    // 4. Repository / Source filter
    if (repository) {
      const itemSources = Array.isArray(item.sources) ? item.sources.map(cleanStr) : [cleanStr(item.source)];
      if (!itemSources.includes(repository)) return false;
    }

    // 5. Open access availability filter
    if (openAccessOnly) {
      const isOa = item.isOpenAccess === true || item.openAccess === true || Boolean(item.pdfUrl);
      if (!isOa) return false;
    }

    // 6. PDF availability filter
    if (hasPdfOnly) {
      const hasPdf = Boolean(item.pdfUrl || (Array.isArray(item.pdfLocations) && item.pdfLocations.length > 0));
      if (!hasPdf) return false;
    }

    // 7. Publication type filter
    if (publicationType && !matchesPublicationType(item, publicationType)) {
      return false;
    }

    // 8. Peer-reviewed status filter
    if (peerReviewedOnly && !isPeerReviewed(item)) {
      return false;
    }

    // 9. Language filter
    if (languageQuery) {
      const lang = cleanStr(item.language);
      if (lang && !lang.startsWith(languageQuery)) return false;
    }

    // 10. Journal / Venue filter
    if (journalQuery) {
      const venue = cleanStr(item.venue || item.journal || item.publisher);
      if (!venue.includes(journalQuery)) return false;
    }

    // 11. Conference filter
    if (conferenceOnly) {
      if (!isConference(item)) return false;
      if (confKeyword && confKeyword !== 'true') {
        const venue = cleanStr(item.venue || item.journal);
        if (!venue.includes(confKeyword)) return false;
      }
    }

    // 12. License filter
    if (licenseQuery && !matchesLicense(item, licenseQuery)) {
      return false;
    }

    return true;
  });
}

module.exports = {
  applyFilters,
  isPeerReviewed,
  isConference,
  matchesLicense,
  matchesPublicationType
};
