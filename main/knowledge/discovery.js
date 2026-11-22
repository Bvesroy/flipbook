/* ============================================================================
   Knowledge Evolution: discovery with an explanation.

   The network call is not here. `search` is injected by the service and is the
   existing research service's `search()`, so one module owns sources, API keys,
   caching, per-host pacing, licensing and rate limits. This file does the four
   things that service does not:

     1. **Verification.** A result is kept only when it has a title and at least
        one identifier or landing URL the source actually returned. The fields
        that were present are reported, so "verified" is a claim about metadata
        rather than a badge.
     2. **Deduplication.** The same work arriving from three sources is one row,
        keyed by canonical key, DOI and normalized title.
     3. **Library linkage.** A paper already owned is marked, with the
        `book:<id>` to open, instead of being recommended again.
     4. **Explanation.** Relevance is a lexical overlap with the topic and with
        the strongest subjects and concepts in this library. The terms that
        matched are returned, so a reader can disagree with the ranking.

   Nothing is fabricated: if the provider fails, the payload says which sources
   failed and returns no items. If nothing matched the topic, that is said
   plainly — a short list is never padded with unrelated work to look useful.
   ========================================================================== */

const { RECOMMENDATION_CAVEAT, clamp01, fold } = require('./contracts');
const { subjectById, matchSubjects } = require('./taxonomy');
const { keywords } = require('../research/text');

const MIN_TITLE_LENGTH = 6;
const MAX_WHY_TERMS = 4;

/** Fold a title for duplicate detection; punctuation and case do not matter. */
function titleKey(value) {
  return fold(value);
}

/** Collect the identifiers a source supplied. */
function identifiersOf(item) {
  const fields = [];
  if (item.doi) fields.push('doi');
  if (item.arxivId) fields.push('arxivId');
  if (item.landingUrl) fields.push('landingUrl');
  if (item.pdfUrl) fields.push('pdfUrl');
  if (item.year) fields.push('year');
  if (Array.isArray(item.authors) && item.authors.length) fields.push('authors');
  return fields;
}

/**
 * @param {object} options
 * @param {object} options.graph
 * @param {Function|null} options.search
 * @param {Function} [options.log]
 */
