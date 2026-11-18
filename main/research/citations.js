/* ============================================================================
   Research Discovery: citation intelligence.

   The single most important rule in this file: **a citation is a fact and a
   similarity is an inference, and they are never stored, counted or displayed as
   the same thing.**

   Semantic Scholar, OpenAlex and Crossref return references and citations. Those
   produce `cites` / `cited-by` edges. When two papers merely *look* alike, that
   produces a `semantic` edge with a strength and no claim of a citation. When two
   papers cite the same third paper, that is a `shared-reference` edge — a real
   bibliographic fact, but not a direct citation either.

   Conflating those three is how "citation-based exploration" tools end up
   claiming a paper "is cited by" something that has never heard of it. The
   `kind` field exists so the graph view can draw them differently and so a user
   who asks "does this paper actually cite that one?" gets a truthful answer.

   Resolution: most references arrive as a bare DOI or a title string. Each is
   matched to a canonical paper record — by DOI, then arXiv id, then title — and
   only the matched records become nodes. An unmatched reference is kept as a
   *stub* node with `resolved: false` so the count is honest without pretending
   the app can open it.
   ========================================================================== */

const { canonicalKeyFor, compare } = require('./dedupe');
const { normalizeDoi, normalizeArxivId } = require('../finder/identifiers');
const { normalizeTitle, jaccard, tokenize, isContentWord, stem } = require('./text');

/** The kinds that represent a bibliographic fact rather than an inference. */
const FACTUAL_KINDS = new Set(['cites', 'cited-by']);

/**
 * @param {object} options
 * @param {object} options.registry  - createSourceRegistry()
 * @param {Function} [options.now]
 */
