/* ============================================================================
   Research Lab: retrieval adapter.

   One narrow surface over the retrieval systems Batch 1 already owns. This
   file adds no index, no HTTP client and no embedding model: it calls the
   universal search service, the research discovery service, the knowledge
   graph and the knowledge-evolution service, then normalises what they return
   into the shapes the research engines consume.

   Two honesty rules govern everything here:

     1. A passage only exists when the index actually returned text for it.
        `snippetHtml` is never used as a quote because it contains <mark>.
     2. A source that fails is reported in `errors`, never replaced with a
        generated record. A partial answer is better than a plausible one.
   ========================================================================== */

const { CEILINGS, clampInt, normalizeText, oneLine, safeJson } = require('./contracts');

const clone = (value) => {
  if (value == null) return value;
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
};

const asArray = (value) => {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  for (const key of ['results', 'hits', 'items', 'records', 'passages', 'nodes', 'edges']) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
};

const isAborted = (signal) => Boolean(signal && signal.aborted);

/**
 * Bridge an AbortSignal-like object into a promise that rejects on abort.
 * The app's services accept a real AbortSignal; tests and callers over IPC
 * pass a plain `{ aborted }` holder, so we support both.
 */
function withAbort(promise, signal) {
  if (!signal || typeof promise !== 'then') return promise;
  if (typeof signal.addEventListener === 'function') {
    let onAbort = null;
    const gate = new Promise((_, reject) => {
      onAbort = () => {
        const err = new Error('Research operation cancelled');
        err.code = 'cancelled';
        reject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([promise, gate]).finally(() => {
      try { signal.removeEventListener('abort', onAbort); } catch (_) {}
    });
  }
  return promise;
}

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function titleOf(record, fallback = '') {
  return oneLine(record && (record.title || record.name || record.label)) || fallback;
}

function authorsOf(record) {
  const authors = record && (record.authors || record.author || record.contributors);
  if (Array.isArray(authors)) {
    return authors.map((a) => (typeof a === 'string' ? a : oneLine(a && (a.name || a.fullName)))).filter(Boolean).join(', ');
  }
  return oneLine(typeof authors === 'string' ? authors : '') || '';
}

function pageOf(hit) {
  const page = hit && (hit.page != null ? hit.page : (hit.location && hit.location.page));
  const n = Number(page);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function chapterOf(hit) {
  return oneLine(hit && (hit.chapter || hit.section || (hit.location && hit.location.chapter))) || null;
}

function documentIdOf(hit) {
  const raw = hit && (hit.documentId || hit.docId || hit.doc_id || hit.doc);
  if (raw != null && String(raw).startsWith('book:')) return String(raw).slice(5);
  const numeric = hit && (hit.id != null ? hit.id : (hit.bookId != null ? hit.bookId : hit.book_id));
  if (numeric != null && String(numeric) !== '') return String(numeric);
  return raw == null ? null : String(raw);
}

function identifierOf(record) {
  if (!record || typeof record !== 'object') return null;
  for (const key of ['doi', 'arxivId', 'arxiv_id', 'openalexId', 'openalex_id',
    'semanticScholarId', 'paperId', 'pmid', 'pmcid', 'canonicalKey', 'id']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function urlOf(record) {
  if (!record || typeof record !== 'object') return null;
  for (const key of ['url', 'landingUrl', 'pdfUrl', 'externalUrl', 'source_url']) {
    const value = record[key];
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value;
  }
  return null;
}

function errorEntry(source, err) {
  return {
    source: String(source || 'unknown'),
    message: oneLine((err && err.message) || err) || 'The source did not answer.',
    code: (err && err.code) || 'source_error'
  };
}

function createLabRetrieval(options = {}) {
  const search = options.search || null;
  const research = options.research || null;
  const knowledge = options.knowledge || null;
  const graph = options.graph || null;
  const store = options.store || null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /* ------------------------------- library ------------------------------- */

  async function searchLibrary(query, opts = {}) {
    const errors = [];
    if (!search || typeof search.search !== 'function') {
      return { passages: [], errors: [errorEntry('library-index', 'The search index is not available.')] };
    }
    const limit = clampInt(opts.limit, 1, CEILINGS.passages, 40);
    const documentIds = Array.isArray(opts.documentIds) ? opts.documentIds.filter((id) => id != null).map(String) : [];
    try {
      const filters = documentIds.length ? { ids: documentIds } : {};
      const raw = await withAbort(
        Promise.resolve().then(() => search.search(String(query || ''), filters, {
          limit: Math.min(500, Math.max(limit * 3, 60)),
          signal: opts.signal || undefined
        })),
        opts.signal
      );
      const hits = asArray(raw).slice(0, limit);
      const passages = [];
      for (const hit of hits) {
        if (isAborted(opts.signal)) break;
        let text = oneLine(hit.text || hit.snippet || hit.content || hit.passage);
        if (!text) continue;
        let retrievedText = text;
        // Enrich with the real indexed page text when a page reader exists.
        // Never invent a location to make an enrichment succeed.
        const docId = documentIdOf(hit);
        const page = pageOf(hit);
        if (docId && page && store && typeof store.getBookPageText === 'function') {
          try {
            const full = await Promise.resolve(store.getBookPageText(docId, page));
            if (typeof full === 'string' && full.trim() && full.includes(text.slice(0, 40))) {
              retrievedText = full;
            }
          } catch (_) { /* enrichment is optional */ }
        }
        const documentTitle = titleOf(hit) || (docId ? `Document ${docId}` : 'Untitled document');
        passages.push({
          documentId: docId,
          title: documentTitle,
          author: authorsOf(hit) || null,
          page,
          chapter: chapterOf(hit),
          text,
          score: finite(hit.score != null ? hit.score : hit.relevance, 0),
          source: 'library',
          sourceId: docId ? `book:${docId}` : null,
          location: { documentId: docId, page, chapter: chapterOf(hit) },
          metadata: { retrievedText, indexedAt: hit.indexedAt || null, hit: clone(hit) || {} }
        });
      }
      return { passages, errors };
    } catch (err) {
      if (isAborted(opts.signal)) return { passages: [], errors: [...errors, errorEntry('library-index', 'Cancelled')] };
      log(`[research-lab] library search failed: ${err && err.message}`);
      return { passages: [], errors: [...errors, errorEntry('library-index', err)] };
    }
  }

  /* ------------------------------- external ------------------------------ */

  async function searchExternal(query, opts = {}) {
    const errors = [];
    if (!research || typeof research.search !== 'function') {
      return { records: [], errors: [errorEntry('academic-sources', 'Academic sources are not available.')] };
    }
    const limit = clampInt(opts.limit, 1, CEILINGS.externalResults, 40);
    try {
      const params = {
        query: String(query || ''),
        limit: Math.min(120, Math.max(limit, 30)),
        signal: opts.signal || undefined,
        sources: Array.isArray(opts.sources) && opts.sources.length ? opts.sources.map(String) : undefined
      };
      if (opts.yearFrom != null) params.yearFrom = Number(opts.yearFrom) || undefined;
      if (opts.yearTo != null) params.yearTo = Number(opts.yearTo) || undefined;
      const raw = await withAbort(
        Promise.resolve().then(() => research.search(params)),
        opts.signal
      );
      const failed = Array.isArray(raw && raw.failed) ? raw.failed : [];
      for (const item of failed) {
        errors.push({
          source: oneLine(item.source || item.id || 'source') || 'source',
          message: oneLine(item.reason || item.detail || item.message) || 'The source did not answer.',
          code: item.reason || 'source_error'
        });
      }
      const seen = new Set();
      const records = [];
      for (const item of asArray(raw)) {
        if (isAborted(opts.signal)) break;
        const title = titleOf(item);
        const abstract = oneLine(item.abstract || item.summary || item.description);
        const identifier = identifierOf(item);
        const key = identifier ? `${identifier}|${title.toLowerCase()}` : `${title.toLowerCase()}|${authorsOf(item).toLowerCase()}`;
        if (!title || (seen.has(key) && !identifier)) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        const source = oneLine(item.source || item.sourceId || item.externalSource || 'external');
        const record = {
          id: identifier || `external:${records.length + 1}`,
          source,
          title,
          authors: authorsOf(item),
          year: item.year != null ? String(item.year) : (item.published ? String(item.published).slice(0, 4) : null),
          doi: item.doi || null,
          url: urlOf(item),
          abstract: abstract || null,
          identifier,
          score: finite(item.score != null ? item.score : (item.relevance && item.relevance.score), 0),
          metadata: {
            venue: oneLine(item.venue || item.journal) || null,
            openAccess: Boolean(item.isOpenAccess || item.openAccess),
            source: clone(item) || {}
          }
        };
        records.push(record);
        if (records.length >= limit) break;
      }
      return { records, errors };
    } catch (err) {
      if (isAborted(opts.signal)) return { records: [], errors: [...errors, errorEntry('academic-sources', 'Cancelled')] };
      log(`[research-lab] external search failed: ${err && err.message}`);
      return { records: [], errors: [...errors, errorEntry('academic-sources', err)] };
    }
  }

  /* ----------------------------- document text --------------------------- */

  async function documentText(documentId, opts = {}) {
    if (documentId == null || documentId === '') return null;
    const id = String(documentId).startsWith('book:') ? String(documentId).slice(5) : String(documentId);
    // Prefer the universal index: it is the same text the reader searched.
    if (search && search.db && typeof search.db.prepare === 'function') {
      try {
        const rows = search.db.prepare(
          'SELECT page, text FROM sx_chunk WHERE doc_id IN (?, ?) ORDER BY page ASC, ord ASC LIMIT ?'
        ).all(String(id), `book:${id}`, clampInt(opts.maxChunks, 1, 20000, 6000));
        if (rows && rows.length) {
          const byPage = new Map();
          for (const row of rows) {
            const page = Number(row.page) || 0;
            byPage.set(page, `${byPage.get(page) || ''}${String(row.text || '')}\n`);
          }
          const pages = Array.from(byPage, ([page, text]) => ({ page, text: text.trim() }));
          return { text: pages.map((p) => p.text).join('\n\n'), title: opts.title || null, pages };
        }
      } catch (err) {
        log(`[research-lab] indexed page read failed: ${err && err.message}`);
      }
    }
    // Then try a feature-owned page reader if one was injected.
    if (store && typeof store.getBookPageTexts === 'function') {
      try {
        const pages = await Promise.resolve(store.getBookPageTexts(id, opts));
        if (Array.isArray(pages) && pages.length) {
          return { text: pages.map((p) => String(p.text || '')).join('\n\n'), title: opts.title || null, pages };
        }
      } catch (_) { /* optional */ }
    }
    // An unindexed document is reported as unavailable, never as empty content.
    return null;
  }

  /* ------------------------------- graph --------------------------------- */

  function graphNeighborhood(nodeId, opts = {}) {
    try {
      if (graph && typeof graph.expand === 'function') {
        const raw = graph.expand({ nodeId: String(nodeId), limit: clampInt(opts.limit, 1, 200, 40), edgeKinds: opts.edgeKinds });
        const value = raw && typeof raw.then === 'function' ? null : raw;
        if (value) {
          return {
            nodes: clone(asArray(value.nodes)) ,
            edges: clone(asArray(value.edges)),
            truncated: Boolean(value.truncated)
          };
        }
      }
    } catch (err) {
      log(`[research-lab] graph neighbourhood failed: ${err && err.message}`);
    }
    return { nodes: [], edges: [], truncated: false };
  }

  function knowledgeGaps(topic, opts = {}) {
    try {
      if (!knowledge || typeof knowledge.gaps !== 'function') return { gaps: [], caveat: 'Knowledge evolution is not available.' };
      const raw = knowledge.gaps({ focus: String(topic || ''), limit: clampInt(opts.limit, 1, 100, 20) });
      const value = raw && typeof raw.then === 'function' ? null : raw;
      if (!value) return { gaps: [], caveat: 'Knowledge evolution did not answer synchronously.' };
      const gaps = [];
      for (const item of asArray(value.foundations || value.thinCoverage || value.adjacent || value.gaps || value)) {
        gaps.push({
          id: oneLine(item.id || item.key || item.slug || item.label) || `gap-${gaps.length + 1}`,
          kind: item.kind || 'inferred',
          label: oneLine(item.label || item.title || item.domain || item.name) || '',
          evidence: Array.isArray(item.evidence) ? item.evidence.map((e) => clone(e) || e) : [],
          confidence: item.confidence == null ? null : item.confidence,
          raw: clone(item) || {}
        });
      }
      return { gaps, caveat: oneLine(value.caveat || value.scopeStatement) || 'Derived from the indexed corpus.', confidence: value.confidence || null };
    } catch (err) {
      log(`[research-lab] knowledge gaps failed: ${err && err.message}`);
      return { gaps: [], caveat: 'Knowledge evolution was unavailable for this request.' };
    }
  }

  async function sourceStatus() {
    const out = [];
    try {
      if (research && research.sources) {
        let list = null;
        if (typeof research.sources.capabilities === 'function') {
          list = await Promise.resolve(research.sources.capabilities());
        } else if (typeof research.sources.list === 'function') {
          list = await Promise.resolve(research.sources.list());
        } else if (research.status && typeof research.status === 'function') {
          const status = await Promise.resolve(research.status());
          list = asArray(status && status.sources);
        }
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            out.push({
              id: oneLine(item.id) || 'source',
              label: oneLine(item.label || item.name) || oneLine(item.id) || 'Source',
              ready: Boolean(item.ready),
              configured: Boolean(item.configured),
              enabled: item.enabled !== false
            });
          }
        }
      }
    } catch (err) {
      log(`[research-lab] source status failed: ${err && err.message}`);
    }
    return out;
  }

  return {
    searchLibrary,
    searchExternal,
    documentText,
    graphNeighborhood,
    knowledgeGaps,
    sourceStatus,
    // Exposed for hermetic tests.
    _internals: { asArray, withAbort, documentIdOf, identifierOf, errorEntry }
  };
}

module.exports = { createLabRetrieval };
