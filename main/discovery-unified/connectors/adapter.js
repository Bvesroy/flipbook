/* ============================================================================
   Adapter for the 27 existing main/research/sources connectors.

   Existing sources are read-only: they speak the legacy `{ok, records}`
   envelope and call `ctx.http.getJson/getText`. This module supplies that
   legacy context from the unified ctx (injected fetch / createHttp), then
   converts raw records to UnifiedDocuments with the untouched payload in raw.
   ========================================================================== */

'use strict';

const S = require('./support');
const { availabilityNoteFor } = require('./availability');

const ConnectorError = S.ConnectorError;

/** id -> { module, factory } — the complete existing source set. */
const EXISTING_FACTORIES = {
  arxiv: { module: 'arxiv', factory: 'createArxivSource' },
  semanticscholar: { module: 'semanticscholar', factory: 'createSemanticScholarSource' },
  openalex: { module: 'openalex', factory: 'createOpenAlexSource' },
  crossref: { module: 'crossref', factory: 'createCrossrefSource' },
  europepmc: { module: 'europepmc', factory: 'createEuropePmcSource' },
  pmc: { module: 'pmc', factory: 'createPmcSource' },
  pubmed: { module: 'pubmed', factory: 'createPubmedSource' },
  doaj: { module: 'doaj', factory: 'createDoajSource' },
  openaire: { module: 'openaire', factory: 'createOpenaireSource' },
  opencitations: { module: 'opencitations', factory: 'createOpenCitationsSource' },
  unpaywall: { module: 'unpaywall', factory: 'createUnpaywallSource' },
  nasaads: { module: 'nasaads', factory: 'createNasaAdsSource' },
  ieee: { module: 'ieee', factory: 'createIeeeSource' },
  core: { module: 'core', factory: 'createCoreSource' },
  zenodo: { module: 'zenodo', factory: 'createZenodoSource' },
  hal: { module: 'hal', factory: 'createHalSource' },
  base: { module: 'base', factory: 'createBaseSource' },
  biorxiv: { module: 'biorxiv', factory: 'createBiorxivSource' },
  medrxiv: { module: 'medrxiv', factory: 'createMedrxivSource' },
  openreview: { module: 'openreview', factory: 'createOpenreviewSource' },
  osf: { module: 'osf', factory: 'createOsfSource' },
  archive: { module: 'archive', factory: 'createArchiveSource' },
  openlibrary: { module: 'openlibrary', factory: 'createOpenLibrarySource' },
  googlebooks: { module: 'books', factory: 'createGoogleBooksSource' },
  gutenberg: { module: 'books', factory: 'createGutenbergSource' },
  annas: { module: 'annas', factory: 'createAnnasCatalogSource' },
  zlib: { module: 'zlib', factory: 'createZlibSource' }
};

const BOOK_SOURCES = new Set(['archive', 'openlibrary', 'googlebooks', 'gutenberg', 'annas', 'zlib']);
const SCIENTIFIC_SOURCES = new Set([
  'arxiv', 'semanticscholar', 'openalex', 'crossref', 'europepmc', 'pmc', 'pubmed', 'doaj',
  'openaire', 'opencitations', 'unpaywall', 'nasaads', 'ieee', 'core', 'zenodo', 'hal', 'base',
  'biorxiv', 'medrxiv', 'openreview', 'osf'
]);
const SLOW_SOURCES = new Set(['arxiv', 'biorxiv', 'medrxiv', 'base', 'core', 'openaire']);
const OPT_IN_SOURCES = new Set(['annas', 'zlib']);

function capabilitiesFor(source) {
  const caps = source && source.capabilities ? source.capabilities : {};
  const out = [];
  if (caps.search) out.push('search');
  if (caps.byIdentifier) out.push('metadata');
  if (caps.openAccess) out.push('preview');
  if (caps.openAccess && caps.downloadUrl) out.push('pdf');
  return out;
}

