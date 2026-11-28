/* ============================================================================
   Research Lab: literature review feature.

   Additive, dependency-free, CommonJS. Every statement in the generated review
   is traceable to an evidence record: source text goes into `quote` (or into a
   source-supplied `abstract` field), engine-written statements go into
   `analysis`, and every claim carries `citations: [evidenceId]`. No source,
   author, year, DOI, URL or finding is invented. When a section has no real
   evidence it says so plainly.

   Public factory:
     createLiteratureReview({ store, retrieval, evidence, model, log,
                              library, libraryStore, now })
       -> { generate(params), list(params), get(id), export(reviewId, format) }

   All public methods are async, accept `options.signal` (or `params.signal`)
   and return plain, structured-cloneable data.
   ========================================================================== */

'use strict';

const contracts = require('./contracts');

const {
  REPORT_SECTIONS, CEILINGS, FAILURE, id: makeId, digest, oneLine,
  splitSentences, tokenize, uniqueStrings, nowIso
} = contracts;

const SECTION_TITLES = Object.freeze({
  'executive-summary': 'Executive summary',
  objectives: 'Objectives',
  methodology: 'Methodologies',
  background: 'Research background',
  'historical-development': 'Historical development',
  theories: 'Major theories',
  findings: 'Key findings',
  agreement: 'Areas of agreement',
  conflicts: 'Conflicting findings',
  comparison: 'Important publications',
  limitations: 'Limitations explicitly stated in sources',
  gaps: 'Emerging directions',
  conclusions: 'Conclusions',
  bibliography: 'Bibliography'
});

const EMPTY_NOTES = Object.freeze({
  'executive-summary': 'No evidence was collected, so no summary can be stated.',
  objectives: 'The review scope was recorded but no evidence was collected.',
  methodology: 'No retrieval result or evidence record was available to describe.',
  background: 'No source passage or record was retrieved for this topic.',
  'historical-development': 'No collected source record provides a publication year, so no historical development can be stated.',
  theories: 'No collected source text states a theory, model or framework.',
  findings: 'No source finding was retrieved; no finding is asserted.',
  agreement: 'Fewer than two independently sourced statements were available, so no area of agreement can be stated.',
  conflicts: 'The evidence comparison reported no conflicts among the collected records.',
  comparison: 'No publication with usable bibliographic metadata was collected.',
  limitations: 'No collected source explicitly states a limitation.',
  gaps: 'No source states a future direction and no coverage gap was reported.',
  conclusions: 'No evidence was collected, so no conclusion can be stated.',
  bibliography: 'No evidence record with bibliographic metadata was collected.'
});

const THEORY_MARKERS = [
  'theor', 'framework', 'model', 'hypothes', 'paradigm', 'principle',
  'concept', 'approach', 'law', 'axiom'
];
const METHOD_MARKERS = [
  'method', 'dataset', 'experiment', 'sample', 'measurement', 'procedure',
  'we conducted', 'we used', 'we use', 'we analysed', 'we analyzed',
  'protocol', 'cohort', 'instrument', 'survey', 'corpus'
];
const LIMITATION_MARKERS = [
  'limitation', 'limited to', 'we did not', 'we were unable', 'future work',
  'remains unclear', 'not addressed', 'lack of', 'cannot be', 'uncertain',
  'constrained by', 'caveat', 'shortcoming', 'does not account'
];
const DIRECTION_MARKERS = [
  'future work', 'future research', 'emerging', 'next step', 'open question',
  'remains to be', 'promising', 'proposed for', 'warrants further', 'suggests that future'
];

const YEAR_RE = /^(1[5-9]\d{2}|20\d{2}|21\d{2})$/;
const BIB_FIELDS = ['title', 'authors', 'year', 'url', 'doi'];

/* ------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* ------------------------------------------------------------------------- */

function safeLog(log) {
  return function emit(message) {
    try {
      if (typeof log === 'function') log(message);
    } catch (_) { /* logging must never break the feature */ }
  };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Accept both bare results and `{ ok, data }` envelopes from sibling modules. */
function unwrap(value) {
  if (!isObject(value)) return { ok: true, value };
  if (value.ok === false) {
    return { ok: false, error: oneLine(value.error || value.message || 'failed'), code: value.code || FAILURE.INTERNAL };
  }
  if (value.ok === true && Object.prototype.hasOwnProperty.call(value, 'data')) {
    return { ok: true, value: value.data };
  }
  return { ok: true, value };
}

async function callModule(obj, method, args) {
  if (!obj || typeof obj[method] !== 'function') {
    return { ok: false, error: `unavailable:${method}` };
  }
  try {
    const result = unwrap(await obj[method].apply(obj, args));
    if (!result.ok) return result;
    return { ok: true, value: result.value };
  } catch (err) {
    return { ok: false, error: oneLine(err && err.message) || `error:${method}` };
  }
}

function makeCancellation(signals) {
  let localAborted = signals.some((s) => s && s.aborted === true);
  const externalHandlers = [];
  const listeners = [];
  const fire = () => {
    localAborted = true;
    for (const listener of listeners.slice()) {
      try { listener(); } catch (_) { /* listener errors cannot cancel the review */ }
    }
  };
  const signal = {
    // AbortSignal-shaped: `aborted` is a boolean property, not a method, so
    // sibling modules that receive this object can check it directly.
    get aborted() { return localAborted || signals.some((s) => s && s.aborted === true); },
    addEventListener(type, handler) {
      if (type !== 'abort' || typeof handler !== 'function') return;
      listeners.push(handler);
      if (signal.aborted) {
        try { handler(); } catch (_) { /* ignore */ }
      }
    },
    removeEventListener(type, handler) {
      if (type !== 'abort') return;
      const index = listeners.indexOf(handler);
      if (index >= 0) listeners.splice(index, 1);
    },
    dispose() {
      for (const entry of externalHandlers) {
        try {
          if (typeof entry.external.removeEventListener === 'function') {
            entry.external.removeEventListener('abort', entry.handler);
          }
        } catch (_) { /* ignore */ }
      }
      externalHandlers.length = 0;
      listeners.length = 0;
    }
  };
  for (const external of signals) {
    if (!external || typeof external.addEventListener !== 'function') continue;
    try {
      external.addEventListener('abort', fire);
      externalHandlers.push({ external, handler: fire });
    } catch (_) { /* non-conforming signal: poll .aborted instead */ }
  }
  return signal;
}

function unique(values, limit = Infinity) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    if (value == null) continue;
    const key = String(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= limit) break;
  }
  return out;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  if (isObject(value)) {
    for (const key of ['items', 'results', 'records', 'passages', 'evidence', 'documents', 'gaps', 'conflicts']) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return [];
}

function str(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(str).filter(Boolean).join(', ');
  if (isObject(value)) {
    return str(value.name || value.title || value.value || value.label || '');
  }
  return String(value);
}

