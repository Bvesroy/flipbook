'use strict';

/**
 * Query parsing and deterministic concept expansion for the Flipbook Discovery
 * Engine. Implements INTERFACE.md §4 (query model) and §10 (exact signatures):
 *
 *   parseQuery(text)    -> Query
 *   expandQuery(query, config) -> Query
 *
 * Pure CommonJS: no Electron APIs, no network, no timers, no randomness.
 * Given identical inputs these functions return structurally identical output,
 * in every process, on every run.
 */

const {
  SCIENTIFIC_SYNONYMS,
  MAX_KEY_WORDS,
  normalizeTerm,
  lookupSynonyms
} = require('./synonyms');
const { ACRONYM_MAP, findAcronyms } = require('./acronyms');
const { fuzzyMatches } = require('./fuzzy');
const { multilingualMatches, detectLanguageHint } = require('./multilingual');

/**
 * Bounded, deterministic vocabulary used as fuzzy-match targets. Built once
 * from the curated dictionary and acronym map; no external corpus is read.
 * @type {ReadonlyArray<string>}
 */
const KNOWN_CONCEPTS = Object.freeze((function buildKnownConcepts() {
  const seen = new Set();
  const out = [];
  function add(value) {
    if (typeof value !== 'string') return;
    const key = normalizeTerm(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  }
  for (const key of Object.keys(SCIENTIFIC_SYNONYMS)) {
    add(key);
    for (const value of SCIENTIFIC_SYNONYMS[key]) add(value);
  }
  for (const key of Object.keys(ACRONYM_MAP)) {
    for (const value of ACRONYM_MAP[key]) add(value);
  }
  return out;
})());

/** Fixed source priority used when the shared expansion budget runs out. */
const SOURCE_PRIORITY = Object.freeze(['acronym', 'synonym', 'multilingual', 'fuzzy']);

/** @typedef {'keyword'|'semantic'|'question'|'entity'} QueryIntent */

/** Bound on n-gram width; derived from the dictionary, never hard-coded. */
const MAX_PHRASE_WORDS = MAX_KEY_WORDS > 0 ? MAX_KEY_WORDS : 4;

/** Config defaults. Every value is overridable through expandQuery's config. */
const DEFAULTS = Object.freeze({
  maxExpansions: 12,        // cap on GENERATED synonyms (originals are preserved)
  maxTerms: 32,             // hard cap on the final expanded[] length
  includeOriginals: true,   // put the query's own lexical terms first
  useBuiltinSynonyms: true, // set false to expand with config.synonyms only
  respectIntent: false,     // true keeps a valid caller-supplied intent
  useAcronyms: true,        // bounded acronym/abbreviation expansion
  useFuzzy: true,           // deterministic typo + prefix tolerance
  useMultilingual: true,    // curated cross-lingual concept mapping
  maxExplanations: 12       // cap on explainable expansion records
});

const VALID_INTENTS = Object.freeze(['keyword', 'semantic', 'question', 'entity']);

/** Leading interrogatives that mark a question even without a trailing '?'. */
const QUESTION_WORDS = /^(?:what|why|how|when|where|who|whom|whose|which|can|could|do|does|did|is|are|was|were|will|would|should|may|might|define|explain|describe|list|compare)\b/i;

/** A token that looks like a proper name (entity signal), Unicode-aware. */
const PROPER_NAME = /^[\p{Lu}][\p{Ll}\p{Lu}]{1,}$/u;

/**
 * Master scanner. Alternation order matters: a quoted phrase (optionally
 * prefixed by '-' or 'key:') is captured as one unit; everything else is a bare
 * whitespace-delimited token.
 * @type {RegExp}
 */
const TOKEN_RE = /(-?)([A-Za-z][A-Za-z0-9_-]*:)?"([^"]*)"|(\S+)/g;

/** @returns {boolean} true for a non-null, non-array object */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Case-insensitive dedupe that keeps the FIRST spelling and first position.
 * Deterministic: no sort, no Set iteration order dependence in the output.
 *
 * @param {Array<unknown>} list
 * @returns {string[]}
 */
function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Push into an operator array, creating the key on first use only. */
function pushOp(operators, key, value) {
  if (typeof value !== 'string' || !value) return;
  if (!Array.isArray(operators[key])) operators[key] = [];
  if (operators[key].indexOf(value) === -1) operators[key].push(value);
}

