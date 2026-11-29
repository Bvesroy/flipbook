/* ============================================================================
   Z-Library — a downloadable catalogue source for discovery.

   This connector is different from every other source in this module, and the
   difference is deliberate:

     - **It can hand over the file.** A Z-Library search result carries the book
       id and the file hash the EAPI needs to resolve a download. The connector
       forwards those two values as `zlib: {id, hash}` on the record, alongside
       the normalised bibliographic fields. Discovery itself still never fetches
       a file — it cannot, it has no download verb and no session — but the card
       can ask `main/zlib/service.js` to, which is where every credential check,
       path choice and integrity test lives.

     - **It is opt-in in two places.** The registry only asks this source when
       `enableZlib` is true in Research settings, and the service only downloads
       when an account is stored. A reader who never opens the Z-Library pane
       sees nothing from it and nothing breaks.

     - **It reports what the mirror actually says.** No credential is not an
       error: the EAPI's catalogue is browsable anonymously, so the connector
       runs without one and the card's download button explains the account
       requirement when it is pressed. A refused request is surfaced with the
       same `reason` vocabulary the rest of discovery uses (`auth`, `blocked`,
       `network`, …) instead of being rendered as "nothing found".

     - **It never becomes load-bearing.** Any failure here is one source being
       unavailable, exactly like a rate-limited Crossref. The rest of a discovery
       run is unaffected, which is the property the module's contract requires.
   ========================================================================== */

const { makeSource, clampLimit, queryText, ok, failed } = require('./common');

/** A Z-Library extension is not a claim about open access; it is just a format. */
function kindFor(book) {
  if (book && /article|paper/i.test(String(book.contentType || book.content_type || ''))) return 'article';
  // Every result the catalogue's book pool returns is a book, whatever its
  // file format; the format is not a claim about what kind of work it is.
  return 'book';
}

/**
 * @param {object} options
 * @param {{ configured: Function, search: Function }} [options.client]
 *        the narrow surface `main/zlib/service.js` exposes to discovery
 */
function createZlibSource(options = {}) {
  const client = options.client || null;

  return makeSource({
    id: 'zlib',
    label: 'Z-Library',
    tier: 3,
    needs: [],
    home: 'https://z-library.sk',
    note: 'Books, articles and papers. Downloadable with your own Z-Library account. Off unless enabled in Settings → Z-Library.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: false },

    async search(ctx, params = {}) {
      const settings = ctx.settings || {};
      // The registry already gates on this, but the connector checks it again:
      // a source that can download is not one to enable by a configuration typo.
      if (settings.enableZlib !== true) {
        return failed('zlib', 'unsupported', 'Z-Library is switched off in settings');
      }
      if (!client || typeof client.search !== 'function') {
        return failed('zlib', 'unsupported', 'the Z-Library integration is not running');
      }

      const query = queryText(params, 'query');
      if (!query) return failed('zlib', 'invalid', 'no query');
      // A book catalogue is searched by title or phrase, not by an abstract
      // sentence, so the query is trimmed to what a catalogue can match.
      const limit = Math.min(clampLimit(params.limit), 20);

      let page;
      try {
        page = await client.search({ query, limit });
      } catch (err) {
        const code = err && err.code ? err.code : 'network';
        const reason = code === 'auth' ? 'auth'
          : code === 'blocked' ? 'blocked'
            : code === 'invalid' || code === 'notfound' ? 'invalid'
              : code === 'cancelled' ? 'timeout'
                : 'network';
        return failed('zlib', reason, err && err.message);
      }

      const records = (page && page.books ? page.books : [])
        .filter((book) => book && book.title && book.id && isYearInRange(book, params))
        .map((book) => ({
          title: book.title,
          authors: (book.authors || []).map((name) => ({ name })),
          year: book.year || null,
          venue: book.publisher || null,
          publisher: book.publisher || null,
          description: book.description || null,
          abstract: book.description || null,
          language: book.language || null,
          isbn: book.isbn || null,
          rating: book.rating ?? null,
          coverUrl: book.coverUrl || null,
          isOpenAccess: false,
          landingUrl: book.landingUrl || null,
          pdfUrl: null,
          categories: Array.isArray(book.categories) ? book.categories : [],
          keywords: Array.isArray(book.categories) ? book.categories : [],
          kind: kindFor(book),
          // The handle discovery is allowed to carry and the renderer is allowed
          // to ask for. Not a URL and not a path: two opaque identifiers the
          // service validates again before it uses them.
          zlib: {
            id: book.id,
            hash: book.hash || null,
            extension: book.extension || null,
            sizeBytes: book.sizeBytes || null,
            // The mirror's own browser reader. Opening it is the reader using
            // their own browser session, not Flipbook logging in as them.
            readOnlineUrl: book.readOnlineUrl || null
          }
        }));

      return ok('zlib', records);
    }
  });
}

/** The year window, when the caller set one. An undated record is not excluded. */
function isYearInRange(book, params = {}) {
  const year = Number(book && book.year);
  if (!Number.isFinite(year)) return true;
  const from = Number(params.yearFrom);
  const to = Number(params.yearTo);
  if (Number.isFinite(from) && year < from) return false;
  if (Number.isFinite(to) && year > to) return false;
  return true;
}

module.exports = { createZlibSource, kindFor, isYearInRange };