function authEnvFor(id) {
  return `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

function legacyReason(err) {
  if (err && err.code === 'UNAUTHORIZED') return 'auth';
  if (err && err.code === 'RATE_LIMITED') return 'blocked';
  if (err && err.code === 'TIMEOUT' || err && err.code === 'ABORTED') return 'timeout';
  if (err && err.code === 'INVALID_RESPONSE') return 'invalid';
  return 'network';
}

/** Supply the legacy `ctx.http` shape without touching any existing source. */
function legacyHttp(ctx) {
  const bridge = (expect) => async (url, options = {}) => {
    try {
      const res = await S.request(ctx, url, Object.assign({}, options, { expect }));
      return expect === 'text'
        ? { ok: true, text: res.text, status: res.status, headers: res.headers, reason: 'ok' }
        : { ok: true, json: res.json, status: res.status, headers: res.headers, reason: 'ok' };
    } catch (err) {
      return { ok: false, reason: legacyReason(err), status: (err.details || {}).status || 0, headers: {}, error: err.message };
    }
  };
  return { getJson: bridge('json'), getText: bridge('text') };
}

function legacyCtx(ctx, config) {
  return Object.assign({}, ctx || {}, {
    http: (ctx && ctx.http) || legacyHttp(ctx),
    settings: (ctx && ctx.settings) || config.legacySettings || {},
    secrets: (ctx && ctx.secrets) || config.secrets || {}
  });
}

function settingsFor(ctx, config) {
  return (ctx && ctx.settings) || config.legacySettings || {};
}

function secretsFor(ctx, config) {
  return (ctx && ctx.secrets) || config.secrets || {};
}

function adaptRecord(record, id, source, category) {
  const base = record && typeof record === 'object' ? record : {};
  const extra = Object.assign({}, base, {
    source: id,
    sourceName: base.sourceName || (source && source.label) || id,
    sourceCategory: base.sourceCategory || category,
    kind: base.kind || (category === 'books' ? 'book' : (category === 'scientific' ? 'paper' : 'document')),
    raw: base
  });

  if (id === 'arxiv') {
    const abs = base.url || base.absUrl || (base.arxivId ? `https://arxiv.org/abs/${base.arxivId}` : null);
    const pdf = base.downloadUrl || base.pdfUrl || (base.arxivId ? `https://arxiv.org/pdf/${base.arxivId}.pdf` : null);
    const yearMatch = base.published ? /^(\d{4})/.exec(String(base.published)) : null;
    extra.openAccess = true;
    extra.availability = 'open_access';
    if (abs) {
      extra.url = abs;
      extra.sourceUrl = base.sourceUrl || abs;
      extra.previewUrl = base.previewUrl || abs;
    }
    if (pdf) extra.downloadUrl = pdf;
    if (!extra.year && yearMatch) extra.year = Number(yearMatch[1]);
    if (!Array.isArray(extra.fileFormats) || !extra.fileFormats.length) extra.fileFormats = ['pdf'];
  } else if (id === 'pubmed') {
    const isOa = Boolean(base.pmcid || base.openAccess || base.isOpenAccess);
    const pubmedUrl = base.url || (base.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(base.pmid)}/` : null);
    extra.openAccess = isOa;
    extra.availability = isOa ? 'open_access' : 'unknown';
    if (pubmedUrl) {
      extra.url = pubmedUrl;
      extra.sourceUrl = base.sourceUrl || pubmedUrl;
    }
    if (!extra.publishedAt) extra.publishedAt = base.publicationDate || base.publication_date || null;
    if (!extra.abstract && base.venue) extra.abstract = `Published in ${base.venue}`;
  } else if (id === 'semanticscholar') {
    const ext = base.externalIds && typeof base.externalIds === 'object' ? base.externalIds : {};
    const pdfUrl = base.pdfUrl || (base.openAccessPdf && base.openAccessPdf.url) || null;
    const isOa = Boolean(base.openAccess || base.isOpenAccess || pdfUrl);
    const s2Url = base.url || (base.paperId ? `https://www.semanticscholar.org/paper/${encodeURIComponent(base.paperId)}` : null);
    if (!extra.doi && ext.DOI) extra.doi = ext.DOI;
    if (!extra.arxivId && ext.ArXiv) extra.arxivId = ext.ArXiv;
    if (!extra.pmid && ext.PubMed) extra.pmid = ext.PubMed;
    if (!extra.pmcid && ext.PubMedCentral) extra.pmcid = ext.PubMedCentral;
    if (!extra.semanticScholarId && base.paperId) extra.semanticScholarId = base.paperId;
    if (!extra.id && base.paperId) extra.id = `semanticscholar:${base.paperId}`;
    if (pdfUrl) extra.pdfUrl = pdfUrl;
    extra.openAccess = isOa;
    extra.availability = isOa ? 'open_access' : 'unknown';
    if (s2Url) {
      extra.url = s2Url;
      extra.sourceUrl = base.sourceUrl || s2Url;
    }
    if (!Array.isArray(extra.keywords) && Array.isArray(base.fieldsOfStudy)) {
      extra.keywords = base.fieldsOfStudy;
    }
  }

  return S.normalizeRecord(base, id, extra);
}

