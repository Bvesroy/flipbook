/* ============================================================================
   Quelle CLI client: one function per subcommand the app actually uses.

   The CLI's own contract is the authority here — `quelle --json schema` prints
   the field list, exit codes and CiteKey rules, and the shapes below are taken
   from it (0.10.0). Nothing is scraped from rendered text: the app reads JSON
   or reports a failure.

   `--json` is a global flag and has to precede the subcommand; positional
   arguments always follow a `--` separator so a title is never parsed as an
   option.
   ========================================================================== */

const { QuelleError, DEFAULT_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS } = require('./runtime');
const { classifyQuery } = require('./contracts');

/** Only keys Quelle itself would mint; anything else is dropped, not quoted. */
function sanitizeTakenKeys(keys) {
  const out = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    const clean = String(key || '').trim();
    if (/^[A-Za-z0-9]{1,64}$/.test(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= 300) break;
  }
  return out;
}

function typeHintArgs({ book = false, article = false } = {}) {
  if (book && article) throw new QuelleError('A lookup cannot be both a book and an article.', { code: 'invalid' });
  if (book) return ['--book'];
  if (article) return ['--article'];
  return [];
}

/**
 * Build a client over a runtime.
 *
 * `describe` is injected so the client can be exercised against a fake
 * transport in tests without a Python process.
 */
function createQuelleClient({ runtime }) {
  if (!runtime) throw new Error('createQuelleClient requires a runtime');

  const schemaCache = { value: null };

  /**
   * Resolve anything Quelle accepts. Returns the Source dict (Publication plus
   * the `x_vcoeur` CiteKey block) unless `csl` asks for a CSL-JSON item.
   */
  function resolve(query, { settings = {}, downloadPdf = false, noCache = false, csl = false, hint = {}, taken = [], signal = null, timeoutMs = null } = {}) {
    const classified = classifyQuery(query);
    if (!classified.ok) throw new QuelleError(classified.message, { code: classified.code });
    const args = ['--json', 'resolve', ...typeHintArgs(hint)];
    if (csl) args.push('--csl');
    if (downloadPdf) args.push('--download-pdf');
    if (noCache) args.push('--no-cache');
    const keys = sanitizeTakenKeys(taken);
    if (keys.length && !csl) args.push('--taken', keys.join(','));
    args.push('--', classified.canonical);
    return runtime
      .invoke(args, { settings, signal, timeoutMs: timeoutMs || (downloadPdf ? DOWNLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS) })
      .then((payload) => ({ payload, query: classified }));
  }

  /** `fetch` is Quelle's article/book path: no web/media fallback, no CiteKey. */
  function fetch(query, { settings = {}, noCache = false, downloadPdf = false, hint = {}, signal = null } = {}) {
    const classified = classifyQuery(query);
    if (!classified.ok) throw new QuelleError(classified.message, { code: classified.code });
    if (classified.type === 'url' || classified.type === 'pdf') {
      throw new QuelleError('Use resolve for links and local PDFs.', { code: 'invalid' });
    }
    const args = ['--json', 'fetch', ...typeHintArgs(hint)];
    if (noCache) args.push('--no-cache');
    if (downloadPdf) args.push('--download-pdf');
    args.push('--', classified.canonical);
    return runtime
      .invoke(args, { settings, signal, timeoutMs: downloadPdf ? DOWNLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS })
      .then((payload) => ({ payload, query: classified }));
  }

  /** Candidate list across sources, fused by Quelle's own ranking. */
  function search(query, { settings = {}, limit = 10, hint = {}, sources = [], signal = null } = {}) {
    const classified = classifyQuery(query);
    if (!classified.ok) throw new QuelleError(classified.message, { code: classified.code });
    if (classified.type !== 'title') {
      // Searching for an identifier is a resolve; refusing keeps the two
      // commands' meanings distinct instead of guessing.
      throw new QuelleError('Search takes a title; use resolve for an identifier.', { code: 'invalid' });
    }
    const capped = Math.max(1, Math.min(50, Number(limit) || 10));
    const args = ['--json', 'search', ...typeHintArgs(hint), '--limit', String(capped)];
    const names = (Array.isArray(sources) ? sources : []).filter((s) => /^[a-z_]{2,32}$/.test(String(s)));
    for (const source of names) args.push('--source', source);
    args.push('--', classified.canonical);
    return runtime.invoke(args, { settings, signal }).then((payload) => ({ ...payload, query: classified }));
  }

  /** The static machine contract. Fetched once per process; it cannot drift. */
  async function schema({ settings = {} } = {}) {
    if (schemaCache.value) return schemaCache.value;
    const payload = await runtime.invoke(['--json', 'schema'], { settings, timeoutMs: 20000 });
    schemaCache.value = payload;
    return payload;
  }

  /** Quelle's own cache is separate from Flipbook's; this reads it honestly. */
  function cacheShow(query, { settings = {} } = {}) {
    const classified = classifyQuery(query);
    if (!classified.ok) throw new QuelleError(classified.message, { code: classified.code });
    return runtime
      .invoke(['--json', 'cache', 'show', '--', classified.canonical], { settings, timeoutMs: 15000 })
      .then((payload) => ({ payload, query: classified }));
  }

  function cacheList({ settings = {}, limit = 25 } = {}) {
    const capped = Math.max(1, Math.min(200, Number(limit) || 25));
    return runtime.invoke(['--json', 'cache', 'list', '--limit', String(capped)], { settings, timeoutMs: 15000 });
  }

  return { resolve, fetch, search, schema, cacheShow, cacheList, resetSchema: () => { schemaCache.value = null; } };
}

module.exports = { createQuelleClient, sanitizeTakenKeys, typeHintArgs };
