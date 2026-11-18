/* ============================================================================
   arXiv — a direct PDF endpoint, no API call, no landing page. When the library
   row already knows the arXiv id this is the single fastest legal route in the
   pipeline, and it is placed above every DOI-based source for that reason.

   arXiv asks for one request every three seconds; the domain limiter enforces
   that for every host under arxiv.org (see ratelimit.js).
   ========================================================================== */

const { candidate } = require('./common');
const { normalizeArxivId } = require('../identifiers');

function createArxivSource() {
  return {
    id: 'arxiv',
    label: 'arXiv',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids) {
      const arxivId = normalizeArxivId(ids.arxivId);
      if (!arxivId) return [];
      return [
        candidate({
          sourceId: 'arxiv',
          label: 'arXiv',
          url: `https://arxiv.org/pdf/${arxivId}`,
          priority: 86,
          kind: 'direct-pdf'
        })
      ];
    }
  };
}

module.exports = { createArxivSource };