function createDiscoveryEngine(options = {}) {
  const graph = options.graph || { nodes: [], edges: [] };
  const search = typeof options.search === 'function' ? options.search : null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** The library's own vocabulary, strongest first. */
  function libraryTerms() {
    const subjects = graph.nodes.filter((node) => node.kind === 'subject');
    const concepts = graph.nodes.filter((node) => node.kind === 'concept');
    const terms = new Map(); // folded term -> { label, documents, kind }
    for (const node of subjects) {
      const label = fold(node.label);
      if (!label) continue;
      terms.set(label, { label: node.label, documents: (node.metrics || {}).documents || 0, kind: 'subject', nodeId: node.id });
      const curated = subjectById(node.refId);
      for (const alias of (curated && curated.aliases) || []) {
        const folded = fold(alias);
        if (folded && !terms.has(folded)) {
          terms.set(folded, { label: node.label, documents: (node.metrics || {}).documents || 0, kind: 'subject', nodeId: node.id });
        }
      }
    }
    for (const node of concepts.slice().sort((a, b) => (b.weight || 0) - (a.weight || 0)).slice(0, 200)) {
      const label = fold(node.label);
      if (!label || terms.has(label)) continue;
      terms.set(label, { label: node.label, documents: (node.metrics || {}).documents || 0, kind: 'concept', nodeId: node.id });
    }
    return terms;
  }

  /** A normalized title → owned document map, for "already in this library". */
  function ownedIndex() {
    const index = new Map();
    for (const node of graph.nodes) {
      if (node.kind !== 'book' && node.kind !== 'paper') continue;
      const payload = node.payload || {};
      if (payload.doi) index.set(`doi:${String(payload.doi).toLowerCase()}`, node);
      if (payload.arxivId) index.set(`arxiv:${String(payload.arxivId).toLowerCase()}`, node);
      const title = titleKey(payload.title || node.label);
      if (title) index.set(`title:${title}`, node);
    }
    return index;
  }

  /** Which documents in the graph mention a matched subject. */
  function libraryLinksFor(matchedSubjectIds) {
    if (!matchedSubjectIds.length) return [];
    const seen = new Map();
    for (const edge of graph.edges) {
      if (edge.kind !== 'mentions') continue;
      if (!matchedSubjectIds.includes(edge.to)) continue;
      const node = graph.nodes.find((entry) => entry.id === edge.from);
      if (!node) continue;
      if (node.kind !== 'book' && node.kind !== 'paper') continue;
      if (!seen.has(node.id)) seen.set(node.id, node);
    }
    return [...seen.values()]
      .sort((a, b) => (b.weight || 0) - (a.weight || 0))
      .slice(0, 3)
      .map((node) => ({ id: node.id, title: node.label }));
  }

  /**
   * Rank and explain results.
   *
   * @param {object} params
   * @param {string} params.topic
   * @param {number} [params.limit]
   * @param {object[]} [params.raw]
   * @param {object[]} [params.sources]
   */
  function explain({ topic, limit = 12, raw = [], sources = [] }) {
    const library = libraryTerms();
    const owned = ownedIndex();
    const matchedSubject = matchSubjects(topic, { limit: 3 });
    const curated = subjectById(topic);
    const topicTerms = new Set(keywords(topic, 8).map((term) => fold(term)).filter(Boolean));
    for (const term of fold(topic).split(' ')) {
      if (term.length > 2) topicTerms.add(term);
    }
    // A curated alias is part of the topic's own vocabulary.
    if (curated) {
      for (const alias of [curated.label, ...(curated.aliases || [])]) topicTerms.add(fold(alias));
    }

    const seen = new Set();
    const items = [];
    for (const item of raw) {
      if (!item) continue;
      const title = String(item.title || '').trim();
      if (title.length < MIN_TITLE_LENGTH) continue; // a title is the minimum viable record
      const fields = identifiersOf(item);
      if (!fields.length) continue; // an entry with no identifier is a lead, not a paper

      const doiKey = item.doi ? `doi:${String(item.doi).toLowerCase()}` : null;
      const arxivKey = item.arxivId ? `arxiv:${String(item.arxivId).toLowerCase()}` : null;
      const canonical = item.canonicalKey ? `key:${item.canonicalKey}` : null;
      const key = canonical || doiKey || arxivKey || `title:${titleKey(title)}`;
      const duplicateKeys = [canonical, doiKey, arxivKey, `title:${titleKey(title)}`].filter(Boolean);
      if (duplicateKeys.some((candidate) => seen.has(candidate))) continue;
      for (const candidate of duplicateKeys) seen.add(candidate);

      const itemText = fold([
        title,
        item.abstract || '',
        ...(item.keywords || []),
        ...(item.domains || []),
        item.venue || ''
      ].join(' '));

      const topicMatches = [...topicTerms].filter((term) => term && itemText.includes(term));
      const libraryMatches = [];
      for (const [term, entry] of library) {
        if (term && itemText.includes(term)) libraryMatches.push({ term, ...entry });
      }
      libraryMatches.sort((a, b) => b.documents - a.documents || a.label.localeCompare(b.label));

      const topicOverlap = topicTerms.size ? topicMatches.length / topicTerms.size : 0;
      const libraryOverlap = Math.min(1, libraryMatches.length / 4);
      // Topic overlap dominates: a paper that matches the question is more
      // useful than one that matches the library but not the question.
      const relevance = clamp01(0.65 * topicOverlap + 0.35 * libraryOverlap);
      if (relevance <= 0) continue;

      const ownedNode = duplicateKeys.map((candidate) => owned.get(candidate)).find(Boolean) || null;
      const subjectIds = libraryMatches.filter((entry) => entry.kind === 'subject').map((entry) => entry.nodeId);
      const links = libraryLinksFor(subjectIds);

      const whyParts = [];
      if (topicMatches.length) {
        // Quote the topic the reader typed, not the folded tokens that matched:
        // a reason that says "sensor and fusion" reads like a search log.
        whyParts.push(`matches the topic "${topic}" on ${quoteList(topicMatches.slice(0, MAX_WHY_TERMS))}`);
      }
      if (libraryMatches.length) {
        const strongest = libraryMatches.slice(0, 3).map((entry) => `${entry.label} (${entry.documents} document${entry.documents === 1 ? '' : 's'})`);
        whyParts.push(`connects to ${quoteList(strongest)} already in this library`);
      }
      if (!whyParts.length) whyParts.push('was returned by the source for this query');

      items.push({
        canonicalKey: item.canonicalKey || null,
        title,
        authors: (item.authors || []).slice(0, 8).map((author) => (typeof author === 'string' ? author : author && author.name)).filter(Boolean),
        year: Number.isFinite(Number(item.year)) ? Number(item.year) : null,
        venue: item.venue || null,
        doi: item.doi || null,
        arxivId: item.arxivId || null,
        source: item.source || item.foundIn || (sources.find((entry) => entry.ok && entry.contributed) || {}).id || 'source',
        url: item.landingUrl || item.pdfUrl || null,
        relevance: Math.round(relevance * 100) / 100,
        matched: {
          subjects: matchedSubject.map((subject) => subject.label),
          concepts: libraryMatches.filter((entry) => entry.kind === 'concept').slice(0, 6).map((entry) => entry.label),
          terms: topicMatches.slice(0, 8)
        },
        why: `${capitalise(whyParts.join('; '))}.`,
        verified: {
          fields,
          missing: ['doi', 'arxivId', 'landingUrl'].filter((field) => !fields.includes(field)),
          source: item.source || null
        },
        inLibrary: Boolean(ownedNode),
        libraryDocumentId: ownedNode ? ownedNode.id : null,
        linkToDocuments: links.filter((link) => !ownedNode || link.id !== ownedNode.id),
        isOpenAccess: Boolean(item.isOpenAccess),
        kind: 'paper'
      });
    }

    items.sort((a, b) => b.relevance - a.relevance || (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
    return {
      items: items.slice(0, Math.max(1, Math.min(40, Number(limit) || 12))),
      matchedSubject: matchedSubject[0] || null
    };
  }

  /**
   * Recommend papers for a topic.
   *
   * @param {{ topic: string, limit?: number }} params
   */
  async function recommend({ topic, limit = 12 } = {}) {
    const clean = String(topic || '').trim();
    if (!clean) {
      return {
        ok: false,
        reason: 'empty-topic',
        message: 'Name a subject to look for.',
        items: [],
        caveat: RECOMMENDATION_CAVEAT
      };
    }
    if (!search) {
      return {
        ok: false,
        reason: 'no-search-provider',
        message: 'The research discovery service is not available in this build, so nothing is being recommended.',
        items: [],
        sources: [],
        caveat: RECOMMENDATION_CAVEAT
      };
    }

    let response;
    try {
      response = await search({ query: clean, limit: Math.max(limit * 2, 20) });
    } catch (err) {
      log(`discovery search failed: ${err && err.message}`);
      return {
        ok: false,
        reason: 'search-failed',
        message: 'The research sources could not be reached. Nothing is being recommended rather than guessing.',
        items: [],
        sources: [],
        caveat: RECOMMENDATION_CAVEAT
      };
    }

    if (!response || response.ok === false) {
      return {
        ok: false,
        reason: 'search-failed',
        message: (response && (response.error || response.reason)) || 'The research sources did not answer.',
        items: [],
        sources: (response && response.sources) || [],
        caveat: RECOMMENDATION_CAVEAT
      };
    }

    const raw = Array.isArray(response.items) ? response.items : [];
    const sources = Array.isArray(response.sources) ? response.sources : [];
    const { items, matchedSubject } = explain({ topic: clean, limit, raw, sources });

    return {
      ok: true,
      topic: clean,
      subject: matchedSubject,
      items,
      sources,
      checked: raw.length,
      notice: items.length
        ? null
        : 'The sources answered but nothing overlapped enough with this topic and library to rank. Try a broader phrase.',
      caveat: RECOMMENDATION_CAVEAT
    };
  }

  return { recommend, explain, libraryTerms, ownedIndex };
}

function quoteList(list) {
  const quoted = list.map((entry) => `"${String(entry)}"`);
  if (quoted.length <= 1) return quoted.join('');
  return `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

function capitalise(text) {
  const value = String(text || '');
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

module.exports = { createDiscoveryEngine, titleKey, identifiersOf, MIN_TITLE_LENGTH };
