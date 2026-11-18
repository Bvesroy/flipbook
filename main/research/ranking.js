/* ============================================================================
   Research Discovery: the ranking engine.

   Eleven signals, each computed independently and each able to explain itself,
   then combined with weights. The reasons this is structured that way:

     - a single number with no explanation is not a recommendation, it is an
       assertion. Every contribution here is a named signal with a sentence the
       UI can print, so "94%" always arrives with "because";
     - keyword overlap alone is what the brief forbids, so keywords are only one
       of eleven inputs and they are combined with citation, methodological and
       domain evidence;
     - the score is labelled an *estimate* everywhere it surfaces. It is not a
       scientific measurement and this file never dresses it as one.

   On honesty of the score:

     The final value is a weighted mean of signals that are each in [0,1], so the
     result is also in [0,1]. It is a ranking device. Two papers scored 0.94 and
     0.91 are not "3% more related" in any measurable sense; they are adjacent in
     an ordering, and the UI says so.

   Signals that cannot be computed do not count as zero. A paper with no citation
   data must not be penalised as if it had been cited zero times, so an
   unavailable signal is dropped from the denominator and reported as `null`.
   That single rule is the difference between "less evidence" and "bad paper".
   ========================================================================== */

const { BASE_WEIGHTS, SORTS, SORT_IDS } = require('./constants');
const { jaccard, stem, tokenize, isContentWord } = require('./text');

/** How far back "recent" reaches before the recency signal floors out. */
const RECENCY_HORIZON_YEARS = 8;

/** Citation counts at which the impact signal saturates. */
const IMPACT_SATURATION = 500;

/**
 * Display calibration for the percentage shown next to a recommendation.
 *
 * The raw score is a weighted mean over eleven signals, and most papers have no
 * evidence for four or five of them — no shared author, no citation link, no open
 * access, no venue overlap. A paper that matches strongly on topic and semantics
 * and has nothing else to say therefore lands near 0.35, which is a *correct*
 * score and a *misleading* percentage: printed raw it reads as "36% relevant" for
 * what is usually the best hit in the list.
 *
 * This table maps the raw score to a display percentage so the number a reader
 * sees reflects how the engine actually orders results. It is a monotone display
 * transform, documented here precisely because it is a transform and not a
 * measurement: the raw score is still what sorts the list, and it is what the
 * API returns in `score`.
 *
 * Anchors were set from observed distributions: a topical match with no other
 * evidence sits at ~0.20-0.35, a strong multi-signal match at ~0.55-0.75, and
 * 0.85+ requires a citation link plus several agreeing signals.
 */
const DISPLAY_ANCHORS = [
  [0.00, 0],
  [0.10, 22],
  [0.20, 42],
  [0.35, 66],
  [0.55, 86],
  [0.75, 96],
  [1.00, 99]
];

