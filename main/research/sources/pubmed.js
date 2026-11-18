/* ============================================================================
   PubMed (NCBI E-utilities) — biomedical search, unkeyed.

   NCBI's E-utilities are the standard public interface to PubMed: `esearch`
   returns PMIDs for a query, `esummary` turns them into metadata. Two calls per
   search is the documented pattern and NCBI's rate limit (3 requests/second
   without a key) is handled by the domain limiter.

   Docs: https://www.ncbi.nlm.nih.gov/books/NBK25501/
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, orQuery, failed, ok } = require('./common');

const ESEARCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const ESUMMARY = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi';

const TOOL = 'flipbook';
const EMAIL = 'research@flipbook.local';

function mapSummary(summary, pmid) {
  if (!summary || !summary.title) return null;
  return {
    pmid: String(pmid),
    title: summary.title,
    authors: (summary.authors || []).map((author) => author.name).filter(Boolean),
    venue: summary.fulljournalname || summary.source,
    year: summary.pubdate ? Number(String(summary.pubdate).slice(0, 4)) : null,
    publication_date: summary.pubdate,
    doi: (summary.articleids || []).find((entry) => entry.idtype === 'doi') && (summary.articleids || []).find((entry) => entry.idtype === 'doi').value,
    pmcid: (summary.articleids || []).find((entry) => entry.idtype === 'pmc') && (summary.articleids || []).find((entry) => entry.idtype === 'pmc').value,
    isOpenAccess: false
  };
}

function createPubmedSource() {
  return makeSource({
    id: 'pubmed',
    label: 'PubMed',
    tier: 1,
    needs: [],
    home: 'https://pubmed.ncbi.nlm.nih.gov',
    note: 'Biomedical citations and abstracts.',
    capabilities: { search: true, byIdentifier: true, references: false, citations: false, openAccess: false },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      // PubMed parses its own query language; an explicit OR of keyphrases is
      // what a topic search needs, where a sentence would be parsed as an
      // exact quoted phrase and match almost nothing.
      const query = orQuery(params, { max: 4, quote: false });
      if (!query) return failed('pubmed', 'invalid', 'no query');
      const retMax = Math.min(limit, 50);
      const searchUrl = `${ESEARCH}?db=pubmed&term=${encodeURIComponent(query)}&retmax=${retMax}&retmode=json&tool=${TOOL}&email=${EMAIL}`;
      const search = await getJson(ctx, searchUrl, { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!search.ok) return failed('pubmed', search.reason);
      const ids = (search.json.esearchresult && search.json.esearchresult.idlist) || [];
      if (!ids.length) return ok('pubmed', []);
      const summaryUrl = `${ESUMMARY}?db=pubmed&id=${ids.join(',')}&retmode=json&tool=${TOOL}&email=${EMAIL}`;
      const summary = await getJson(ctx, summaryUrl, { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!summary.ok) return failed('pubmed', summary.reason);
      const result = summary.json.result || {};
      const records = ids
        .map((id) => mapSummary(result[id], id))
        .filter(Boolean);
      return ok('pubmed', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.pmid;
      if (!id) return null;
      const url = `${ESUMMARY}?db=pubmed&id=${encodeURIComponent(id)}&retmode=json&tool=${TOOL}&email=${EMAIL}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!res.ok) return { error: res.reason, record: null };
      const result = res.json.result || {};
      const record = mapSummary(result[id], id);
      return { error: record ? null : 'invalid', record };
    }
  });
}

module.exports = { createPubmedSource, mapSummary };