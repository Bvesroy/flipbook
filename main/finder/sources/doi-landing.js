/* ============================================================================
   The DOI landing page — the last legal route for a paper that no open-access
   index knows about. `https://doi.org/<doi>` redirects to the publisher, whose
   page either carries `citation_pdf_url` (open article) or a paywall (which the
   pipeline reports as "Authentication required" and never tries to defeat).

   The candidate carries the publisher host implied by the DOI prefix so the
   publisher rules can be selected *before* the redirect is followed, and so a
   challenge-prone host can be recognised on its first attempt.
   ========================================================================== */

const { candidate } = require('./common');
const { publisherHostForDoi } = require('../identifiers');

function createDoiLandingSource() {
  return {
    id: 'doi-landing',
    label: 'DOI landing page',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids) {
      if (!ids.doi) return [];
      const publisherHost = publisherHostForDoi(ids.doi);
      return [
        candidate({
          sourceId: 'doi-landing',
          label: 'DOI landing page',
          url: `https://doi.org/${encodeURI(ids.doi)}`,
          priority: 80,
          kind: 'landing-page',
          headers: { referer: 'https://doi.org/' },
          meta: publisherHost ? { publisherHost } : null
        })
      ];
    }
  };
}

module.exports = { createDoiLandingSource };
