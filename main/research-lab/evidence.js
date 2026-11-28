/* ============================================================================
   Research Lab: evidence builder.

   Turns real retrieval results into source-grounded evidence. Nothing in this
   module invents a source, an author, a DOI, a quote or a finding: every item
   is derived from a passage or record that `retrieval` actually returned, the
   quote is a literal slice of the retrieved text, and a source abstract lives
   in `abstract` rather than `quote`.

   Design constraints inherited from contracts.js and RESEARCH_LAB_INTERFACES:

     - CommonJS, Node built-ins only, no new dependencies.
     - Every method returns plain data that survives IPC structured cloning.
     - collect() is cancellation-aware via an AbortSignal-like `signal`.
     - Analysis is deterministic and local: relevance is real token overlap,
       conflicts need literal opposing cues about a shared subject, and coverage
       is a real token-membership test.

   The returned object shape mirrors store.addEvidence/hydrateEvidence exactly
   so a caller can hand an item straight to persistence.
   ========================================================================== */

const {
  EVIDENCE_KIND, SOURCE_TYPE, CEILINGS, DEFAULTS, FAILURE,
  clampInt, oneLine, normalizeText, tokenize, splitSentences,
  evidenceKey, confidenceFor, id: makeId
} = require('./contracts');

const MAX_QUOTE_CHARS = 400;
const MAX_CORROBORATIONS = 50;
const MAX_STRENGTH_TITLES = 3;

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                        */
/* ------------------------------------------------------------------------- */

function asString(value) {
  return value == null ? '' : String(value);
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(value) {
  const n = finite(value, 0);
  return Math.max(0, Math.min(1, n));
}

function round3(value) {
  return Math.round(finite(value, 0) * 1000) / 1000;
}

function uniqueStrings(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : (values == null ? [] : [values])) {
    const text = oneLine(value);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function aborted(signal) {
  return Boolean(signal && signal.aborted);
}

function safeLog(log, message) {
  try {
    if (typeof log === 'function') log(message);
  } catch (_) {
    // Logging must never change the result of an evidence operation.
  }
}

/** Keep only structured-cloneable primitives, arrays and plain objects. */
function plainClone(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 3) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => plainClone(entry, depth + 1) ?? null);
  }
  if (typeof value !== 'object') return undefined;
  const out = {};
  for (const key of Object.keys(value).slice(0, 60)) {
    const copy = plainClone(value[key], depth + 1);
    if (copy !== undefined) out[key] = copy;
  }
  return out;
}

function errorMessage(err) {
  if (err && typeof err === 'object') return oneLine(err.message) || 'retrieval failed';
  return oneLine(err) || 'retrieval failed';
}

function pushError(errors, log, stage, err, code) {
  const entry = { stage, code: code || FAILURE.INTERNAL, message: errorMessage(err) };
  errors.push(entry);
  safeLog(log, `evidence ${stage}: ${entry.message}`);
  return entry;
}

function mergeRetrievalErrors(errors, log, stage, list) {
  for (const item of Array.isArray(list) ? list : []) {
    if (item && typeof item === 'object') {
      errors.push({
        stage,
        code: oneLine(item.code) || 'retrieval',
        message: oneLine(item.message) || 'retrieval returned an error'
      });
    } else {
      errors.push({ stage, code: 'retrieval', message: oneLine(item) || 'retrieval returned an error' });
    }
  }
}

/* ------------------------- tokens and relevance -------------------------- */

