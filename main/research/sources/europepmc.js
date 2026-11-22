/* ============================================================================
   Europe PMC — biomedical search, unkeyed, with open-access links.

   Europe PMC has a genuinely generous unauthenticated API and returns
   open-access full-text URLs in every search result, so it is a tier-1 source
   that needs no credential and directly serves the open-access category for
   life-science papers. The JSON search format is the only one used here; the
   REST and SOAP variants exist but JSON is the one a modern client should hit.

   Docs: https://europepmc.org/RestfulWebService
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, orQuery, failed, ok } = require('./common');

const API = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

function mapResult(record) {
  return {
    title: record.title,
    abstract: record.abstractText,
    doi: record.doi,
    pmid: record.pmid,
    pmcid: record.pmcid || record.pmcId,
    authors: record.authorString ? record.authorString.split(/\s*;\s*/) : [],
    publication_date: record.firstPublicationDate,
    year: record.pubYear,
    venue: record.journalTitle || record.journalInfo && record.journalInfo.journal && record.journalInfo.journal.title,
    publisher: record.journalInfo && record.journalInfo.journal && record.journalInfo.journal.publisher,
    isOpenAccess: record.isOpenAccess === 'Y' || record.inEPMC === 'Y',
    is_oa: record.isOpenAccess,
    fullTextUrl: record.fullTextUrlList && record.fullTextUrlList.fullTextUrl && record.fullTextUrlList.fullTextUrl[0] && record.fullTextUrlList.fullTextUrl[0].url,
    cited_by_count: record.citedByCount,
    language: record.language
  };
}

function createEuropePmcSource() {
  return makeSource({
    id: 'europepmc',
    label: 'Europe PMC',
    tier: 1,
    needs: [],
    home: 'https://europepmc.org',
    note: 'Biomedical and life-science literature with open-access full text.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: true,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      if (record.fullTextUrl && /\.pdf($|\?)/i.test(record.fullTextUrl)) return record.fullTextUrl;
      const pmcid = record.pmcid || record.pmcId;
      return pmcid ? `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${encodeURIComponent(pmcid)}&blobtype=pdf` : null;
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      // Europe PMC treats an unquoted string as an exact phrase; an OR of the
      // extracted keyphrases is what returns results instead of timing out.
      const query = orQuery(params, { max: 2 });
      if (!query) return failed('europepmc', 'invalid', 'no query');
      const url = `${API}?query=${encodeURIComponent(query)}`
        + `&resultType=core&format=json&pageSize=${limit}&sort=${encodeURIComponent('P_PDATE_D desc')}`;
      // Europe PMC's full-record search is slow on a wide OR (tens of seconds
      // for three phrases). Discovery runs in the background, so the honest
      // trade is a longer timeout rather than a thinner record with no abstract.
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 30000 });
      if (!res.ok) return failed('europepmc', res.reason);
      return ok('europepmc', (res.json.resultList && res.json.resultList.result || []).map(mapResult));
    },

    async byIdentifier(ctx, ids = {}) {
      const query = ids.pmcid ? `PMCID:${ids.pmcid.replace(/^PMC/i, '')}`
        : ids.pmid ? `EXT_ID:${ids.pmid}`
          : ids.doi ? `DOI:"${ids.doi}"`
            : ids.arxivId ? `ARXIV:${ids.arxivId}`
              : null;
      if (!query) return null;
      const url = `${API}?query=${encodeURIComponent(query)}&resultType=core&format=json&pageSize=1`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0' }, timeoutMs: 20000 });
      if (!res.ok) return { error: res.reason, record: null };
      const result = res.json.resultList && res.json.resultList.result && res.json.resultList.result[0];
      return { error: result ? null : 'invalid', record: result ? mapResult(result) : null };
    }
  });
}

module.exports = { createEuropePmcSource, mapResult };