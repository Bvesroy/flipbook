/* ============================================================================
   Wikipedia — the only code in Flipbook that talks to wikipedia.org.

   Contract:
     - every request goes through the injected `fetchImpl` (global fetch by
       default), with a timeout, and never more than one request per call;
     - nothing here writes a file or touches the store: it answers with plain
       data or throws a WikiError carrying a `code` the IPC layer can pass on;
     - no key is required and none is read. `lang` is validated against a
       small allowlist of characters because it becomes a hostname.

   The two API calls used are the public MediaWiki ones:
     - search   action=query&generator=search  (titles, one-sentence extracts,
                thumbnails, canonical URLs) — one round trip, no scraping;
     - article  action=query&prop=extracts&explaintext  (the whole article as
                plain text, with `== Section ==` markers preserved) — the text
                the local PDF renderer lays out.
   ========================================================================== */

'use strict';

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_QUERY_CHARS = 300;
const MAX_TEXT_CHARS = 400000;
const SEARCH_LIMIT_MAX = 30;

class WikiError extends Error {
  constructor(message, { code = 'error', cause = null } = {}) {
    super(message);
    this.name = 'WikiError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function logWith(ctx, message) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(message); } catch (_) { /* logging must never break a call */ }
  }
}

/** `en`, `fr`, `pt-br`, `zh-yue` are all valid; a hostname is not a URL. */
function normaliseLang(raw) {
  const lang = String(raw == null ? 'en' : raw).trim().toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang)) return 'en';
  return lang;
}

/** Accept the local test stubs as well as a real Response. */
async function readJson(response) {
  if (!response || typeof response !== 'object') {
    throw new WikiError('Wikipedia did not answer. Check the connection and try again.', { code: 'network' });
  }
  if (response.ok === false) {
    const status = Number(response.status) || 0;
    if (status === 429) {
      throw new WikiError('Wikipedia is rate-limiting this machine. Wait a minute and try again.', { code: 'ratelimited' });
    }
    throw new WikiError(`Wikipedia answered with an error (HTTP ${status || 'unknown'}). Try again in a moment.`, { code: 'network' });
  }
  if (typeof response.json === 'function') {
    try {
      return await response.json();
    } catch (err) {
      throw new WikiError('Wikipedia sent an answer Flipbook could not read.', { code: 'network', cause: err });
    }
  }
  if (response.body && typeof response.body === 'object') return response.body;
  return null;
}

function plainSnippet(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\s+/g, ' ')
    .trim();
}

function httpsUrl(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!/^https?:\/\//i.test(text)) return null;
  return text.replace(/^http:\/\//i, 'https://');
}

/**
 * One MediaWiki query, with a timeout and a single honest failure mode.
 *
 * A GET is used (not POST) so the request is cacheable and idempotent; the
 * parameters are all short, so length is not a concern.
 */
async function query(params, ctx) {
  const lang = normaliseLang(ctx.lang);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === '') continue;
    search.set(key, String(value));
  }
  search.set('format', 'json');
  search.set('formatversion', '2');
  const url = `https://${lang}.wikipedia.org/w/api.php?${search.toString()}`;

  const timeoutMs = Number(ctx.timeoutMs) > 0 ? Number(ctx.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = typeof ctx.fetchImpl === 'function' ? ctx.fetchImpl : globalThis.fetch;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Flipbook/1.0 (desktop reader; wikipedia import)', Accept: 'application/json' }
    });
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ABORT_ERR');
    logWith(ctx, `[wikipedia] ${aborted ? 'timed out' : 'request failed'}: ${err && err.message}`);
    throw new WikiError(
      aborted
        ? 'Wikipedia did not answer in time. Check the connection and try again.'
        : 'Wikipedia could not be reached. Check the connection and try again.',
      { code: 'network', cause: err }
    );
  } finally {
    clearTimeout(timer);
  }

  const payload = await readJson(response);
  if (!payload || typeof payload !== 'object') {
    throw new WikiError('Wikipedia sent an answer Flipbook could not read.', { code: 'network' });
  }
  if (payload.error) {
    const info = payload.error.info || payload.error.code || 'unknown error';
    throw new WikiError(`Wikipedia refused that query: ${info}.`, { code: 'refused' });
  }
  return payload;
}

