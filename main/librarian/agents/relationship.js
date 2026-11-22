/* ============================================================================
   Research Librarian: the relationship agent.

   Two passes, cheapest first.

   The deterministic pass compares what the library already knows: shared
   concepts, shared keywords, the same subject, the same author, similar method,
   and cosine similarity when both documents have vectors. It is allowed to run
   with no provider and it always produces an explanation in the library's own
   words.

   The model pass is only asked about a short candidate list that the first pass
   already considered plausible. It may name a finer relationship ("prerequisite",
   "related-research") and explain it, but a relationship with no verbatim
   evidence is discounted and flagged rather than presented as support.

   No edge leaves this module as an accepted fact. Every one is `suggested` until
   a person confirms it, and the graph projection treats it that way.
   ========================================================================== */

const { cosine } = require('../../research/embed');
const { relationshipMessages } = require('../prompts');
const { normalizeRelationships } = require('../validate');
const { sentenceAround, lexicalSimilarity, sharedTerms } = require('../heuristic');
const { ERROR, LIMITS, PROMPT_VERSION, isDirectedEdge } = require('../contracts');

function authorKeys(authors = []) {
  return new Set((authors || [])
    .map((name) => String(name || '').trim().split(/\s+/).pop())
    .map((name) => String(name || '').toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean));
}

function sharedAuthors(a, b) {
  const left = authorKeys(a);
  const right = authorKeys(b);
  const out = [];
  for (const key of left) if (right.has(key)) out.push(key);
  return out;
}

