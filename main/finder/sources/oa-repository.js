/* ============================================================================
   The open-access repository route: a URL the reader already has, used only
   when it points at a repository that actually serves files (arXiv, PMC, Zenodo,
   HAL, an institutional DSpace, …) and never when it points at an aggregator.

   This is what makes a book that was catalogued from a repository — but whose
   row never captured a DOI — resolvable at all.
   ========================================================================== */

const { candidate, collect } = require('./common');
const { isAggregatorHost, isSafeOaHost, domainOf, normalizeArxivId } = require('../identifiers');

function createOaRepositorySource() {
  return {
    id: 'oa-repository',
    label: 'Open-access repository',
    isFast: true,
    needs: [],
    enabled() {
      return true;
    },
    async candidates(ids, ctx) {
      const entries = [];

      // A stored canonical PDF URL from the paper row is the strongest hint
      // available and costs no request to discover.
      if (ids.pdfUrl && /^https?:\/\//i.test(ids.pdfUrl)) {
        const host = domainOf(ids.pdfUrl);
        if (!isAggregatorHost(host)) {
          entries.push(candidate({ sourceId: 'oa-repository', label: 'Stored PDF link', url: ids.pdfUrl, priority: 87 }));
        }
      }

      if (ids.absUrl && /^https?:\/\//i.test(ids.absUrl)) {
        const host = domainOf(ids.absUrl);
        if (!isAggregatorHost(host) && isSafeOaHost(host)) {
          entries.push(candidate({ sourceId: 'oa-repository', label: 'Repository page', url: ids.absUrl, priority: 85 }));
        }
      }

      // The reader's own URL, when it is a repository page.
      if (ids.itemUrl) {
        const host = domainOf(ids.itemUrl);
        if (!isAggregatorHost(host) && isSafeOaHost(host)) {
          const isArxiv = host === 'arxiv.org' || host.endsWith('.arxiv.org');
          if (!isArxiv || !normalizeArxivId(ids.arxivId)) {
            entries.push(candidate({ sourceId: 'oa-repository', label: 'Repository URL', url: ids.itemUrl, priority: 84 }));
          }
        }
      }

      void ctx;
      return collect(entries);
    }
  };
}

module.exports = { createOaRepositorySource };
