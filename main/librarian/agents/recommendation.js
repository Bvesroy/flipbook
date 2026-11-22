/* ============================================================================
   Research Librarian: the recommendation agent.

   A recommendation is only useful if the reader can see why it is there. Every
   item this agent produces carries a reason built from a fact the library
   actually holds — a shared concept, an earlier publication year, a subject the
   reader has been returning to — and the reason is stored with the item, not
   regenerated at render time.

   The groups are deliberately narrow:

     similar            same subject or strong semantic overlap
     foundational       older work sharing the document's concepts
     advanced           newer work in the same subject
     adjacent-discipline a different subject that shares concepts
     missing-foundation  a concept the document uses that nothing else covers
     emerging-interest   a subject the reader's activity is moving toward

   "Missing foundation" is phrased as an observation about the library, never as
   a claim that the reader lacks knowledge. An empty shelf is not a gap in a
   person.
   ========================================================================== */

const { recommendationMessages } = require('../prompts');
const { normalizeRecommendations } = require('../validate');
const { sharedTerms, lexicalSimilarity } = require('../heuristic');
const { cosine } = require('../../research/embed');
const { ERROR, LIMITS, PROMPT_VERSION } = require('../contracts');

const GROUPS = Object.freeze({
  similar: { label: 'Similar papers', order: 1 },
  foundational: { label: 'Foundational reading', order: 2 },
  advanced: { label: 'More advanced research', order: 3 },
  'adjacent-discipline': { label: 'Related disciplines', order: 4 },
  'missing-foundation': { label: 'Concepts not yet covered', order: 5 },
  'emerging-interest': { label: 'Emerging interest', order: 6 }
});