function normalizeLabel(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function subjectOverlap(a, b) {
  const left = normalizeLabel(a);
  const right = normalizeLabel(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftWords = new Set(left.split(' ').filter((word) => word.length > 3));
  const rightWords = new Set(right.split(' ').filter((word) => word.length > 3));
  if (!leftWords.size || !rightWords.size) return 0;
  let shared = 0;
  for (const word of leftWords) if (rightWords.has(word)) shared += 1;
  return shared / Math.max(leftWords.size, rightWords.size);
}

/** Rank candidates for the model, and for the deterministic pass. */
function rankCandidates(doc, candidates, { floor = LIMITS.relationshipFloor, limit = LIMITS.maxCandidates } = {}) {
  const scored = [];
  for (const candidate of candidates || []) {
    if (!candidate || String(candidate.bookId) === String(doc.bookId)) continue;
    const lexical = lexicalSimilarity(doc, candidate);
    const semantic = cosine(doc.embedding, candidate.embedding);
    const subject = subjectOverlap(doc.primarySubject, candidate.primarySubject);
    const authors = sharedAuthors(doc.authors || [], candidate.authors || []);
    const score = Math.max(lexical, semantic * 0.9, subject * 0.7) + (authors.length ? 0.08 : 0);
    if (score < floor && !authors.length) continue;
    scored.push({
      ...candidate,
      key: candidate.key || `book:${candidate.bookId}`,
      score: Math.max(0, Math.min(1, score)),
      lexical,
      semantic,
      subject,
      sharedAuthors: authors
    });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

function deterministicEdges(doc, ranked) {
  const edges = [];
  for (const candidate of ranked) {
    const base = {
      from_key: `book:${doc.bookId}`,
      to_key: candidate.key,
      source: 'heuristic',
      provider: 'local',
      model: 'rules',
      prompt_version: PROMPT_VERSION,
      status: 'suggested'
    };
    const sharedConcepts = sharedTerms(doc, candidate, 4);
    const sharedKeywords = [...new Set((doc.keywords || []).map((k) => String(k).toLowerCase()))]
      .filter((keyword) => (candidate.keywords || []).some((other) => String(other).toLowerCase() === keyword))
      .slice(0, 4);

    if (candidate.sharedAuthors.length) {
      edges.push({
        ...base,
        kind: 'same-author',
        weight: 0.6,
        confidence: 0.8,
        explanation: `Both documents list ${candidate.sharedAuthors[0]} as an author.`,
        evidence: JSON.stringify([{ type: 'author', value: candidate.sharedAuthors[0], page: null }])
      });
    }
    if (candidate.subject >= 0.6) {
      edges.push({
        ...base,
        kind: 'same-subject',
        weight: 0.5,
        confidence: 0.55 + candidate.subject * 0.2,
        explanation: `Both documents are classified under ${doc.primarySubject}.`,
        evidence: JSON.stringify([{ type: 'subject', value: doc.primarySubject, page: null }])
      });
    }
    if (sharedConcepts.length) {
      const sample = sentenceAround(doc.segments || [], sharedConcepts[0]);
      edges.push({
        ...base,
        kind: 'shared-concept',
        weight: 0.4 + Math.min(0.3, sharedConcepts.length * 0.08),
        confidence: Math.min(0.8, 0.48 + sharedConcepts.length * 0.07),
        explanation: `Shared scientific concepts: ${sharedConcepts.join(', ')}.`,
        evidence: JSON.stringify([{ type: 'concept', value: sharedConcepts, page: sample ? sample.page : null, quote: sample ? sample.quote : null }])
      });
    } else if (sharedKeywords.length) {
      edges.push({
        ...base,
        kind: 'shared-keyword',
        weight: 0.3,
        confidence: 0.42,
        explanation: `Shared terminology: ${sharedKeywords.join(', ')}. This is a weak signal and is shown as such.`,
        evidence: JSON.stringify([{ type: 'keyword', value: sharedKeywords, page: null }])
      });
    }
    if (doc.methodology && candidate.methodology
      && normalizeLabel(doc.methodology) === normalizeLabel(candidate.methodology)) {
      edges.push({
        ...base,
        kind: 'similar-methodology',
        weight: 0.45,
        confidence: 0.6,
        explanation: `Both use ${doc.methodology} methods.`,
        evidence: JSON.stringify([{ type: 'methodology', value: doc.methodology, page: null }])
      });
    }
    if (candidate.semantic >= 0.58 && !edges.some((edge) => edge.to_key === candidate.key)) {
      edges.push({
        ...base,
        kind: 'related-research',
        weight: candidate.semantic,
        confidence: Math.min(0.7, 0.35 + candidate.semantic * 0.4),
        explanation: `The documents are semantically close (${Math.round(candidate.semantic * 100)}% vector similarity). Similarity is an estimate, not a citation.`,
        evidence: JSON.stringify([{ type: 'embedding', value: candidate.semantic, page: null }])
      });
    }
  }
  return edges;
}

function mergeEdges(deterministic, aiEdges, doc) {
  const byIdentity = new Map();
  const add = (edge) => {
    const identity = `${edge.to_key}|${edge.kind}`;
    const existing = byIdentity.get(identity);
    if (!existing || Number(edge.confidence) > Number(existing.confidence)) byIdentity.set(identity, edge);
  };
  deterministic.forEach(add);
  for (const edge of aiEdges) {
    // A model edge with verified evidence supersedes the heuristic edge of the
    // same kind; without evidence it is still stored, but discounted.
    add({
      from_key: `book:${doc.bookId}`,
      to_key: edge.candidate,
      kind: edge.kind,
      weight: edge.confidence,
      confidence: edge.evidenceVerified ? edge.confidence : edge.confidence * 0.75,
      explanation: edge.explanation || 'A model judged these documents related; no verbatim evidence was verified.',
      evidence: JSON.stringify([{ type: 'quote', quote: edge.evidenceQuote, page: edge.page, verified: edge.evidenceVerified }]),
      source: 'ai',
      provider: edge.providerId,
      model: edge.model,
      prompt_version: PROMPT_VERSION,
      status: 'suggested',
      directed: isDirectedEdge(edge.kind)
    });
  }
  return [...byIdentity.values()];
}

function createRelationshipAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ doc, candidates, signal = null } = {}) {
    const settings = getSettings();
    const ranked = rankCandidates(doc, candidates, {
      floor: settings.relationshipFloor,
      limit: LIMITS.maxCandidates
    });
    if (!ranked.length) return { edges: [], ranked, provider: 'local', model: 'rules', aiUsed: false };

    const deterministic = deterministicEdges(doc, ranked);
    if (!settings.enabledAgents.relationship) {
      return { edges: deterministic, ranked, provider: 'local', model: 'rules', aiUsed: false };
    }

    let aiEdges = [];
    let provider = 'local';
    let model = 'rules';
    let aiUsed = false;
    try {
      const result = await gateway.chat({
        task: 'relationships',
        tier: 'fast',
        messages: relationshipMessages(doc, ranked),
        signal,
        contentHash: doc.hash,
        json: true,
        maxTokens: 1200,
        cacheOptions: { schema: 'relationships-v1', candidates: ranked.map((entry) => entry.key) }
      });
      const normalized = normalizeRelationships(result.json, ranked.map((entry) => entry.key), {
        doc,
        minConfidence: settings.relationshipFloor
      });
      aiEdges = normalized.map((edge) => ({
        ...edge,
        providerId: result.providerId,
        model: result.model
      }));
      provider = result.providerId;
      model = result.model;
      aiUsed = true;
    } catch (err) {
      if (err && err.code === ERROR.CANCELLED) throw err;
      logger(`relationship review fell back to local comparison: ${err && err.message}`);
    }

    const edges = mergeEdges(deterministic, aiEdges, doc)
      .sort((a, b) => Number(b.confidence) - Number(a.confidence))
      .slice(0, settings.maxRelationships);

    return { edges, ranked, provider, model, aiUsed };
  }

  return { run, rankCandidates, deterministicEdges };
}

module.exports = { createRelationshipAgent, rankCandidates, deterministicEdges, subjectOverlap };
