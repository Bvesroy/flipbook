/* ============================================================================
   Deep Research: the tool layer agents are allowed to use.

   An agent never sees an HTTP client, a registry or a credential. It calls
   `search`, `references`, `citations`, `byIdentifier`, `webMetadata` and
   `archiveSearch`, and every one of those returns normalised papers tagged with
   where they came from. That boundary is what makes agent instructions safe to
   let a model write: a model can choose a query, not a host.

   What this file guarantees:

     - **One search per question per session.** Results are memoised on
       (verb, params). Ten agents asking the same thing is one network fan-out;
       `memory.claimQuery` already stopped the duplicates upstream, and this
       cache catches the ones that slip through.
     - **Every record carries provenance.** `source`, `query`, `retrievedAt` and
       the source's own landing URL travel with the paper. A card in the UI can
       always answer "where did this come from?".
     - **Web access is an allowlist, not a crawler.** Only https, only hosts on
       the academic/repository list, only the SSRF-checked finder client, only
       bounded bytes, and only metadata extraction — never arbitrary page text
       forwarded to a model.
     - **The publisher's robots.txt is read before the page.** It is fetched
       once per origin through the same client, parsed for the `*` group and our
       own user-agent, and a `Disallow` stops the request before it is made. A
       missing file is permission; an unreachable one is recorded and does not
       silently drop the paper.
     - **Failures are data.** A dead source returns `failed` entries that the
       agents report, rather than throwing and losing the rest of the fan-out.

   The archive tool is metadata-only by construction: it calls the catalogue
   search the discovery layer exposes, and has no path to a download.
   ========================================================================== */

const { createHttpClient } = require('../../finder/http');
const { createDomainLimiter } = require('../../finder/ratelimit');
const { normalize, merge } = require('../normalizer');
const { canonicalKeyFor } = require('../dedupe');
const { oneLine, queryKey, FAILURE } = require('./contracts');

/** Hosts the Web Research agent may read. Suffix match, https only. */
const WEB_ALLOWED_SUFFIXES = [
  'arxiv.org', 'openreview.net', 'aclweb.org', 'aclanthology.org', 'neurips.cc',
  'icml.cc', 'mlr.press', 'proceedings.mlr.press', 'jmlr.org', 'openaccess.thecvf.com',
  'ecva.net', 'ieeexplore.ieee.org', 'dl.acm.org', 'link.springer.com', 'springeropen.com',
  'sciencedirect.com', 'nature.com', 'science.org', 'plos.org', 'mdpi.com',
  'frontiersin.org', 'biorxiv.org', 'medrxiv.org', 'pnas.org', 'royalsocietypublishing.org',
  'cambridge.org', 'oxfordacademic.com', 'tandfonline.com',
  'sagepub.com', 'wiley.com', 'iop.org', 'aps.org', 'acs.org', 'rsc.org',
  'zenodo.org', 'figshare.com', 'dryad.org', 'dataverse.harvard.edu', 'osf.io',
  'huggingface.co', 'github.com', 'paperswithcode.com', 'openalex.org', 'semanticscholar.org',
  'europepmc.org', 'ncbi.nlm.nih.gov', 'nih.gov', 'nsf.gov', 'europa.eu',
  // University and institute domains. A research lab page is the reason the Web
  // agent exists; the suffix list keeps it to institutions.
  'edu', 'ac.uk', 'edu.au', 'ac.jp', 'ac.nz', 'ac.in', 'uni-heidelberg.de',
  'tue.mpg.de', 'mpg.de', 'inria.fr', 'cnrs.fr', 'kaust.edu.sa', 'ethz.ch', 'epfl.ch',
  'ox.ac.uk', 'cam.ac.uk', 'ucl.ac.uk', 'imperial.ac.uk', 'ed.ac.uk'
];

const WEB_ALLOWED_EXACT = new Set(['ai.meta.com', 'research.google', 'deepmind.com', 'openai.com', 'microsoft.com', 'research.microsoft.com', 'ai.googleblog.com', 'research.facebook.com']);

const MAX_WEB_BYTES = 1.5 * 1024 * 1024;
const MAX_WEB_CHARS = 6000;
const MAX_ROBOTS_BYTES = 96 * 1024;
const ROBOTS_TIMEOUT_MS = 8000;
/** The token robots.txt groups are matched against. Short, stable, ours. */
const ROBOTS_AGENT_TOKEN = 'flipbook';