function slugTerm(term) {
  return String(term || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function yearsBetween(a, b) {
  const left = Number(a);
  const right = Number(b);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  return right - left;
}

/**
 * Build candidate recommendations without a model.
 *
 * @param {object} input
 * @param {object} input.doc current document
 * @param {object[]} input.library other documents, normalized
 * @param {object[]} [input.interests]
 * @param {number} [input.limit]
 */
function buildCandidates({ doc, library = [], interests = [], limit = LIMITS.maxRecommendations } = {}) {
  const out = [];
  const seen = new Set();
  const push = (entry) => {
    const identity = `${entry.kind}|${entry.target_key}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    out.push(entry);
  };

  for (const other of library) {
    if (!other || String(other.bookId) === String(doc.bookId)) continue;
    const key = other.key || `book:${other.bookId}`;
    const semantic = cosine(doc.embedding, other.embedding);
    const lexical = lexicalSimilarity(doc, other);
    const shared = sharedTerms(doc, other, 4);
    const score = Math.max(semantic, lexical);
    const yearGap = yearsBetween(doc.year, other.year);
    const sameSubject = String(doc.primarySubject || '').toLowerCase() === String(other.primarySubject || '').toLowerCase();

    if (score >= 0.5 || (sameSubject && score >= 0.35)) {
      push({
        kind: 'similar',
        target_key: key,
        bookId: other.bookId,
        title: other.title,
        score,
        reason: shared.length
          ? `Shares ${shared.join(', ')} with this document.`
          : sameSubject
            ? `Also classified under ${other.primarySubject || doc.primarySubject}.`
            : `Semantically close to this document (${Math.round(score * 100)}% similarity); similarity is an estimate, not a citation.`,
        evidence: { shared, semantic, lexical }
      });
    }

    if (sameSubject && yearGap !== null && yearGap <= -3 && (score >= 0.35 || shared.length)) {
      push({
        kind: 'foundational',
        target_key: key,
        bookId: other.bookId,
        title: other.title,
        score: Math.min(1, score + 0.1),
        reason: `Published ${Math.abs(yearGap)} years earlier in the same subject${shared.length ? `, and it covers ${shared.join(', ')}` : ''}.`,
        evidence: { yearGap, shared }
      });
    }

    if (sameSubject && yearGap !== null && yearGap >= 2) {
      push({
        kind: 'advanced',
        target_key: key,
        bookId: other.bookId,
        title: other.title,
        score: Math.min(1, score + 0.05),
        reason: `Newer work in ${doc.primarySubject || 'the same subject'} (${other.year}); more recent than the document you are reading.`,
        evidence: { yearGap }
      });
    }

    if (!sameSubject && other.primarySubject && shared.length >= 2) {
      push({
        kind: 'adjacent-discipline',
        target_key: key,
        bookId: other.bookId,
        title: other.title,
        score: Math.min(0.9, score + 0.05),
        reason: `Classified under ${other.primarySubject}, but it shares ${shared.join(', ')} with this document.`,
        evidence: { shared, otherSubject: other.primarySubject }
      });
    }
  }

  // Concepts used here that no other document in the library mentions. The
  // wording is about coverage, not about the reader's knowledge.
  const vocabulary = new Set();
  for (const other of library) {
    for (const term of other.concepts || []) vocabulary.add(String(term.term || term).toLowerCase());
    for (const term of other.keywords || []) vocabulary.add(String(term).toLowerCase());
  }
  const uncovered = (doc.concepts || [])
    .filter((concept) => concept.term && !vocabulary.has(String(concept.term).toLowerCase()))
    .slice(0, 3);
  for (const concept of uncovered) {
    push({
      kind: 'missing-foundation',
      target_key: `concept:${slugTerm(concept.term)}`,
      bookId: null,
      title: concept.term,
      score: 0.5,
      reason: `This document uses “${concept.term}”, but no other document in your library covers it.`,
      evidence: { concept: concept.term, page: concept.page || null }
    });
  }

  for (const interest of interests) {
    if (!interest || !['emerging', 'rising'].includes(interest.trend)) continue;
    const matches = library.filter((other) => String(other.primarySubject || '').toLowerCase() === String(interest.label).toLowerCase());
    for (const match of matches.slice(0, 2)) {
      push({
        kind: 'emerging-interest',
        target_key: match.key || `book:${match.bookId}`,
        bookId: match.bookId,
        title: match.title,
        score: 0.45 + Number(interest.weight || 0) * 0.3,
        reason: `Your reading has been moving toward ${interest.label}; this is in the same subject.`,
        evidence: { interest: interest.label, trend: interest.trend }
      });
    }
  }

  return out.sort((a, b) => Number(b.score) - Number(a.score)).slice(0, limit);
}

function createRecommendationAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ doc, library, interests, signal = null } = {}) {
    const settings = getSettings();
    const candidates = buildCandidates({
      doc,
      library,
      interests,
      limit: Math.max(settings.recommendationLimit, LIMITS.maxRecommendations)
    });
    if (!candidates.length) return { recommendations: candidates, provider: 'local', model: 'rules', aiUsed: false };

    const bookCandidates = candidates.filter((entry) => entry.bookId);
    if (!settings.enabledAgents.recommendation || !bookCandidates.length) {
      return { recommendations: candidates.slice(0, settings.recommendationLimit), provider: 'local', model: 'rules', aiUsed: false };
    }

    try {
      const result = await gateway.chat({
        task: 'recommendations',
        tier: 'fast',
        messages: recommendationMessages(doc, bookCandidates),
        signal,
        contentHash: doc.hash,
        json: true,
        maxTokens: 900,
        cacheOptions: { schema: 'recommendations-v1', candidates: bookCandidates.map((entry) => entry.target_key) }
      });
      const reranked = normalizeRecommendations(result.json, bookCandidates.map((entry) => entry.target_key));
      if (!reranked.length) {
        return { recommendations: candidates.slice(0, settings.recommendationLimit), provider: result.providerId, model: result.model, aiUsed: true };
      }
      const byKey = new Map(bookCandidates.map((entry) => [entry.target_key, entry]));
      const merged = [];
      for (const item of reranked) {
        const base = byKey.get(item.candidate);
        if (!base) continue;
        merged.push({
          ...base,
          score: Math.max(Number(base.score) || 0, item.confidence),
          reason: item.reason || base.reason,
          rank: item.rank,
          reranked: true
        });
      }
      // Concept-only recommendations are not candidates for the model rerank;
      // append them after the ranked book items so they are not lost.
      for (const entry of candidates) {
        if (entry.bookId) continue;
        if (merged.some((item) => item.target_key === entry.target_key)) continue;
        merged.push(entry);
      }
      return {
        recommendations: merged.slice(0, settings.recommendationLimit),
        provider: result.providerId,
        model: result.model,
        aiUsed: true
      };
    } catch (err) {
      if (err && err.code === ERROR.CANCELLED) throw err;
      logger(`recommendation rerank skipped: ${err && err.message}`);
      return { recommendations: candidates.slice(0, settings.recommendationLimit), provider: 'local', model: 'rules', aiUsed: false };
    }
  }

  return { run, buildCandidates };
}

module.exports = { createRecommendationAgent, buildCandidates, GROUPS, slugTerm };