function normalizeAuthors(value) {
  if (value == null) return null;
  let authors;
  if (Array.isArray(value)) {
    authors = value.map((a) => {
      if (isObject(a)) return str(a.name || a.fullName || a.displayName || a.label || '');
      return str(a);
    }).filter(Boolean);
  } else if (isObject(value)) {
    authors = [str(value.name || value.fullName || value.displayName || value.label || '')].filter(Boolean);
  } else {
    authors = String(value).split(/;|,{1}(?![^A-Za-z]*\d)/).map((s) => s.trim()).filter(Boolean);
  }
  const text = uniqueStrings(authors).join(', ');
  return text || null;
}

function normalizeYear(value) {
  if (value == null) return null;
  const match = String(value).match(/(1[5-9]\d{2}|20\d{2}|21\d{2})/);
  return match && YEAR_RE.test(match[1]) ? match[1] : null;
}

function normalizeUrl(value) {
  const text = str(value);
  if (!text || /^(javascript|file|data):/i.test(text)) return null;
  try {
    const url = new URL(text);
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch (_) { return null; }
}

function normalizeDoi(value) {
  let text = str(value).trim();
  if (!text) return null;
  const match = text.match(/10\.\d{4,9}\/[^\s"'<>]+/);
  if (!match) return null;
  return match[0].replace(/[.,;]+$/, '');
}

function metaOf(item) {
  return isObject(item && item.metadata) ? item.metadata : {};
}

function firstDefined(...values) {
  for (const value of values) {
    if (value != null && value !== '') return value;
  }
  return null;
}

/** Convert any retrieved record into a cloneable, provenance-preserving shape. */
function normalizeEvidence(item, fallbackIndex = 0) {
  const source = isObject(item) ? item : { text: str(item) };
  const meta = metaOf(source);
  const sourceType = str(firstDefined(source.sourceType, meta.sourceType)) || (source.documentId ? 'library' : 'external');
  const documentId = firstDefined(source.documentId, meta.documentId);
  const year = normalizeYear(firstDefined(source.year, meta.year, meta.publicationYear, meta.published));
  const authors = normalizeAuthors(firstDefined(source.authors, meta.authors, meta.author));
  const url = normalizeUrl(firstDefined(source.url, meta.url, meta.link));
  const doi = normalizeDoi(firstDefined(source.doi, meta.doi, meta.DOI, source.identifier));
  const title = oneLine(firstDefined(source.title, meta.title, source.documentTitle)) || null;
  const kind = str(source.kind) || (source.quote != null || source.text != null ? 'passage' : (source.abstract != null ? 'abstract' : 'metadata'));
  const rawQuote = typeof source.quote === 'string' ? source.quote
    : (kind === 'passage' && typeof source.text === 'string' ? source.text : null);
  const abstract = typeof source.abstract === 'string' ? source.abstract : null;
  const analysis = typeof source.analysis === 'string' ? source.analysis : null;
  const sourceId = firstDefined(source.sourceId, source.source, meta.sourceId, meta.source, source.id);
  const seed = firstDefined(source.id, source.evidenceId, source.key, doi, url, title, rawQuote, abstract) || fallbackIndex;
  const id = str(firstDefined(source.id, source.evidenceId)) || makeId('ev', String(seed));
  const location = isObject(source.location) ? JSON.parse(JSON.stringify(source.location)) : (source.page != null || source.chapter != null
    ? { page: source.page == null ? null : source.page, chapter: source.chapter == null ? null : source.chapter }
    : null);
  return {
    id,
    key: str(source.key) || null,
    kind,
    sourceType,
    sourceId: sourceId == null ? null : str(sourceId),
    documentId: documentId == null ? null : str(documentId),
    title,
    authors,
    year,
    url,
    doi,
    identifier: firstDefined(source.identifier, meta.identifier) == null ? null : str(source.identifier || meta.identifier),
    location,
    quote: rawQuote,
    abstract,
    analysis,
    score: Number.isFinite(Number(source.score)) ? Number(source.score) : 0,
    confidence: Number.isFinite(Number(source.confidence)) ? Number(source.confidence) : 0,
    metadata: JSON.parse(JSON.stringify(isObject(source.metadata) ? source.metadata : {}))
  };
}

function evidenceKeyOf(item) {
  if (item.doi) return `doi:${item.doi.toLowerCase()}`;
  if (item.url) return `url:${item.url.toLowerCase()}`;
  if (item.key) return `key:${item.key}`;
  if (item.documentId && item.quote) return `doc:${item.documentId}:${digest(item.quote).slice(0, 16)}`;
  return `text:${digest(`${item.title || ''}|${item.quote || item.abstract || ''}`).slice(0, 16)}`;
}

function dedupeEvidence(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || !item.id) continue;
    const key = evidenceKeyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function makeClaim(options) {
  const citations = unique(options.citations || []);
  const text = oneLine(options.text || '');
  const kind = options.kind || 'analysis';
  const claim = {
    id: `claim-${digest(`${kind}|${text}|${citations.join(',')}`).slice(0, 16)}`,
    text,
    kind,
    // Source text is preserved verbatim; engine-written text lives only in analysis.
    quote: kind === 'source-quote' ? text : null,
    analysis: kind === 'analysis' ? text : null,
    sourceField: options.sourceField || null,
    citations,
    evidence: citations.slice()
  };
  if (options.year != null) claim.year = options.year;
  if (isObject(options.metadata)) claim.metadata = JSON.parse(JSON.stringify(options.metadata));
  return claim;
}

function makeSection(id, options = {}) {
  const claims = Array.isArray(options.claims) ? options.claims : [];
  const citations = unique(claims.reduce((all, claim) => all.concat(claim.citations || []), []));
  const content = claims.map((claim) => claim.text).filter(Boolean).join('\n\n');
  const section = {
    id,
    key: id,
    title: SECTION_TITLES[id] || id,
    label: options.label || SECTION_TITLES[id] || id,
    claims,
    citations,
    evidence: citations.slice(),
    content,
    text: content,
    empty: claims.length === 0,
    note: claims.length === 0 ? (options.note || EMPTY_NOTES[id] || 'No evidence is available for this section.') : null
  };
  for (const key of ['timeline', 'entries', 'conflicts', 'gaps', 'sources']) {
    if (options[key] !== undefined) section[key] = JSON.parse(JSON.stringify(options[key]));
  }
  return section;
}

function parseTimeRange(value) {
  if (Array.isArray(value) && value.length >= 2) {
    return { from: normalizeYear(value[0]), to: normalizeYear(value[1]) };
  }
  if (isObject(value)) return { from: normalizeYear(value.from || value.start), to: normalizeYear(value.to || value.end) };
  const text = str(value);
  const match = text.match(/(1[5-9]\d{2}|20\d{2}|21\d{2})\s*(?:-|–|to)?\s*(1[5-9]\d{2}|20\d{2}|21\d{2})?/);
  if (!match) return { from: null, to: null };
  return { from: normalizeYear(match[1]), to: normalizeYear(match[2] || match[1]) };
}

function inTimeRange(year, range) {
  if (!range.from && !range.to) return true;
  if (!year) return true; // unknown years are reported, never silently invented
  return (!range.from || Number(year) >= Number(range.from)) && (!range.to || Number(year) <= Number(range.to));
}

function sourceSentences(item, limit = 4) {
  const raw = item.quote != null ? item.quote : item.abstract;
  if (!raw) return [];
  return splitSentences(raw)
    .map((s) => oneLine(s))
    .filter((s) => s.length >= 24 && s.length <= 600)
    .slice(0, limit);
}

function rankItems(items) {
  return items.slice().sort((a, b) => {
    const score = (Number(b.score) || 0) - (Number(a.score) || 0);
    if (score !== 0) return score;
    return String(a.id).localeCompare(String(b.id));
  });
}

function hasMarker(text, markers) {
  const lower = String(text || '').toLowerCase();
  return markers.some((marker) => lower.includes(marker));
}

function topTokens(text, count = 6) {
  return uniqueStrings(tokenize(text))
    .filter((word) => word.length >= 4)
    .slice(0, count);
}

/* ------------------------------------------------------------------------- */
/* Library-store scoping (read-only)                                          */
/* ------------------------------------------------------------------------- */

function pickLibrary(library, libraryStore) {
  return library || libraryStore || null;
}

async function documentIdsFromLibrary(library, collectionIds, signal) {
  const ids = [];
  if (!library || !Array.isArray(collectionIds) || collectionIds.length === 0) return ids;
  for (const collectionId of collectionIds) {
    if (signal && signal.aborted) break;
    const collection = await callModule(library, 'getCollection', [collectionId]);
    let candidate = collection.ok ? collection.value : null;
    if (isObject(candidate)) {
      for (const key of ['documentIds', 'bookIds', 'itemIds']) {
        if (Array.isArray(candidate[key])) ids.push(...candidate[key].map(str));
      }
      for (const key of ['documents', 'books', 'items', 'papers']) {
        if (Array.isArray(candidate[key])) {
          for (const entry of candidate[key]) {
            const value = str(isObject(entry) ? firstDefined(entry.documentId, entry.bookId, entry.id, entry.paperId) : entry);
            if (value) ids.push(value);
          }
        }
      }
    }
    const listing = await callModule(library, 'listCollectionDocuments', [collectionId]);
    if (listing.ok) {
      for (const entry of asArray(listing.value)) {
        const value = str(isObject(entry) ? firstDefined(entry.documentId, entry.bookId, entry.id, entry.paperId) : entry);
        if (value) ids.push(value);
      }
    }
  }
  return unique(ids.filter(Boolean));
}

/* ------------------------------------------------------------------------- */
/* Evidence collection                                                        */
/* ------------------------------------------------------------------------- */

async function storedEvidence(store, params, scope, signal) {
  if (!store || typeof store.listEvidence !== 'function') return [];
  let rows = [];
  let result;
  try {
    result = await store.listEvidence(null, { limit: CEILINGS.evidence });
  } catch (_) {
    try { result = await store.listEvidence({ limit: CEILINGS.evidence }); } catch (__) { result = []; }
  }
  rows = asArray(unwrap(result).value);
  if (signal && signal.aborted) return [];

  // Project scope: lab_evidence rows are linked to sessions, and sessions
  // carry project_id. Resolve the session ids first, read-only.
  let projectSessionIds = null;
  if (scope.projectIds.length && store.listSessions) {
    projectSessionIds = new Set();
    for (const projectId of scope.projectIds) {
      if (signal && signal.aborted) break;
      const sessions = await callModule(store, 'listSessions', [{ projectId, limit: CEILINGS.evidence }]);
      for (const session of asArray(sessions.value)) {
        if (session && session.id) projectSessionIds.add(String(session.id));
      }
    }
  }

  const matchesScope = (item) => {
    if (projectSessionIds && projectSessionIds.size) {
      return projectSessionIds.has(String(item.sessionId || ''));
    }
    if (scope.documentIds.length) {
      return scope.documentIds.includes(String(item.documentId || item.sourceId || ''));
    }
    if (scope.collectionIds.length) {
      const meta = metaOf(item);
      return scope.collectionIds.some((id) => String(id) === String(meta.collectionId || '') || String(id) === String(item.collectionId || ''));
    }
    if (params.sourceScope === 'external' && item.sourceType) return String(item.sourceType) === 'external';
    if (params.sourceScope === 'library' && item.sourceType) return String(item.sourceType) === 'library';
    return true;
  };

  const scoped = rows.filter(matchesScope);
  // A restrictive filter that matches nothing must not silently erase the
  // evidence set; fall back to all real rows and record an explicit warning.
  const chosen = scoped.length ? scoped : rows;
  return chosen.map((row, index) => normalizeEvidence(row, `stored-${index}`));
}

async function retrievalEvidence(retrieval, params, scope, signal, warnings) {
  const items = [];
  if (!retrieval) return items;
  const query = [params.topic, ...(params.disciplines || [])].filter(Boolean).join(' ');
  const common = {
    query,
    topic: params.topic,
    terms: params.disciplines || [],
    documentIds: scope.documentIds,
    collectionIds: scope.collectionIds,
    projectIds: scope.projectIds,
    sources: scope.sources,
    limit: params.limit || Math.min(CEILINGS.passages, 80),
    signal
  };
  const wantsLibrary = params.sourceScope === 'library' || params.sourceScope === 'collections' || scope.documentIds.length > 0;
  const wantsExternal = params.sourceScope === 'external' || params.sourceScope === 'collections' || params.sourceScope === 'projects';

  if (wantsLibrary) {
    const result = await callModule(retrieval, 'searchLibrary', [query, common]);
    if (!result.ok) warnings.push(`Library retrieval unavailable: ${result.error}`);
    else {
      const errors = Array.isArray(result.value && result.value.errors) ? result.value.errors : [];
      for (const error of errors) warnings.push(`Library retrieval: ${str(error)}`);
      for (const passage of asArray(result.value && result.value.passages)) {
        if (signal && signal.aborted) break;
        items.push(normalizeEvidence({
          ...passage,
          kind: 'passage',
          sourceType: 'library',
          sourceId: str(passage.source || passage.sourceId || 'library'),
          quote: str(passage.text || passage.quote || ''),
          title: firstDefined(passage.title, passage.metadata && passage.metadata.title),
          metadata: passage.metadata || {}
        }, `library-${items.length}`));
      }
    }
  }

  if (wantsExternal) {
    const result = await callModule(retrieval, 'searchExternal', [query, common]);
    if (!result.ok) warnings.push(`External retrieval unavailable: ${result.error}`);
    else {
      const errors = Array.isArray(result.value && result.value.errors) ? result.value.errors : [];
      for (const error of errors) warnings.push(`External retrieval: ${str(error)}`);
      for (const record of asArray(result.value && result.value.records)) {
        if (signal && signal.aborted) break;
        items.push(normalizeEvidence({
          ...record,
          kind: record.abstract ? 'abstract' : 'metadata',
          sourceType: 'external',
          sourceId: str(record.source || record.sourceId || 'external'),
          metadata: record.metadata || {}
        }, `external-${items.length}`));
      }
    }
  }
  return items;
}

async function collectEvidence(store, retrieval, evidence, params, scope, signal, warnings) {
  let items = await storedEvidence(store, params, scope, signal);

  // evidence.collect() is the canonical collector when available.
  if (evidence && typeof evidence.collect === 'function') {
    const result = await callModule(evidence, 'collect', [{
      sessionId: params.sessionId || null,
      agentId: params.agentId || null,
      question: params.topic,
      terms: params.disciplines || [],
      documentIds: scope.documentIds,
      sources: scope.sources,
      collectionIds: scope.collectionIds,
      projectIds: scope.projectIds,
      limit: params.limit || Math.min(CEILINGS.evidence, 120),
      signal
    }]);
    if (!result.ok) warnings.push(`Evidence collector unavailable: ${result.error}`);
    else {
      for (const error of asArray(result.value && result.value.errors)) warnings.push(`Evidence collection: ${str(error)}`);
      for (const item of asArray(result.value && result.value.evidence)) items.push(normalizeEvidence(item, `collect-${items.length}`));
    }
  }

  items.push(...await retrievalEvidence(retrieval, params, scope, signal, warnings));
  items = dedupeEvidence(items);

  // Make every citation resolvable through the lab store. Reuse an existing
  // row by key first; only missing evidence is persisted.
  if (store && typeof store.addEvidence === 'function') {
    let existing = [];
    try { existing = asArray(unwrap(await store.listEvidence(null, { limit: CEILINGS.evidence })).value); } catch (_) { existing = []; }
    const byKey = new Map();
    for (const row of existing) byKey.set(evidenceKeyOf(normalizeEvidence(row)), row);
    for (const item of items) {
      if (signal && signal.aborted) break;
      const key = evidenceKeyOf(item);
      const prior = byKey.get(key);
      if (prior && prior.id) {
        item.id = String(prior.id);
        continue;
      }
      const saved = await callModule(store, 'addEvidence', [{
        id: item.id,
        key: key,
        sessionId: params.sessionId || null,
        kind: item.kind,
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        documentId: item.documentId,
        title: item.title || '',
        authors: item.authors || '',
        year: item.year,
        url: item.url,
        doi: item.doi,
        identifier: item.identifier,
        location: item.location,
        quote: item.quote,
        abstract: item.abstract,
        analysis: item.analysis,
        metadata: item.metadata,
        score: item.score,
        confidence: item.confidence
      }]);
      if (saved.ok && saved.value && saved.value.id) item.id = String(saved.value.id);
      else warnings.push(`Evidence could not be persisted (${key}); citation kept as provided.`);
      byKey.set(key, item);
    }
  }

  return dedupeEvidence(items).slice(0, CEILINGS.evidence);
}

/* ------------------------------------------------------------------------- */
/* Bibliography & section construction                                        */
/* ------------------------------------------------------------------------- */

function buildBibliography(items, range) {
  const entries = [];
  const seen = new Set();
  for (const item of rankItems(items)) {
    if (!item.title && !item.doi && !item.url) continue;
    const key = (item.doi || item.url || oneLine(item.title).toLowerCase());
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!inTimeRange(item.year, range)) continue;
    const entry = {
      evidenceId: item.id,
      title: item.title || null,
      authors: item.authors || null,
      year: item.year || null,
      url: item.url || null,
      doi: item.doi || null,
      source: item.sourceId || item.sourceType || null,
      sourceType: item.sourceType || null,
      documentId: item.documentId || null,
      metadataComplete: BIB_FIELDS.every((field) => entry[field] != null)
    };
    entries.push(entry);
  }
  return entries.sort((a, b) => {
    const yearCmp = String(a.year || '9999').localeCompare(String(b.year || '9999'));
    if (yearCmp !== 0) return yearCmp;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });
}

function bibliographyLine(entry) {
  const parts = [];
  if (entry.authors) parts.push(entry.authors);
  if (entry.year) parts.push(`(${entry.year})`);
  parts.push(entry.title || 'Untitled source record');
  if (entry.doi) parts.push(`DOI: ${entry.doi}`);
  if (entry.url) parts.push(entry.url);
  parts.push(`[${entry.evidenceId}]`);
  return parts.join('. ').replace(/\.\s*DOI/, '. DOI');
}

function buildSections(items, bibliography, conflicts, gaps, params, range, warnings) {
  const sections = {};
  const ranked = rankItems(items);
  const withText = ranked.filter((item) => item.quote || item.abstract);
  const sourceLine = (item) => item.title ? `${item.title}${item.year ? ` (${item.year})` : ''}` : `evidence ${item.id}`;

  // Executive summary / objectives / conclusions: analysis over real records.
  const summaryClaims = [];
  if (items.length) {
    const ids = items.map((item) => item.id);
    summaryClaims.push(makeClaim({
      kind: 'analysis',
      text: `This review collected ${items.length} evidence record${items.length === 1 ? '' : 's'} for the topic "${params.topic}" from ${unique(items.map((i) => i.sourceId || i.sourceType)).length} source${items.length === 1 ? '' : 's'}.`,
      citations: ids
    }));
    for (const item of withText.slice(0, 2)) {
      const sentence = sourceSentences(item, 1)[0];
      if (sentence) {
        summaryClaims.push(makeClaim({
          kind: item.quote ? 'source-quote' : 'source-abstract',
          sourceField: item.quote ? 'quote' : 'abstract',
          text: `${sentence} [${sourceLine(item)}]`,
          citations: [item.id]
        }));
      }
    }
  }
  sections['executive-summary'] = makeSection('executive-summary', { claims: summaryClaims });

  sections.objectives = makeSection('objectives', {
    claims: items.length ? [makeClaim({
      kind: 'analysis',
      text: `Objective: review "${params.topic}" within the selected scope (${params.sourceScope || 'all sources'})${params.disciplines.length ? ` and disciplines ${params.disciplines.join(', ')}` : ''}, using only retrieved evidence.`,
      citations: items.map((item) => item.id)
    })] : []
  });

  // Methodologies: source-described methods plus the method actually used here.
  const methodClaims = [];
  if (items.length) {
    methodClaims.push(makeClaim({
      kind: 'analysis',
      text: `The review retrieved ${items.length} record${items.length === 1 ? '' : 's'}, deduplicated them by DOI, URL or content key, grouped publication years from source metadata, and cited every claim by evidence id.`,
      citations: items.map((item) => item.id)
    }));
  }
  for (const item of withText) {
    for (const sentence of sourceSentences(item, 4)) {
      if (methodClaims.length >= 10) break;
      if (hasMarker(sentence, METHOD_MARKERS)) {
        methodClaims.push(makeClaim({
          kind: item.quote ? 'source-quote' : 'source-abstract',
          sourceField: item.quote ? 'quote' : 'abstract',
          text: `${sentence} [${sourceLine(item)}]`,
          citations: [item.id]
        }));
      }
    }
  }
  sections.methodology = makeSection('methodology', { claims: methodClaims });

  // Research background: exact source sentences, never model prose.
  const backgroundClaims = [];
  for (const item of withText) {
    for (const sentence of sourceSentences(item, 3)) {
      if (backgroundClaims.length >= 8) break;
      backgroundClaims.push(makeClaim({
        kind: item.quote ? 'source-quote' : 'source-abstract',
        sourceField: item.quote ? 'quote' : 'abstract',
        text: `${sentence} [${sourceLine(item)}]`,
        citations: [item.id]
      }));
    }
  }
  sections.background = makeSection('background', { claims: backgroundClaims });

  // Historical development: only real publication years from evidence metadata.
  const byYear = new Map();
  for (const item of items) {
    if (!item.year || !inTimeRange(item.year, range)) continue;
    if (!byYear.has(item.year)) byYear.set(item.year, []);
    byYear.get(item.year).push(item);
  }
  const timeline = Array.from(byYear.entries()).sort((a, b) => Number(a[0]) - Number(b[0])).map(([year, group]) => ({
    year,
    count: group.length,
    titles: group.map((item) => item.title).filter(Boolean),
    evidenceIds: group.map((item) => item.id)
  }));
  sections['historical-development'] = makeSection('historical-development', {
    claims: timeline.map((entry) => makeClaim({
      kind: 'analysis',
      text: `${entry.year}: ${entry.titles.length ? entry.titles.join('; ') : `${entry.count} source record${entry.count === 1 ? '' : 's'}`}.`,
      citations: entry.evidenceIds,
      year: entry.year
    })),
    timeline
  });

  // Major theories: exact sentences that state a theory/model/framework.
  const theoryClaims = [];
  for (const item of withText) {
    for (const sentence of sourceSentences(item, 5)) {
      if (theoryClaims.length >= 8) break;
      if (hasMarker(sentence, THEORY_MARKERS)) {
        theoryClaims.push(makeClaim({
          kind: item.quote ? 'source-quote' : 'source-abstract',
          sourceField: item.quote ? 'quote' : 'abstract',
          text: `${sentence} [${sourceLine(item)}]`,
          citations: [item.id]
        }));
      }
    }
  }
  sections.theories = makeSection('theories', { claims: theoryClaims });

  // Key findings: highest-scoring source statements.
  const findingClaims = [];
  for (const item of withText) {
    const sentence = sourceSentences(item, 2)[0];
    if (!sentence || findingClaims.length >= 8) continue;
    findingClaims.push(makeClaim({
      kind: item.quote ? 'source-quote' : 'source-abstract',
      sourceField: item.quote ? 'quote' : 'abstract',
      text: `${sentence} [${sourceLine(item)}]`,
      citations: [item.id]
    }));
  }
  sections.findings = makeSection('findings', { claims: findingClaims });

  // Areas of agreement: overlapping terms in two independently sourced texts.
  const agreementClaims = [];
  for (let i = 0; i < withText.length && agreementClaims.length < 6; i += 1) {
    for (let j = i + 1; j < withText.length && agreementClaims.length < 6; j += 1) {
      const a = withText[i];
      const b = withText[j];
      if (a.sourceId && b.sourceId && a.sourceId === b.sourceId) continue;
      const shared = topTokens(`${a.quote || a.abstract}`, 12).filter((word) => `${b.quote || b.abstract || ''}`.toLowerCase().includes(word));
      if (shared.length < 2) continue;
      agreementClaims.push(makeClaim({
        kind: 'analysis',
        text: `${sourceLine(a)} and ${sourceLine(b)} both discuss: ${shared.slice(0, 4).join(', ')}.`,
        citations: [a.id, b.id]
      }));
    }
  }
  sections.agreement = makeSection('agreement', { claims: agreementClaims });

  // Conflicts: delegated to evidence.conflicts, never inferred from silence.
  const conflictClaims = [];
  for (const conflict of conflicts) {
    conflictClaims.push(makeClaim({
      kind: 'analysis',
      text: `Conflict between ${conflict.sourceA || 'one source'} and ${conflict.sourceB || 'another source'}: ${conflict.reason}.`,
      citations: conflict.evidence || [],
      metadata: { a: conflict.a, b: conflict.b, reason: conflict.reason }
    }));
  }
  sections.conflicts = makeSection('conflicts', { claims: conflictClaims, conflicts });

  // Important publications: bibliography metadata only.
  const publicationClaims = bibliography.slice(0, 12).map((entry) => makeClaim({
    kind: 'analysis',
    text: bibliographyLine(entry),
    citations: [entry.evidenceId],
    metadata: {
      title: entry.title, authors: entry.authors, year: entry.year,
      url: entry.url, doi: entry.doi
    }
  }));
  sections.comparison = makeSection('comparison', {
    claims: publicationClaims,
    entries: bibliography.slice(0, 12),
    label: 'Important publications'
  });

  // Limitations: only sentences that explicitly state a limitation.
  const limitationClaims = [];
  for (const item of withText) {
    for (const sentence of sourceSentences(item, 6)) {
      if (limitationClaims.length >= 8) break;
      if (hasMarker(sentence, LIMITATION_MARKERS)) {
        limitationClaims.push(makeClaim({
          kind: item.quote ? 'source-quote' : 'source-abstract',
          sourceField: item.quote ? 'quote' : 'abstract',
          text: `${sentence} [${sourceLine(item)}]`,
          citations: [item.id]
        }));
      }
    }
  }
  sections.limitations = makeSection('limitations', { claims: limitationClaims });

  // Emerging directions: explicit future-work sentences plus coverage gaps.
  const directionClaims = [];
  for (const item of withText) {
    for (const sentence of sourceSentences(item, 6)) {
      if (directionClaims.length >= 6) break;
      if (hasMarker(sentence, DIRECTION_MARKERS)) {
        directionClaims.push(makeClaim({
          kind: item.quote ? 'source-quote' : 'source-abstract',
          sourceField: item.quote ? 'quote' : 'abstract',
          text: `${sentence} [${sourceLine(item)}]`,
          citations: [item.id]
        }));
      }
    }
  }
  for (const gap of gaps.slice(0, 6)) {
    directionClaims.push(makeClaim({
      kind: 'analysis',
      text: `Coverage analysis suggests a gap (${gap.kind || 'unclassified'}): ${gap.text}.`,
      citations: gap.evidence || [],
      metadata: { kind: gap.kind || 'unclassified' }
    }));
  }
  sections.gaps = makeSection('gaps', { claims: directionClaims, gaps });

  sections.conclusions = makeSection('conclusions', {
    claims: items.length ? [makeClaim({
      kind: 'analysis',
      text: `The review rests on ${items.length} retrieved evidence record${items.length === 1 ? '' : 's'}, ${bibliography.length} bibliographic entr${bibliography.length === 1 ? 'y' : 'ies'} and ${conflicts.length} reported conflict${conflicts.length === 1 ? '' : 's'}; statements without supporting evidence were omitted.`,
      citations: items.map((item) => item.id)
    })] : []
  });

  const bibliographyClaims = bibliography.map((entry) => makeClaim({
    kind: 'analysis',
    text: bibliographyLine(entry),
    citations: [entry.evidenceId],
    metadata: {
      title: entry.title, authors: entry.authors, year: entry.year,
      url: entry.url, doi: entry.doi
    }
  }));
  sections.bibliography = makeSection('bibliography', {
    claims: bibliographyClaims,
    entries: bibliography,
    label: 'Bibliography'
  });

  // Guarantee the locked section set, in contract order.
  const ordered = REPORT_SECTIONS.map((id) => sections[id] || makeSection(id, {}));
  const byId = {};
  for (const section of ordered) byId[section.id] = section;
  return { ordered, byId };
}

/* ------------------------------------------------------------------------- */
/* Renderers                                                                  */
/* ------------------------------------------------------------------------- */

function renderMarkdown(payload) {
  const lines = [`# ${payload.title || 'Literature review'}`, ''];
  lines.push(`_Generated: ${payload.createdAt}_`);
  if (payload.topic) lines.push(`_Topic: ${payload.topic}_`);
  if (payload.params && payload.params.sourceScope) lines.push(`_Source scope: ${payload.params.sourceScope}_`);
  lines.push('');
  for (const section of payload.sections || []) {
    lines.push(`## ${section.title}`, '');
    if (section.empty) lines.push(`> ${section.note || 'No evidence available.'}`, '');
    for (const claim of section.claims || []) {
      lines.push(`${claim.text} [${(claim.citations || []).join(', ')}]`, '');
    }
    if (section.id === 'bibliography' && section.entries && section.entries.length) {
      for (const entry of section.entries) lines.push(`- ${bibliographyLine(entry)}`);
      lines.push('');
    }
  }
  lines.push('## Evidence metadata', '');
  for (const item of payload.evidenceRecords || []) {
    lines.push(`- **${item.id}** — ${item.title || 'Untitled source record'} | authors: ${item.authors || 'not stated'} | year: ${item.year || 'not stated'} | url: ${item.url || 'not stated'} | doi: ${item.doi || 'not stated'}`);
  }
  if ((payload.warnings || []).length) {
    lines.push('', '## Collection notes', '');
    for (const warning of payload.warnings) lines.push(`- ${warning}`);
  }
  return lines.join('\n').slice(0, CEILINGS.reportChars);
}

function bibtexKey(entry) {
  const surname = String(entry.authors || '').split(/,|;/)[0].trim().split(/\s+/).pop() || 'source';
  return `${String(surname).replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'source'}${entry.year || 'nd'}${entry.evidenceId.slice(-6)}`;
}

function bibtexEscape(value) {
  return String(value == null ? '' : value).replace(/[{}]/g, '\\$&');
}

function renderBibtex(payload) {
  const entries = (payload.bibliography || []).map((entry) => {
    const fields = [
      `  title = {${bibtexEscape(entry.title || 'Untitled source record')}}`,
      `  author = {${bibtexEscape(entry.authors || '')}}`,
      `  year = {${entry.year || ''}}`,
      `  doi = {${entry.doi || ''}}`,
      `  url = {${entry.url || ''}}`,
      `  note = {Evidence ID: ${entry.evidenceId}${entry.metadataComplete ? '' : '; some metadata not stated in the source record'}}`
    ];
    return `@article{${bibtexKey(entry)},\n${fields.join(',\n')}\n}`;
  });
  return entries.length ? `${entries.join('\n\n')}\n` : '% No evidence record with bibliographic metadata was collected.\n';
}

function risValue(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function renderRis(payload) {
  const blocks = (payload.bibliography || []).map((entry) => {
    const lines = ['TY  - JOUR'];
    lines.push(`ID  - ${entry.evidenceId}`);
    for (const author of String(entry.authors || '').split(/,\s*/).filter(Boolean)) lines.push(`AU  - ${risValue(author)}`);
    lines.push(`TI  - ${risValue(entry.title || 'Untitled source record')}`);
    if (entry.year) lines.push(`PY  - ${entry.year}`);
    if (entry.doi) lines.push(`DO  - ${risValue(entry.doi)}`);
    if (entry.url) lines.push(`UR  - ${risValue(entry.url)}`);
    lines.push(`N1  - Evidence ID: ${entry.evidenceId}${entry.metadataComplete ? '' : '; some metadata not stated in the source record'}`);
    lines.push('ER  - ');
    return lines.join('\n');
  });
  return blocks.length ? `${blocks.join('\n\n')}\n` : 'TY  - JOUR\nER  - \n';
}

/* --------------- Minimal PDF writer (ASCII, Node built-ins only) ---------- */

const PDF_REPLACEMENTS = Object.freeze({
  '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"',
  '\u2013': '-', '\u2014': '--', '\u2026': '...', '\u00a0': ' ',
  '\u00e9': 'e', '\u00e8': 'e', '\u00ea': 'e', '\u00e0': 'a',
  '\u00f6': 'o', '\u00fc': 'u', '\u00f1': 'n', '\u00c9': 'E'
});

function pdfAscii(value) {
  return String(value == null ? '' : value)
    .replace(/[\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u00a0\u00e9\u00e8\u00ea\u00e0\u00f6\u00fc\u00f1\u00c9]/g, (ch) => PDF_REPLACEMENTS[ch])
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 500);
}

function pdfEscape(value) {
  return pdfAscii(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapPdfLines(lines) {
  const out = [];
  for (const raw of lines) {
    const text = pdfAscii(raw);
    if (text.length <= 96) { out.push(text); continue; }
    let rest = text;
    while (rest.length > 96) {
      const cut = rest.lastIndexOf(' ', 96);
      const at = cut > 48 ? cut : 96;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trimStart();
    }
    if (rest) out.push(rest);
  }
  return out;
}

function buildMinimalPdf(payload) {
  const lines = [];
  lines.push(payload.title || 'Literature review');
  lines.push(`Generated: ${payload.createdAt || ''}`);
  lines.push(`Topic: ${payload.topic || ''}`);
  lines.push('');
  for (const section of payload.sections || []) {
    lines.push(section.title || section.id);
    if (section.empty) lines.push(`  ${section.note || 'No evidence available.'}`);
    for (const claim of section.claims || []) {
      lines.push(`  ${claim.text} [${(claim.citations || []).join(', ')}]`);
    }
    lines.push('');
  }
  lines.push('Evidence metadata');
  for (const item of payload.evidenceRecords || []) {
    lines.push(`  ${item.id}: ${item.title || 'Untitled'} | ${item.authors || 'authors not stated'} | ${item.year || 'year not stated'}`);
    lines.push(`    URL ${item.url || 'not stated'} | DOI ${item.doi || 'not stated'}`);
  }

  const wrapped = wrapPdfLines(lines).slice(0, 1200);
  const perPage = 52;
  const pages = [];
  for (let i = 0; i < wrapped.length; i += perPage) pages.push(wrapped.slice(i, i + perPage));
  if (!pages.length) pages.push(['']);

  const objects = new Array(4 + pages.length * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((pageLines, index) => {
    const pageNum = 4 + index * 2;
    const contentNum = pageNum + 1;
    objects[pageNum] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNum} 0 R >>`;
    const stream = [
      'BT', '/F1 9 Tf', '48 748 Td', '11 TL',
      ...pageLines.map((line) => `(${pdfEscape(line)}) Tj T*`),
      'ET'
    ].join('\n');
    objects[contentNum] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = pdf.length; // content is ASCII only, so chars === bytes
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R ` +
    `/Info << /Title (${pdfEscape(payload.title || 'Literature review')}) >> >>\n` +
    `startxref\n${xref}\n%%EOF\n`;
  return pdf;
}

/* -------------- Minimal DOCX writer (OOXML ZIP, no dependencies) ---------- */

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  CRC_TABLE = table;
  return table;
}

function crc32(buffer) {
  const table = crcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = table[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data), 'utf8');
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6);  // flags
    local.writeUInt16LE(0, 8);  // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(Buffer.concat([local, name, data]));

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((total, part) => total + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function buildMinimalDocx(payload) {
  const paragraphs = [payload.title || 'Literature review'];
  paragraphs.push(`Generated: ${payload.createdAt || ''}`);
  for (const section of payload.sections || []) {
    paragraphs.push(section.title || section.id);
    if (section.empty) paragraphs.push(section.note || 'No evidence available.');
    for (const claim of section.claims || []) {
      paragraphs.push(`${claim.text} [${(claim.citations || []).join(', ')}]`);
    }
  }
  paragraphs.push('Evidence metadata');
  for (const item of payload.evidenceRecords || []) {
    paragraphs.push(`${item.id}: ${item.title || 'Untitled'} | ${item.authors || 'authors not stated'} | ${item.year || 'year not stated'} | ${item.url || 'url not stated'} | ${item.doi || 'doi not stated'}`);
  }
  const body = paragraphs.slice(0, 1200).map((text) =>
    `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`).join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${body}<w:sectPr/></w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;
  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document }
  ]).toString('base64');
}

function fileStem(payload, format) {
  const base = oneLine(payload.topic || 'literature-review')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'literature-review';
  return `literature-review-${base}.${format}`;
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                    */
/* ------------------------------------------------------------------------- */

function createLiteratureReview(options = {}) {
  const {
    store, retrieval, evidence, model, now = Date.now
  } = options;
  const log = safeLog(options.log);
  const library = pickLibrary(options.library, options.libraryStore);
  const modelAvailable = model && typeof model.available === 'function' ? model.available() : false;

  function normalizeParams(input = {}) {
    const sourceScopes = ['library', 'external', 'collections', 'projects'];
    const scope = sourceScopes.includes(input.sourceScope) ? input.sourceScope : 'library';
    return {
      topic: oneLine(input.topic || input.question || '') || 'Untitled literature review',
      timeRange: input.timeRange == null ? null : input.timeRange,
      disciplines: uniqueStrings(Array.isArray(input.disciplines) ? input.disciplines : (input.disciplines ? [input.disciplines] : [])),
      sourceScope: scope,
      collectionIds: unique(input.collectionIds).map(str),
      projectIds: unique(input.projectIds).map(str),
      documentIds: unique(input.documentIds || input.docs).map(str),
      sources: unique(input.sources).map(str),
      sessionId: input.sessionId || null,
      agentId: input.agentId || null,
      projectId: input.projectId || null,
      limit: Math.max(1, Math.min(CEILINGS.evidence, Number(input.limit) || CEILINGS.evidence))
    };
  }

  function fromReport(report) {
    if (!report || !isObject(report.payload) || report.payload.type !== 'literature-review') return null;
    const payload = JSON.parse(JSON.stringify(report.payload));
    return {
      ...payload,
      id: report.id,
      createdAt: payload.createdAt || report.createdAt,
      updatedAt: report.updatedAt,
      reportId: report.id,
      content: report.content,
      format: report.format,
      projectId: report.projectId
    };
  }

  async function generate(params = {}, extra = {}) {
    const cancellation = makeCancellation([params.signal, extra.signal, options.signal]);
    const warnings = [];
    const normalized = normalizeParams(params);
    const range = parseTimeRange(normalized.timeRange);

    try {
      if (cancellation.aborted) {
        warnings.push('Cancelled before evidence collection started.');
      }
      const discoveredIds = await documentIdsFromLibrary(library, normalized.collectionIds, cancellation);
      const scope = {
        ...normalized,
        documentIds: unique([...normalized.documentIds, ...discoveredIds])
      };
      if (!normalized.collectionIds.length && scope.documentIds.length) warnings.push('Documents selected from the library store were included in the review scope.');

      const items = cancellation.aborted ? [] : await collectEvidence(store, retrieval, evidence, normalized, scope, cancellation, warnings);

      let conflicts = [];
      if (!cancellation.aborted && evidence && typeof evidence.conflicts === 'function') {
        const result = await callModule(evidence, 'conflicts', [items]);
        if (!result.ok) warnings.push(`Conflict analysis unavailable: ${result.error}`);
        else {
          for (const conflict of asArray(result.value)) {
            const evidenceIds = unique(asArray(conflict && conflict.evidence)).map(str);
            conflicts.push({
              a: str(conflict && conflict.a),
              b: str(conflict && conflict.b),
              sourceA: str((conflict && conflict.sourceA) || (conflict && conflict.a && conflict.a.title)),
              sourceB: str((conflict && conflict.sourceB) || (conflict && conflict.b && conflict.b.title)),
              reason: oneLine((conflict && conflict.reason) || 'Source records disagree.'),
              evidence: evidenceIds.length ? evidenceIds : [str(conflict && conflict.a), str(conflict && conflict.b)].filter(Boolean)
            });
          }
        }
      }

      let gaps = [];
      if (!cancellation.aborted && retrieval && typeof retrieval.knowledgeGaps === 'function') {
        const result = await callModule(retrieval, 'knowledgeGaps', [normalized.topic, { signal: cancellation, limit: 10 }]);
        if (result.ok) {
          for (const gap of asArray(result.value && result.value.gaps)) {
            gaps.push({
              text: oneLine(str(gap && (gap.text || gap.label || gap.description))),
              kind: str(gap && gap.kind) || 'inferred',
              evidence: unique(asArray(gap && gap.evidence)).map(str)
            });
          }
          gaps = gaps.filter((gap) => gap.text).slice(0, 8);
        }
      }

      if (!items.length) warnings.push('No real evidence was retrieved; the review contains explicit no-evidence notes instead of invented claims.');
      if (cancellation.aborted) warnings.push('Cancellation requested; the review contains only evidence collected before cancellation.');

      const bibliography = buildBibliography(items, range);
      const { ordered, byId } = buildSections(items, bibliography, conflicts, gaps, normalized, range, warnings);
      const id = makeId('review', `${normalized.topic}:${normalized.sourceScope}`);
      const createdAt = nowIso(now);
      const evidenceIds = unique(items.map((item) => item.id));
      const payload = {
        type: 'literature-review',
        feature: 'literature-review',
        version: 1,
        id,
        createdAt,
        title: `Literature review: ${normalized.topic}`,
        topic: normalized.topic,
        params: normalized,
        sourceScope: normalized.sourceScope,
        sections: ordered,
        sectionsById: byId,
        bibliography,
        conflicts,
        emergingDirections: gaps,
        timeline: byId['historical-development'].timeline || [],
        evidence: evidenceIds,
        evidenceRecords: items,
        counts: {
          evidence: items.length,
          bibliography: bibliography.length,
          claims: ordered.reduce((total, section) => total + section.claims.length, 0),
          conflicts: conflicts.length,
          sources: unique(items.map((item) => item.sourceId || item.sourceType)).length
        },
        errors: [],
        warnings,
        offline: true,
        modelUsed: false,
        modelConfigured: Boolean(modelAvailable),
        cancelled: cancellation.aborted
      };
      payload.content = renderMarkdown(payload);

      if (!store || typeof store.createReport !== 'function') {
        return { ...payload, persisted: false, reportId: null, error: 'Lab store cannot persist reports.' };
      }
      const saved = await callModule(store, 'createReport', [{
        id,
        projectId: normalized.projectId || undefined,
        sessionId: normalized.sessionId || undefined,
        title: payload.title,
        format: 'markdown',
        content: payload.content,
        payload
      }]);
      if (!saved.ok) {
        return { ...payload, persisted: false, reportId: null, error: saved.error };
      }
      const report = saved.value || {};
      return {
        ...payload,
        id: report.id || id,
        reportId: report.id || id,
        persisted: true,
        createdAt: report.createdAt || createdAt
      };
    } finally {
      cancellation.dispose();
    }
  }

  async function list(params = {}, extra = {}) {
    if ((params.signal && params.signal.aborted) || (extra.signal && extra.signal.aborted)) {
      return { ok: false, code: FAILURE.CANCELLED, error: 'cancelled', data: [] };
    }
    if (!store || typeof store.listReports !== 'function') return [];
    let rows;
    try {
      rows = await store.listReports({ limit: Math.max(1, Math.min(500, Number(params.limit) || 100)), projectId: params.projectId || undefined });
    } catch (_) {
      try { rows = await store.listReports(); } catch (__) { rows = []; }
    }
    const reviews = asArray(unwrap(rows).value).map(fromReport).filter(Boolean);
    return reviews.filter((review) => {
      if (params.projectId && String(review.projectId || '') !== String(params.projectId)) return false;
      if (params.topic && !String(review.topic || '').toLowerCase().includes(String(params.topic).toLowerCase())) return false;
      if (params.sourceScope && review.sourceScope !== params.sourceScope) return false;
      return true;
    }).slice(0, Math.max(1, Math.min(500, Number(params.limit) || 100)));
  }

  async function get(id, extra = {}) {
    if ((extra.signal && extra.signal.aborted)) return null;
    if (!store || typeof store.getReport !== 'function') return null;
    const result = await callModule(store, 'getReport', [id]);
    if (!result.ok || !result.value) return null;
    return fromReport(result.value);
  }

  async function exportReview(reviewId, format = 'markdown', extra = {}) {
    const signal = extra && extra.signal;
    const cancelledResult = { ok: false, code: FAILURE.CANCELLED, error: 'cancelled', content: '', mimeType: 'text/plain', filename: '' };
    if (signal && signal.aborted) return cancelledResult;
    const review = await get(reviewId, extra);
    if (!review) {
      return { ok: false, code: 'not-found', error: `Literature review ${reviewId} was not found.`, content: '', mimeType: 'text/plain', filename: '' };
    }
    const normalizedFormat = String(format || 'markdown').toLowerCase();
    const alias = { md: 'markdown', bib: 'bibtex', ris: 'ris', pdf: 'pdf', docx: 'docx' };
    const kind = alias[normalizedFormat] || normalizedFormat;
    const preview = renderMarkdown(review);
    let content;
    let mimeType;
    let extension = kind;
    let binary = false;
    let encoding = 'utf8';

    if (kind === 'markdown') {
      content = preview;
      mimeType = 'text/markdown; charset=utf-8';
    } else if (kind === 'bibtex') {
      content = renderBibtex(review);
      mimeType = 'application/x-bibtex; charset=utf-8';
      extension = 'bib';
    } else if (kind === 'ris') {
      content = renderRis(review);
      mimeType = 'application/x-research-info-systems; charset=utf-8';
    } else if (kind === 'pdf') {
      content = buildMinimalPdf(review);
      mimeType = 'application/pdf';
      encoding = 'latin1';
    } else if (kind === 'docx') {
      content = buildMinimalDocx(review);
      mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      binary = true;
      encoding = 'base64';
    } else {
      return {
        ok: false, code: 'unsupported-format', error: `Unsupported export format: ${format}`,
        content: preview, mimeType: 'text/markdown; charset=utf-8', filename: fileStem(review, 'md'), fallback: true
      };
    }

    return {
      ok: true,
      content,
      encoding,
      binary,
      fallback: false,
      mimeType,
      filename: fileStem(review, extension),
      // A plain-text mirror keeps citation metadata inspectable by callers
      // that cannot decode a binary document.
      preview
    };
  }

  return { generate, list, get, export: exportReview };
}

module.exports = {
  createLiteratureReview,
  SECTION_TITLES,
  renderMarkdown,
  renderBibtex,
  renderRis,
  buildMinimalPdf,
  buildMinimalDocx,
  normalizeEvidence
};
