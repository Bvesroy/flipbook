/* ============================================================================
   PDF Finder: the small vocabulary every source shares.

   A source answers one question — "where might this paper live?" — and returns
   candidates. It never downloads, never validates, and never decides whether
   something is a PDF: that is the PDF resolver's job, and keeping the two apart
   is what stops a landing page being imported as a document.
   ========================================================================== */

const { isSafeOaHost } = require('../identifiers');
const { hostMatches } = require('../security');
const { CHALLENGE_PRONE_HOSTS } = require('../constants');

/** A URL that plainly names a PDF file. */
function looksLikePdf(url) {
  return /\.pdf(?:[?#]|$)/i.test(String(url || ''));
}

/** Publisher PDF endpoints that are not named `.pdf` (Elsevier's `pdfft`). */
function looksLikePublisherPdf(url) {
  return /\/(?:pdfft|pdfdirect|epdf|pdfdownload|doi\/pdf)\b/i.test(String(url || ''));
}

/** True when a candidate URL should be treated as a direct file. */
function isDirectPdfUrl(url) {
  return looksLikePdf(url) || looksLikePublisherPdf(url);
}

/** True when the host is known to answer with a verification page. */
function isChallengeProne(host) {
  return hostMatches(host, CHALLENGE_PRONE_HOSTS);
}

/**
 * Build one candidate. `kind` is derived from the URL rather than trusted, so a
 * provider that mislabels a landing page cannot skip validation.
 */
function candidate({ sourceId, label, url, priority, kind = null, headers = null, meta = null }) {
  const text = String(url || '').trim();
  if (!text) return null;
  return {
    sourceId,
    label,
    url: text,
    kind: kind || (isDirectPdfUrl(text) ? 'direct-pdf' : 'landing-page'),
    priority: Number.isFinite(priority) ? priority : 50,
    headers: headers || null,
    meta: meta || null
  };
}

/**
 * Collect candidates while dropping duplicates and non-http(s) values. Third
 * party APIs sometimes return `ftp:`, `ipfs:` or a bare path; none of those can
 * be fetched and none of them belong in the resolver chain.
 */
function collect(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    if (!entry || !/^https?:\/\//i.test(entry.url)) continue;
    const key = entry.url;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Repository copies first: they succeed without authentication. */
function preferSafeHosts(candidates) {
  return candidates
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const hostA = hostOf(a.entry.url);
      const hostB = hostOf(b.entry.url);
      const rankA = isSafeOaHost(hostA) ? 1 : 0;
      const rankB = isSafeOaHost(hostB) ? 1 : 0;
      if (rankA !== rankB) return rankB - rankA;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

/** A per-provider request budget: one API call, one hop, no retry storm. */
function apiHeaders(extra = {}) {
  return { accept: 'application/json', ...extra };
}

module.exports = {
  looksLikePdf,
  looksLikePublisherPdf,
  isDirectPdfUrl,
  isChallengeProne,
  candidate,
  collect,
  preferSafeHosts,
  hostOf,
  apiHeaders
};