/** Lowercase a site value and reduce a full URL to its host. */
function normalizeSite(value) {
  let s = String(value).trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  const cut = s.search(/[/?#]/);
  if (cut !== -1) s = s.slice(0, cut);
  return s.replace(/:+$/, '');
}

/** Record a year or year range from `year:`. Invalid values are warnings. */
function parseYear(raw, scan) {
  const text = String(raw).trim();
  let from;
  let to;
  const range = /^(\d{4})\s*(?:-|–|—|\.\.)\s*(\d{4})$/.exec(text);
  const single = /^(\d{4})$/.exec(text);
  if (range) {
    from = Number(range[1]);
    to = Number(range[2]);
  } else if (single) {
    from = Number(single[1]);
    to = from;
  } else {
    scan.warnings.push('unparsed year operator: ' + text);
    return;
  }
  if (from < 1000 || from > 2100 || to < 1000 || to > 2100 || from > to) {
    scan.warnings.push('invalid year operator: ' + text);
    return;
  }
  scan.yearFrom = from;
  scan.yearTo = to;
}

/** Record file types; allows comma/space/pipe separated lists. */
function parseFiletypes(raw, scan) {
  const parts = String(raw).toLowerCase().split(/[,|\s]+/);
  for (const part of parts) {
    if (!/^[a-z0-9]+$/.test(part)) continue;
    pushOp(scan.operators, 'filetype', part);
  }
}

/** Dispatch one `key:value` (or key + quoted value) to its operator slot. */
function handleValue(op, negated, value, scan) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return;

  if (negated) {
    pushOp(scan.operators, 'exclude', raw);
    return;
  }

  switch (op) {
    case 'exact':
    case 'phrase':
      pushOp(scan.operators, 'exact', raw);
      scan.terms.push(raw);
      break;
    case 'exclude':
      pushOp(scan.operators, 'exclude', raw);
      break;
    case 'site':
      pushOp(scan.operators, 'site', normalizeSite(raw));
      break;
    case 'author':
      if (!scan.authors.length) scan.authors.push(raw);
      else scan.warnings.push('multiple author operators; kept first: ' + raw);
      break;
    case 'year':
      parseYear(raw, scan);
      break;
    case 'filetype':
    case 'filetype:':
      parseFiletypes(raw, scan);
      break;
    default:
      scan.unrecognized.push(op + ':' + raw);
      break;
  }
}

/**
 * Scan raw query text once, filling operators, ordered positive terms and
 * single-word free tokens. Original text is never rewritten.
 *
 * @param {string} text
 * @returns {{operators:object, terms:string[], freeTokens:string[], authors:string[], warnings:string[], unrecognized:string[], yearFrom?:number, yearTo?:number}}
 */
function scanText(text) {
  const scan = {
    operators: Object.create(null),
    terms: [],
    freeTokens: [],
    authors: [],
    warnings: [],
    unrecognized: [],
    yearFrom: undefined,
    yearTo: undefined
  };

  TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    const negated = match[1] === '-';
    const op = match[2] ? match[2].slice(0, -1).toLowerCase() : null;
    if (match[3] !== undefined) {
      // Bare quoted phrase ("exact phrase") — no operator prefix.
      if (op === null) {
        const raw = String(match[3]).trim();
        if (raw) {
          if (negated) pushOp(scan.operators, 'exclude', raw);
          else {
            pushOp(scan.operators, 'exact', raw);
            scan.terms.push(raw);
          }
        }
        continue;
      }
      handleValue(op, negated, match[3], scan);
      continue;
    }

    const bare = match[4];
    if (!bare) continue;
    if (bare.charAt(0) === '-' && bare.length > 1) {
      pushOp(scan.operators, 'exclude', bare.slice(1));
      continue;
    }
    const opMatch = /^([A-Za-z][A-Za-z0-9_-]*):(.+)$/.exec(bare);
    if (opMatch) {
      handleValue(opMatch[1].toLowerCase(), false, opMatch[2], scan);
      continue;
    }
    scan.terms.push(bare);
    scan.freeTokens.push(bare);
  }
  return scan;
}

/**
 * Deterministic intent classification.
 * Priority: question > entity > semantic > keyword (documented in code).
 *
 * @param {string} text
 * @param {ReturnType<typeof scanText>} scan
 * @returns {QueryIntent}
 */
function classifyIntent(text, scan) {
  const raw = String(text == null ? '' : text).trim();
  if (raw.indexOf('?') !== -1 || QUESTION_WORDS.test(raw)) return 'question';

  const free = scan.freeTokens;
  const hasExact = Array.isArray(scan.operators.exact) && scan.operators.exact.length > 0;
  const hasSite = Array.isArray(scan.operators.site) && scan.operators.site.length > 0;

  if (scan.authors.length || (hasExact && free.length === 0) || (hasSite && free.length === 0)) return 'entity';
  if (free.length > 0 && free.every(function isName(t) { return PROPER_NAME.test(t); })) return 'entity';
  if (free.length >= 3 || (hasExact && free.length > 0)) return 'semantic';
  return 'keyword';
}

