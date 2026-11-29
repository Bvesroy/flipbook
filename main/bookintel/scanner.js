'use strict';

const path = require('node:path');
const C = require('./contracts');

// Feature 31 — Intelligent Book Scanner & Metadata Reconciliation.
//
// Design constraints (docs/bookintel/AGENT-CONTRACT.md, API-MAP.md):
//   * long work is a 'scan' background job; callers get { jobId } immediately;
//   * every candidate value is stored as a provenance row in bi_metadata_sources
//     and reconciled by source reliability x confidence;
//   * user_overrides_json and original_metadata_json are never written here;
//   * all public values are JSON-serializable, no exceptions escape a scan;
//   * other feature modules are injected via `services` (never required here).

const MAX_VALUE_CHARS = 8000;
const NEAR_ZERO_CHARS = 24; // matches main/text/contracts.js CLASSIFY.minChars
const DEFAULT_FIRST_PAGES = 12;
const DEFAULT_LAST_PAGES = 3;
const DEFAULT_NETWORK_TIMEOUT_MS = 4000;
const MAX_BATCH = 500;

const SCAN_FIELDS = Object.freeze([
  'title', 'subtitle', 'author', 'contributors', 'publisher', 'publicationDate',
  'edition', 'volume', 'isbn', 'doi', 'arxivId', 'language', 'subject',
  'discipline', 'abstract', 'description', 'tableOfContents', 'pageCount',
  'docType', 'needsOcr', 'ocrPages'
]);

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function plain(value) {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(plain).filter((v) => v !== null && v !== undefined);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || Buffer.isBuffer(v)) continue;
      out[k] = plain(v);
    }
    return out;
  }
  return null;
}

function text(value, max = MAX_VALUE_CHARS) {
  if (value == null) return '';
  let s = typeof value === 'string' ? value
    : Array.isArray(value) ? value.map((v) => String(v == null ? '' : v)).join(', ')
      : typeof value === 'object' ? JSON.stringify(plain(value) || {}) : String(value);
  s = s.replace(/\u0000/g, '').trim();
  return s.length > max ? s.slice(0, max) : s;
}

function normKey(value) {
  if (Array.isArray(value)) return value.map(normKey).join('|');
  return String(value == null ? '' : value)
    .normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}\s.]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}

function tokenSet(value) {
  return new Set(normKey(value).split(/[\s.]+/).filter((t) => t.length > 1));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const t of a) if (b.has(t)) common += 1;
  return common / (a.size + b.size - common);
}

function containment(a, b) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const t of a) if (b.has(t)) common += 1;
  return common / Math.min(a.size, b.size);
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = text(value, 64);
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// True when two observations express the same fact (spelling/case/subtitle
// differences are not conflicts; genuinely different values are).
function sameValue(a, b, field = '') {
  const na = normKey(a); const nb = normKey(b);
  if (!na || !nb) return na === nb;
  if (na === nb) return true;
  const xa = finiteNumber(a); const xb = finiteNumber(b);
  if (xa != null && xb != null) {
    const tolerance = /year|date/i.test(field) ? 1 : Math.max(1, Math.max(Math.abs(xa), Math.abs(xb)) * 0.05);
    return Math.abs(xa - xb) <= tolerance;
  }
  const ta = tokenSet(a); const tb = tokenSet(b);
  if (jaccard(ta, tb) >= 0.65) return true;
  // "Learning" vs "Machine Learning": incomplete, not contradictory.
  if (Math.max(ta.size, tb.size) <= 12 && containment(ta, tb) >= 0.85) return true;
  if (/author|contributor|editor/i.test(field)) {
    // Names in different orders share tokens; same surname alone is not enough.
    return jaccard(ta, tb) >= 0.5 && Math.min(ta.size, tb.size) >= 2;
  }
  return false;
}

function observationScore(o) {
  const reliability = C.clamp01(o.reliability != null ? o.reliability : (C.RELIABILITY[o.source] || 0.5));
  const confidence = C.clamp01(o.confidence != null ? o.confidence : 0.5);
  return reliability * confidence;
}

function normalizeObservations(input) {
  const out = [];
  const push = (field, raw) => {
    const f = text(raw && raw.field != null ? raw.field : field, 80);
    if (!f) return;
    const value = raw && raw.value !== undefined ? plain(raw.value) : plain(raw);
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return;
    const source = text(raw && raw.source, 80) || 'unknown';
    out.push({
      field: f,
      value,
      source,
      reliability: C.clamp01(raw && raw.reliability != null ? raw.reliability : (C.RELIABILITY[source] != null ? C.RELIABILITY[source] : 0.5)),
      confidence: C.clamp01(raw && raw.confidence != null ? raw.confidence : 0.5),
      observedAt: raw && raw.observedAt ? text(raw.observedAt, 40) : null,
      location: raw && raw.location ? text(raw.location, 200) : null,
      explanation: raw && raw.explanation ? text(raw.explanation, 400) : null
    });
  };
  if (Array.isArray(input)) {
    for (const raw of input) if (raw && typeof raw === 'object') push(null, raw);
    return out;
  }
  if (input && typeof input === 'object') {
    for (const [field, value] of Object.entries(input)) {
      if (Array.isArray(value)) for (const item of value) push(field, item);
      else push(field, value);
    }
  }
  return out;
}

/**
 * Pure reconciliation. Returns a plain map field -> best value. Per-field
 * provenance is attached as NON-enumerable properties (`details`, `fields`,
 * `scores`, `observations`, `conflicts`) so JSON.stringify/deepEqual still see
 * only the chosen values.
 */
