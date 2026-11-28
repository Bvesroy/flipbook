/* ============================================================================
   Research Lab: research-question generation (Feature 18).

   Additive module. It owns no table and no IPC channel; it reads the same
   retrieval, evidence, store and knowledge surfaces every other Batch 2
   feature uses. Its only write is a `lab_notes` row of type 'question' via
   `store.createNote`, which is how `save` / `list` / `get` work.

   Provenance is the whole design:

     * `existingLiterature` and `citations` contain ONLY evidence ids that were
       either already present in the store or minted here from text actually
       returned by retrieval. Nothing a model names is accepted as literature.
     * `quote` on a new evidence row is the exact retrieved passage; model text
       never enters a quote field.
     * When nothing was retrieved, the question says so instead of pointing at
       an invented source.

   Generation is local and deterministic by default. A provider is an optional
   enhancement: if `model.generateQuestions` exists it is used, else
   `prompts.generateQuestions` + `model.completeJson`. A model result is still
   filtered through the real-id allowlist and back-filled to all seven levels.
   ========================================================================== */

'use strict';

const C = require('./contracts');

const {
  QUESTION_LEVELS,
  QUESTION_LEVEL_LIST,
  SOURCE_TYPE,
  FAILURE,
  clampInt,
  nowIso,
  id: makeId,
  oneLine,
  tokenize,
  uniqueStrings,
  digest,
  evidenceKey,
  splitSentences
} = C;

/* Bounds. Callers can lower them; none can be raised past the contract. */
const MAX_QUERIES = 8;
const MAX_LIBRARY_PER_QUERY = 12;
const MAX_EXTERNAL_PER_QUERY = 8;
const MAX_DOC_SENTENCES = 8;
const MAX_TERMS = 14;
const MAX_STORED_EVIDENCE = 400;
const MAX_CITATIONS = 4;

const NO_LITERATURE = 'No verified literature was retrieved for this question; it is derived from the subject wording only.';
const MODEL_UNVERIFIED = 'This question was drafted by a model: its wording is not a retrieved quote, and any source it names must be checked against the cited evidence ids.';
const CAVEAT = 'Questions are built from material on this machine. An empty citation list means no matching evidence was retrieved here, not that no literature exists in the field.';

/**
 * Search phrases supplied by the feature brief for the worked example. They
 * are used ONLY as retrieval queries. No question asserts any of them as a
 * fact; question text is always assembled from what retrieval actually returns.
 */
const SUBJECT_QUERY_SEEDS = [
  { test: /gravitational\s+wave/i, phrases: [
    'detection sensitivity',
    'signal processing',
    'compact binaries',
    'space detectors',
    'gravitational wave astronomy',
    'numerical relativity'
  ] }
];

/* ------------------------------------------------------------------------- */
/* Small helpers                                                             */
/* ------------------------------------------------------------------------- */

function loggerFrom(log) {
  return typeof log === 'function' ? log : () => {};
}

function isAborted(signal) {
  return Boolean(signal && signal.aborted);
}

