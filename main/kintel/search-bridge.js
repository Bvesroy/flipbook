/* ============================================================================
   Batch 1 — Features 1 + 2: hybrid search bridge and natural-language search.

   AUGMENTS the existing FTS5/BM25/fuzzy/semantic engine. It reuses the existing
   query expansion, synonym dictionary, entity vocabulary and fuzzy vocabulary;
   it never replaces the engine or invents a score. Every result carries a
   real, inspectable explanation of why it matched.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const EXPANSION = optional('../discovery-unified/query/expansion');
const SYNONYMS = optional('../discovery-unified/query/synonyms');
const ENTITIES = optional('../research/entities');
const FUZZY = optional('../search/fuzzy');
const TAXONOMY = optional('../knowledge/taxonomy');

function createSearchBridge(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const caveat = (c.CAVEATS && c.CAVEATS.search)
    || 'Match reasons are computed from indexed text and metadata; a high score is a retrieval signal, not verification.';
  const limit = Math.max(1, Math.min(50, (c.LIMITS && c.LIMITS.searchResults) || 50));
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const hashOf = typeof c.hashOf === 'function' ? c.hashOf : (v) => JSON.stringify(v);

  function table(name) {
    try { return !!db && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
    catch { return false; }
  }

  function taskIntent(text) {
    const value = String(text || '').toLowerCase();
    if (/^(list|show all|which books|what books)\b|\blist all\b/.test(value)) return 'list';
    if (/^(find|show|give|get)\b/.test(value)) return 'find';
    if (/\b(compare|versus|vs\b|difference between|contrast)\b/.test(value)) return 'compare';
    if (/\b(explain|what is|what are|why|how does|define|describe)\b/.test(value) || value.includes('?')) return 'explain';
    return 'find';
  }

  function acronymMap() {
    const out = new Map();
    if (!SYNONYMS || !SYNONYMS.SCIENTIFIC_SYNONYMS) return out;
    for (const [key, values] of Object.entries(SYNONYMS.SCIENTIFIC_SYNONYMS)) {
      if (!Array.isArray(values)) continue;
      for (const value of values) {
        const tokens = String(value).match(/\b[A-Z][A-Z0-9-]{1,7}\b/g) || [];
        for (const token of tokens) {
          const id = token.toLowerCase();
          if (!out.has(id)) out.set(id, key);
        }
      }
    }
    return out;
  }

  function missing(engine, reason) {
    return {
      ok: false, reason, engine, query: '', interpretation: null,
      results: [], items: [], caveat,
      sources: [{ kind: engine, status: 'unavailable', reason }]
    };
  }

  function interpret(query, options = {}) {
    const text = String(query || '').slice(0, (c.LIMITS && c.LIMITS.maxQueryChars) || 2000);
    if (!text.trim()) return { ok: false, reason: 'empty-query', query: text, intent: null, terms: [], expandedTerms: [], entities: [], synonyms: [], acronyms: [], corrections: [], filters: {}, confidence: 0, caveat };

    const parsed = EXPANSION && typeof EXPANSION.parseQuery === 'function'
      ? EXPANSION.parseQuery(text) : { text, filters: {}, operators: {}, intent: 'keyword' };
    const expanded = EXPANSION && typeof EXPANSION.expandQuery === 'function'
      ? EXPANSION.expandQuery(parsed) : parsed;
    const terms = (parsed.advanced && Array.isArray(parsed.advanced.terms) ? parsed.advanced.terms : [])
      .filter((term) => term && term.length > 2).slice(0, 16);

    const synonyms = [];
    const known = new Set();
    if (SYNONYMS && typeof SYNONYMS.lookupSynonyms === 'function') {
      for (const term of terms) {
        const values = SYNONYMS.lookupSynonyms(term) || [];
        if (values.length) {
          synonyms.push({ term, synonyms: values.slice(0, 6), origin: 'query-parse', confidence: 0.5, evidence: [{ basis: 'curated-synonym-dictionary', term }], caveat, status: 'unverified' });
          for (const value of values) known.add(fold(value));
        }
      }
    }

    const acronyms = [];
    const acronymsByKey = acronymMap();
    for (const term of terms) {
      const expandedForm = acronymsByKey.get(term.toLowerCase());
      if (expandedForm && fold(expandedForm) !== fold(term)) {
        acronyms.push({ acronym: term, expansions: [expandedForm], origin: 'query-parse', confidence: 0.5, evidence: [{ basis: 'curated-synonym-dictionary' }], caveat, status: 'unverified' });
      }
    }

    const entities = [];
    if (ENTITIES) {
      const extractors = [
        ['algorithm', ENTITIES.extractAlgorithms],
        ['dataset', ENTITIES.extractDatasets],
        ['institution', ENTITIES.extractInstitutions]
      ];
      for (const [kind, extract] of extractors) {
        if (typeof extract !== 'function') continue;
        for (const found of (extract(text, 5) || []).slice(0, 4)) {
          entities.push({
            name: found.name || found.label, kind,
            origin: 'query-parse', confidence: 0.5,
            evidence: [{ basis: 'curated-entity-vocabulary', sentence: found.sentence || null }],
            caveat, status: 'unverified'
          });
        }
      }
    }

    const corrections = [];
    if (FUZZY && typeof FUZZY.expandQueryTerms === 'function' && table('sx_term')) {
      try {
        for (const entry of (FUZZY.expandQueryTerms(db, terms, { maxPerTerm: 3 }) || []).slice(0, 6)) {
          corrections.push({
            from: entry.from, to: entry.term, distance: entry.distance, df: entry.df,
            origin: 'index-vocabulary', confidence: 0.6,
            evidence: [{ basis: 'sx_term', term: entry.term, df: entry.df }], caveat, status: 'unverified'
          });
        }
      } catch (err) { log && log(`[kintel] spelling correction unavailable: ${err && err.message ? err.message : err}`); }
    }

    const expandedTerms = Array.isArray(expanded.expanded) ? expanded.expanded : [];
    const notes = SYNONYMS && SYNONYMS.DICTIONARY_NOTES ? SYNONYMS.DICTIONARY_NOTES : null;
    const nonAscii = SYNONYMS && SYNONYMS.SCIENTIFIC_SYNONYMS
      ? Object.keys(SYNONYMS.SCIENTIFIC_SYNONYMS).filter((key) => /[^\x00-\x7F]/.test(key)).slice(0, 10) : [];

    const confidence = clamp01(
      0.35 + (terms.length ? 0.15 : 0) + (Object.keys(parsed.filters || {}).length ? 0.1 : 0)
      + (synonyms.length ? 0.1 : 0) + (entities.length ? 0.1 : 0) + (corrections.length ? 0.05 : 0)
    );

    return {
      ok: true, query: text,
      intent: taskIntent(text),
      discoveryIntent: parsed.intent || (EXPANSION && typeof EXPANSION.classifyIntent === 'function' ? EXPANSION.classifyIntent(text) : null),
      entities, terms, expandedTerms, synonyms, acronyms, corrections,
      filters: parsed.filters || {}, operators: parsed.operators || {},
      multilingual: {
        foldedDiacritics: true,
        nonAsciiDictionaryKeys: nonAscii,
        note: notes
          ? String(notes)
          : 'The built-in synonym dictionary is curated mainly in English; non-English terms expand only when an exact dictionary key exists.'
      },
      confidence,
      caveat,
      sources: [
        { kind: 'query-parser', status: EXPANSION ? 'available' : 'unavailable' },
        { kind: 'synonym-dictionary', status: SYNONYMS ? 'available' : 'unavailable' },
        { kind: 'entity-vocabulary', status: ENTITIES ? 'available' : 'unavailable' },
        { kind: 'index-vocabulary', status: table('sx_term') ? 'available' : 'unavailable' }
      ]
    };
  }

  function explain(result) {
    if (!result || typeof result !== 'object') {
      return { ok: false, reason: 'invalid-result', why: [], reasons: [], explanation: '', caveat };
    }
    const reasons = [];
    const breakdown = result.breakdown && typeof result.breakdown === 'object' ? result.breakdown : {};
    for (const [field, value] of Object.entries(breakdown)) {
      const n = Number(value);
      if (Number.isFinite(n) && n !== 0) {
        reasons.push({ text: `The ${field} field contributed ${Number(n.toFixed(4))} to this result's ranking signal.`, origin: 'search-ranker', confidence: 1, evidence: [{ field, contribution: n }], caveat });
      }
    }
    for (const term of (result.matchedTerms || []).slice(0, 8)) {
      reasons.push({ text: `Indexed term "${term}" matched the query.`, origin: 'full-text-index', confidence: 1, evidence: [{ term }], caveat });
    }
    for (const concept of (result.concepts || []).slice(0, 6)) {
      reasons.push({ text: `Indexed concept "${concept}" is associated with this document.`, origin: 'semantic-index', confidence: 0.5, evidence: [{ concept }], caveat, status: 'unverified' });
    }
    if (Number.isInteger(result.page)) {
      reasons.push({ text: `A matching passage was located on page ${result.page} of the stored text.`, origin: 'page-text-index', confidence: 1, evidence: [{ page: result.page }], caveat });
    }
    if (result.rescued) {
      reasons.push({ text: `This result was recovered by the ${result.pass || 'fuzzy'} rescue pass.`, origin: 'search-ranker', confidence: 0.5, evidence: [{ rescued: true }], caveat });
    }
    if (!reasons.length) {
      reasons.push({ text: 'No match breakdown was recorded for this result; the search engine did not supply a reason.', origin: 'unavailable', confidence: 0, evidence: [], caveat });
    }
    return {
      ok: true,
      why: reasons.map((reason) => reason.text),
      reasons,
      explanation: reasons.map((reason) => reason.text).join(' '),
      caveat
    };
  }

  function search(query, options = {}) {
    const interpretation = interpret(query, options);
    const sources = interpretation.sources.slice();
    if (!deps || !deps.search || typeof deps.search.search !== 'function') {
      return { ...missing('search-engine', 'search-unavailable'), query: String(query || ''), interpretation, caveat };
    }

    const filters = options && options.filters && typeof options.filters === 'object' ? options.filters : {};
    const opts = { ...options, limit: Math.max(1, Math.min(limit, Number(options.limit) || limit)) };
    let raw;
    try {
      raw = deps.search.search(String(query || ''), filters, opts);
    } catch (err) {
      return { ...missing('search-engine', `search-error: ${err && err.message ? err.message : err}`), query: String(query || ''), interpretation, caveat };
    }

    const rows = Array.isArray(raw) ? raw : ((raw && (raw.results || raw.items)) || []);
    if (!rows.length) {
      return { ok: true, query: String(query || ''), interpretation, results: [], caveat, sources, reason: raw && raw.reason ? String(raw.reason) : 'no-results' };
    }

    const results = rows.slice(0, opts.limit).map((row) => {
      const explanation = explain(row);
      const relatedConcepts = [];
      for (const concept of (row.concepts || []).slice(0, 5)) {
        const match = TAXONOMY && TAXONOMY.matchSubjects ? TAXONOMY.matchSubjects(String(concept), { limit: 1 })[0] : null;
        relatedConcepts.push({
          label: String(concept),
          id: match ? match.id : fold(concept).replace(/\s+/g, '-'),
          origin: 'semantic-index', confidence: 0.5,
          evidence: [{ basis: 'indexed-concept', concept }], caveat, status: 'unverified'
        });
      }
      return {
        ...row,
        why: explanation.why,
        reasons: explanation.reasons,
        relatedConcepts,
        evidence: Array.isArray(row.evidence) ? row.evidence : [],
        caveat
      };
    });

    try {
      store.recordSearch({
        query: String(query || ''),
        interpretation: { intent: interpretation.intent, terms: interpretation.terms, filters: interpretation.filters },
        resultCount: raw && raw.total != null ? Number(raw.total) : results.length
      });
    } catch (err) { log && log(`[kintel] search history write failed: ${err && err.message ? err.message : err}`); }

    if (typeof emit === 'function') {
      try { emit({ type: 'search:interpreted', intent: interpretation.intent, count: results.length }); } catch { /* noop */ }
    }

    return {
      ok: true,
      query: String(query || ''),
      interpretation,
      results,
      total: raw && raw.total != null ? raw.total : results.length,
      caveat,
      sources
    };
  }

  function suggest(prefix, options = {}) {
    const text = String(prefix || '').slice(0, 200);
    const items = [];
    const seen = new Set();
    const add = (value, source) => {
      const label = String(value || '').trim();
      if (!label) return;
      const key = fold(label);
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push({
        text: label, source, origin: source === 'engine' ? 'search-index' : 'user-history',
        confidence: source === 'engine' ? 0.8 : 0.6,
        evidence: [{ basis: source === 'engine' ? 'index-vocabulary' : 'stored-search' }], caveat
      });
    };

    const sources = [];
    if (deps && deps.search && typeof deps.search.suggest === 'function') {
      try {
        const suggested = deps.search.suggest(text, options || {});
        for (const entry of (Array.isArray(suggested) ? suggested : (suggested && suggested.items) || [])) {
          add(typeof entry === 'string' ? entry : (entry.text || entry.label || entry.title), 'engine');
        }
        sources.push({ kind: 'search-index', status: 'available' });
      } catch (err) {
        sources.push({ kind: 'search-index', status: 'unavailable', reason: err && err.message ? err.message : String(err) });
      }
    } else {
      sources.push({ kind: 'search-index', status: 'unavailable' });
    }

    if (store && typeof store.listSavedSearches === 'function') {
      for (const entry of store.listSavedSearches()) add(entry.name || entry.query, 'saved');
    }
    if (store && typeof store.listSearchHistory === 'function') {
      for (const entry of store.listSearchHistory((c.LIMITS && c.LIMITS.suggestions) || 12)) add(entry.query, 'history');
    }

    return {
      ok: sources.some((source) => source.status === 'available') || items.length > 0,
      prefix: text,
      items: items.slice(0, (c.LIMITS && c.LIMITS.suggestions) || 12),
      caveat,
      sources
    };
  }

  return { search, interpret, suggest, explain };
}

module.exports = { createSearchBridge };