function queryTokens(question, terms) {
  const parts = [oneLine(question), ...uniqueStrings(terms)];
  const out = [];
  const seen = new Set();
  for (const token of tokenize(parts.join(' '))) {
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function countOverlap(text, tokens) {
  const set = new Set(tokenize(text));
  let hits = 0;
  for (const token of tokens) if (set.has(token)) hits++;
  return hits;
}

/**
 * Relevance is measured, not guessed: recall of the query terms in the
 * retrieved text, blended with the retrieval rank when it is finite. Both
 * components are clamped to [0,1] so an arbitrary BM25-style score cannot
 * dominate the token-overlap signal.
 */
function relevanceFor(text, tokens, retrievalScore) {
  const hits = countOverlap(text, tokens);
  const overlap = tokens.length ? hits / tokens.length : 0;
  const rank = clamp01(retrievalScore);
  return {
    score: round3(0.7 * overlap + 0.3 * rank),
    overlap: round3(overlap),
    matchedTerms: hits,
    queryTerms: tokens.length
  };
}

/**
 * Pick a sentence that is a LITERAL substring of the retrieved text.
 * splitSentences() collapses whitespace, so a candidate is only accepted when
 * the raw text actually contains it; otherwise a literal leading slice is used.
 */
function pickQuote(rawText, tokens, maxChars) {
  const text = asString(rawText);
  if (!text) return '';
  let best = '';
  let bestHits = -1;
  for (const sentence of splitSentences(text)) {
    const at = text.indexOf(sentence);
    if (at < 0) continue;
    const hits = countOverlap(sentence, tokens);
    if (hits > bestHits) {
      best = sentence;
      bestHits = hits;
    }
  }
  if (!best) best = text;
  return best.length > maxChars ? best.slice(0, maxChars) : best;
}

function sourceTypeFor(value, fallback) {
  const key = oneLine(value).toLowerCase();
  return Object.prototype.hasOwnProperty.call(SOURCE_TYPE, key) ? SOURCE_TYPE[key] : fallback;
}

function authorsText(value) {
  return Array.isArray(value) ? value.map(oneLine).filter(Boolean).join(', ') : oneLine(value);
}

function makeConfidence(item, corroborations) {
  const count = Array.isArray(corroborations) ? corroborations.length : 0;
  const result = confidenceFor(item.score, count);
  item.confidence = result.score;
  item.metadata = { ...(item.metadata || {}), confidenceLevel: result.level, corroborations: corroborations || [] };
  return item;
}

/* ------------------------------------------------------------------------- */
/* Normalization of retrieval results                                        */
/* ------------------------------------------------------------------------- */

function passageToEvidence(passage, context) {
  const p = passage && typeof passage === 'object' ? passage : {};
  const title = oneLine(p.title || (p.metadata && p.metadata.title) || '');
  const rawText = asString(p.text);
  const location = plainClone(p.location || {
    documentId: p.documentId || null,
    page: p.page || null,
    chapter: p.chapter || null
  }) || {};
  const documentId = oneLine(p.documentId || location.documentId || '');
  const sourceType = sourceTypeFor(p.source, SOURCE_TYPE.LIBRARY);
  const sourceId = documentId || oneLine(p.id || location.id || '');
  const quote = pickQuote(rawText, context.tokens, MAX_QUOTE_CHARS);
  const relevance = relevanceFor(`${rawText} ${title}`, context.tokens, p.score);
  const retrievalScore = finite(p.score, 0);

  const item = {
    id: makeId('evidence', `${sourceId}:${quote.slice(0, 80)}`),
    key: '',
    sessionId: context.sessionId || null,
    agentId: context.agentId || null,
    kind: EVIDENCE_KIND.PASSAGE,
    sourceType,
    sourceId: sourceId || null,
    documentId: documentId || null,
    title,
    authors: authorsText(p.authors),
    year: p.year == null ? null : oneLine(p.year) || null,
    url: p.url || null,
    doi: p.doi || null,
    identifier: p.identifier || null,
    location,
    quote: quote || null,
    abstract: null,
    analysis: null,
    metadata: {
      retrievedText: rawText,
      retrievalScore,
      overlap: relevance.overlap,
      matchedTerms: relevance.matchedTerms,
      queryTerms: relevance.queryTerms,
      query: context.question || '',
      terms: context.terms || [],
      subject: title,
      retrieved: plainClone(p.metadata) || {},
      corroborations: []
    },
    score: relevance.score,
    confidence: 0,
    createdAt: null
  };
  item.key = evidenceKey(item);
  return makeConfidence(item, []);
}

function recordToEvidence(record, context) {
  const r = record && typeof record === 'object' ? record : {};
  const title = oneLine(r.title || '');
  const sourceAbstract = asString(r.abstract || r.text);
  const hasAbstract = Boolean(normalizeText(sourceAbstract));
  const sourceId = oneLine(r.id || r.identifier || r.doi || r.url || '');
  const relevance = relevanceFor(`${sourceAbstract} ${title}`, context.tokens, r.score);
  const retrievalScore = finite(r.score, 0);

  // A source-supplied abstract is never presented as a literal quote. When a
  // record has no abstract at all its retrieved title is the only grounded
  // text, so it is kept as verified bibliographic metadata instead.
  const quote = hasAbstract ? null : pickQuote(title, context.tokens, MAX_QUOTE_CHARS);

  const item = {
    id: makeId('evidence', `${sourceId}:${title.slice(0, 80)}`),
    key: '',
    sessionId: context.sessionId || null,
    agentId: context.agentId || null,
    kind: hasAbstract ? EVIDENCE_KIND.ABSTRACT : EVIDENCE_KIND.METADATA,
    sourceType: SOURCE_TYPE.EXTERNAL,
    sourceId: sourceId || null,
    documentId: null,
    title,
    authors: authorsText(r.authors),
    year: r.year == null ? null : oneLine(r.year) || null,
    url: r.url || null,
    doi: r.doi || null,
    identifier: oneLine(r.identifier || r.id || '') || null,
    location: null,
    quote,
    abstract: hasAbstract ? sourceAbstract : null,
    analysis: null,
    metadata: {
      retrievedText: hasAbstract ? sourceAbstract : title,
      retrievalScore,
      overlap: relevance.overlap,
      matchedTerms: relevance.matchedTerms,
      queryTerms: relevance.queryTerms,
      query: context.question || '',
      terms: context.terms || [],
      subject: title,
      provider: oneLine(r.source) || null,
      retrieved: plainClone(r.metadata) || {},
      corroborations: []
    },
    score: relevance.score,
    confidence: 0,
    createdAt: null
  };
  item.key = evidenceKey(item);
  return makeConfidence(item, []);
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                   */
/* ------------------------------------------------------------------------- */

function createEvidenceBuilder({ retrieval = {}, store = {}, log = () => {} } = {}) {
  /* ------------------------------- validate ------------------------------ */

  function validate(item) {
    if (!item || typeof item !== 'object') return { valid: false, reason: 'evidence item is not an object' };

    const identity = [
      item.sourceId, item.documentId, item.url, item.doi, item.identifier
    ].map(oneLine).filter(Boolean);
    if (!identity.length) return { valid: false, reason: 'evidence has no source identity' };

    const text = [item.quote, item.abstract, item.title].map(asString).filter((s) => normalizeText(s));
    if (!text.length) return { valid: false, reason: 'evidence has no text' };

    const quote = asString(item.quote);
    if (quote.trim()) {
      const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
      const retrievedText = meta.retrievedText == null ? null : asString(meta.retrievedText);
      if (retrievedText != null) {
        if (retrievedText.includes(quote)) return { valid: true, reason: null };
        if (normalizeText(retrievedText).includes(normalizeText(quote))) return { valid: true, reason: null };
        return { valid: false, reason: 'quote is not present in the retrieved text' };
      }
    }
    return { valid: true, reason: null };
  }

  /* -------------------------------- dedupe ------------------------------- */

  function corroborationOf(item) {
    return {
      id: item.id || item.key || null,
      sourceId: item.sourceId || item.documentId || item.url || item.source || null,
      score: finite(item.score, 0)
    };
  }

  function mergeCorroborations(...groups) {
    const merged = [];
    const seen = new Set();
    for (const group of groups) {
      for (const entry of Array.isArray(group) ? group : []) {
        if (!entry || typeof entry !== 'object') continue;
        const key = `${oneLine(entry.id)}|${oneLine(entry.sourceId)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          id: entry.id || null,
          sourceId: entry.sourceId || null,
          score: finite(entry.score, 0)
        });
        if (merged.length >= MAX_CORROBORATIONS) return merged;
      }
    }
    return merged;
  }

  /** O(n) content-based dedupe keyed by evidenceKey; highest score wins. */
  function dedupe(items) {
    const winners = new Map();
    const order = [];
    for (const raw of Array.isArray(items) ? items : []) {
      if (!raw || typeof raw !== 'object') continue;
      const item = plainClone(raw) || {};
      const key = oneLine(item.key) || evidenceKey(item);
      item.key = key;
      const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
      const current = winners.get(key);
      if (!current) {
        const corroborations = mergeCorroborations(meta.corroborations, [corroborationOf(item)]);
        item.corroborations = corroborations;
        makeConfidence(item, corroborations);
        winners.set(key, item);
        order.push(key);
        continue;
      }

      const currentCorroborations = mergeCorroborations(
        current.corroborations, meta.corroborations, [corroborationOf(item)]
      );
      const better = finite(item.score, 0) > finite(current.score, 0) ||
        (finite(item.score, 0) === finite(current.score, 0) && oneLine(item.id) < oneLine(current.id));
      if (better) {
        item.corroborations = currentCorroborations;
        makeConfidence(item, currentCorroborations);
        winners.set(key, item);
      } else {
        current.corroborations = currentCorroborations;
        makeConfidence(current, currentCorroborations);
      }
    }
    return order.map((key) => winners.get(key)).filter(Boolean);
  }

  /* ------------------------------- conflicts ----------------------------- */

  const CUE_PAIRS = [
    { id: 'magnitude', pos: ['higher than', 'greater than', 'increased', 'increases', 'larger than'], neg: ['lower than', 'less than', 'decreased', 'decreases', 'smaller than'] },
    { id: 'efficiency', pos: ['more efficient', 'faster', 'improved', 'improves', 'enhanced'], neg: ['less efficient', 'slower', 'worsened', 'worsens', 'degraded'] },
    { id: 'significance', pos: ['significant', 'statistically significant'], neg: ['not significant', 'insignificant', 'no significant'] },
    { id: 'direction', pos: ['positive effect', 'beneficial', 'advantage'], neg: ['negative effect', 'harmful', 'disadvantage'] },
    { id: 'agreement', pos: ['consistent with', 'supports', 'confirms'], neg: ['inconsistent with', 'contradicts', 'contradicts the'] }
  ];

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function containsPhrase(haystack, phrase) {
    const needle = oneLine(phrase).toLowerCase();
    if (!needle) return false;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}(?=$|[^a-z0-9])`);
    return re.test(haystack);
  }

  function cuesFor(item) {
    const text = normalizeText([
      asString(item.quote), asString(item.abstract), asString(item.title)
    ].filter(Boolean).join(' ')).toLowerCase();
    if (!text) return [];
    const cues = [];
    for (const pair of CUE_PAIRS) {
      const neg = pair.neg.find((phrase) => containsPhrase(text, phrase)) || null;
      let scrubbed = text;
      for (const phrase of pair.neg) scrubbed = scrubbed.split(phrase).join(' ');
      const pos = pair.pos.find((phrase) => containsPhrase(scrubbed, phrase)) || null;
      // Text that states both sides is ambiguous about which claim it makes.
      if (neg && pos) continue;
      if (neg) cues.push({ family: pair.id, polarity: -1, phrase: neg });
      else if (pos) cues.push({ family: pair.id, polarity: 1, phrase: pos });
    }
    return cues;
  }

  function subjectTokens(item) {
    const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const set = new Set(tokenize([asString(item.title), asString(meta.subject), asString(meta.question)].join(' ')));
    if (set.size < 2) {
      for (const token of tokenize(`${asString(item.quote)} ${asString(item.abstract)}`)) {
        set.add(token);
        if (set.size >= 8) break;
      }
    }
    return set;
  }

  function sharedSubject(a, b) {
    if (!a.size || !b.size) return [];
    const shared = [];
    for (const token of a) if (b.has(token)) shared.push(token);
    const union = a.size + b.size - shared.length;
    if (shared.length < 2 || shared.length / union < 0.34) return [];
    return shared.sort();
  }

  /** Literal opposing cues, same subject, different evidence. No guesswork. */
  function conflicts(items) {
    const byFamily = new Map();
    const records = [];
    for (const raw of Array.isArray(items) ? items : []) {
      if (!raw || typeof raw !== 'object') continue;
      const id = oneLine(raw.id) || oneLine(raw.key) || evidenceKey(raw);
      const record = { id, item: raw, cues: cuesFor(raw), subject: subjectTokens(raw) };
      records.push(record);
      for (const cue of record.cues) {
        if (!byFamily.has(cue.family)) byFamily.set(cue.family, { pos: [], neg: [] });
        byFamily.get(cue.family)[cue.polarity > 0 ? 'pos' : 'neg'].push(record);
      }
    }

    const out = [];
    const seenPairs = new Set();
    for (const [family, sides] of byFamily) {
      for (const positive of sides.pos) {
        for (const negative of sides.neg) {
          if (positive.id === negative.id) continue;
          const shared = sharedSubject(positive.subject, negative.subject);
          if (!shared.length) continue;
          const pairKey = [positive.id, negative.id].sort().join('|');
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const positiveCue = positive.cues.find((cue) => cue.family === family && cue.polarity > 0);
          const negativeCue = negative.cues.find((cue) => cue.family === family && cue.polarity < 0);
          const reason = `${family}: "${positiveCue.phrase}" vs "${negativeCue.phrase}" about ${shared.slice(0, 4).join(', ')}`;
          out.push({ a: positive.id, b: negative.id, reason, evidence: [positive.id, negative.id] });
        }
      }
    }
    return out;
  }

  /* -------------------------------- coverage ----------------------------- */

  function coverage(items, question) {
    const terms = queryTokens(question, []);
    if (!terms.length) return { covered: [], missing: [] };
    // Built once per call: O(total tokens + terms) with O(1) membership tests.
    const seenTokens = buildTokens();
    const seen = new Set();
    const covered = [];
    const missing = [];
    for (const term of terms) {
      if (seen.has(term)) continue;
      seen.add(term);
      (seenTokens.has(term) ? covered : missing).push(term);
    }
    return { covered, missing };

    function buildTokens() {
      const set = new Set();
      for (const raw of Array.isArray(items) ? items : []) {
        if (!raw || typeof raw !== 'object') continue;
        const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
        for (const token of tokenize([
          asString(raw.title), asString(raw.quote), asString(raw.abstract),
          asString(raw.analysis), asString(meta.retrievedText)
        ].join(' '))) set.add(token);
      }
      return set;
    }
  }

  /* ------------------------------- summarize ----------------------------- */

  function summarize(items) {
    const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === 'object');
    if (!list.length) return 'No evidence collected.';

    const kinds = {};
    const sources = {};
    for (const item of list) {
      const kind = oneLine(item.kind) || 'unknown';
      const source = oneLine(item.sourceType || item.source) || 'unknown';
      kinds[kind] = (kinds[kind] || 0) + 1;
      sources[source] = (sources[source] || 0) + 1;
    }
    const format = (counts) => Object.keys(counts).sort()
      .map((key) => `${key}=${counts[key]}`).join(', ');

    const strongest = list.slice().sort((a, b) => {
      const delta = finite(b.score, 0) - finite(a.score, 0);
      return delta !== 0 ? delta : (oneLine(a.id) < oneLine(b.id) ? -1 : oneLine(a.id) > oneLine(b.id) ? 1 : 0);
    }).slice(0, MAX_STRENGTH_TITLES);

    const lines = [
      `${list.length} evidence item${list.length === 1 ? '' : 's'} collected.`,
      `Kinds: ${format(kinds)}.`,
      `Sources: ${format(sources)}.`,
      'Strongest evidence:'
    ];
    strongest.forEach((item, index) => {
      const title = oneLine(item.title).slice(0, 100) || oneLine(item.id) || '(untitled)';
      lines.push(`${index + 1}. ${title} (score ${round3(item.score).toFixed(3)})`);
    });
    return lines.join('\n');
  }

  /* -------------------------------- collect ------------------------------ */

  async function collect(params = {}) {
    const input = params && typeof params === 'object' ? params : {};
    const signal = input.signal;
    const question = oneLine(input.question);
    const terms = uniqueStrings(input.terms);
    const errors = [];
    const evidence = [];

    if (aborted(signal)) {
      pushError(errors, log, 'collect', 'cancelled before retrieval', FAILURE.CANCELLED);
      return { evidence, errors };
    }

    const query = question || terms[0] || '';
    const limit = clampInt(input.limit, 1, CEILINGS.evidence, DEFAULTS.evidence);
    const documentIds = uniqueStrings(input.documentIds);
    const sources = uniqueStrings(input.sources);
    const options = { documentIds, sources, limit, signal };
    const context = { sessionId: input.sessionId, agentId: input.agentId, question, terms, tokens: queryTokens(question, terms) };

    let passages = [];
    let records = [];

    try {
      if (typeof retrieval.searchLibrary === 'function') {
        const result = await retrieval.searchLibrary(query, options);
        const envelope = result && typeof result === 'object' ? result : {};
        passages = Array.isArray(envelope.passages) ? envelope.passages : [];
        mergeRetrievalErrors(errors, log, 'library', envelope.errors);
      } else {
        pushError(errors, log, 'library', 'retrieval.searchLibrary is unavailable', FAILURE.INTERNAL);
      }
    } catch (err) {
      pushError(errors, log, 'library', err, FAILURE.NETWORK);
    }

    if (aborted(signal)) {
      pushError(errors, log, 'collect', 'cancelled after library retrieval', FAILURE.CANCELLED);
      return { evidence, errors };
    }

    try {
      if (typeof retrieval.searchExternal === 'function') {
        const result = await retrieval.searchExternal(query, options);
        const envelope = result && typeof result === 'object' ? result : {};
        records = Array.isArray(envelope.records) ? envelope.records : [];
        mergeRetrievalErrors(errors, log, 'external', envelope.errors);
      } else {
        pushError(errors, log, 'external', 'retrieval.searchExternal is unavailable', FAILURE.INTERNAL);
      }
    } catch (err) {
      pushError(errors, log, 'external', err, FAILURE.NETWORK);
    }

    if (aborted(signal)) {
      pushError(errors, log, 'collect', 'cancelled after external retrieval', FAILURE.CANCELLED);
      return { evidence, errors };
    }

    const candidates = [];
    for (const passage of passages) {
      if (aborted(signal)) break;
      try { candidates.push(passageToEvidence(passage, context)); }
      catch (err) { pushError(errors, log, 'passage', err, FAILURE.INVALID_OUTPUT); }
    }
    for (const record of records) {
      if (aborted(signal)) break;
      try { candidates.push(recordToEvidence(record, context)); }
      catch (err) { pushError(errors, log, 'record', err, FAILURE.INVALID_OUTPUT); }
    }

    const selected = dedupe(candidates).slice(0, limit);
    for (const item of selected) {
      if (aborted(signal)) {
        pushError(errors, log, 'collect', 'cancelled before persistence', FAILURE.CANCELLED);
        break;
      }
      const verdict = validate(item);
      if (!verdict.valid) {
        pushError(errors, log, 'validate', `${oneLine(item.id) || item.key}: ${verdict.reason}`, FAILURE.INVALID_OUTPUT);
        continue;
      }
      try {
        const saved = typeof store.addEvidence === 'function' ? store.addEvidence(item) : null;
        evidence.push(saved && typeof saved === 'object' ? saved : item);
      } catch (err) {
        pushError(errors, log, 'persist', err, FAILURE.INTERNAL);
      }
    }

    if (!evidence.length && !errors.length) {
      pushError(errors, log, 'collect', 'no evidence found in any source', FAILURE.NO_EVIDENCE);
    }
    return { evidence, errors };
  }

  return { collect, dedupe, conflicts, validate, coverage, summarize };
}

module.exports = { createEvidenceBuilder };