function pagesOf(payload) {
  const queryBlock = payload && payload.query ? payload.query : null;
  const pages = queryBlock && Array.isArray(queryBlock.pages) ? queryBlock.pages : [];
  return pages.filter((page) => page && typeof page === 'object');
}

/**
 * Search Wikipedia and return rows ready to render.
 *
 * @returns {Promise<{query: string, lang: string, results: object[]}>}
 */
async function search(rawQuery, options = {}) {
  const term = plainSnippet(rawQuery);
  if (term.length < 2) {
    throw new WikiError('Type at least two characters to search Wikipedia.', { code: 'invalid' });
  }
  if (term.length > MAX_QUERY_CHARS) {
    throw new WikiError(`A Wikipedia search can be at most ${MAX_QUERY_CHARS} characters long.`, { code: 'invalid' });
  }
  const requested = Number(options.limit);
  const limit = Number.isFinite(requested) && requested > 0
    ? Math.max(1, Math.min(SEARCH_LIMIT_MAX, Math.floor(requested)))
    : 12;
  const lang = normaliseLang(options.lang);

  const payload = await query({
    action: 'query',
    generator: 'search',
    gsrsearch: term,
    gsrlimit: limit,
    gsrnamespace: 0,
    gsrprop: 'snippet|wordcount',
    prop: 'extracts|pageimages|info|categories',
    exintro: 1,
    explaintext: 1,
    exsentences: 2,
    exlimit: 'max',
    piprop: 'thumbnail',
    pithumbsize: 240,
    cllimit: 5,
    clshow: '!hidden',
    inprop: 'url',
    redirects: 1
  }, { ...options, lang });

  const rows = pagesOf(payload)
    .slice()
    .sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0))
    .map((page) => {
      const title = plainSnippet(page.title);
      if (!title) return null;
      const thumbnail = page.thumbnail && httpsUrl(page.thumbnail.source);
      return {
        pageid: Number(page.pageid) || null,
        title,
        extract: plainSnippet(page.extract),
        wordcount: Number(page.wordcount) || null,
        categories: (Array.isArray(page.categories) ? page.categories : [])
          .map((category) => plainSnippet(category && category.title).replace(/^Category:/i, ''))
          .filter(Boolean)
          .slice(0, 5),
        url: httpsUrl(page.fullurl) || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
        thumbnail,
        lang
      };
    })
    .filter(Boolean);

  return { query: term, lang, results: rows };
}

/**
 * The whole article as plain text, ready for the PDF renderer.
 *
 * `explaintext` keeps `== Section ==` markers, which is what makes a sectioned
 * PDF possible without scraping HTML. Redirects are followed, so searching
 * "USA" and opening "United States" both work.
 */
async function article(rawTitle, options = {}) {
  const title = plainSnippet(rawTitle);
  if (!title) throw new WikiError('An article title is required.', { code: 'invalid' });
  if (title.length > MAX_QUERY_CHARS) {
    throw new WikiError('That title is too long to be a Wikipedia article.', { code: 'invalid' });
  }
  const lang = normaliseLang(options.lang);

  const payload = await query({
    action: 'query',
    titles: title,
    prop: 'extracts|info',
    explaintext: 1,
    exlimit: 1,
    redirects: 1,
    inprop: 'url'
  }, { ...options, lang });

  const page = pagesOf(payload)[0];
  if (!page) throw new WikiError(`Wikipedia has no article called “${title}”.`, { code: 'notfound' });
  if (page.missing === true || page.missing === '') {
    throw new WikiError(`Wikipedia has no article called “${title}”.`, { code: 'notfound' });
  }
  const resolvedTitle = plainSnippet(page.title) || title;
  const text = String(page.extract == null ? '' : page.extract);
  if (!text.trim()) {
    throw new WikiError(`The article “${resolvedTitle}” came back without any text to read.`, { code: 'empty' });
  }

  return {
    pageid: Number(page.pageid) || null,
    title: resolvedTitle,
    lang,
    url: httpsUrl(page.fullurl) || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/\s+/g, '_'))}`,
    text: text.slice(0, MAX_TEXT_CHARS),
    truncated: text.length > MAX_TEXT_CHARS
  };
}

module.exports = {
  createClient: (options = {}) => ({
    search: (value, more = {}) => search(value, { ...options, ...more }),
    article: (value, more = {}) => article(value, { ...options, ...more })
  }),
  search,
  article,
  WikiError,
  normaliseLang,
  MAX_QUERY_CHARS
};
