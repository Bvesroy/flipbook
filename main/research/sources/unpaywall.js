/* ============================================================================
   Unpaywall — the open-access authority.

   Unpaywall answers exactly one question: for *this DOI*, where is a legal
   open-access copy? It is not a search engine and this connector does not
   pretend otherwise — it implements `byIdentifier` and nothing else.

   It requires an email address (Unpaywall's terms) and no key. That email is the
   same `unpaywallEmail` the PDF Finder already stores, so a reader who has
   configured one integration has configured both.

   Docs: https://unpaywall.org/products/api
   ========================================================================== */

const { getJson, makeSource, failed } = require('./common');

const API = 'https://api.unpaywall.org/v2';

function mapRecord(record) {
  if (!record || !record.doi) return null;
  const best = record.best_oa_location || null;
  const locations = Array.isArray(record.oa_locations) ? record.oa_locations : [];
  // Prefer a repository copy over a publisher page: it needs no subscription and
  // does not move when a journal re-platforms.
  const repositoryFirst = [...locations].sort((a, b) => {
    const rank = (entry) => (entry && entry.host_type === 'repository' ? 1 : 0);
    return rank(b) - rank(a);
  });
  const chosen = best || repositoryFirst[0] || null;
  return {
    doi: record.doi,
    title: record.title,
    year: record.year,
    venues: record.journal_name,
    publishers: record.publisher,
    authors: (record.z_authors || []).map((author) => [author.given, author.family].filter(Boolean).join(' ') || author.raw_name).filter(Boolean),
    isOpenAccess: Boolean(record.is_oa),
    oa_status: record.oa_status,
    pdfUrl: chosen && chosen.url_for_pdf,
    landingUrl: chosen && chosen.url_for_landing_page,
    license: chosen && chosen.license,
    version: chosen && chosen.version,
    openLocations: repositoryFirst.map((entry) => ({
      url: entry.url_for_pdf || entry.url,
      hostType: entry.host_type,
      version: entry.version,
      license: entry.license
    }))
  };
}

function createUnpaywallSource() {
  return makeSource({
    id: 'unpaywall',
    label: 'Unpaywall',
    tier: 1,
    needs: ['email'],
    home: 'https://unpaywall.org',
    note: 'Finds the legal open-access copy of a DOI. Needs an email address.',
    capabilities: { search: false, byIdentifier: true, references: false, citations: false, openAccess: true },

    async byIdentifier(ctx, ids = {}) {
      if (!ids.doi) return null;
      const email = (ctx.settings && ctx.settings.unpaywallEmail) || (ctx.secrets && ctx.secrets.email);
      if (!email) return { error: 'auth', record: null };
      const url = `${API}/${encodeURIComponent(ids.doi)}?email=${encodeURIComponent(email)}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 15000 });
      if (!res.ok) return { error: res.reason, record: null };
      const record = mapRecord(res.json);
      return { error: record ? null : 'invalid', record };
    }
  });
}

module.exports = { createUnpaywallSource, mapRecord };