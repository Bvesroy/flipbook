/* ============================================================================
   Research Discovery: OpenCitations COCI.

   Why this source exists at all, when OpenAlex and Semantic Scholar are richer:
   both of those are keyed/rate-limited services that rate-limit hard from a
   shared address, and when they are unavailable the citation graph silently
   becomes empty — which reads to a user as "this paper has never been cited".
   That is the single worst failure mode a citation feature can have.

   OpenCitations' COCI index is keyless, open, community-run and answers two
   questions directly: which works does this DOI cite, and which works cite it.
   What it does *not* provide is titles or authors — COCI returns DOI/OMID ids
   only. So the records here are deliberately thin: a DOI and nothing invented.
   The citation engine hydrates them through Crossref, and a DOI that cannot be
   hydrated stays a DOI rather than becoming a fabricated citation.
   ========================================================================== */

const { makeSource, ok, failed, getJson } = require('./common');
const { normalizeDoi } = require('../../finder/identifiers');

const BASE = 'https://opencitations.net/index/api/v2';

/**
 * Parse one COCI edge into `{ doi, openalexId, created }`.
 *
 * The `citing` / `cited` fields are space-separated identifier bags such as
 * `"omid:br/06010014404 openalex:W4409016046 doi:10.1016/j.isci.2025.112310"`.
 */
function parseEdge(edge, side) {
  if (!edge) return null;
  const bag = String(edge[side] || '');
  if (!bag) return null;
  const doi = /doi:([^\s]+)/.exec(bag);
  const openalex = /openalex:(W\d+)/.exec(bag);
  const pmid = /pmid:([0-9]+)/.exec(bag);
  const cleanDoi = doi ? normalizeDoi(doi[1]) : null;
  if (!cleanDoi && !openalex) return null;
  return {
    doi: cleanDoi,
    openalexId: openalex ? openalex[1] : null,
    pmid: pmid ? pmid[1] : null,
    created: edge.creation || null
  };
}

/**
 * Build the connector.
 *
 * `references` = works this DOI cites (backward).
 * `citations`  = works that cite this DOI (forward).
 */
function createOpenCitationsSource() {
  const definition = makeSource({
    id: 'opencitations',
    label: 'OpenCitations',
    tier: 1,
    home: 'https://opencitations.net',
    note: 'Open citation index. Returns DOIs only; titles are resolved through Crossref.',
    needs: [],
    capabilities: { references: true, citations: true }
  });

  async function edges(ctx, params, side, sourceId) {
    const doi = normalizeDoi(params.doi);
    if (!doi) return null; // no DOI means no answer; not a failure
    const url = `${BASE}/${side === 'citing' ? 'citations' : 'references'}/${encodeURIComponent('doi:' + doi)}`;
    const res = await getJson(ctx, url, {
      headers: { accept: 'application/json', 'user-agent': 'Flipbook/1.0 (research discovery)' },
      timeoutMs: 25000
    });
    if (!res.ok) return failed(sourceId, res.reason);

    const list = Array.isArray(res.body) ? res.body : [];
    const records = [];
    const seen = new Set();
    for (const edge of list) {
      // Asking for `citations` gives edges where this DOI is `cited`; asking for
      // `references` gives edges where this DOI is `citing`. Either way the
      // interesting end of the edge is the other one.
      const other = parseEdge(edge, side);
      if (!other) continue;
      const key = other.doi || `openalex:${other.openalexId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push({
        ...other,
        // No title is invented. The normaliser keeps this record only if a
        // hydration step fills in real metadata.
        title: null,
        authors: [],
        year: other.created ? Number(String(other.created).slice(0, 4)) : null,
        via: 'opencitations'
      });
    }
    return ok(sourceId, records);
  }

  return {
    ...definition,
    async references(ctx, params) {
      return edges(ctx, params, 'cited', definition.id);
    },
    async citations(ctx, params) {
      return edges(ctx, params, 'citing', definition.id);
    }
  };
}

module.exports = { createOpenCitationsSource, parseEdge };