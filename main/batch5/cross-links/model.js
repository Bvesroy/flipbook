/* ============================================================================
   Batch 5 / cross-links — pure deterministic lexical model.

   No I/O, no globals beyond frozen constants, no dependency on Electron. Every
   function here is a pure function of its arguments, so two runs over the same
   anchors return byte-identical scores and evidence. That property is what makes
   a proposed link inspectable: a reviewer can recompute the score by hand.

   Similarity is a blend of two transparent term-frequency measures:

     cosine TF vectors   -- rewards repeated use of the same concepts
     Jaccard term sets   -- rewards coverage of distinct concepts

   A separate cosineVectors() helper scores caller-supplied embeddings; it is
   used by the service's optional ctx.ai hook and can never bypass the lexical
   evidence gate.
   ========================================================================== */
'use strict';

const { asString } = require('../contract');

const STOPWORDS = Object.freeze(new Set(`
a about above across after again against all almost alone along already also although always am among
an and another any anybody anyhow anyone anything anyway anywhere are around as at back be became
because become been before behind being below between both but by can cannot could did do does doing
done down during each either else enough etc even ever every everybody everyone everything everywhere
except far few first for from further get gets got had has have having he her here hers herself him
himself his how however i if in into is it its itself just last less let like made make makes many may
maybe me might mine more most much must my myself near need neither never new next no nobody none
nor not nothing now of off often on once one only onto or other others otherwise our ours ourselves
out over own perhaps rather same say says she should since so some somebody somehow someone something
sometime sometimes somewhere still such take than that the their theirs them themselves then there
therefore these they this those though through throughout thus till to too toward towards under until
up upon us use used using very via was we well were what whatever when whenever where wherever whether
which while who whoever whole whom whose why will with within without would yet you your yours yourself
yourselves
`.trim().split(/\s+/)));

const LIMITS = Object.freeze({
  minTermLength: 3,
  maxTerms: 64,
  maxCandidates: 50,
  maxConcepts: 40,
  maxReasonLength: 120,
  evidenceWindow: 70,
  defaultThreshold: 0.2,
  defaultMinEvidence: 2,
  maxQuoteChars: 20000
});

const KINDS = Object.freeze(['highlight', 'note', 'passage']);

/** Unicode word tokens, lower-cased, stopwords and bare numbers removed. */
function tokenize(text) {
  const raw = asString(text, 'text', 200000) || '';
  const words = raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.filter((word) => word.length >= LIMITS.minTermLength && !STOPWORDS.has(word) && !/^\d+$/.test(word));
}

function termFrequency(text) {
  const counts = new Map();
  for (const token of tokenize(text)) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}

function round6(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : 0;
}

/**
 * Explicit terms are folded in verbatim (lower-cased/trimmed), then terms are
 * extracted from the text itself. Ordering is by descending frequency then
 * alphabetically, which is stable regardless of object key insertion order.
 */
function extractConceptTerms(input, options = {}) {
  const maxTerms = Math.max(1, Math.min(LIMITS.maxTerms, Number(options.maxTerms) || LIMITS.maxTerms));
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const texts = Array.isArray(input)
    ? input
    : [source.quote, source.note, source.text, source.chapter, source.section];
  const explicit = Array.isArray(source.terms)
    ? source.terms
    : (Array.isArray(input) ? [] : (Array.isArray(source.conceptTerms) ? source.conceptTerms : []));

  const seen = new Set();
  const terms = [];
  for (const term of explicit) {
    const clean = asString(term, 'term', 200);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(key);
  }
  if (terms.length >= maxTerms) return terms.slice(0, maxTerms);

  const counts = new Map();
  for (const text of texts) {
    for (const token of tokenize(text)) counts.set(token, (counts.get(token) || 0) + 1);
  }
  const derived = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([token]) => token)
    .filter((token) => !seen.has(token));
  for (const token of derived) {
    if (terms.length >= maxTerms) break;
    seen.add(token);
    terms.push(token);
  }
  return terms;
}

function cosineMaps(a, b) {
  if (!(a instanceof Map) || !(b instanceof Map) || !a.size || !b.size) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const value of a.values()) normA += value * value;
  for (const value of b.values()) normB += value * value;
  if (!normA || !normB) return 0;
  for (const [term, value] of a) {
    const other = b.get(term);
    if (other) dot += value * other;
  }
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