function checkSignal(signal) {
  if (isAborted(signal)) {
    const err = new Error('Question generation cancelled');
    err.code = FAILURE.CANCELLED;
    throw err;
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function strings(value, fallback = []) {
  const out = uniqueStrings(asArray(value), 24);
  return out.length ? out : fallback.slice();
}

/** Accept both `{ ok, data }` envelopes and bare arrays/objects. */
function unwrap(value) {
  if (!value || value.ok === false) return null;
  if (Array.isArray(value)) return value;
  if (Array.isArray(value.questions)) return value.questions;
  if (value.data) {
    if (Array.isArray(value.data)) return value.data;
    if (Array.isArray(value.data.questions)) return value.data.questions;
    if (Array.isArray(value.data.items)) return value.data.items;
  }
  return null;
}

function filterIds(value, allowed) {
  // A null allowlist means "keep every id" (used when re-saving an already
  // validated question). An explicit empty set means "keep nothing".
  const set = allowed == null
    ? null
    : (allowed instanceof Set ? allowed : new Set(asArray(allowed)));
  const out = [];
  for (const item of asArray(value)) {
    const idValue = typeof item === 'string' || typeof item === 'number'
      ? String(item)
      : String((item && (item.id || item.evidenceId || item.evidence)) || '');
    if (idValue && (!set || set.has(idValue)) && !out.includes(idValue)) out.push(idValue);
  }
  return out;
}

function stableQuestionId(subject, level, term, index) {
  return `q:${digest(`${subject}|${level}|${term}|${index}`).slice(0, 16)}`;
}

function normalizeLevel(value) {
  const text = oneLine(value).toLowerCase();
  return QUESTION_LEVEL_LIST.find((level) => level === text) || null;
}

/** Load a sibling module only when needed; in a parallel build it may be absent. */
function optionalRequire(name, log) {
  try {
    return require(name);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return null;
    log(`questions: optional module ${name} unavailable: ${err && err.message}`);
    return null;
  }
}

function textOf(record) {
  return oneLine((record && (record.text || record.content || record.quote || record.abstract)) || '');
}

/* ------------------------------------------------------------------------- */
/* Retrieval planning                                                        */
/* ------------------------------------------------------------------------- */

function buildQueries(subject) {
  const base = oneLine(subject);
  const out = [];
  const push = (value) => {
    const text = oneLine(value);
    if (text && !out.some((entry) => entry.toLowerCase() === text.toLowerCase())) out.push(text);
  };
  push(base);

  const tokens = tokenize(base);
  // Adjacent token pairs give a usable fallback query for subjects other than
  // the worked example (e.g. "protein folding rates" -> "protein folding").
  for (let i = 0; i + 1 < tokens.length && out.length < MAX_QUERIES; i += 1) {
    push(`${tokens[i]} ${tokens[i + 1]}`);
  }
  for (const seed of SUBJECT_QUERY_SEEDS) {
    if (seed.test.test(base)) seed.phrases.forEach(push);
  }
  return out.slice(0, MAX_QUERIES);
}

function rankTerms(passages, subject, limit = MAX_TERMS) {
  const counts = new Map();
  for (const passage of passages) {
    for (const term of uniqueStrings(tokenize(passage.text), 200)) {
      counts.set(term, (counts.get(term) || 0) + 1);
    }
  }
  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map((entry) => entry[0]);
  for (const term of tokenize(subject)) {
    if (!ranked.includes(term)) ranked.push(term);
  }
  return ranked.slice(0, limit);
}

function mentions(passage, term) {
  if (!term) return false;
  const needle = oneLine(term).toLowerCase();
  if (!needle) return false;
  const haystack = oneLine(passage.text).toLowerCase();
  if (haystack.includes(needle)) return true;
  return tokenize(passage.text).includes(needle);
}

/** Terms from the brief, used as a last-resort derivation when retrieval is empty. */
function subjectTerms(subject) {
  const base = oneLine(subject);
  const terms = tokenize(base);
  for (const seed of SUBJECT_QUERY_SEEDS) {
    if (seed.test.test(base)) {
      for (const phrase of seed.phrases) terms.push(...tokenize(phrase));
    }
  }
  return uniqueStrings(terms, MAX_TERMS);
}

/* ------------------------------------------------------------------------- */
/* Source analysis                                                           */
/* ------------------------------------------------------------------------- */

function matchesScope(passage, scopes) {
  if (!scopes.length || scopes.includes('all')) return true;
  return scopes.some((scope) => scope === String(passage.sourceType || '').toLowerCase());
}

function scopeList(sourceScope) {
  const raw = Array.isArray(sourceScope)
    ? sourceScope
    : String(sourceScope || '').split(/[\s,|]+/).filter(Boolean);
  return uniqueStrings(raw.map((value) => String(value).toLowerCase()), 8);
}

function subjectTokenSet(subject) {
  const set = new Set(tokenize(subject));
  for (const seed of SUBJECT_QUERY_SEEDS) {
    if (seed.test.test(oneLine(subject))) {
      for (const phrase of seed.phrases) tokenize(phrase).forEach((word) => set.add(word));
    }
  }
  return set;
}

function storedEvidence(store, params, tokens, documentIds, log) {
  if (!store || typeof store.listEvidence !== 'function') return [];
  let rows = [];
  try {
    rows = asArray(store.listEvidence(params.sessionId || params.evidenceSessionId || null, {
      limit: clampInt(params.evidenceLimit, 1, MAX_STORED_EVIDENCE, MAX_STORED_EVIDENCE)
    }));
  } catch (err) {
    log(`questions: could not read stored evidence: ${err && err.message}`);
    return [];
  }
  const wantedDocs = new Set(asArray(documentIds).map(String));
  return rows.filter((row) => {
    if (wantedDocs.has(String(row.documentId || ''))) return true;
    if (!tokens.size) return false;
    const text = `${row.title || ''} ${row.quote || ''} ${row.abstract || ''} ${row.analysis || ''}`;
    return tokenize(text).some((word) => tokens.has(word));
  });
}

function passageFromRow(row) {
  const text = textOf(row) || oneLine(row.title);
  return {
    evidenceId: row.id,
    documentId: row.documentId || row.sourceId || null,
    title: oneLine(row.title),
    page: (row.location && row.location.page) || null,
    text,
    score: Number(row.score) || 0,
    sourceType: String(row.sourceType || SOURCE_TYPE.LIBRARY),
    existing: true
  };
}

function normalizePassage(passage, fallbackSource = SOURCE_TYPE.LIBRARY) {
  const text = textOf(passage);
  if (!text) return null;
  return {
    documentId: passage.documentId || passage.document_id || null,
    title: oneLine(passage.title),
    page: passage.page == null ? null : passage.page,
    chapter: oneLine(passage.chapter) || null,
    text,
    score: Number(passage.score) || 0,
    sourceType: String(passage.source || fallbackSource || SOURCE_TYPE.LIBRARY).toLowerCase(),
    location: passage.location || null,
    metadata: passage.metadata || null
  };
}

function normalizeRecord(record) {
  const abstract = oneLine((record && (record.abstract || record.summary)) || '');
  if (!abstract && !(record && record.title)) return null;
  return {
    id: String((record && (record.id || record.identifier)) || ''),
    source: oneLine(record && record.source) || 'external',
    title: oneLine(record && record.title),
    authors: oneLine(record && record.authors) || '',
    year: record && record.year != null ? String(record.year) : null,
    doi: oneLine(record && record.doi) || null,
    url: oneLine(record && record.url) || null,
    text: abstract || oneLine(record.title),
    abstract,
    score: Number(record && record.score) || 0,
    sourceType: SOURCE_TYPE.EXTERNAL
  };
}

/**
 * Turn a real retrieval result into a persisted evidence row so its id can be
 * cited. A passage's quote is the exact retrieved text; an external record's
 * source-supplied abstract goes in `abstract`, never in `quote`.
 */
function ensureEvidence(store, item, sessionId, byKey, log) {
  const source = item.sourceType === SOURCE_TYPE.EXTERNAL
    ? (item.id || item.url || item.source || 'external')
    : (item.documentId || item.sourceId || SOURCE_TYPE.LIBRARY);
  const evidence = {
    sessionId: sessionId || null,
    key: evidenceKey({
      sourceId: source,
      quote: item.sourceType === SOURCE_TYPE.EXTERNAL ? null : item.text,
      abstract: item.sourceType === SOURCE_TYPE.EXTERNAL ? item.text : null,
      title: item.title
    }),
    kind: item.sourceType === SOURCE_TYPE.EXTERNAL ? 'abstract' : 'passage',
    sourceType: item.sourceType,
    sourceId: String(source),
    documentId: item.documentId || null,
    title: item.title || '',
    quote: item.sourceType === SOURCE_TYPE.EXTERNAL ? null : item.text,
    abstract: item.sourceType === SOURCE_TYPE.EXTERNAL ? (item.abstract || item.text) : null,
    location: item.location || null,
    score: Number(item.score) || 0,
    confidence: 0.5
  };
  const known = byKey.get(evidence.key);
  if (known) return known;
  if (!store || typeof store.addEvidence !== 'function') return null;
  try {
    const row = store.addEvidence(evidence);
    if (row && row.id) {
      byKey.set(evidence.key, row);
      return row;
    }
  } catch (err) {
    log(`questions: evidence write skipped: ${err && err.message}`);
  }
  return null;
}

async function analyzeSources(params, ctx) {
  const { store, retrieval, knowledge, log, signal } = ctx;
  const scopes = scopeList(params.sourceScope);
  const documentIds = uniqueStrings(asArray(params.documentIds), 40);
  const tokens = subjectTokenSet(ctx.subject);
  const queries = buildQueries(ctx.subject);
  const passages = [];
  const warnings = [];
  const byKey = new Map();
  const seen = new Set();

  // 1. Evidence already on disk is the most trustworthy literature pool.
  const stored = storedEvidence(store, params, tokens, documentIds, log);
  for (const row of stored) {
    byKey.set(evidenceKey(row), row);
    const passage = passageFromRow(row);
    if (passage.text && !seen.has(`${passage.documentId}|${passage.text}`)) {
      seen.add(`${passage.documentId}|${passage.text}`);
      passages.push(passage);
    }
  }

  const addPassage = (raw, sourceType) => {
    const passage = normalizePassage(raw, sourceType);
    if (!passage || !matchesScope(passage, scopes)) return;
    const key = `${passage.documentId}|${passage.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    const row = ensureEvidence(store, passage, params.sessionId, byKey, log);
    passages.push({ ...passage, evidenceId: row ? row.id : null });
  };

  const useLibrary = !scopes.length || scopes.includes('all') || scopes.includes(SOURCE_TYPE.LIBRARY);
  const useExternal = !scopes.length || scopes.includes('all') || scopes.includes(SOURCE_TYPE.EXTERNAL);

  // 2. Library passages: each query is a separate, cancellable unit.
  if (useLibrary && retrieval && typeof retrieval.searchLibrary === 'function') {
    for (const query of queries) {
      checkSignal(signal);
      try {
        const result = await retrieval.searchLibrary(query, {
          limit: clampInt(params.passageLimit, 1, 40, MAX_LIBRARY_PER_QUERY),
          documentIds: documentIds.length ? documentIds : undefined,
          signal
        });
        for (const err of asArray(result && result.errors)) warnings.push(`library: ${oneLine(err)}`);
        for (const raw of asArray(result && result.passages)) addPassage(raw, SOURCE_TYPE.LIBRARY);
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`library search failed for "${query}": ${err && err.message}`);
      }
      if (passages.length >= clampInt(params.maxPassages, 1, 200, 80)) break;
    }
  }

  // 3. Selected documents: exact sentences extracted from real document text.
  if (useLibrary && documentIds.length && retrieval && typeof retrieval.documentText === 'function') {
    for (const documentId of documentIds) {
      checkSignal(signal);
      try {
        const doc = await retrieval.documentText(documentId, { signal });
        if (!doc) continue;
        const sentences = splitSentences(doc.text)
          .filter((sentence) => oneLine(sentence).length > 40)
          .sort((a, b) => {
            const sa = tokenize(a).filter((word) => tokens.has(word)).length;
            const sb = tokenize(b).filter((word) => tokens.has(word)).length;
            return sb - sa;
          })
          .slice(0, clampInt(params.sentencesPerDocument, 1, 20, MAX_DOC_SENTENCES));
        for (const sentence of sentences) {
          addPassage({
            documentId,
            title: oneLine(doc.title),
            text: sentence,
            score: 0.5,
            source: SOURCE_TYPE.LIBRARY
          }, SOURCE_TYPE.LIBRARY);
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`document ${documentId} unavailable: ${err && err.message}`);
      }
    }
  }

  // 4. External records: only real source metadata / abstracts.
  if (useExternal && retrieval && typeof retrieval.searchExternal === 'function') {
    for (const query of queries.slice(0, 4)) {
      checkSignal(signal);
      try {
        const result = await retrieval.searchExternal(query, {
          limit: clampInt(params.externalLimit, 1, 20, MAX_EXTERNAL_PER_QUERY),
          sources: params.sources,
          signal
        });
        for (const err of asArray(result && result.errors)) warnings.push(`external: ${oneLine(err)}`);
        for (const raw of asArray(result && result.records)) {
          const record = normalizeRecord(raw);
          if (!record) continue;
          const key = `${record.source}|${record.id || record.text}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const row = ensureEvidence(store, {
            ...record,
            sourceType: SOURCE_TYPE.EXTERNAL
          }, params.sessionId, byKey, log);
          passages.push({ ...record, evidenceId: row ? row.id : null });
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`external search failed for "${query}": ${err && err.message}`);
      }
    }
  }

  // 5. Gaps: on-machine coverage signals, never claims about the field.
  const gaps = [];
  if (params.useGaps !== false) {
    checkSignal(signal);
    if (knowledge && typeof knowledge.gaps === 'function') {
      try {
        const result = await knowledge.gaps({ focus: ctx.subject, limit: 20 });
        for (const key of ['foundations', 'thinCoverage', 'adjacent', 'subjects']) {
          for (const entry of asArray(result && result[key])) {
            const label = oneLine(entry && (entry.label || entry.title || entry.slug || entry.name));
            if (label) gaps.push({ label, kind: key });
          }
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`knowledge gaps unavailable: ${err && err.message}`);
      }
    }
    if (!gaps.length && retrieval && typeof retrieval.knowledgeGaps === 'function') {
      try {
        const result = await retrieval.knowledgeGaps(ctx.subject, { signal });
        for (const entry of asArray(result && result.gaps)) {
          const label = oneLine(entry && (entry.label || entry.title || entry.slug || entry.name || entry.text));
          if (label) gaps.push({ label, kind: oneLine(entry && entry.kind) || 'inferred' });
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`retrieval gaps unavailable: ${err && err.message}`);
      }
    }
  }

  // 6. Graph neighbourhood: real nodes only; used as framing, never as a source.
  const graphNodes = [];
  if (params.useGraph !== false) {
    checkSignal(signal);
    let nodeId = oneLine(params.nodeId) || ctx.subject;
    if (knowledge && typeof knowledge.searchNodes === 'function') {
      try {
        const found = await knowledge.searchNodes(ctx.subject, 4);
        const first = asArray(found && found.items)[0];
        if (first && first.id) nodeId = String(first.id);
      } catch (_) { /* graph search is optional */ }
    }
    if (retrieval && typeof retrieval.graphNeighborhood === 'function') {
      try {
        const result = await retrieval.graphNeighborhood(nodeId, { signal });
        for (const node of asArray(result && result.nodes)) {
          const label = oneLine(node && (node.label || node.title || node.id));
          if (label) graphNodes.push(label);
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        warnings.push(`graph neighbourhood unavailable: ${err && err.message}`);
      }
    } else if (knowledge && typeof knowledge.searchNodes === 'function') {
      try {
        const found = await knowledge.searchNodes(ctx.subject, 6);
        for (const item of asArray(found && found.items)) {
          const label = oneLine(item && (item.label || item.title));
          if (label) graphNodes.push(label);
        }
      } catch (_) { /* optional */ }
    }
  }

  const evidenceRows = [...byKey.values()].filter((row) => row && row.id);
  return {
    passages,
    evidenceRows,
    gaps: uniqueStrings(gaps.map((gap) => gap.label), 12),
    graphNodes: uniqueStrings(graphNodes, 10),
    warnings: uniqueStrings(warnings, 20),
    queries
  };
}

