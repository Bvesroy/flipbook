/* ============================================================================
   Anna's Archive — bibliographic discovery only.

   This connector exists because a reader searching for a book sometimes needs to
   know that a book exists before deciding whether to look for a legal copy. What
   it does, exactly:

     - asks the existing `main/annas/client.js` for a *search page* and returns
       the bibliographic fields it finds (title, author, year, publisher, format);

   What it deliberately does not do, and will not be extended to do:

     - it does not resolve a download, request a fast-download address, or fetch
       a file. The research module has no download verb at all, so there is no
       path from a recommendation card to one;
     - it does not bypass access controls or DRM;
     - it does not run unless the reader has both enabled it (`enableAnnas`) and
       accepted that it is metadata-only (`annasMetadataOnly`), and it does not
       run before the existing Anna's Archive integration is configured with a
       working key;
     - it never becomes load-bearing. The registry treats any failure here as
       "one source was unavailable", exactly like a rate-limited Crossref.

   The recommendation engine remains fully functional with this connector
   disabled, unconfigured, or dead — which is the property the brief required.
   ========================================================================== */

const { makeSource, clampLimit, queryText, ok, failed } = require('./common');

/**
 * @param {object} options
 * @param {{ search: Function }} [options.client] - the existing Anna's Archive client
 */
function createAnnasCatalogSource(options = {}) {
  const client = options.client || null;

  return makeSource({
    id: 'annas',
    label: 'Anna’s Archive (catalogue)',
    tier: 3,
    needs: [],
    home: 'https://annas-archive.org',
    note: 'Bibliographic metadata only. Never downloads. Off unless enabled in Research settings.',
    capabilities: {
      search: true,
      byIdentifier: false,
      references: false,
      citations: false,
      openAccess: false,
      downloadUrl: false,
      fullText: false
    },

    ready(settings = {}, secrets = {}) {
      if (!settings.enableAnnas || settings.annasMetadataOnly !== true) return false;
      return Boolean(client);
    },

    async testConnection(ctx) {
      const started = Date.now();
      const settings = ctx.settings || {};
      if (!settings.enableAnnas || settings.annasMetadataOnly !== true) {
        return {
          ok: false,
          source: 'annas',
          reason: 'unsupported',
          detail: 'Anna’s Archive connector is not enabled in settings.',
          latencyMs: Date.now() - started
        };
      }
      if (!client || typeof client.search !== 'function') {
        return {
          ok: false,
          source: 'annas',
          reason: 'unsupported',
          detail: 'Archive integration client is not configured.',
          latencyMs: Date.now() - started
        };
      }
      try {
        const page = await client.search({ query: 'science', limit: 1, page: 1, includeDownloads: false });
        return {
          ok: Boolean(page && Array.isArray(page.results)),
          source: 'annas',
          reason: 'ok',
          detail: 'Connected to external catalog.',
          latencyMs: Date.now() - started
        };
      } catch (err) {
        return {
          ok: false,
          source: 'annas',
          reason: err && err.code ? err.code : 'network',
          detail: err && err.message,
          latencyMs: Date.now() - started
        };
      }
    },

    async search(ctx, params = {}) {
      const settings = ctx.settings || {};
      // Two separate switches, both required. A single boolean would let a
      // configuration drift turn this into a download-capable source by
      // accident.
      if (!settings.enableAnnas || settings.annasMetadataOnly !== true) {
        return failed('annas', 'unsupported', 'catalogue connector is not enabled');
      }
      if (!client || typeof client.search !== 'function') {
        return failed('annas', 'unsupported', 'the archive integration is not configured');
      }

      const query = queryText(params, 'query');
      if (!query) return failed('annas', 'invalid', 'no query');
      // A book catalogue is searched by title, not by an abstract sentence.
      const limit = Math.min(clampLimit(params.limit), 10);

      let page;
      try {
        page = await client.search({ query, limit, page: 1, includeDownloads: false });
      } catch (err) {
        const code = err && err.code ? err.code : 'network';
        return failed('annas', code === 'auth' ? 'auth' : code === 'invalid' ? 'invalid' : 'network', err && err.message);
      }

      const records = (page && page.results ? page.results : []).map((result) => ({
        title: result.title,
        authors: result.author ? [result.author] : [],
        year: result.year || null,
        venue: result.publisher || null,
        publisher: result.publisher || null,
        isbn: null,
        isOpenAccess: false,
        kind: /journal|article/i.test(String(result.contentType || '')) ? 'article' : 'book',
        // Only the catalogue page, never a file address.
        landingUrl: result.sourceUrl || (result.md5 ? `https://annas-archive.org/md5/${result.md5}` : null),
        pdfUrl: null,
        format: result.format || null,
        catalogMd5: result.md5 || null
      }));

      return ok('annas', records.filter((entry) => entry.title));
    }
  });
}

module.exports = { createAnnasCatalogSource };