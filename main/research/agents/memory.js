/* ============================================================================
   Deep Research: the shared research workspace.

   Ten agents discover overlapping papers at the same time. Without one owner of
   the collection, two of them overwrite each other's titles and the final list
   is whichever finished last. This file is that owner.

   The rule is **append-only traceability**:

     * a paper is keyed by `canonicalKeyFor`, so a DOI and its arXiv preprint are
       one row instead of two;
     * a second submission merges only into *empty* fields — the first non-empty
       value wins and both submissions are kept;
     * a differing value is recorded as a conflict with the agent that proposed
       it, never applied;
     * every claim (query, gap, recommendation, irrelevance flag) is an event
       with an author and a timestamp, so the UI can show who said what.

   There is deliberately no `updatePaper(key, patch)` entry point. Agents submit;
   the memory merges; the orchestrator decides. An agent cannot reach into another
   agent's finding.

   Queries are also de-duplicated here. Two agents asking arXiv the same question
   is two rate-limited requests and one duplicated result set; `claimQuery`
   returns false the second time and the caller skips the search.
   ========================================================================== */

const { canonicalKeyFor } = require('../dedupe');
const { queryKey, oneLine, CONFIDENCE } = require('./contracts');

const MERGE_FIELDS = [
  'title', 'abstract', 'year', 'venue', 'publisher', 'doi', 'arxivId', 'pmid',
  'pmcid', 'openalexId', 'semanticScholarId', 'coreId', 'isbn', 'landingUrl',
  'pdfUrl', 'license', 'citationCount', 'kind'
];

const ARRAY_FIELDS = ['authors', 'keywords', 'domains', 'institutions', 'datasets', 'concepts', 'sources'];

function isBlank(value) {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'number') return !Number.isFinite(value);
  return false;
}

function sameValue(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, i) => String(value).toLowerCase() === String(b[i]).toLowerCase());
  }
  return String(a == null ? '' : a).trim().toLowerCase() === String(b == null ? '' : b).trim().toLowerCase();
}

/**
 * @param {object} [options]
 * @param {object} [options.limits] - resolved session limits
 * @param {Function} [options.now]
 */
