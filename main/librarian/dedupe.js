/* ============================================================================
   Research Librarian: duplicate detection.

   The library already knows how to decide when two catalogue records are one
   paper (`main/research/dedupe.js`). This module applies that rule to *books*,
   which are a different shape: a book row has a title and maybe an author, while
   an imported PDF may have had its DOI extracted only seconds ago.

   Two rules govern it:

     - An identifier is decisive. Equal DOI or arXiv id is the same work; two
       different DOIs are different works, even with identical titles.
     - Similarity is a ranking signal, never a merge decision. A semantic score
       can put a pair in front of the reader for review; it cannot delete a book.

   Nothing here merges files. "Duplicate" is a reviewable proposal like any other.
   ========================================================================== */

const { compare } = require('../research/dedupe');
const { normalizeDoi, normalizeArxivId, titleSimilarity } = require('../finder/identifiers');
const { PROMPT_VERSION } = require('./contracts');

function identityOf(doc) {
  const meta = doc.metadata || {};
  return {
    title: doc.title || meta.title || '',
    authors: (doc.authors && doc.authors.length ? doc.authors : meta.authors) || (meta.author ? [meta.author] : []),
    year: doc.year || meta.year || null,
    doi: doc.doi || meta.doi || null,
    arxivId: doc.arxivId || meta.arxivId || null
  };
}

function fingerprint(doc) {
  const identity = identityOf(doc);
  const doi = normalizeDoi(identity.doi);
  const arxivId = normalizeArxivId(identity.arxivId);
  if (doi) return `doi:${doi}`;
  if (arxivId) return `arxiv:${arxivId}`;
  return null;
}

/**
 * Compare one document with the rest of the library.
 *
 * @param {object} target
 * @param {object[]} others
 * @param {{threshold?:number}} [options]
 */
function findDuplicates(target, others = [], { threshold = 0.9 } = {}) {
  const left = identityOf(target);
  const targetFingerprint = fingerprint(target);
  const results = [];

  for (const other of others) {
    if (!other || String(other.bookId) === String(target.bookId)) continue;
    const right = identityOf(other);
    const verdict = compare(left, right);
    const otherFingerprint = fingerprint(other);

    if (verdict.match) {
      results.push({
        candidate: `book:${other.bookId}`,
        bookId: other.bookId,
        title: other.title || right.title,
        confidence: verdict.confidence,
        reason: describeReason(verdict.reason),
        evidence: { type: verdict.reason, similarity: verdict.similarity },
        sameWork: true
      });
      continue;
    }

    // An exact identifier on both sides is decisive even if the title differs;
    // compare() already handled that. A title-only collision stays a *possible*
    // duplicate, ranked but not asserted.
    if (targetFingerprint && otherFingerprint && targetFingerprint === otherFingerprint) {
      results.push({
        candidate: `book:${other.bookId}`,
        bookId: other.bookId,
        title: other.title || right.title,
        confidence: 0.99,
        reason: 'Both records carry the same persistent identifier.',
        evidence: { type: 'identifier', fingerprint: targetFingerprint },
        sameWork: true
      });
      continue;
    }

    const similarity = Number(verdict.similarity) || titleSimilarity(left.title, right.title) || 0;
    if (similarity >= threshold) {
      results.push({
        candidate: `book:${other.bookId}`,
        bookId: other.bookId,
        title: other.title || right.title,
        confidence: Math.min(0.85, 0.45 + similarity * 0.4),
        reason: `Titles are ${Math.round(similarity * 100)}% alike, but no shared author, year or identifier corroborates it.`,
        evidence: { type: 'title-similarity', similarity },
        sameWork: false
      });
    }
  }

  return results.sort((a, b) => b.confidence - a.confidence).slice(0, 8);
}

function describeReason(reason) {
  switch (reason) {
    case 'doi': return 'Both records carry the same DOI.';
    case 'arxiv': return 'Both records carry the same arXiv identifier.';
    case 'pmid': return 'Both records carry the same PubMed identifier.';
    case 'pmcid': return 'Both records carry the same PubMed Central identifier.';
    case 'title+author': return 'The titles match exactly and the records share an author.';
    case 'title+year': return 'The titles match exactly and the publication years agree.';
    case 'fuzzy-title+author': return 'The titles are nearly identical and the records share an author.';
    case 'fuzzy-title+year': return 'The titles are nearly identical, the years agree, and both records come from citation-indexing sources.';
    default: return 'The records describe the same work.';
  }
}

/** The prompt version stamped on a duplicate proposal. */
function duplicateProvenance(provider, model) {
  return { provider, model, promptVersion: PROMPT_VERSION };
}

module.exports = { findDuplicates, identityOf, fingerprint, duplicateProvenance, describeReason };