function reconcileFields(observations) {
  const obs = normalizeObservations(observations);
  const byField = new Map();
  for (const o of obs) {
    if (!byField.has(o.field)) byField.set(o.field, []);
    byField.get(o.field).push(o);
  }
  const values = {};
  const details = {};
  const scores = {};
  for (const [field, list] of byField) {
    // A user correction is absolute; otherwise reliability x confidence rules.
    const ranked = list.slice().sort((a, b) => {
      const ua = a.source === 'user' ? 1 : 0;
      const ub = b.source === 'user' ? 1 : 0;
      if (ua !== ub) return ub - ua;
      const sa = observationScore(a); const sb = observationScore(b);
      if (sa !== sb) return sb - sa;
      if (a.reliability !== b.reliability) return b.reliability - a.reliability;
      return String(b.observedAt || '').localeCompare(String(a.observedAt || ''));
    });
    const best = ranked[0];
    const weighted = C.confidence(...list.map((o) => [o.reliability, o.confidence]));
    const confidence = C.clamp01(0.6 * observationScore(best) + 0.4 * weighted);
    values[field] = best.value;
    scores[field] = confidence;
    details[field] = {
      field, value: best.value, source: best.source, confidence,
      reliability: best.reliability, observations: ranked, alternatives: ranked.slice(1)
    };
  }
  Object.defineProperties(values, {
    details: { value: details, enumerable: false },
    fields: { value: details, enumerable: false },
    scores: { value: scores, enumerable: false },
    observations: { value: obs, enumerable: false },
    conflicts: { get() { return detectConflicts(obs); }, enumerable: false }
  });
  return values;
}

/**
 * Pure conflict detection. Accepts observations, a field -> values map, or the
 * output of reconcileFields(). Genuine disagreements are returned as array
 * entries; "incomplete" variants (one value contained in another) are exposed
 * on the non-enumerable `.incomplete` property so they do not masquerade as
 * hard conflicts.
 */
function detectConflicts(fields) {
  let obs;
  if (Array.isArray(fields)) obs = normalizeObservations(fields);
  else if (fields && typeof fields === 'object') {
    if (fields.observations) obs = normalizeObservations(fields.observations);
    else if (fields.details) {
      const flattened = [];
      for (const d of Object.values(fields.details)) flattened.push(...(d.observations || []));
      obs = normalizeObservations(flattened);
    } else obs = normalizeObservations(fields);
  } else obs = [];

  const byField = new Map();
  for (const o of obs) {
    if (!byField.has(o.field)) byField.set(o.field, []);
    byField.get(o.field).push(o);
  }
  const conflicts = [];
  const incomplete = [];
  for (const [field, list] of byField) {
    const distinct = [];
    for (const o of list) {
      const key = normKey(o.value);
      if (!distinct.some((d) => d.key === key)) distinct.push({ key, observation: o });
    }
    if (distinct.length < 2) continue;
    let hasDisagreement = false;
    let hasIncomplete = false;
    for (let i = 0; i < distinct.length; i += 1) {
      for (let j = i + 1; j < distinct.length; j += 1) {
        if (sameValue(distinct[i].observation.value, distinct[j].observation.value, field)) {
          if (distinct[i].key !== distinct[j].key) hasIncomplete = true;
        } else hasDisagreement = true;
      }
    }
    const values = distinct.map((d) => ({
      value: d.observation.value, source: d.observation.source,
      reliability: d.observation.reliability, confidence: d.observation.confidence,
      score: C.clamp01(observationScore(d.observation))
    })).sort((a, b) => b.score - a.score);
    const userWinner = list.some((o) => o.source === 'user');
    const record = {
      field, values, confidence: C.clamp01(values[0].score),
      kind: hasDisagreement ? 'conflict' : 'incomplete',
      resolvedBy: userWinner ? 'user' : null
    };
    if (hasDisagreement) conflicts.push(record);
    else if (hasIncomplete) incomplete.push(record);
  }
  Object.defineProperty(conflicts, 'incomplete', { value: incomplete, enumerable: false });
  return conflicts;
}

// ---------------------------------------------------------------------------
// Pure extractors (also exported for tests)
// ---------------------------------------------------------------------------

function validIsbn(raw) {
  const d = String(raw || '').replace(/[-\s]/g, '');
  if (!/^\d{9}[\dXx]$/.test(d) && !/^\d{13}$/.test(d)) return false;
  if (d.length === 10) {
    let sum = 0;
    for (let i = 0; i < 9; i += 1) sum += (10 - i) * Number(d[i]);
    sum += d[9].toUpperCase() === 'X' ? 10 : Number(d[9]);
    return sum % 11 === 0;
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}

function extractIdentifiers(source) {
  const s = text(source, 60000);
  const out = { isbn: null, doi: null, arxivId: null };
  const isbns = s.match(/(?:ISBN(?:[- ]?(?:10|13))?\s*[:#]?\s*)?[0-9]{1,5}[-\s]?[0-9]{1,5}[-\s]?[0-9]{1,6}[-\s]?[0-9Xx]{1,6}/g) || [];
  for (const raw of isbns) {
    const value = raw.replace(/^.*?ISBN(?:[- ]?(?:10|13))?\s*[:#]?\s*/i, '').trim();
    if (validIsbn(value)) { out.isbn = value.replace(/[-\s]/g, ''); break; }
  }
  const doi = s.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/);
  if (doi) out.doi = doi[1].replace(/[.,;:)\]]+$/, '');
  const arxiv = s.match(/\barxiv\s*:?\s*((?:\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})(?:v\d+)?)/i)
    || s.match(/\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/);
  if (arxiv) out.arxivId = arxiv[1];
  return out;
}

const NAME_RE = /^(?:[A-Z][\p{L}'’-]+(?:\s+[A-Z]\.?)?)(?:\s+[A-Z][\p{L}'’-]+){1,3}$/u;
const TITLE_STOPWORDS = /\b(the|introduction|guide|manual|handbook|series|volume|edition|chapter|course|beginner|advanced|complete|edition|publish|press|university|copyright|rights|reserved)\b/i;

/**
 * Conservative filename parser. Only emits fields that have an explicit
 * delimiter/pattern — a bare filename becomes a title only, never a guessed
 * author or year.
 */
function parseFilename(name) {
  const out = {};
  let stem = text(name, 300).replace(/%20/g, ' ');
  stem = path.basename(stem, path.extname(stem));
  stem = stem.replace(/^\d{13}-[0-9a-f]{8}-/i, '').replace(/\.tmp-[0-9a-f-]{8,}$/i, '');
  stem = stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!stem || stem.length < 3) return out;

  const ids = extractIdentifiers(stem);
  if (ids.isbn) out.isbn = ids.isbn;
  if (ids.doi) out.doi = ids.doi;
  if (ids.arxivId) out.arxivId = ids.arxivId;

  const year = stem.match(/\b(1[89]\d{2}|20\d{2})\b/);
  if (year) out.publicationDate = year[1];
  const vol = stem.match(/\b(?:vol(?:ume)?\.?\s*|v\.)([0-9]{1,3})\b/i);
  if (vol) out.volume = vol[1];
  const ed = stem.match(/\b(\d{1,2}(?:st|nd|rd|th)\s+edition|edition\s+\d{1,2})\b/i)
    || stem.match(/\bedition\s*([0-9]{1,2})\b/i);
  if (ed) out.edition = ed[1];

  let core = stem
    .replace(/[\(\[]\s*(?:19|20)\d{2}\s*[\)\]]/g, ' ')
    .replace(/[\(\[]\s*(?:ISBN|DOI|arxiv)[^\)\]]*[\)\]]/gi, ' ')
    .replace(/\b(?:vol(?:ume)?\.?\s*\d{1,3}|\d{1,2}(?:st|nd|rd|th)\s+edition|edition\s+\d{1,2})\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();

  const parts = core.split(/\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0]; const second = parts[1];
    if (NAME_RE.test(second) && !TITLE_STOPWORDS.test(second) && !TITLE_STOPWORDS.test(first)) {
      out.title = first; out.author = second;
    } else if (NAME_RE.test(first) && !TITLE_STOPWORDS.test(first)) {
      out.author = first; out.title = parts.slice(1).join(' - ');
    } else out.title = first;
  } else if (core.length >= 4 && !/^[0-9a-f]{8,}$/i.test(core)) {
    out.title = core;
  }
  return out;
}

