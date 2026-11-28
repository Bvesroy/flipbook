'use strict';

/**
 * Canonical wire vocabularies for the Flipbook Discovery Engine (FDE).
 *
 * Source of truth: reports/flipbook-discovery-swarm-1795584574/contracts/INTERFACE.md
 * All values below are copied verbatim from that contract. Every enum is a
 * frozen array of wire strings with non-enumerable UPPER_CASE aliases, so both
 * `SOURCE_CATEGORIES.includes(x)` and `SOURCE_CATEGORIES.SCIENTIFIC` work while
 * Object.keys/Object.values/JSON see only the wire strings.
 *
 * Pure CommonJS, zero dependencies, no Electron APIs.
 *
 * @typedef {ReadonlyArray<string> & {[key: string]: string}} StringEnum
 */

/**
 * Build a dual-access frozen enum.
 *
 * @param {string} name - enum name (used in error messages)
 * @param {ReadonlyArray<string>} values - canonical wire values
 * @returns {StringEnum} frozen wire array with non-enumerable aliases
 */
function defineEnum(name, values) {
  if (typeof name !== 'string' || !name) throw new TypeError('defineEnum: name must be a non-empty string');
  if (!Array.isArray(values) || values.length === 0) throw new TypeError(`defineEnum: ${name} needs a non-empty array`);
  const out = values.slice();
  for (const value of values) {
    if (typeof value !== 'string' || !value) throw new TypeError(`defineEnum: ${name} has a non-string value`);
    const alias = value.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (!Object.prototype.hasOwnProperty.call(out, alias)) {
      Object.defineProperty(out, alias, { value, enumerable: false, writable: false, configurable: false });
    }
  }
  return Object.freeze(out);
}

/**
 * Membership test that works with every enum exported here.
 *
 * @param {StringEnum} enumeration - one of the frozen enums in this module
 * @param {unknown} value - candidate wire value
 * @returns {boolean} true only for an exact, case-sensitive wire value
 */
function hasValue(enumeration, value) {
  return typeof value === 'string' && enumeration.indexOf(value) !== -1;
}

/** Contract version for every producer/consumer of this interface. @type {string} */
const CONTRACT_VERSION = Object.freeze('1.0.0');

/** INTERFACE.md §1 / §2 — source categories. @type {StringEnum} */
const SOURCE_CATEGORIES = defineEnum('SOURCE_CATEGORIES', ['scientific', 'books', 'general', 'additional']);

/** INTERFACE.md §1 — result kinds. @type {StringEnum} */
const RESULT_KINDS = defineEnum('RESULT_KINDS', [
  'book', 'paper', 'article', 'dataset', 'code', 'webpage', 'document', 'audio', 'image'
]);

/** INTERFACE.md §1 / §9 — availability vocabulary. @type {StringEnum} */
const AVAILABILITY = defineEnum('AVAILABILITY', ['open_access', 'preview', 'licensed', 'restricted', 'unknown']);

/** INTERFACE.md §3 — per-source search status. @type {StringEnum} */
const SOURCE_STATUS = defineEnum('SOURCE_STATUS', ['searching', 'complete', 'failed', 'unavailable', 'cancelled']);

/** INTERFACE.md §6 — graph node kinds. @type {StringEnum} */
const GRAPH_NODE_KINDS = defineEnum('GRAPH_NODE_KINDS', [
  'topic', 'book', 'paper', 'author', 'researcher', 'institution', 'technology',
  'discipline', 'collection', 'citation'
]);

/** INTERFACE.md §6 — graph edge types. @type {StringEnum} */
const GRAPH_EDGE_TYPES = defineEnum('GRAPH_EDGE_TYPES', [
  'cites', 'related', 'authored', 'published_at', 'part_of', 'same_as', 'derived_from'
]);

/** INTERFACE.md §3 — progressive search event types. @type {StringEnum} */
const SEARCH_EVENT_TYPES = defineEnum('SEARCH_EVENT_TYPES', ['status', 'results', 'dedupe', 'ranked', 'done']);

/** INTERFACE.md §2 — connector capabilities. @type {StringEnum} */
const CONNECTOR_CAPABILITIES = defineEnum('CONNECTOR_CAPABILITIES', ['search', 'metadata', 'preview', 'pdf', 'fulltext']);

