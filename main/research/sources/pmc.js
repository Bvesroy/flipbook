/* ============================================================================
   PubMed Central (PMC) — free full-text archive of biomedical and life sciences
   journal literature at the U.S. National Institutes of Health's National Library
   of Medicine (NIH/NLM).

   PMC contains millions of full-text records deposited by publishers and authors
   under NIH Public Access policy. Unlike PubMed (which indexes citations and abstracts),
   PMC records link to verified open-access full-text articles and PDFs.

   Docs:
     - https://www.ncbi.nlm.nih.gov/books/NBK25501/ (NCBI E-utilities)
     - https://www.ncbi.nlm.nih.gov/pmc/tools/openftlist/
   ========================================================================== */

const { getJson, makeSource, clampLimit, orQuery, queryText, failed, ok } = require('./common');

const ESEARCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const ESUMMARY = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi';

const TOOL = 'flipbook';
const EMAIL = 'research@flipbook.local';

function cleanPmcId(value) {
  if (!value) return null;
  const str = String(value).trim();
  const match = str.match(/(?:PMC)?(\d+)/i);
  return match ? `PMC${match[1]}` : str;
}

function numericPmcId(value) {
  if (!value) return null;
  const str = String(value).trim();
  const match = str.match(/(?:PMC)?(\d+)/i);
  return match ? match[1] : null;
}

function mapSummary(summary, id) {
  if (!summary || !summary.title) return null;
  const numId = numericPmcId(id) || numericPmcId(summary.uid);
  const pmcId = numId ? `PMC${numId}` : null;
  const articleIds = Array.isArray(summary.articleids) ? summary.articleids : [];

  const doiEntry = articleIds.find((entry) => entry && entry.idtype === 'doi');
  const pmidEntry = articleIds.find((entry) => entry && entry.idtype === 'pmid');
  const pmcEntry = articleIds.find((entry) => entry && entry.idtype === 'pmc');

  const authors = (summary.authors || [])
    .map((author) => (typeof author === 'string' ? author : (author && author.name) || ''))
    .filter(Boolean);

  const year = summary.pubdate ? Number(String(summary.pubdate).slice(0, 4)) : null;
  const resolvedPmc = cleanPmcId(pmcEntry && pmcEntry.value) || pmcId;

  return {
    source: 'pmc',
    sourceRecordId: resolvedPmc || String(id),
    pmcid: resolvedPmc,
    pmid: pmidEntry && pmidEntry.value ? String(pmidEntry.value) : null,
    doi: doiEntry && doiEntry.value ? String(doiEntry.value) : null,
    title: summary.title,
    authors,
    abstract: summary.abstract || null,
    venue: summary.fulljournalname || summary.source || null,
    publisher: summary.publisher || null,
    year,
    publication_date: summary.pubdate || null,
    kind: 'paper',
    documentType: 'journal-article',
    peerReviewed: true,
    peerReviewStatus: 'peer-reviewed',
    isOpenAccess: true,
    oa_status: 'gold',
    openAccessStatus: 'gold',
    pdfUrl: resolvedPmc ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${resolvedPmc}/pdf/` : null,
    fullTextUrl: resolvedPmc ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${resolvedPmc}/` : null,
    landingUrl: resolvedPmc ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${resolvedPmc}/` : null,
    externalUrl: resolvedPmc ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${resolvedPmc}/` : null,
    keywords: []
  };
}

function createPmcSource() {
  return makeSource({
    id: 'pmc',
    label: 'PubMed Central (PMC)',
    tier: 1,
    needs: [],
    home: 'https://www.ncbi.nlm.nih.gov/pmc',
    note: 'Free full-text archive of biomedical and life sciences journal literature at the NIH.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = orQuery(params, { max: 4, quote: false }) || queryText(params, 'query');
      if (!query) return failed('pmc', 'invalid', 'no query');

      const retMax = Math.min(limit, 50);
      const searchUrl = `${ESEARCH}?db=pmc&term=${encodeURIComponent(query)}&retmax=${retMax}&retmode=json&tool=${TOOL}&email=${EMAIL}&sort=pub_date`;

      const searchRes = await getJson(ctx, searchUrl, {
        headers: { 'user-agent': 'Flipbook/1.0 (PMC Research Connector)' },
        timeoutMs: 20000
      });

      if (!searchRes.ok) return failed('pmc', searchRes.reason);
      const ids = (searchRes.json.esearchresult && searchRes.json.esearchresult.idlist) || [];
      if (!ids.length) return ok('pmc', []);

      const summaryUrl = `${ESUMMARY}?db=pmc&id=${ids.join(',')}&retmode=json&tool=${TOOL}&email=${EMAIL}`;
      const summaryRes = await getJson(ctx, summaryUrl, {
        headers: { 'user-agent': 'Flipbook/1.0 (PMC Research Connector)' },
        timeoutMs: 20000
      });

      if (!summaryRes.ok) return failed('pmc', summaryRes.reason);
      const result = summaryRes.json.result || {};
      const records = ids
        .map((id) => mapSummary(result[id], id))
        .filter(Boolean);

      return ok('pmc', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const rawId = ids.pmcid || ids.pmid || (ids.doi ? `"${ids.doi}"[DOI]` : null);
      if (!rawId) return null;

      let id = numericPmcId(ids.pmcid);
      if (!id && (ids.pmid || ids.doi)) {
        // Resolve PMCID from PMID or DOI via esearch
        const term = ids.pmid ? `${ids.pmid}[PMID]` : `"${ids.doi}"[DOI]`;
        const lookupUrl = `${ESEARCH}?db=pmc&term=${encodeURIComponent(term)}&retmax=1&retmode=json&tool=${TOOL}&email=${EMAIL}`;
        const searchRes = await getJson(ctx, lookupUrl, {
          headers: { 'user-agent': 'Flipbook/1.0' },
          timeoutMs: 15000
        });
        if (searchRes.ok && searchRes.json.esearchresult && searchRes.json.esearchresult.idlist) {
          id = searchRes.json.esearchresult.idlist[0] || null;
        }
      }

      if (!id) return null;

      const summaryUrl = `${ESUMMARY}?db=pmc&id=${encodeURIComponent(id)}&retmode=json&tool=${TOOL}&email=${EMAIL}`;
      const res = await getJson(ctx, summaryUrl, {
        headers: { 'user-agent': 'Flipbook/1.0' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const result = res.json.result || {};
      const record = mapSummary(result[id], id);
      return { error: record ? null : 'invalid', record };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const pmcid = cleanPmcId(record.pmcid || record.sourceRecordId);
      return pmcid ? `https://www.ncbi.nlm.nih.gov/pmc/articles/${pmcid}/pdf/` : null;
    }
  });
}

module.exports = { createPmcSource, mapSummary };