function splitList(value) {
  return text(value, 2000).split(/[,;]|\band\b/i).map((s) => s.trim()).filter(Boolean);
}

function parseEmbedded(meta) {
  const out = [];
  if (!meta || typeof meta !== 'object') return out;
  const add = (field, value, confidence = C.CONFIDENCE.embedded, location = 'embedded') => {
    if (value == null || value === '') return;
    out.push({ field, value, source: 'embedded', reliability: C.RELIABILITY.embedded, confidence, location });
  };
  add('title', meta.title);
  add('author', meta.author);
  add('subject', meta.subject);
  add('publisher', meta.publisher);
  add('publicationDate', meta.publicationDate || meta.creationDate);
  add('language', meta.language);
  add('pageCount', meta.pageCount);
  const contributors = meta.contributors || (meta.author ? splitList(meta.author).slice(1) : null);
  if (contributors && contributors.length) add('contributors', plain(contributors));
  const keywords = meta.keywords || meta.subject;
  if (keywords) {
    const subjects = splitList(keywords).slice(0, 12);
    if (subjects.length) add('subject', plain(subjects), C.CONFIDENCE.extract, 'embedded:keywords');
  }
  const raw = meta.raw && typeof meta.raw === 'object' ? meta.raw : {};
  const ids = extractIdentifiers([raw.DOI, raw.doi, raw.ISBN, raw.isbn, raw.Title, raw.Subject, meta.title, meta.subject].filter(Boolean).join(' '));
  if (ids.isbn) add('isbn', ids.isbn);
  if (ids.doi) add('doi', ids.doi);
  if (ids.arxivId) add('arxivId', ids.arxivId);
  if (raw.Language) add('language', raw.Language);
  return out;
}

function detectDocumentType(haystack) {
  const s = normKey(haystack);
  if (!s) return null;
  if (/\b(thesis|dissertation|phd|doctoral)\b/.test(s)) return 'thesis';
  if (/\b(proceedings|journal|article|conference paper|research paper)\b/.test(s)) return 'paper';
  if (/\b(manual|handbook|user guide|instruction)\b/.test(s)) return 'manual';
  if (/\b(technical report|annual report|white paper)\b/.test(s)) return 'report';
  return 'book';
}

function detectToc(pages) {
  const entries = [];
  const seen = new Set();
  for (const p of pages || []) {
    const lines = String(p.text || '').split('\n');
    for (const line of lines) {
      const s = line.trim();
      if (s.length < 4 || s.length > 120) continue;
      let title = null; let level = 0;
      let m = s.match(/^\s*(chapter|part|section)\s+(\d+(?:\.\d+)*)?[.:-]?\s+(.+?)\s*\.{2,}\s*(\d{1,4})\s*$/i);
      if (m) { title = `${m[1]} ${m[2] || ''} ${m[3]}`.replace(/\s+/g, ' ').trim(); level = m[1].toLowerCase() === 'chapter' ? 0 : m[1].toLowerCase() === 'part' ? 0 : 1; }
      else {
        m = s.match(/^\s*(chapter|part|section)\s+(\d+(?:\.\d+)*)?[.:-]?\s+(.{3,90})$/i);
        if (m) { title = `${m[1]} ${m[2] || ''} ${m[3]}`.replace(/\s+/g, ' ').trim(); level = m[1].toLowerCase() === 'section' ? 1 : 0; }
        else {
          m = s.match(/^\s*(\d+(?:\.\d+){0,3})\s+([A-Z][^\d]{3,90}?)\s*\.{2,}\s*(\d{1,4})\s*$/);
          if (m) { title = `${m[1]} ${m[2]}`.trim(); level = m[1].split('.').length - 1; }
        }
      }
      if (!title) continue;
      const key = normKey(title);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ title: text(title, 160), page: Number(p.page) || null, level });
      if (entries.length >= 80) return entries;
    }
  }
  return entries;
}

function detectAbstract(pages) {
  const lines = [];
  let collecting = false;
  let out = '';
  for (const p of pages || []) {
    for (const line of String(p.text || '').split('\n')) {
      const s = line.trim();
      if (/^abstract\b/i.test(s)) { collecting = true; out = s.replace(/^abstract\s*[:\-]?\s*/i, ''); continue; }
      if (!collecting) continue;
      if (/^(keywords?|introduction|contents|table of contents)\b/i.test(s)) break;
      if (!s) continue;
      lines.push(s);
      if (lines.join(' ').length >= 1800) break;
    }
    if (lines.join(' ').length >= 1800) break;
  }
  return text([out, ...lines].join(' ').trim(), 2000);
}

