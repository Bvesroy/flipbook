/* ============================================================================
   OpenAlex — the broadest scholarly index, and the citation graph.

   OpenAlex indexes ~250M works with a citation graph (via `filter=cites:`) and
   does not need a key. That combination — wide coverage plus citations without
   a credential — is why it and Semantic Scholar are the two sources the ranking
   engine treats as citation authorities rather than just discovery feeds.

   OpenAlex returns abstracts as an `abstract_inverted_index`, which the
   normaliser reassembles. The `select` query keeps responses small: a discovery
   run asks for scores of records, and unselected fields are bytes the app then
   discards.

   Docs: https://docs.openalex.org
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api.openalex.org/works';

/**
 * OpenAlex pauses anonymous search under load and answers 503 with an
 * explanation. A free `api_key` restores it, so when the reader has one in the
 * Keychain it is appended to every request.
 */
function withKey(ctx, url) {
  const key = ctx.secrets && (ctx.secrets.openalex || ctx.secrets.openalexApiKey);
  if (!key) return url;
  return `${url}${url.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`;
}

const SELECT = [
  'id', 'doi', 'title', 'display_name', 'publication_year', 'publication_date',
  'abstract_inverted_index', 'authorships', 'cited_by_count', 'referenced_works_count',
  'primary_location', 'best_oa_location', 'open_access', 'topics', 'concepts',
  'type', 'language', 'ids', 'referenced_works', 'license'
].join(',');


/** Turn a `suggested` OpenAlex "search as concepts" request into a query string. */
function conceptsQuery(params = {}) {
  const domains = Array.isArray(params.domains) ? params.domains : [];
  if (!domains.length) return '';
  return `&filter=topics.id:${domains.slice(0, 5).map((id) => id.replace(/^t/, '')).join('|')}`;
}

