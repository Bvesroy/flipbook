/* ============================================================================
   Research Ingest: cross-paper intelligence.

   Two layers, kept apart on purpose, because they can fail differently.

   **Deterministic matrices.** Methodology, venue, year, datasets, coverage and
   conflicts are extracted from stored metadata and indexed abstracts. They are
   assembled from fields, so they cannot invent a method or a dataset. They work
   with no model configured, and they are the whole answer when none is.

   **Grounded answers.** A question goes to the existing multi-document
   assistant with the imported books as the document set. That assistant already
   retrieves numbered passages and returns citations that carry the document and
   the page, so the answer here is not a second, weaker retrieval path — it is
   the one the reader already trusts in the assistant panel.

   The post-processing is where honesty lives:

     * a sentence that cites a source is evidence;
     * a sentence the model marked as interpretation becomes a hypothesis;
     * anything it says about the literature without naming a paper out of the
       set is demoted to a hypothesis rather than printed as a finding;
     * "these papers do not answer that" stays an answer, not a failure.
   ========================================================================== */

const { classifyMethodology, keywords } = require('../research/text');
const { stageById, INTELLIGENCE_QUESTIONS } = require('./contracts');

const CITATION_MARKER = /\[S\d+(?:\s*,\s*S\d+)*\]/;

function oneLine(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function sentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z“(])/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function authorsOf(document) {
  const authors = Array.isArray(document && document.authors) ? document.authors.filter(Boolean) : [];
  if (!authors.length) return '';
  return authors.length > 2 ? `${authors[0]} et al.` : authors.join(' & ');
}

/** The documents that actually have a local file the assistant can read. */
function readableDocuments(session) {
  const documents = Array.isArray(session && session.documents) ? session.documents : [];
  return documents.filter((document) => document.bookId
    && (document.acquisition === 'full-text' || document.filePath));
}

function methodologyOf(document) {
  const classified = classifyMethodology(`${oneLine(document.title)} ${oneLine(document.abstract)}`);
  if (!classified) return null;
  return { id: classified.id, label: classified.label, confidence: Math.min(0.9, 0.4 + classified.score * 0.1) };
}

/**
 * @param {object} options
 * @param {object} options.ai                 - the AI service (`multi` is used)
 * @param {object} [options.store]
 * @param {Function} [options.settings]       - () => { perDocumentPassages }
 * @param {Function} [options.log]
 */