// Conservative language detection: only emits when there is clear evidence.
const LANG_MARKERS = Object.freeze({
  en: /\b(the|and|of|this|chapter|introduction|with)\b/gi,
  es: /\b(el|la|los|las|que|con|capítulo|introducción)\b/gi,
  fr: /\b(le|la|les|des|dans|chapitre|introduction|avec)\b/gi,
  de: /\b(der|die|das|und|mit|kapitel|einleitung|nicht)\b/gi
});
function detectLanguage(frontText) {
  const s = text(frontText, 12000);
  if (!s) return null;
  let best = null; let bestHits = 0;
  for (const [lang, re] of Object.entries(LANG_MARKERS)) {
    const hits = (s.match(re) || []).length;
    if (hits > bestHits) { best = lang; bestHits = hits; }
  }
  return bestHits >= 6 ? best : null;
}

function textObservations(pages, chunks) {
  const out = [];
  const add = (field, value, confidence = C.CONFIDENCE.extract, location = 'text', source = 'text') => {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return;
    out.push({ field, value, source, reliability: C.RELIABILITY[source] || 0.5, confidence, location });
  };
  const front = (pages || []).filter((p) => p && Number(p.page) <= 20 && String(p.text || '').trim());
  const lines = [];
  for (const p of front) for (const line of String(p.text || '').split('\n')) {
    const s = line.trim();
    if (s) lines.push({ line: s, page: p.page });
  }

  // Title / author / publisher / year from cover and title pages.
  const coverLines = lines.filter((l) => l.page <= 4).slice(0, 40);
  const titleLine = coverLines.find((l) => l.line.length >= 4 && l.line.length <= 180
    && !/^(isbn|doi|arxiv|copyright|all rights|published|www\.|http|edition|first published)/i.test(l.line));
  if (titleLine) add('title', titleLine.line, C.CONFIDENCE.extract, `page:${titleLine.page}`);
  const byLine = coverLines.find((l) => /^by\s+.{3,90}$/i.test(l.line));
  const authorLine = byLine || coverLines.find((l) => NAME_RE.test(l.line) && !TITLE_STOPWORDS.test(l.line));
  if (authorLine) {
    const name = byLine ? byLine.line.replace(/^by\s+/i, '').trim() : authorLine.line;
    add('author', name, byLine ? C.CONFIDENCE.extract : C.CONFIDENCE.inferred, `page:${authorLine.page}`);
  }
  const publisherLine = coverLines.find((l) => /\b(press|publishing|publishers|publications|editions)\b/i.test(l.line) && l.line.length <= 120);
  if (publisherLine) add('publisher', publisherLine.line, C.CONFIDENCE.inferred, `page:${publisherLine.page}`);
  const editionLine = coverLines.find((l) => /\b\d{1,2}(?:st|nd|rd|th)\s+edition\b|\bedition\s+\d{1,2}\b/i.test(l.line));
  if (editionLine) {
    const m = editionLine.line.match(/\b(\d{1,2}(?:st|nd|rd|th)\s+edition|edition\s+\d{1,2})\b/i);
    if (m) add('edition', m[1], C.CONFIDENCE.extract, `page:${editionLine.page}`);
  }
  const volLine = coverLines.find((l) => /\b(?:volume|vol\.)\s*\d{1,3}\b/i.test(l.line));
  if (volLine) {
    const m = volLine.line.match(/\b(?:volume|vol\.)\s*(\d{1,3})\b/i);
    if (m) add('volume', m[1], C.CONFIDENCE.extract, `page:${volLine.page}`);
  }
  const yearLine = coverLines.find((l) => /\b(?:19|20)\d{2}\b/.test(l.line));
  if (yearLine) {
    const m = yearLine.line.match(/\b(19\d{2}|20\d{2})\b/);
    if (m) add('publicationDate', m[1], C.CONFIDENCE.inferred, `page:${yearLine.page}`);
  }

  const abstract = detectAbstract(pages);
  if (abstract.length >= 40) add('abstract', abstract, C.CONFIDENCE.extract, 'frontmatter:abstract');
  const toc = detectToc(pages);
  if (toc.length >= 2) add('tableOfContents', toc, C.CONFIDENCE.inferred, 'frontmatter:toc', 'heuristic');

  const joined = (chunks || []).map((c) => c.text).join('\n').slice(0, 60000);
  const ids = extractIdentifiers(joined);
  if (ids.isbn) add('isbn', ids.isbn, C.CONFIDENCE.extract, 'fulltext');
  if (ids.doi) add('doi', ids.doi, C.CONFIDENCE.extract, 'fulltext');
  if (ids.arxivId) add('arxivId', ids.arxivId, C.CONFIDENCE.extract, 'fulltext');

  const language = detectLanguage(front.slice(0, 6).map((l) => l.line).join(' '));
  if (language) add('language', language, C.CONFIDENCE.inferred, 'text:stopwords', 'inferred');

  const type = detectDocumentType(front.slice(0, 8).map((l) => l.line).join(' ') || joined);
  if (type) add('docType', type, C.CONFIDENCE.inferred, 'text:heuristic', 'inferred');

  const sampled = (pages || []).filter((p) => p && p.charCount != null);
  const ocrPages = sampled.filter((p) => Number(p.charCount) < NEAR_ZERO_CHARS).map((p) => Number(p.page));
  const needsOcr = sampled.length > 0 && ocrPages.length / sampled.length >= 0.4;
  add('needsOcr', needsOcr, C.CONFIDENCE.inferred, 'text:charCount', 'inferred');
  if (needsOcr) add('ocrPages', ocrPages, C.CONFIDENCE.inferred, 'text:charCount', 'inferred');

  return { observations: out, toc, abstract, needsOcr, ocrPages, sampledPages: sampled.length };
}

