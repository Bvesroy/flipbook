'use strict';

/* ============================================================================
   Feature 32 — Edition, Translation & Volume Relationship Manager.

   Two layers:

     1. Pure functions (fingerprintWork, titleSimilarity, isSimilarTitle,
        compareForRelation, inferFromMetadata). They accept plain metadata
        objects — no database, no I/O, no side effects — and are the unit-test
        surface. They are deliberately conservative: a title match is never a
        relation on its own. At least two independent signals, one of which is
        an author / identifier / edition / volume / series / translation signal,
        are required before a relation is proposed.

     2. createRelationsService({ store, ... }) persists proposals to
        bi_relations, records each signal via store.addEvidence, and exposes the
        list / chronology / groups / set / confirm / reject operations. Nothing
        here merges documents and nothing here auto-confirms a relation: only
        an explicit confirm() call promotes status to 'confirmed'.

   All writes are additive (CREATE TABLE IF NOT EXISTS / INSERT ... ON CONFLICT
   DO UPDATE). Existing Flipbook rows and tables are never modified.
   ========================================================================== */

const C = require('./contracts');

const RELATION_TYPES = Object.freeze(
  (C.KINDS && Array.isArray(C.KINDS.relations) && C.KINDS.relations.length)
    ? C.KINDS.relations
    : ['edition', 'translation', 'volume', 'companion', 'solution-manual', 'same-work']
);
const STATUSES = Object.freeze(['inferred', 'confirmed', 'rejected']);
const STRONG_STATUSES = Object.freeze(['confirmed', 'rejected']);

const STOPWORDS = new Set(`the a an of and or to in for with on by at as is are was were this that these those
  from into over under about its their our your his her not but if then than also de del la el los las y o
  un una ein der die das und ou et le les the volume vol edition ed part book tome band series new`.split(/\s+/));

const LANG_NAMES = Object.freeze({
  english: 'en', englishlanguage: 'en', español: 'es', espanol: 'es', spanish: 'es',
  français: 'fr', francais: 'fr', french: 'fr', deutsch: 'de', german: 'de',
  italiano: 'it', italian: 'it', português: 'pt', portugues: 'pt', portuguese: 'pt',
  nederlands: 'nl', dutch: 'nl', русский: 'ru', russian: 'ru', 中文: 'zh', chinese: 'zh',
  japanese: 'ja', 日本語: 'ja', 한국어: 'ko', korean: 'ko', arabic: 'ar', عربي: 'ar',
  hindi: 'hi', latin: 'la', greek: 'el', Greek: 'el', swedish: 'sv', Swedish: 'sv',
  danish: 'da', Danish: 'da', norwegian: 'no', Norwegian: 'no', finnish: 'fi', Finnish: 'fi',
  polish: 'pl', Polish: 'pl', turkish: 'tr', Turkish: 'tr', hebrew: 'he', Hebrew: 'he'
});
const LANG3 = Object.freeze({
  eng: 'en', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it',
  por: 'pt', nld: 'nl', dut: 'nl', rus: 'ru', zho: 'zh', chi: 'zh', jpn: 'ja',
  kor: 'ko', ara: 'ar', hin: 'hi', lat: 'la', ell: 'el', gre: 'el', swe: 'sv',
  dan: 'da', nor: 'no', fin: 'fi', pol: 'pl', tur: 'tr', heb: 'he'
});

const EDITION_PATTERNS = Object.freeze([
  /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:ed|edn|edition|edici[oó]n|[ée]dition|auflage|edizione)\b/i,
  /\b(?:ed|edn|edition|edici[oó]n|[ée]dition|auflage|edizione)\s*(?:no\.?\s*)?(\d{1,2})\b/i,
  /\b(\d{1,2})\s*e\b/i
]);
const VOLUME_PATTERNS = Object.freeze([
  /\b(?:vol|volume|volumen|tome|tom|band|bd|part|parte|book|buch)\.?\s*(\d{1,3})\b/i,
  /\b(\d{1,3})\s*(?:vol|volume|part|book)\b/i,
  /\b(?:vol|volume|part)\.?\s*([ivxlcdm]{1,5})\b/i
]);

/* ------------------------------------------------------------------ utils -- */

function str(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function num(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = str(v).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function stripDiacritics(v) {
  return str(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function norm(v) {
  return stripDiacritics(str(v))
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    if (obj[key] != null && obj[key] !== '') return obj[key];
  }
  return null;
}

function listify(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.items)) return v.items;
    if (Array.isArray(v.values)) return v.values;
    return Object.keys(v).map((k) => v[k]);
  }
  return str(v).split(/\s*(?:;|\band\b|&)\s*/i).filter(Boolean);
}

