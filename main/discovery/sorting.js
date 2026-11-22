/* ============================================================================
   Search Sorting: relevance and criteria-based ranking for search results.

   Options:
     - 'relevance': Weighted lexical overlap + citation signal + multi-source boost
     - 'newest': Publication year descending, undated last
     - 'oldest': Publication year ascending, undated last
     - 'cited': Citation count descending, unindexed last (never invented)
     - 'updated': Recently updated or published descending
     - 'title': Alphabetical by normalized title
     - 'source': Alphabetical by source name
   ========================================================================== */

const { tokenize, isContentWord, stem } = require('../research/text');

function cleanTitle(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Compute an honest relevance score for an item against a query */
function computeRelevance(item, queryTokens, queryPhrase) {
  if (!item) return 0;
  let score = 0;

  const title = String(item.title || '');
  const titleLower = title.toLowerCase();
  const abstract = String(item.abstract || '').toLowerCase();
  const authors = (Array.isArray(item.authors) ? item.authors : []).map((a) => (typeof a === 'string' ? a : a && a.name) || '').join(' ').toLowerCase();

  // 1. Exact phrase matches (strongest signal)
  if (queryPhrase && queryPhrase.length > 3) {
    if (titleLower.includes(queryPhrase)) score += 80;
    else if (abstract.includes(queryPhrase)) score += 30;
  }

  // 2. Token overlap in title and abstract
  let titleMatches = 0;
  let abstractMatches = 0;
  let authorMatches = 0;

  for (const token of queryTokens) {
    if (titleLower.includes(token)) {
      titleMatches += 1;
      score += 20;
    }
    if (abstract.includes(token)) {
      abstractMatches += 1;
      score += 5;
    }
    if (authors.includes(token)) {
      authorMatches += 1;
      score += 15;
    }
  }

  // Fraction of query terms covered in title
  if (queryTokens.length > 0 && titleMatches === queryTokens.length) {
    score += 40; // All terms in title!
  }

  // 3. Multi-source corroboration boost
  // If the same paper was found in multiple independent repositories, it is likely significant
  const sourceCount = (Array.isArray(item.sources) && item.sources.length) || 1;
  if (sourceCount > 1) {
    score += Math.min(30, (sourceCount - 1) * 10);
  }

  // 4. Citation count signal (logarithmic dampening)
  // Only where factual citation count exists — never invented
  if (Number.isFinite(Number(item.citationCount)) && Number(item.citationCount) > 0) {
    const citations = Number(item.citationCount);
    score += Math.min(25, Math.log10(1 + citations) * 6);
  }

  // 5. Open access / PDF availability bonus
  if (item.isOpenAccess || item.pdfUrl) {
    score += 5;
  }

  // 6. Recency modest bonus for recent work
  const year = Number(item.year);
  if (Number.isFinite(year)) {
    const currentYear = new Date().getFullYear();
    if (year >= currentYear - 3) score += 4;
    else if (year >= currentYear - 7) score += 2;
  }

  return score;
}

/**
 * Sort search items according to chosen sort option.
 *
 * @param {Array<object>} items
 * @param {string} sortKey - 'relevance' | 'newest' | 'oldest' | 'cited' | 'updated' | 'title' | 'source'
 * @param {string} [query] - required for 'relevance'
 * @returns {Array<object>} sorted copy
 */
function sortResults(items, sortKey = 'relevance', query = '') {
  if (!Array.isArray(items) || items.length <= 1) return items ? items.slice() : [];

  const copy = items.slice();
  const key = String(sortKey || 'relevance').toLowerCase();

  if (key === 'newest') {
    return copy.sort((a, b) => {
      const yearA = Number(a.year);
      const yearB = Number(b.year);
      const validA = Number.isFinite(yearA);
      const validB = Number.isFinite(yearB);
      if (validA && !validB) return -1;
      if (!validA && validB) return 1;
      if (validA && validB && yearA !== yearB) return yearB - yearA;

      // Fallback to published date
      const dateA = a.published ? new Date(a.published).getTime() : 0;
      const dateB = b.published ? new Date(b.published).getTime() : 0;
      return (Number.isFinite(dateB) ? dateB : 0) - (Number.isFinite(dateA) ? dateA : 0);
    });
  }

  if (key === 'oldest') {
    return copy.sort((a, b) => {
      const yearA = Number(a.year);
      const yearB = Number(b.year);
      const validA = Number.isFinite(yearA);
      const validB = Number.isFinite(yearB);
      if (validA && !validB) return -1;
      if (!validA && validB) return 1;
      if (validA && validB && yearA !== yearB) return yearA - yearB;

      const dateA = a.published ? new Date(a.published).getTime() : Infinity;
      const dateB = b.published ? new Date(b.published).getTime() : Infinity;
      return (Number.isFinite(dateA) ? dateA : Infinity) - (Number.isFinite(dateB) ? dateB : Infinity);
    });
  }

  if (key === 'cited' || key === 'citations' || key === 'most-cited') {
    return copy.sort((a, b) => {
      const countA = a.citationCount != null && Number.isFinite(Number(a.citationCount)) ? Number(a.citationCount) : -1;
      const countB = b.citationCount != null && Number.isFinite(Number(b.citationCount)) ? Number(b.citationCount) : -1;
      if (countA !== countB) return countB - countA;
      // Secondary sort: year
      return (Number(b.year) || 0) - (Number(a.year) || 0);
    });
  }

  if (key === 'updated' || key === 'recently-updated') {
    return copy.sort((a, b) => {
      const dateA = a.updated || a.published || a.retrievedAt;
      const dateB = b.updated || b.published || b.retrievedAt;
      const timeA = dateA ? new Date(dateA).getTime() : 0;
      const timeB = dateB ? new Date(dateB).getTime() : 0;
      if (timeA !== timeB) return timeB - timeA;
      return (Number(b.year) || 0) - (Number(a.year) || 0);
    });
  }

  if (key === 'title' || key === 'alphabetical') {
    return copy.sort((a, b) => {
      const titleA = cleanTitle(a.title);
      const titleB = cleanTitle(b.title);
      return titleA.localeCompare(titleB);
    });
  }

  if (key === 'source') {
    return copy.sort((a, b) => {
      const srcA = String(a.source || (a.sources && a.sources[0]) || '').toLowerCase();
      const srcB = String(b.source || (b.sources && b.sources[0]) || '').toLowerCase();
      if (srcA !== srcB) return srcA.localeCompare(srcB);
      return cleanTitle(a.title).localeCompare(cleanTitle(b.title));
    });
  }

  // Default: 'relevance'
  const queryPhrase = cleanTitle(query);
  const queryTokens = tokenize(query || '').filter(isContentWord).map(stem);

  // Pre-calculate score
  const scored = copy.map((item) => ({
    item,
    score: computeRelevance(item, queryTokens, queryPhrase)
  }));

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Tie-break by citation count then year
    const citeDiff = (Number(b.item.citationCount) || 0) - (Number(a.item.citationCount) || 0);
    if (citeDiff !== 0) return citeDiff;
    return (Number(b.item.year) || 0) - (Number(a.item.year) || 0);
  });

  return scored.map((s) => s.item);
}

module.exports = {
  sortResults,
  computeRelevance
};
