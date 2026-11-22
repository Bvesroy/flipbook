/* ============================================================================
   PDF Finder: per-domain politeness.

   Academic APIs publish limits ("one request every three seconds", "10 req/s",
   "polite pool"), publishers publish nothing and enforce it with a 429 or a
   verification page. One mechanism covers both: a minimum gap between request
   *starts* to the same host, an exponential extra wait after repeated failures,
   and a cooldown after a challenge so the rest of a batch does not keep
   knocking.

   The numbers are per host, never global: a batch of 50 items must not be
   slowed to the speed of its slowest publisher.
   ========================================================================== */

const { hostMatches } = require('./security');

const DEFAULT_GAP_MS = 1500;
const CHALLENGE_THRESHOLD = 3;            // consecutive challenges that block a host
const CHALLENGE_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_ADAPTIVE_EXTRA_MS = 15000;

/** Hosts that ask for a wider gap than the default, and how wide. */
const HOST_GAPS = [
  { match: ['arxiv.org', 'export.arxiv.org'], gapMs: 3000, note: 'arXiv asks for one request every three seconds' },
  { match: ['api.unpaywall.org', 'unpaywall.org'], gapMs: 1000 },
  { match: ['api.openalex.org', 'openalex.org'], gapMs: 200 },
  { match: ['api.semanticscholar.org', 'semanticscholar.org'], gapMs: 1100, note: 'unauthenticated S2 allows ~1 req/s' },
  { match: ['europepmc.org', 'ebi.ac.uk'], gapMs: 200 },
  { match: ['api.core.ac.uk'], gapMs: 1200 },
  { match: ['doi.org', 'dx.doi.org', 'api.crossref.org'], gapMs: 400 },
  { match: ['api.paperity.org', 'paperity.org'], gapMs: 1000 },
  // Research Discovery sources (main/research/). Same mechanism, one table:
  // every one of these publishes either a numeric limit or a "polite pool",
  // and the published number is the gap.
  { match: ['doaj.org'], gapMs: 1000 },
  { match: ['eutils.ncbi.nlm.nih.gov', 'ncbi.nlm.nih.gov'], gapMs: 400, note: 'NCBI allows 3 requests/second without a key' },
  { match: ['api.adsabs.harvard.edu'], gapMs: 500 },
  { match: ['api.openaire.eu'], gapMs: 400 },
  { match: ['zenodo.org'], gapMs: 600 },
  { match: ['api.archives-ouvertes.fr', 'hal.science'], gapMs: 400 },
  { match: ['api.osf.io'], gapMs: 400 },
  { match: ['googleapis.com', 'www.googleapis.com'], gapMs: 300 },
  { match: ['openlibrary.org'], gapMs: 500 },
  { match: ['archive.org'], gapMs: 800 },
  { match: ['gutendex.com'], gapMs: 600 },
  { match: ['api.base-search.net', 'base-search.net'], gapMs: 500 },
  { match: ['api.biorxiv.org', 'biorxiv.org', 'medrxiv.org'], gapMs: 600 },
  { match: ['api2.openreview.net', 'openreview.net'], gapMs: 400 },
  { match: ['annas-archive.org'], gapMs: 2500, note: 'the archive asks for a wide gap between requests' }
];

function gapForHost(host, configuredGapMs) {
  const base = Number.isFinite(configuredGapMs) ? Math.max(0, configuredGapMs) : DEFAULT_GAP_MS;
  for (const entry of HOST_GAPS) {
    if (hostMatches(host, entry.match)) return Math.max(base, entry.gapMs);
  }
  return base;
}

/**
 * A jittered sleep helper shared by the limiter and the batch manager. Jitter
 * is what stops a run of requests from arriving on a fixed rhythm, which is the
 * cheapest signal a bot detector can key on.
 */
function jitteredDelay(baseMs, spread = 0.6, random = Math.random) {
  const base = Math.max(0, Number(baseMs) || 0);
  if (!base) return 0;
  const delta = base * spread * (random() * 2 - 1);
  return Math.max(0, Math.round(base + delta));
}

function sleep(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      reject(err);
    }
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * @param {object} [options]
 * @param {number} [options.defaultGapMs]  - configured gap between same-host requests
 * @param {() => number} [options.now]     - injectable clock
 * @param {() => number} [options.random]  - injectable randomness
 */