/**
 * Wrap one existing source. `source` is never mutated.
 * @param {object} source - object from main/research/sources
 * @param {{config?:object, idOverride?:string}} [options]
 */
function wrapExistingSource(source, options = {}) {
  if (!source || typeof source !== 'object') {
    throw new TypeError('wrapExistingSource: expected a source object');
  }
  const config = options.config || {};
  const id = options.idOverride || source.id;
  const needs = Array.isArray(source.needs) ? source.needs : [];
  const requiresAuth = needs.indexOf('key') !== -1;
  const category = BOOK_SOURCES.has(id) ? 'books' : (SCIENTIFIC_SOURCES.has(id) ? 'scientific' : 'general');
  const note = options.availabilityNote || availabilityNoteFor(id);

  function isEnabled(settings = {}, secrets = {}, overrides = {}) {
    const enabled = Object.assign({}, config.enabled || {}, overrides.enabled || {});
    if (Object.prototype.hasOwnProperty.call(enabled, id)) return Boolean(enabled[id]);
    const s = settings || settingsFor(null, config);
    const sec = secrets || secretsFor(null, config);
    const disabled = Array.isArray(s.disabledSources) ? s.disabledSources : [];
    if (disabled.indexOf(id) !== -1) return false;
    const whitelist = Array.isArray(s.enabledSources) ? s.enabledSources.filter(Boolean) : [];
    if (whitelist.length) return whitelist.indexOf(id) !== -1;
    if (id === 'annas') return s.enableAnnas === true && s.annasMetadataOnly === true && Boolean(source.ready && source.ready(s, sec));
    if (id === 'zlib') return s.enableZlib === true && Boolean(source.ready && source.ready(s, sec));
    try { return source.ready ? Boolean(source.ready(s, sec)) : true; } catch (_) { return false; }
  }

  const connector = S.makeConnector({
    id,
    name: source.label || id,
    category,
    capabilities: capabilitiesFor(source),
    requiresAuth,
    authEnv: requiresAuth ? authEnvFor(id) : null,
    rateLimit: SLOW_SOURCES.has(id) ? { requests: 1, perMs: 3000 } : { requests: 5, perMs: 1000 },
    timeoutMs: SLOW_SOURCES.has(id) ? 20000 : 12000,
    enabledByDefault: !requiresAuth && !OPT_IN_SOURCES.has(id),
    availabilityNote: note,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new ConnectorError('Empty query', 'INVALID_RESPONSE');
      if (typeof source.search !== 'function') {
        throw new ConnectorError(`${id} implements identifier lookup only; it has no keyword search`, 'NOT_IMPLEMENTED');
      }
      await S.waitForSlot(ctx, id);
      const params = Object.assign({
        query: text,
        terms: (query && Array.isArray(query.expanded) && query.expanded.length ? query.expanded : [text]),
        limit: S.limitFor(query, ctx, 20)
      }, (query && query.advanced) || {});
      const value = await source.search(legacyCtx(ctx, config), params);
      let records;
      if (Array.isArray(value)) records = value;
      else if (value && value.ok === false) {
        throw new ConnectorError(value.detail || `${id} search failed`, String(value.reason || 'UPSTREAM').toUpperCase() === 'AUTH' ? 'UNAUTHORIZED' : 'UPSTREAM', value);
      } else if (value && value.error) {
        throw new ConnectorError(String(value.error), 'UPSTREAM', value);
      } else if (value && Array.isArray(value.records)) records = value.records;
      else throw new ConnectorError(`${id} returned no records array`, 'INVALID_RESPONSE');
      const docs = [];
      for (const record of records) {
        if (!record || typeof record !== 'object') continue;
        docs.push(adaptRecord(record, id, source, category));
      }
      if (docs.length) yield docs;
    },

    async health(ctx) {
      const lctx = legacyCtx(ctx, config);
      const settings = settingsFor(ctx, config);
      const secrets = secretsFor(ctx, config);
      if (!isEnabled(settings, secrets, (ctx && ctx.config && ctx.config.enabledOverrides) || {})) {
        return { ok: false, status: 'unavailable', detail: `${id} is disabled or not configured`, availabilityNote: note };
      }
      if (typeof source.testConnection === 'function') {
        try {
          const res = await source.testConnection(lctx);
          return { ok: Boolean(res && res.ok), detail: (res && res.detail) || (res && res.reason) || 'no detail', reason: res && res.reason };
        } catch (err) {
          return { ok: false, detail: err && err.message ? err.message : 'health check failed', reason: legacyReason(err) };
        }
      }
      let ready = false;
      try { ready = Boolean(source.ready && source.ready(settings, secrets)); } catch (_) { ready = false; }
      return { ok: ready, status: ready ? 'ok' : 'unavailable', detail: ready ? 'configured (no network probe performed)' : `not ready; needs ${needs.join(', ') || 'source preconditions'}`, availabilityNote: note };
    },

    normalize(payload) {
      return adaptRecord(payload, id, source, category);
    }
  });

  // Non-interface helpers used by the registry, kept off the wire format.
  connector.isEnabled = isEnabled;
  connector.legacySource = source;
  connector.sourceType = 'existing';
  connector.needs = needs.slice();
  return connector;
}

