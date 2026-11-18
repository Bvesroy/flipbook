/* ============================================================================
   PDF Finder: one book, one resolution.

   The pipeline is the two-stage machine ZotFetch documents, with the Zotero
   specifics removed and Flipbook's rules put in their place:

     extractIdentifiers()  → DOI / arXiv id / PMID / PMCID / URL
     Crossref              → recover a DOI from a title, once, if none exists
     SourceResolver[]      → where the paper might live, highest priority first
     PDFResolver chain     → prove it is a PDF, and get the final URL

   Two behaviours are worth stating because they are what keep a 50-item batch
   from turning into a rate-limit incident:

     - sources are built in priority bands, so a paper that resolves through
       arXiv never spends a Unpaywall and an OpenAlex request to find out;
     - a host that answers with a challenge is aborted for the rest of *this*
       item, and remembered per (DOI, host) for the rest of the session, so the
       same wall is not hit twice.
   ========================================================================== */

const { REASON_SEVERITY, CHALLENGE_PRONE_HOSTS, AUTH_REASONS } = require('./constants');
const { extractIdentifiers, canSearch, mergeIdentifiers, domainOf } = require('./identifiers');
const { createSources, selectSources, createCrossrefLookup } = require('./sources');
const { createResolverChain } = require('./resolvers');
const { hostMatches } = require('./security');
const { FinderError } = require('./errors');

const PRIORITY_BANDS = [110, 90, 80, -Infinity];
const MAX_ATTEMPTS_PER_HOST = 2;

function severity(reason) {
  return REASON_SEVERITY[reason] == null ? 0 : REASON_SEVERITY[reason];
}

function worst(current, next) {
  return severity(next) > severity(current) ? next : current;
}

