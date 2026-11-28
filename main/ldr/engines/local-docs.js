/* ============================================================================
   Local Deep Research bridge — local documents engine.

   Searches FlipBook's OWN library through an injected accessor. It never
   touches the filesystem, the network or electron: the main process owns the
   library and hands this engine either a search function or a plain array of
   book records through ctx.

   The URLs emitted here are internal references (flipbook://book/<id>), NOT
   external links. They are deliberately NOT passed through
   contracts.assertPublicUrl — that guard accepts only http(s) and would reject
   them. Instead the book id is validated as a safe numeric token before it is
   interleaved into the reference.

   The engine never throws across IPC: every path returns [] plus an honest
   line through ctx.log when something is missing or fails.
   ========================================================================== */

'use strict';

const SOURCE = 'local-docs';
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const MAX_SNIPPET_CHARS = 400;
const SAFE_ID = /^\d{1,16}$/;
const STOPWORDS = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our she so than that the their them then there these they this to was we were what when where which who why will with would you your').split(' '));

function safeLog(ctx, message) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(message);
  } catch (_) {
    /* a throwing logger must never break a search */
  }
}

function clampLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(n)));
}

/** Accept only a numeric/safe book id; return null for anything else. */
function safeBookId(raw) {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0 || raw > Number.MAX_SAFE_INTEGER) return null;
    return String(raw);
  }
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  return SAFE_ID.test(id) ? id : null;
}

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || MAX_SNIPPET_CHARS);
}

function queryTerms(query) {
  const terms = (cleanText(query, 500).toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return Array.from(new Set(terms));
}

function termCounts(text) {
  const counts = new Map();
  for (const token of (String(text || '').toLowerCase().match(/[a-z0-9]+/g) || [])) {
    if (STOPWORDS.has(token)) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  return counts;
}

/** Deterministic, bounded lexical relevance over the fields we actually have. */
function lexicalScore(terms, fields) {
  if (!terms.length) return 0;
  let raw = 0;
  for (const field of fields) {
    const counts = termCounts(field.text);
    for (const term of terms) raw += Math.min(counts.get(term) || 0, 8) * (field.weight || 1);
  }
  return raw / (raw + 6);
}

function snippetFor(book, authors) {
  const raw = book.snippet != null ? book.snippet
    : book.summary != null ? book.summary
      : book.description != null ? book.description
        : book.abstract != null ? book.abstract
          : book.excerpt != null ? book.excerpt
            : book.text != null ? book.text
              : book.notes;
  const snippet = cleanText(raw, MAX_SNIPPET_CHARS);
  if (snippet) return snippet;
  // Derived from a real field, never invented content. Deliberately excludes
  // `path`: a local filesystem path must not leak into research prompts.
  return authors ? cleanText('by ' + authors, MAX_SNIPPET_CHARS) : '';
}

function mapBook(book, terms, rescore) {
  if (!book || typeof book !== 'object') return null;
  const id = safeBookId(book.id);
  if (id === null) return null; // never emit a reference with an unsafe id

  const title = cleanText(book.title, 300);
  const authors = cleanText(Array.isArray(book.authors) ? book.authors.join(', ') : book.authors, 300);
  const snippet = snippetFor(book, authors);
  const given = Number(book.score);
  const score = (rescore || !Number.isFinite(given))
    ? lexicalScore(terms, [
      { text: title, weight: 2 },
      { text: authors, weight: 1 },
      { text: snippet, weight: 1 }
    ])
    : Math.max(0, Math.min(1, given));

  return {
    title: title || ('Local document #' + id),
    url: 'flipbook://book/' + id,
    snippet,
    source: SOURCE,
    score: Math.max(0, Math.min(1, score))
  };
}

/** Resolve the injected library accessor. No accessor -> null. */
function resolveAccessor(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  if (typeof ctx.librarySearch === 'function') return { kind: 'search', fn: ctx.librarySearch, self: ctx };

  const config = ctx.config;
  if (config && typeof config.get === 'function') {
    let lib;
    try { lib = config.get('library'); } catch (_) { lib = undefined; }
    const fromConfig = libraryFromValue(lib, config);
    if (fromConfig) return fromConfig;
  }

  return libraryFromValue(ctx.books, ctx)
    || libraryFromValue(ctx.library, ctx);
}

function libraryFromValue(value, self) {
  if (typeof value === 'function') return { kind: 'search', fn: value, self };
  if (Array.isArray(value)) return { kind: 'array', books: value };
  if (value && typeof value === 'object') {
    if (typeof value.search === 'function') return { kind: 'search', fn: value.search, self: value };
    if (Array.isArray(value.books)) return { kind: 'array', books: value.books };
    if (Array.isArray(value.items)) return { kind: 'array', books: value.items };
  }
  return null;
}

function asBookList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value.books)) return value.books;
    if (Array.isArray(value.items)) return value.items;
    if (Array.isArray(value.results)) return value.results;
  }
  return [];
}

module.exports = {
  id: 'local-docs',
  label: 'Local Documents',
  kind: 'local',
  public: false,
  requiresKey: false,

  async search(query, ctx) {
    try {
      const limit = clampLimit(ctx && ctx.limit);
      const accessor = resolveAccessor(ctx);
      if (!accessor) {
        safeLog(ctx, 'local-docs: no library accessor supplied (ctx.librarySearch, ctx.books or config.get("library")); returning no results.');
        return [];
      }

      const terms = queryTerms(query);
      let rawBooks;
      let rescore;
      if (accessor.kind === 'search') {
        rawBooks = asBookList(await accessor.fn.call(accessor.self, String(query == null ? '' : query), { limit }));
        rescore = false; // the injected accessor owns the ranking
      } else {
        rawBooks = accessor.books;
        rescore = true; // local lexical ranking over the injected array
      }

      const mapped = [];
      for (const book of rawBooks) {
        const result = mapBook(book, terms, rescore);
        if (result) {
          if (rescore && terms.length && result.score <= 0) continue;
          mapped.push(result);
        }
      }
      if (rescore) {
        mapped.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
      }
      return mapped.slice(0, limit);
    } catch (err) {
      safeLog(ctx, 'local-docs: library search failed: ' + (err && err.message ? err.message : String(err)));
      return [];
    }
  }
};
