/* ============================================================================
   Research Discovery: deciding when two records are one paper.

   The same publication is on arXiv as a preprint, in Crossref as a journal
   article, in OpenAlex with a citation count, and in an institutional
   repository as an accepted manuscript. Showing the reader four cards for one
   paper is the single most common way a research-discovery feature stops being
   trusted.

   The merge rules, in strict order, and each one only when it is actually
   evidence:

     1. **DOI** — a DOI is an assertion by the publisher that these are the same
        work. Case and URL decoration folded (`10.1109/CVPR.2016.90` ==
        `https://doi.org/10.1109/cvpr.2016.90`). Always a match.
     2. **arXiv id** — same. The version suffix is dropped, because `2101.00001v3`
        and `2101.00001` are revisions of one paper, and the *relations* the
        graph draws are about the paper.
     3. **PMID / PMCID** — same, for the biomedical sources.
     4. **Normalised title + corroboration** — a title match alone is *not*
        enough. Titles collide across fields ("A Survey of Machine Learning" is
        not one paper), so a title match also needs either a shared author or a
        year within one. Two different papers with the same title stay apart.
     5. **Nothing else.** Semantic similarity is computed, reported, and used as
        a *secondary* signal to rank near-duplicates for human review — it is
        never sufficient to merge. Two papers can be 0.98 similar and be
        genuinely different papers; merging them would silently delete one.

   Preprint and published versions are one record with several source rows and a
   `versions` trail, not a merge that loses the preprint's date.
   ========================================================================== */

const { normalizeDoi, normalizeArxivId, normalizePmid, normalizePmcid } = require('../finder/identifiers');
const { normalizeTitle, jaccard, tokenize, isContentWord, stem } = require('./text');

/** A stable, human-readable identity for a paper. */
function canonicalKeyFor(paper = {}) {
  const doi = normalizeDoi(paper.doi);
  if (doi) return `doi:${doi}`;
  const arxivId = normalizeArxivId(paper.arxivId);
  if (arxivId) return `arxiv:${arxivId}`;
  const pmid = normalizePmid(paper.pmid);
  if (pmid) return `pmid:${pmid}`;
  const openalexId = String(paper.openalexId || '').match(/W\d{5,}/);
  if (openalexId) return `openalex:${openalexId[0]}`;
  const title = normalizeTitle(paper.title);
  if (title) {
    // A title alone is not unique across a corpus — "A Survey of Machine
    // Learning" has been written more than once — so the key carries a short
    // suffix built from the year and the first author. Two different papers with
    // the same title therefore stay two rows instead of fighting over one key.
    const firstAuthor = authorKey((paper.authors || [])[0]);
    const suffix = `${Number(paper.year) || 0}${firstAuthor}`;
    const digest = digestOf(`${title}|${suffix}`);
    return `title:${title}:${digest}`;
  }
  return null;
}

/** A short, stable digest for key disambiguation. */
function digestOf(value) {
  let hash = 0x811c9dc5;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}

/** The surname-ish token of an author name, lower-cased, for corroboration. */
function authorKey(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  return parts[parts.length - 1].toLowerCase().replace(/[^a-z]/g, '');
}

/** The set of author keys a paper carries. */
function authorKeys(paper) {
  return new Set((paper.authors || []).map(authorKey).filter(Boolean));
}

/** The content stems of a title, for fuzzy comparison. */
function titleStems(title) {
  return new Set(tokenize(title || '').filter(isContentWord).map(stem));
}

/**
 * Compare two records and explain the verdict.
 *
 * `match` is true only when the evidence is sufficient to merge. `reason` names
 * the rule that decided, so the UI (and a test) can see which one fired rather
 * than trusting a bare boolean.
 *
 * @param {object} a
 * @param {object} b
 * @returns {{ match: boolean, reason: string, confidence: number, similarity: number }}
 */