function tokens(s) {
  return norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

function firstInt(text, patterns) {
  const s = norm(text);
  if (!s) return null;
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const v = m[1];
      const n = /^[ivxlcdm]+$/.test(v)
        ? romanToInt(v)
        : parseInt(v, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

function romanToInt(v) {
  const table = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  const s = norm(v);
  let total = 0;
  for (let i = 0; i < s.length; i += 1) {
    const cur = table[s[i]] || 0;
    const next = table[s[i + 1]] || 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

function ordinalWord(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n || '');
  const mod100 = v % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${v}th`;
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[v % 10] || 'th';
  return `${v}${suffix}`;
}

/* --------------------------------------------------------- field extractors */

/** Canonical normalized work title: edition, volume, series qualifiers removed. */
function workTitle(title) {
  let t = norm(title)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:vol|volume|volumen|tome|tom|band|bd|part|parte|book|buch)\.?\s*(?:\d{1,3}|[ivxlcdm]{1,5})\b/gi, ' ')
    .replace(/\b\d{1,3}\s*(?:vol|volume|part|book)\b/gi, ' ')
    .replace(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:ed|edn|edition|edici[oó]n|[ée]dition|auflage|edizione)\b/gi, ' ')
    .replace(/\b(?:ed|edn|edition|edici[oó]n|[ée]dition|auflage|edizione)\s*(?:no\.?\s*)?\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}\s*e\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

function authorSet(meta) {
  const out = new Set();
  if (!meta || typeof meta !== 'object') return out;
  const values = [];
  for (const key of ['authors', 'author', 'creator', 'contributors', 'authorList']) {
    if (meta[key] != null && meta[key] !== '') values.push(meta[key]);
  }
  const visit = (value) => {
    for (const part of listify(value)) {
      const s = norm(part);
      if (!s || /^\d+$/.test(s)) continue;
      const comma = s.split(',').map((x) => x.trim()).filter(Boolean);
      if (comma.length === 2) {
        out.add(comma.slice().sort().join(' '));
      } else if (comma.length > 2) {
        for (const name of comma) if (name) out.add(name);
      } else if (s) {
        // Single-letter keys are allowed: short placeholders and initials are
        // legitimate author evidence when both documents carry the same one.
        out.add(s.split(/\s+/).sort().join(' '));
      }
    }
  };
  values.forEach(visit);
  return out;
}

function authorLabels(meta) {
  const out = [];
  if (!meta || typeof meta !== 'object') return out;
  for (const key of ['authors', 'author', 'creator']) {
    const v = meta[key];
    if (v == null || v === '') continue;
    for (const part of listify(v)) {
      const s = norm(part);
      if (s && !out.includes(s)) out.push(s);
    }
  }
  return out.slice(0, 8);
}

function extractYear(meta) {
  const raw = pick(meta, [
    'year', 'publicationYear', 'publishYear', 'publishedYear', 'pubYear',
    'date', 'issued', 'publicationDate', 'publishedAt', 'pubDate', 'created'
  ]);
  const s = str(raw);
  const m = s.match(/(?:1[5-9]\d{2}|20\d{2}|21\d{2})/);
  return m ? Number(m[0]) : null;
}

function publicationDate(meta) {
  const raw = pick(meta, ['publicationDate', 'publishedAt', 'pubDate', 'date', 'issued']);
  const s = str(raw);
  const iso = s.match(/((?:1[5-9]\d{2}|20\d{2}|21\d{2})-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const year = extractYear(meta);
  return year ? `${year}-01-01` : null;
}

function normalizeLang(v) {
  const s = stripDiacritics(str(v)).toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return null;
  if (LANG3[s]) return LANG3[s];
  if (LANG_NAMES[s]) return LANG_NAMES[s];
  if (s.length === 2 || s.length === 3) return s;
  return s.slice(0, 2);
}

function extractLang(meta) {
  const raw = pick(meta, ['language', 'lang', 'languageCode', 'langCode', 'locale']);
  if (raw && typeof raw === 'object') {
    return normalizeLang(pick(raw, ['code', 'iso', 'value', 'name']) || raw.name);
  }
  return normalizeLang(raw);
}

function normalizePublisher(v) {
  return norm(v)
    .replace(/\b(inc|ltd|llc|gmbh|s\.a|corp|corporation|co|publishing|publisher|press|verlag|editorial)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPublisher(meta) {
  const raw = pick(meta, ['publisher', 'publishers', 'imprint', 'publishedBy']);
  if (Array.isArray(raw)) return normalizePublisher(raw[0]);
  return normalizePublisher(raw);
}

function extractIsbns(meta) {
  const out = new Set();
  const push = (v) => {
    if (v == null) return;
    if (typeof v === 'object') {
      const value = pick(v, ['value', 'id', 'identifier', 'isbn']);
      const kind = norm(pick(v, ['type', 'scheme', 'kind']));
      if (value && (!kind || /isbn|e?isbn|(?:^|\W)isbn/.test(kind))) push(value);
      return;
    }
    const s = str(v).replace(/[^0-9Xx]/g, '').toUpperCase();
    if (s.length === 10 || s.length === 13) out.add(s);
  };
  for (const key of ['isbn', 'isbn10', 'isbn13', 'isbn_10', 'isbn_13', 'eisbn', 'identifiers', 'ids']) {
    const raw = meta && meta[key];
    if (Array.isArray(raw)) raw.forEach(push);
    else push(raw);
  }
  return Array.from(out);
}

function isbn10To13(isbn10) {
  const digits = str(isbn10).replace(/[^0-9]/g, '').slice(0, 9);
  if (digits.length !== 9) return null;
  const full = `978${digits}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) sum += Number(full[i]) * (i % 2 ? 3 : 1);
  const check = (10 - (sum % 10)) % 10;
  return `${full}${check}`;
}

function isbnForms(isbns) {
  const out = new Set(isbns);
  for (const isbn of isbns) {
    if (isbn.length === 10) {
      const converted = isbn10To13(isbn);
      if (converted) out.add(converted);
    } else if (isbn.length === 13 && /^978\d{9}/.test(isbn)) {
      out.add(`97${isbn[2]}${isbn.slice(3, 12)}${isbnCheck10(isbn.slice(3, 12))}`);
    }
  }
  return Array.from(out);
}

function isbnCheck10(digits9) {
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(digits9[i]) * (10 - i);
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? 'X' : String(check);
}

function isbnSimilarity(aList, bList) {
  const a = isbnForms(aList);
  const b = isbnForms(bList);
  let best = 0;
  for (const x of a) {
    for (const y of b) {
      if (x === y) return 1;
      const min = Math.min(x.length, y.length);
      let prefix = 0;
      while (prefix < min && x[prefix] === y[prefix]) prefix += 1;
      if (prefix >= 9) best = Math.max(best, Math.min(0.85, 0.55 + (prefix - 9) * 0.06));
    }
  }
  return best;
}

function extractPages(meta) {
  const raw = pick(meta, ['pageCount', 'pages', 'numPages', 'page_count', 'totalPages', 'length']);
  if (Array.isArray(raw)) return raw.length || null;
  if (raw && typeof raw === 'object' && Array.isArray(raw.pages)) return raw.pages.length || null;
  const n = num(raw);
  return n != null && n > 0 && n < 100000 ? n : null;
}

function extractMarkers(meta) {
  const title = [pick(meta, ['title', 'name', 'bookTitle']), pick(meta, ['subtitle', 'subTitle'])]
    .filter(Boolean).join(' ');
  const explicitEdition = pick(meta, ['edition', 'editionNumber', 'ed', 'edition_no']);
  const explicitVolume = pick(meta, ['volume', 'volumeNumber', 'vol', 'part', 'partNumber', 'bookNumber']);
  const series = pick(meta, ['series', 'seriesTitle', 'seriesName']);
  const translator = pick(meta, ['translator', 'translatedBy', 'translated_by']);
  const originalTitle = pick(meta, ['originalTitle', 'original_title', 'original', 'titleOriginal']);
  const hint = norm([
    title,
    pick(meta, ['description', 'notes', 'subject', 'category']),
    series, translator, originalTitle
  ].filter(Boolean).join(' '));
  return {
    edition: num(explicitEdition) != null ? num(explicitEdition) : firstInt(title, EDITION_PATTERNS),
    volume: num(explicitVolume) != null ? num(explicitVolume) : firstInt(title, VOLUME_PATTERNS),
    series: series ? norm(series) : null,
    translator: translator ? norm(translator) : null,
    originalTitle: originalTitle ? norm(originalTitle) : null,
    companion: /companion|study guide|workbook|exercise(?:s)?|practice problems|review book/.test(hint),
    solution: /solutions? manual|instructor'?s? solutions?|answer key|solutions? (?:to|for|of)|answer book/.test(hint),
    translationHint: /translated by|translat(?:ion|ed)|\btrans\.|traducid|traduzione|übersetzt/.test(hint)
      || !!(translator || originalTitle)
  };
}

function pathTokens(meta) {
  const raw = [
    pick(meta, ['filename', 'fileName', 'file', 'path', 'filePath', 'sourcePath', 'source']),
    pick(meta, ['folder', 'folderName', 'directory', 'parentFolder'])
  ].filter(Boolean).join(' ');
  return tokens(raw).slice(0, 24);
}

/* -------------------------------------------------------------- public pure */

/**
 * Stable normalized work key. Volumes and editions of one work share a
 * fingerprint; unrelated works do not (unless their titles genuinely match).
 */
function fingerprintWork(meta) {
  const title = pick(meta, ['workTitle', 'title', 'name', 'bookTitle', 'originalTitle']);
  return workTitle(title);
}

/** 0..1 similarity of the work-level (volume/edition-stripped) titles. */
function titleSimilarity(a, b) {
  const fa = workTitle(a);
  const fb = workTitle(b);
  if (!fa || !fb) return 0;
  if (fa === fb) return 1;
  const ta = new Set(tokens(fa));
  const tb = new Set(tokens(fb));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  const union = ta.size + tb.size - shared;
  const jaccard = union ? shared / union : 0;
  const containment = shared / Math.min(ta.size, tb.size);
  return Math.min(1, Math.max(jaccard, containment * 0.9));
}

/** True when two titles describe the same work family (a weak, non-decisive signal). */
function isSimilarTitle(a, b) {
  return titleSimilarity(a, b) >= 0.6;
}

/**
 * Compare two in-memory metadata objects and decide what (if anything) may be
 * proposed. Every contributing signal is returned in `evidence` with its own
 * strength, weight and confidence. A title-only match yields `type: null`,
 * confidence <= 0.3 and explicit reasons — it is never treated as a relation.
 */
function compareForRelation(metaA, metaB) {
  const a = metaA && typeof metaA === 'object' ? metaA : {};
  const b = metaB && typeof metaB === 'object' ? metaB : {};
  const result = {
    comparable: true,
    type: null,
    relation: null,
    candidates: [],
    confidence: 0,
    status: 'inferred',
    workFingerprint: null,
    evidence: [],
    signals: [],
    reasons: [],
    sufficient: false,
    explanation: ''
  };

  const titleA = pick(a, ['title', 'name', 'bookTitle']);
  const titleB = pick(b, ['title', 'name', 'bookTitle']);
  if (!titleA || !titleB) {
    result.comparable = false;
    result.reasons.push('missing title metadata on one or both documents');
    result.explanation = 'Comparison needs a title on both documents.';
    return result;
  }

  const add = (type, detail, weight, confidence, strength) => {
    result.evidence.push({
      type,
      detail: String(detail),
      weight: Number(weight) || 0,
      confidence: C.clamp01(confidence),
      strength
    });
    if (!result.signals.includes(type)) result.signals.push(type);
  };

  const fpA = fingerprintWork(a);
  const fpB = fingerprintWork(b);
  const sim = titleSimilarity(titleA, titleB);
  if (fpA && fpA === fpB) {
    result.workFingerprint = fpA;
    add('title', `same normalized work title: "${fpA}"`, 1, 0.85, 'title');
  } else if (sim >= 0.6) {
    add('title', `similar normalized work titles (${sim.toFixed(2)}): "${fpA}" vs "${fpB}"`, 1, sim * 0.7, 'title');
  } else {
    result.reasons.push('work titles are not similar');
  }

  const subA = norm(pick(a, ['subtitle', 'subTitle']));
  const subB = norm(pick(b, ['subtitle', 'subTitle']));
  if (subA && subB && subA === subB) add('subtitle', `same subtitle: "${subA}"`, 0.5, 0.6, 'title');

  const aAuthors = authorSet(a);
  const bAuthors = authorSet(b);
  const sharedAuthors = Array.from(aAuthors).filter((x) => bAuthors.has(x)).sort();
  const authorConflict = aAuthors.size > 0 && bAuthors.size > 0 && sharedAuthors.length === 0;
  if (sharedAuthors.length) {
    add('author', `shared author${sharedAuthors.length === 1 ? '' : 's'}: ${sharedAuthors.slice(0, 5).join(', ')}`,
      1.4, aAuthors.size === bAuthors.size ? 0.9 : 0.8, 'strong');
  } else if (authorConflict) {
    result.reasons.push('author sets do not overlap');
  } else {
    result.reasons.push('author evidence unavailable on one or both documents');
  }

  const isbnSim = isbnSimilarity(extractIsbns(a), extractIsbns(b));
  if (isbnSim >= 1) add('identifier', 'identical ISBN', 1.8, 0.98, 'strong');
  else if (isbnSim >= 0.5) add('identifier', `similar ISBN prefix (${isbnSim.toFixed(2)})`, 1.2, isbnSim, 'strong');

  const yearA = extractYear(a);
  const yearB = extractYear(b);
  let yearConflict = false;
  if (yearA != null && yearB != null) {
    const gap = Math.abs(yearA - yearB);
    if (gap <= 3) add('year', `publication years ${yearA} and ${yearB} are within ${gap} year(s)`, 0.5, Math.max(0.4, 0.75 - gap * 0.1), 'support');
    else if (gap <= 10) add('year', `publication years ${yearA} and ${yearB} differ by ${gap} years`, 0.35, 0.4, 'support');
    else { yearConflict = true; result.reasons.push(`publication years ${yearA} and ${yearB} are far apart`); }
  }

  const pubA = extractPublisher(a);
  const pubB = extractPublisher(b);
  if (pubA && pubB && pubA === pubB) add('publisher', `same publisher: "${pubA}"`, 0.6, 0.7, 'support');
  else if (pubA && pubB && pubA !== pubB) result.reasons.push('publishers differ');

  const markA = extractMarkers(a);
  const markB = extractMarkers(b);
  if (markA.edition != null && markB.edition != null) {
    if (markA.edition === markB.edition) {
      add('edition', `same edition number (${markA.edition})`, 1.2, 0.9, 'strong');
    } else {
      add('edition', `different editions (${markA.edition} vs ${markB.edition})`, 0.9, 0.75, 'strong');
    }
  } else if (markA.edition != null || markB.edition != null) {
    const only = markA.edition != null ? markA.edition : markB.edition;
    add('edition', `edition marker ${ordinalWord(only)} present on one document only`, 0.4, 0.4, 'support');
  }
  if (markA.volume != null && markB.volume != null) {
    if (markA.volume === markB.volume) {
      add('volume', `same volume number (${markA.volume})`, 1.3, 0.92, 'strong');
    } else {
      add('volume', `volume sequence ${markA.volume} -> ${markB.volume}`, 1.2, 0.85, 'strong');
    }
  } else if (markA.volume != null || markB.volume != null) {
    const only = markA.volume != null ? markA.volume : markB.volume;
    add('volume', `volume marker ${ordinalWord(only)} present on one document only`, 0.4, 0.4, 'support');
  }
  if (markA.series && markB.series && markA.series === markB.series) {
    add('series', `same series: "${markA.series}"`, 1.1, 0.8, 'strong');
  }

  const langA = extractLang(a);
  const langB = extractLang(b);
  const languageDiff = !!(langA && langB && langA !== langB);
  if (languageDiff) {
    add('language', `different languages (${langA} vs ${langB})`, 1.1, 0.72, 'strong');
  } else if (langA && langB) {
    add('language', `same language (${langA})`, 0.45, 0.55, 'support');
  }
  const translationHint = markA.translationHint || markB.translationHint
    || !!(markA.originalTitle && langA !== langB)
    || !!(markB.originalTitle && langA !== langB);
  if (translationHint) {
    const bits = [];
    if (markA.originalTitle || markB.originalTitle) bits.push(`original title "${markA.originalTitle || markB.originalTitle}"`);
    if (markA.translator || markB.translator) bits.push(`translator "${markA.translator || markB.translator}"`);
    add('translation-hint', bits.length ? `translation evidence: ${bits.join('; ')}` : 'translation markers in metadata', 1.3, 0.8, 'strong');
  }

  const aSolution = markA.solution || markB.solution;
  const aCompanion = markA.companion || markB.companion;
  if (aSolution && sim >= 0.5) {
    add('solution-marker', 'one document is labelled as a solutions/answer manual for the other work', 1.2, 0.8, 'strong');
  }
  if (aCompanion && sim >= 0.5) {
    add('companion-marker', 'one document is labelled as a companion/study guide for the other work', 1.0, 0.75, 'strong');
  }

  const pagesA = extractPages(a);
  const pagesB = extractPages(b);
  if (pagesA && pagesB) {
    const diff = Math.abs(pagesA - pagesB) / Math.max(pagesA, pagesB);
    if (diff <= 0.1) add('pages', `similar page counts (${pagesA} vs ${pagesB})`, 0.4, 0.65 - diff, 'support');
    else if (diff <= 0.3) add('pages', `near page counts (${pagesA} vs ${pagesB})`, 0.3, 0.35, 'support');
  }

  const pathA = new Set(pathTokens(a));
  const pathB = new Set(pathTokens(b));
  const sharedPath = Array.from(pathA).filter((t) => pathB.has(t));
  if (sharedPath.length) {
    add('filename', `shared filename/folder hint: ${sharedPath.slice(0, 4).join(', ')}`, 0.45, 0.55, 'support');
  }

  const evidence = result.evidence;
  const strong = evidence.filter((e) => e.strength === 'strong');
  const titleOnly = evidence.every((e) => e.strength === 'title');
  const candidates = [];
  if (aSolution && evidence.some((e) => e.type === 'solution-marker')) candidates.push('solution-manual');
  if (aCompanion && evidence.some((e) => e.type === 'companion-marker')) candidates.push('companion');
  if ((languageDiff || translationHint) && sim >= 0.5) candidates.push('translation');
  if (evidence.some((e) => e.type === 'identifier' && e.confidence >= 1)) candidates.push('edition');
  if (markA.volume != null && markB.volume != null && markA.volume !== markB.volume) candidates.push('volume');
  if (markA.edition != null && markB.edition != null && markA.edition !== markB.edition) candidates.push('edition');
  if (evidence.some((e) => e.type === 'volume' && e.confidence >= 0.9)) candidates.push('edition');
  candidates.push('same-work');
  result.candidates = Array.from(new Set(candidates)).filter((t) => RELATION_TYPES.includes(t));

  let confidence = C.confidence(...evidence.map((e) => [e.weight, e.confidence]));
  if (result.signals.length === 2) confidence *= 0.9;
  if (authorConflict && !strong.some((e) => e.type === 'identifier')) confidence *= 0.75;
  if (yearConflict) confidence *= 0.8;
  confidence = Number(C.clamp01(confidence).toFixed(3));

  const sufficient = !titleOnly && strong.length >= 1 && result.signals.length >= 2;
  if (sufficient) {
    let type = result.candidates[0];
    if (authorConflict && !strong.some((e) => e.type === 'identifier')
      && ['edition', 'translation', 'same-work'].includes(type)) {
      // Same title but provably different authors and no shared identifier:
      // do not claim these are editions or translations of one work.
      result.reasons.push('different authors block edition/translation classification without an identifier');
      type = null;
    }
    if (type) {
      result.type = type;
      result.relation = type;
      result.confidence = confidence;
      result.sufficient = true;
    } else {
      result.confidence = Math.min(0.3, confidence);
    }
  } else {
    result.confidence = Math.min(0.3, confidence);
    result.reasons.push(
      titleOnly
        ? 'title similarity alone is not enough: author, identifier, language or edition/volume evidence is required'
        : 'fewer than two independent signals (one strong) were found'
    );
  }

  result.explanation = evidence.length
    ? evidence.map((e) => `${e.type}: ${e.detail}`).join('; ')
    : 'No comparable evidence found.';
  return result;
}

/** Pure batch comparison over in-memory metadata objects (no database I/O). */
function inferFromMetadata(metas = []) {
  const items = Array.isArray(metas) ? metas : [];
  const comparisons = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      comparisons.push({
        a: pick(a, ['bookId', 'id']) != null ? pick(a, ['bookId', 'id']) : i,
        b: pick(b, ['bookId', 'id']) != null ? pick(b, ['bookId', 'id']) : j,
        ...compareForRelation(a, b)
      });
    }
  }
  return comparisons;
}

/* --------------------------------------------------------------- service -- */

function ensureRelationsSchema(db) {
  if (!db) throw new Error('ensureRelationsSchema needs a database');
  db.exec(`
    CREATE TABLE IF NOT EXISTS bi_relations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_a INTEGER NOT NULL,
      document_b INTEGER NOT NULL,
      relation_type TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      evidence_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'inferred',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (document_a, document_b, relation_type)
    );
    CREATE INDEX IF NOT EXISTS idx_bi_rel_a ON bi_relations(document_a);
    CREATE INDEX IF NOT EXISTS idx_bi_rel_b ON bi_relations(document_b);
    CREATE INDEX IF NOT EXISTS idx_bi_rel_status ON bi_relations(status);
  `);
}

function createRelationsService({ store, jobs, text, events = () => {}, services = {} } = {}) {
  if (!store) throw new Error('relations service needs store');
  const db = store.db;
  if (!db) throw new Error('relations service needs store.db');
  ensureRelationsSchema(db);

  const stmt = (sql) => (typeof store.stmt === 'function' ? store.stmt(sql) : db.prepare(sql));
  const now = () => (typeof store.nowIso === 'function' ? store.nowIso() : C.nowIso());

  function emit(name, payload) {
    try {
      if (typeof events === 'function') events(name, payload || {});
    } catch (_) { /* notifications must never break persistence */ }
  }

  function getDoc(bookId) {
    if (typeof store.getDocument !== 'function') return null;
    try { return store.getDocument(bookId); } catch (_) { return null; }
  }

  function metadataFor(bookId, supplied) {
    const doc = supplied && typeof supplied === 'object' ? null : getDoc(bookId);
    const meta = supplied && typeof supplied === 'object'
      ? supplied
      : (doc ? { ...(doc.metadata || {}), ...(doc.userOverrides || {}) } : {});
    return {
      ...meta,
      bookId: Number(bookId),
      language: meta.language || meta.lang || (doc && doc.language) || null,
      fingerprint: meta.fingerprint || (doc && doc.fingerprint) || null,
      docType: meta.docType || (doc && doc.doc_type) || null
    };
  }

  function mapRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      documentA: row.document_a,
      documentB: row.document_b,
      bookA: row.document_a,
      bookB: row.document_b,
      relationType: row.relation_type,
      type: row.relation_type,
      confidence: C.clamp01(row.confidence),
      evidence: C.json(row.evidence_json, []),
      evidenceJson: row.evidence_json,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function fetchRow(id) {
    return mapRow(stmt('SELECT * FROM bi_relations WHERE id = ?').get(Number(id)));
  }

  function recordEvidence(row, evidence) {
    if (typeof store.addEvidence !== 'function' || !row) return;
    const entityId = `relations:${row.id}`;
    for (const item of (Array.isArray(evidence) ? evidence : []).slice(0, 20)) {
      try {
        store.addEvidence({
          entityType: 'relation',
          entityId,
          quote: item.detail || item.type || '',
          sourceLocation: 'bi_documents.metadata',
          explanation: `[${item.type}] ${item.detail || ''} (${item.strength || 'support'} signal)`,
          confidence: item.confidence
        });
      } catch (_) { /* evidence recording is best-effort */ }
    }
  }

  function upsert({ a, b, type, status, confidence, evidence, manual = false }) {
    const stamp = now();
    const evidenceJson = JSON.stringify(Array.isArray(evidence) ? evidence : []);
    stmt(`INSERT INTO bi_relations
      (document_a, document_b, relation_type, confidence, evidence_json, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_a, document_b, relation_type) DO UPDATE SET
        confidence = excluded.confidence,
        evidence_json = excluded.evidence_json,
        status = CASE WHEN status IN ('confirmed', 'rejected') THEN status ELSE excluded.status END,
        updated_at = excluded.updated_at`).run(
      Number(a), Number(b), String(type), C.clamp01(confidence), evidenceJson,
      String(status), stamp, stamp
    );
    const row = mapRow(stmt(`SELECT * FROM bi_relations
      WHERE document_a = ? AND document_b = ? AND relation_type = ?`).get(Number(a), Number(b), String(type)));
    recordEvidence(row, evidence);
    emit(C.EVENTS.CHANGED, {
      action: manual ? 'relation-set' : 'relation-inferred',
      relation: row,
      documentA: Number(a),
      documentB: Number(b)
    });
    return row;
  }

  function summary(bookId, meta) {
    const m = meta && typeof meta === 'object' ? meta : {};
    const marks = extractMarkers(m);
    return {
      bookId: Number(bookId),
      title: str(pick(m, ['title', 'name', 'bookTitle'])) || null,
      subtitle: str(pick(m, ['subtitle', 'subTitle'])) || null,
      authors: authorLabels(m),
      year: extractYear(m),
      publicationDate: publicationDate(m),
      language: extractLang(m),
      publisher: str(pick(m, ['publisher', 'imprint'])) || null,
      edition: marks.edition,
      volume: marks.volume,
      series: marks.series,
      isbn: extractIsbns(m),
      pageCount: extractPages(m),
      docType: str(m.docType || m.doc_type || pick(m, ['type'])) || null,
      workFingerprint: fingerprintWork(m)
    };
  }

  /** Infer probable relations across a set of documents. Returns a plain report. */
  function infer(bookIds) {
    const ids = Array.isArray(bookIds) ? bookIds : (bookIds == null ? [] : [bookIds]);
    const fresh = ids.map((id) => (id && typeof id === 'object' ? id : getDoc(id)));
    const docs = fresh.map((entry, i) => {
      const id = entry && entry.book_id != null ? entry.book_id
        : pick(entry, ['bookId', 'id']) != null ? pick(entry, ['bookId', 'id']) : ids[i];
      return { bookId: id, meta: metadataFor(id, entry) };
    });

    const relations = [];
    const comparisons = [];
    const skipped = [];
    const maxPairs = 5000;
    let pairsConsidered = 0;
    let truncated = false;

    for (let i = 0; i < docs.length; i += 1) {
      for (let j = i + 1; j < docs.length; j += 1) {
        if (pairsConsidered >= maxPairs) { truncated = true; break; }
        pairsConsidered += 1;
        const a = docs[i];
        const b = docs[j];
        const cmp = compareForRelation(a.meta, b.meta);
        comparisons.push({
          a: a.bookId, b: b.bookId, type: cmp.type, confidence: cmp.confidence,
          status: cmp.status, sufficient: cmp.sufficient, evidence: cmp.evidence,
          reasons: cmp.reasons
        });
        if (!cmp.comparable) {
          skipped.push({ a: a.bookId, b: b.bookId, reasons: cmp.reasons });
          continue;
        }
        if (!cmp.sufficient || !cmp.type || !RELATION_TYPES.includes(cmp.type)) {
          skipped.push({
            a: a.bookId, b: b.bookId,
            reasons: cmp.reasons.length ? cmp.reasons : ['no acceptable relation signal'],
            confidence: cmp.confidence
          });
          continue;
        }
        const idA = Number(a.bookId);
        const idB = Number(b.bookId);
        if (!Number.isFinite(idA) || !Number.isFinite(idB) || idA === idB) {
          skipped.push({ a: idA, b: idB, reasons: ['invalid or identical document ids'] });
          continue;
        }
        const [low, high] = idA <= idB ? [idA, idB] : [idB, idA];
        const row = upsert({
          a: low, b: high, type: cmp.type, status: 'inferred',
          confidence: cmp.confidence, evidence: cmp.evidence
        });
        relations.push({ ...row, other: summary(idB === low ? idA : idB, idB === low ? a.meta : b.meta) });
      }
      if (truncated) break;
    }

    return {
      bookIds: ids.map((id) => (id && typeof id === 'object' ? pick(id, ['bookId', 'id']) : id)),
      pairsConsidered,
      truncated,
      relations,
      comparisons,
      skipped
    };
  }

  /** All relations touching one document, with the other side summarized. */
  function list(bookId) {
    const id = Number(bookId);
    const rows = stmt(`SELECT * FROM bi_relations
      WHERE document_a = ? OR document_b = ? ORDER BY updated_at DESC, id DESC`).all(id, id);
    return rows.map((row) => {
      const mapped = mapRow(row);
      const otherId = row.document_a === id ? row.document_b : row.document_a;
      const doc = getDoc(otherId);
      const meta = doc ? { ...(doc.metadata || {}), ...(doc.userOverrides || {}) } : null;
      return { ...mapped, otherBookId: otherId, other: meta ? summary(otherId, meta) : null };
    });
  }

  /** Related documents ordered by publication date, with edition/volume labels. */
  function chronology(bookId) {
    const id = Number(bookId);
    const rows = list(id).filter((r) => r.status !== 'rejected');
    const seen = new Set();
    const entries = [];
    for (const rel of rows) {
      const otherId = rel.otherBookId;
      if (seen.has(otherId)) continue;
      seen.add(otherId);
      const meta = rel.other || {};
      const marks = extractMarkers(meta);
      entries.push({
        bookId: otherId,
        title: meta.title || null,
        authors: meta.authors || [],
        year: meta.year != null ? meta.year : null,
        publicationDate: meta.publicationDate || null,
        dateLabel: meta.year != null ? String(meta.year) : 'undated',
        edition: marks.edition,
        volume: marks.volume,
        editionLabel: marks.edition != null ? `${ordinalWord(marks.edition)} ed.` : null,
        volumeLabel: marks.volume != null ? `Vol. ${marks.volume}` : null,
        series: marks.series,
        relationTypes: rows.filter((r) => r.otherBookId === otherId).map((r) => r.relationType),
        confidence: C.clamp01(rel.confidence),
        status: rel.status
      });
    }
    entries.sort((x, y) => {
      if (!x.publicationDate && !y.publicationDate) return (x.title || '').localeCompare(y.title || '') || x.bookId - y.bookId;
      if (!x.publicationDate) return 1;
      if (!y.publicationDate) return -1;
      return x.publicationDate.localeCompare(y.publicationDate) || x.bookId - y.bookId;
    });
    return entries;
  }

  /** Manual relation. Only explicit set/confirm calls may store confirmed status. */
  function set(a, b, type, status = 'inferred') {
    const idA = Number(a);
    const idB = Number(b);
    if (!Number.isFinite(idA) || !Number.isFinite(idB) || idA === idB) {
      throw new Error('set needs two different numeric document ids');
    }
    if (!RELATION_TYPES.includes(String(type))) {
      throw new Error(`unknown relation type: ${String(type)}`);
    }
    const finalStatus = STATUSES.includes(String(status)) ? String(status) : 'inferred';
    const confidence = finalStatus === 'inferred' ? C.CONFIDENCE.inferred : C.CONFIDENCE.user;
    const evidence = [{
      type: 'manual',
      detail: `user set ${type} relation (${finalStatus})`,
      weight: 1,
      confidence,
      strength: 'strong'
    }];
    return upsert({
      a: idA, b: idB, type: String(type), status: finalStatus,
      confidence, evidence, manual: true
    });
  }

  function decide(id, status) {
    const rowId = Number(id);
    if (!Number.isFinite(rowId)) return null;
    const stamp = now();
    const info = stmt('UPDATE bi_relations SET status = ?, updated_at = ? WHERE id = ?')
      .run(String(status), stamp, rowId);
    if (!info || !info.changes) return null;
    const row = fetchRow(rowId);
    if (row) {
      const evidence = [{
        type: 'user-decision',
        detail: `user ${status === 'confirmed' ? 'confirmed' : 'rejected'} relation ${rowId}`,
        weight: 1, confidence: 1, strength: 'strong'
      }];
      recordEvidence(row, evidence);
      emit(C.EVENTS.CHANGED, { action: `relation-${status}`, relation: row });
    }
    return row;
  }

  function confirm(id) { return decide(id, 'confirmed'); }
  function reject(id) { return decide(id, 'rejected'); }

  /** Connected components of non-rejected relations, with representative metadata. */
  function groups() {
    const rows = stmt("SELECT * FROM bi_relations WHERE status != 'rejected' ORDER BY id ASC").all();
    const parent = new Map();
    const find = (x) => {
      if (!parent.has(x)) parent.set(x, x);
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root);
      let cur = x;
      while (parent.get(cur) !== root) {
        const next = parent.get(cur);
        parent.set(cur, root);
        cur = next;
      }
      return root;
    };
    const union = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };
    rows.forEach((row) => union(row.document_a, row.document_b));

    const components = new Map();
    for (const id of parent.keys()) {
      const root = find(id);
      if (!components.has(root)) components.set(root, []);
      components.get(root).push(id);
    }

    const out = [];
    for (const memberIds of components.values()) {
      if (memberIds.length < 2) continue;
      const groupRows = rows.filter((r) => memberIds.includes(r.document_a) && memberIds.includes(r.document_b));
      if (!groupRows.length) continue;
      const summaries = memberIds.map((id) => {
        const doc = getDoc(id);
        const meta = doc ? { ...(doc.metadata || {}), ...(doc.userOverrides || {}) } : {};
        return summary(id, meta);
      });
      const dated = summaries.slice().sort((x, y) => {
        if (!x.publicationDate && !y.publicationDate) return x.bookId - y.bookId;
        if (!x.publicationDate) return 1;
        if (!y.publicationDate) return -1;
        return x.publicationDate.localeCompare(y.publicationDate) || x.bookId - y.bookId;
      });
      const counts = new Map();
      for (const s of summaries) {
        if (s.workFingerprint) counts.set(s.workFingerprint, (counts.get(s.workFingerprint) || 0) + 1);
      }
      const workFingerprint = counts.size
        ? Array.from(counts.entries()).sort((x, y) => y[1] - x[1])[0][0] : null;
      const confidence = groupRows.reduce((sum, r) => sum + C.clamp01(r.confidence), 0) / groupRows.length;
      out.push({
        id: C.stableId('relation-group', memberIds.slice().sort((x, y) => x - y).join(',')),
        workFingerprint,
        kind: summaries.some((s) => s.volume != null) ? 'series' : 'work-group',
        size: summaries.length,
        representative: dated[0],
        members: summaries,
        relationTypes: Array.from(new Set(groupRows.map((r) => r.relation_type))),
        statuses: Array.from(new Set(groupRows.map((r) => r.status))),
        confidence: Number(C.clamp01(confidence).toFixed(3)),
        relations: groupRows.map(mapRow)
      });
    }
    out.sort((a, b) => b.size - a.size || b.confidence - a.confidence || a.id.localeCompare(b.id));
    return out;
  }

  async function inferWithGemini(bookIds, opts = {}) {
    const base = infer(bookIds);
    const ids = Array.isArray(bookIds) ? bookIds.map((x) => Number(x && typeof x === 'object' ? pick(x, ['bookId', 'id']) : x)).filter((n) => Number.isFinite(n) && n > 0) : [];
    if (ids.length < 2) return { ...base, gemini: null };
    try {
      const gem = (services && typeof services.get === 'function' && services.get('gemini'))
        || (services && services.gemini)
        || require('./gemini');
      const status = gem && typeof gem.getGeminiStatus === 'function' ? await gem.getGeminiStatus() : null;
      if (!status || !status.configured || !status.enabled) return { ...base, gemini: null };

      const sortedKey = ids.slice().sort((a, b) => a - b).join(',');
      const cacheKey = C.stableId('gemini:relations', sortedKey);
      let gemRes = !opts.force && store && typeof store.readCache === 'function' ? store.readCache(cacheKey) : null;
      if (!gemRes || !gemRes.ok) {
        const books = ids.slice(0, 12).map((id) => summary(id, metadataFor(id, getDoc(id))));
        gemRes = await gem.synthesizeBooks(books, opts.topic || 'Discover relationships (companion, prerequisite, sequel, edition, or thematic bridge) between these books.');
        if (gemRes && gemRes.ok && store && typeof store.touchCache === 'function') {
          store.touchCache(cacheKey, gemRes, 7 * 24 * 3600 * 1000);
        }
      }
      return { ...base, gemini: gemRes && gemRes.ok ? gemRes : null };
    } catch (_) {
      return { ...base, gemini: null };
    }
  }

  return {
    name: 'relations',
    infer, inferWithGemini, list, chronology, set, confirm, reject, groups,
    // exposed for other in-process callers / tests; not registered on IPC
    compare: compareForRelation,
    summary
  };
}

module.exports = {
  createRelationsService,
  ensureRelationsSchema,
  fingerprintWork,
  titleSimilarity,
  isSimilarTitle,
  compareForRelation,
  inferFromMetadata,
  workTitle,
  authorSet,
  extractYear,
  extractLang,
  extractIsbns,
  extractMarkers,
  extractionHelpers: { ordinalWord, isbnSimilarity, publicationDate }
};
