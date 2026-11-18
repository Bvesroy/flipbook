/* ============================================================================
   Unpaywall — the widest open-access index, and the only source that legally
   needs an email address. It is therefore the highest-priority source when a
   DOI exists and the address is configured.

   Docs: https://unpaywall.org/products/api  (v2, `?email=` required)
   ========================================================================== */

const { candidate, collect, preferSafeHosts, apiHeaders } = require('./common');
const { normalizeDoi } = require('../identifiers');

const API = 'https://api.unpaywall.org/v2';

function createUnpaywallSource() {
  return {
    id: 'unpaywall',
    label: 'Unpaywall',
    isFast: true,
    needs: ['unpaywallEmail'],
    enabled(ctx) {
      return Boolean(ctx.secrets && ctx.secrets.unpaywallEmail);
    },
    async candidates(ids, ctx) {
      if (!ids.doi) return [];
      // The API requires a contact address; asking without one is a 422 and a
      // wasted request, so the guard lives here as well as in `enabled`.
      const email = ctx.secrets && ctx.secrets.unpaywallEmail;
      if (!email) return [];
      const url = `${API}/${encodeURIComponent(ids.doi)}?email=${encodeURIComponent(email)}`;
      const res = await ctx.http.getJson(url, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 12000),
        headers: apiHeaders(),
        signal: ctx.signal
      });
      if (!res.ok) return [];
      const data = res.json;
      if (!data || typeof data !== 'object') return [];

      // When Unpaywall says the DOI is closed, say so once: the remaining
      // providers are still worth trying, but this answer is evidence.
      const locations = [data.best_oa_location, ...(Array.isArray(data.oa_locations) ? data.oa_locations : [])]
        .filter(Boolean);

      const entries = [];
      let priority = 100;
      for (const location of locations) {
        const pdf = location.url_for_pdf;
        const landing = location.url;
        if (pdf) {
          entries.push(candidate({
            sourceId: 'unpaywall',
            label: 'Unpaywall',
            url: pdf,
            priority: priority--,
            headers: { referer: 'https://unpaywall.org/' }
          }));
        } else if (landing && location.is_oa) {
          // No direct file URL, but an OA page: the HTML resolvers can usually
          // find `citation_pdf_url` there in one request.
          entries.push(candidate({
            sourceId: 'unpaywall',
            label: 'Unpaywall',
            url: landing,
            priority: priority--,
            headers: { referer: 'https://unpaywall.org/' }
          }));
        }
      }
      return preferSafeHosts(collect(entries));
    },
    /* Kept for tests and for a future "why did this fail" panel. */
    normalizeDoi
  };
}

module.exports = { createUnpaywallSource };
