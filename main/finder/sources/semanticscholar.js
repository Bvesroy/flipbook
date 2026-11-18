/* ============================================================================
   Semantic Scholar Graph API — best `openAccessPdf` lookup, and a useful second
   opinion because its `externalIds.ArXiv` recovers an arXiv id that the library
   row never stored.

   Docs: https://api.semanticscholar.org/api-docs/graph
   An unauthenticated client gets roughly one request per second; an optional key
   raises that. Both are handled by the domain limiter, not here.
   ========================================================================== */

const { candidate, collect, apiHeaders } = require('./common');

const API = 'https://api.semanticscholar.org/graph/v1/paper';

function createSemanticScholarSource() {
  return {
    id: 'semanticscholar',
    label: 'Semantic Scholar',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids, ctx) {
      if (!ids.doi) return [];
      const fields = 'openAccessPdf,externalIds';
      const url = `${API}/DOI:${encodeURIComponent(ids.doi)}?fields=${fields}`;
      const headers = apiHeaders();
      if (ctx.secrets && ctx.secrets.semanticscholarApiKey) {
        headers['x-api-key'] = ctx.secrets.semanticscholarApiKey;
      }
      const res = await ctx.http.getJson(url, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 10000),
        headers,
        signal: ctx.signal
      });
      if (!res.ok) return [];

      const data = res.json || {};
      const pdfUrl = data.openAccessPdf && data.openAccessPdf.url;
      const entries = [];

      if (pdfUrl) {
        entries.push(candidate({
          sourceId: 'semanticscholar',
          label: 'Semantic Scholar',
          url: pdfUrl,
          priority: 95
        }));
      }

      // S2 often knows the arXiv id when the library row does not; a direct
      // arXiv PDF is faster and more stable than any landing page.
      const s2Arxiv = data.externalIds && data.externalIds.ArXiv;
      if (s2Arxiv && !ids.arxivId) {
        entries.push(candidate({
          sourceId: 'semanticscholar',
          label: 'Semantic Scholar (arXiv)',
          url: `https://arxiv.org/pdf/${String(s2Arxiv).replace(/^arxiv:/i, '')}`,
          priority: 94
        }));
      }

      return collect(entries);
    }
  };
}

module.exports = { createSemanticScholarSource };
