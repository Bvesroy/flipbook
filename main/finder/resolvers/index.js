/* ============================================================================
   PDF Finder: the resolver chain.

   Candidates come in, a real PDF URL or a named failure comes out. The chain is
   ordered cheapest-and-most-certain first, and it stops at the first success:

     direct    - the candidate claims to be a file; check it as one
     landing   - fetch the page once, extract, verify the extracted link
     browser   - only for hosts whose PDF link is built by JavaScript

   A failure reason is ranked, not overwritten: a page that said "sign in" is
   reported as `auth` even if a later route says `nopdf`.
   ========================================================================== */

const { REASON_SEVERITY } = require('../constants');
const { createDirectResolver } = require('./direct');
const { createLandingResolver } = require('./landing');
const { createBrowserResolver } = require('./browser');
const { CHALLENGE_PRONE_HOSTS } = require('../constants');
const { hostMatches } = require('../security');
const { FinderError } = require('../errors');

function worstReason(current, next) {
  const a = REASON_SEVERITY[current] == null ? 0 : REASON_SEVERITY[current];
  const b = REASON_SEVERITY[next] == null ? 0 : REASON_SEVERITY[next];
  return b > a ? next : current;
}

/**
 * @param {object} [options]
 * @param {boolean} [options.useBrowser=true]
 * @param {string[]} [options.browserHosts] - publisher hosts the browser may load
 */
function createResolverChain(options = {}) {
  const browserHosts = options.browserHosts || CHALLENGE_PRONE_HOSTS;
  const resolvers = [
    createDirectResolver(),
    createLandingResolver(),
    createBrowserResolver({ enabled: options.useBrowser !== false, allowedHosts: browserHosts })
  ];

  /**
   * @param {object} candidate
   * @param {object} ctx - { http, settings, signal, allowPrivateHost }
   * @returns {Promise<{ok: true, ...} | {ok: false, reason: string}>}
   */
  async function resolve(candidate, ctx) {
    let reason = 'nopdf';
    for (const resolver of resolvers) {
      let applies = false;
      try {
        applies = resolver.canResolve(candidate);
      } catch (_) {
        applies = false;
      }
      if (!applies) continue;
      try {
        const result = await resolver.resolve(candidate, ctx);
        if (result && result.ok && result.finalPdfUrl) return result;
        if (result && result.reason) reason = worstReason(reason, result.reason);
      } catch (err) {
        if (err && (err.name === 'AbortError' || err.reason === 'cancelled')) throw err;
        const errReason = err instanceof FinderError ? err.reason : 'network';
        reason = worstReason(reason, errReason);
      }
    }
    return { ok: false, reason };
  }

  return { resolve, resolvers };
}

/** True when the host is one the browser resolver is allowed to load. */
function isBrowserHost(host, hosts) {
  return hostMatches(host, hosts || CHALLENGE_PRONE_HOSTS);
}

module.exports = { createResolverChain, worstReason, isBrowserHost };