/* ------------------------------------------------------------------------- */
/* Deterministic question construction                                       */
/* ------------------------------------------------------------------------- */

const FRAMES = {
  [QUESTION_LEVELS.FOUNDATIONAL]: (subject, term) =>
    `What is ${term} in ${subject}, and how do the retrieved passages define or describe it?`,
  [QUESTION_LEVELS.INTERMEDIATE]: (subject, term, other) =>
    `How does ${term} relate to ${other} in ${subject}, judging only from the material retrieved here?`,
  [QUESTION_LEVELS.ADVANCED]: (subject, term) =>
    `What remains unresolved about ${term} in ${subject} after comparing the retrieved sources?`,
  [QUESTION_LEVELS.EXPERIMENTAL]: (subject, term) =>
    `Which measurements, observations or tests of ${term} are reported for ${subject}, and what limits do those sources state?`,
  [QUESTION_LEVELS.ENGINEERING]: (subject, term) =>
    `Which instruments, methods or implementation choices for ${term} are described in the retrieved ${subject} material, and what trade-offs are recorded?`,
  [QUESTION_LEVELS.THEORETICAL]: (subject, term) =>
    `Which assumptions about ${term} do the retrieved ${subject} sources rely on, and what would change if those assumptions were relaxed?`,
  [QUESTION_LEVELS.INTERDISCIPLINARY]: (subject, term) =>
    `Where does ${term} in ${subject} draw on or contribute to a discipline outside the ones currently cited here?`
};