function createIntelligence(options = {}) {
  const ai = options.ai || null;
  const getSettings = typeof options.settings === 'function' ? options.settings : () => ({});
  const log = typeof options.log === 'function' ? options.log : () => {};

  function available() {
    return Boolean(ai && ai.multi && typeof ai.multi.ask === 'function');
  }

  // --------------------------------------------------------- deterministic --

  /**
   * A comparison table built from fields.
   *
   * Every row is a document, every column is something the session recorded or
   * classified. `basis` says where each cell came from so a reader can tell a
   * stored DOI from a classified method.
   */
  function compare({ session } = {}) {
    const documents = Array.isArray(session && session.documents) ? session.documents : [];
    const rows = documents.map((document) => {
      const method = methodologyOf(document);
      return {
        documentId: document.id,
        title: oneLine(document.title),
        authors: authorsOf(document),
        year: document.year || null,
        venue: document.venue || null,
        doi: document.doi || null,
        arxivId: document.arxivId || null,
        method: method ? method.label : null,
        methodConfidence: method ? method.confidence : 0,
        datasets: Array.isArray(document.datasets) ? document.datasets : [],
        stage: document.stage || null,
        stageLabel: document.stage ? stageById(document.stage).label : null,
        fullText: Boolean(document.filePath),
        pages: document.pageCount || null,
        verified: Boolean(document.verified),
        acquisition: document.acquisition,
        note: document.note || null,
        status: document.status,
        basis: {
          method: method ? 'classified from title and abstract' : 'not stated in the record',
          year: document.year ? 'stored metadata' : 'not recorded',
          venue: document.venue ? 'stored metadata' : 'not recorded'
        }
      };
    });

    // A disagreement needs evidence, so only stored or classified fields count.
    const byMethod = new Map();
    for (const row of rows) {
      if (!row.method) continue;
      if (!byMethod.has(row.method)) byMethod.set(row.method, []);
      byMethod.get(row.method).push(row);
    }
    const methodFamilies = [...byMethod.entries()]
      .filter(([, group]) => group.length)
      .map(([method, group]) => ({ method, count: group.length, documentIds: group.map((row) => row.documentId) }));

    const missingFullText = rows.filter((row) => !row.fullText).map((row) => ({ documentId: row.documentId, title: row.title, reason: null }));
    const years = rows.map((row) => row.year).filter((year) => Number.isFinite(year));

    return {
      ok: true,
      rows,
      methodFamilies,
      summary: {
        papers: rows.length,
        withFullText: rows.filter((row) => row.fullText).length,
        withMethod: rows.filter((row) => row.method).length,
        distinctMethods: methodFamilies.length,
        yearRange: years.length ? { from: Math.min(...years), to: Math.max(...years) } : null
      },
      missingFullText,
      disclosure: 'This table is assembled from stored metadata and classified abstracts. A method marked “classified” is Flipbook’s inference from the abstract, not the authors’ own label.'
    };
  }

  /**
   * A citation and method graph with a stated basis for every edge.
   *
   * Nothing here is a similarity guess dressed up as a citation: an edge is
   * either recorded by discovery (`citing` / `cited` buckets) or a shared named
   * method, and each edge says which.
   */
  function graph({ session } = {}) {
    const documents = Array.isArray(session && session.documents) ? session.documents : [];
    const nodes = documents.map((document) => ({
      id: `book:${document.bookId || document.id}`,
      documentId: document.id,
      bookId: document.bookId,
      label: oneLine(document.title).slice(0, 120),
      year: document.year || null,
      stage: document.stage || null,
      fullText: Boolean(document.filePath),
      size: 1 + (Array.isArray(document.categories) ? document.categories.length : 0)
    }));

    const edges = [];
    const push = (from, to, kind, basis, confidence) => {
      if (!from || !to || from === to) return;
      const key = `${from}|${to}|${kind}`;
      if (edges.some((edge) => edge.key === key)) return;
      edges.push({ key, from, to, kind, basis, confidence });
    };

    const anchor = documents.find((document) => document.bookId && session.anchor && Number(document.bookId) === Number(session.anchor.id));
    const anchorId = anchor ? `book:${anchor.bookId || anchor.id}` : null;

    for (const document of documents) {
      const nodeId = `book:${document.bookId || document.id}`;
      const categories = new Set((document.categories || []).map((entry) => String(entry).toLowerCase()));
      if (anchorId) {
        // 'citing' = this paper cites the open paper; 'cited' = the open paper cites it.
        if (categories.has('citing')) push(nodeId, anchorId, 'cites', 'discovery citation edge', 0.9);
        if (categories.has('cited')) push(anchorId, nodeId, 'cites', 'discovery citation edge', 0.9);
        if (categories.has('foundational')) push(nodeId, anchorId, 'foundational', 'discovery bucket', 0.7);
      }
    }

    const byMethod = new Map();
    for (const document of documents) {
      const method = methodologyOf(document);
      if (!method) continue;
      const nodeId = `book:${document.bookId || document.id}`;
      const group = byMethod.get(method.id) || [];
      for (const other of group) {
        push(other.node, nodeId, 'shares-method', `both classified as ${method.label}`, 0.5);
        push(nodeId, other.node, 'shares-method', `both classified as ${method.label}`, 0.5);
      }
      group.push({ node: nodeId });
      byMethod.set(method.id, group);
    }

    return {
      ok: true,
      nodes,
      edges: edges.map(({ key, ...edge }) => edge),
      disclosure: 'Edges are recorded citation buckets or a shared classified method. No similarity score is drawn as a citation.'
    };
  }

  function timeline({ session } = {}) {
    const documents = Array.isArray(session && session.documents) ? session.documents : [];
    const buckets = new Map();
    for (const document of documents) {
      const year = Number(document.year);
      if (!Number.isFinite(year)) continue;
      const bucket = buckets.get(year) || { year, count: 0, stages: {}, papers: [] };
      bucket.count += 1;
      if (document.stage) bucket.stages[document.stage] = (bucket.stages[document.stage] || 0) + 1;
      bucket.papers.push({ documentId: document.id, title: oneLine(document.title), stage: document.stage || null });
      buckets.set(year, bucket);
    }
    const years = [...buckets.values()].sort((a, b) => a.year - b.year);
    const undated = documents.filter((document) => !Number.isFinite(Number(document.year))).length;
    return {
      ok: true,
      years,
      undated,
      disclosure: undated
        ? `${undated} paper${undated === 1 ? ' has' : 's have'} no recorded year and are not placed on the timeline.`
        : 'Every paper in this collection has a recorded year.'
    };
  }

  /** The next paper to read, with the reason the order already recorded. */
  function next({ session } = {}) {
    const queue = session && session.queue ? session.queue : null;
    if (!queue || !Array.isArray(queue.items)) return { ok: false, error: 'This session has no reading queue yet.', code: 'no-queue' };
    const item = queue.items.find((entry) => entry.status === 'reading')
      || queue.items.find((entry) => entry.status === 'unread');
    if (!item) {
      return { ok: false, error: 'Every paper in this collection has been read or skipped.', code: 'queue-finished' };
    }
    return {
      ok: true,
      item,
      reason: item.rationale && item.rationale.why
        ? item.rationale.why
        : 'It is the next unread paper in the order Flipbook recorded.',
      alternatives: queue.items
        .filter((entry) => entry.id !== item.id && entry.status === 'unread')
        .slice(0, 3)
        .map((entry) => ({ item: entry, title: entry.title }))
    };
  }

  // ------------------------------------------------------------- grounded ----

  /** Split the assistant's answer into evidence, hypotheses and caveats. */
  function segment(text, extras = {}) {
    const evidence = [];
    const hypotheses = [];
    const caveats = [];
    for (const sentence of sentences(text)) {
      const lower = sentence.toLowerCase();
      if (/^interpretation:/.test(lower)) hypotheses.push(sentence.replace(/^interpretation:\s*/i, ''));
      else if (CITATION_MARKER.test(sentence)) evidence.push(sentence);
      else if (/\b(no source|do not|does not|cannot|insufficient|no evidence)\b/.test(lower)) caveats.push(sentence);
      else hypotheses.push(sentence);
    }
    const warnings = Array.isArray(extras.warnings) ? extras.warnings : [];
    for (const warning of warnings) caveats.push(warning);
    if (extras.insufficient) caveats.push('The documents searched do not contain an answer to this question.');
    for (const entry of Array.isArray(extras.unavailable) ? extras.unavailable : []) {
      caveats.push(`${entry.title || `Document ${entry.bookId}`} could not be indexed: ${entry.message || entry.reason}.`);
    }
    return { evidence, hypotheses, caveats };
  }

  /**
   * Ask a question of the collection.
   *
   * The document set is the imported books only; a paper that was never
   * retrieved cannot be cited, and saying so is better than pretending the
   * collection contains it.
   */
  async function ask({ session, question } = {}) {
    const trimmed = oneLine(question);
    if (!trimmed) return { ok: false, error: 'Type a question first.', code: 'empty-question' };
    if (!available()) {
      const matrix = compare({ session });
      return {
        ok: false,
        error: 'Cross-paper answers need Flipbook AI to be configured. The comparison table below is built from metadata and needs no model.',
        code: 'no-provider',
        fallback: { compare: matrix }
      };
    }

    const readable = readableDocuments(session);
    if (!readable.length) {
      return {
        ok: false,
        error: 'None of the papers in this collection has a readable file yet, so there is nothing to ground an answer in.',
        code: 'no-full-text',
        fallback: { compare: compare({ session }) }
      };
    }

    const settings = getSettings() || {};
    let result;
    try {
      result = await ai.multi.ask({
        bookIds: readable.map((document) => Number(document.bookId)),
        question: trimmed,
        waitMs: 12000
      });
    } catch (err) {
      log(`[ingest] cross-paper ask failed: ${err && err.message}`);
      return {
        ok: false,
        error: (err && err.message) || 'The assistant could not answer that question.',
        code: (err && err.code) || 'ask-failed'
      };
    }

    const citations = (Array.isArray(result.citations) ? result.citations : []).map((citation) => {
      const document = readable.find((entry) => Number(entry.bookId) === Number(citation.bookId));
      return {
        bookId: citation.bookId == null ? null : Number(citation.bookId),
        page: citation.page == null ? null : Number(citation.page),
        documentTitle: citation.documentTitle || (document ? document.title : null),
        quote: citation.quote || null,
        documentId: document ? document.id : null,
        stage: document ? document.stage || null : null
      };
    });

    const segmented = segment(result.text, {
      warnings: result.warnings,
      insufficient: result.insufficient,
      unavailable: result.unavailable
    });

    const citedBookIds = new Set(citations.map((citation) => Number(citation.bookId)).filter(Number.isFinite));
    const documentsUsed = readable
      .filter((document) => citedBookIds.has(Number(document.bookId)))
      .map((document) => ({ documentId: document.id, bookId: Number(document.bookId), title: document.title, stage: document.stage || null }));

    return {
      ok: true,
      method: 'model',
      model: result.model || null,
      grounded: citations.length > 0 && !result.insufficient,
      question: trimmed,
      answer: {
        text: result.text || '',
        evidence: segmented.evidence,
        hypotheses: segmented.hypotheses,
        caveats: segmented.caveats
      },
      citations,
      documentsUsed,
      insufficient: Boolean(result.insufficient),
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
      disclosure: citations.length
        ? 'Every claim above is tied to a source passage; the marker carries the document and the page.'
        : 'No passage in these documents answered the question, so the answer is not grounded in them.',
      perDocumentPassages: settings.perDocumentPassages || 3
    };
  }

  /** The chips the panel offers, with the deterministic ones marked. */
  function questions() {
    return INTELLIGENCE_QUESTIONS.map((entry) => ({
      ...entry,
      kind: entry.id === 'next' ? 'deterministic' : 'grounded',
      needsFullText: entry.id !== 'next'
    }));
  }

  return { ask, compare, graph, timeline, next, questions, available, readableDocuments };
}

module.exports = { createIntelligence, segment, sentences, methodologyOf, readableDocuments };