function mapWork(work) {
  if (!work || !work.title) return null;
  const primary = work.primary_location || null;
  const source = primary && primary.source ? primary.source : null;
  const best = work.best_oa_location || null;
  return {
    openalexId: work.id ? String(work.id).replace(/^https?:\/\/openalex\.org\//i, '') : null,
    ids: work.ids,
    doi: work.doi,
    title: work.title,
    display_name: work.display_name,
    abstract_inverted_index: work.abstract_inverted_index,
    publication_year: work.publication_year,
    publication_date: work.publication_date,
    cited_by_count: work.cited_by_count,
    referenced_works_count: work.referenced_works_count,
    venue: source && source.display_name ? source.display_name : null,
    publisher: source && source.host_organization_name ? source.host_organization_name : null,
    authors: (work.authorships || []).map((entry) => ({ name: entry.author && entry.author.display_name })),
    institutions: [...new Set((work.authorships || []).flatMap((entry) => (entry.institutions || []).map((institution) => institution && institution.display_name)).filter(Boolean))],
    primary_location: work.primary_location,
    best_oa_location: best,
    open_access: work.open_access,
    topics: (work.topics || []).map((topic) => ({ display_name: topic.display_name })),
    concepts: (work.concepts || []).map((concept) => ({ display_name: concept.display_name, score: concept.score })),
    type: work.type,
    language: work.language,
    license: work.license,
    references: work.referenced_works || null
  };
}

function createOpenAlexSource() {
  return makeSource({
    id: 'openalex',
    label: 'OpenAlex',
    tier: 1,
    needs: [],
    home: 'https://openalex.org',
    note: 'A broad open index of scholarly works with a citation graph and open-access locations.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: true,
      citations: true,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const best = record.best_oa_location || record.primary_location;
      return (best && best.pdf_url) || null;
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('openalex', 'invalid', 'no query');
      // `search` is already ranked by relevance. `sample` would return a random
      // slice of the corpus instead, and a hardcoded `from_publication_date`
      // would make foundational work unreachable. Both are omitted; year
      // windows come from the caller's params. `mailto` puts this client in
      // OpenAlex's polite pool instead of the shared rate-limited one.
      const filters = [];
      if (Number.isFinite(Number(params.yearFrom))) filters.push(`from_publication_date:${Number(params.yearFrom)}-01-01`);
      if (Number.isFinite(Number(params.yearTo))) filters.push(`to_publication_date:${Number(params.yearTo)}-12-31`);
      const filter = filters.length ? `&filter=${filters.join(',')}` : '';
      const url = `${API}?search=${encodeURIComponent(query)}`
        + `&per-page=${limit}&select=${SELECT}&mailto=flipbook%40example.com${filter}`;
      const res = await getJson(ctx, withKey(ctx, url), { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('openalex', res.reason);
      return ok('openalex', (res.json.results || []).map(mapWork).filter(Boolean));
    },

    async byIdentifier(ctx, ids = {}) {
      const openalexId = ids.openalexId ? (ids.openalexId.startsWith('W') ? ids.openalexId : ids.openalexId) : null;
      const endpoint = openalexId
        ? `${API}/${encodeURIComponent(openalexId)}`
        : ids.doi
          ? `${API}/doi:${encodeURIComponent(ids.doi)}`
          : ids.pmid
            ? `${API}/pmid:${encodeURIComponent(ids.pmid)}`
            : ids.arxivId
              ? `${API}/https://arxiv.org/abs/${encodeURIComponent(ids.arxivId)}`
              : null;
      if (!endpoint) return null;
      const res = await getJson(ctx, withKey(ctx, `${endpoint}?select=${SELECT}`), { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return { error: res.reason, record: null };
      return { error: null, record: mapWork(res.json) };
    },

    /** OpenAlex gives referenced works as raw OpenAlex URLs; batch-fetch them. */
    async references(ctx, ids = {}, params = {}) {
      const openalexId = ids.openalexId || (ids.doi ? null : null);
      const id = openalexId || (ids.doi ? ids.doi : null);
      if (!id) return failed('openalex', 'unsupported', 'no identifier');
      const limit = clampLimit(params.limit || 40);
      // The /works/{id} record already lists referenced works; that is one
      // request, not N.
      const endpoint = openalexId
        ? `${API}/${encodeURIComponent(openalexId)}`
        : `${API}/doi:${encodeURIComponent(ids.doi)}`;
      const meta = await getJson(ctx, withKey(ctx, `${endpoint}?select=${SELECT}`), { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!meta.ok) return failed('openalex', meta.reason);
      const refs = (meta.json.referenced_works || []).slice(0, limit);
      if (!refs.length) return ok('openalex', []);
      const idsParam = refs.map((url) => encodeURIComponent(url.replace(/^https?:\/\/openalex\.org\//i, ''))).join('|');
      const batch = await getJson(ctx, withKey(ctx, `${API}?filter=openalex_id:${idsParam}&per-page=${limit}&select=${SELECT}`), { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!batch.ok) return ok('openalex', []);
      return ok('openalex', (batch.json.results || []).map(mapWork).filter(Boolean));
    },

    /** Forward citations: `filter=cites:`. */
    async citations(ctx, ids = {}, params = {}) {
      const id = ids.openalexId || null;
      if (!id) return failed('openalex', 'unsupported', 'no openalex id');
      const limit = clampLimit(params.limit || 40);
      const filters = [`cites:${encodeURIComponent(id)}`];
      if (Number(params.yearFrom)) filters.push(`publication_year:>${Number(params.yearFrom) - 1}`);
      const url = `${API}?filter=${filters.join(',')}&per-page=${limit}&select=${SELECT}&sort=publication_date:desc`;
      const res = await getJson(ctx, withKey(ctx, url), { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!res.ok) return failed('openalex', res.reason);
      return ok('openalex', (res.json.results || []).map(mapWork).filter(Boolean));
    }
  });
}

module.exports = { createOpenAlexSource, mapWork, SELECT, API };