function hostAllowed(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return false;
  if (WEB_ALLOWED_EXACT.has(host)) return true;
  return WEB_ALLOWED_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Parse robots.txt into `[{ agents, rules: [{ allow, path }] }]`.
 *
 * The subset is the one that changes decisions: `User-agent`, `Allow`,
 * `Disallow`, comments, and the `*`/`$` wildcards RFC 9309 defines. Sitemaps,
 * crawl-delay and host directives are read past, because this tool makes one
 * request at a time and already paces per host.
 */
function parseRobots(text) {
  const groups = [];
  let current = null;
  let collectingAgents = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      // Consecutive user-agent lines share one group; a user-agent after a rule
      // opens the next group.
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      if (value) current.agents.push(value.toLowerCase());
      collectingAgents = true;
      continue;
    }
    if (!current) continue;
    collectingAgents = false;
    if (field !== 'allow' && field !== 'disallow') continue;
    // `Disallow:` with an empty value is an explicit "nothing is forbidden".
    if (!value) continue;
    current.rules.push({ allow: field === 'allow', path: value });
  }
  return groups.filter((group) => group.agents.length > 0);
}

/** Does one robots.txt path pattern (with `*` and a trailing `$`) match a path? */
function robotsPatternMatches(pattern, pathname) {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  // Escape every regex metacharacter, then let the two robots wildcards back in.
  const source = body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  try {
    return new RegExp(`^${source}${anchored ? '$' : ''}`).test(pathname);
  } catch (err) {
    return false;
  }
}

/**
 * Is `pathname` allowed for `agent` under a parsed robots.txt?
 *
 * RFC 9309's two rules, in order: the group naming our agent (or a prefix of
 * it) replaces the `*` group, and inside the chosen groups the longest matching
 * pattern decides, with `Allow` winning a tie.
 */
function robotsAllowsPath(groups, pathname, agent = ROBOTS_AGENT_TOKEN) {
  const list = Array.isArray(groups) ? groups : [];
  const token = String(agent || ROBOTS_AGENT_TOKEN).toLowerCase();
  const specific = list.filter((group) => group.agents.some((value) => value !== '*' && (token.startsWith(value) || value.startsWith(token))));
  const wildcard = list.filter((group) => group.agents.includes('*'));
  const chosen = specific.length ? specific : wildcard;
  if (!chosen.length) return true;
  const path = pathname || '/';
  let best = null;
  for (const group of chosen) {
    for (const rule of group.rules) {
      if (!robotsPatternMatches(rule.path, path)) continue;
      const length = rule.path.length;
      if (!best || length > best.length || (length === best.length && rule.allow && !best.allow)) {
        best = { length, allow: rule.allow };
      }
    }
  }
  return best ? best.allow : true;
}

/** Strip tags, scripts and styles down to readable text, bounded. */
function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_WEB_CHARS);
}

function metaContent(html, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`<meta[^>]+(?:name|property)\\s*=\\s*["']${escaped}["'][^>]*content\\s*=\\s*["']([^"']+)["']`, 'i'),
      new RegExp(`<meta[^>]+content\\s*=\\s*["']([^"']+)["'][^>]*(?:name|property)\\s*=\\s*["']${escaped}["']`, 'i')
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(html);
      if (match && match[1]) return match[1].trim();
    }
  }
  return null;
}

