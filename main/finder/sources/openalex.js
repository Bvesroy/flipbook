/* ============================================================================
   OpenAlex — `best_oa_location.pdf_url`, with the OA landing page as a fallback.
   Works without a key; adding one puts requests in the polite pool.

   Docs: https://docs.openalex.org/how-to-use-the-api/get-single-entities
   ========================================================================== */

const { candidate, collect, apiHeaders } = require('./common');

const API = 'https://api.openalex.org/works';

function createOpenAlexSource() {
  return {
    id: 'openalex',
    label: 'OpenAlex',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids, ctx) {
      if (!ids.doi) return [];
      const mailto = ctx.secrets && ctx.secrets.unpaywallEmail;
      const params = new URLSearchParams({ select: 'open_access,best_oa_location' });
      if (mailto) params.set('mailto', mailto);
      const key = ctx.secrets && ctx.secrets.openalexApiKey;
      if (key) params.set('api_key', key);
      const url = `${API}/https://doi.org/${encodeURIComponent(ids.doi)}?${params.toString()}`;

      const res = await ctx.http.getJson(url, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 10000),
        headers: apiHeaders(),
        signal: ctx.signal
      });
      if (!res.ok) return [];

      const data = res.json || {};
      const best = data.best_oa_location || {};
      const entries = [];
      if (best.pdf_url) {
        entries.push(candidate({ sourceId: 'openalex', label: 'OpenAlex', url: best.pdf_url, priority: 90 }));
      }
      if (!best.pdf_url && best.landing_page_url && (data.open_access ? data.open_access.is_oa !== false : true)) {
        entries.push(candidate({ sourceId: 'openalex', label: 'OpenAlex', url: best.landing_page_url, priority: 89 }));
      }
      return collect(entries);
    }
  };
}

module.exports = { createOpenAlexSource };
