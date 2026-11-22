/* ============================================================================
   Research Librarian: local analysis.

   This is the part of the librarian that always works. It runs before a model is
   asked, it runs when no model is configured, when the network is down, when the
   consent gate is closed and when the daily budget is spent. Its output is
   deliberately capped below the high-confidence band: a discipline inferred from
   terminology counts is useful evidence, not a verified classification.

   It is also the model-facing agents' second opinion. When a provider says one
   thing and the document's own terminology says another, the quality agent has
   two independent signals to compare instead of trusting a single completion.
   ========================================================================== */

const { buildProfile, detectTitle, detectYear } = require('../research/paper-profile');
const { classifyDomains, classifyMethodology, keywords: extractKeywords } = require('../research/text');
const { normalizeSpace } = require('./extract');
const { clamp01, text, normalizeMetadata } = require('./validate');
const { LIMITS } = require('./contracts');

const HEURISTIC_CAP = 0.62;

function sentenceAround(segments, term) {
  const needle = String(term || '').toLowerCase();
  if (!needle) return null;
  for (const segment of segments || []) {
    const haystack = String(segment.text || '').toLowerCase();
    const index = haystack.indexOf(needle);
    if (index < 0) continue;
    const before = segment.text.lastIndexOf('.', index);
    const after = segment.text.indexOf('.', index + needle.length);
    const start = before < 0 ? Math.max(0, index - 120) : before + 1;
    const end = after < 0 ? Math.min(segment.text.length, index + needle.length + 160) : after + 1;
    const quote = normalizeSpace(segment.text.slice(start, end));
    return { quote: quote.slice(0, 360), page: segment.page };
  }
  return null;
}

function domainConfidence(entry) {
  const score = Number(entry && entry.score);
  if (!Number.isFinite(score)) return 0.4;
  // classifyDomains counts weighted cue hits; saturating at six hits keeps one
  // repeated word from reading as certainty.
  return clamp01(0.35 + Math.min(1, score / 6) * 0.3, 0.35);
}

function wordCount(value) {
  return String(value || '').split(/\s+/).filter(Boolean).length;
}

function describeType(book, profile) {
  const pages = Number(book && book.page_count) || 0;
  const format = String((book && book.format) || 'pdf').toLowerCase();
  if (format === 'epub' || pages > 180) return 'book';
  if (profile.doi || profile.arxivId || (profile.authors && profile.authors.length)) return 'paper';
  const titleText = String(profile.title || (book && book.title) || '');
  if (/\b(?:thesis|dissertation)\b/i.test(titleText)) return 'thesis';
  if (/\b(?:technical report|white paper|report)\b/i.test(titleText)) return 'report';
  if (pages > 0 && pages <= 8) return 'paper';
  return 'other';
}

/**
 * Build the deterministic analysis for one document.
 *
 * @param {object} doc result of extractDocument()
 * @param {object} book the books row
 * @returns {object} {profile, classification, metadata, signals}
 */
