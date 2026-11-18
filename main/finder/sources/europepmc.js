/* ============================================================================
   Europe PMC — the biomedical route, and the fastest one in the whole pipeline
   when a PMCID is already known: a PMCID means the paper is deposited in PMC and
   therefore open access, so no API call is needed at all.

   Docs: https://europepmc.org/RestfulWebService
   ========================================================================== */

const { candidate, collect, apiHeaders } = require('./common');

const SEARCH = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

function createEuropePmcSource() {
  return {
    id: 'europepmc',
    label: 'Europe PMC',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids, ctx) {
      // Fast path: a known PMCID is a guarantee of an OA full text, so skip the
      // API search entirely. The direct endpoint is tried first because the
      // article page sits behind Cloudflare on some networks; the page is kept
      // as a second candidate because it carries `citation_pdf_url` when the
      // direct endpoint's PDF is embargoed.
      if (ids.pmcid) {
        const pmcid = encodeURIComponent(ids.pmcid);
        return collect([
          candidate({
            sourceId: 'europepmc',
            label: 'Europe PMC',
            url: `https://europepmc.org/api/getPdf?pmcid=${pmcid}`,
            priority: 90,
            kind: 'direct-pdf'
          }),
          candidate({
            sourceId: 'europepmc',
            label: 'Europe PMC',
            url: `https://europepmc.org/articles/${pmcid}`,
            priority: 88
          })
        ]);
      }

      if (!ids.pmid && !ids.doi) return [];

      const params = new URLSearchParams({
        query: ids.pmid ? `EXT_ID:${ids.pmid} AND SRC:MED` : `DOI:"${ids.doi}"`,
        format: 'json',
        resultType: 'core',
        pageSize: '1'
      });
      const mailto = ctx.secrets && ctx.secrets.unpaywallEmail;
      if (mailto) params.set('email', mailto);

      const res = await ctx.http.getJson(`${SEARCH}?${params.toString()}`, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 10000),
        headers: apiHeaders(),
        signal: ctx.signal
      });
      if (!res.ok) return [];

      const articles = res.json && res.json.resultList && res.json.resultList.result;
      if (!Array.isArray(articles) || articles.length === 0) return [];
      const article = articles[0];
      if (article.isOpenAccess !== 'Y') return [];

      const list = (article.fullTextUrlList && article.fullTextUrlList.fullTextUrl) || [];
      const entries = [];
      for (const entry of Array.isArray(list) ? list : [list]) {
        if (!entry || !entry.url) continue;
        // availabilityCode: OA = open access, F = free, S = subscription.
        if (entry.availabilityCode !== 'OA' && entry.availabilityCode !== 'F') continue;
        const isPdf = entry.documentStyle === 'pdf' || /\.pdf(?:[?#]|$)/i.test(entry.url);
        entries.push(candidate({
          sourceId: 'europepmc',
          label: 'Europe PMC',
          url: entry.url,
          priority: isPdf ? 89 : 87
        }));
      }
      return collect(entries);
    }
  };
}

module.exports = { createEuropePmcSource };