/**
 * Parse free text into the canonical Query model (INTERFACE.md §4).
 * The input string is preserved verbatim as `text`.
 *
 * @param {unknown} text
 * @returns {{text:string, expanded:string[], intent:QueryIntent, operators:object, filters:object, scope:string, sources:string[], sort:string, advanced:object}}
 */
function parseQuery(text) {
  const original = typeof text === 'string' ? text : (text == null ? '' : String(text));
  const scan = scanText(original);

  if (scan.authors.length) scan.operators.author = scan.authors[0];
  if (scan.yearFrom !== undefined) {
    scan.operators.yearFrom = scan.yearFrom;
    scan.operators.yearTo = scan.yearTo;
  }

  const advanced = {
    freeText: scan.freeTokens.join(' '),
    freeTokens: scan.freeTokens.slice(),
    terms: scan.terms.slice()
  };
  if (scan.unrecognized.length) advanced.unrecognized = scan.unrecognized.slice();
  if (scan.warnings.length) advanced.warnings = scan.warnings.slice();

  return {
    text: original,
    expanded: [],
    intent: classifyIntent(original, scan),
    operators: Object.assign(Object.create(null), scan.operators),
    filters: scan.yearFrom !== undefined
      ? { yearFrom: scan.yearFrom, yearTo: scan.yearTo }
      : {},
    scope: 'all',
    sources: [],
    sort: 'relevance',
    advanced
  };
}

/** Shallow copy of a plain object into a normal object literal. */
function copyObject(value) {
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const key of Object.keys(value)) out[key] = value[key];
  return out;
}

/** Copy operator arrays so callers never share mutable state with the input. */
function copyOperators(value) {
  const out = Object.create(null);
  if (!isPlainObject(value)) return out;
  for (const key of Object.keys(value)) {
    const item = value[key];
    out[key] = Array.isArray(item) ? item.slice() : item;
  }
  return out;
}

/**
 * Build a merged dictionary view. Custom entries take precedence and are
 * concatenated with built-ins (both are deduped later by the caller).
 *
 * @param {object} cfg
 * @returns {(phrase:string) => string[]}
 */
function makeLookup(cfg) {
  const custom = isPlainObject(cfg.synonyms) ? cfg.synonyms : null;
  return function lookup(phrase) {
    const key = normalizeTerm(phrase);
    if (!key) return [];
    const found = [];
    if (custom) {
      for (const candidate of [custom[key], custom[phrase]]) {
        if (Array.isArray(candidate)) for (const word of candidate) found.push(word);
        else if (typeof candidate === 'string') found.push(candidate);
      }
    }
    if (cfg.useBuiltinSynonyms !== false) {
      const builtin = lookupSynonyms(key);
      for (const word of builtin) found.push(word);
    }
    return found;
  };
}

/**
 * Expand a query with deterministic, deduped, capped concept synonyms.
 * Original lexical terms are kept first (unless includeOriginals === false);
 * `text` is always the untouched original string.
 *
 * Config keys (all optional):
 *   maxExpansions       number  - cap on generated synonyms (default 12)
 *   maxTerms            number  - hard cap on expanded[] length (default 32)
 *   includeOriginals    boolean - keep query terms in expanded[] (default true)
 *   useBuiltinSynonyms  boolean - use the built-in dictionary (default true)
 *   synonyms            object  - extra {phrase: string[]} entries
 *   respectIntent       boolean - keep a valid caller intent (default false)
 *
 * @param {object|string|null} query - a Query (as from parseQuery) or raw text
 * @param {object} config
 * @returns {{text:string, expanded:string[], intent:QueryIntent, operators:object, filters:object, scope:string, sources:string[], sort:string, advanced:object}}
 */
