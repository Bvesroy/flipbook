/* ============================================================================
   CORE — 200M+ records harvested from institutional repositories, which is where
   the copy a publisher never posted usually lives. Works without a key at a low
   rate; a free key raises the ceiling and is stored in the Keychain.

   Docs: https://core.ac.uk/services/api
   ========================================================================== */

const { candidate, collect, apiHeaders } = require('./common');

const SEARCH = 'https://api.core.ac.uk/v3/search/works';

function createCoreSource() {
  return {
    id: 'core',
    label: 'CORE',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids, ctx) {
      if (!ids.doi) return [];
      const headers = apiHeaders();
      if (ctx.secrets && ctx.secrets.coreApiKey) headers.authorization = `Bearer ${ctx.secrets.coreApiKey}`;

      const params = new URLSearchParams({
        q: `doi:"${ids.doi}"`,
        fields: 'downloadUrl,fullTextLink,links',
        limit: '3'
      });

      const res = await ctx.http.getJson(`${SEARCH}?${params.toString()}`, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 12000),
        headers,
        signal: ctx.signal
      });
      if (!res.ok) return [];

      const results = res.json && res.json.results;
      if (!Array.isArray(results)) return [];

      const entries = [];
      for (const work of results) {
        if (!work || typeof work !== 'object') continue;
        if (work.downloadUrl) {
          entries.push(candidate({ sourceId: 'core', label: 'CORE', url: work.downloadUrl, priority: 88 }));
        }
        if (Array.isArray(work.links)) {
          for (const link of work.links.slice(0, 4)) {
            if (!link || !link.url) continue;
            const direct = link.type === 'download' || /\.pdf(?:[?#]|$)/i.test(link.url);
            entries.push(candidate({
              sourceId: 'core',
              label: 'CORE',
              url: link.url,
              priority: direct ? 87 : 84
            }));
          }
        }
        if (work.fullTextLink) {
          entries.push(candidate({ sourceId: 'core', label: 'CORE', url: work.fullTextLink, priority: 83 }));
        }
      }
      return collect(entries);
    }
  };
}

module.exports = { createCoreSource };
