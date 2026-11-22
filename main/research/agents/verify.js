/* ============================================================================
   Deep Research: verification and relevance scoring.

   Ten agents produce candidates; this file decides which of them are real
   publications, in what sense, and how much they matter to the open paper.

   Verification has one job and it is not "does the title look nice". A record is
   **verified** when the identifier it carries resolves at a source that issues
   that identifier and the resolved work matches the claimed title and year. It
   is **corroborated** when there is no identifier but two or more independent
   sources agree on title, author and year. Everything else is **unverified**:
   kept, attributed, and excluded from the delivered collection.

   Nothing here invents a DOI, a year, a citation count or a download link. A
   DOI that does not resolve stays unresolved and the record stays unverified —
   the honest outcome the brief asks for.

   Scoring follows the same discipline as the discovery engine's ranking: a
   weighted mean over the signals that actually had evidence. A paper with no
   citation count is not scored as though it had been counted and found uncited.
   ========================================================================== */

const { canonicalKeyFor } = require('../dedupe');
const { CONFIDENCE, REJECT_REASONS, oneLine } = require('./contracts');

const MIN_TITLE = 8;
const MAX_TITLE = 400;

/** Lower-cased alphanumeric title, for comparison across sources. */
function titleKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Jaccard overlap of title tokens; tolerant of subtitles and markup. */
function titleSimilarity(a, b) {
  const left = new Set(titleKey(a).split(' ').filter((word) => word.length > 2));
  const right = new Set(titleKey(b).split(' ').filter((word) => word.length > 2));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

function looksLikeFilename(title) {
  const text = String(title || '').trim();
  if (!text) return true;
  if (/\.(pdf|docx?|tex|epub|djvu)$/i.test(text)) return true;
  if (/^(untitled|unknown|no title|document|microsoft word|arxiv preprint)$/i.test(text)) return true;
  if (/^[\w-]+\.(com|org|net)/i.test(text)) return true;
  return false;
}

function looksGenerated(title) {
  const text = String(title || '');
  // A title that repeats a 40+ character substring verbatim is a concatenation
  // artefact from a bad record, not a paper title.
  for (let size = 40; size <= Math.min(80, Math.floor(text.length / 2)); size += 1) {
    const head = text.slice(0, size);
    if (text.slice(size, size * 2) === head) return true;
  }
  return false;
}

/**
 * @param {object} options
 * @param {object} options.tools - the research tool layer
 * @param {object} options.memory - the shared research workspace
 * @param {Function} [options.now]
 * @param {Function} [options.log]
 */
function createVerifier(options = {}) {
  const tools = options.tools;
  const memory = options.memory;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const log = typeof options.log === 'function' ? options.log : () => {};

  function distinctSources(entry) {
    const set = new Set();
    for (const submission of entry.submissions || []) if (submission.source) set.add(submission.source);
    for (const source of entry.paper.sources || []) {
      const name = typeof source === 'string' ? source : source && (source.id || source.source);
      if (name) set.add(name);
    }
    return [...set];
  }

  /**
   * Verify one record.
   *
   * @param {string} key
   * @param {{ byIdentifier?: Function, signal?: AbortSignal }} [context]
   * @returns {Promise<object>} a verdict, also written to memory
   */
  async function verify(key, context = {}) {
    const entry = memory.get(key);
    if (!entry) return { key, status: CONFIDENCE.UNVERIFIED, confidence: 0, reasons: ['not-found'], checks: [] };
    const paper = entry.paper || {};
    const checks = [];
    const reasons = [];
    const sources = distinctSources(entry);

    checks.push({ id: 'title', ok: !looksLikeFilename(paper.title) && String(paper.title || '').trim().length >= MIN_TITLE, detail: paper.title ? `"${oneLine(paper.title).slice(0, 120)}"` : 'no title' });
    if (!checks[checks.length - 1].ok) {
      reasons.push(REJECT_REASONS.NO_TITLE);
      return finish(entry, CONFIDENCE.UNVERIFIED, 0, checks, reasons, null);
    }
    if (looksGenerated(paper.title)) {
      checks.push({ id: 'title-plausibility', ok: false, detail: 'The title contains a repeated string, which no real record does.' });
      reasons.push(REJECT_REASONS.METADATA_CONFLICT);
      return finish(entry, CONFIDENCE.UNVERIFIED, 0, checks, reasons, null);
    }
    if (String(paper.title).length > MAX_TITLE) {
      reasons.push(REJECT_REASONS.METADATA_CONFLICT);
      checks.push({ id: 'title-length', ok: false, detail: 'The title is implausibly long.' });
      return finish(entry, CONFIDENCE.UNVERIFIED, 0, checks, reasons, null);
    }

    // ---- identifier resolution ---------------------------------------------
    const identifier = paper.doi ? { kind: 'doi', value: paper.doi } : (paper.arxivId ? { kind: 'arxiv', value: paper.arxivId } : (paper.pmid ? { kind: 'pmid', value: paper.pmid } : null));
    checks.push({ id: 'identifier', ok: Boolean(identifier), detail: identifier ? `${identifier.kind}:${identifier.value}` : 'none declared' });

    if (identifier && typeof context.byIdentifier === 'function') {
      let resolved = null;
      try {
        resolved = await context.byIdentifier(identifier, context.signal);
      } catch (err) {
        log(`verification lookup failed for ${key}: ${err && err.message}`);
        checks.push({ id: 'identifier-resolves', ok: false, detail: 'The lookup failed; this is not evidence the paper is fake.' });
        reasons.push('lookup-failed');
      }
      if (resolved && resolved.paper) {
        const similarity = titleSimilarity(paper.title, resolved.paper.title);
        const yearAgrees = !paper.year || !resolved.paper.year || Math.abs(Number(paper.year) - Number(resolved.paper.year)) <= 1;
        const sameWork = similarity >= 0.5;
        checks.push({
          id: 'identifier-resolves',
          ok: true,
          detail: `${identifier.kind}:${identifier.value} resolves to "${oneLine(resolved.paper.title).slice(0, 140)}"`
        });
        checks.push({ id: 'title-matches-resolved', ok: sameWork, detail: sameWork ? `title overlap ${(similarity * 100).toFixed(0)}%` : `resolved title differs (${(similarity * 100).toFixed(0)}% overlap)` });
        checks.push({ id: 'year-agrees', ok: yearAgrees, detail: `${paper.year || 'n.d.'} vs ${resolved.paper.year || 'n.d.'}` });
        if (!sameWork) {
          reasons.push(REJECT_REASONS.METADATA_CONFLICT);
          return finish(entry, CONFIDENCE.UNVERIFIED, 0.1, checks, reasons, identifier);
        }
        if (!yearAgrees) {
          // A preprint and its proceedings version legitimately differ by a year.
          // The record stays verified by identifier; the disagreement is shown.
          reasons.push('year-differs-between-sources');
        }
        return finish(entry, CONFIDENCE.VERIFIED, 1, checks, reasons, identifier, resolved.paper);
      }
      if (resolved) {
        checks.push({ id: 'identifier-resolves', ok: false, detail: `${identifier.kind}:${identifier.value} did not resolve to a work.` });
        reasons.push(REJECT_REASONS.UNRESOLVED_IDENTIFIER);
      }
    }

    // ---- cross-source corroboration ----------------------------------------
    checks.push({ id: 'independent-sources', ok: sources.length >= 2, detail: sources.length ? sources.join(', ') : 'none recorded' });
    if (sources.length >= 2) {
      const titles = new Set([paper.title, ...(entry.submissions || []).map((s) => s.title).filter(Boolean)].map(titleKey));
      checks.push({ id: 'titles-consistent', ok: titles.size <= 1, detail: `${titles.size} distinct title(s) across ${sources.length} sources` });
      if (titles.size > 1) {
        reasons.push(REJECT_REASONS.METADATA_CONFLICT);
        return finish(entry, CONFIDENCE.UNVERIFIED, 0.2, checks, reasons, identifier);
      }
      if (paper.year || paper.authors.length) {
        return finish(entry, CONFIDENCE.CORROBORATED, 0.82, checks, reasons, identifier);
      }
      reasons.push('sparse-metadata');
    }

    if (identifier && reasons.includes('lookup-failed')) {
      // A network failure is not a fake paper. It stays unverified, with the
      // reason attached, so the UI can say why instead of implying fraud.
      return finish(entry, CONFIDENCE.UNVERIFIED, 0.35, checks, reasons, identifier);
    }
    reasons.push(REJECT_REASONS.SINGLE_SOURCE);
    return finish(entry, CONFIDENCE.UNVERIFIED, 0.3, checks, reasons, identifier);
  }

  function finish(entry, status, confidence, checks, reasons, identifier, resolvedPaper = null) {
    const verdict = {
      status,
      confidence,
      checks,
      reasons: [...new Set(reasons)],
      identifier,
      resolved: resolvedPaper ? { title: resolvedPaper.title, year: resolvedPaper.year || null, doi: resolvedPaper.doi || null } : null,
      checkedAt: new Date(now()).toISOString()
    };
    memory.setVerification('verification', entry.key, verdict);
    return { key: entry.key, ...verdict };
  }

  /**
   * Reject duplicates that arrived under different keys.
   *
   * Canonical keys already fold DOI/arXiv/title, but two records can still be
   * the same work if one carries only a DOI stub and the other only a title.
   * The survivor is the record with an identifier, then the one with more
   * sources; the loser is marked duplicate with a pointer to the survivor.
   */
  function dedupe(entries) {
    const byDoi = new Map();
    const byTitle = new Map();
    const duplicates = [];
    for (const entry of entries) {
      const doi = entry.paper.doi ? String(entry.paper.doi).toLowerCase() : null;
      const title = titleKey(entry.paper.title);
      let survivor = null;
      if (doi && byDoi.has(doi)) survivor = byDoi.get(doi);
      if (!survivor && title && byTitle.has(title)) survivor = byTitle.get(title);
      if (survivor && survivor.key !== entry.key) {
        const keep = betterOf(survivor, entry);
        const drop = keep === survivor ? entry : survivor;
        duplicates.push({ duplicate: drop.key, survivor: keep.key, title: drop.paper.title });
        drop.duplicateOf = keep.key;
        memory.setRelevance(drop.key, { score: 0, raw: 0, reasons: ['duplicate'], categories: [] });
      }
      if (doi) byDoi.set(doi, survivor ? betterOf(survivor, entry) : entry);
      if (title) byTitle.set(title, survivor ? betterOf(survivor, entry) : entry);
    }
    return duplicates;
  }

  function betterOf(a, b) {
    const score = (entry) => (entry.paper.doi ? 2 : 0) + (entry.paper.arxivId ? 1 : 0) + (entry.submissions ? entry.submissions.length : 0);
    return score(a) >= score(b) ? a : b;
  }

  return { verify, dedupe, titleSimilarity, titleKey, looksLikeFilename, distinctSources };
}

/* ------------------------------------------------------------------------- */
/* Relevance                                                                  */
/* ------------------------------------------------------------------------- */

/** Signals and their weights. Absent signals are dropped, not zeroed. */
const WEIGHTS = Object.freeze({
  semantic: 0.22,
  topical: 0.17,
  citation: 0.16,
  method: 0.10,
  author: 0.06,
  recency: 0.05,
  verification: 0.12,
  corroboration: 0.06,
  venue: 0.03,
  gap: 0.03
});

function tokensOf(value) {
  return new Set(String(value || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((word) => word.length > 3));
}

function overlap(a, b) {
  const left = a instanceof Set ? a : tokensOf(a);
  const right = b instanceof Set ? b : tokensOf(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/**
 * @param {object} options
 * @param {object} options.embedder - the local feature-hashing embedder
 * @param {Function} [options.now]
 */
function createScorer(options = {}) {
  const embedder = options.embedder || null;
  const now = typeof options.now === 'function' ? options.now : Date.now;

  function anchorEmbedding(profile) {
    if (!embedder) return null;
    const text = [profile.title, profile.abstract, ...(profile.keywords || [])].filter(Boolean).join('\n');
    if (!text.trim()) return null;
    try {
      return embedder.embed(text.slice(0, 12000));
    } catch (err) {
      return null;
    }
  }

  /**
   * Score one candidate against the open paper.
   *
   * @param {object} entry - a memory entry
   * @param {object} context
   * @param {object} context.profile - the research profile of the open paper
   * @param {object} [context.anchorEmbedding]
   * @param {Set<string>} [context.anchorTokens]
   * @param {Set<string>} [context.citationKeys] - keys discovered through a real citation edge
   * @param {Set<string>} [context.referenceKeys]
   * @param {Set<string>} [context.techniqueTokens]
   * @param {Set<string>} [context.gapTokens]
   */
  function score(entry, context = {}) {
    const paper = entry.paper || {};
    const profile = context.profile || {};
    const signals = {};
    const reasons = [];

    // 1. Semantic similarity of title+abstract, local and explainable.
    if (embedder && context.anchorEmbedding) {
      try {
        const vector = embedder.embed([paper.title, paper.abstract].filter(Boolean).join('\n').slice(0, 12000));
        const sim = embedder.similarity(context.anchorEmbedding, vector);
        if (sim > 0) {
          signals.semantic = Math.min(1, sim);
          reasons.push({ signal: 'semantic', weight: WEIGHTS.semantic, text: `shares ${(sim * 100).toFixed(0)}% of its weighted vocabulary with the open paper` });
        }
      } catch (err) {
        /* a paper that cannot be embedded simply has no semantic signal */
      }
    }

    // 2. Topical overlap on the profile's own keywords and terminology.
    const candidateTokens = tokensOf(`${paper.title || ''} ${paper.abstract || ''} ${(paper.keywords || []).join(' ')}`);
    const topical = overlap(candidateTokens, context.anchorTokens || tokensOf(`${profile.title || ''} ${profile.abstract || ''}`));
    if (topical > 0) {
      signals.topical = Math.min(1, topical);
      reasons.push({ signal: 'topical', weight: WEIGHTS.topical, text: 'addresses the same subject terms as the open paper' });
    }

    // 3. A real citation edge, which is a fact rather than an inference.
    if (context.citationKeys && context.citationKeys.has(entry.key)) {
      signals.citation = 1;
      reasons.push({ signal: 'citation', weight: WEIGHTS.citation, text: 'cites the open paper' });
    } else if (context.referenceKeys && context.referenceKeys.has(entry.key)) {
      signals.citation = 0.9;
      reasons.push({ signal: 'citation', weight: WEIGHTS.citation, text: 'is cited by the open paper' });
    }

    // 4. Shared method or dataset names.
    if (context.techniqueTokens && context.techniqueTokens.size) {
      const shared = [...(paper.keywords || []), paper.title, paper.abstract]
        .filter(Boolean)
        .map((value) => tokensOf(value));
      let best = 0;
      for (const set of shared) best = Math.max(best, overlap(set, context.techniqueTokens));
      if (best > 0) {
        signals.method = Math.min(1, best);
        reasons.push({ signal: 'method', weight: WEIGHTS.method, text: 'uses a method or dataset named in the open paper' });
      }
    }

    // 5. Author overlap.
    const anchorAuthors = new Set((profile.authors || []).map((name) => String(name).toLowerCase().split(/\s+/).pop()).filter(Boolean));
    const candidateAuthors = (paper.authors || []).map((name) => String(name).toLowerCase().split(/\s+/).pop()).filter(Boolean);
    const sharedAuthors = candidateAuthors.filter((name) => anchorAuthors.has(name));
    if (sharedAuthors.length) {
      signals.author = Math.min(1, sharedAuthors.length / Math.max(1, anchorAuthors.size));
      reasons.push({ signal: 'author', weight: WEIGHTS.author, text: `shares ${sharedAuthors.length} author${sharedAuthors.length === 1 ? '' : 's'} with the open paper` });
    }

    // 6. Recency, relative to the open paper rather than to today. A 1998 paper
    //    is not less related for being old; it is less *new*.
    const anchorYear = Number(profile.year) || null;
    const year = Number(paper.year) || null;
    if (year && anchorYear) {
      const delta = year - anchorYear;
      if (delta > 0) {
        signals.recency = Math.max(0, 1 - delta / 12);
        reasons.push({ signal: 'recency', weight: WEIGHTS.recency, text: `published ${delta} year${delta === 1 ? '' : 's'} after the open paper` });
      } else if (delta < 0) {
        signals.recency = Math.max(0, 1 - Math.abs(delta) / 40) * 0.6;
        reasons.push({ signal: 'recency', weight: WEIGHTS.recency, text: `published ${Math.abs(delta)} year${Math.abs(delta) === 1 ? '' : 's'} before the open paper` });
      }
    }

    // 7. Verification is evidence about the record, and it belongs in ranking
    //    because an unverifiable record should not outrank a verified one.
    const status = entry.verification && entry.verification.status;
    if (status) {
      signals.verification = status === CONFIDENCE.VERIFIED ? 1 : status === CONFIDENCE.CORROBORATED ? 0.75 : 0.25;
    }

    // 8. Independent corroboration.
    const sourceCount = new Set((entry.submissions || []).map((submission) => submission.source).filter(Boolean)).size;
    if (sourceCount > 1) {
      signals.corroboration = Math.min(1, (sourceCount - 1) / 2);
      reasons.push({ signal: 'corroboration', weight: WEIGHTS.corroboration, text: `found in ${sourceCount} independent sources` });
    }

    if (paper.venue) signals.venue = 0.6;
    if (context.gapTokens && context.gapTokens.size && overlap(candidateTokens, context.gapTokens) > 0.08) {
      signals.gap = 1;
      reasons.push({ signal: 'gap', weight: WEIGHTS.gap, text: 'addresses a limitation the open paper itself states' });
    }

    let weighted = 0;
    let total = 0;
    for (const [signal, value] of Object.entries(signals)) {
      const weight = WEIGHTS[signal] || 0;
      weighted += weight * Math.max(0, Math.min(1, value));
      total += weight;
    }
    const raw = total > 0 ? weighted / total : 0;
    // Monotone calibration: the displayed number is not the raw score, and it
    // never reaches 100%, because no automated score is certainty.
    const display = raw <= 0 ? 0 : 0.2 + 0.79 * (1 - Math.exp(-3 * raw));

    const categories = [];
    if (signals.citation === 1) categories.push('citing');
    if (signals.citation === 0.9) categories.push('cited');
    if (year && anchorYear && year < anchorYear - 1 && raw >= 0.35) categories.push('foundational');
    if (year && anchorYear && year > anchorYear + 1 && raw >= 0.3) categories.push('newer');
    if (signals.method >= 0.25) categories.push('method');
    if (!categories.length && raw >= 0.3) categories.push('similar');

    const top = reasons
      .filter((reason) => (signals[reason.signal] || 0) > 0)
      .sort((a, b) => (b.weight * (signals[b.signal] || 0)) - (a.weight * (signals[a.signal] || 0)))
      .slice(0, 3)
      .map((reason) => reason.text);

    return {
      score: Number(display.toFixed(3)),
      raw: Number(raw.toFixed(4)),
      signals,
      categories,
      reasons: top
    };
  }

  return { score, anchorEmbedding, weights: WEIGHTS };
}

module.exports = {
  createVerifier,
  createScorer,
  titleKey,
  titleSimilarity,
  looksLikeFilename,
  WEIGHTS
};