function gapClause(gaps, index) {
  if (!gaps.length) return '';
  const label = gaps[index % gaps.length];
  return ` The on-machine gap analysis lists "${label}" as thinly covered in this collection; this question asks what evidence would close that local gap.`;
}

function graphClause(nodes, index) {
  if (!nodes.length) return '';
  const label = nodes[index % nodes.length];
  return ` The current graph connects "${label}" to this subject; check that link against the cited passages rather than assuming it.`;
}

function deterministicLevelQuestion(level, index, ctx) {
  const terms = ctx.terms.length ? ctx.terms : subjectTerms(ctx.subject);
  const term = terms[index % terms.length] || oneLine(ctx.subject) || 'the subject';
  const other = terms[(index + 3) % terms.length] || term;
  const matched = ctx.passages.filter((passage) => mentions(passage, term) && passage.evidenceId);
  const ids = uniqueStrings(matched.map((passage) => passage.evidenceId), MAX_CITATIONS);
  const prerequisites = index === 0 ? [] : [ctx.levelIds[QUESTION_LEVEL_LIST[index - 1]]].filter(Boolean);

  const why = ids.length
    ? `${ids.length} retrieved evidence item(s) mention ${term}; making this explicit shows what the available sources do and do not establish about ${ctx.subject}.`
    : `${term} comes from the subject wording or a retrieval query; no matching evidence was available to ground it.`;

  const limitations = [CAVEAT];
  if (!ids.length) limitations.push(NO_LITERATURE);
  if (ctx.gaps.length && index % 2 === 1) limitations.push('Gap labels describe this library only; they are not a claim about the state of the field.');

  const text = `${FRAMES[level](ctx.subject, term, other)}${gapClause(ctx.gaps, index)}${graphClause(ctx.graphNodes, index)}`;

  return {
    id: stableQuestionId(ctx.subject, level, term, index),
    level,
    text: oneLine(text),
    whyItMatters: oneLine(why),
    existingLiterature: ids.slice(),
    prerequisites,
    approaches: [
      `Compare the ${matched.length} retrieved passage(s) that mention ${term} and record where they agree or differ.`,
      `Check the cited evidence locations before treating any statement about ${term} as established.`,
      `Separate what the sources report about ${term} from what they assume.`
    ],
    limitations,
    citations: ids.slice(0, MAX_CITATIONS),
    provenance: 'retrieved',
    derivation: ids.length ? 'retrieved-passages' : 'subject-terms-only'
  };
}

