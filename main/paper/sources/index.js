/* ============================================================================
   The source registry.

   One place decides which online sources exist, how a query is fanned out across
   them, and what a "search" means when the reader has not chosen a source. Each
   adapter stays small because everything shared — the licence gate, the byte
   ceiling, the category filter, the polite HTTP client — lives here.

   A result set is only ever built from `licenseOk` records. A source that
   answers with an unusable licence gets its rows marked and filtered out, and
   the count is reported so the UI can say "12 results hidden by licence" instead
   of quietly showing fewer.
   ========================================================================== */

const { SOURCES, SOURCE_IDS, SEARCH_PAGE_SIZE } = require('../constants');
const { createOpenverse } = require('./openverse');
const { createWikimedia } = require('./wikimedia');
const { createAmbientCg } = require('./ambientcg');
const { createPolyHaven } = require('./polyhaven');
const { createUnsplash } = require('./unsplash');

/** Licence filters the UI offers. */
const LICENSE_FILTERS = [
  { id: 'any', label: 'Any accepted licence' },
  { id: 'cc0', label: 'Public domain / CC0' },
  { id: 'attribution', label: 'Attribution required' }
];

function matchesLicenseFilter(item, filter) {
  if (!filter || filter === 'any') return true;
  if (filter === 'cc0') return item.license.id === 'cc0' || item.license.id === 'pd';
  if (filter === 'attribution') return Boolean(item.license.attribution);
  return true;
}

/**
 * @param {object} deps
 * @param {object} deps.http      the shared client
 * @param {Function} [deps.accessKey]  async () => key|null (Unsplash)
 */
function createSources({ http, accessKey = async () => null, pageSize = SEARCH_PAGE_SIZE } = {}) {
  if (!http) throw new Error('The paper sources need an HTTP client.');

  const adapters = new Map([
    ['openverse', createOpenverse({ http, pageSize })],
    ['wikimedia', createWikimedia({ http, pageSize })],
    ['ambientcg', createAmbientCg({ http, pageSize })],
    ['polyhaven', createPolyHaven({ http, pageSize })],
    ['unsplash', createUnsplash({ http, accessKey, pageSize })]
  ]);

  function adapterFor(id) {
    const adapter = adapters.get(String(id || ''));
    if (!adapter) throw new Error(`Unknown texture source: ${id}`);
    return adapter;
  }

  /** Shape a single source's envelope into the shared contract. */
  function shape(envelope) {
    const all = Array.isArray(envelope.results) ? envelope.results : [];
    const accepted = all.filter((item) => item.licenseOk && matchesLicenseFilter(item, envelope.licenseFilter));
    return {
      ...envelope,
      results: accepted,
      hiddenByLicense: all.length - accepted.length
    };
  }

  async function search(options = {}) {
    const sourceId = String(options.source || 'all');
    const filters = {
      licenseFilter: options.license && options.license !== 'any' ? options.license : null
    };

    if (sourceId !== 'all') {
      const adapter = adapterFor(sourceId);
      const envelope = await adapter.search(options);
      const shaped = shape({ ...envelope, licenseFilter: filters.licenseFilter });
      return { ...shaped, sources: [sourceId] };
    }

    // `all` fans out concurrently and merges by round-robin, so the first screen
    // shows every source's best hit rather than the fastest source's page.
    const settled = await Promise.allSettled(
      SOURCE_IDS.map((id) => adapters.get(id).search({ ...options, page: 1 }))
    );
    const envelopes = settled.map((entry, index) => {
      if (entry.status === 'fulfilled') return shape({ ...entry.value, licenseFilter: filters.licenseFilter });
      return shape({
        sourceId: SOURCE_IDS[index],
        query: options.query || '',
        page: 1,
        pageSize,
        pageCount: 0,
        total: 0,
        results: [],
        notice: entry.reason && entry.reason.message ? entry.reason.message : 'That source could not be reached.'
      });
    });

    const perSource = envelopes.map((envelope) => envelope.results.slice(0, 8));
    const merged = [];
    const depth = perSource.reduce((max, list) => Math.max(max, list.length), 0);
    for (let index = 0; index < depth; index += 1) {
      for (const list of perSource) {
        if (list[index]) merged.push(list[index]);
      }
    }

    const notices = envelopes.map((envelope) => envelope.notice).filter(Boolean);
    return {
      sourceId: 'all',
      sources: SOURCE_IDS,
      query: options.query || '',
      page: 1,
      pageSize,
      pageCount: 1,
      total: envelopes.reduce((sum, envelope) => sum + (envelope.total || 0), 0),
      results: merged.slice(0, pageSize * 2),
      hiddenByLicense: envelopes.reduce((sum, envelope) => sum + (envelope.hiddenByLicense || 0), 0),
      perSource: envelopes.map((envelope) => ({
        sourceId: envelope.sourceId,
        total: envelope.total || 0,
        shown: envelope.results.length,
        notice: envelope.notice || null
      })),
      notice: merged.length ? null : (notices[0] || 'No source had a paper texture for that query.')
    };
  }

  /** Resolve the downloadable file for one result. */
  async function prepare(item) {
    const adapter = adapterFor(item.sourceId);
    return adapter.prepare(item);
  }

  /** A source-specific side effect that must run before import (Unsplash). */
  async function beforeDownload(item) {
    const adapter = adapterFor(item.sourceId);
    if (typeof adapter.registerDownload === 'function') return adapter.registerDownload(item);
    return false;
  }

  /** Which sources are usable right now, and why not when they are not. */
  async function availability() {
    let hasKey = false;
    try {
      hasKey = Boolean(await accessKey());
    } catch (_) {
      hasKey = false;
    }
    return SOURCES.map((source) => ({
      ...source,
      available: source.requiresKey ? hasKey : true,
      reason: source.requiresKey && !hasKey ? 'Needs an access key.' : null
    }));
  }

  return {
    search,
    prepare,
    beforeDownload,
    availability,
    sourceIds: SOURCE_IDS,
    licenseFilters: LICENSE_FILTERS
  };
}

module.exports = { createSources, LICENSE_FILTERS, matchesLicenseFilter };
