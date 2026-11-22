/* ============================================================================
   arXiv — preprints and the one source that always works without a key.

   Reuses `main/arxiv/atom.js` for parsing rather than re-implementing an Atom
   reader: the portal already has a parser that handles arXiv's namespaces,
   error entries and version suffixes, and two parsers for one feed is how they
   start to disagree.

   Capabilities, honestly: arXiv has search and identifier lookup. It has no
   citation graph and no "cited by" endpoint, so this connector refuses those
   verbs instead of returning an empty list that a UI would render as "no
   citations exist".

   Docs: https://info.arxiv.org/help/api/user-manual.html
   Pacing: arXiv asks for one request every three seconds. That is enforced by
   the domain limiter in main/finder/ratelimit.js, which already carries the
   arxiv.org gap, not by a sleep in this file.
   ========================================================================== */

const { parseFeed } = require('../../arxiv/atom');
const { getText, makeSource, clampLimit, queryText, failed, ok } = require('./common');
const API = 'https://export.arxiv.org/api/query';

/** Quote every term: an unquoted multi-word query is OR-ed by arXiv. */
function quote(term) {
  const clean = String(term || '').replace(/["\\]/g, ' ').trim();
  if (!clean) return '';
  return /[^\w.-]/.test(clean) ? `"${clean}"` : clean;
}

/**
 * Build the `search_query` value.
 *
 * The shape is one OR-group, never a chain of ANDs. arXiv's relevance search
 * already combines fields; `all:"a" AND all:"b" AND ti:"c"` is how a query that
 * works in the portal returns zero rows through the API. The extracted
 * keyphrases are OR-ed together because any one of them is a useful topic, and
 * the anchor title is included as one more alternative rather than as a
 * requirement — a full title is almost never a phrase that appears verbatim in
 * another paper's indexed fields.
 *
 * A category filter is the one thing that is AND-ed, because restricting a
 * topic search to a subject area is a filter, not a keyword.
 */
function searchQuery(params, categories = []) {
  const alternatives = [];
  const terms = Array.isArray(params.terms) ? params.terms.slice(0, 4) : [];
  for (const term of terms) {
    const quoted = quote(term);
    if (quoted) alternatives.push(`all:${quoted}`);
  }
  if (params.title) {
    const quoted = quote(params.title);
    if (quoted) alternatives.push(`ti:${quoted}`);
  }
  if (!alternatives.length) {
    const fallback = quote(queryText(params));
    if (fallback) alternatives.push(`all:${fallback}`);
  }
  if (!alternatives.length) return '';

  const clauses = [alternatives.length > 1 ? `(${alternatives.join(' OR ')})` : alternatives[0]];
  if (Array.isArray(categories) && categories.length) {
    clauses.push(`(${categories.slice(0, 3).map((cat) => `cat:${cat}`).join(' OR ')})`);
  }
  return clauses.join(' AND ');
}

function createArxivSource() {
  return makeSource({
    id: 'arxiv',
    label: 'arXiv',
    tier: 1,
    needs: [],
    home: 'https://arxiv.org',
    note: 'Preprints in physics, mathematics, computer science and related fields.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const id = record.arxivId || record.id;
      return id ? `https://arxiv.org/pdf/${id}.pdf` : null;
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = searchQuery(params, params.arxivCategories || []);
      if (!query) return failed('arxiv', 'invalid', 'no query');

      const url = `${API}?search_query=${encodeURIComponent(query)}`
        + `&start=0&max_results=${limit}`
        + '&sortBy=relevance&sortOrder=descending';

      const res = await getText(ctx, url, { timeoutMs: 20000 });
      if (!res.ok) return failed('arxiv', res.reason);
      try {
        const feed = parseFeed(res.text);
        if (feed.error) return failed('arxiv', 'invalid', feed.error.message);
        return ok('arxiv', feed.entries);
      } catch (err) {
        return failed('arxiv', 'invalid', err && err.message);
      }
    },

    async byIdentifier(ctx, ids = {}) {
      const arxivId = ids.arxivId || (ids.doi && /^10\.48550\/arxiv\./i.test(String(ids.doi))
        ? String(ids.doi).replace(/^10\.48550\/arxiv\./i, '')
        : null);
      if (!arxivId) return null;
      const url = `${API}?id_list=${encodeURIComponent(arxivId)}&max_results=1`;
      const res = await getText(ctx, url, { timeoutMs: 20000 });
      if (!res.ok) return { error: res.reason, record: null };
      try {
        const feed = parseFeed(res.text);
        if (feed.error) return { error: 'invalid', record: null };
        return { error: null, record: feed.entries[0] || null };
      } catch (err) {
        return { error: 'invalid', record: null };
      }
    }
  });
}

module.exports = { createArxivSource, searchQuery, quote };