function createDomainLimiter(options = {}) {
  const now = options.now || (() => Date.now());
  const random = options.random || Math.random;
  let defaultGapMs = Number.isFinite(options.defaultGapMs) ? options.defaultGapMs : DEFAULT_GAP_MS;

  const lastStart = new Map();      // host -> timestamp of last request start
  const failures = new Map();       // host -> consecutive non-challenge failures
  const challenges = new Map();     // host -> consecutive challenge responses
  const cooldownUntil = new Map();  // host -> timestamp
  const stats = new Map();          // host -> { requests, failures, challenges }

  function statsFor(host) {
    let entry = stats.get(host);
    if (!entry) {
      entry = { requests: 0, failures: 0, challenges: 0 };
      stats.set(host, entry);
    }
    return entry;
  }

  /** True while the host is in a cooldown; clears expired entries. */
  function isCoolingDown(host) {
    const until = cooldownUntil.get(host);
    if (until == null) return false;
    if (until <= now()) {
      cooldownUntil.delete(host);
      return false;
    }
    return true;
  }

  function cooldownRemaining(host) {
    const until = cooldownUntil.get(host);
    if (until == null) return 0;
    return Math.max(0, until - now());
  }

  /**
   * Wait until the host may be contacted again. Returns the waited duration so
   * a caller can log it rather than guess.
   */
  async function wait(host, { signal, gapMs } = {}) {
    const configured = gapMs != null ? gapMs : defaultGapMs;
    const baseGap = gapForHost(host, configured);
    const failureCount = failures.get(host) || 0;
    const adaptiveExtra = failureCount > 0
      ? Math.min(1000 * 2 ** (failureCount - 1), MAX_ADAPTIVE_EXTRA_MS)
      : 0;
    const gap = baseGap + adaptiveExtra;
    const last = lastStart.get(host) || 0;
    const elapsed = now() - last;
    const wanted = elapsed < gap ? gap - elapsed : 0;
    const pause = wanted > 0 ? jitteredDelay(wanted, 0.25, random) : 0;
    if (pause > 0) await sleep(pause, signal);
    lastStart.set(host, now());
    statsFor(host).requests += 1;
    return pause;
  }

  function noteSuccess(host) {
    failures.delete(host);
    challenges.delete(host);
  }

  /**
   * Record a failure. `reason` follows the pipeline vocabulary: a challenge
   * (auth/captcha/cloudflare) counts towards a hard cooldown, anything else
   * towards the adaptive backoff.
   */
  function noteFailure(host, reason) {
    const entry = statsFor(host);
    entry.failures += 1;
    if (reason === 'captcha' || reason === 'cloudflare' || reason === 'auth' || reason === 'blocked') {
      const count = (challenges.get(host) || 0) + 1;
      challenges.set(host, count);
      entry.challenges += 1;
      if (count >= CHALLENGE_THRESHOLD) {
        cooldownUntil.set(host, now() + CHALLENGE_COOLDOWN_MS);
      }
      return count;
    }
    failures.set(host, (failures.get(host) || 0) + 1);
    return 0;
  }

  /** Apply a cooldown directly (a challenge on a protected publisher). */
  function penalize(host, ms) {
    const duration = Math.max(0, Number(ms) || 0);
    if (!duration) return;
    const until = now() + duration;
    if (until > (cooldownUntil.get(host) || 0)) cooldownUntil.set(host, until);
  }

  /** Forget everything. Used by tests and by a settings change. */
  function reset() {
    lastStart.clear();
    failures.clear();
    challenges.clear();
    cooldownUntil.clear();
    stats.clear();
  }

  function snapshot() {
    const hosts = {};
    for (const [host, entry] of stats) {
      hosts[host] = {
        ...entry,
        gapMs: gapForHost(host, defaultGapMs),
        coolingDown: isCoolingDown(host),
        cooldownMs: cooldownRemaining(host)
      };
    }
    return hosts;
  }

  return {
    wait,
    noteSuccess,
    noteFailure,
    penalize,
    isCoolingDown,
    cooldownRemaining,
    reset,
    snapshot,
    gapForHost: (host) => gapForHost(host, defaultGapMs),
    /** Apply a changed setting without rebuilding the limiter (and its state). */
    configure(patch = {}) {
      const next = Number(patch.defaultGapMs);
      if (Number.isFinite(next) && next >= 0) defaultGapMs = next;
      return defaultGapMs;
    }
  };
}

module.exports = {
  createDomainLimiter,
  jitteredDelay,
  sleep,
  gapForHost,
  DEFAULT_GAP_MS,
  CHALLENGE_THRESHOLD,
  CHALLENGE_COOLDOWN_MS
};
