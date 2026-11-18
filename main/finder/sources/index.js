/* ============================================================================
   PDF Finder: the source registry.

   Adding a source means writing one factory, exporting it here, and giving it a
   priority in constants.js — no orchestration file changes. That is the whole
   point of the source/PDF-resolver split inherited from ZotFetch.
   ========================================================================== */

const { createUnpaywallSource } = require('./unpaywall');
const { createSemanticScholarSource } = require('./semanticscholar');
const { createOpenAlexSource } = require('./openalex');
const { createEuropePmcSource } = require('./europepmc');
const { createCoreSource } = require('./core');
const { createArxivSource } = require('./arxiv');
const { createOaRepositorySource } = require('./oa-repository');
const { createDoiLandingSource } = require('./doi-landing');
const { createInstitutionalProxySource } = require('./institutional-proxy');
const { createCrossrefLookup } = require('./crossref');
const { DEFAULT_PRIORITIES, PROVIDERS } = require('../constants');

const FACTORIES = {
  unpaywall: createUnpaywallSource,
  semanticscholar: createSemanticScholarSource,
  openalex: createOpenAlexSource,
  europepmc: createEuropePmcSource,
  core: createCoreSource,
  arxiv: createArxivSource,
  'oa-repository': createOaRepositorySource,
  'doi-landing': createDoiLandingSource,
  'institutional-proxy': createInstitutionalProxySource
};

/**
 * Build every source once, with its configured priority attached.
 *
 * @param {object} settings - a normalised settings object
 * @returns {Array<object>} sources in registry order (not priority order)
 */
function createSources(settings) {
  const priorities = (settings && settings.priorities) || DEFAULT_PRIORITIES;
  const sources = [];
  for (const id of PROVIDERS) {
    const factory = FACTORIES[id];
    if (!factory) continue;
    const source = factory();
    source.id = id;
    source.priority = Number.isFinite(priorities[id]) ? priorities[id] : DEFAULT_PRIORITIES[id];
    sources.push(source);
  }
  return sources;
}

/**
 * The sources a run may use, ordered by priority (highest first, ties in
 * registry order so the result is deterministic).
 *
 * Modes:
 *   'fast'      - fast sources, the default two-pass strategy's first pass
 *   'ultra'     - fast sources only, single pass, no institutional proxy
 *   'full'      - every enabled source, including the proxy
 *   'fallback'  - the sources a second pass should add (the proxy)
 */
function selectSources(sources, { mode = 'full', enabled = PROVIDERS } = {}) {
  const allowed = new Set(enabled);
  const picked = sources.filter((source) => {
    if (!allowed.has(source.id)) return false;
    if (mode === 'ultra') return source.isFast === true;
    if (mode === 'fallback') return source.isFast === false;
    return true;
  });
  return picked
    .map((source, index) => ({ source, index }))
    .sort((a, b) => (b.source.priority - a.source.priority) || (a.index - b.index))
    .map(({ source }) => source);
}

module.exports = { createSources, selectSources, createCrossrefLookup, FACTORIES };
