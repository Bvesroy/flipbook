'use strict';

// Batch 4 / Feature 31 — metadata clients & reconciliation.
// Interface lock: docs/bookintel/API-MAP.md:15, docs/bookintel/AGENT-CONTRACT.md:168-176.
// Kernel vocabulary is imported, never redefined (AGENT-CONTRACT.md:51-68).
// All network work is opt-in via lookup(), bounded (6s/request, byte cap, 2
// attempts max, full jitter), cached in bi_cache, and degrades to empty results.
// Nothing here reads reading history or uploads file contents: only identifiers
// and the title/author strings supplied by the caller are sent to providers.

const C = require('./contracts');

const PROVIDER_RELIABILITY = Object.freeze({
  'api:openlibrary': C.RELIABILITY['api:openlibrary'],
  'api:crossref': C.RELIABILITY['api:crossref'],
  'api:openalex': C.RELIABILITY['api:openalex'],
  'api:arxiv': C.RELIABILITY['api:arxiv'],
  'api:europemc': 0.8
});

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 6000;   // <= 6s per request, as required
const MAX_ATTEMPTS = 2;            // at most one retry (max 2 attempts)
const JITTER_BASE_MS = 200;
const JITTER_CAP_MS = 900;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_FIELD_CHARS = 2000;

const ALLOWED_FIELDS = Object.freeze([
  'title', 'author', 'year', 'doi', 'isbn', 'publisher', 'language',
  'subject', 'volume', 'edition', 'pageCount', 'abstract', 'url'
]);

const FIELD_ALIASES = Object.freeze({
  authors: 'author', creator: 'author', author_name: 'author', authorName: 'author',
  date: 'year', published: 'year', publishedDate: 'year', publication_year: 'year',
  first_publish_year: 'year', pubYear: 'year',
  subjects: 'subject', keywords: 'subject',
  publishers: 'publisher',
  identifier: 'isbn', isbn_10: 'isbn', isbn_13: 'isbn',
  pages: 'pageCount', number_of_pages: 'pageCount',
  link: 'url', id: 'url'
});

const PROVIDER_NAMES = Object.freeze([
  'api:openlibrary', 'api:crossref', 'api:openalex', 'api:arxiv', 'api:europemc'
]);

/* ------------------------------------------------------------------ */
/* Small pure helpers                                                  */
/* ------------------------------------------------------------------ */

function str(value) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

function finiteYear(n) {
  const y = Number(n);
  const max = new Date().getUTCFullYear() + 2;
  return Number.isInteger(y) && y >= 1000 && y <= max ? y : null;
}