function createCitationEngine(options = {}) {
  const registry = options.registry;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  // Both keys are accepted because callers reasonably reach for either name.
  const normalizeRecord = options.normalize || options.normalizeRecord || null;

  /** Index known papers by every identifier they carry, for reference resolution. */
  function buildIndex(papers = []) {
    const byDoi = new Map();
    const byArxiv = new Map();
    const byTitle = new Map();
    for (const paper of papers) {
      if (!paper) continue;
      const doi = normalizeDoi(paper.doi);
      const arxivId = normalizeArxivId(paper.arxivId);
      const title = normalizeTitle(paper.title);
      if (doi) byDoi.set(doi, paper);
      if (arxivId) byArxiv.set(arxivId, paper);
      if (title) byTitle.set(title, paper);
    }
    return { byDoi, byArxiv, byTitle, papers };
  }

  /**
   * Turn raw connector records into normalised papers, hydrating the thin ones.
   *
   * OpenCitations and similar identifier-only indexes return a DOI and nothing
   * else. Dropping them would under-report citations; inventing titles would be
   * fabrication. So each titleless record is sent through the registry's
   * hydrator (Crossref first), and anything that cannot be hydrated is kept with
   * `unhydrated: true` so the UI can show a DOI instead of a fake title.
   *
   * @param {object} ctx
   * @param {object[]} rawRecords
   * @param {{ hydrateLimit?: number }} [options]
   */
  async function materialize(ctx, rawRecords, options = {}) {
    if (!normalizeRecord) return { papers: [], unhydrated: [] };
    const withTitle = [];
    const thin = [];
    for (const record of rawRecords) {
      if (!record) continue;
      if (record.title) withTitle.push(record);
      else if (record.doi) thin.push(record);
    }

    const papers = [];
    for (const record of withTitle) {
      const paper = normalizeRecord(record, { source: record.source });
      if (paper && paper.title) papers.push(paper);
    }

    if (thin.length && typeof registry.hydrate === 'function') {
      const hydrated = await registry.hydrate(ctx, thin, { limit: options.hydrateLimit || 12 });
      for (const record of hydrated) {
        const paper = normalizeRecord(record, { source: record.hydratedBy || record.source });
        if (!paper) continue;
        if (!paper.title) {
          // Keep the identity, not a placeholder title.
          papers.push({ ...paper, title: null, unhydrated: true });
          continue;
        }
        papers.push(paper);
      }
    } else {
      for (const record of thin) {
        const paper = normalizeRecord(record, { source: record.source });
        if (paper) papers.push({ ...paper, title: null, unhydrated: true });
      }
    }

    return { papers, unhydrated: papers.filter((paper) => paper.unhydrated) };
  }

  /**
   * Resolve one reference to a canonical paper, or return a stub.
   *
   * A stub is not a failure: it is the honest representation of "this paper is
   * referenced, and we do not have a record for it". Inventing a node with a
   * plausible year would be worse.
   */
  function resolveReference(reference, index) {
    if (!reference) return null;
    const doi = normalizeDoi(reference.doi);
    if (doi) {
      const hit = index.byDoi.get(doi);
      if (hit) return { resolved: true, paper: hit, key: canonicalKeyFor(hit) };
    }
    const arxivId = normalizeArxivId(reference.arxivId);
    if (arxivId) {
      const hit = index.byArxiv.get(arxivId);
      if (hit) return { resolved: true, paper: hit, key: canonicalKeyFor(hit) };
    }
    const title = normalizeTitle(reference.title);
    if (title) {
      const exact = index.byTitle.get(title);
      if (exact) return { resolved: true, paper: exact, key: canonicalKeyFor(exact) };
      // Fuzzy: a reference list often truncates or re-cases a title. Require a
      // high overlap so a stub is not attached to the wrong paper.
      const wanted = new Set(tokenize(title).filter(isContentWord).map(stem));
      let best = null;
      for (const paper of index.papers) {
        const candidateTitle = normalizeTitle(paper.title);
        if (!candidateTitle) continue;
        const similarity = jaccard(wanted, new Set(tokenize(candidateTitle).filter(isContentWord).map(stem)));
        if (similarity >= 0.9 && (!best || similarity > best.similarity)) best = { paper, similarity };
      }
      if (best) return { resolved: true, paper: best.paper, key: canonicalKeyFor(best.paper), fuzzy: true };
    }
    // A stub keeps whatever identity the reference had.
    const stubKey = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : title ? `ref:${title}` : null;
    if (!stubKey) return null;
    return {
      resolved: false,
      key: stubKey,
      paper: {
        canonicalKey: stubKey,
        title: reference.title || (doi ? `DOI ${doi}` : arxivId || stubKey),
        doi: doi || null,
        arxivId: arxivId || null,
        authors: [],
        year: Number(reference.year) || null,
        domains: [],
        sources: [],
        isOpenAccess: false,
        stub: true
      }
    };
  }

  /**
   * Ask every capable source for backward citations (references).
   *
   * @param {object} ctx
   * @param {object} ids
   * @param {{ limit?: number, known?: object[], sourceTitle?: string }} [opts]
   */
  async function backward(ctx, ids, opts = {}) {
    const limit = Number(opts.limit) || 40;
    const known = opts.known || [];
    const index = buildIndex(known);

    const run = await registry.run('references', ctx, { ...ids, limit }, { limit: 4 });
    const resolved = [];
    const stubs = [];
    const seen = new Set();

    // 1. Source-provided reference records (Semantic Scholar, OpenAlex,
    //    OpenCitations). Thin identifier-only records are hydrated first.
    const materialized = await materialize(ctx, run.records, { hydrateLimit: 12 });
    for (const paper of materialized.papers) {
      if (paper.unhydrated) {
        const stub = { resolved: false, key: canonicalKeyFor(paper), paper: { ...paper, stub: true }, via: 'source' };
        if (seen.has(stub.key)) continue;
        seen.add(stub.key);
        stubs.push(stub);
        continue;
      }
      const key = canonicalKeyFor(paper);
      if (key && seen.has(`p:${key}`)) continue;
      if (key) seen.add(`p:${key}`);
      resolved.push({ resolved: true, paper, key, via: 'source' });
    }

    // 2. References listed on the anchor paper itself (paper_meta / Crossref
    //    references / an extracted PDF bibliography). These are the most reliable
    //    and are resolved against whatever the app already knows.
    for (const reference of opts.references || []) {
      const entry = resolveReference(reference, index);
      if (!entry) continue;
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      if (entry.resolved) resolved.push({ ...entry, via: 'anchor-list' });
      else stubs.push(entry);
    }

    return {
      ok: true,
      citations: resolved.slice(0, limit),
      stubs: stubs.slice(0, limit),
      total: resolved.length + stubs.length,
      sources: run.results,
      failed: run.failed
    };
  }

  /**
   * Ask every capable source for forward citations ("cited by").
   *
   * @param {object} ctx
   * @param {object} ids
   * @param {{ limit?: number, recent?: number }} [opts]
   */
  async function forward(ctx, ids, opts = {}) {
    const limit = Number(opts.limit) || 60;
    const run = await registry.run('citations', ctx, { ...ids, limit, recent: opts.recent }, { limit: 4 });
    const out = [];
    const seen = new Set();

    const materialized = await materialize(ctx, run.records, { hydrateLimit: 12 });
    for (const paper of materialized.papers) {
      if (paper.unhydrated) continue; // a bare DOI is not a citation card
      const key = canonicalKeyFor(paper);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      out.push({ resolved: true, paper, key, via: paper.sources && paper.sources[0] ? paper.sources[0].id : 'citations' });
    }

    // Most recent first: forward citations are useful in date order.
    out.sort((a, b) => (Number(b.paper.year) || 0) - (Number(a.paper.year) || 0));
    return {
      ok: true,
      citations: out.slice(0, limit),
      total: out.length,
      sources: run.results,
      failed: run.failed
    };
  }

  /**
   * Everything the graph needs about one paper's neighbourhood.
   *
   * @param {object} ctx
   * @param {object} anchor - the normalised paper
   * @param {{ limit?: number, known?: object[] }} [opts]
   */
  async function neighbourhood(ctx, anchor, opts = {}) {
    if (!anchor) return { ok: false, reason: 'no-document', edges: [], nodes: [] };
    const ids = identifiersOf(anchor);
    const [back, fwd] = await Promise.all([
      backward(ctx, ids, { limit: opts.limit || 40, known: opts.known || [], references: anchor.references || [] }),
      forward(ctx, ids, { limit: opts.limit || 60, recent: opts.recent })
    ]);

    const anchorKey = canonicalKeyFor(anchor);
    const nodes = new Map();
    const edges = [];
    const addNode = (key, paper, extra = {}) => {
      if (!key) return;
      const existing = nodes.get(key);
      if (existing) { Object.assign(existing, extra); return; }
      nodes.set(key, { key, paper, ...extra });
    };

    addNode(anchorKey, anchor, { role: 'anchor' });
    for (const entry of back.citations) {
      addNode(entry.key, entry.paper, { role: 'reference' });
      edges.push({ from: anchorKey, to: entry.key, kind: 'cites', strength: 1, evidence: 'reference list' });
    }
    for (const entry of back.stubs) addNode(entry.key, entry.paper, { role: 'reference', stub: true });
    for (const entry of fwd.citations) {
      addNode(entry.key, entry.paper, { role: 'citation' });
      edges.push({ from: entry.key, to: anchorKey, kind: 'cites', strength: 1, evidence: 'citing paper' });
    }

    // Shared references: two neighbours that both cite the same work are related,
    // and that relationship is a bibliographic fact worth drawing.
    const referenceSets = new Map();
    for (const entry of back.citations) {
      const refs = new Set((entry.paper.references || []).map((reference) => normalizeDoi(reference.doi) || normalizeTitle(reference.title)).filter(Boolean));
      if (refs.size) referenceSets.set(entry.key, refs);
    }
    const keys = [...referenceSets.keys()];
    for (let i = 0; i < keys.length; i += 1) {
      for (let j = i + 1; j < keys.length; j += 1) {
        const shared = jaccard(referenceSets.get(keys[i]), referenceSets.get(keys[j]));
        if (shared < 0.15) continue;
        edges.push({
          from: keys[i],
          to: keys[j],
          kind: 'shared-reference',
          strength: Number(shared.toFixed(3)),
          evidence: `${Math.round(shared * 100)}% reference overlap`
        });
      }
    }

    return {
      ok: true,
      anchorKey,
      nodes: [...nodes.values()],
      edges,
      backward: back,
      forward: fwd,
      sources: [...back.sources, ...fwd.sources],
      failed: [...back.failed, ...fwd.failed]
    };
  }

  /** The identifiers a connector needs, from a normalised paper. */
  function identifiersOf(paper = {}) {
    return {
      doi: normalizeDoi(paper.doi) || null,
      arxivId: normalizeArxivId(paper.arxivId) || null,
      pmid: paper.pmid || null,
      pmcid: paper.pmcid || null,
      openalexId: paper.openalexId || null,
      semanticScholarId: paper.semanticScholarId || null
    };
  }

  /**
   * Doorway check: does paper A actually cite paper B?
   *
   * Used by the UI's "is this a real citation?" affordance, and by the analyst
   * when a reader asks whether two papers are connected.
   */
  function isCitedBy(a, b) {
    const bDoi = normalizeDoi(b && b.doi);
    const bTitle = normalizeTitle(b && b.title);
    for (const reference of (a && a.references) || []) {
      const doi = normalizeDoi(reference.doi);
      if (doi && bDoi && doi === bDoi) return { yes: true, kind: 'doi' };
      const title = normalizeTitle(reference.title);
      if (title && bTitle && title === bTitle) return { yes: true, kind: 'title' };
    }
    return { yes: false };
  }

  return { backward, forward, neighbourhood, materialize, identifiersOf, isCitedBy, buildIndex, resolveReference, FACTUAL_KINDS };
}

module.exports = { createCitationEngine, FACTUAL_KINDS };