/** Clamp to [0,1]; shared by the display transform and the engine. */
function clampUnit(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Map a raw score onto the display percentage, linearly between anchors. */
function displayPercent(score) {
  const value = clampUnit(score);
  for (let i = 1; i < DISPLAY_ANCHORS.length; i += 1) {
    const [x1, y1] = DISPLAY_ANCHORS[i];
    if (value <= x1) {
      const [x0, y0] = DISPLAY_ANCHORS[i - 1];
      const span = x1 - x0 || 1;
      return Math.round(y0 + ((value - x0) / span) * (y1 - y0));
    }
  }
  return 99;
}

/** Weight presets by id, resolved once. */
const WEIGHT_SETS = new Map(SORTS.map((entry) => [entry.id, entry.weights]));

/** A comparable set of stems for a paper's topical content. */
function topicSet(paper) {
  const parts = [paper.title || '', (paper.keywords || []).join(' '), (paper.concepts || []).join(' ')];
  return new Set(tokenize(parts.join(' ')).filter(isContentWord).map(stem));
}

/** Method-family vocabulary, used to decide whether two approaches differ. */
const METHOD_FAMILIES = {
  'empirical-benchmark': 'empirical',
  'controlled-experiment': 'empirical',
  simulation: 'computational',
  theoretical: 'analytical',
  survey: 'synthesis',
  'field-study': 'observational',
  'case-study': 'observational',
  systems: 'engineering'
};

/** The default notion of "now" for the recency signal; injectable for tests. */
function defaultClock() {
  return Date.now();
}

/**
 * @param {object} [options]
 * @param {object}   [options.embedder] - from createEmbedder(); supplies semantic similarity
 * @param {Function} [options.now]
 */
function createRankingEngine(options = {}) {
  const embedder = options.embedder || null;
  const now = typeof options.now === 'function' ? options.now : defaultClock;

  /**
   * Semantic similarity between two papers, using stored embeddings when both
   * have one and falling back to title/abstract feature hashing when they do not.
   *
   * Returns `{ value, lexical }` — `value` is null when neither paper has any
   * text to compare, so the caller can drop the signal rather than score it 0.
   */
  function semantic(a, b) {
    if (!a || !b) return { value: null };
    const storedA = a.embedding && a.embedding.vector ? a.embedding : null;
    const storedB = b.embedding && b.embedding.vector ? b.embedding : null;
    if (storedA && storedB && embedder && storedA.model === storedB.model) {
      const value = embedder.similarity(storedA, storedB);
      return { value: clamp01(value), lexical: true };
    }
    // Both embeddings absent: hash the text on the fly. Deterministic, cheap, and
    // honest about being lexical.
    const { localVector, cosine } = require('./embed');
    const vectorA = storedA ? storedA.vector : localVector({ title: a.title, abstract: a.abstract, keywords: a.keywords, concepts: (a.concepts || []).map((c) => (typeof c === 'string' ? c : c.label)) });
    const vectorB = storedB ? storedB.vector : localVector({ title: b.title, abstract: b.abstract, keywords: b.keywords, concepts: (b.concepts || []).map((c) => (typeof c === 'string' ? c : c.label)) });
    if (!vectorA.length || !vectorB.length) return { value: null };
    return { value: clamp01(cosine(vectorA, vectorB)), lexical: true };
  }

  function clamp01(value) {
    return clampUnit(value);
  }

  /** Author overlap, as the fraction of the *candidate's* authors already seen. */
  function authorOverlap(candidate, anchor) {
    const anchorNames = new Map();
    for (const name of anchor.authors || []) {
      const key = normalizeName(name);
      if (key) anchorNames.set(key, name);
    }
    const candidateNames = (candidate.authors || []).map((name) => ({ name, key: normalizeName(name) })).filter((entry) => entry.key);
    if (!anchorNames.size || !candidateNames.length) return { value: null, shared: [], sharedKeys: [] };
    const shared = candidateNames.filter((entry) => anchorNames.has(entry.key));
    if (!shared.length) return { value: 0, shared: [], sharedKeys: [] };
    return {
      value: clamp01(shared.length / candidateNames.length),
      // Display form, so a reason reads "Shares an author (Alice Chen)" rather
      // than a bare surname.
      shared: shared.map((entry) => entry.name),
      sharedKeys: shared.map((entry) => entry.key)
    };
  }

  function normalizeName(name) {
    const parts = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  /**
   * How much the candidate agrees with the anchor's declared domain.
   *
   * Domains arrive with a `score` from the classifier; comparing the *sets* of
   * domain ids is what stops a robotics paper being recommended for a clinical
   * trial that happens to share the word "model".
   */
  function domainAlignment(candidate, anchor, anchors = []) {
    const wanted = new Set((anchor.domains || []).map(domainId).filter(Boolean));
    for (const extra of anchors) for (const id of (extra.domains || []).map(domainId)) if (id) wanted.add(id);
    const offered = (candidate.domains || []).map(domainId).filter(Boolean);
    if (!wanted.size || !offered.length) return { value: null, shared: [] };
    const shared = offered.filter((id) => wanted.has(id));
    return { value: clamp01(shared.length / Math.max(wanted.size, 1)), shared };
  }

  function domainId(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') return entry;
    return entry.id || null;
  }

  /**
   * Interdisciplinary distance.
   *
   * A candidate counts as *foreign* only when its **primary** domain is outside
   * the anchor's domain set. Testing "has any domain the anchor lacks" was the
   * obvious implementation and it was wrong: most papers carry three or four
   * classifier labels, so nearly every paper has some label the anchor does not,
   * and "Research Beyond the Current Domain" filled with in-domain robotics
   * papers. The primary domain is the one the classifier ranked first, and it is
   * the only one that answers "what field is this paper in".
   *
   * A foreign-domain candidate must still overlap enough to be useful, which is
   * enforced by the caller through the topic/semantic floor.
   */
  function crossDomainDistance(candidate, anchor) {
    const anchorDomains = new Set((anchor.domains || []).map(domainId).filter(Boolean));
    const candidateDomains = (candidate.domains || []).map(domainId).filter(Boolean);
    if (!candidateDomains.length || !anchorDomains.size) return { value: null, foreign: [] };
    const primary = candidateDomains[0];
    if (anchorDomains.has(primary)) return { value: 0, foreign: [] };
    return { value: 1, foreign: [primary], primary };
  }

  /** Methodological agreement, or deliberate divergence. */
  function methodology(candidate, anchor) {
    const a = anchor.methodology && anchor.methodology.id ? anchor.methodology.id : null;
    const b = candidate.methodology && candidate.methodology.id ? candidate.methodology.id : null;
    if (!a || !b) return { value: null, same: null };
    if (a === b) return { value: 1, same: true };
    const familyA = METHOD_FAMILIES[a];
    const familyB = METHOD_FAMILIES[b];
    if (familyA && familyA === familyB) return { value: 0.65, same: true };
    return { value: 0.25, same: false };
  }

  /** Recency relative to now, floored at 0 after the horizon. */
  function recency(candidate) {
    const year = Number(candidate.year);
    if (!Number.isFinite(year) || year < 1400) return { value: null, year: null };
    const currentYear = new Date(now()).getUTCFullYear();
    const age = Math.max(0, currentYear - year);
    if (age >= RECENCY_HORIZON_YEARS) return { value: 0, year, age };
    return { value: clamp01(1 - age / RECENCY_HORIZON_YEARS), year, age };
  }

  /** Impact from citation counts, logarithmic so a 5000-citation paper does not swamp everything. */
  function impact(candidate) {
    const count = Number(candidate.citationCount);
    if (!Number.isFinite(count) || count < 0) return { value: null, count: null };
    return { value: clamp01(Math.log10(1 + count) / Math.log10(1 + IMPACT_SATURATION)), count };
  }

  /**
   * Novelty: recent *and* not yet highly cited.
   *
   * A brand-new paper with 400 citations is a landmark, not emerging work; a
   * five-year-old paper with 3 citations is not new either. The product of the
   * two shapes is what makes the signal answer its own question.
   */
  function novelty(candidate) {
    const age = recency(candidate);
    const cited = impact(candidate);
    if (age.value === null) return { value: null };
    const freshness = age.value;
    const uncited = cited.value === null ? 0.5 : 1 - Math.min(1, cited.value);
    return { value: clamp01(freshness * (0.35 + 0.65 * uncited)), age: age.age, citations: cited.count };
  }

  /** Open access, with the reason it is or is not available. */
  function openAccess(candidate) {
    if (candidate.isOpenAccess) return { value: 1, status: candidate.oaStatus || 'open' };
    if (candidate.pdfUrl) return { value: 0.35, status: 'publisher-pdf' };
    return { value: 0, status: candidate.oaStatus || 'closed' };
  }

  /**
   * Relationship: does the graph already know how this paper connects?
   *
   * A candidate that cites the anchor, or shares a reference with it, gets a
   * strong signal — stronger than any similarity, because it is a fact rather
   * than an inference.
   */
  function relation(candidate, context = {}) {
    const citesAnchor = Array.isArray(context.citesAnchorKeys) && context.citesAnchorKeys.includes(candidate.canonicalKey);
    const citedByAnchor = Array.isArray(context.referenceKeys) && context.referenceKeys.includes(candidate.canonicalKey);
    const sharedRefs = Number(candidate.sharedReferenceCount) || 0;
    if (citesAnchor) return { value: 1, kind: 'cites-anchor' };
    if (citedByAnchor) return { value: 1, kind: 'anchor-cites' };
    if (sharedRefs > 0) return { value: clamp01(0.4 + Math.min(sharedRefs, 5) * 0.12), kind: 'shared-reference', sharedRefs };
    return { value: 0, kind: null };
  }

  /**
   * Score one candidate.
   *
   * @param {object} candidate   - a normalised paper
   * @param {object} anchor      - the paper the reader has open (normalised)
   * @param {object} [context]
   * @param {string} [context.sortId='relevant']
   * @param {string[]} [context.citesAnchorKeys]
   * @param {string[]} [context.referenceKeys]
   * @param {object[]} [context.topicAnchors] - additional papers in the same topic (for gap/topic runs)
   * @returns {{ score: number, percent: number, signals: object, reasons: Array<object>, weights: object }}
   */
  function score(candidate, anchor, context = {}) {
    const sortId = SORT_IDS.includes(context.sortId) ? context.sortId : 'relevant';
    const multipliers = WEIGHT_SETS.get(sortId) || WEIGHT_SETS.get('relevant');

    const semanticResult = semantic(candidate, anchor);
    const topics = jaccard(topicSet(candidate), topicSet(anchor));
    const authors = authorOverlap(candidate, anchor);
    const domains = domainAlignment(candidate, anchor, context.topicAnchors || []);
    const cross = crossDomainDistance(candidate, anchor);
    const method = methodology(candidate, anchor);
    const rec = recency(candidate);
    const imp = impact(candidate);
    const nov = novelty(candidate);
    const oa = openAccess(candidate);
    const rel = relation(candidate, context);

    const signals = {
      semantic: { value: semanticResult.value, lexical: semanticResult.lexical !== false },
      topic: { value: topics > 0 ? clamp01(topics * 1.6) : (topicSet(candidate).size ? 0 : null) },
      methodology: { value: method.value, same: method.same },
      citation: { value: rel.value, kind: rel.kind, sharedRefs: rel.sharedRefs || 0 },
      recency: { value: rec.value, year: rec.year, age: rec.age === undefined ? null : rec.age },
      author: { value: authors.value, shared: authors.shared },
      impact: { value: imp.value, count: imp.count },
      domain: { value: domains.value, shared: domains.shared },
      novelty: { value: nov.value, age: nov.age === undefined ? null : nov.age },
      oa: { value: oa.value, status: oa.status },
      relation: { value: rel.value, kind: rel.kind, foreign: cross.foreign }
    };

    // Weighted mean over the signals that actually had evidence.
    let weighted = 0;
    let totalWeight = 0;
    const weights = {};
    for (const [name, signal] of Object.entries(signals)) {
      const base = BASE_WEIGHTS[name] || 0;
      const multiplier = multipliers[name] === undefined ? 1 : multipliers[name];
      const weight = base * multiplier;
      weights[name] = Number(weight.toFixed(4));
      if (signal.value === null || signal.value === undefined) continue;
      weighted += weight * signal.value;
      totalWeight += weight;
    }

    const raw = totalWeight > 0 ? weighted / totalWeight : 0;
    const scoreValue = Number(clamp01(raw).toFixed(4));

    return {
      score: scoreValue,
      // Display only. The list is sorted by `score`; this is the readable number.
      percent: displayPercent(scoreValue),
      signals,
      weights,
      reasons: explain(signals, candidate, anchor, sortId)
    };
  }

  /**
   * Turn the signal table into sentences a reader can check.
   *
   * Only signals above a threshold produce a reason, and they are ordered by
   * their contribution, so the first bullet under a card is the strongest thing
   * the engine actually knows.
   */
  function explain(signals, candidate, anchor, sortId) {
    const reasons = [];
    const add = (signal, weight, text) => {
      if (!text) return;
      reasons.push({ signal, contribution: Number(weight.toFixed(4)), text });
    };

    if (signals.topic.value !== null && signals.topic.value >= 0.35) {
      add('topic', BASE_WEIGHTS.topic * signals.topic.value, 'Shares the central research topic and terminology.');
    }
    if (signals.semantic.value !== null && signals.semantic.value >= 0.45) {
      add('semantic', BASE_WEIGHTS.semantic * signals.semantic.value,
        signals.semantic.lexical
          ? `High lexical-semantic overlap with the open paper (${Math.round(signals.semantic.value * 100)}%).`
          : `High semantic overlap with the open paper (${Math.round(signals.semantic.value * 100)}%).`);
    }
    if (signals.methodology.same === true && signals.methodology.value >= 0.6) {
      add('methodology', BASE_WEIGHTS.methodology * signals.methodology.value,
        candidate.methodology ? `Uses a comparable methodology (${candidate.methodology.label.toLowerCase()}).` : 'Uses a comparable methodology.');
    } else if (signals.methodology.same === false) {
      add('methodology', BASE_WEIGHTS.methodology * signals.methodology.value,
        candidate.methodology ? `Approaches the problem differently (${candidate.methodology.label.toLowerCase()}).` : 'Approaches the problem differently.');
    }
    if (signals.relation.kind === 'cites-anchor') {
      add('relation', BASE_WEIGHTS.relation, 'Cites the paper you have open.');
    } else if (signals.relation.kind === 'anchor-cites') {
      add('relation', BASE_WEIGHTS.relation, 'Is referenced by the paper you have open.');
    }
    if (signals.citation.kind === 'shared-reference' && signals.citation.sharedRefs > 0) {
      add('citation', BASE_WEIGHTS.citation * signals.citation.value, `Shares ${signals.citation.sharedRefs} reference${signals.citation.sharedRefs === 1 ? '' : 's'} with the open paper.`);
    }
    if (signals.author.shared && signals.author.shared.length) {
      add('author', BASE_WEIGHTS.author * signals.author.value, `Shares an author (${signals.author.shared.slice(0, 2).join(', ')}).`);
    }
    if (signals.domain.shared && signals.domain.shared.length) {
      add('domain', BASE_WEIGHTS.domain * signals.domain.value, `Same research domain (${signals.domain.shared.map(prettifyDomain).slice(0, 2).join(', ')}).`);
    }
    if (signals.impact.value !== null && signals.impact.value >= 0.5) {
      add('impact', BASE_WEIGHTS.impact * signals.impact.value, `Well cited (${signals.impact.count} citations).`);
    }
    if (signals.recency.value !== null && signals.recency.age !== null && signals.recency.age <= 2) {
      add('recency', BASE_WEIGHTS.recency * signals.recency.value,
        signals.recency.age === 0 ? 'Published this year.' : `Published ${signals.recency.age} year${signals.recency.age === 1 ? '' : 's'} ago.`);
    }
    if (signals.novelty.value !== null && signals.novelty.value >= 0.6 && sortId !== 'cited') {
      add('novelty', BASE_WEIGHTS.novelty * signals.novelty.value, 'New work that has not yet accumulated citations.');
    }
    if (signals.oa.value >= 1) {
      add('oa', BASE_WEIGHTS.oa * signals.oa.value, 'A legally open full text is available.');
    }
    if (signals.relation.foreign && signals.relation.foreign.length) {
      add('relation', BASE_WEIGHTS.domain * 0.5, `Brings in another field (${signals.relation.foreign.map(prettifyDomain).slice(0, 2).join(', ')}).`);
    }

    if (!reasons.length) {
      reasons.push({
        signal: 'weak',
        contribution: 0,
        text: 'No strong signal: this paper is a weak match and is shown for completeness.'
      });
    }

    return reasons.sort((a, b) => b.contribution - a.contribution);
  }

  function prettifyDomain(id) {
    return String(id || '').replace(/-/g, ' ');
  }

  /**
   * Rank a list of candidates.
   *
   * @param {object[]} candidates
   * @param {object} anchor
   * @param {object} [context]
   * @param {number} [context.minRelevance]
   * @param {number} [context.limit]
   * @returns {{ items: Array<object>, dropped: number, sortId: string }}
   */
  function rank(candidates, anchor, context = {}) {
    const minRelevance = Number.isFinite(context.minRelevance) ? Number(context.minRelevance) : 0;
    const limit = Number.isFinite(context.limit) ? Number(context.limit) : 0;
    const scored = [];

    for (const candidate of Array.isArray(candidates) ? candidates : []) {
      if (!candidate) continue;
      const result = score(candidate, anchor, context);
      if (result.score < minRelevance) continue;
      scored.push({ ...candidate, relevance: result });
    }

    scored.sort((a, b) => (b.relevance.score - a.relevance.score)
      || (Number(b.year) || 0) - (Number(a.year) || 0)
      || String(a.title).localeCompare(String(b.title)));

    return {
      items: limit > 0 ? scored.slice(0, limit) : scored,
      dropped: 0,
      sortId: SORT_IDS.includes(context.sortId) ? context.sortId : 'relevant'
    };
  }

  return { score, rank, weightsFor: (sortId) => ({ ...(WEIGHT_SETS.get(sortId) || WEIGHT_SETS.get('relevant')) }), semantic, clamp01, displayPercent };
}

module.exports = { createRankingEngine, WEIGHT_SETS, RECENCY_HORIZON_YEARS, IMPACT_SATURATION, METHOD_FAMILIES, DISPLAY_ANCHORS, displayPercent, clampUnit };