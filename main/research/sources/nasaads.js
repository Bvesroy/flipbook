/* ============================================================================
   NASA ADS — astronomy and astrophysics.

   ADS is not just another index: for astronomy it carries the curated citation
   graph, and that is what makes it worth a slot in a tier-1 list. It requires a
   personal API token (secret `nasaads`), so it is off until one is configured.

   Docs: https://ui.adsabs.harvard.edu/help/api/api-docs.html
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, orQuery, failed, ok } = require('./common');

const API = 'https://api.adsabs.harvard.edu/v1/search/query';

const FIELDS = 'title,abstract,author,year,pubdate,doi,identifier,bibcode,citation_count,property,arxiv_class,keyword';

function mapDoc(doc) {
  if (!doc) return null;
  return {
    title: Array.isArray(doc.title) ? doc.title[0] : doc.title,
    abstract: doc.abstract,
    authors: Array.isArray(doc.author) ? doc.author : [],
    year: doc.year,
    pubdate: doc.pubdate,
    doi: Array.isArray(doc.doi) ? doc.doi[0] : doc.doi,
    arxivId: (Array.isArray(doc.identifier) ? doc.identifier : []).map((value) => String(value).match(/\d{4}\.\d{4,5}/)).filter(Boolean).map((match) => match[0])[0] || null,
    citationCount: doc.citation_count,
    venue: Array.isArray(doc.pub) ? doc.pub[0] : doc.pub,
    keywords: Array.isArray(doc.keyword) ? doc.keyword : [],
    isOpenAccess: Array.isArray(doc.property) ? doc.property.includes('OPENACCESS') : false
  };
}

function createNasaAdsSource() {
  return makeSource({
    id: 'nasaads',
    label: 'NASA ADS',
    tier: 1,
    needs: ['key'],
    home: 'https://ui.adsabs.harvard.edu',
    note: 'Astronomy and astrophysics literature with a curated citation graph. Needs an ADS token.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const token = ctx.secrets && (ctx.secrets.nasaads || ctx.secrets.nasaAdsToken);
      if (!token) return failed('nasaads', 'auth', 'missing token');
      const limit = clampLimit(params.limit);
      // ADS `abs:` accepts its own boolean syntax; OR the keyphrases so a
      // sentence cannot be parsed as one exact phrase.
      const query = orQuery(params, { max: 4, quote: false });
      if (!query) return failed('nasaads', 'invalid', 'no query');
      const url = `${API}?q=${encodeURIComponent(`abs:${query}`)}&fl=${FIELDS}&rows=${limit}&sort=score desc`;
      const res = await getJson(ctx, url, { headers: { authorization: `Bearer ${token}`, 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('nasaads', res.reason);
      const docs = (res.json.response && res.json.response.docs) || [];
      return ok('nasaads', docs.map(mapDoc).filter(Boolean));
    }
  });
}

module.exports = { createNasaAdsSource, mapDoc };