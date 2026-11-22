/* ============================================================================
   Research Discovery: the academic source registry.

   One place that knows which sources exist, what each can do, and which of them
   a given run should ask. Adding a source means writing one file and adding one
   line here; no orchestration code changes.

   Three behaviours this file owns, and nothing below it does:

     1. **Capability-aware dispatch.** A "find papers that cite this" request is
        sent only to sources that declare `citations`. The others are not asked
        and are not reported as having found nothing — that distinction is the
        difference between a citation graph that is sparse and one that lies.

     2. **Bounded concurrency with per-source isolation.** Sources are queried in
        parallel up to a ceiling, and a source that throws, hangs or returns
        garbage is recorded as failed while the others still return. A discovery
        run must never be all-or-nothing.

     3. **Attribution.** Every record that leaves this file carries the `source`
        it came from, because the brief requires source transparency and because
        the UI has to name where a recommendation was found.

   Sources are constructed once, with their collaborators injected, so a
   connector can reuse an existing integration (the Anna's Archive client) rather
   than re-implement it.
   ========================================================================== */

const { createArxivSource } = require('./arxiv');
const { createSemanticScholarSource } = require('./semanticscholar');
const { createOpenAlexSource } = require('./openalex');
const { createCrossrefSource } = require('./crossref');
const { createCoreSource } = require('./core');
const { createEuropePmcSource } = require('./europepmc');
const { createPmcSource } = require('./pmc');
const { createDoajSource } = require('./doaj');
const { createPubmedSource } = require('./pubmed');
const { createUnpaywallSource } = require('./unpaywall');
const { createNasaAdsSource } = require('./nasaads');
const { createIeeeSource } = require('./ieee');
const { createOpenaireSource } = require('./openaire');
const { createOpenCitationsSource } = require('./opencitations');
const { createZenodoSource } = require('./zenodo');
const { createHalSource } = require('./hal');
const { createOsfSource } = require('./osf');
const { createBaseSource } = require('./base');
const { createBiorxivSource } = require('./biorxiv');
const { createMedrxivSource } = require('./medrxiv');
const { createOpenreviewSource } = require('./openreview');
const { createArchiveSource } = require('./archive');
const { createOpenLibrarySource } = require('./openlibrary');
const {
  createGoogleBooksSource,
  createGutenbergSource
} = require('./books');
const { createAnnasCatalogSource } = require('./annas');
const { createZlibSource } = require('./zlib');

/** Concurrency ceiling for a parallel fan-out. Small on purpose: the limiter is per-host. */
const DEFAULT_CONCURRENCY = 4;

/**
 * Sources that answer `search` but are not *research* corpora.
 *
 * Gutendex indexes public-domain literature, Internet Archive and Open Library
 * index scanned books, Google Books indexes everything ever printed. All four
 * are excellent at what they do and all four are the wrong instrument for
 * "what else has been published on this topic": a Gutendex hit for a robotics
 * paper is a Victorian novel. They stay available for an explicit request and
 * are excluded from the default discovery pool rather than ranked to the bottom,
 * because a bottom-ranked novel is still noise in a research panel.
 */
const NOT_RESEARCH = new Set(['gutenberg', 'archive', 'openlibrary', 'googlebooks']);

/**
 * Sources worth asking a second and third time.
 *
 * Discovery makes one broad pass and two narrow ones (recent window, earlier
 * window). The narrow passes exist to fill two categories, so they are limited
 * to the sources that are both fast and densely populated for scholarly work;
 * asking fifteen sources three times costs three times the wall clock for
 * marginal extra coverage.
 */
const EXTRA_PASS = new Set([
  'arxiv', 'openalex', 'crossref', 'semanticscholar', 'pubmed', 'pmc',
  'europepmc', 'doaj', 'ieee', 'core', 'nasaads', 'biorxiv', 'medrxiv', 'openreview'
]);

/** Sources that can answer `byIdentifier` with a full record, in hydration order. */
const HYDRATORS = ['crossref', 'unpaywall', 'europepmc', 'pmc', 'pubmed', 'openalex', 'semanticscholar', 'biorxiv', 'medrxiv'];