/**
 * Resolve all existing sources. Uses the injected registry's own instances when
 * available (so injected annas/zlib clients survive), else constructs them.
 */
function createExistingConnectors({ existingRegistry, config = {} } = {}) {
  const out = [];
  for (const id of Object.keys(EXISTING_FACTORIES)) {
    let source = null;
    try { source = existingRegistry && typeof existingRegistry.get === 'function' ? existingRegistry.get(id) : null; } catch (_) { source = null; }
    if (!source || typeof source !== 'object') {
      const spec = EXISTING_FACTORIES[id];
      try {
        const mod = require(`../../research/sources/${spec.module}`); // eslint-disable-line global-require
        const factory = mod[spec.factory];
        if (typeof factory !== 'function') continue;
        source = id === 'annas' || id === 'zlib'
          ? factory({ client: config[id === 'annas' ? 'annasClient' : 'zlibClient'] || null })
          : factory();
      } catch (_) {
        continue; // a missing legacy module is an unavailable source, not a crash
      }
    }
    if (!source || typeof source !== 'object') continue;
    try { out.push(wrapExistingSource(source, { config })); } catch (_) { /* malformed source: skip honestly */ }
  }
  return out;
}

module.exports = {
  EXISTING_FACTORIES,
  wrapExistingSource,
  createExistingConnectors,
  legacyHttp,
  legacyReason
};
