/* ============================================================================
   Research Librarian: validators.

   A model reply is an untrusted document. Everything here treats it that way:
   unknown fields are dropped, strings are clipped, numbers are clamped, URLs and
   identifiers are re-normalised with the library's own parsers, and a quote is
   only evidence if it can be found in the text the model was shown.

   The validators never *repair* a claim into existence. A concept whose quote
   cannot be verified is kept, marked unverified and discounted in the confidence
   calculation — that way the quality agent can report the weakness and the user
   can see it, instead of the weakness disappearing in normalisation.
   ========================================================================== */

const { isDoi, normalizeDoi, normalizeArxivId } = require('../finder/identifiers');
const { findQuote, normalizeSpace } = require('./extract');
const { LIMITS, CONFIDENCE_BANDS, isEdgeKind } = require('./contracts');

const DOC_TYPES = new Set(['paper', 'book', 'thesis', 'report', 'notes', 'other']);
const QUALITY_VERDICTS = new Set(['consistent', 'weak', 'contradictory']);

function clamp01(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function text(value, max = LIMITS.maxFieldChars) {
  const clean = normalizeSpace(String(value == null ? '' : value))
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
  if (!clean) return null;
  return clean.length > max ? clean.slice(0, max) : clean;
}

function label(value, max = 80) {
  return text(value, max);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function uniqueBy(list, keyOf) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = String(keyOf(item) || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function verifyEvidence(segments, quote, page) {
  if (!quote) return null;
  const found = findQuote(segments, quote);
  if (!found) return null;
  return {
    quote: text(found.quote, 400),
    // The page comes from where the quote was actually found. A model-supplied
    // page is a claim; the excerpt's own page label is the evidence.
    page: Number.isFinite(Number(found.page))
      ? Number(found.page)
      : Number.isFinite(Number(page)) ? Number(page) : null
  };
}

/** Normalise one classification. */
function normalizeClassification(raw, doc = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const segments = doc.segments || [];
  const primarySubject = label(value.primarySubject, 120);
  const secondary = uniqueBy(
    listOf(value.secondarySubjects)
      .map((entry) => ({
        label: label(entry && (entry.label || entry.name), 120),
        confidence: clamp01(entry && entry.confidence, 0.4)
      }))
      .filter((entry) => entry.label && entry.label.toLowerCase() !== String(primarySubject || '').toLowerCase()),
    (entry) => entry.label
  ).slice(0, LIMITS.maxSecondarySubjects);

  const concepts = uniqueBy(
    listOf(value.concepts)
      .map((entry) => {
        const term = label(entry && (entry.term || entry.name), 120);
        const evidence = verifyEvidence(segments, entry && entry.evidenceQuote, entry && entry.page);
        return {
          term,
          confidence: clamp01(entry && entry.confidence, 0.3) * (evidence ? 1 : 0.55),
          evidenceQuote: evidence ? evidence.quote : null,
          page: evidence ? evidence.page : null,
          evidenceVerified: Boolean(evidence)
        };
      })
      .filter((entry) => entry.term),
    (entry) => entry.term
  ).slice(0, LIMITS.maxConcepts);

  const keywords = uniqueBy(
    listOf(value.keywords).map((entry) => text(entry, 80)).filter(Boolean),
    (entry) => entry
  ).slice(0, LIMITS.maxKeywords);

  const tags = uniqueBy(
    listOf(value.tags)
      .map((entry) => {
        const name = typeof entry === 'string' ? text(entry, 60) : label(entry && (entry.name || entry.tag), 60);
        return { name, confidence: clamp01(entry && entry.confidence, 0.4) };
      })
      .filter((entry) => entry.name),
    (entry) => entry.name
  ).slice(0, LIMITS.maxTags);

  const modelConfidence = clamp01(value.confidence ?? value.primarySubjectConfidence, 0);
  const evidenceRatio = concepts.length
    ? concepts.filter((concept) => concept.evidenceVerified).length / concepts.length
    : 0;
  const primaryConfidence = clamp01(value.primarySubjectConfidence ?? modelConfidence, 0.4);
  // The document confidence blends what the model claimed with what the document
  // can actually support. A confident subject over no verified evidence should
  // not reach the high band.
  const confidence = clamp01(
    0.5 * primaryConfidence + 0.3 * modelConfidence + 0.2 * evidenceRatio,
    0.3
  );

  return {
    docType: DOC_TYPES.has(String(value.docType || '').toLowerCase()) ? String(value.docType).toLowerCase() : 'other',
    language: text(value.language, 12),
    summary: text(value.summary, 800),
    primarySubject,
    primarySubjectConfidence: primaryConfidence,
    secondarySubjects: secondary,
    methodology: label(value.methodology, 100),
    keywords,
    concepts,
    tags,
    confidence,
    reasoning: text(value.reasoning, 400),
    evidenceVerified: concepts.filter((concept) => concept.evidenceVerified).length,
    evidenceTotal: concepts.length
  };
}

const METADATA_FIELDS = ['title', 'authors', 'year', 'venue', 'doi', 'arxivId', 'volume', 'pages', 'publisher', 'abstract'];

/** Compare extracted metadata with what the library already holds. Only fields
 *  that would actually change something become a proposal. */
function normalizeMetadata(raw, doc = {}, current = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const segments = doc.segments || [];
  const nowYear = new Date().getFullYear();
  const year = Number(value.year);
  const authors = uniqueBy(
    listOf(value.authors)
      .map((name) => (typeof name === 'string' ? text(name, 120) : null))
      .filter(Boolean),
    (name) => name
  ).slice(0, LIMITS.maxAuthors);

  const doiRaw = text(value.doi, 200);
  const doi = doiRaw && isDoi(doiRaw) ? normalizeDoi(doiRaw) : null;
  const arxivRaw = text(value.arxivId, 80);
  const arxivId = arxivRaw ? normalizeArxivId(arxivRaw) : null;

  const proposed = {
    title: text(value.title, LIMITS.maxFieldChars),
    authors,
    year: Number.isFinite(year) && year >= 1400 && year <= nowYear + 1 ? Math.round(year) : null,
    venue: text(value.venue, 160),
    doi,
    arxivId,
    volume: text(value.volume, 40),
    pages: text(value.pages, 40),
    publisher: text(value.publisher, 160),
    abstract: text(value.abstract, LIMITS.maxAbstractChars)
  };

  const evidence = listOf(value.evidence)
    .map((entry) => {
      const verified = verifyEvidence(segments, entry && entry.quote, entry && entry.page);
      return {
        field: METADATA_FIELDS.includes(entry && entry.field) ? entry.field : null,
        quote: verified ? verified.quote : null,
        page: verified ? verified.page : null,
        verified: Boolean(verified)
      };
    })
    .filter((entry) => entry.field)
    .slice(0, 12);

  const changes = {};
  const currentValue = (field) => {
    if (field === 'authors') {
      const existing = Array.isArray(current.authors) ? current.authors : current.author ? [current.author] : [];
      return existing.join(', ');
    }
    return current[field] || null;
  };
  for (const field of METADATA_FIELDS) {
    const proposedValue = proposed[field];
    const existing = currentValue(field);
    if (proposedValue === null || proposedValue === undefined) continue;
    if (Array.isArray(proposedValue) && !proposedValue.length) continue;
    const same = String(proposedValue).toLowerCase() === String(existing || '').toLowerCase();
    if (!same) changes[field] = { from: existing || null, to: proposedValue };
  }

  const covered = METADATA_FIELDS.filter((field) => proposed[field] !== null && (!Array.isArray(proposed[field]) || proposed[field].length));
  const evidenceRatio = covered.length
    ? Math.min(1, evidence.filter((entry) => entry.verified).length / covered.length)
    : 0;
  const confidence = clamp01(0.45 * clamp01(value.confidence, 0.4) + 0.55 * evidenceRatio, 0.2);

  const missing = uniqueBy(
    listOf(value.missing).map((field) => text(field, 40)).filter((field) => METADATA_FIELDS.includes(field)),
    (field) => field
  );

  return {
    proposed,
    changes,
    evidence,
    missing,
    confidence,
    reasoning: text(value.reasoning, 400),
    changedFields: Object.keys(changes)
  };
}

/** Normalise relationship proposals, dropping candidates that were not offered
 *  and kinds outside the shared vocabulary. */
function normalizeRelationships(raw, candidateKeys = [], { doc = null, minConfidence = 0 } = {}) {
  const allowed = new Set(candidateKeys.map((key) => String(key)));
  const list = Array.isArray(raw) ? raw : listOf(raw && raw.relationships);
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const candidate = String((entry && (entry.candidate || entry.key || entry.id)) || '');
    if (!allowed.has(candidate)) continue;
    const kind = String(entry.kind || '');
    if (!isEdgeKind(kind)) continue;
    const confidence = clamp01(entry.confidence, 0.4);
    if (confidence < minConfidence) continue;
    const direction = ['from', 'to', 'both'].includes(entry.direction) ? entry.direction : 'both';
    const identity = `${candidate}|${kind}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const verified = doc ? verifyEvidence(doc.segments || [], entry.evidenceQuote, entry.page) : null;
    out.push({
      candidate,
      kind,
      direction,
      confidence,
      explanation: text(entry.explanation, LIMITS.maxExplanationChars) || null,
      evidenceQuote: verified ? verified.quote : null,
      page: verified ? verified.page : null,
      evidenceVerified: Boolean(verified),
      reasoning: text(raw && raw.reasoning, 400) || null
    });
  }
  return out.slice(0, LIMITS.maxRelationshipsPerDoc);
}

function normalizeQuality(raw, proposal = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const verdict = QUALITY_VERDICTS.has(String(value.verdict || '')) ? String(value.verdict) : 'weak';
  const adjusted = clamp01(value.adjustedConfidence, Number(proposal.confidence) || 0);
  const issues = listOf(value.issues)
    .map((entry) => ({
      field: text(entry && entry.field, 60),
      problem: text(entry && entry.problem, 240),
      severity: ['low', 'medium', 'high'].includes(entry && entry.severity) ? entry.severity : 'medium'
    }))
    .filter((entry) => entry.problem)
    .slice(0, 12);
  return {
    verdict,
    adjustedConfidence: Math.min(adjusted, (Number(proposal.confidence) || 0) + 0.1),
    issues,
    explanation: text(value.explanation, 600)
  };
}

function normalizeRecommendations(raw, candidateKeys = []) {
  const allowed = new Set(candidateKeys.map((key) => String(key)));
  const list = Array.isArray(raw) ? raw : listOf(raw && raw.recommendations);
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const candidate = String((entry && (entry.candidate || entry.key)) || '');
    if (!allowed.has(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push({
      candidate,
      rank: Math.max(1, Math.round(Number(entry.rank) || out.length + 1)),
      reason: text(entry.reason, 400),
      confidence: clamp01(entry.confidence, 0.4)
    });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

function normalizeInterests(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const group = (input) => uniqueBy(
    listOf(input)
      .map((entry) => ({
        label: label(entry && (entry.label || entry.subject), 120),
        weight: clamp01(entry && entry.weight, 0),
        reason: text(entry && entry.reason, 300)
      }))
      .filter((entry) => entry.label),
    (entry) => entry.label
  ).slice(0, 12);
  return {
    primary: group(value.primary),
    emerging: group(value.emerging),
    declining: group(value.declining),
    observation: text(value.observation, 600)
  };
}

function normalizeDuplicates(raw, candidateKeys = []) {
  const allowed = new Set(candidateKeys.map((key) => String(key)));
  const list = Array.isArray(raw) ? raw : listOf(raw && raw.duplicates);
  return list
    .map((entry) => ({
      candidate: String((entry && entry.candidate) || ''),
      sameWork: entry && entry.sameWork === true,
      confidence: clamp01(entry && entry.confidence, 0),
      reason: text(entry && entry.reason, 400)
    }))
    .filter((entry) => allowed.has(entry.candidate) && entry.sameWork && entry.confidence >= 0.5)
    .slice(0, 5);
}

function confidenceBand(confidence) {
  return CONFIDENCE_BANDS.find((band) => clamp01(confidence) >= band.min) || CONFIDENCE_BANDS[CONFIDENCE_BANDS.length - 1];
}

module.exports = {
  clamp01,
  text,
  label,
  verifyEvidence,
  normalizeClassification,
  normalizeMetadata,
  normalizeRelationships,
  normalizeQuality,
  normalizeRecommendations,
  normalizeInterests,
  normalizeDuplicates,
  confidenceBand,
  METADATA_FIELDS,
  DOC_TYPES
};