function expandQuery(query, config) {
  const cfg = Object.assign(Object.create(null), DEFAULTS, isPlainObject(config) ? config : {});
  const given = (typeof query === 'string' || query == null)
    ? { text: query == null ? '' : query }
    : query;
  if (!isPlainObject(given)) return parseQuery('');

  const text = typeof given.text === 'string' ? given.text : '';
  const base = parseQuery(text);
  const operators = Object.assign(copyOperators(base.operators), copyOperators(given.operators));
  const filters = Object.assign(base.filters, copyObject(given.filters));
  const advanced = Object.assign(base.advanced, copyObject(given.advanced));

  const out = {
    text,
    expanded: [],
    intent: base.intent,
    operators,
    filters,
    scope: typeof given.scope === 'string' ? given.scope : base.scope,
    sources: Array.isArray(given.sources) ? given.sources.slice() : base.sources.slice(),
    sort: typeof given.sort === 'string' ? given.sort : base.sort,
    advanced
  };
  if (cfg.respectIntent === true && VALID_INTENTS.indexOf(given.intent) !== -1) out.intent = given.intent;

  const lookup = makeLookup(cfg);
  const synonyms = [];
  const trace = [];

  function addSynonyms(phrase, candidates) {
    if (!candidates.length) return;
    const kept = dedupe(candidates);
    if (!kept.length) return;
    synonyms.push.apply(synonyms, kept);
    trace.push({ term: normalizeTerm(phrase) || String(phrase), synonyms: kept });
  }

  // 1) Longest-match greedy n-grams over single-word free tokens. This catches
  //    multi-word concepts such as "quantum computing" without token explosion.
  const tokens = base.advanced.freeTokens.slice();
  const consumed = new Array(tokens.length).fill(false);
  for (let i = 0; i < tokens.length; i += 1) {
    if (consumed[i]) continue;
    const upper = Math.min(MAX_PHRASE_WORDS, tokens.length - i);
    let matched = false;
    for (let width = upper; width >= 1; width -= 1) {
      const phrase = normalizeTerm(tokens.slice(i, i + width).join(' '));
      const candidates = lookup(phrase);
      if (!candidates.length) continue;
      for (let j = i; j < i + width; j += 1) consumed[j] = true;
      addSynonyms(phrase, candidates);
      matched = true;
      break;
    }
    if (!matched) consumed[i] = true;
  }

  // 2) Exact ("quoted") phrases are looked up as complete concepts.
  const exact = Array.isArray(out.operators.exact) ? out.operators.exact : [];
  for (const phrase of exact) addSynonyms(phrase, lookup(phrase));

  // 2b) Deterministic acronym / typo / cross-lingual expansion. Each source is
  //     bounded by its own helper and by the single shared maxExpansions budget
  //     below; every emitted term carries an explainable source record.
  const records = trace.slice();
  if (cfg.useAcronyms !== false) {
    for (const record of findAcronyms(text, cfg)) records.push(record);
  }
  if (cfg.useFuzzy !== false) {
    for (const record of fuzzyMatches(text, KNOWN_CONCEPTS, {
      maxConcepts: KNOWN_CONCEPTS.length,
      max: Math.min(4, Math.max(0, Number(cfg.maxExpansions) || 0)) || 4
    })) records.push(record);
  }
  if (cfg.useMultilingual !== false) {
    const multilingual = multilingualMatches(text, cfg);
    const languageHint = multilingual && multilingual.language;
    for (const record of (multilingual && multilingual.matches) || []) records.push(record);
    if (!isPlainObject(cfg.advanced) || cfg.advanced.languageHint === undefined) {
      if (languageHint) out.advanced.languageHint = languageHint;
    }
  }
  const extraTerms = [];
  for (const record of records) {
    if (record && typeof record.expansion === 'string') extraTerms.push(record.expansion);
  }
  const maxExplanations = Number.isFinite(Number(cfg.maxExplanations))
    ? Math.max(0, Number(cfg.maxExplanations)) : DEFAULTS.maxExplanations;
  out.explanations = records.slice(0, maxExplanations).map((record) => ({
    source: record.source || 'synonym',
    term: record.term,
    expansion: record.expansion,
    ...(record.distance !== undefined ? { distance: record.distance } : {}),
    ...(record.kind !== undefined ? { kind: record.kind } : {})
  }));

  // 3) Compose: originals first, then synonyms under budget, then dedupe again.
  const originals = cfg.includeOriginals === false ? [] : base.advanced.terms.slice();
  let budget = Math.max(0, Number(cfg.maxExpansions));
  if (!Number.isFinite(budget)) budget = DEFAULTS.maxExpansions;
  if (Number.isFinite(Number(cfg.maxTerms))) {
    budget = Math.min(budget, Math.max(0, Number(cfg.maxTerms) - originals.length));
  }
  out.expanded = dedupe(originals.concat(synonyms.concat(extraTerms).slice(0, budget)));
  if (Number.isFinite(Number(cfg.maxTerms))) {
    out.expanded = out.expanded.slice(0, Math.max(0, Number(cfg.maxTerms)));
  }

  if (trace.length) out.advanced.expansionTrace = trace;
  return out;
}

/**
 * Convenience factory for a pre-configured expander (additive to the two
 * required pure functions).
 *
 * @param {object} config
 * @returns {{parse:(text:unknown)=>object, expand:(query:object|string|null)=>object}}
 */
function createExpander(config) {
  const cfg = isPlainObject(config) ? config : {};
  return {
    parse: function parse(text) { return parseQuery(text); },
    expand: function expand(query) { return expandQuery(query, cfg); }
  };
}

module.exports = {
  parseQuery,
  expandQuery,
  createExpander,
  DEFAULTS,
  classifyIntent,
  normalizeTerm
};