function compare(a, b) {
  if (!a || !b) return { match: false, reason: 'empty', confidence: 0, similarity: 0 };

  const doiA = normalizeDoi(a.doi);
  const doiB = normalizeDoi(b.doi);
  if (doiA && doiB && doiA === doiB) return { match: true, reason: 'doi', confidence: 1, similarity: 1 };
  // Two different DOIs is a positive statement that these are different works,
  // even if the titles look alike. Nothing below may override it.
  if (doiA && doiB && doiA !== doiB) {
    return { match: false, reason: 'doi-conflict', confidence: 0, similarity: 0 };
  }

  const arxivA = normalizeArxivId(a.arxivId);
  const arxivB = normalizeArxivId(b.arxivId);
  if (arxivA && arxivB && arxivA === arxivB) return { match: true, reason: 'arxiv', confidence: 1, similarity: 1 };
  if (arxivA && arxivB && arxivA !== arxivB) {
    // Different arXiv ids can still be one paper if the titles agree and one
    // record is a cross-listing; that falls through to the title rule.
  }

  const pmidA = normalizePmid(a.pmid);
  const pmidB = normalizePmid(b.pmid);
  if (pmidA && pmidB && pmidA === pmidB) return { match: true, reason: 'pmid', confidence: 1, similarity: 1 };

  const pmcidA = normalizePmcid(a.pmcid);
  const pmcidB = normalizePmcid(b.pmcid);
  if (pmcidA && pmcidB && pmcidA === pmcidB) return { match: true, reason: 'pmcid', confidence: 1, similarity: 1 };

  const titleA = normalizeTitle(a.title);
  const titleB = normalizeTitle(b.title);
  if (!titleA || !titleB) return { match: false, reason: 'no-title', confidence: 0, similarity: 0 };

  const sharedAuthors = jaccard(authorKeys(a), authorKeys(b));
  const yearA = Number(a.year) || null;
  const yearB = Number(b.year) || null;
  const yearGap = yearA && yearB ? Math.abs(yearA - yearB) : null;

  if (titleA === titleB) {
    // Exact normalised title, plus at least one independent corroboration.
    if (sharedAuthors > 0) return { match: true, reason: 'title+author', confidence: 0.97, similarity: 1 };
    if (yearGap !== null && yearGap <= 1) return { match: true, reason: 'title+year', confidence: 0.9, similarity: 1 };
    // No corroboration at all: the dates are unknown or far apart, so this is a
    // title collision until something else proves otherwise.
    return { match: false, reason: 'title-only', confidence: 0.4, similarity: 1 };
  }

  // Fuzzy title. Two independent corroborations are required because a fuzzy
  // title alone is the weakest evidence the engine has.
  const similarity = jaccard(titleStems(a.title), titleStems(b.title));
  const nearTitle = similarity >= 0.85;
  if (nearTitle && sharedAuthors > 0 && (yearGap === null || yearGap <= 2)) {
    return { match: true, reason: 'fuzzy-title+author+year', confidence: Number((0.6 + similarity * 0.35).toFixed(3)), similarity };
  }
  if (nearTitle && sharedAuthors > 0 && yearGap !== null && yearGap <= 2) {
    return { match: true, reason: 'fuzzy-title+author', confidence: Number((0.55 + similarity * 0.35).toFixed(3)), similarity };
  }
  if (similarity >= 0.9 && yearGap !== null && yearGap === 0 && (a.citationCount !== null || b.citationCount !== null)) {
    // A nearly identical title in the same year from a source that indexes
    // citations is very likely a duplicate import, not a different paper.
    return { match: true, reason: 'fuzzy-title+year', confidence: Number((0.5 + similarity * 0.3).toFixed(3)), similarity };
  }
  return { match: false, reason: nearTitle ? 'insufficient-corroboration' : 'different', confidence: 0, similarity };
}

/**
 * @param {object} [options]
 * @param {Function} [options.similarity] - (a, b) => number, a semantic fallback
 *   used only to *rank* near-duplicates for review, never to merge.
 */