/** INTERFACE.md §2 — ConnectorError.code values. @type {StringEnum} */
const CONNECTOR_ERROR_CODES = defineEnum('CONNECTOR_ERROR_CODES', [
  'RATE_LIMITED', 'UNAUTHORIZED', 'TIMEOUT', 'ABORTED', 'NOT_IMPLEMENTED',
  'INVALID_RESPONSE', 'UPSTREAM', 'UNKNOWN'
]);

/** INTERFACE.md §1 — document entity types. @type {StringEnum} */
const ENTITY_TYPES = defineEnum('ENTITY_TYPES', ['topic', 'author', 'institution', 'technology', 'discipline']);

/** INTERFACE.md §1 — document relation types (distinct from graph edges). @type {StringEnum} */
const RELATION_TYPES = defineEnum('RELATION_TYPES', ['cites', 'extends', 'related', 'same_as', 'part_of']);

/** INTERFACE.md §4 — query intents. @type {StringEnum} */
const QUERY_INTENTS = defineEnum('QUERY_INTENTS', ['keyword', 'semantic', 'question', 'entity']);

/** INTERFACE.md §4 — query scopes. @type {StringEnum} */
const QUERY_SCOPES = defineEnum('QUERY_SCOPES', ['all', 'external', 'library']);

/** INTERFACE.md §4 — sort orders. @type {StringEnum} */
const SORT_ORDERS = defineEnum('SORT_ORDERS', ['relevance', 'date', 'citations', 'title']);

/**
 * Human-readable names for known connector ids; unknown ids are humanized by
 * the adapter layer. Frozen, plain data only.
 * @type {Readonly<Record<string, string>>}
 */
const SOURCE_NAMES = Object.freeze({
  arxiv: 'arXiv', pubmed: 'PubMed', pmc: 'PubMed Central', openalex: 'OpenAlex',
  'semantic-scholar': 'Semantic Scholar', crossref: 'Crossref', core: 'CORE',
  doaj: 'DOAJ', biorxiv: 'bioRxiv', medrxiv: 'medRxiv', springer: 'Springer',
  googlebooks: 'Google Books', annas: "Anna's Archive", zlib: 'Z-Library',
  gutenberg: 'Project Gutenberg', wikisource: 'Wikisource', wikipedia: 'Wikipedia',
  wikinews: 'Wikinews', brave: 'Brave', google: 'Google', github: 'GitHub',
  guardian: 'The Guardian', searxng: 'SearXNG', tavily: 'Tavily',
  wayback: 'Wayback Machine', 'local-docs': 'Local Docs'
});

/**
 * Default source category for known connector ids; everything else is
 * 'additional' (never guessed as scientific).
 * @type {Readonly<Record<string, string>>}
 */
const SOURCE_CATEGORY_BY_ID = Object.freeze({
  arxiv: 'scientific', pubmed: 'scientific', pmc: 'scientific', openalex: 'scientific',
  'semantic-scholar': 'scientific', crossref: 'scientific', core: 'scientific',
  doaj: 'scientific', biorxiv: 'scientific', medrxiv: 'scientific', springer: 'scientific',
  googlebooks: 'books', annas: 'books', zlib: 'books', gutenberg: 'books', wikisource: 'books',
  wikipedia: 'general', wikinews: 'general', brave: 'general', google: 'general',
  github: 'general', guardian: 'general', searxng: 'general', tavily: 'general',
  wayback: 'general', 'local-docs': 'additional'
});

module.exports = {
  CONTRACT_VERSION,
  SOURCE_CATEGORIES,
  RESULT_KINDS,
  AVAILABILITY,
  SOURCE_STATUS,
  GRAPH_NODE_KINDS,
  GRAPH_EDGE_TYPES,
  SEARCH_EVENT_TYPES,
  CONNECTOR_CAPABILITIES,
  CONNECTOR_ERROR_CODES,
  ENTITY_TYPES,
  RELATION_TYPES,
  QUERY_INTENTS,
  QUERY_SCOPES,
  SORT_ORDERS,
  SOURCE_NAMES,
  SOURCE_CATEGORY_BY_ID,
  defineEnum,
  hasValue
};