function createResearchMemory(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const limits = options.limits || {};
  const maxPapers = Math.max(20, Number(limits.maxPapers) || 160);

  const papers = new Map();
  const queries = new Map();      // queryKey -> { agentId, query, at, count }
  const gaps = [];
  const recommendations = [];
  const conflicts = [];
  const flags = [];
  const ledger = [];
  const listeners = new Set();
  let seq = 0;
  let truncated = 0;

  function stamp() {
    return new Date(now()).toISOString();
  }

  function emit(change) {
    for (const fn of listeners) {
      try {
        fn(change);
      } catch (err) {
        /* a listener cannot break the shared workspace */
      }
    }
  }

  function record(agentId, type, payload = {}) {
    seq += 1;
    const entry = { seq, at: stamp(), agentId: agentId || null, type, ...payload };
    ledger.push(entry);
    if (ledger.length > 4000) ledger.splice(0, ledger.length - 4000);
    return entry;
  }

  function keyOf(paper) {
    if (paper && paper.canonicalKey) return String(paper.canonicalKey);
    return canonicalKeyFor(paper || {});
  }

  /**
   * Record a search so the same question is not asked twice.
   *
   * @returns {{ claimed: boolean, entry: object|null }}
   */
  function claimQuery(agentId, query) {
    const text = oneLine(query).slice(0, 400);
    if (!text) return { claimed: false, entry: null };
    const key = queryKey(text);
    const existing = queries.get(key);
    if (existing) {
      existing.count += 1;
      record(agentId, 'query-duplicate', { query: text, owner: existing.agentId });
      return { claimed: false, entry: existing };
    }
    const entry = { key, query: text, agentId: agentId || null, at: stamp(), count: 1, results: 0 };
    queries.set(key, entry);
    record(agentId, 'query-claimed', { query: text });
    return { claimed: true, entry };
  }

  /** Note how many records a claimed query produced, for the planner's reuse. */
  function markQueryResults(query, count) {
    const entry = queries.get(queryKey(query));
    if (entry) entry.results = Math.max(entry.results, Number(count) || 0);
  }

  /**
   * Submit one paper from one agent.
   *
   * @param {string} agentId
   * @param {object} paper - a normalized paper
   * @param {{ query?: string, url?: string, source?: string, confidence?: string }} [provenance]
   * @returns {{ status: 'added'|'merged'|'conflict'|'duplicate'|'rejected', key: string|null, conflicts: object[] }}
   */
  function submitPaper(agentId, paper, provenance = {}) {
    if (!paper || typeof paper !== 'object') return { status: 'rejected', key: null, conflicts: [] };
    const key = keyOf(paper);
    if (!key) {
      record(agentId, 'paper-rejected', { reason: 'no-title' });
      return { status: 'rejected', key: null, conflicts: [] };
    }
    const at = stamp();
    const submission = {
      agentId: agentId || null,
      at,
      query: provenance.query ? oneLine(provenance.query).slice(0, 300) : null,
      source: provenance.source || (paper.sources && paper.sources[0]) || null,
      url: safeUrl(provenance.url || paper.landingUrl || paper.pdfUrl),
      confidence: provenance.confidence || CONFIDENCE.UNVERIFIED
    };

    const existing = papers.get(key);
    if (!existing) {
      if (papers.size >= maxPapers) {
        truncated += 1;
        record(agentId, 'paper-rejected', { key, reason: 'above-limit' });
        return { status: 'rejected', key, conflicts: [] };
      }
      const entry = {
        key,
        paper: { ...paper, canonicalKey: key },
        submissions: [submission],
        fieldSources: {},
        conflicts: [],
        verification: null,
        relevance: null,
        flags: [],
        firstSeenAt: at,
        updatedAt: at
      };
      for (const field of MERGE_FIELDS) {
        if (!isBlank(entry.paper[field])) entry.fieldSources[field] = submission;
      }
      papers.set(key, entry);
      record(agentId, 'paper-added', { key, title: entry.paper.title, source: submission.source });
      emit({ kind: 'paper', key, status: 'added', title: entry.paper.title });
      return { status: 'added', key, conflicts: [] };
    }

    // A repeat submission from the same agent for the same key is evidence of
    // overlap, not a new finding. Keep the count, do not duplicate the row.
    const already = existing.submissions.some((entry) => entry.agentId === submission.agentId && entry.source === submission.source);
    if (!already) existing.submissions.push(submission);
    existing.updatedAt = at;

    const raised = [];
    for (const field of MERGE_FIELDS) {
      const incoming = paper[field];
      if (isBlank(incoming)) continue;
      const current = existing.paper[field];
      if (isBlank(current)) {
        existing.paper[field] = incoming;
        existing.fieldSources[field] = submission;
        continue;
      }
      if (sameValue(current, incoming)) continue;
      // Numeric citation counts legitimately differ between sources and grow
      // over time; the larger count is kept as an attributed maximum rather
      // than recorded as a metadata conflict.
      if (field === 'citationCount') {
        if (Number(incoming) > Number(current)) {
          existing.paper[field] = Number(incoming);
          existing.fieldSources[field] = submission;
        }
        continue;
      }
      const conflict = {
        field,
        kept: current,
        seen: incoming,
        keptFrom: existing.fieldSources[field] ? existing.fieldSources[field].agentId : null,
        agentId: submission.agentId,
        source: submission.source,
        at
      };
      existing.conflicts.push(conflict);
      conflicts.push({ key, ...conflict });
      raised.push(conflict);
    }
    for (const field of ARRAY_FIELDS) {
      const incoming = Array.isArray(paper[field]) ? paper[field] : [];
      if (!incoming.length) continue;
      const current = Array.isArray(existing.paper[field]) ? existing.paper[field] : [];
      const merged = [...current];
      for (const value of incoming) {
        const text = String(value == null ? '' : value).trim();
        if (!text) continue;
        if (!merged.some((seen) => String(seen).toLowerCase() === text.toLowerCase())) merged.push(text);
      }
      existing.paper[field] = merged.slice(0, 60);
    }
    if (raised.length) {
      record(agentId, 'paper-conflict', { key, fields: raised.map((c) => c.field) });
      emit({ kind: 'conflict', key, fields: raised.map((c) => c.field) });
    }
    return { status: raised.length ? 'conflict' : 'merged', key, conflicts: raised };
  }

  /** Submit many papers; returns per-status counts. */
  function submitPapers(agentId, list, provenance = {}) {
    const counts = { added: 0, merged: 0, conflict: 0, duplicate: 0, rejected: 0 };
    for (const paper of Array.isArray(list) ? list : []) {
      const outcome = submitPaper(agentId, paper, provenance);
      counts[outcome.status] = (counts[outcome.status] || 0) + 1;
    }
    if (counts.added) emit({ kind: 'counters' });
    return counts;
  }

  function submitGap(agentId, gap) {
    const text = oneLine(gap && (gap.text || gap.gap || gap));
    if (!text) return null;
    const entry = {
      id: `gap-${gaps.length + 1}`,
      text: text.slice(0, 600),
      kind: oneLine(gap && gap.kind) || 'stated-limitation',
      evidence: safeUrl(gap && gap.evidenceUrl) || null,
      quoted: Boolean(gap && gap.quoted),
      agentId: agentId || null,
      at: stamp()
    };
    if (gaps.some((existing) => queryKey(existing.text) === queryKey(entry.text))) return null;
    gaps.push(entry);
    record(agentId, 'gap', { text: entry.text });
    emit({ kind: 'gap', gap: entry });
    return entry;
  }

  function submitRecommendation(agentId, recommendation = {}) {
    const kind = ['agent', 'query', 'conflict', 'irrelevant'].includes(recommendation.kind)
      ? recommendation.kind
      : 'query';
    const value = oneLine(recommendation.value).slice(0, 400);
    if (!value) return null;
    const entry = {
      id: `rec-${recommendations.length + 1}`,
      kind,
      value,
      reason: oneLine(recommendation.reason).slice(0, 400) || null,
      agentId: agentId || null,
      at: stamp(),
      accepted: null
    };
    recommendations.push(entry);
    record(agentId, 'recommendation', { kind, value });
    emit({ kind: 'recommendation', recommendation: entry });
    return entry;
  }

  function flagIrrelevant(agentId, key, reason) {
    const entry = papers.get(String(key));
    if (!entry) return false;
    const flag = { agentId: agentId || null, reason: oneLine(reason).slice(0, 300) || 'not relevant', at: stamp() };
    entry.flags.push(flag);
    flags.push({ key: entry.key, ...flag });
    record(agentId, 'irrelevant', { key: entry.key, reason: flag.reason });
    emit({ kind: 'flag', key: entry.key });
    return true;
  }

  /** Attach the verifier's verdict. Only the verifier may write this field. */
  function setVerification(agentId, key, verification) {
    const entry = papers.get(String(key));
    if (!entry) return false;
    entry.verification = {
      status: verification.status,
      confidence: verification.confidence,
      checks: Array.isArray(verification.checks) ? verification.checks.slice(0, 24) : [],
      reasons: Array.isArray(verification.reasons) ? verification.reasons.slice(0, 12) : [],
      identifier: verification.identifier || null,
      checkedAt: stamp(),
      agentId: agentId || null
    };
    record(agentId, 'verified', { key: entry.key, status: entry.verification.status });
    emit({ kind: 'verified', key: entry.key, status: entry.verification.status });
    return true;
  }

  /** Attach the orchestrator's relevance verdict. Agents do not write this. */
  function setRelevance(key, relevance) {
    const entry = papers.get(String(key));
    if (!entry) return false;
    entry.relevance = {
      score: Math.max(0, Math.min(1, Number(relevance.score) || 0)),
      raw: Number(relevance.raw) || 0,
      reasons: Array.isArray(relevance.reasons) ? relevance.reasons.slice(0, 6) : [],
      categories: Array.isArray(relevance.categories) ? relevance.categories.slice(0, 4) : [],
      at: stamp()
    };
    return true;
  }

  function setSubmissionConfidence(key, agentId, confidence) {
    const entry = papers.get(String(key));
    if (!entry) return false;
    for (const submission of entry.submissions) {
      if (submission.agentId === agentId) submission.confidence = confidence;
    }
    return true;
  }

  function get(key) {
    return papers.get(String(key)) || null;
  }

  function list() {
    return [...papers.values()];
  }

  function counts() {
    let verified = 0;
    let corroborated = 0;
    let unverified = 0;
    let flagged = 0;
    for (const entry of papers.values()) {
      const status = entry.verification && entry.verification.status;
      if (status === CONFIDENCE.VERIFIED) verified += 1;
      else if (status === CONFIDENCE.CORROBORATED) corroborated += 1;
      else unverified += 1;
      if (entry.flags.length) flagged += 1;
    }
    return {
      discovered: papers.size,
      verified,
      corroborated,
      unverified,
      flagged,
      conflicts: conflicts.length,
      gaps: gaps.length,
      queries: queries.size,
      truncated
    };
  }

  /** A serialisable snapshot. Bounded, because it is written to disk. */
  function snapshot() {
    return {
      papers: [...papers.values()],
      queries: [...queries.values()],
      gaps,
      recommendations,
      conflicts: conflicts.slice(-200),
      flags: flags.slice(-200),
      ledger: ledger.slice(-400),
      counts: counts()
    };
  }

  function restore(state = {}) {
    for (const entry of Array.isArray(state.papers) ? state.papers : []) {
      if (!entry || !entry.key) continue;
      papers.set(String(entry.key), {
        submissions: [],
        fieldSources: {},
        conflicts: [],
        verification: null,
        relevance: null,
        flags: [],
        ...entry
      });
    }
    for (const entry of Array.isArray(state.queries) ? state.queries : []) {
      if (entry && entry.key) queries.set(String(entry.key), entry);
    }
    for (const gap of Array.isArray(state.gaps) ? state.gaps : []) gaps.push(gap);
    for (const rec of Array.isArray(state.recommendations) ? state.recommendations : []) recommendations.push(rec);
    for (const conflict of Array.isArray(state.conflicts) ? state.conflicts : []) conflicts.push(conflict);
    for (const flag of Array.isArray(state.flags) ? state.flags : []) flags.push(flag);
    for (const item of Array.isArray(state.ledger) ? state.ledger : []) ledger.push(item);
    if (Number.isFinite(Number(state.counts && state.counts.truncated))) truncated = Number(state.counts.truncated);
  }

  function reset() {
    papers.clear();
    queries.clear();
    gaps.length = 0;
    recommendations.length = 0;
    conflicts.length = 0;
    flags.length = 0;
    ledger.length = 0;
    truncated = 0;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    claimQuery,
    markQueryResults,
    submitPaper,
    submitPapers,
    submitGap,
    submitRecommendation,
    flagIrrelevant,
    setVerification,
    setRelevance,
    setSubmissionConfidence,
    get,
    list,
    counts,
    snapshot,
    restore,
    reset,
    subscribe,
    gaps: () => gaps.slice(),
    recommendations: () => recommendations.slice(),
    conflicts: () => conflicts.slice(),
    queries: () => [...queries.values()],
    events: () => ledger.slice()
  };
}

/** A URL that is safe to show as provenance: http(s) on a dotted host. */
function safeUrl(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (!url.hostname || !url.hostname.includes('.')) return null;
    return url.toString().slice(0, 2000);
  } catch (err) {
    return null;
  }
}

module.exports = { createResearchMemory, safeUrl };