function normalizeLookupResult(result) {
  if (!result || typeof result !== 'object') return { observations: [], reason: 'empty lookup result', source: 'api:crossref' };
  const data = result.ok === true && result.data ? result.data : result;
  const source = Object.keys(C.RELIABILITY).find((k) => k.startsWith('api:') && k.replace('api:', '') === String(data.source || '').replace(/^api:/, ''))
    || (data.doi ? 'api:doi' : 'api:crossref');
  const reliability = C.RELIABILITY[source] || C.RELIABILITY['api:crossref'];
  const out = [];
  const add = (field, value) => {
    if (value == null || value === '') return;
    out.push({ field, value: plain(value), source, reliability, confidence: C.CONFIDENCE.api, location: 'external:lookup' });
  };
  add('title', data.title);
  add('subtitle', data.subtitle);
  add('author', data.author || (Array.isArray(data.authors) ? data.authors[0] : data.authors));
  if (Array.isArray(data.authors) && data.authors.length > 1) add('contributors', data.authors.slice(1));
  add('publisher', data.publisher);
  add('publicationDate', data.publicationDate || data.year || data.published);
  add('isbn', data.isbn);
  add('doi', data.doi);
  add('arxivId', data.arxivId);
  add('language', data.language);
  add('subject', data.subject || (Array.isArray(data.subjects) ? data.subjects[0] : data.subjects));
  add('abstract', data.abstract || data.description);
  add('pageCount', data.pageCount);
  return { observations: out, reason: null, source };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

function createScannerService({ store, jobs, text, events = () => {}, services = {} } = {}) {
  if (!store) throw new Error('scanner needs store');
  if (!jobs) throw new Error('scanner needs jobs');
  if (!text) throw new Error('scanner needs text');

  function emit(name, payload) {
    try { events(name, plain(payload) || {}); } catch (_) { /* events are best-effort */ }
  }

  function metaService() {
    const s = services.metadata || (services.services && services.services.metadata) || null;
    return s && typeof s === 'object' ? s : null;
  }

  function getGemini() {
    try {
      if (services && typeof services.get === 'function' && services.get('gemini')) return services.get('gemini');
      if (services && services.gemini) return services.gemini;
      return require('./gemini');
    } catch (_) { return null; }
  }

  async function enrichScanWithGemini(id, fp, observations, pages, strategies) {
    const gem = getGemini();
    if (!gem || typeof gem.getGeminiStatus !== 'function') return;
    try {
      const status = await gem.getGeminiStatus();
      if (!status || !status.configured || !status.enabled) return;
      const gemKey = C.stableId('gemini:scan-enrich', String(id), String((fp && fp.sha256) || ''));
      let res = store.readCache(gemKey);
      if (!res || !res.ok) {
        const sample = (Array.isArray(pages) ? pages : []).slice(0, 10).map((p) => p.text || '').join('\n').slice(0, 12000);
        const bookSummary = {
          id,
          title: fieldsValue(observations, 'title') || undefined,
          author: fieldsValue(observations, 'author') || undefined,
          subject: fieldsValue(observations, 'subject') || undefined
        };
        res = await gem.profileBook(bookSummary, sample);
        if (res && res.ok) store.touchCache(gemKey, res, 7 * 24 * 3600 * 1000);
      }
      if (res && res.ok && res.profile) {
        const p = res.profile;
        if (Array.isArray(p.themes) && p.themes.length) {
          observed(observations, 'subject', p.themes.slice(0, 3).join(', '), 'inferred', 0.78, 'gemini:profile');
        }
        if (p.docType) observed(observations, 'docType', p.docType, 'inferred', 0.78, 'gemini:profile');
        if (p.summary) observed(observations, 'abstract', p.summary, 'inferred', 0.78, 'gemini:profile');
        strategies.push('gemini');
      }
    } catch (_) { /* Gemini enrichment is best-effort */ }
  }

  // bookId -> filePath. Integration may inject the Flipbook books store as
  // services.books; fall back to a read-only SELECT on the existing `books`
  // table. Never writes a books row.
  function resolveBook(bookId, opts = {}) {
    const id = Number(bookId);
    if (opts.filePath) return { id, filePath: String(opts.filePath), row: {}, title: opts.title || null, author: opts.author || null };
    const candidates = [services.books, services.store, services.appStore];
    for (const svc of candidates) {
      if (!svc || typeof svc.getBook !== 'function') continue;
      try {
        const row = svc.getBook(id);
        if (row && (row.path || row.file_path || row.filePath)) {
          return {
            id, row, filePath: String(row.path || row.file_path || row.filePath),
            title: row.title || null, author: row.author || null
          };
        }
      } catch (_) { /* try next resolver */ }
    }
    try {
      const row = store.db.prepare('SELECT * FROM books WHERE id = ?').get(id);
      if (row && (row.path || row.file_path)) {
        return { id, row, filePath: String(row.path || row.file_path), title: row.title || null, author: row.author || null };
      }
    } catch (_) { /* no books table in this database */ }
    // Last resort: a path previously recorded in the document itself.
    try {
      const doc = store.getDocument(id);
      const p = doc && doc.metadata && doc.metadata.filePath;
      if (p) return { id, filePath: String(p), row: {}, title: doc.metadata.title || null, author: doc.metadata.author || null };
    } catch (_) { /* ignore */ }
    return { id, filePath: null, row: {}, title: null, author: null };
  }

  function observed(collector, field, value, source, confidence, location, explanation) {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) return;
    const reliability = C.RELIABILITY[source] != null ? C.RELIABILITY[source] : 0.5;
    const conf = C.clamp01(confidence);
    const item = { field, value: plain(value), source, reliability, confidence: conf, observedAt: C.nowIso(), location: location || null, explanation: explanation || null };
    collector.push(item);
    return item;
  }

  function persistObservations(doc, observations) {
    for (const o of observations) {
      try {
        store.addSource({
          documentId: doc.id, field: o.field, value: Array.isArray(o.value) ? JSON.stringify(o.value) : text(o.value),
          source: o.source, reliability: o.reliability, confidence: o.confidence, observedAt: o.observedAt
        });
        if (o.source !== 'user') {
          store.addEvidence({
            entityType: 'scan', entityId: String(doc.id),
            quote: text(o.value, 600), sourceLocation: o.location || o.source,
            explanation: `[${o.field}] ${o.explanation || `candidate from ${o.source}`}`,
            confidence: o.confidence
          });
        }
      } catch (_) { /* provenance must never abort a scan */ }
    }
  }

  function overallConfidence(fields) {
    const scores = Object.values(fields.details || {}).map((d) => d.confidence).filter((n) => Number.isFinite(n));
    if (!scores.length) return 0;
    return C.clamp01(scores.reduce((a, b) => a + b, 0) / scores.length);
  }

  function finalize(bookId, doc, observations, extra = {}) {
    const fields = reconcileFields(observations);
    const conflicts = detectConflicts(observations);
    const overrides = doc.userOverrides || {};
    const metadata = { ...fields, ...overrides };
    if (extra.needsOcr != null) metadata.needsOcr = extra.needsOcr;
    if (extra.ocrPages) metadata.ocrPages = extra.ocrPages;
    if (extra.tableOfContents) metadata.tableOfContents = extra.tableOfContents;
    if (extra.abstract) metadata.abstract = extra.abstract;
    if (extra.reasons && extra.reasons.length) metadata.scanNotes = extra.reasons.slice(0, 12);
    if (extra.strategies) metadata.scanStrategies = extra.strategies;
    metadata.pdfPath = extra.filePath || metadata.pdfPath || null;
    const confidence = overallConfidence(fields);
    store.setMetadata(bookId, metadata);
    store.upsertDocument({
      bookId, fingerprint: extra.fingerprint || null,
      docType: fields.docType || overrides.docType || 'unknown',
      language: fields.language || overrides.language || null,
      scanStatus: extra.status || 'done', scanConfidence: confidence, scannedAt: C.nowIso()
    });
    emit(C.EVENTS.SCAN, { phase: extra.status === 'partial' ? 'partial' : 'done', bookId, confidence, conflicts: conflicts.length });
    emit('scan:reconciled', { bookId, fields: plain(fields), conflicts: plain(conflicts), confidence });
    for (const conflict of conflicts) emit('scan:conflict', { bookId, field: conflict.field, values: plain(conflict.values) });
    return { bookId, status: extra.status || 'done', metadata: plain(metadata), confidence, conflicts: plain(conflicts), fields: plain(fields) };
  }

  async function networkLookup(query, timeoutMs) {
    const svc = metaService();
    if (!svc || typeof svc.lookup !== 'function') return { observations: [], reason: 'no lookup adapter registered' };
    let timer = null;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => svc.lookup(query)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('lookup timed out')), timeoutMs); })
      ]);
      return normalizeLookupResult(result);
    } catch (err) {
      return { observations: [], reason: text(err && err.message ? err.message : err, 200) || 'lookup failed' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function runScan(ctx) {
    const payload = ctx.payload || {};
    const opts = payload.options || payload.opts || {};
    const id = Number(ctx.documentId || payload.bookId);
    const reasons = [];
    const strategies = [];
    const observations = [];
    emit('scan:start', { jobId: ctx.jobId, bookId: id });

    let doc = store.upsertDocument({ bookId: id, scanStatus: 'scanning', scanConfidence: 0 });
    const book = resolveBook(id, opts);
    if (!book.filePath) {
      reasons.push('NO_FILE');
      const result = finalize(id, doc, observations, { status: 'partial', reasons, strategies, filePath: null });
      emit('scan:partial', { jobId: ctx.jobId, bookId: id, reason: 'NO_FILE' });
      return { ...result, reason: 'NO_FILE' };
    }
    strategies.push('filename');

    let fp = null;
    try { fp = await text.fingerprint(book.filePath); }
    catch (err) { reasons.push(`fingerprint: ${text(err && err.message ? err.message : err, 120)}`); }

    const cacheKey = C.stableId('scan-fingerprint', id);
    if (fp && !opts.force && store.readCache(cacheKey) === fp.sha256 && doc.scan_status === 'done') {
      emit('scan:skipped', { jobId: ctx.jobId, bookId: id, reason: 'unchanged fingerprint' });
      return { bookId: id, status: 'skipped', reason: 'unchanged fingerprint', fingerprint: fp.sha256 };
    }
    if (ctx.shouldCancel()) return finalize(id, doc, observations, { status: 'cancelled', reasons, strategies, fingerprint: fp && fp.sha256 });

    ctx.progress(0, 10, 'Reading embedded metadata');
    // Strategy 1 — embedded PDF metadata.
    let meta = null;
    try {
      meta = await text.metadata(book.filePath);
      if (meta && !meta.reason) {
        strategies.push('embedded');
        observations.push(...parseEmbedded(meta));
      } else if (meta && meta.reason) reasons.push(`embedded: ${text(meta.reason, 160)}`);
    } catch (err) { reasons.push(`embedded: ${text(err && err.message ? err.message : err, 160)}`); }
    const svc = metaService();
    if (svc && typeof svc.embedded === 'function' && (!observations.length || opts.useMetadataAdapter)) {
      try {
        const rich = await svc.embedded(book.filePath);
        const extra = parseEmbedded(normalizeLookupResult(rich).observations.length ? rich : { raw: rich });
        for (const o of extra) if (!observations.some((x) => x.field === o.field && normKey(x.value) === normKey(o.value))) observations.push(o);
        strategies.push('metadata-adapter');
      } catch (_) { /* adapter is optional */ }
    }

    // Strategy 2 — filename / folder evidence.
    const fn = svc && typeof svc.parseFilename === 'function' ? svc.parseFilename : parseFilename;
    let nameData;
    try { nameData = fn(path.basename(book.filePath)) || {}; }
    catch (_) { nameData = parseFilename(path.basename(book.filePath)); }
    if (nameData && nameData.ok === true) nameData = nameData.data || {};
    for (const [field, value] of Object.entries(nameData)) {
      if (!SCAN_FIELDS.includes(field)) continue;
      observed(observations, field, value, 'filename', C.CONFIDENCE.extract, 'filename');
    }
    // Library rows carry human-entered title/author: record as weak evidence,
    // never as an overwrite of user overrides.
    if (book.row && book.row.title) observed(observations, 'title', book.row.title, 'filename', C.CONFIDENCE.inferred, 'books.title');
    if (book.row && book.row.author) observed(observations, 'author', book.row.author, 'filename', C.CONFIDENCE.inferred, 'books.author');
    if (book.row && (book.row.subject || book.row.genre)) {
      observed(observations, 'subject', book.row.subject || book.row.genre, 'filename', C.CONFIDENCE.inferred, 'books.subject');
    }
    const folder = path.basename(path.dirname(path.resolve(book.filePath)));
    if (folder && !/^(books|library|downloads|documents|tmp|temp|library|new)$/i.test(folder) && folder.length >= 3 && !/^\d+$/.test(folder)) {
      observed(observations, 'subject', folder, 'folder', C.CONFIDENCE.low, 'folder');
    }

    // Strategy 3 — full-text signals (first + last pages, chunked).
    const pageCount = Math.max(0, Number(meta && meta.pageCount) || Number(book.row && book.row.page_count) || 0);
    const firstCount = Math.max(1, Math.min(pageCount || DEFAULT_FIRST_PAGES, Number(opts.firstPages) || DEFAULT_FIRST_PAGES));
    const lastCount = Number(opts.lastPages) != null ? Number(opts.lastPages) : DEFAULT_LAST_PAGES;
    const ranges = [];
    if (pageCount > 0) {
      ranges.push([1, firstCount]);
      const lastStart = Math.max(firstCount + 1, pageCount - Math.max(0, lastCount) + 1);
      if (lastStart <= pageCount) ranges.push([lastStart, pageCount]);
    } else ranges.push([1, firstCount]);
    const planned = ranges.reduce((n, [a, b]) => n + (b - a + 1), 0);
    const pages = [];
    let done = 0;
    for (const [from, to] of ranges) {
      if (ctx.shouldCancel()) return finalize(id, doc, observations, { status: 'cancelled', reasons, strategies, fingerprint: fp && fp.sha256 });
      const step = 6;
      for (let start = from; start <= to; start += step) {
        const end = Math.min(to, start + step - 1);
        const batch = await text.pages(book.filePath, {
          from: start, to: end,
          onProgress: () => {},
          shouldCancel: () => ctx.shouldCancel()
        });
        pages.push(...(Array.isArray(batch) ? batch : []));
        done += end - start + 1;
        ctx.progress(Math.min(done, planned), planned, `Reading pages ${start}-${end}`);
      }
    }
    strategies.push('full-text');
    if (pageCount > 0) observed(observations, 'pageCount', pageCount, 'embedded', C.CONFIDENCE.embedded, 'pdf.numPages');
    const chunks = typeof text.chunkPages === 'function' ? text.chunkPages(pages, { maxChars: 1200 }) : [];
    const signals = textObservations(pages, chunks);
    observations.push(...signals.observations);

    // Strategy 4 — OCR-needed flag. No OCR is performed and no text invented.
    if (signals.needsOcr) {
      strategies.push('ocr-needed');
      store.addEvidence({
        entityType: 'scan', entityId: String(doc.id),
        quote: `near-zero text on ${signals.ocrPages.length}/${signals.sampledPages} sampled pages`,
        sourceLocation: 'text:charCount',
        explanation: `[needsOcr] No usable text layer; OCR not run — no page content was fabricated.`,
        confidence: C.CONFIDENCE.inferred
      });
      emit('scan:ocr-needed', { bookId: id, jobId: ctx.jobId, pages: plain(signals.ocrPages) });
    }

    // Strategy 5 — opt-in, time-limited external lookup.
    const allowNetwork = opts.allowNetwork === true;
    const settingsPermit = store.getSetting('privacy.localOnly', true) === false
      || store.getSetting('bookintel.networkLookups', false) === true;
    if (allowNetwork && settingsPermit) {
      const query = {
        doi: fieldsValue(observations, 'doi'), isbn: fieldsValue(observations, 'isbn'),
        title: fieldsValue(observations, 'title'), author: fieldsValue(observations, 'author')
      };
      if (query.doi || query.isbn || query.title) {
        ctx.progress(planned, planned + 1, 'External metadata lookup');
        const looked = await networkLookup(query, Math.max(250, Number(opts.lookupTimeoutMs) || DEFAULT_NETWORK_TIMEOUT_MS));
        if (looked.reason) reasons.push(`lookup: ${looked.reason}`);
        if (looked.observations.length) {
          strategies.push('external-lookup');
          observations.push(...looked.observations);
        }
      }
    }

    if (ctx.shouldCancel()) return finalize(id, doc, observations, { status: 'cancelled', reasons, strategies, fingerprint: fp && fp.sha256 });
    if (opts.useGemini !== false) {
      await enrichScanWithGemini(id, fp, observations, pages, strategies);
    }
    persistObservations(doc, observations);
    if (fp) { try { store.touchCache(cacheKey, fp.sha256, 0); } catch (_) {} }
    const result = finalize(id, doc, observations, {
      fingerprint: fp && fp.sha256, reasons, strategies, filePath: book.filePath,
      needsOcr: signals.needsOcr, ocrPages: signals.ocrPages,
      tableOfContents: signals.toc, abstract: signals.abstract
    });
    emit('scan:done', { jobId: ctx.jobId, bookId: id, confidence: result.confidence, fields: plain(result.fields) });
    return result;
  }

  function fieldsValue(observations, field) {
    const found = reconcileFields(observations.filter((o) => o.field === field));
    return found[field] != null ? text(found[field], 300) : null;
  }

  // Register once per factory; re-registration simply replaces the handler.
  jobs.register('scan', async (ctx) => {
    try {
      return await runScan(ctx);
    } catch (err) {
      // Corrupt PDFs and adapter failures become partial results, never throws.
      const payload = ctx.payload || {};
      const id = Number(ctx.documentId || payload.bookId);
      const reason = text(err && err.message ? err.message : err, 300) || 'scan failed';
      try {
        const doc = store.upsertDocument({ bookId: id, scanStatus: 'partial' });
        store.addEvidence({
          entityType: 'scan', entityId: String(doc.id), quote: reason,
          sourceLocation: 'scan:handler', explanation: '[scan] handler error; partial result retained', confidence: 0
        });
        emit('scan:partial', { jobId: ctx.jobId, bookId: id, reason });
        return { bookId: id, status: 'partial', reason, metadata: {}, confidence: 0, conflicts: [] };
      } catch (_) {
        return { bookId: id, status: 'partial', reason, metadata: {}, confidence: 0, conflicts: [] };
      }
    }
  });

  async function scan(bookId, opts = {}) {
    const id = Number(bookId);
    if (!Number.isFinite(id) || id <= 0) return { jobId: null, bookId: id, error: C.codes.INVALID_INPUT };
    const options = plain(opts) || {};
    const key = options.idempotencyKey
      || C.stableId('scan', id, options.force ? `force:${Date.now()}:${Math.random()}` : 'auto');
    try {
      const job = await jobs.enqueue('scan', {
        documentId: id,
        payload: { bookId: id, options },
        idempotencyKey: String(key)
      });
      emit('scan:queued', { bookId: id, jobId: job.id });
      return { jobId: job.id, bookId: id, status: job.status, deduped: job.status === 'done' };
    } catch (err) {
      const reason = text(err && err.message ? err.message : err, 200);
      emit('scan:error', { bookId: id, reason });
      return { jobId: null, bookId: id, error: C.codes.JOB_FAILED, reason };
    }
  }

  async function scanBatch(bookIds, opts = {}) {
    const ids = (Array.isArray(bookIds) ? bookIds : []).map(Number)
      .filter((id) => Number.isFinite(id) && id > 0);
    const unique = [...new Set(ids)].slice(0, MAX_BATCH);
    const queued = [];
    const failed = [];
    emit('scan:batch', { phase: 'start', total: unique.length, done: 0 });
    for (let i = 0; i < unique.length; i += 1) {
      const res = await scan(unique[i], opts);
      if (res.jobId) queued.push({ bookId: unique[i], jobId: res.jobId, deduped: !!res.deduped });
      else failed.push({ bookId: unique[i], error: res.error || C.codes.INTERNAL });
      if (i % 10 === 0 || i === unique.length - 1) {
        emit('scan:batch', { phase: 'progress', total: unique.length, done: i + 1 });
      }
    }
    emit('scan:batch', { phase: 'done', total: unique.length, done: unique.length });
    return { jobIds: queued.map((q) => q.jobId), jobs: queued, count: queued.length, total: unique.length, failed };
  }

  function status(jobId) {
    const job = jobs.get(jobId);
    return job ? plain(job) : null;
  }

  function get(bookId) {
    const doc = store.getDocument(bookId);
    if (!doc) return null;
    const sources = store.getSources(doc.id);
    const conflicts = detectConflicts(sources.map((row) => ({
      field: row.field, value: row.value, source: row.source,
      reliability: row.reliability, confidence: row.confidence, observedAt: row.observed_at
    })));
    return {
      bookId: Number(bookId), id: doc.id, documentId: doc.id,
      status: doc.scan_status, scanStatus: doc.scan_status,
      confidence: doc.scan_confidence, fingerprint: doc.fingerprint,
      scannedAt: doc.scanned_at, updatedAt: doc.updated_at, version: doc.version,
      metadata: plain(doc.metadata) || {}, originalMetadata: plain(doc.originalMetadata) || {},
      userOverrides: plain(doc.userOverrides) || {},
      sourceCount: sources.length, conflicts: plain(conflicts)
    };
  }

  function correct(bookId, patch) {
    const doc = store.getDocument(bookId);
    if (!doc) return null;
    const clean = plain(patch);
    if (!clean || typeof clean !== 'object' || Array.isArray(clean)) return get(bookId);
    const allowed = {};
    for (const [field, value] of Object.entries(clean)) {
      if (value === null || value === undefined) continue;
      allowed[field] = value;
    }
    if (!Object.keys(allowed).length) return get(bookId);
    const updated = store.correctMetadata(bookId, allowed);
    if (!updated) return null;
    for (const [field, value] of Object.entries(allowed)) {
      try {
        store.addSource({
          documentId: doc.id, field, value: Array.isArray(value) ? JSON.stringify(value) : text(value),
          source: 'user', reliability: C.RELIABILITY.user, confidence: C.CONFIDENCE.user, observedAt: C.nowIso()
        });
        store.addEvidence({
          entityType: 'scan', entityId: String(doc.id), quote: text(value, 600),
          sourceLocation: 'user:correction', explanation: `[${field}] user correction; preserved as highest-authority source`,
          confidence: 1
        });
      } catch (_) { /* correction itself is already stored */ }
    }
    emit('scan:corrected', { bookId: Number(bookId), fields: Object.keys(allowed) });
    emit(C.EVENTS.CHANGED, { bookId: Number(bookId), origin: 'scanner.correct' });
    return get(bookId);
  }

  function history(bookId) {
    const doc = store.getDocument(bookId);
    if (!doc) return [];
    const evidence = store.getEvidence('scan', String(doc.id)) || [];
    const sources = (store.getSources(doc.id) || []).map((row) => ({
      id: row.id, documentId: row.document_id, field: row.field,
      value: (() => { try { const v = JSON.parse(row.value); return v && typeof v === 'object' ? v : row.value; } catch (_) { return row.value; } })(),
      source: row.source, reliability: row.reliability, confidence: row.confidence,
      observedAt: row.observed_at,
      evidence: evidence.filter((e) => e.explanation && e.explanation.startsWith(`[${row.field}]`))
        .map((e) => ({ quote: e.quote, sourceLocation: e.source_location, explanation: e.explanation, confidence: e.confidence }))
    }));
    const entries = plain(sources) || [];
    Object.defineProperties(entries, {
      sources: { value: entries, enumerable: false },
      evidence: { value: plain(evidence) || [], enumerable: false },
      userOverrides: { value: plain(doc.userOverrides) || {}, enumerable: false },
      bookId: { value: Number(bookId), enumerable: false }
    });
    return entries;
  }

  function reconcile(bookId) {
    const doc = store.getDocument(bookId);
    if (!doc) return null;
    const observations = (store.getSources(doc.id) || []).map((row) => ({
      field: row.field, value: (() => {
        try { const v = JSON.parse(row.value); return v && typeof v === 'object' ? v : row.value; }
        catch (_) { return row.value; }
      })(), source: row.source, reliability: row.reliability,
      confidence: row.confidence, observedAt: row.observed_at
    }));
    const fields = reconcileFields(observations);
    const conflicts = detectConflicts(observations);
    const merged = { ...fields, ...(doc.userOverrides || {}) };
    const confidence = overallConfidence(fields);
    store.setMetadata(Number(bookId), merged);
    store.upsertDocument({ bookId: Number(bookId), scanConfidence: confidence });
    emit('scan:reconciled', { bookId: Number(bookId), conflicts: plain(conflicts), confidence });
    emit(C.EVENTS.CHANGED, { bookId: Number(bookId), origin: 'scanner.reconcile' });
    return { bookId: Number(bookId), documentId: doc.id, fields: plain(merged), conflicts: plain(conflicts), confidence };
  }

  return { name: 'scanner', scan, scanBatch, get, status, correct, history, reconcile };
}

module.exports = {
  createScannerService,
  reconcileFields,
  detectConflicts,
  parseFilename,
  extractIdentifiers
};
