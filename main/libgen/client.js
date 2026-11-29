const {
  DEFAULT_MIRRORS,
  TOPICS,
  SEARCH_COLUMNS,
  SEARCH_OBJECTS,
  USER_AGENT,
  SEARCH_TIMEOUT_MS,
  ADS_TIMEOUT_MS,
  PROBE_TIMEOUT_MS
} = require('./constants');
const { hasSearchTable, parseSearchHtml, parseAdsDownloadLink } = require('./parser');

class LibgenError extends Error {
  constructor(message, { code = 'error', status = null, cause = null } = {}) {
    super(message);
    this.name = 'LibgenError';
    this.code = code;
    this.status = status;
    if (cause) this.cause = cause;
  }
}

function normalizeMirror(mirror) {
  const raw = String(mirror || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch (_) {
    return null;
  }
}

function buildSearchUrl(mirror, { query, page = 1, topic = 'all', searchColumn = 'all' }) {
  const url = new URL('/index.php', mirror);
  url.searchParams.set('req', query);

  const columns = SEARCH_COLUMNS[searchColumn] || SEARCH_COLUMNS.all;
  for (const col of columns) {
    url.searchParams.append('columns[]', col);
  }

  for (const obj of SEARCH_OBJECTS) {
    url.searchParams.append('objects[]', obj);
  }

  const topics = TOPICS[topic] || TOPICS.all;
  for (const t of topics) {
    url.searchParams.append('topics[]', t);
  }

  url.searchParams.set('filesuns', 'all');
  url.searchParams.set('page', String(Math.max(1, Number(page) || 1)));
  return url.toString();
}

function buildMirrorOrder(preferredMirror, lastHealthyMirror, mirrors = DEFAULT_MIRRORS) {
  const seen = new Set();
  const ordered = [];
  const candidates = [preferredMirror, lastHealthyMirror, ...mirrors];
  for (const item of candidates) {
    const norm = normalizeMirror(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      ordered.push(norm);
    }
  }
  return ordered;
}

function createLibgenClient({ fetchImpl = globalThis.fetch, mirrors = DEFAULT_MIRRORS, log = () => {} } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('createLibgenClient requires a fetch implementation');
  }

  let lastHealthyMirror = normalizeMirror(mirrors[0]) || DEFAULT_MIRRORS[0];

  async function fetchWithTimeout(url, options = {}, timeoutMs = SEARCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const externalSignal = options.signal;
    let onAbort = null;
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        onAbort = () => controller.abort(externalSignal.reason);
        externalSignal.addEventListener('abort', onAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(new LibgenError('Request timed out.', { code: 'timeout' })), timeoutMs);
    try {
      const headers = {
        'User-Agent': USER_AGENT,
        ...(options.headers || {})
      };
      return await fetchImpl(url, {
        ...options,
        headers,
        signal: controller.signal
      });
    } catch (err) {
      if (err instanceof LibgenError) throw err;
      if (err && err.name === 'AbortError') {
        if (externalSignal && externalSignal.aborted) {
          throw new LibgenError('Request cancelled.', { code: 'cancelled', cause: err });
        }
        throw new LibgenError('Request timed out.', { code: 'timeout', cause: err });
      }
      throw new LibgenError(err && err.message ? err.message : 'Network error.', { code: 'network', cause: err });
    } finally {
      clearTimeout(timer);
      if (externalSignal && onAbort) {
        externalSignal.removeEventListener('abort', onAbort);
      }
    }
  }

  async function search({
    query,
    page = 1,
    topic = 'all',
    searchColumn = 'all',
    mirror = null,
    signal = null
  } = {}) {
    const cleanQuery = String(query == null ? '' : query).trim();
    if (cleanQuery.length < 2) {
      throw new LibgenError('Search query must be at least 2 characters.', { code: 'invalid' });
    }

    const cleanPage = Math.max(1, Number.parseInt(page, 10) || 1);
    const cleanTopic = Object.prototype.hasOwnProperty.call(TOPICS, topic) ? topic : 'all';
    const cleanColumn = Object.prototype.hasOwnProperty.call(SEARCH_COLUMNS, searchColumn) ? searchColumn : 'all';

    const candidates = buildMirrorOrder(mirror, lastHealthyMirror, mirrors);
    let lastError = null;

    for (const candidate of candidates) {
      const searchUrl = buildSearchUrl(candidate, {
        query: cleanQuery,
        page: cleanPage,
        topic: cleanTopic,
        searchColumn: cleanColumn
      });

      try {
        const res = await fetchWithTimeout(
          searchUrl,
          {
            method: 'GET',
            headers: {
              Cookie: 'covers=on',
              Accept: 'text/html,application/xhtml+xml'
            },
            signal
          },
          SEARCH_TIMEOUT_MS
        );

        if (res.status >= 500) {
          throw new LibgenError(`Mirror ${candidate} returned HTTP ${res.status}`, {
            code: 'http_5xx',
            status: res.status
          });
        }
        if (!res.ok) {
          throw new LibgenError(`Mirror ${candidate} returned HTTP ${res.status}`, {
            code: 'http_error',
            status: res.status
          });
        }

        const html = await res.text();
        if (!hasSearchTable(html)) {
          throw new LibgenError(`Mirror ${candidate} response is missing #tablelibgen`, {
            code: 'invalid_html'
          });
        }

        const books = parseSearchHtml(html, candidate);
        lastHealthyMirror = candidate;
        return {
          books,
          mirror: candidate,
          page: cleanPage,
          topic: cleanTopic,
          searchColumn: cleanColumn,
          query: cleanQuery
        };
      } catch (err) {
        if (err && err.code === 'cancelled') throw err;
        lastError = err instanceof LibgenError ? err : new LibgenError(err.message || 'Search failed', { cause: err });
        log(`mirror ${candidate} failed: ${lastError.message}`);
      }
    }

    throw lastError || new LibgenError('All LibGen mirrors failed.', { code: 'mirrors_exhausted' });
  }

  async function resolveDirectUrl({ md5, mirrors: itemMirrors = [], mirror = null, signal = null } = {}) {
    const cleanMd5 = String(md5 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(cleanMd5) && (!Array.isArray(itemMirrors) || itemMirrors.length === 0)) {
      throw new LibgenError('A valid 32-character MD5 or mirror URL is required.', { code: 'invalid' });
    }

    const adsCandidates = [];
    const seenUrls = new Set();

    // Prefer explicit ads.php URLs from the book's mirror list first
    if (Array.isArray(itemMirrors)) {
      for (const m of itemMirrors) {
        const raw = String(m || '').trim();
        if (!raw) continue;
        if (/ads\.php/i.test(raw) && !seenUrls.has(raw)) {
          seenUrls.add(raw);
          adsCandidates.push(raw);
        }
      }
    }

    // Add ads.php?md5=... across mirror rotation
    if (/^[a-f0-9]{32}$/.test(cleanMd5)) {
      for (const base of buildMirrorOrder(mirror, lastHealthyMirror, mirrors)) {
        const adsUrl = `${base}/ads.php?md5=${cleanMd5}`;
        if (!seenUrls.has(adsUrl)) {
          seenUrls.add(adsUrl);
          adsCandidates.push(adsUrl);
        }
      }
    }

    let lastError = null;
    for (const adsUrl of adsCandidates) {
      try {
        const res = await fetchWithTimeout(
          adsUrl,
          {
            method: 'GET',
            headers: {
              Cookie: 'covers=on',
              Accept: 'text/html,application/xhtml+xml,*/*'
            },
            signal
          },
          ADS_TIMEOUT_MS
        );

        if (res.status >= 500) {
          throw new LibgenError(`Ads mirror returned HTTP ${res.status}`, { code: 'http_5xx', status: res.status });
        }
        if (!res.ok) {
          throw new LibgenError(`Ads mirror returned HTTP ${res.status}`, { code: 'http_error', status: res.status });
        }

        const contentType = String(res.headers && res.headers.get ? res.headers.get('content-type') || '' : '').toLowerCase();
        const isHtml = !contentType || contentType.includes('text/html') || contentType.includes('application/xhtml');

        if (!isHtml) {
          const directUrl = res.url || adsUrl;
          const mirrorOrigin = normalizeMirror(adsUrl);
          if (mirrorOrigin) lastHealthyMirror = mirrorOrigin;
          return {
            url: directUrl,
            adsUrl,
            mirror: mirrorOrigin
          };
        }

        const html = await res.text();
        const getLink = parseAdsDownloadLink(html, res.url || adsUrl);
        if (!getLink) {
          throw new LibgenError(`No GET download link found on ${adsUrl}`, { code: 'no_get_link' });
        }

        const mirrorOrigin = normalizeMirror(adsUrl);
        if (mirrorOrigin) lastHealthyMirror = mirrorOrigin;
        return {
          url: getLink,
          adsUrl: res.url || adsUrl,
          mirror: mirrorOrigin
        };
      } catch (err) {
        if (err && err.code === 'cancelled') throw err;
        lastError = err instanceof LibgenError ? err : new LibgenError(err.message || 'Resolve failed', { cause: err });
        log(`resolve ${adsUrl} failed: ${lastError.message}`);
      }
    }

    throw lastError || new LibgenError('Could not resolve direct download link.', { code: 'resolve_failed' });
  }

  async function probeMirrors({ signal = null } = {}) {
    const list = buildMirrorOrder(null, lastHealthyMirror, mirrors);
    const results = await Promise.all(
      list.map(async (mirrorUrl) => {
        const start = Date.now();
        try {
          const res = await fetchWithTimeout(
            `${mirrorUrl}/`,
            { method: 'HEAD', signal },
            PROBE_TIMEOUT_MS
          );
          const latencyMs = Date.now() - start;
          const ok = res.status >= 200 && res.status < 400;
          return { mirror: mirrorUrl, ok, status: res.status, latencyMs, error: null };
        } catch (err) {
          return {
            mirror: mirrorUrl,
            ok: false,
            status: err && err.status ? err.status : null,
            latencyMs: Date.now() - start,
            error: err && err.message ? err.message : 'Unreachable'
          };
        }
      })
    );

    const healthy = results.find((r) => r.ok);
    if (healthy) {
      lastHealthyMirror = healthy.mirror;
    }
    return results;
  }

  return {
    search,
    resolveDirectUrl,
    probeMirrors,
    getActiveMirror: () => lastHealthyMirror,
    setActiveMirror: (mirror) => {
      const norm = normalizeMirror(mirror);
      if (norm) lastHealthyMirror = norm;
      return lastHealthyMirror;
    },
    getMirrors: () => [...mirrors]
  };
}

module.exports = {
  LibgenError,
  normalizeMirror,
  buildSearchUrl,
  createLibgenClient
};
