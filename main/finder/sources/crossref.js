/* ============================================================================
   Crossref — the identifier recovery step, not a PDF source.

   A book imported from a folder of PDFs often has a title and nothing else. One
   Crossref title+author+year query recovers the DOI, and the DOI then unlocks
   Unpaywall, Semantic Scholar, OpenAlex and Europe PMC in the same pass. It is
   deliberately skipped in Ultra Fast Mode, where one extra round trip per item
   is exactly what the mode exists to avoid.

   Docs: https://api.crossref.org/swagger-ui/index.html  (`?mailto=` for the
   polite pool)
   ========================================================================== */

const { titleSimilarity, normalizeDoi, isDoi } = require('../identifiers');
const { apiHeaders } = require('./common');

const SEARCH = 'https://api.crossref.org/works';

/** Split "Doe, Jane; Roe, Richard" or "Jane Doe" into a single surname hint. */
function authorHint(authors) {
  const first = String(authors || '').split(/[;,]/)[0].trim();
  if (!first) return '';
  return first.replace(/^[^A-Za-z]+/, '').trim();
}

function createCrossrefLookup() {
  return {
    id: 'crossref',
    label: 'Crossref',
    /**
     * @returns {Promise<{doi: string, title: string, score: number} | null>}
     */
    async lookup(ids, ctx) {
      if (!ids.title) return null;
      if (ids.doi && isDoi(ids.doi)) return { doi: ids.doi, title: ids.title, score: 1 };

      const params = new URLSearchParams({
        'query.bibliographic': ids.title,
        rows: '3',
        select: 'DOI,title,published'
      });
      if (ids.year && /^\d{4}$/.test(ids.year)) {
        // A year filter as a *filter* is precise; as free text it is noise.
        params.set('filter', `from-pub-date:${ids.year},until-pub-date:${ids.year}`);
      }
      const author = authorHint(ids.authors);
      if (author) params.set('query.author', author);
      const mailto = ctx.secrets && ctx.secrets.unpaywallEmail;
      if (mailto) params.set('mailto', mailto);

      const res = await ctx.http.getJson(`${SEARCH}?${params.toString()}`, {
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs, 10000),
        headers: apiHeaders(),
        signal: ctx.signal
      });
      if (!res.ok) return null;

      const items = res.json && res.json.message && res.json.message.items;
      if (!Array.isArray(items) || items.length === 0) return null;

      let best = null;
      for (const item of items) {
        const doi = normalizeDoi(item && item.DOI);
        if (!isDoi(doi)) continue;
        const published = item.published && item.published['date-parts'];
        const year = published && published[0] && published[0][0] ? String(published[0][0]) : '';
        if (ids.year && year && year !== ids.year) continue;
        const titles = Array.isArray(item.title) ? item.title : [];
        for (const candidateTitle of titles) {
          const similarity = titleSimilarity(candidateTitle, ids.title);
          if (similarity.match && (!best || similarity.score > best.score)) {
            best = { doi, title: candidateTitle, score: similarity.score };
          }
        }
      }
      return best;
    }
  };
}

module.exports = { createCrossrefLookup, authorHint };