function jaccardMaps(a, b) {
  if (!(a instanceof Map) || !(b instanceof Map) || !a.size || !b.size) return 0;
  let intersection = 0;
  const union = new Set([...a.keys(), ...b.keys()]);
  for (const term of a.keys()) if (b.has(term)) intersection++;
  return union.size ? intersection / union.size : 0;
}

/**
 * Cosine over caller-supplied numeric vectors. Zero-norm or mismatched vectors
 * score zero; no embedding ever manufactures evidence on its own.
 */
function cosineVectors(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (!normA || !normB) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

/** Escape a literal term for use inside a RegExp. */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A literal window of `text` around a term; offsets point into the raw text. */
function passageFor(text, term, windowChars) {
  const raw = asString(text, 'text', 200000) || '';
  if (!raw || !term) return null;
  const re = new RegExp(`(^|[\\s([{\u201c"])(${escapeRegExp(term)})(?=$|[\\s)\\]}\\u201d".,;:!?])`, 'iu');
  const match = re.exec(raw);
  const start = match ? match.index + match[1].length : raw.toLowerCase().indexOf(String(term).toLowerCase());
  if (start < 0) return null;
  const half = Math.max(20, Number(windowChars) || LIMITS.evidenceWindow);
  let from = Math.max(0, start - half);
  let to = Math.min(raw.length, start + String(term).length + half);
  if (from > 0) {
    const space = raw.indexOf(' ', from);
    if (space >= 0 && space < start) from = space + 1;
  }
  if (to < raw.length) {
    const space = raw.lastIndexOf(' ', to);
    if (space > start) to = space;
  }
  return { passage: raw.slice(from, to), start, end: start + String(term).length };
}

/**
 * Compare two passages. The returned score is 0.7*cosine + 0.3*Jaccard, both
 * computed over stopword-filtered term frequencies. Evidence passages are
 * literal slices of the inputs, so a reviewer can verify every claim.
 */
function compareTexts(left, right, options = {}) {
  const a = termFrequency(left);
  const b = termFrequency(right);
  const cosine = cosineMaps(a, b);
  const jaccard = jaccardMaps(a, b);
  const matchedTerms = Array.from(a.keys()).filter((term) => b.has(term)).sort();
  const evidence = [];
  const windowChars = options.evidenceWindow == null ? LIMITS.evidenceWindow : options.evidenceWindow;
  for (const term of matchedTerms) {
    const source = passageFor(left, term, windowChars);
    const target = passageFor(right, term, windowChars);
    if (!source || !target) continue;
    evidence.push({
      term,
      sourcePassage: source.passage,
      targetPassage: target.passage,
      sourceOffset: source.start,
      targetOffset: target.start,
      weight: round6((a.get(term) || 0) * (b.get(term) || 0))
    });
  }
  return {
    score: round6(0.7 * cosine + 0.3 * jaccard),
    lexicalScore: round6(0.7 * cosine + 0.3 * jaccard),
    cosine: round6(cosine),
    jaccard: round6(jaccard),
    matchedTerms,
    evidence,
    leftTerms: a.size,
    rightTerms: b.size
  };
}

/** Pure evidence gate. A candidate must clear BOTH the score and term-count floors. */
function gate(comparison, options = {}) {
  const threshold = Number.isFinite(Number(options.threshold))
    ? Number(options.threshold)
    : LIMITS.defaultThreshold;
  const minEvidence = Number.isFinite(Number(options.minEvidence))
    ? Math.max(1, Math.trunc(Number(options.minEvidence)))
    : LIMITS.defaultMinEvidence;
  const distinctTerms = new Set(Array.isArray(comparison.matchedTerms) ? comparison.matchedTerms : []).size;
  const reasons = [];
  if (!(Number(comparison.score) >= threshold)) reasons.push('score-below-threshold');
  if (distinctTerms < minEvidence) reasons.push('insufficient-evidence');
  return {
    accepted: reasons.length === 0,
    reasons,
    threshold,
    minEvidence,
    matchedTerms: distinctTerms
  };
}

/** Stable key for an unordered anchor pair. */
function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

module.exports = {
  STOPWORDS,
  LIMITS,
  KINDS,
  tokenize,
  termFrequency,
  extractConceptTerms,
  cosineMaps,
  jaccardMaps,
  cosineVectors,
  passageFor,
  compareTexts,
  gate,
  pairKey,
  round6
};