/**
 * @param {object} options
 * @param {object} options.http                    - createHttpClient() instance
 * @param {object} options.limiter                 - createDomainLimiter() instance
 * @param {Function} options.context               - async () => { settings, secrets }
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 */
function createPipeline(options = {}) {
  const http = options.http;
  const limiter = options.limiter;
  const getContext = options.context;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = options.now || (() => Date.now());

  if (!http) throw new Error('createPipeline needs an http client');
  if (typeof getContext !== 'function') throw new Error('createPipeline needs a context provider');

  const crossref = createCrossrefLookup();
  const resolverChain = createResolverChain({ useBrowser: true });

  /** Session-scoped memory of (doi, host) challenge events. */
  const negativeCache = new Map();
  const CACHE_TTL_MS = 30 * 60 * 1000;

  function negativeKey(doi, host) {
    return `${doi || ''}|${host}`;
  }

  function negativeCached(doi, host) {
    const entry = negativeCache.get(negativeKey(doi, host));
    if (!entry) return false;
    if (entry.until <= now()) {
      negativeCache.delete(negativeKey(doi, host));
      return false;
    }
    return true;
  }

  function rememberChallenge(doi, host, reason) {
    if (!doi || !host) return;
    // A verification wall is worth remembering; a plain "no PDF here" is not,
    // because the next item may legitimately need that same publisher.
    if (!AUTH_REASONS.has(reason)) return;
    negativeCache.set(negativeKey(doi, host), { reason, until: now() + CACHE_TTL_MS });
  }

  function resetSession() {
    negativeCache.clear();
  }

  /**
   * Build candidates in priority bands. Each band only builds the sources that
   * can contribute to it, so the fast sources answer before the slow ones are
   * even asked.
   */
  async function* candidateStream(ids, ctx, sources) {
    const built = new Set();
    let pending = [];

    for (const threshold of PRIORITY_BANDS) {
      for (let index = 0; index < sources.length; index += 1) {
        if (built.has(index)) continue;
        const source = sources[index];
        if (source.priority < threshold) continue;
        built.add(index);
        if (typeof source.enabled === 'function' && !source.enabled(ctx)) continue;
        try {
          const candidates = await source.candidates(ids, {
            http: ctx.http,
            secrets: ctx.secrets,
            settings: ctx.settings,
            signal: ctx.signal,
            limiter
          });
          for (const entry of Array.isArray(candidates) ? candidates : []) {
            if (entry) pending.push({ entry, sourceIndex: index });
          }
        } catch (err) {
          if (err && (err.name === 'AbortError' || err.reason === 'cancelled')) throw err;
          log(`[finder] source ${source.id} produced no candidates: ${err && err.reason ? err.reason : 'error'}`);
        }
      }

      const ready = pending.filter((item) => item.entry.priority >= threshold);
      pending = pending.filter((item) => item.entry.priority < threshold);
      ready.sort((a, b) => (b.entry.priority - a.entry.priority)
        || (sources[a.sourceIndex].priority - sources[b.sourceIndex].priority)
        || (a.sourceIndex - b.sourceIndex));
      for (const item of ready) yield item.entry;
    }
  }

  /**
   * Resolve one book to a verified PDF URL.
   *
   * @param {object} book
   * @param {object} [itemOptions]
   * @param {object} [itemOptions.paper]  - the `paper_meta` row
   * @param {'fast'|'ultra'|'full'|'fallback'} [itemOptions.mode]
   * @param {AbortSignal} [itemOptions.signal]
   */
  async function resolve(book, itemOptions = {}) {
    const started = now();
    const base = await getContext();
    const mode = itemOptions.mode || ((base.settings.ultraFast && 'ultra') || (base.settings.fastMode ? 'fast' : 'full'));
    const ctx = {
      ...base,
      http,
      signal: itemOptions.signal || null
    };

    let ids = extractIdentifiers(book, { paper: itemOptions.paper });

    const attempts = [];
    const finish = (result) => ({ ...result, ids, attempts, durationMs: now() - started });

    // ---- Identifier recovery (skipped in Ultra Fast, by design) ------------
    // This runs before the searchability check on purpose: a book that carries
    // only a title is not hopeless, it needs one lookup to become a DOI.
    if (!ids.doi && ids.title && mode !== 'ultra') {
      try {
        const found = await crossref.lookup(ids, ctx);
        if (found && found.doi) {
          ids = mergeIdentifiers(ids, { doi: found.doi });
          attempts.push({ sourceId: 'crossref', label: 'Crossref', stage: 'identifier', outcome: 'recovered', detail: found.score });
        } else {
          // "Crossref answered, and it does not know this title" is different
          // from "Crossref was unreachable", and the reader can see which.
          attempts.push({ sourceId: 'crossref', label: 'Crossref', stage: 'identifier', outcome: 'not-found' });
        }
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.reason === 'cancelled')) throw err;
        attempts.push({ sourceId: 'crossref', label: 'Crossref', stage: 'identifier', outcome: 'failed', reason: 'network' });
      }
    }

    if (!canSearch(ids)) {
      return finish({ ok: false, reason: 'no-identifiers' });
    }

    // ---- Source → PDF resolver ---------------------------------------------
    const allSources = createSources(ctx.settings);
    const sources = selectSources(allSources, { mode, enabled: ctx.settings.enabledSources });

    const seenCandidates = new Set();
    const abortedHosts = new Set();
    const hostAttempts = new Map();
    let lastReason = 'nopdf';

    for await (const candidate of candidateStream(ids, ctx, sources)) {
      if (itemOptions.signal && itemOptions.signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError', cancelled: true });

      const host = domainOf(candidate.url);
      const effectiveHost = (candidate.meta && candidate.meta.publisherHost) || host;
      const challengeProne = hostMatches(effectiveHost, CHALLENGE_PRONE_HOSTS);

      // The same URL from two providers is one request, not two.
      const key = `${candidate.sourceId}|${candidate.url}`;
      if (seenCandidates.has(key)) continue;
      seenCandidates.add(key);

      if (ids.doi && negativeCached(ids.doi, effectiveHost)) {
        attempts.push({ sourceId: candidate.sourceId, label: candidate.label, host: effectiveHost, outcome: 'skipped', reason: 'auth' });
        continue;
      }
      if (challengeProne && abortedHosts.has(effectiveHost)) {
        attempts.push({ sourceId: candidate.sourceId, label: candidate.label, host: effectiveHost, outcome: 'skipped', reason: 'auth' });
        continue;
      }
      if (challengeProne) {
        const count = (hostAttempts.get(effectiveHost) || 0) + 1;
        if (count > MAX_ATTEMPTS_PER_HOST) {
          attempts.push({ sourceId: candidate.sourceId, label: candidate.label, host: effectiveHost, outcome: 'skipped', reason: 'blocked' });
          continue;
        }
        hostAttempts.set(effectiveHost, count);
      }

      const allowPrivateHost = candidate.meta && candidate.meta.privateHost ? candidate.meta.privateHost : '';
      let result;
      try {
        result = await resolverChain.resolve(candidate, {
          http,
          settings: ctx.settings,
          signal: itemOptions.signal,
          allowPrivateHost
        });
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.reason === 'cancelled')) throw err;
        result = { ok: false, reason: err && err.reason ? err.reason : 'network' };
      }

      if (result.ok) {
        attempts.push({
          sourceId: candidate.sourceId,
          label: candidate.label,
          host: effectiveHost,
          outcome: 'resolved',
          url: result.finalPdfUrl,
          method: result.method
        });
        return finish({
          ok: true,
          reason: 'ok',
          result: {
            finalPdfUrl: result.finalPdfUrl,
            method: result.method,
            contentType: result.contentType || 'application/pdf',
            sourceId: candidate.sourceId,
            label: candidate.label,
            headers: candidate.headers || null,
            allowPrivateHost
          }
        });
      }

      const reason = result.reason || 'nopdf';
      lastReason = worst(lastReason, reason);
      attempts.push({
        sourceId: candidate.sourceId,
        label: candidate.label,
        host: effectiveHost,
        outcome: 'failed',
        reason
      });

      // A challenge, or a challenge-prone page with no extractable PDF, aborts
      // this publisher for the rest of the item. Repeatedly asking a publisher
      // that has already refused is how an IP gets blocked.
      if (challengeProne && (AUTH_REASONS.has(reason) || reason === 'nopdf')) {
        abortedHosts.add(effectiveHost);
        rememberChallenge(ids.doi, effectiveHost, reason);
        if (limiter) limiter.penalize(effectiveHost, reason === 'nopdf' ? 120000 : 600000);
      }
    }

    // Distinguish "nothing found" from "you must sign in": the second has an
    // action the reader can take, so it must not be reported as the first.
    const reason = lastReason === 'nopdf' && attempts.length === 0 ? 'no-identifiers' : lastReason;
    return finish({ ok: false, reason });
  }

  return { resolve, resetSession, negativeCache, createSources: () => createSources };
}

module.exports = { createPipeline, PRIORITY_BANDS, MAX_ATTEMPTS_PER_HOST, FinderError };