function analyzeLocally(doc, book = {}) {
  const segments = doc.segments || [];
  const anchor = {
    title: doc.metadata && doc.metadata.title,
    abstract: (doc.metadata && doc.metadata.abstract) || doc.abstract,
    authors: doc.metadata && doc.metadata.authors,
    year: doc.metadata && doc.metadata.year,
    doi: doc.metadata && doc.metadata.doi,
    arxivId: doc.metadata && doc.metadata.arxivId,
    venue: doc.metadata && doc.metadata.venue,
    publisher: doc.metadata && doc.metadata.publisher
  };
  const profile = buildProfile({
    anchor,
    pages: segments.map((segment) => ({ page: segment.page, text: segment.text })),
    book
  });

  const bodyText = [doc.abstract, doc.text].filter(Boolean).join(' ');
  const domains = (profile.domains && profile.domains.length ? profile.domains : classifyDomains(bodyText).slice(0, 4))
    .filter((entry) => entry && entry.label);
  const methodology = profile.methodology || classifyMethodology(bodyText);

  const primary = domains[0] || null;
  const secondary = domains.slice(1, 1 + LIMITS.maxSecondarySubjects).map((entry) => ({
    label: text(entry.label, 120),
    confidence: domainConfidence(entry)
  })).filter((entry) => entry.label);

  const terminology = (profile.terminology && profile.terminology.length
    ? profile.terminology
    : extractKeywords(bodyText, LIMITS.maxConcepts + 4));
  const concepts = [];
  for (const term of terminology.slice(0, LIMITS.maxConcepts)) {
    const found = sentenceAround(segments, term);
    concepts.push({
      term: text(term, 120),
      confidence: found ? 0.52 : 0.32,
      evidenceQuote: found ? found.quote : null,
      page: found ? found.page : null,
      evidenceVerified: Boolean(found)
    });
  }

  const tags = [];
  for (const entry of domains.slice(0, 3)) tags.push({ name: text(entry.label, 60), confidence: domainConfidence(entry) });
  if (methodology && methodology.label) tags.push({ name: text(methodology.label, 60), confidence: 0.45 });

  const evidenceRatio = concepts.length
    ? concepts.filter((concept) => concept.evidenceVerified).length / concepts.length
    : 0;
  const coverage = wordCount(bodyText) >= 250 ? 1 : wordCount(bodyText) / 250;
  const rawConfidence = clamp01(
    0.35 * (primary ? domainConfidence(primary) : 0) + 0.35 * evidenceRatio + 0.3 * coverage,
    0.2
  );
  // A local heuristic never claims high confidence. That is the rule that keeps
  // a cheap fallback from looking like a model's considered answer.
  const confidence = Math.min(HEURISTIC_CAP, rawConfidence);

  const summarySource = profile.abstract || (segments[0] && segments[0].text) || '';
  const summary = text(summarySource, 600);

  const classification = {
    docType: describeType(book, profile),
    language: null,
    summary,
    primarySubject: primary ? text(primary.label, 120) : null,
    primarySubjectConfidence: primary ? domainConfidence(primary) : 0,
    secondarySubjects: secondary,
    methodology: methodology && methodology.label ? text(methodology.label, 100) : null,
    keywords: (profile.keywords || []).slice(0, LIMITS.maxKeywords).map((entry) => text(entry, 80)).filter(Boolean),
    concepts: concepts.filter((concept) => concept.term),
    tags: tags.filter((tag) => tag.name),
    confidence,
    reasoning: primary
      ? `Local terminology analysis points to ${primary.label}${methodology && methodology.label ? ` with ${methodology.label} methods` : ''}; ${concepts.filter((c) => c.evidenceVerified).length} of ${concepts.length} concepts were found verbatim in the sampled text.`
      : 'The sampled text did not contain enough discipline terminology for a subject classification.',
    evidenceVerified: concepts.filter((concept) => concept.evidenceVerified).length,
    evidenceTotal: concepts.length,
    source: 'heuristic'
  };

  const metadata = {
    proposed: {
      title: profile.title || detectTitle(doc.text) || null,
      authors: (profile.authors || []).slice(0, LIMITS.maxAuthors),
      year: profile.year || detectYear(doc.text) || null,
      venue: profile.venue || null,
      doi: profile.doi || null,
      arxivId: profile.arxivId || null,
      volume: null,
      pages: null,
      publisher: profile.publisher || (doc.metadata && doc.metadata.publisher) || null,
      abstract: profile.abstract || doc.abstract || null
    },
    evidence: profile.title ? [{ field: 'title', quote: null, page: null, verified: false }] : [],
    missing: profile.missing || [],
    confidence: Math.min(HEURISTIC_CAP, clamp01(
      0.2 + (profile.title ? 0.12 : 0) + ((profile.authors || []).length ? 0.1 : 0)
      + (profile.year ? 0.08 : 0) + (profile.doi || profile.arxivId ? 0.1 : 0),
      0.2
    )),
    reasoning: 'Extracted locally from the document text; no model was used.',
    changedFields: [],
    changes: {},
    source: 'heuristic'
  };
  const compared = normalizeMetadata(metadata.proposed, doc, anchor);
  metadata.changes = compared.changes;
  metadata.changedFields = compared.changedFields;
  metadata.evidence = compared.evidence;
  if (compared.missing && compared.missing.length) {
    metadata.missing = [...new Set([...metadata.missing, ...compared.missing])];
  }

  return {
    profile,
    classification,
    metadata,
    signals: {
      domains: domains.map((entry) => ({ id: entry.id, label: entry.label, score: entry.score })),
      methodology: methodology ? { id: methodology.id, label: methodology.label } : null,
      terminology: terminology.slice(0, 20),
      textChars: String(bodyText).length,
      pages: segments.length
    }
  };
}

/** A quick lexical score used to choose relationship candidates without a
 *  provider. It is a ranking signal, never a claim. */
function lexicalSimilarity(a, b) {
  const termsA = new Set([...(a.keywords || []), ...(a.concepts || []).map((c) => c.term)].map((t) => String(t).toLowerCase()));
  const termsB = new Set([...(b.keywords || []), ...(b.concepts || []).map((c) => c.term)].map((t) => String(t).toLowerCase()));
  if (!termsA.size || !termsB.size) return 0;
  let shared = 0;
  for (const term of termsA) if (termsB.has(term)) shared += 1;
  return shared / Math.sqrt(termsA.size * termsB.size);
}

function sharedTerms(a, b, limit = 6) {
  const termsB = new Set([...(b.keywords || []), ...(b.concepts || []).map((c) => c.term)].map((t) => String(t).toLowerCase()));
  const out = [];
  const seen = new Set();
  for (const term of [...(a.concepts || []).map((c) => c.term), ...(a.keywords || [])]) {
    const key = String(term).toLowerCase();
    if (!termsB.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { analyzeLocally, lexicalSimilarity, sharedTerms, sentenceAround, HEURISTIC_CAP };