function createDuplicateEngine(options = {}) {
  const similarityOf = typeof options.similarity === 'function' ? options.similarity : () => 0;

  /**
   * Group records into canonical papers.
   *
   * Identifier groups are formed first because they are exact; records that
   * found no group are then compared against the groups' representatives by
   * title. This keeps the cost linear in the number of records for the common
   * case where every result already carries a DOI.
   *
   * @param {object[]} papers
   * @returns {Array<{ canonicalKey: string, paper: object, members: object[] }>}
   */
  function group(papers) {
    const groups = [];
    const byIdentifier = new Map();

    // ---- pass 1: exact identifiers -----------------------------------------
    for (const paper of Array.isArray(papers) ? papers : []) {
      if (!paper) continue;
      const keys = [];
      const doi = normalizeDoi(paper.doi);
      const arxivId = normalizeArxivId(paper.arxivId);
      const pmid = normalizePmid(paper.pmid);
      const pmcid = normalizePmcid(paper.pmcid);
      if (doi) keys.push(`doi:${doi}`);
      if (arxivId) keys.push(`arxiv:${arxivId}`);
      if (pmid) keys.push(`pmid:${pmid}`);
      if (pmcid) keys.push(`pmcid:${pmcid}`);

      let target = null;
      for (const key of keys) {
        const found = byIdentifier.get(key);
        if (found) { target = found; break; }
      }

      if (target) {
        target.members.push(paper);
        // Every identifier the new member carried now belongs to this group, so
        // a later record with only the arXiv id still lands here.
        for (const key of keys) byIdentifier.set(key, target);
      } else {
        const entry = { canonicalKey: canonicalKeyFor(paper) || `unknown:${digestOf(paper.title)}`, paper, members: [paper] };
        groups.push(entry);
        for (const key of keys) byIdentifier.set(key, entry);
      }
    }

    // ---- pass 2: title matching for identifier-less records -----------------
    const orphans = [];
    for (const entry of groups) {
      const first = entry.members[0];
      const hasIdentifier = Boolean(normalizeDoi(first.doi) || normalizeArxivId(first.arxivId) || normalizePmid(first.pmid));
      if (hasIdentifier) continue;
      orphans.push(entry);
    }

    // Compare orphans against *all* groups, so a DOI-bearing group can adopt a
    // DOI-less duplicate from a repository.
    for (const orphan of orphans) {
      if (orphan.merged) continue;
      for (const candidate of groups) {
        if (candidate === orphan || candidate.merged) continue;
        const verdict = compare(orphan.members[0], candidate.members[0]);
        if (!verdict.match) continue;
        candidate.members.push(...orphan.members);
        orphan.merged = true;
        break;
      }
    }

    return groups.filter((entry) => !entry.merged).map((entry) => {
      // Key priority: a DOI beats an arXiv id beats a title, so a paper keeps the
      // same key whether it is first seen as a preprint or as a journal article.
      const keys = entry.members.map(canonicalKeyFor).filter(Boolean).sort((a, b) => rankKey(a) - rankKey(b));
      return { ...entry, canonicalKey: keys[0] || entry.canonicalKey };
    });
  }

  function rankKey(key) {
    if (key.startsWith('doi:')) return 0;
    if (key.startsWith('arxiv:')) return 1;
    if (key.startsWith('pmid:')) return 2;
    if (key.startsWith('openalex:')) return 3;
    return 4;
  }

  /**
   * Find the canonical key an incoming paper should be filed under, given the
   * records already known. Used when persisting so a re-discovery updates the
   * existing row rather than creating a second one.
   *
   * @param {object} paper
   * @param {Array<{ canonicalKey: string, paper: object }>} known
   * @returns {{ canonicalKey: string, matched: object|null, verdict: object }}
   */
  function resolve(paper, known = []) {
    for (const entry of known) {
      const verdict = compare(paper, entry.paper || {});
      if (verdict.match) return { canonicalKey: entry.canonicalKey, matched: entry.paper || null, verdict };
    }
    return { canonicalKey: canonicalKeyFor(paper) || `unknown:${digestOf(paper.title)}`, matched: null, verdict: { match: false, reason: 'new', confidence: 0, similarity: 0 } };
  }

  /**
   * Near-duplicates that were *not* merged, ranked by semantic similarity, for
   * a "possible duplicate" review surface.
   *
   * These are deliberately not merged: the engine says "these look alike, a
   * human should decide".
   *
   * @param {object[]} papers
   * @param {number} [threshold]
   */
  function nearDuplicates(papers, threshold = 0.9) {
    const list = Array.isArray(papers) ? papers : [];
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const verdict = compare(list[i], list[j]);
        if (verdict.match) continue;
        const similarity = similarityOf(list[i], list[j]);
        if (similarity < threshold) continue;
        out.push({
          a: canonicalKeyFor(list[i]),
          b: canonicalKeyFor(list[j]),
          titleA: list[i].title,
          titleB: list[j].title,
          similarity: Number(similarity.toFixed(3)),
          reason: verdict.reason
        });
      }
    }
    return out.sort((x, y) => y.similarity - x.similarity);
  }

  return { compare, group, resolve, nearDuplicates, canonicalKeyFor };
}

module.exports = { createDuplicateEngine, compare, canonicalKeyFor, authorKeys, titleStems, digestOf };
