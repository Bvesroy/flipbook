/* ============================================================================
   PDF Finder: landing page → PDF URL.

   One fetch per page, then extraction, then the same signature check a direct
   candidate gets. The order matters: the page is classified for a paywall or a
   verification wall *before* extraction, because a login page also contains
   links, and following one of them wastes a request and produces a misleading
   "no PDF found".
   ========================================================================== */

const { extractPdfUrl, detectChallenge } = require('./html');
const { probePdf } = require('./direct');

const MAX_PAGE_BYTES = 3 * 1024 * 1024;

function createLandingResolver() {
  return {
    id: 'landing',
    canResolve(candidate) {
      return candidate.kind === 'landing-page';
    },
    async resolve(candidate, ctx) {
      const page = await ctx.http.request(candidate.url, {
        headers: {
          accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
          ...(candidate.headers || {})
        },
        timeoutMs: ctx.settings.requestTimeoutMs,
        maxBytes: MAX_PAGE_BYTES,
        body: 'buffer',
        allowPrivateHost: ctx.allowPrivateHost,
        signal: ctx.signal
      });

      if (!page.ok) return { ok: false, reason: page.reason || 'network' };

      // The page may itself be the PDF (some repositories serve the file at the
      // landing URL). That is a success, not a parsing problem.
      const contentType = String(page.contentType || '').toLowerCase();
      const bytes = page.bytes || Buffer.alloc(0);
      if (contentType.includes('application/pdf') || (bytes.length > 4 && bytes.subarray(0, 5).toString('latin1') === '%PDF-')) {
        return {
          ok: true,
          finalPdfUrl: page.url || candidate.url,
          method: 'direct',
          contentType: 'application/pdf',
          sourceId: candidate.sourceId,
          label: candidate.label
        };
      }

      const html = bytes.toString('utf8');
      const challenge = detectChallenge(html);
      if (challenge) return { ok: false, reason: challenge };

      const extraction = extractPdfUrl(html, page.url || candidate.url);
      if (!extraction.url) return { ok: false, reason: 'nopdf' };

      // The extracted link must itself be a PDF. Passing the landing page URL as
      // Referer is what makes auth-gated publisher endpoints accept the request.
      const probe = await probePdf(extraction.url, {
        http: ctx.http,
        signal: ctx.signal,
        settings: ctx.settings,
        allowPrivateHost: ctx.allowPrivateHost,
        headers: { ...(candidate.headers || {}), referer: page.url || candidate.url }
      });
      if (!probe.ok) return { ok: false, reason: probe.reason };

      return {
        ok: true,
        finalPdfUrl: probe.finalUrl,
        method: extraction.strategy === 'publisher' ? 'publisher-pattern' : extraction.strategy === 'meta' ? 'html-meta' : 'html-anchor',
        contentType: probe.contentType,
        sourceId: candidate.sourceId,
        label: candidate.label,
        pageUrl: page.url || candidate.url
      };
    }
  };
}

module.exports = { createLandingResolver, MAX_PAGE_BYTES };