function xmlDecode(value) {
  return str(value)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#x0*27;/gi, "'").replace(/&#0*39;/g, "'")
    .replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function uniq(values) {
  return [...new Set(values.filter((v) => v !== null && v !== undefined && v !== ''))];
}

/** Canonical DOI: `10.<registrant>/<suffix>`, lowercase, no scheme/label/punctuation. */
function normalizeDoi(value) {
  if (value == null) return null;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/^(?:doi\s*[:#]\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '');
  try { s = decodeURIComponent(s); } catch (_) { /* keep raw */ }
  s = s.replace(/[\s\u00a0]+/g, '').replace(/[.,;:)\]"'>]+$/, '').trim().toLowerCase();
  return /^10\.\d{4,9}\/\S+$/.test(s) ? s : null;
}

function isbnCheckDigitValid(s) {
  if (/^\d{9}[\dX]$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 9; i += 1) sum += Number(s[i]) * (10 - i);
    const last = s[9] === 'X' ? 10 : Number(s[9]);
    return (sum + last) % 11 === 0;
  }
  if (/^\d{13}$/.test(s)) {
    let sum = 0;
    for (let i = 0; i < 12; i += 1) sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
    const check = (10 - (sum % 10)) % 10;
    return check === Number(s[12]);
  }
  return false;
}

/** Canonical ISBN-10/13 (bare digits, uppercase X) with check-digit validation. */
function normalizeIsbn(value) {
  if (value == null) return null;
  let s = String(value).trim();
  if (!s) return null;
  s = s.replace(/^\s*isbn(?:[- ]?(?:10|13))?\s*[:#]?\s*/i, '');
  s = s.replace(/[.,;:)\]"']+$/, '');
  s = s.replace(/[-\s\u2010-\u2015]/g, '');
  if (!/^\d{9}[\dXx]$/.test(s) && !/^\d{13}$/.test(s)) return null;
  s = s.toUpperCase();
  return isbnCheckDigitValid(s) ? s : null;
}

/** A plausible bibliographic year, or null. Parenthesised years win. */
function parseCitationYear(value) {
  if (value == null) return null;
  if (typeof value === 'number') return finiteYear(value);
  const s = String(value);
  const bracketed = s.match(/[\(\[]\s*(1\d{3}|20\d{2}|21\d{2})\s*[a-z]?\s*[\)\]]/i);
  if (bracketed) {
    const y = finiteYear(bracketed[1]);
    if (y) return y;
  }
  for (const m of s.matchAll(/\b(1\d{3}|20\d{2}|21\d{2})[a-z]?\b/gi)) {
    const y = finiteYear(m[1]);
    if (y) return y;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Pure filename + text parsers                                        */
/* ------------------------------------------------------------------ */

/**
 * Conservative filename parse. Only structural patterns are accepted:
 * `Author - Title (Year)`, `Title_Year`, `[ISBN]`, volume/edition markers.
 * No confidence is assigned to bare word runs without a structural marker.
 */
function parseFilename(name) {
  const raw = typeof name === 'string' ? name : '';
  const empty = { source: 'filename', reliability: C.RELIABILITY.filename, confidence: 0, fields: {}, raw, patterns: [] };
  let work = raw.trim().replace(/\.[A-Za-z0-9]{2,5}$/, '').trim();
  if (!work) return empty;

  const fields = {};
  const patterns = [];

  // Bracketed identifiers: [ISBN 978-...], (DOI 10.x/...).
  for (const m of work.matchAll(/[\[\(]([^\]\)]{4,120})[\]\)]/g)) {
    for (const id of extractIdentifiers(m[1])) {
      if (id.type === 'isbn' && !fields.isbn) { fields.isbn = id.value; patterns.push('isbn'); }
      if (id.type === 'doi' && !fields.doi) { fields.doi = id.value; patterns.push('doi'); }
    }
  }
  work = work.replace(/[\[\(]\s*(?:isbn|doi)[^\]\)]{0,120}[\]\)]/gi, ' ').replace(/\s+/g, ' ').trim();

  // Volume / edition markers.
  const vol = work.match(/\b(?:vol(?:ume)?\.?|v)\s*#?\s*(\d{1,3})\b/i);
  if (vol) {
    fields.volume = String(Number(vol[1]));
    patterns.push('volume');
    work = work.replace(vol[0], ' ');
  }
  const ed = work.match(/\b(\d{1,3})(?:st|nd|rd|th)\s+ed(?:ition)?\b/i)
    || work.match(/\bed(?:ition)?\.?\s*#?\s*(\d{1,3})\b/i);
  if (ed) {
    fields.edition = String(Number(ed[1]));
    patterns.push('edition');
    work = work.replace(ed[0], ' ');
  }
  work = work.replace(/\s+/g, ' ').trim();

  // Trailing year in (YYYY) / [YYYY] / _YYYY / -YYYY.
  let year = null;
  const parenthesised = work.match(/[\s_\-–—]*[\(\[]\s*((?:1\d{3}|20\d{2}|21\d{2}))\s*[\)\]]\s*$/);
  if (parenthesised) {
    year = finiteYear(parenthesised[1]);
    work = work.slice(0, parenthesised.index).trim();
    if (year) patterns.push('year');
  } else {
    const tail = work.match(/[\s_\-–—]+((?:1\d{3}|20\d{2}|21\d{2}))\s*$/);
    if (tail) {
      year = finiteYear(tail[1]);
      work = work.slice(0, tail.index).trim();
      if (year) patterns.push('year');
    }
  }
  if (year) fields.year = year;

  // `Author - Title` (only when the author side looks like a short name).
  const dash = !fields.title ? work.match(/^(.{1,120}?)\s+[-–—]\s+(.{1,240}?)$/) : null;
  if (dash) {
    const author = dash[1].trim();
    const title = dash[2].replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (author.split(/\s+/).length <= 6 && /\p{L}/u.test(author) && title.length >= 2) {
      fields.author = author;
      fields.title = title;
      patterns.push('author-title');
    }
  } else if (!fields.title && patterns.length >= 2) {
    // Bare title is accepted only alongside another structural marker.
    const title = work.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (title.split(/\s+/).length >= 2 && title.length <= 240) {
      fields.title = title;
      patterns.push('title');
    }
  }

  if (!Object.keys(fields).length) return empty;
  return {
    source: 'filename',
    reliability: C.RELIABILITY.filename,
    confidence: C.CONFIDENCE.low, // 0.3 — deliberately low
    fields,
    raw,
    patterns
  };
}

/**
 * Detect ISBN-10/13, DOI, arXiv (old + new) and PMID. Returns unique
 * `{ type, value, source: 'text' }` records; every value is normalised.
 */
function extractIdentifiers(text) {
  const s = typeof text === 'string' ? text : '';
  if (!s) return [];
  const found = [];

  for (const m of s.matchAll(/\b10\.\d{4,9}\/[^\s,;<>"'\)\]]+/gi)) {
    const doi = normalizeDoi(m[0]);
    if (doi) found.push({ type: 'doi', value: doi });
  }

  const isbnPatterns = [
    /\bisbn(?:[- ]?(?:10|13))?\s*[:#]?\s*([0-9Xx][0-9Xx\- ]{8,24})/gi,
    /\b(97[89][\- ]?[0-9][0-9\- ]{8,18}[0-9Xx])\b/gi,
    /\b([0-9][0-9\- ]{8,16}[0-9Xx])\b/gi
  ];
  for (const re of isbnPatterns) {
    for (const m of s.matchAll(re)) {
      const isbn = normalizeIsbn(m[1]);
      if (isbn) found.push({ type: 'isbn', value: isbn });
    }
  }

  // arXiv: labelled new + old IDs, plus bare new IDs (month code >= 0700).
  for (const m of s.matchAll(/\barXiv\s*[:#]?\s*((?:[a-z][a-z.\-]*\/)?\d{4}\.\d{4,5}|\w[\w.\-]*\/\d{7})(v\d+)?\b/gi)) {
    const id = `${m[1]}${m[2] || ''}`.toLowerCase();
    if (/^\d{4}\./.test(id) && Number(id.slice(0, 4)) < 704) continue;
    found.push({ type: 'arxiv', value: id });
  }
  for (const m of s.matchAll(/\b((?:0[7-9]|1\d|2\d)\d{2}\.\d{4,5}v\d+)\b/gi)) {
    found.push({ type: 'arxiv', value: m[1].toLowerCase() });
  }
  for (const m of s.matchAll(/\b([a-z][a-z.\-]*\/\d{7}v\d+)\b/gi)) {
    found.push({ type: 'arxiv', value: m[1].toLowerCase() });
  }

  for (const m of s.matchAll(/\b(?:pmid|pubmed(?:\s+id)?)\s*[:#]?\s*(\d{1,9})\b/gi)) {
    found.push({ type: 'pmid', value: String(Number(m[1])) });
  }

  const seen = new Set();
  const out = [];
  for (const item of found) {
    const key = `${item.type}:${item.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: item.type, value: item.value, source: 'text' });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Reconciliation helpers                                              */
/* ------------------------------------------------------------------ */

function canonicalField(field) {
  const f = String(field || '').trim();
  return FIELD_ALIASES[f] || f;
}

function comparableValue(value) {
  if (Array.isArray(value)) {
    return uniq(value.map((v) => str(typeof v === 'object' && v ? (v.name || v.title || '') : v).toLowerCase()))
      .sort().join('; ');
  }
  if (value && typeof value === 'object') {
    return str(value.name || value.title || '').toLowerCase();
  }
  return str(value).toLowerCase();
}

function displayValue(value) {
  if (Array.isArray(value)) {
    return uniq(value.map((v) => str(typeof v === 'object' && v ? (v.name || v.title || '') : v))).join('; ');
  }
  if (value && typeof value === 'object') return str(value.name || value.title || '');
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return str(value);
}

function reliabilityOf(obs) {
  if (obs && Number.isFinite(Number(obs.reliability))) return C.clamp01(obs.reliability);
  if (obs && obs.source && C.RELIABILITY[obs.source] != null) return C.clamp01(C.RELIABILITY[obs.source]);
  return 0.5;
}

function confidenceOf(obs) {
  if (!obs) return 0;
  if (Number.isFinite(Number(obs.confidence))) return C.clamp01(obs.confidence);
  return C.clamp01(C.confidence([reliabilityOf(obs), C.CONFIDENCE.extract]));
}

/* ------------------------------------------------------------------ */
/* Bounded HTTP helper (one helper for every provider)                 */
/* ------------------------------------------------------------------ */

function createHttpHelper({ fetchImpl = null, store = null, emit = () => {} } = {}) {
  const cacheKey = (url) => `bookintel:metadata:v1:${C.stableId(url)}`;

  function waitJitter(attempt) {
    const ceiling = Math.min(JITTER_CAP_MS, JITTER_BASE_MS * Math.pow(2, attempt));
    const ms = Math.random() * ceiling; // full jitter, never equal/fixed backoff
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function readBounded(response, controller) {
    const body = response.body;
    if (!body || typeof body.getReader !== 'function') {
      let text;
      try { text = await response.text(); } catch (_) { return null; }
      return Buffer.byteLength(String(text), 'utf8') <= MAX_RESPONSE_BYTES ? String(text) : null;
    }
    const reader = body.getReader();
    const parts = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value || []);
        total += buf.length;
        if (total > MAX_RESPONSE_BYTES) { controller.abort(); return null; }
        parts.push(buf);
      }
    } catch (_) {
      return null;
    } finally {
      try { reader.cancel(); } catch (_) { /* already consumed */ }
    }
    return Buffer.concat(parts).toString('utf8');
  }

  /** Returns response text or null. Never throws. */
  async function getText(url, { accept = 'application/json' } = {}) {
    const fetchFn = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
    if (typeof fetchFn !== 'function') return null;

    let cached = null;
    try { if (store && typeof store.readCache === 'function') cached = store.readCache(cacheKey(url)); } catch (_) { /* no cache */ }
    if (typeof cached === 'string') return cached;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: { Accept: accept, 'User-Agent': 'FlipBook-BookIntel/1.0' },
          signal: controller.signal
        });
        const status = res ? Number(res.status) : 0;
        if (!res || !res.ok) {
          if ((status === 429 || status >= 500) && attempt < MAX_ATTEMPTS - 1) {
            await waitJitter(attempt);
            continue;
          }
          return null;
        }
        const declared = res.headers && typeof res.headers.get === 'function'
          ? Number(res.headers.get('content-length')) : NaN;
        if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) return null;
        const text = await readBounded(res, controller);
        if (text == null) return null;
        try { if (store && typeof store.touchCache === 'function') store.touchCache(cacheKey(url), text, CACHE_TTL_MS); } catch (_) { /* no cache */ }
        return text;
      } catch (_) {
        if (timedOut || attempt >= MAX_ATTEMPTS - 1) return null;
        await waitJitter(attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  async function getJson(url, opts) {
    const text = await getText(url, opts);
    if (!text) return null;
    try { const parsed = JSON.parse(text); return parsed && typeof parsed === 'object' ? parsed : null; }
    catch (_) { emit('metadata:parse-error', { url: String(url).slice(0, 200) }); return null; }
  }

  return { getText, getJson, cacheKey };
}

/* ------------------------------------------------------------------ */
/* Provider adapters                                                   */
/* ------------------------------------------------------------------ */

function candidate(source, url, fields, extra = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(fields || {})) {
    const v = displayValue(value);
    if (v === '' || v === null || v === undefined) continue;
    clean[canonicalField(key)] = typeof v === 'string' ? v.slice(0, MAX_FIELD_CHARS) : v;
  }
  const fieldCount = Object.keys(clean).length;
  if (!fieldCount) return null;
  const reliability = PROVIDER_RELIABILITY[source] != null
    ? PROVIDER_RELIABILITY[source] : C.clamp01(C.RELIABILITY.inferred);
  const confidence = C.clamp01(Math.min(C.CONFIDENCE.api, 0.45 + 0.08 * fieldCount));
  return {
    source,
    reliability,
    fields: clean,
    confidence,
    rawRef: `${source}:${String(url).slice(0, 240)}`,
    ...extra
  };
}

function fromOpenLibrary(payload, url) {
  const out = [];
  if (!payload) return out;
  if (payload.docs) {
    for (const doc of payload.docs.slice(0, 5)) {
      const c = candidate('api:openlibrary', url, {
        title: doc.title,
        author: doc.author_name || doc.author,
        year: doc.first_publish_year || doc.publish_year,
        isbn: Array.isArray(doc.isbn) ? doc.isbn[0] : doc.isbn,
        publisher: Array.isArray(doc.publisher) ? doc.publisher[0] : doc.publisher,
        language: Array.isArray(doc.language) ? doc.language[0] : doc.language,
        subject: Array.isArray(doc.subject) ? doc.subject.slice(0, 5) : doc.subject,
        url: doc.key ? `https://openlibrary.org${doc.key}` : null
      });
      if (c) out.push(c);
    }
  } else {
    for (const entry of Object.values(payload)) {
      if (!entry || typeof entry !== 'object') continue;
      const isbn = entry.identifiers || {};
      const c = candidate('api:openlibrary', url, {
        title: entry.title,
        author: (entry.authors || []).map((a) => a && a.name).filter(Boolean),
        year: parseCitationYear(entry.publish_date),
        isbn: (isbn.isbn_13 && isbn.isbn_13[0]) || (isbn.isbn_10 && isbn.isbn_10[0]),
        publisher: (entry.publishers || []).map((p) => p && p.name).filter(Boolean),
        pageCount: entry.number_of_pages,
        url: entry.url
      });
      if (c) out.push(c);
    }
  }
  return out;
}

function crossrefFields(msg) {
  const parts = msg && msg.published && msg.published['date-parts'];
  return {
    title: Array.isArray(msg.title) ? msg.title[0] : msg.title,
    author: (msg.author || []).map((a) => str([a.given, a.family].filter(Boolean).join(' '))).filter(Boolean),
    year: parts && parts[0] ? parseCitationYear(parts[0][0]) : null,
    doi: msg.DOI,
    publisher: msg.publisher,
    abstract: msg.abstract,
    isbn: Array.isArray(msg.ISBN) ? msg.ISBN[0] : msg.ISBN,
    url: msg.URL
  };
}

function fromCrossref(payload, url) {
  const msg = payload && payload.message ? payload.message : payload;
  if (!msg) return [];
  const items = Array.isArray(msg.items) ? msg.items.slice(0, 5) : [msg];
  return items.map((item) => candidate('api:crossref', url, crossrefFields(item))).filter(Boolean);
}

function fromOpenAlex(payload, url) {
  const results = payload && Array.isArray(payload.results) ? payload.results.slice(0, 5)
    : (payload && payload.id ? [payload] : []);
  return results.map((work) => {
    const source = work.primary_location && work.primary_location.source;
    return candidate('api:openalex', url, {
      title: work.display_name || work.title,
      author: (work.authorships || []).map((a) => a && a.author && a.author.display_name).filter(Boolean),
      year: work.publication_year,
      doi: work.doi ? String(work.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') : null,
      publisher: source ? source.display_name : null,
      abstract: work.abstract,
      url: work.id
    });
  }).filter(Boolean);
}

function fromArxiv(xml, url) {
  if (!xml) return [];
  const out = [];
  for (const entry of String(xml).match(/<entry[\s\S]*?<\/entry>/gi) || []) {
    const grab = (tag) => {
      const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return m ? xmlDecode(m[1].replace(/<[^>]+>/g, ' ')) : '';
    };
    const idUrl = grab('id');
    const id = idUrl.replace(/^https?:\/\/arxiv\.org\/abs\//i, '');
    const c = candidate('api:arxiv', url, {
      title: grab('title'),
      author: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)].map((m) => xmlDecode(m[1])),
      year: parseCitationYear(grab('published')),
      abstract: grab('summary'),
      url: idUrl
    }, { externalId: id });
    if (c) out.push(c);
    if (out.length >= 5) break;
  }
  return out;
}

function fromEuropePmc(payload, url) {
  const results = payload && payload.resultList && Array.isArray(payload.resultList.result)
    ? payload.resultList.result.slice(0, 5) : [];
  return results.map((r) => candidate('api:europemc', url, {
    title: r.title,
    author: r.authorString,
    year: r.pubYear,
    doi: r.doi,
    pmid: r.pmid,
    publisher: r.journalTitle,
    url: r.doi ? `https://doi.org/${r.doi}` : null
  })).filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

function createMetadataService({ store = null, text = null, jobs = null, events = () => {}, fetch: fetchImpl = null } = {}) {
  // Degrades gracefully without a store so the pure parsers stay usable.
  const emit = (name, payload) => {
    try { if (typeof events === 'function') events(name, payload || {}); } catch (_) { /* observer must not break us */ }
  };
  const http = createHttpHelper({ fetchImpl, store, emit });
  const cacheRead = (key) => {
    try { return store && typeof store.readCache === 'function' ? store.readCache(key) : null; }
    catch (_) { return null; }
  };
  const cacheWrite = (key, value, ttl) => {
    try { if (store && typeof store.touchCache === 'function') store.touchCache(key, value, ttl); }
    catch (_) { /* non-fatal */ }
  };

  function providerEnabled(source) {
    if (!store || typeof store.getSetting !== 'function') return source !== 'api:europemc';
    try {
      if (store.getSetting('metadata.networkEnabled', true) === false) return false;
      const map = store.getSetting('metadata.providers', {}) || {};
      if (map[source] === false) return false;
      if (source === 'api:europemc') return map[source] === true; // opt-in provider
      return true;
    } catch (_) { return source !== 'api:europemc'; }
  }

  async function embedded(filePath) {
    const target = typeof filePath === 'string' ? filePath : '';
    const result = {
      source: 'embedded',
      reliability: C.RELIABILITY.embedded,
      confidence: C.CONFIDENCE.embedded,
      fields: {},
      filePath: target,
      rawRef: 'text.metadata(filePath)'
    };
    if (!target || !text || typeof text.metadata !== 'function') return result;
    try {
      const meta = await text.metadata(target);
      if (!meta || typeof meta !== 'object') return result;
      result.fields = {
        title: str(meta.title) || undefined,
        author: str(meta.author) || undefined,
        subject: str(meta.subject) || undefined,
        keywords: Array.isArray(meta.keywords) ? meta.keywords.join('; ') : str(meta.keywords) || undefined,
        publisher: str(meta.creator) || str(meta.producer) || undefined
      };
      // pageCount is a count, not a year.
      const pages = Number(meta.pageCount);
      result.fields.pageCount = Number.isFinite(pages) && pages > 0 ? Math.floor(pages) : undefined;
      for (const [k, v] of Object.entries(result.fields)) {
        if (v === undefined || v === '') delete result.fields[k];
      }
      return result;
    } catch (_) {
      return result; // never throw on a malformed document
    }
  }

  /**
   * Query public bibliographic APIs. Only identifier/title/author strings are
   * transmitted; no reading history and no file contents leave the machine.
   */
  async function lookup(input = {}) {
    const q = {
      doi: normalizeDoi(input.doi),
      isbn: normalizeIsbn(input.isbn),
      title: str(input.title),
      author: str(input.author)
    };
    const queryText = [q.doi, q.isbn, q.title, q.author].filter(Boolean).join(' ');
    const ids = extractIdentifiers(queryText);
    if (!q.doi) {
      const hit = ids.find((i) => i.type === 'doi');
      if (hit) q.doi = hit.value;
    }
    if (!q.isbn) {
      const hit = ids.find((i) => i.type === 'isbn');
      if (hit) q.isbn = hit.value;
    }
    const arxivIds = ids.filter((i) => i.type === 'arxiv').map((i) => i.value);
    const bookId = Number(input.bookId) > 0 ? Number(input.bookId) : null;
    let documentId = null;
    if (bookId && store && typeof store.getDocument === 'function') {
      try { const doc = store.getDocument(bookId); documentId = doc ? doc.id : null; } catch (_) { documentId = null; }
    }
    const tasks = [];

    if (q.doi) {
      const doi = q.doi;
      tasks.push({
        source: 'api:crossref',
        url: `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
        mapper: (p, u) => fromCrossref(p, u)
      });
      tasks.push({
        source: 'api:openalex',
        url: `https://api.openalex.org/works/doi:${doi}`,
        mapper: (p, u) => fromOpenAlex(p, u)
      });
      tasks.push({
        source: 'api:europemc',
        url: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`DOI:"${doi}"`)}&format=json&pageSize=3`,
        mapper: (p, u) => fromEuropePmc(p, u)
      });
    }
    if (q.isbn) {
      tasks.push({
        source: 'api:openlibrary',
        url: `https://openlibrary.org/api/books?bibkeys=ISBN:${encodeURIComponent(q.isbn)}&format=json&jscmd=data`,
        mapper: (p, u) => fromOpenLibrary(p, u)
      });
    }
    if (q.title || q.author) {
      const titlePart = q.title ? `title=${encodeURIComponent(q.title)}&` : '';
      const authorPart = q.author ? `author=${encodeURIComponent(q.author)}` : '';
      tasks.push({
        source: 'api:openlibrary',
        url: `https://openlibrary.org/search.json?${titlePart}${authorPart}limit=5`,
        mapper: (p, u) => fromOpenLibrary(p, u)
      });
      const bib = encodeURIComponent([q.title, q.author].filter(Boolean).join(' '));
      tasks.push({
        source: 'api:crossref',
        url: `https://api.crossref.org/works?query.bibliographic=${bib}&rows=5`,
        mapper: (p, u) => fromCrossref(p, u)
      });
      tasks.push({
        source: 'api:openalex',
        url: `https://api.openalex.org/works?search=${encodeURIComponent([q.title, q.author].filter(Boolean).join(' '))}&per-page=5`,
        mapper: (p, u) => fromOpenAlex(p, u)
      });
      tasks.push({
        source: 'api:arxiv',
        url: `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q.title || q.author)}&max_results=5`,
        accept: 'application/atom+xml',
        mapper: (p, u) => fromArxiv(p, u),
        raw: true
      });
    }
    for (const id of arxivIds.slice(0, 2)) {
      tasks.push({
        source: 'api:arxiv',
        url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`,
        accept: 'application/atom+xml',
        mapper: (p, u) => fromArxiv(p, u),
        raw: true
      });
    }

    const providers = [];
    const candidates = [];
    const seen = new Set();
    let offline = false;

    const enabled = tasks.filter((t) => providerEnabled(t.source));
    for (const source of PROVIDER_NAMES) {
      if (!enabled.some((t) => t.source === source)) continue;
      providers.push({ source, status: 'skipped', count: 0 });
    }

    const settled = await Promise.allSettled(enabled.map(async (task) => {
      const textBody = task.raw
        ? await http.getText(task.url, { accept: task.accept || 'application/atom+xml' })
        : await http.getJson(task.url, { accept: 'application/json' });
      if (!textBody) { offline = true; return { task, status: 'error', items: [] }; }
      const payload = task.raw ? textBody
        : (() => { try { return JSON.parse(textBody); } catch (_) { return null; } })();
      if (!payload) return { task, status: 'error', items: [] };
      let items = [];
      try { items = task.mapper(payload, task.url) || []; } catch (_) { items = []; }
      return { task, status: 'ok', items };
    }));

    for (const result of settled) {
      if (result.status !== 'fulfilled') { offline = true; continue; }
      const { task, status, items } = result.value;
      const row = providers.find((p) => p.source === task.source);
      if (row && status === 'ok') row.status = 'ok';
      for (const item of items) {
        const key = `${item.source}:${item.fields.title || ''}:${item.fields.doi || item.fields.isbn || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(item);
        if (row) row.count += 1;
        if (documentId && store && typeof store.addSource === 'function') {
          try {
            for (const [field, value] of Object.entries(item.fields)) {
              store.addSource({
                documentId, field, value,
                source: item.source, reliability: item.reliability,
                confidence: item.confidence, observedAt: store.nowIso ? store.nowIso() : C.nowIso()
              });
            }
          } catch (_) { /* source recording is best-effort */ }
        }
      }
    }

    // Gemini bibliographic fallback when public APIs yield no candidates.
    if (!candidates.length && input.useGemini !== false && (q.title || q.doi || q.isbn)) {
      try {
        const gem = require('./gemini');
        const status = gem && typeof gem.getGeminiStatus === 'function' ? await gem.getGeminiStatus() : null;
        if (status && status.configured && status.enabled) {
          const gemCacheKey = `bookintel:metadata:gemini:${C.stableId(JSON.stringify(q))}`;
          let gemData = cacheRead(gemCacheKey);
          if (!gemData) {
            const gemRes = await gem.generateJSON({
              system: 'You are FlipBook Book Intelligence. Infer probable bibliographic metadata from the given query. Only include fields you are confident about.',
              schemaHint: '{"title":"","author":"","year":2020,"publisher":"","subject":"","docType":"book"}',
              prompt: `Query: ${JSON.stringify(q)}`,
              temperature: 0.1,
              maxTokens: 600
            });
            if (gemRes && gemRes.ok && gemRes.data) {
              gemData = gemRes.data;
              cacheWrite(gemCacheKey, gemData, CACHE_TTL_MS);
            }
          }
          if (gemData && typeof gemData === 'object') {
            const fields = {};
            for (const k of ['title', 'author', 'year', 'publisher', 'subject', 'docType']) {
              if (gemData[k] != null && String(gemData[k]).trim()) fields[k] = gemData[k];
            }
            if (Object.keys(fields).length) {
              candidates.push({
                source: 'inferred',
                provider: 'gemini',
                reliability: C.RELIABILITY.inferred,
                confidence: 0.65,
                fields
              });
              providers.push({ source: 'gemini', status: 'ok', count: 1 });
            }
          }
        }
      } catch (_) { /* optional Gemini fallback */ }
    }

    // Keep results reusable without another network round-trip.
    if (candidates.length) {
      const key = `bookintel:metadata:last:${C.stableId(JSON.stringify(q))}`;
      cacheWrite(key, candidates, CACHE_TTL_MS);
    }
    emit('metadata:lookup', { query: q, count: candidates.length, offline });
    return { query: q, candidates, providers, offline };
  }

  function observationsFromRows(rows) {
    return (rows || []).map((row) => ({
      source: row.source,
      reliability: row.reliability,
      confidence: row.confidence,
      fields: { [canonicalField(row.field)]: row.value }
    }));
  }

  /** Choose the reliability-weighted best value per field. Never writes user overrides. */
  function reconcile(bookId, observations) {
    const id = Number(bookId);
    let doc = store && typeof store.getDocument === 'function' ? store.getDocument(id) : null;
    if (!doc && store && typeof store.upsertDocument === 'function') {
      try { doc = store.upsertDocument({ bookId: id, metadata: {}, scanStatus: 'pending' }); }
      catch (_) { doc = null; }
    }
    const documentId = doc ? doc.id : null;
    let obs = Array.isArray(observations) ? observations : null;
    if (!obs && observations && typeof observations === 'object') {
      obs = observations.observations || observations.candidates || null;
    }
    if (!obs && documentId && store && typeof store.getSources === 'function') {
      try { obs = observationsFromRows(store.getSources(documentId)); } catch (_) { obs = []; }
    }
    obs = Array.isArray(obs) ? obs.filter((o) => o && typeof o === 'object') : [];
    if (!obs.length) {
      const cached = cacheRead(`bookintel:metadata:last:${C.stableId(JSON.stringify({ bookId: id }))}`);
      if (Array.isArray(cached)) obs = cached;
    }

    const userOverrides = doc && doc.userOverrides && typeof doc.userOverrides === 'object' ? doc.userOverrides : {};
    const originalMetadata = doc && doc.originalMetadata && typeof doc.originalMetadata === 'object' ? doc.originalMetadata : {};
    const metadata = doc && doc.metadata && typeof doc.metadata === 'object' ? { ...doc.metadata } : {};
    const grouped = new Map();

    for (const observation of obs) {
      const fields = observation.fields && typeof observation.fields === 'object' ? observation.fields : {};
      for (const [rawField, rawValue] of Object.entries(fields)) {
        const field = canonicalField(rawField);
        if (!ALLOWED_FIELDS.includes(field)) continue;
        const value = displayValue(rawValue);
        if (value === '' || value === null || value === undefined) continue;
        const key = comparableValue(rawValue);
        if (!key) continue;
        if (!grouped.has(field)) grouped.set(field, new Map());
        const byValue = grouped.get(field);
        if (!byValue.has(key)) byValue.set(key, { value, observations: [] });
        byValue.get(key).observations.push(observation);
      }
    }

    const applied = {};
    const conflicts = [];
    const scores = {};
    const skipped = [];

    for (const [field, byValue] of grouped) {
      const ranked = [...byValue.entries()].map(([key, group]) => {
        const pairs = group.observations.map((o) => [reliabilityOf(o), confidenceOf(o)]);
        // Reliability-weighted confidence: weight = reliability, value = confidence.
        const base = C.confidence(...pairs);
        const agreement = 1 + 0.05 * (group.observations.length - 1);
        return {
          key, value: group.value, score: C.clamp01(base * agreement),
          sources: uniq(group.observations.map((o) => str(o.source) || 'unknown'))
        };
      }).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));

      scores[field] = ranked.map((r) => ({ value: r.value, score: r.score, sources: r.sources }));
      const chosen = ranked[0];
      if (!chosen) continue;

      if (Object.prototype.hasOwnProperty.call(userOverrides, field)) {
        skipped.push({ field, reason: 'user-override-preserved', value: userOverrides[field] });
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(originalMetadata, field)
        && comparableValue(originalMetadata[field]) === chosen.key) {
        // Already matches original metadata; still record provenance, no rewrite needed.
      }

      applied[field] = chosen.value;
      metadata[field] = chosen.value;

      if (documentId && store && typeof store.addSource === 'function') {
        for (const observation of obs) {
          const raw = observation.fields && observation.fields[field];
          if (raw == null) continue;
          try {
            store.addSource({
              documentId, field, value: displayValue(raw), source: str(observation.source) || 'unknown',
              reliability: reliabilityOf(observation), confidence: confidenceOf(observation),
              observedAt: store.nowIso ? store.nowIso() : C.nowIso()
            });
          } catch (_) { /* best-effort provenance */ }
        }
      }
      if (documentId && store && typeof store.addEvidence === 'function') {
        try {
          store.addEvidence({
            entityType: 'metadata', entityId: String(documentId), quote: String(chosen.value).slice(0, 4000),
            sourceLocation: chosen.sources.join(', '),
            explanation: `Selected by reliability-weighted confidence for field "${field}"`,
            confidence: chosen.score
          });
        } catch (_) { /* best-effort evidence */ }
      }
      if (ranked.length > 1) {
        conflicts.push({ field, chosen: chosen.value, score: chosen.score, candidates: scores[field] });
      }
    }

    if (Object.keys(applied).length && store && typeof store.setMetadata === 'function') {
      try { store.setMetadata(id, metadata); } catch (_) { /* keep reported result */ }
    }
    const result = {
      bookId: id, documentId, applied, conflicts, scores, skipped,
      preservedUserOverrides: Object.keys(userOverrides),
      userOverrides
    };
    emit(C.EVENTS.CHANGED, { kind: 'metadata', bookId: id, fields: Object.keys(applied) });
    return result;
  }

  function sources(bookId) {
    const id = Number(bookId);
    const doc = store && typeof store.getDocument === 'function' ? store.getDocument(id) : null;
    if (!doc || !store || typeof store.getSources !== 'function') return [];
    try { return store.getSources(doc.id).map((row) => ({ ...row, bookId: id })); }
    catch (_) { return []; }
  }

  function apply(bookId, fields) {
    const id = Number(bookId);
    const patch = {};
    const rejected = [];
    if (fields && typeof fields === 'object') {
      for (const [key, raw] of Object.entries(fields)) {
        const field = canonicalField(key);
        if (!ALLOWED_FIELDS.includes(field)) { rejected.push({ field: key, reason: 'unsupported-field' }); continue; }
        if (raw === null || raw === undefined) { rejected.push({ field: key, reason: 'empty-value' }); continue; }
        if (field === 'year') {
          const y = parseCitationYear(raw);
          if (y) patch.year = y; else rejected.push({ field: key, reason: 'invalid-year' });
          continue;
        }
        if (field === 'doi') {
          const doi = normalizeDoi(raw);
          if (doi) patch.doi = doi; else rejected.push({ field: key, reason: 'invalid-doi' });
          continue;
        }
        if (field === 'isbn') {
          const isbn = normalizeIsbn(raw);
          if (isbn) patch.isbn = isbn; else rejected.push({ field: key, reason: 'invalid-isbn' });
          continue;
        }
        if (field === 'pageCount') {
          const n = Number(raw);
          if (Number.isInteger(n) && n > 0) patch.pageCount = n;
          else rejected.push({ field: key, reason: 'invalid-pageCount' });
          continue;
        }
        const value = displayValue(raw);
        if (value === '') { rejected.push({ field: key, reason: 'empty-value' }); continue; }
        patch[field] = typeof value === 'string' ? value.slice(0, MAX_FIELD_CHARS) : value;
      }
    }
    let document = null;
    let written = false;
    if (Object.keys(patch).length && store && typeof store.correctMetadata === 'function') {
      try { document = store.correctMetadata(id, patch); written = true; }
      catch (_) { document = null; }
    }
    if (written) emit(C.EVENTS.CHANGED, { kind: 'metadata', bookId: id, fields: Object.keys(patch), source: 'user' });
    return { bookId: id, applied: patch, rejected, written, document };
  }

  return {
    name: 'metadata',
    ready: Boolean(store),
    embedded, lookup, reconcile, sources, apply,
    parseFilename, extractIdentifiers,
    normalizeDoi, normalizeIsbn, parseCitationYear
  };
}

module.exports = {
  createMetadataService,
  normalizeDoi,
  normalizeIsbn,
  parseCitationYear,
  parseFilename,
  extractIdentifiers
};