function deterministicQuestions(ctx) {
  const levelIds = {};
  QUESTION_LEVEL_LIST.forEach((level, index) => {
    const term = ctx.terms[index % (ctx.terms.length || 1)] || oneLine(ctx.subject);
    levelIds[level] = stableQuestionId(ctx.subject, level, term, index);
  });
  return QUESTION_LEVEL_LIST.map((level, index) =>
    deterministicLevelQuestion(level, index, { ...ctx, levelIds }));
}

/* ------------------------------------------------------------------------- */
/* Model enhancement (optional)                                              */
/* ------------------------------------------------------------------------- */

function modelContext(ctx, deterministic) {
  return {
    // Canonical fields.
    subject: ctx.subject,
    documentIds: ctx.documentIds,
    questionLevels: QUESTION_LEVEL_LIST.slice(),
    levels: QUESTION_LEVEL_LIST.slice(),
    passages: ctx.passages.map((passage) => ({
      evidenceId: passage.evidenceId || null,
      documentId: passage.documentId || null,
      title: passage.title || '',
      page: passage.page || null,
      text: passage.text
    })).filter((passage) => passage.evidenceId),
    evidence: ctx.passages.filter((passage) => passage.evidenceId).map((passage) => ({
      id: passage.evidenceId,
      title: passage.title || '',
      text: passage.text
    })),
    terms: ctx.terms,
    gaps: ctx.gaps,
    graphNodes: ctx.graphNodes,
    queries: ctx.queries,
    exemplars: deterministic.map((question) => ({
      id: question.id, level: question.level, text: question.text,
      existingLiterature: question.existingLiterature
    })),
    count: QUESTION_LEVEL_LIST.length,
    instructions: 'Write one question per listed level. Cite only evidence ids from the supplied evidence array. Do not invent sources, authors, DOIs or quotes.'
  };
}