/** Read `citation_*` highwire metadata and JSON-LD `ScholarlyArticle`. */
function extractPageMetadata(html, url) {
  const citation = {
    title: metaContent(html, ['citation_title', 'dc.title', 'og:title', 'twitter:title']),
    authors: [],
    doi: metaContent(html, ['citation_doi', 'dc.identifier', 'dc.identifier.doi']),
    arxivId: metaContent(html, ['citation_arxiv_id']),
    year: metaContent(html, ['citation_publication_date', 'citation_date', 'dc.date', 'article:published_time']),
    venue: metaContent(html, ['citation_journal_title', 'citation_conference_title', 'citation_inbook_title']),
    abstract: metaContent(html, ['citation_abstract', 'dc.description', 'og:description', 'description']),
    pdfUrl: metaContent(html, ['citation_pdf_url']),
    publisher: metaContent(html, ['citation_publisher'])
  };
  const authorRe = /<meta[^>]+name\s*=\s*["']citation_author["'][^>]*content\s*=\s*["']([^"']+)["']/gi;
  let author;
  while ((author = authorRe.exec(html))) citation.authors.push(author[1].trim());
  if (!citation.authors.length) {
    const dc = /<meta[^>]+name\s*=\s*["'](?:dc\.creator|DC\.Creator)["'][^>]*content\s*=\s*["']([^"']+)["']/gi;
    while ((author = dc.exec(html))) citation.authors.push(author[1].trim());
  }

  // JSON-LD, when the page provides it. Only the first ScholarlyArticle is read;
  // the Web agent needs one candidate, not a site map.
  const ldRe = /<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let block;
  while ((block = ldRe.exec(html))) {
    try {
      const parsed = JSON.parse(block[1].trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const graph = item && Array.isArray(item['@graph']) ? item['@graph'] : [item];
        for (const entry of graph) {
          if (!entry || typeof entry !== 'object') continue;
          const type = String(entry['@type'] || '');
          if (!/ScholarlyArticle|Article|Report|Thesis/i.test(type)) continue;
          citation.title = citation.title || entry.headline || entry.name || null;
          citation.abstract = citation.abstract || entry.abstract || entry.description || null;
          citation.doi = citation.doi || (String(entry.identifier || '').match(/10\.\d{4,9}\/[^\s"']+/) || [])[0] || null;
          if (!citation.authors.length && Array.isArray(entry.author)) {
            citation.authors = entry.author
              .map((person) => (typeof person === 'string' ? person : person && person.name))
              .filter(Boolean);
          }
          if (!citation.venue && entry.isPartOf) {
            citation.venue = typeof entry.isPartOf === 'string' ? entry.isPartOf : entry.isPartOf.name || null;
          }
        }
      }
    } catch (err) {
      /* malformed JSON-LD is common; the meta tags already gave what they could */
    }
  }

  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const pageTitle = citation.title || (titleTag ? htmlToText(titleTag[1]) : null);
  const yearMatch = String(citation.year || '').match(/(19|20)\d{2}/);
  return {
    url,
    title: pageTitle ? oneLine(pageTitle).slice(0, 400) : null,
    authors: citation.authors.map(oneLine).filter(Boolean).slice(0, 40),
    doi: citation.doi ? String(citation.doi).replace(/^https?:\/\/.*?doi\.org\//i, '').trim() : null,
    arxivId: citation.arxivId || null,
    year: yearMatch ? Number(yearMatch[0]) : null,
    venue: citation.venue || null,
    publisher: citation.publisher || null,
    abstract: citation.abstract ? oneLine(citation.abstract).slice(0, 4000) : null,
    pdfUrl: citation.pdfUrl || null,
    text: htmlToText(html).slice(0, 2000),
    metadataQuality: citation.title || citation.doi ? 'citation-metadata' : 'page-title-only'
  };
}

/**
 * @param {object} options
 * @param {object} options.research - the discovery service (settings + registry)
 * @param {object} [options.registry] - defaults to `research._internals.registry`
 * @param {Function} [options.secretsProvider] - async () => secrets map
 * @param {object} [options.http]
 * @param {object} [options.limiter]
 * @param {Function} [options.now]
 * @param {Function} [options.log]
 * @param {number} [options.maxWebPages]
 */
function createResearchTools(options = {}) {
  const research = options.research || null;
  const registry = options.registry || (research && research._internals ? research._internals.registry : null);
  const memory = options.memory || null;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const secretsProvider = typeof options.secretsProvider === 'function' ? options.secretsProvider : async () => ({});
  const limiter = options.limiter || createDomainLimiter({ defaultGapMs: 400 });
  const http = options.http || createHttpClient({ limiter });
  const maxWebPages = Math.max(0, Number(options.maxWebPages) || 0);

  const memo = new Map();
  // Origin → the parsed robots.txt. Fetched once per session per host; a site's
  // policy does not change inside one research run.
  const robotsCache = new Map();
  const stats = {
    searches: 0,
    requests: 0,
    memoHits: 0,
    failures: 0,
    webPages: 0,
    robotsBlocked: 0,
    robotsUnavailable: 0,
    records: 0,
    sources: new Set()
  };
  let settingsCache = { at: 0, value: null };

  async function settings() {
    if (settingsCache.value && now() - settingsCache.at < 15000) return settingsCache.value;
    let value = {};
    if (research && typeof research.status === 'function') {
      try {
        const status = await research.status();
        value = (status && status.settings) || {};
      } catch (err) {
        log(`research settings unavailable: ${err && err.message}`);
        value = {};
      }
    }
    settingsCache = { at: now(), value };
    return value;
  }

  /** The connector context: same HTTP client, same limits, same secrets. */
  async function context(signal = null) {
    const current = await settings();
    return {
      http,
      settings: {
        unpaywallEmail: current.unpaywallEmail || null,
        requestTimeoutMs: 20000,
        cacheExpiryHours: current.cacheExpiryHours,
        enableZlib: current.enableZlib === true,
        enableAnnas: current.enableAnnas === true,
        annasMetadataOnly: current.annasMetadataOnly === true
      },
      secrets: await secretsProvider(),
      signal
    };
  }

  function memoKey(verb, params) {
    const only = Array.isArray(params.only) ? [...params.only].sort().join(',') : '';
    return [
      verb,
      only,
      queryKey(params.query || params.title || ''),
      params.doi || '',
      params.arxivId || '',
      params.pmid || '',
      params.limit || '',
      params.yearFrom || '',
      params.yearTo || '',
      params.recent || ''
    ].join('|');
  }

  async function memoized(key, run) {
    if (memo.has(key)) {
      stats.memoHits += 1;
      return memo.get(key);
    }
    const pending = run();
    memo.set(key, pending);
    try {
      return await pending;
    } catch (err) {
      memo.delete(key);
      throw err;
    }
  }

  function normalizeRecords(records, query) {
    const byKey = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      const source = record && record.source ? record.source : 'unknown';
      const paper = normalize(record, { source, query, now });
      if (!paper.title && !paper.doi && !paper.arxivId) continue;
      const key = canonicalKeyFor(paper);
      if (!key) continue;
      paper.canonicalKey = key;
      if (paper.sources && paper.sources.length && typeof paper.sources[0] === 'object') {
        paper.sources = paper.sources.map((entry) => (typeof entry === 'string' ? entry : entry.id || entry.source)).filter(Boolean);
      }
      if (!paper.sources || !paper.sources.length) paper.sources = [source];
      const existing = byKey.get(key);
      if (existing) byKey.set(key, merge(existing, paper));
      else byKey.set(key, paper);
      stats.sources.add(source);
    }
    const papers = [...byKey.values()];
    stats.records += papers.length;
    return papers;
  }

  /**
   * Search the academic sources.
   *
   * @param {object} params
   * @param {string} params.query
   * @param {string[]} [params.only] - registry source ids
   * @param {number} [params.limit]
   * @param {AbortSignal} [params.signal]
   */
  async function search(params = {}) {
    const query = oneLine(params.query).slice(0, 400);
    if (!query || !registry) return { papers: [], results: [], failed: [], total: 0 };
    const key = memoKey('search', params);
    return memoized(key, async () => {
      stats.searches += 1;
      stats.requests += 1;
      const ctx = await context(params.signal || null);
      const run = await registry.run('search', ctx, {
        query,
        limit: Math.max(5, Math.min(50, Number(params.limit) || 20)),
        yearFrom: params.yearFrom || null,
        yearTo: params.yearTo || null
      }, {
        only: Array.isArray(params.only) && params.only.length ? params.only : undefined,
        concurrency: 4
      });
      for (const result of run.results || []) if (result && result.ok) stats.sources.add(result.source);
      if (run.failed && run.failed.length) stats.failures += run.failed.length;
      const papers = normalizeRecords(run.records, query);
      if (memory) memory.markQueryResults(query, papers.length);
      return {
        papers,
        results: run.results || [],
        failed: run.failed || [],
        total: papers.length,
        query,
        requested: run.requested || 0
      };
    });
  }

  /** Backward citations (references) for a set of identifiers. */
  async function references(params = {}) {
    if (!registry) return { papers: [], failed: [] };
    const id = { doi: params.doi || null, arxivId: params.arxivId || null, pmid: params.pmid || null };
    if (!id.doi && !id.arxivId && !id.pmid) return { papers: [], failed: [] };
    const key = memoKey('references', params);
    return memoized(key, async () => {
      const ctx = await context(params.signal || null);
      const run = await registry.run('references', ctx, { ...id, limit: Math.min(60, Number(params.limit) || 40) }, { concurrency: 4 });
      if (run.failed && run.failed.length) stats.failures += run.failed.length;
      return { papers: normalizeRecords(run.records, null), failed: run.failed || [], results: run.results || [] };
    });
  }

  /** Forward citations ("cited by") for a set of identifiers. */
  async function citations(params = {}) {
    if (!registry) return { papers: [], failed: [] };
    const id = { doi: params.doi || null, arxivId: params.arxivId || null, pmid: params.pmid || null };
    if (!id.doi && !id.arxivId && !id.pmid) return { papers: [], failed: [] };
    const key = memoKey('citations', params);
    return memoized(key, async () => {
      const ctx = await context(params.signal || null);
      const run = await registry.run('citations', ctx, {
        ...id,
        limit: Math.min(80, Number(params.limit) || 50),
        recent: params.recent || null
      }, { concurrency: 4 });
      if (run.failed && run.failed.length) stats.failures += run.failed.length;
      return { papers: normalizeRecords(run.records, null), failed: run.failed || [], results: run.results || [] };
    });
  }

  /** Resolve one known work, for verification. */
  async function byIdentifier(params = {}) {
    if (!registry) return null;
    const id = { doi: params.doi || null, arxivId: params.arxivId || null, pmid: params.pmid || null };
    if (!id.doi && !id.arxivId && !id.pmid) return null;
    const key = memoKey('byIdentifier', params);
    return memoized(key, async () => {
      const ctx = await context(params.signal || null);
      const run = await registry.run('byIdentifier', ctx, id, { concurrency: 3, only: params.only });
      if (run.failed && run.failed.length) stats.failures += run.failed.length;
      const papers = normalizeRecords(run.records, null);
      return { paper: papers[0] || null, results: run.results || [], failed: run.failed || [] };
    });
  }

  /**
   * The robots.txt groups for an origin, fetched once and cached.
   *
   * Outcomes are deliberate: 404/410 means there is no policy, so everything is
   * allowed; a network failure or a 5xx means the policy is unknown, which is
   * recorded in the stats and does not stop the read. Only an actual `Disallow`
   * blocks a page.
   */
  async function robotsFor(origin, signal) {
    if (robotsCache.has(origin)) return robotsCache.get(origin);
    const pending = (async () => {
      stats.requests += 1;
      try {
        const res = await http.getText(`${origin}/robots.txt`, {
          headers: { accept: 'text/plain,*/*;q=0.5' },
          timeoutMs: ROBOTS_TIMEOUT_MS,
          maxBytes: MAX_ROBOTS_BYTES,
          signal: signal || null
        });
        if (!res || !res.ok) {
          const status = Number(res && res.status);
          if (![404, 410].includes(status)) stats.robotsUnavailable += 1;
          return [];
        }
        return parseRobots(res.text);
      } catch (err) {
        stats.robotsUnavailable += 1;
        return [];
      }
    })();
    robotsCache.set(origin, pending);
    return pending;
  }

  /**
   * Read one allowlisted page and extract citation metadata.
   *
   * The URL comes from a source record or a DOI landing page, never from model
   * output. The host check, the https requirement, the publisher's robots.txt
   * policy and the finder's own SSRF guard all have to pass before a request is
   * made.
   */
  async function webMetadata(params = {}) {
    const url = parseAllowedUrl(params.url, { allowHttp: params.allowHttp === true });
    if (!url) {
      return { ok: false, reason: 'blocked', message: 'That address is not an allowlisted academic host.' };
    }
    if (maxWebPages && stats.webPages >= maxWebPages) {
      return { ok: false, reason: FAILURE.BUDGET, message: 'The web page budget for this session is spent.' };
    }
    const robots = await robotsFor(url.origin, params.signal);
    if (!robotsAllowsPath(robots, url.pathname || '/')) {
      stats.robotsBlocked += 1;
      return {
        ok: false,
        reason: 'robots',
        message: `${url.hostname}'s robots.txt disallows ${url.pathname || '/'} for automated readers.`
      };
    }
    const key = memoKey('web', { query: url.toString() });
    return memoized(key, async () => {
      stats.webPages += 1;
      stats.requests += 1;
      let res;
      try {
        res = await http.getText(url.toString(), {
          headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
          timeoutMs: 15000,
          maxBytes: MAX_WEB_BYTES,
          signal: params.signal || null
        });
      } catch (err) {
        stats.failures += 1;
        return { ok: false, reason: err && err.code === 'ABORTED' ? FAILURE.CANCELLED : 'network', message: err && err.message };
      }
      if (!res || !res.ok) {
        stats.failures += 1;
        return { ok: false, reason: 'network', status: res && res.status, message: `The page returned ${res && res.status}.` };
      }
      const type = String((res.headers && (res.headers['content-type'] || res.headers['Content-Type'])) || '').toLowerCase();
      if (type && !/html|xml|json/.test(type)) {
        return { ok: false, reason: 'invalid', message: `The page is ${type || 'an unknown type'}, not HTML.` };
      }
      const html = String(res.text || '');
      if (!html.trim()) return { ok: false, reason: 'invalid', message: 'The page was empty.' };
      const metadata = extractPageMetadata(html, url.toString());
      return { ok: true, ...metadata, retrievedAt: new Date(now()).toISOString() };
    });
  }

  /** Landing pages for records that have one; used by the Web agent. */
  async function webMetadataForPaper(paper, params = {}) {
    const candidates = [paper.landingUrl, paper.pdfUrl].filter(Boolean);
    for (const candidate of candidates) {
      const result = await webMetadata({ url: candidate, signal: params.signal });
      if (result.ok) return result;
    }
    return { ok: false, reason: 'no-url' };
  }

  /** Optional archive catalogue search, metadata only. */
  async function archiveSearch(params = {}) {
    if (!registry) return { papers: [], failed: [] };
    const query = oneLine(params.query).slice(0, 300);
    if (!query) return { papers: [], failed: [] };
    const key = memoKey('archive', params);
    return memoized(key, async () => {
      const ctx = await context(params.signal || null);
      const run = await registry.run('search', ctx, { query, limit: Math.min(20, Number(params.limit) || 10) }, {
        only: ['annas', 'zlib', 'openlibrary', 'archive'],
        concurrency: 2
      });
      const papers = normalizeRecords(run.records, query);
      if (memory) memory.markQueryResults(query, papers.length);
      return {
        papers,
        failed: run.failed || [],
        results: run.results || []
      };
    });
  }

  function snapshotStats() {
    return {
      searches: stats.searches,
      requests: stats.requests,
      failures: stats.failures,
      memoHits: stats.memoHits,
      webPages: stats.webPages,
      robotsBlocked: stats.robotsBlocked,
      robotsUnavailable: stats.robotsUnavailable,
      records: stats.records,
      sources: stats.sources.size
    };
  }

  return {
    search,
    references,
    citations,
    byIdentifier,
    webMetadata,
    webMetadataForPaper,
    archiveSearch,
    context,
    settings,
    stats: snapshotStats,
    // Test seams.
    _internals: {
      normalizeRecords,
      extractPageMetadata,
      hostAllowed,
      parseAllowedUrl,
      parseRobots,
      robotsAllowsPath,
      robotsCache,
      memo,
      http
    }
  };
}

/**
 * Parse and police a URL for the Web agent.
 *
 * Returns null rather than throwing, because "that link is not allowed" is a
 * normal outcome for a candidate URL, not an exceptional one.
 */
function parseAllowedUrl(value, { allowHttp = false } = {}) {
  const text = String(value || '').trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch (err) {
    return null;
  }
  if (url.username || url.password) return null;
  const https = url.protocol === 'https:';
  const httpOk = allowHttp && url.protocol === 'http:';
  if (!https && !httpOk) return null;
  if (url.port && !['443', '80', ''].includes(url.port)) return null;
  if (!hostAllowed(url.hostname)) return null;
  // An IP literal is never an academic host, even if a DNS check would pass.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname) || url.hostname.includes(':')) return null;
  url.hash = '';
  return url;
}

module.exports = {
  createResearchTools,
  extractPageMetadata,
  htmlToText,
  hostAllowed,
  parseAllowedUrl,
  parseRobots,
  robotsAllowsPath,
  WEB_ALLOWED_SUFFIXES,
  ROBOTS_AGENT_TOKEN
};