/** Run an array of thunks with a bounded number in flight. */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    for (;;) {
      // Read-and-advance in one synchronous step: two runners can never claim
      // the same index, which a `shift()`-based loop cannot guarantee.
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * @param {object} [options]
 * @param {object} [options.annasClient] - the existing Anna's Archive client, if any
 * @param {object} [options.zlibClient] - the Z-Library service's discovery surface, if any
 */
function createSourceRegistry(options = {}) {
  const sources = [
    createArxivSource(),
    createSemanticScholarSource(),
    createOpenAlexSource(),
    createCrossrefSource(),
    createEuropePmcSource(),
    createPmcSource(),
    createPubmedSource(),
    createDoajSource(),
    createOpenaireSource(),
    createOpenCitationsSource(),
    createUnpaywallSource(),
    createNasaAdsSource(),
    createIeeeSource(),
    createCoreSource(),
    createZenodoSource(),
    createHalSource(),
    createBaseSource(),
    createBiorxivSource(),
    createMedrxivSource(),
    createOpenreviewSource(),
    createOsfSource(),
    createArchiveSource(),
    createOpenLibrarySource(),
    createGoogleBooksSource(),
    createGutenbergSource(),
    createAnnasCatalogSource({ client: options.annasClient || null }),
    createZlibSource({ client: options.zlibClient || null })
  ];

  const byId = new Map(sources.map((source) => [source.id, source]));
  const lastSuccessMap = new Map();

  /** Every source, with what it can do and whether it is currently usable. */
  function list(settings = {}, secrets = {}) {
    return sources.map((source) => ({
      id: source.id,
      label: source.label,
      tier: source.tier,
      home: source.home,
      note: source.note,
      needs: source.needs,
      capabilities: { ...source.capabilities },
      ready: source.ready(settings, secrets),
      configured: source.needs.every((need) => (need === 'key' ? Boolean(secrets && (secrets[source.id] || secrets[`${source.id}ApiKey`])) : true)),
      enabled: isEnabled(source, settings, secrets),
      lastSuccess: lastSuccessMap.get(source.id) || null
    }));
  }

  /**
   * Should this source run?
   *
   * An explicit `enabledSources` list is a whitelist. Without one, every source
   * that does not need a key runs, keys only run when present, and the Anna's
   * Archive catalogue needs its own two-part opt-in.
   */
  function isEnabled(source, settings = {}, secrets = {}) {
    if (source.id === 'annas') {
      if (!settings.enableAnnas || settings.annasMetadataOnly !== true) return false;
      if (!options.annasClient) return false;
    }
    // Z-Library is downloadable, so it is opt-in on its own switch and needs the
    // service to exist. Both must hold: a switch turned on in a build with no
    // Z-Library service must not present a source that cannot answer.
    if (source.id === 'zlib') {
      if (settings.enableZlib !== true) return false;
      if (!options.zlibClient) return false;
    }
    const disabled = Array.isArray(settings.disabledSources) ? settings.disabledSources : [];
    if (disabled.includes(source.id)) return false;
    const whitelist = Array.isArray(settings.enabledSources) ? settings.enabledSources.filter(Boolean) : [];
    if (whitelist.length) return whitelist.includes(source.id);
    return source.ready(settings, secrets);
  }

  /** The sources to ask for one capability. */
  function select(capability, settings = {}, secrets = {}) {
    return sources.filter((source) => source.capabilities[capability] && isEnabled(source, settings, secrets));
  }

  /**
   * Fan out one verb across the selected sources.
   *
   * @param {string} capability - 'search' | 'byIdentifier' | 'references' | 'citations'
   * @param {object} ctx
   * @param {object} params
   * @param {{ only?: string[], limit?: number, concurrency?: number }} [options]
   * @returns {Promise<{ records: Array<object>, results: Array<object>, failed: Array<object> }>}
   *   `records` are raw source records tagged with `source`; `results` carries
   *   the per-source outcome for the UI's source-attribution strip.
   */
  async function run(capability, ctx, params = {}, runOptions = {}) {
    const settings = (ctx && ctx.settings) || {};
    const secrets = (ctx && ctx.secrets) || {};
    const only = Array.isArray(runOptions.only) && runOptions.only.length ? new Set(runOptions.only) : null;
    const chosen = select(capability, settings, secrets).filter((source) => !only || only.has(source.id));

    if (!chosen.length) return { records: [], results: [], failed: [] };

    const outcomes = await pool(chosen, runOptions.concurrency || DEFAULT_CONCURRENCY, async (source) => {
      const started = Date.now();
      try {
        const value = await source[capability](ctx, params);
        if (value === null || value === undefined) {
          // "I cannot answer this verb for this identifier" is not a failure.
          return { source: source.id, label: source.label, ok: true, skipped: true, count: 0, ms: Date.now() - started, reason: 'unsupported', records: [] };
        }
        // Two shapes are accepted: `{ok, records}` envelopes and bare arrays.
        if (Array.isArray(value)) {
          return { source: source.id, label: source.label, ok: true, count: value.length, ms: Date.now() - started, reason: 'ok', records: value };
        }
        if (value.error) {
          return { source: source.id, label: source.label, ok: false, count: 0, ms: Date.now() - started, reason: value.error, records: [], record: value.record || null };
        }
        if (value.ok === false) {
          return { source: source.id, label: source.label, ok: false, count: 0, ms: Date.now() - started, reason: value.reason || 'network', detail: value.detail || null, records: [] };
        }
        const records = Array.isArray(value.records) ? value.records : [];
        lastSuccessMap.set(source.id, new Date().toISOString());
        return { source: source.id, label: source.label, ok: true, count: records.length, ms: Date.now() - started, reason: 'ok', records, record: value.record || null };
      } catch (err) {
        return {
          source: source.id,
          label: source.label,
          ok: false,
          count: 0,
          ms: Date.now() - started,
          reason: 'invalid',
          detail: err && err.message ? err.message : 'connector threw',
          records: []
        };
      }
    });

    const records = [];
    for (const outcome of outcomes) {
      if (!outcome) continue;
      for (const record of outcome.records || []) {
        if (!record || typeof record !== 'object') continue;
        records.push({ ...record, source: outcome.source });
      }
      if (outcome.record) records.push({ ...outcome.record, source: outcome.source });
    }

    return {
      records,
      requested: chosen.length,
      results: outcomes.filter(Boolean).map((outcome) => ({
        source: outcome.source,
        label: outcome.label,
        ok: outcome.ok,
        skipped: Boolean(outcome.skipped),
        count: outcome.count,
        ms: outcome.ms,
        reason: outcome.reason,
        detail: outcome.detail || null
      })),
      failed: outcomes.filter((outcome) => outcome && !outcome.ok).map((outcome) => ({
        source: outcome.source,
        label: outcome.label,
        reason: outcome.reason,
        detail: outcome.detail || null
      }))
    };
  }

  /** One source by id, for a targeted request. */
  function get(id) {
    return byId.get(String(id)) || null;
  }

  /** True when at least one source can service a capability. */
  function has(capability, settings = {}, secrets = {}) {
    return select(capability, settings, secrets).length > 0;
  }

  /** Ids for the broad discovery pass: research corpora only. */
  function discoveryPool(settings = {}, secrets = {}) {
    return select('search', settings, secrets)
      .filter((source) => !NOT_RESEARCH.has(source.id))
      .map((source) => source.id);
  }

  /** Ids for the narrow recent/earlier passes. */
  function extraPassPool(settings = {}, secrets = {}) {
    return select('search', settings, secrets)
      .filter((source) => EXTRA_PASS.has(source.id))
      .map((source) => source.id);
  }

  /**
   * Fill in metadata for records that arrived as identifiers only.
   *
   * OpenCitations returns DOIs and nothing else. Drawing thirty bare DOIs in a
   * citation graph is technically honest and practically useless, so each thin
   * record is sent through a source that can answer `byIdentifier`. The bound
   * (`limit`, default 12) keeps a discovery pass from turning into a hundred
   * requests; a record that is not hydrated keeps its DOI and is marked
   * `unhydrated`, which the UI shows as an identifier rather than a title.
   *
   * @param {object} ctx
   * @param {Array<object>} records - records with `doi` and no `title`
   * @param {{ limit?: number }} [options]
   */
  async function hydrate(ctx, records, options = {}) {
    const settings = (ctx && ctx.settings) || {};
    const secrets = (ctx && ctx.secrets) || {};
    const wanted = (Array.isArray(records) ? records : []).filter((record) => record && !record.title && record.doi);
    if (!wanted.length) return [];

    const limit = Number(options.limit) || 12;
    const chosen = wanted.slice(0, limit);
    const hydrators = HYDRATORS.map((id) => byId.get(id)).filter((source) => source && source.byIdentifier && source.ready(settings, secrets));
    if (!hydrators.length) return chosen.map((record) => ({ ...record, unhydrated: true }));

    const outcomes = await pool(chosen, 3, async (record) => {
      for (const source of hydrators) {
        try {
          const value = await source.byIdentifier(ctx, { doi: record.doi });
          if (!value) continue;
          const body = Array.isArray(value) ? value[0] : (value.records && value.records[0]) || value.record || null;
          if (body && (body.title || body.abstract)) {
            return { ...record, ...body, doi: record.doi, source: source.id, hydratedBy: source.id };
          }
        } catch (err) {
          // Try the next hydrator; a hydration miss is not an error the user sees.
        }
      }
      return { ...record, unhydrated: true };
    });

    return outcomes.filter(Boolean);
  }

  async function testConnection(sourceId, ctx) {
    const source = byId.get(String(sourceId));
    if (!source) {
      return { ok: false, source: sourceId, reason: 'unsupported', detail: 'Unknown connector', latencyMs: 0 };
    }
    const started = Date.now();
    try {
      const res = await source.testConnection(ctx);
      if (res && res.ok) {
        lastSuccessMap.set(source.id, new Date().toISOString());
      }
      return res;
    } catch (err) {
      return { ok: false, source: sourceId, reason: 'network', detail: err && err.message, latencyMs: Date.now() - started };
    }
  }

  function sourcesByCapability(capability) {
    return sources.filter((s) => Boolean(s.capabilities[capability])).map((s) => s.id);
  }

  function reset(sourceId) {
    const source = byId.get(String(sourceId));
    if (!source) {
      return { ok: false, source: sourceId, reason: 'unsupported', detail: 'Unknown connector' };
    }
    lastSuccessMap.delete(source.id);
    return { ok: true, source: source.id };
  }

  return {
    list, select, run, get, has, pool, sources, hydrate,
    testConnection, reset, sourcesByCapability, lastSuccessMap,
    discoveryPool, extraPassPool,
    DEFAULT_CONCURRENCY, NOT_RESEARCH, EXTRA_PASS, HYDRATORS
  };
}

module.exports = { createSourceRegistry, pool, DEFAULT_CONCURRENCY };