async function askModel(ctx, context) {
  const model = ctx.model;
  if (!model || typeof model !== 'object') return null;
  if (typeof model.available === 'function' && model.available() === false) return null;

  if (typeof model.generateQuestions === 'function') {
    const result = await model.generateQuestions(context, { signal: ctx.signal });
    const list = unwrap(result);
    return list ? { list, via: 'model.generateQuestions' } : null;
  }

  const prompts = optionalRequire('./prompts', ctx.log);
  if (!prompts || typeof prompts.generateQuestions !== 'function') return null;
  if (typeof model.completeJson !== 'function') return null;

  const spec = prompts.generateQuestions(context) || {};
  const result = await model.completeJson({
    system: spec.system,
    prompt: spec.prompt,
    schema: spec.schema,
    label: 'questions.generate',
    signal: ctx.signal
  });
  const list = unwrap(result);
  return list ? { list, via: 'prompts.generateQuestions + model.completeJson' } : null;
}

function sanitizeModelQuestions(rawList, deterministic, realIds) {
  const byLevel = new Map();
  for (const raw of asArray(rawList)) {
    if (!raw || typeof raw !== 'object') continue;
    const level = normalizeLevel(raw.level);
    if (!level || byLevel.has(level)) continue;
    byLevel.set(level, raw);
  }

  const allQuestionIds = deterministic.map((question) => question.id);
  const used = new Set();

  return QUESTION_LEVEL_LIST.map((level, index) => {
    const fallback = deterministic[index];
    const raw = byLevel.get(level);
    const text = raw ? oneLine(raw.text || raw.question || '') : '';
    if (!raw || !text) return fallback;

    let questionId = oneLine(raw.id || '');
    if (!questionId || used.has(questionId)) questionId = fallback.id;
    used.add(questionId);

    const literature = filterIds(raw.existingLiterature || raw.literature || raw.citations, realIds);
    const citations = filterIds(raw.citations, realIds).slice(0, MAX_CITATIONS);
    const limitations = strings(raw.limitations, []);
    limitations.push(MODEL_UNVERIFIED);
    if (!literature.length) limitations.push(NO_LITERATURE);

    const prerequisites = fallback.prerequisites.slice();
    for (const value of asArray(raw.prerequisites)) {
      const candidate = typeof value === 'string' ? value : String((value && value.id) || '');
      const levelMatch = normalizeLevel(candidate);
      const resolved = levelMatch
        ? deterministic[QUESTION_LEVEL_LIST.indexOf(levelMatch)].id
        : candidate;
      if (allQuestionIds.includes(resolved) && !prerequisites.includes(resolved)) prerequisites.push(resolved);
    }

    return {
      id: questionId,
      level,
      text,
      whyItMatters: oneLine(raw.whyItMatters || raw.rationale || '') || fallback.whyItMatters,
      existingLiterature: literature,
      prerequisites,
      approaches: strings(raw.approaches, fallback.approaches),
      limitations: uniqueStrings(limitations, 8),
      citations: citations.length ? citations : literature.slice(0, MAX_CITATIONS),
      provenance: 'model',
      derivation: 'model'
    };
  });
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                   */
/* ------------------------------------------------------------------------- */

function createQuestionGenerator(options = {}) {
  const store = options.store || null;
  const retrieval = options.retrieval || null;
  const evidence = options.evidence || null;
  const model = options.model || null;
  const knowledge = options.knowledge || null;
  const log = loggerFrom(options.log);
  const now = typeof options.now === 'function' ? options.now : Date.now;

  function envelope(error, extra = {}) {
    return {
      ok: false,
      code: error && error.code ? error.code : FAILURE.INTERNAL,
      message: oneLine(error && error.message) || 'Question generation failed',
      ...extra
    };
  }

  async function generate(params = {}) {
    const started = Number(now()) || Date.now();
    const subject = oneLine(params.subject || params.question || '') || 'Untitled subject';
    const signal = params.signal || null;
    const base = {
      id: makeId('questions'),
      createdAt: nowIso(started),
      subject,
      questions: [],
      items: [],
      evidence: [],
      levels: QUESTION_LEVEL_LIST.slice(),
      strategy: 'deterministic-local',
      generationStrategy: null,
      offline: true,
      caveat: CAVEAT
    };

    try {
      checkSignal(signal);

      // Evidence builder is optional hygiene: validate / dedupe the rows we
      // actually collected. It never contributes an id that was not retrieved.
      const ctx = { store, retrieval, evidence, model, knowledge, log, signal, subject };
      const analysis = await analyzeSources(params, ctx);
      checkSignal(signal);

      let evidenceRows = analysis.evidenceRows;
      if (evidence && typeof evidence.dedupe === 'function') {
        try { evidenceRows = asArray(evidence.dedupe(evidenceRows)).filter((row) => row && row.id); }
        catch (err) { log(`questions: evidence dedupe skipped: ${err && err.message}`); }
      }
      if (evidence && typeof evidence.validate === 'function') {
        evidenceRows = evidenceRows.filter((row) => {
          try {
            const verdict = evidence.validate(row);
            return !verdict || verdict.valid !== false;
          } catch (_) { return true; }
        });
      }

      const realIds = new Set(evidenceRows.map((row) => row.id));
      const passages = analysis.passages.map((passage) => ({
        ...passage,
        evidenceId: realIds.has(passage.evidenceId) ? passage.evidenceId : null
      }));

      const deterministicCtx = {
        subject,
        passages,
        terms: rankTerms(passages, subject),
        gaps: analysis.gaps,
        graphNodes: analysis.graphNodes
      };
      const fallback = deterministicQuestions(deterministicCtx);

      let questions = fallback;
      let strategy = 'deterministic-local';
      let via = null;
      let modelError = null;
      try {
        const answer = await askModel(ctx, modelContext(deterministicCtx, fallback));
        if (answer && answer.list) {
          questions = sanitizeModelQuestions(answer.list, fallback, realIds);
          strategy = 'model';
          via = answer.via;
        }
      } catch (err) {
        if (err && err.code === FAILURE.CANCELLED) throw err;
        modelError = oneLine(err && err.message) || 'model call failed';
        log(`questions: model path unavailable (${modelError}); using deterministic generation`);
      }

      checkSignal(signal);

      // Final gate: no question may cite an id that is not in the real set.
      questions = questions.map((question, index) => {
        const cited = filterIds(question.citations, realIds).slice(0, MAX_CITATIONS);
        const literature = filterIds(question.existingLiterature, realIds);
        return { ...question, citations: cited, existingLiterature: literature };
      });

      const usedEvidence = uniqueStrings(
        questions.flatMap((question) => [...question.existingLiterature, ...question.citations]),
        MAX_STORED_EVIDENCE
      );
      const generationStrategy = {
        mode: strategy,
        via: via || (strategy === 'model' ? null : 'local-passages-and-subject-terms'),
        offline: strategy !== 'model',
        modelError: modelError || null,
        retrievalQueries: analysis.queries,
        passagesAnalyzed: passages.length,
        passagesWithEvidence: passages.filter((passage) => passage.evidenceId).length,
        evidenceIds: usedEvidence.length,
        gapsUsed: analysis.gaps.length,
        graphNodesUsed: analysis.graphNodes.length,
        sources: {
          library: Boolean(retrieval && typeof retrieval.searchLibrary === 'function'),
          external: Boolean(retrieval && typeof retrieval.searchExternal === 'function'),
          notebook: Boolean(store && typeof store.listEvidence === 'function'),
          graph: analysis.graphNodes.length > 0
        }
      };
      log(`questions: ${subject} -> ${questions.length} questions via ${generationStrategy.mode}; ${usedEvidence.length} real evidence id(s)`);

      return {
        ...base,
        questions,
        items: questions,
        evidence: usedEvidence,
        strategy,
        generationStrategy,
        offline: strategy !== 'model',
        gaps: analysis.gaps,
        graphNodes: analysis.graphNodes,
        warnings: analysis.warnings,
        sourceScope: scopesForResult(params.sourceScope),
        documentIds: Array.isArray(params.documentIds) ? params.documentIds.map(String).slice(0, 40) : []
      };
    } catch (err) {
      return envelope(err, {
        ...base,
        offline: true,
        generationStrategy: { mode: 'none', offline: true, reason: oneLine(err && err.message) }
      });
    }
  }

  function scopesForResult(sourceScope) {
    const scopes = scopeList(sourceScope);
    return scopes.length ? scopes : ['all'];
  }

  function normalizeSaveInput(params = {}) {
    if (Array.isArray(params)) return { questions: params, projectId: null };
    if (Array.isArray(params.items)) return { ...params, questions: params.items };
    return params;
  }

  async function save(params = {}) {
    const input = normalizeSaveInput(params);
    const signal = input.signal || null;
    const createdAt = nowIso(now());
    const result = {
      ok: true,
      id: makeId('questions-save'),
      createdAt,
      projectId: input.projectId || null,
      notes: [],
      saved: 0,
      skipped: 0,
      evidence: []
    };
    try {
      checkSignal(signal);
      if (!store || typeof store.createNote !== 'function') {
        return envelope(new Error('Research Lab store is unavailable'), result);
      }
      const questions = asArray(input.questions || (input.question ? [input.question] : []));
      const projectId = input.projectId || null;
      const known = new Set();
      if (projectId && typeof store.listNotes === 'function') {
        for (const note of asArray(store.listNotes({ projectId, limit: 1000 }))) {
          for (const tag of asArray(note && note.tags)) {
            if (String(tag).startsWith('q:')) known.add(String(tag));
          }
        }
      }

      for (const question of questions) {
        checkSignal(signal);
        if (!question || typeof question !== 'object') continue;
        const marker = `q:${oneLine(question.id || digest(JSON.stringify(question)).slice(0, 16))}`;
        if (known.has(marker)) { result.skipped += 1; continue; }

        const level = normalizeLevel(question.level) || QUESTION_LEVELS.FOUNDATIONAL;
        const ids = filterIds(question.existingLiterature, null).concat(filterIds(question.citations, null));
        const evidenceIds = uniqueStrings(ids, MAX_STORED_EVIDENCE);
        const text = oneLine(question.text || question.question || '');
        const title = `${level}: ${text}`.slice(0, 180);

        const note = store.createNote({
          projectId,
          type: 'question',
          title,
          content: JSON.stringify(question, null, 2),
          format: 'json',
          tags: uniqueStrings([
            'question', level, marker,
            oneLine(question.provenance || 'retrieved'),
            oneLine(input.subject || question.subject || '')
          ], 12),
          links: uniqueStrings([projectId, ...evidenceIds], MAX_STORED_EVIDENCE + 1)
        });
        known.add(marker);
        result.notes.push(note);
        result.saved += 1;
        result.evidence.push(...evidenceIds);
      }
      result.evidence = uniqueStrings(result.evidence, MAX_STORED_EVIDENCE);
      return result;
    } catch (err) {
      return envelope(err, { ...result, ok: false });
    }
  }

  async function list(params = {}) {
    if (!store || typeof store.listNotes !== 'function') return [];
    const notes = asArray(store.listNotes({
      projectId: params.projectId || null,
      limit: clampInt(params.limit, 1, 1000, 300)
    }));
    const level = normalizeLevel(params.level);
    const subject = oneLine(params.subject).toLowerCase();
    return notes
      .filter((note) => note && note.type === 'question')
      .filter((note) => !level || asArray(note.tags).includes(level))
      .filter((note) => !subject || asArray(note.tags).some((tag) => String(tag).toLowerCase().includes(subject)))
      .map((note) => ({ ...note, question: C.safeJson(note.content, null) }));
  }

  async function get(id) {
    if (!store || typeof store.getNote !== 'function') return null;
    const note = store.getNote(id);
    if (!note || note.type !== 'question') return null;
    return { ...note, question: C.safeJson(note.content, null) };
  }

  async function status() {
    return {
      levels: QUESTION_LEVEL_LIST.slice(),
      store: Boolean(store && typeof store.createNote === 'function'),
      retrieval: Boolean(retrieval && typeof retrieval.searchLibrary === 'function'),
      evidence: Boolean(evidence),
      knowledge: Boolean(knowledge),
      model: Boolean(model)
    };
  }

  return { generate, save, list, get, status };
}

module.exports = { createQuestionGenerator };
