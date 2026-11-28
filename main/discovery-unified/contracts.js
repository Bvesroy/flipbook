'use strict';

/**
 * Canonical, dependency-free interface implementation for the Flipbook
 * Discovery Engine (FDE). Source of truth:
 * reports/flipbook-discovery-swarm-1795584574/contracts/INTERFACE.md
 *
 * Factories return COMPLETE records (every documented key exists) so consumers
 * never invent fields. Returned records are deliberately mutable: §1 says
 * ranking fills `score`/`explanations` later. `raw` is kept BY REFERENCE and
 * never rewritten — it is the evidence source for graph edges (§6). Only the
 * exported vocabularies and CONTRACT_VERSION are frozen.
 *
 * Validators never throw and never repair; normalize* functions own coercion.
 * Pure CommonJS, zero dependencies (Node's built-in `crypto` only), no Electron.
 *
 * @typedef {{name: string, orcid?: string, affiliation?: string}} UnifiedAuthor
 * @typedef {{type: string, name: string, id?: string}} UnifiedEntity
 * @typedef {{type: string, targetId: string, evidence: string}} UnifiedRelation
 * @typedef {{factor: string, weight: number, detail: string}} ScoreExplanation
 * @typedef {object} UnifiedDocument
 * @property {string} id
 * @property {string} fingerprint
 * @property {string} kind
 * @property {string} title
 * @property {string|null} subtitle
 * @property {UnifiedAuthor[]} authors
 * @property {number|null} year
 * @property {string|null} publishedAt
 * @property {string} abstract
 * @property {string} description
 * @property {string} source
 * @property {string} sourceName
 * @property {string} sourceUrl
 * @property {string} sourceCategory
 * @property {string|null} doi
 * @property {string|null} isbn
 * @property {Record<string, string>} identifiers
 * @property {string|null} url
 * @property {string|null} license
 * @property {string|null} rights
 * @property {string} availability
 * @property {boolean} openAccess
 * @property {string[]} fileFormats
 * @property {string|null} previewUrl
 * @property {string|null} downloadUrl
 * @property {string|null} thumbnailUrl
 * @property {string[]} keywords
 * @property {string[]} subjects
 * @property {string|null} language
 * @property {number|null} citationCount
 * @property {number|null} referencedByCount
 * @property {string[]} references
 * @property {UnifiedEntity[]} entities
 * @property {UnifiedRelation[]} relations
 * @property {string} retrievedAt
 * @property {object} raw
 * @property {{connector: string, query: string|null, endpoint: string|null, fetchedAt: string, licenseNote?: string}} provenance
 * @property {number|null} score
 * @property {ScoreExplanation[]} explanations
 */

const crypto = require('crypto');
const C = require('./constants');

const {
  CONTRACT_VERSION, SOURCE_CATEGORIES, RESULT_KINDS, AVAILABILITY, SOURCE_STATUS,
  GRAPH_NODE_KINDS, GRAPH_EDGE_TYPES, SEARCH_EVENT_TYPES, CONNECTOR_CAPABILITIES,
  CONNECTOR_ERROR_CODES, ENTITY_TYPES, RELATION_TYPES, SOURCE_NAMES,
  SOURCE_CATEGORY_BY_ID, hasValue
} = C;

/* ------------------------------------------------------------------ *
 * Small total coercion helpers — none of these throw on hostile input *
 * ------------------------------------------------------------------ */

/** @param {unknown} value @returns {boolean} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** @param {unknown} value @param {string} [fallback] @returns {string} */
function asString(value, fallback) {
  return typeof value === 'string' ? value : (fallback || '');
}

/** @param {unknown} value @returns {string|null} */
function asNullableString(value) {
  return typeof value === 'string' ? value : null;
}

/** @param {unknown} value @param {number|null} [fallback] @returns {number|null} */
function asFinite(value, fallback) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : (fallback === undefined ? null : fallback);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : (fallback === undefined ? null : fallback);
  }
  return fallback === undefined ? null : fallback;
}

/** @param {unknown} value @param {boolean} [fallback] @returns {boolean} */
function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : Boolean(fallback);
}

/** @param {...unknown} values @returns {string} first non-empty string, else '' */
function firstString(...values) {
  for (const value of values) if (typeof value === 'string' && value !== '') return value;
  return '';
}

/** @param {...unknown} values @returns {number|null} first finite value, else null */
function firstFinite(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

/**
 * Date coercion that never fabricates a date: invalid input becomes null.
 * @param {unknown} value - string, number (epoch ms) or Date
 * @returns {string|null} ISO-8601 string or null
 */
function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  let date = null;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number' && Number.isFinite(value)) date = new Date(value);
  else if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  }
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

/** @param {string} text @returns {string} lowercase hex SHA-256 */
function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** @param {unknown} value @returns {string} DOI without URL prefix */
function normalizeDoi(value) {
  return asString(value).trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim();
}

/** @param {unknown} text @returns {string} deterministic slug with hash suffix */
function slugId(text) {
  const raw = asString(text);
  const base = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
  return `${base}-${sha256(raw).slice(0, 12)}`;
}

/**
 * WeakMap-backed deep clone. Handles arrays, plain objects and Dates; keeps
 * functions/class instances by reference instead of throwing (structuredClone
 * throws on functions). Hostile getters are skipped rather than propagated.
 * @param {unknown} value
 * @param {WeakMap<object, unknown>} [seen]
 * @returns {unknown}
 */
function clone(value, seen) {
  if (value === null || typeof value !== 'object') return value;
  const memo = seen || new WeakMap();
  if (memo.has(value)) return memo.get(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) {
    const out = [];
    memo.set(value, out);
    for (const item of value) out.push(clone(item, memo));
    return out;
  }
  if (!isPlainObject(value)) return value;
  const out = {};
  memo.set(value, out);
  for (const key of Object.keys(value)) {
    try { out[key] = clone(value[key], memo); } catch (err) { /* hostile getter: omit */ }
  }
  return out;
}

/** @param {ReadonlyArray<string>} set @param {unknown} value @param {string} fallback @param {string} label @returns {string} */
function enumOr(set, value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!hasValue(set, value)) throw new TypeError(`${label}: invalid value ${String(value)}; expected one of ${set.join('|')}`);
  return value;
}

/** @param {unknown} input @returns {string} sha256: key from DOI, ISBN or title+year+first author */
function computeFingerprint(input) {
  const doi = normalizeDoi(isPlainObject(input) ? input.doi : null);
  if (doi) return `sha256:${sha256(`doi:${doi.toLowerCase()}`)}`;
  const isbn = asString(isPlainObject(input) ? input.isbn : null).replace(/[^0-9Xx]/g, '').toUpperCase();
  if (isbn.length >= 10) return `sha256:${sha256(`isbn:${isbn}`)}`;
  const title = asString(isPlainObject(input) ? input.title : null).trim().toLowerCase();
  const yearValue = asFinite(isPlainObject(input) ? input.year : null);
  const year = yearValue === null ? '' : String(Math.trunc(yearValue));
  const authors = mapAuthors(isPlainObject(input) ? input.authors : null);
  const first = authors.length ? authors[0].name.trim().toLowerCase() : '';
  if (!title && !year && !first) {
    return `sha256:${sha256(`anon:${asString(isPlainObject(input) ? input.id : null)}:${asString(isPlainObject(input) ? input.source : null)}`)}`;
  }
  return `sha256:${sha256([title, year, first].join('\u001f'))}`;
}

/* ----------------------------- field mappers ----------------------------- */

/** @param {unknown} value @returns {UnifiedAuthor[]} */
function mapAuthors(value) {
  if (!Array.isArray(value)) return [];
  /** @type {UnifiedAuthor[]} */
  const out = [];
  for (const item of value) {
    if (typeof item === 'string' && item) out.push({ name: item });
    else if (isPlainObject(item)) {
      const name = asString(item.name);
      if (!name) continue;
      /** @type {UnifiedAuthor} */
      const author = { name };
      if (typeof item.orcid === 'string') author.orcid = item.orcid;
      if (typeof item.affiliation === 'string') author.affiliation = item.affiliation;
      out.push(author);
    }
  }
  return out;
}

/** @param {unknown} value @returns {UnifiedEntity[]} */
function mapEntities(value) {
  if (!Array.isArray(value)) return [];
  /** @type {UnifiedEntity[]} */
  const out = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const name = asString(item.name);
    if (!name || !hasValue(ENTITY_TYPES, item.type)) continue;
    /** @type {UnifiedEntity} */
    const entity = { type: item.type, name };
    if (typeof item.id === 'string') entity.id = item.id;
    out.push(entity);
  }
  return out;
}

/** @param {unknown} value @returns {UnifiedRelation[]} */
function mapRelations(value) {
  if (!Array.isArray(value)) return [];
  /** @type {UnifiedRelation[]} */
  const out = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const targetId = asString(item.targetId);
    if (!targetId || !hasValue(RELATION_TYPES, item.type)) continue;
    out.push({ type: item.type, targetId, evidence: asString(item.evidence) });
  }
  return out;
}

/** @param {unknown} value @returns {ScoreExplanation[]} */
function mapExplanations(value) {
  if (!Array.isArray(value)) return [];
  /** @type {ScoreExplanation[]} */
  const out = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const factor = asString(item.factor);
    const weight = asFinite(item.weight);
    if (!factor || weight === null) continue;
    out.push({ factor, weight, detail: asString(item.detail) });
  }
  return out;
}

/** @param {unknown} value @returns {string[]} */
function mapStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string').slice();
}

/* --------------------------- factories & checks -------------------------- */

/**
 * Build a complete UnifiedDocument. Unknown enum values throw (programmer
 * error); missing fields receive honest empty defaults. `raw` is preserved by
 * reference; all other nested structures are defensively copied.
 *
 * @param {unknown} [partial] - source-provided fields
 * @returns {UnifiedDocument} complete, mutable document
 */
function makeUnifiedDocument(partial) {
  const p = isPlainObject(partial) ? partial : {};
  const title = asString(p.title);
  const source = asString(p.source, 'unknown') || 'unknown';
  const retrievedAt = toIso(p.retrievedAt) || new Date().toISOString();
  const rawValue = p.raw === undefined || p.raw === null ? {} : p.raw;
  /** @type {UnifiedDocument} */
  const doc = {
    id: asString(p.id) || (title ? slugId(title) : ''),
    fingerprint: asString(p.fingerprint) || computeFingerprint(p),
    kind: enumOr(RESULT_KINDS, p.kind, 'document', 'kind'),
    title,
    subtitle: asNullableString(p.subtitle),
    authors: mapAuthors(p.authors),
    year: asFinite(p.year),
    publishedAt: toIso(p.publishedAt === undefined ? (p.published || p.publicationDate) : p.publishedAt),
    abstract: asString(p.abstract),
    description: asString(p.description),
    source,
    sourceName: asString(p.sourceName) || SOURCE_NAMES[source] || source,
    sourceUrl: asString(p.sourceUrl),
    sourceCategory: enumOr(SOURCE_CATEGORIES, p.sourceCategory, 'additional', 'sourceCategory'),
    doi: asNullableString(p.doi),
    isbn: asNullableString(p.isbn),
    identifiers: isPlainObject(p.identifiers) ? /** @type {Record<string,string>} */ (clone(p.identifiers)) : {},
    url: asNullableString(p.url),
    license: asNullableString(p.license),
    rights: asNullableString(p.rights),
    availability: enumOr(AVAILABILITY, p.availability, 'unknown', 'availability'),
    openAccess: asBoolean(p.openAccess),
    fileFormats: mapStringArray(p.fileFormats),
    previewUrl: asNullableString(p.previewUrl),
    downloadUrl: asNullableString(p.downloadUrl),
    thumbnailUrl: asNullableString(p.thumbnailUrl),
    keywords: mapStringArray(p.keywords),
    subjects: mapStringArray(p.subjects),
    language: asNullableString(p.language),
    citationCount: asFinite(p.citationCount),
    referencedByCount: asFinite(p.referencedByCount),
    references: mapStringArray(p.references),
    entities: mapEntities(p.entities),
    relations: mapRelations(p.relations),
    retrievedAt,
    raw: rawValue,
    provenance: {
      connector: asString(isPlainObject(p.provenance) ? p.provenance.connector : null, source),
      query: isPlainObject(p.provenance) ? asNullableString(p.provenance.query) : null,
      endpoint: isPlainObject(p.provenance) ? asNullableString(p.provenance.endpoint) : null,
      fetchedAt: isPlainObject(p.provenance)
        ? (toIso(p.provenance.fetchedAt) || retrievedAt)
        : retrievedAt
    },
    score: asFinite(p.score),
    explanations: mapExplanations(p.explanations)
  };
  if (isPlainObject(p.provenance) && typeof p.provenance.licenseNote === 'string') {
    doc.provenance.licenseNote = p.provenance.licenseNote;
  }
  return doc;
}

/**
 * Validate a UnifiedDocument. Returns {ok, errors} with indexed paths; never
 * throws, even when getters are hostile. Missing optional fields are tolerated;
 * present ones are type-checked. No repair is performed here.
 *
 * @param {unknown} doc - value to validate
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateUnifiedDocument(doc) {
  /** @type {string[]} */
  const errors = [];
  /** @param {string} label @param {() => void} body @returns {void} */
  const attempt = (label, body) => {
    try { body(); } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : 'invalid value'}`);
    }
  };
  /** @param {boolean} condition @param {string} message @returns {void} */
  const requireThat = (condition, message) => { if (!condition) throw new Error(message); };

  if (!isPlainObject(doc)) return { ok: false, errors: ['document: expected a plain object'] };
  const d = /** @type {Record<string, unknown>} */ (doc);

  attempt('id', () => requireThat(typeof d.id === 'string' && d.id.length > 0, 'expected a non-empty string'));
  attempt('fingerprint', () => requireThat(typeof d.fingerprint === 'string' && d.fingerprint.length > 0, 'expected a non-empty string'));
  attempt('kind', () => requireThat(hasValue(RESULT_KINDS, d.kind), `expected one of ${RESULT_KINDS.join('|')}`));
  attempt('title', () => requireThat(typeof d.title === 'string' && d.title.length > 0, 'expected a non-empty string'));
  attempt('source', () => requireThat(typeof d.source === 'string' && d.source.length > 0, 'expected a non-empty string'));
  attempt('sourceName', () => requireThat(typeof d.sourceName === 'string', 'expected a string'));
  attempt('sourceUrl', () => requireThat(typeof d.sourceUrl === 'string', 'expected a string'));
  attempt('sourceCategory', () => requireThat(hasValue(SOURCE_CATEGORIES, d.sourceCategory), `expected one of ${SOURCE_CATEGORIES.join('|')}`));
  attempt('availability', () => requireThat(hasValue(AVAILABILITY, d.availability), `expected one of ${AVAILABILITY.join('|')}`));
  attempt('openAccess', () => requireThat(typeof d.openAccess === 'boolean', 'expected a boolean'));
  attempt('abstract', () => requireThat(typeof d.abstract === 'string', 'expected a string'));
  attempt('description', () => requireThat(typeof d.description === 'string', 'expected a string'));
  attempt('retrievedAt', () => requireThat(typeof d.retrievedAt === 'string' && !Number.isNaN(Date.parse(d.retrievedAt)), 'expected an ISO date string'));

  /** @param {string} path @param {unknown} value @returns {void} */
  const nullableString = (path, value) => attempt(path, () => requireThat(value === null || value === undefined || typeof value === 'string', 'expected a string or null'));
  /** @param {string} path @param {unknown} value @returns {void} */
  const nullableNumber = (path, value) => attempt(path, () => requireThat(value === null || value === undefined || (typeof value === 'number' && Number.isFinite(value)), 'expected a finite number or null'));
  /** @param {string} path @param {unknown} value @returns {void} */
  const nullableIso = (path, value) => attempt(path, () => requireThat(value === null || value === undefined || (typeof value === 'string' && !Number.isNaN(Date.parse(value))), 'expected an ISO date string or null'));
  /** @param {string} path @param {unknown} value @returns {void} */
  const stringArray = (path, value) => attempt(path, () => {
    requireThat(Array.isArray(value), 'expected an array');
    value.forEach((item, i) => requireThat(typeof item === 'string', `[${i}] expected a string`));
  });

  for (const key of ['subtitle', 'doi', 'isbn', 'url', 'license', 'rights', 'previewUrl', 'downloadUrl', 'thumbnailUrl', 'language']) {
    nullableString(key, d[key]);
  }
  for (const key of ['year', 'citationCount', 'referencedByCount', 'score']) nullableNumber(key, d[key]);
  nullableIso('publishedAt', d.publishedAt);
  stringArray('fileFormats', d.fileFormats);
  stringArray('keywords', d.keywords);
  stringArray('subjects', d.subjects);
  stringArray('references', d.references);
  attempt('identifiers', () => requireThat(isPlainObject(d.identifiers), 'expected an object'));
  attempt('raw', () => requireThat(isPlainObject(d.raw), 'expected an object'));

  attempt('authors', () => {
    requireThat(Array.isArray(d.authors), 'expected an array');
    d.authors.forEach((author, i) => {
      requireThat(isPlainObject(author) && typeof author.name === 'string' && author.name.length > 0, `[${i}] expected {name: string}`);
    });
  });
  attempt('entities', () => {
    requireThat(Array.isArray(d.entities), 'expected an array');
    d.entities.forEach((entity, i) => {
      requireThat(isPlainObject(entity) && hasValue(ENTITY_TYPES, entity.type) && typeof entity.name === 'string', `[${i}] expected {type, name}`);
    });
  });
  attempt('relations', () => {
    requireThat(Array.isArray(d.relations), 'expected an array');
    d.relations.forEach((relation, i) => {
      requireThat(isPlainObject(relation) && hasValue(RELATION_TYPES, relation.type) && typeof relation.targetId === 'string' && typeof relation.evidence === 'string', `[${i}] expected {type, targetId, evidence}`);
    });
  });
  attempt('explanations', () => {
    requireThat(Array.isArray(d.explanations), 'expected an array');
    d.explanations.forEach((explanation, i) => {
      requireThat(isPlainObject(explanation) && typeof explanation.factor === 'string' && typeof explanation.weight === 'number' && Number.isFinite(explanation.weight) && typeof explanation.detail === 'string', `[${i}] expected {factor, weight, detail}`);
    });
  });
  attempt('provenance', () => {
    requireThat(isPlainObject(d.provenance), 'expected an object');
    const prov = /** @type {Record<string, unknown>} */ (d.provenance);
    requireThat(typeof prov.connector === 'string', 'connector expected a string');
    requireThat(prov.query === null || prov.query === undefined || typeof prov.query === 'string', 'query expected a string or null');
    requireThat(prov.endpoint === null || prov.endpoint === undefined || typeof prov.endpoint === 'string', 'endpoint expected a string or null');
    requireThat(typeof prov.fetchedAt === 'string' && !Number.isNaN(Date.parse(prov.fetchedAt)), 'fetchedAt expected an ISO date string');
    requireThat(prov.licenseNote === undefined || typeof prov.licenseNote === 'string', 'licenseNote expected a string');
  });

  return { ok: errors.length === 0, errors };
}

/**
 * Error thrown by connectors on failure; always carries a stable `code`.
 */
class ConnectorError extends Error {
  /** @param {string} message @param {unknown} [code] @param {unknown} [details] */
  constructor(message, code, details) {
    super(message);
    this.name = 'ConnectorError';
    this.code = hasValue(CONNECTOR_ERROR_CODES, code) ? code : 'UNKNOWN';
    this.details = details === undefined ? null : details;
  }
}

/**
 * Build a complete connector descriptor (INTERFACE.md §2). Missing hooks are
 * honest no-ops that fail loudly or report an unhealthy status — never empty
 * results pretending to be a successful search.
 *
 * @param {unknown} [descriptor] - connector-provided fields
 * @returns {object} complete connector descriptor
 */
function makeConnector(descriptor) {
  const spec = isPlainObject(descriptor) ? descriptor : {};
  const id = asString(spec.id);
  if (!id) throw new TypeError('makeConnector: id must be a non-empty string');
  const name = asString(spec.name) || SOURCE_NAMES[id] || id;
  const category = enumOr(SOURCE_CATEGORIES, spec.category, 'additional', 'category');
  const capabilities = Array.isArray(spec.capabilities)
    ? spec.capabilities.filter((cap) => hasValue(CONNECTOR_CAPABILITIES, cap)).slice()
    : [];
  const rate = isPlainObject(spec.rateLimit) ? spec.rateLimit : {};
  const rateLimit = {
    requests: asFinite(rate.requests, 1) || 1,
    perMs: asFinite(rate.perMs, 1000) || 1000
  };
  /** @type {(...args: unknown[]) => AsyncGenerator<unknown[]>} */
  const defaultSearch = async function* () {
    throw new ConnectorError('search() is not implemented for this connector', 'NOT_IMPLEMENTED');
  };
  /** @returns {Promise<{ok: boolean, detail: string}>} */
  const defaultHealth = async () => ({ ok: false, detail: 'health check not implemented' });
  /** @returns {never} */
  const defaultNormalize = () => { throw new ConnectorError('normalize() is not implemented for this connector', 'NOT_IMPLEMENTED'); };

  return {
    id,
    name,
    category,
    capabilities,
    requiresAuth: asBoolean(spec.requiresAuth),
    authEnv: asNullableString(spec.authEnv),
    rateLimit,
    timeoutMs: asFinite(spec.timeoutMs, 8000) || 8000,
    enabledByDefault: spec.enabledByDefault === undefined ? true : asBoolean(spec.enabledByDefault),
    availabilityNote: asString(spec.availabilityNote),
    search: typeof spec.search === 'function' ? spec.search : defaultSearch,
    health: typeof spec.health === 'function' ? spec.health : defaultHealth,
    normalize: typeof spec.normalize === 'function' ? spec.normalize : defaultNormalize
  };
}

/**
 * Build a progressive search event (INTERFACE.md §3). Accepts either
 * makeSearchEvent(type, fields) or makeSearchEvent({type, ...fields}).
 *
 * @param {string|object} typeOrEvent - event type, or the whole event object
 * @param {object} [fields] - event fields (form 1 only)
 * @returns {object} complete search event
 */
function makeSearchEvent(typeOrEvent, fields) {
  const isDescriptor = isPlainObject(typeOrEvent);
  const type = isDescriptor ? asString(/** @type {object} */ (typeOrEvent).type) : asString(typeOrEvent);
  if (!hasValue(SEARCH_EVENT_TYPES, type)) {
    throw new TypeError(`makeSearchEvent: invalid type ${String(type)}; expected one of ${SEARCH_EVENT_TYPES.join('|')}`);
  }
  const f = isDescriptor ? /** @type {object} */ (typeOrEvent) : (isPlainObject(fields) ? fields : {});
  /** @type {Record<string, unknown>} */
  const event = { type };
  if (type === 'status') {
    event.source = asString(f.source);
    event.status = enumOr(SOURCE_STATUS, f.status, 'searching', 'status');
    if (typeof f.count === 'number' && Number.isFinite(f.count)) event.count = f.count;
    if (typeof f.ms === 'number' && Number.isFinite(f.ms)) event.ms = f.ms;
    if (typeof f.error === 'string') event.error = f.error;
    else if (f.error instanceof Error) event.error = f.error.message;
  } else if (type === 'results') {
    event.source = asString(f.source);
    event.documents = Array.isArray(f.documents) ? f.documents.slice() : [];
  } else if (type === 'dedupe') {
    event.removed = asFinite(f.removed, 0) || 0;
  } else if (type === 'ranked') {
    event.documents = Array.isArray(f.documents) ? f.documents.slice() : [];
  } else if (type === 'done') {
    event.total = asFinite(f.total, 0) || 0;
    event.elapsedMs = asFinite(f.elapsedMs, 0) || 0;
    event.partial = asBoolean(f.partial);
  }
  return event;
}

/**
 * Build a graph node (INTERFACE.md §6). Invalid explicit kinds throw rather
 * than silently creating an off-vocabulary node.
 *
 * @param {unknown} [spec] - node fields
 * @returns {{id: string, kind: string, label: string, source: string|null, evidence: string|null, props: object}}
 */
function makeGraphNode(spec) {
  const s = isPlainObject(spec) ? spec : {};
  const id = asString(s.id);
  return {
    id,
    kind: enumOr(GRAPH_NODE_KINDS, s.kind, 'topic', 'kind'),
    label: asString(s.label) || id,
    source: asNullableString(s.source),
    evidence: asNullableString(s.evidence),
    props: isPlainObject(s.props) ? /** @type {object} */ (clone(s.props)) : {}
  };
}

/**
 * Build a graph edge (INTERFACE.md §6). Callers must still ensure `evidence`
 * cites a real field in a UnifiedDocument.raw or extracted text — this factory
 * cannot verify that provenance by itself.
 *
 * @param {unknown} [spec] - edge fields
 * @returns {{id: string, source: string, target: string, type: string, weight: number, evidence: string}}
 */
function makeGraphEdge(spec) {
  const s = isPlainObject(spec) ? spec : {};
  return {
    id: asString(s.id),
    source: asString(s.source),
    target: asString(s.target),
    type: enumOr(GRAPH_EDGE_TYPES, s.type, 'related', 'type'),
    weight: asFinite(s.weight, 1) === null ? 1 : asFinite(s.weight, 1),
    evidence: asString(s.evidence)
  };
}

/** @param {unknown} value @returns {boolean} */
function hasOwn(value, key) {
  return isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Adapt one legacy record to a UnifiedDocument. Handles (a) the hub paper
 * card from main/discovery/search.js:64-85, (b) the hub book card from
 * search.js:93-108 and (c) the canonical research paper from
 * main/research/normalizer.js:202-268, plus generic legacy objects.
 * The original source payload stays in `raw` untouched.
 *
 * @param {unknown} legacy - one legacy record (never mutated)
 * @param {unknown} [sourceId] - connector id to attribute the record to
 * @returns {UnifiedDocument} normalized document (validate separately)
 */
function normalizeLegacyResult(legacy, sourceId) {
  const l = isPlainObject(legacy) ? /** @type {Record<string, unknown>} */ (legacy) : {};
  const source = firstString(sourceId, l.sourceId, l.source, 'unknown') || 'unknown';

  const canonical = hasOwn(l, 'canonicalKey') || hasOwn(l, 'documentType') ||
    hasOwn(l, 'rawMetadata') || hasOwn(l, 'sourceRecordId');
  const book = !canonical && (l.kind === 'book' || Boolean(l.md5 || l.extension || l.coverUrl));

  /** @type {string} */
  let kind = 'document';
  if (canonical) kind = hasValue(RESULT_KINDS, l.documentType) ? l.documentType : 'paper';
  else if (book) kind = 'book';
  else if (hasValue(RESULT_KINDS, l.kind)) kind = l.kind;

  const title = firstString(l.title, l.name);
  const doi = normalizeDoi(firstString(l.doi));
  const isbn = firstString(l.isbn);
  const arxivId = firstString(l.arxivId);
  const firstAuthor = mapAuthors(l.authors);
  const id = firstString(l.id, l.sourceRecordId, l.md5, l.canonicalKey, doi, arxivId) ||
    (`${source}:` + slugId(title));

  /** @type {Record<string, string>} */
  const identifiers = {};
  for (const key of ['arxivId', 'pmid', 'pmcid', 'openalexId', 'wikidataId', 'gutenbergId', 'md5',
    'semanticScholarId', 'coreId', 'isbn', 'internalId', 'sourceRecordId', 'canonicalKey']) {
    const value = l[key];
    if (typeof value === 'string' && value) identifiers[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) identifiers[key] = String(value);
  }
  if (isPlainObject(l.identifiers)) {
    for (const key of Object.keys(l.identifiers)) {
      const value = l.identifiers[key];
      if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) identifiers[key] = String(value);
    }
  }

  const openAccess = l.openAccess === true || l.isOpenAccess === true ||
    l.oaStatus === 'open' || l.openAccessStatus === 'open';
  const restricted = l.restricted === true || l.paywalled === true || l.oaStatus === 'closed';
  const availability = hasValue(AVAILABILITY, l.availability) ? l.availability
    : restricted ? 'restricted'
      : openAccess ? 'open_access'
        : firstString(l.previewUrl) ? 'preview' : 'unknown';

  const keywords = Array.isArray(l.keywords) ? mapStringArray(l.keywords)
    : (Array.isArray(l.concepts) ? mapStringArray(l.concepts) : mapStringArray(l.categories));
  const subjects = Array.isArray(l.subjects) ? mapStringArray(l.subjects) : mapStringArray(l.domains);
  const primaryCategory = firstString(l.primaryCategory);
  if (primaryCategory && subjects.indexOf(primaryCategory) === -1) subjects.push(primaryCategory);

  /** @type {string[]} */
  const fileFormats = Array.isArray(l.fileFormats) ? mapStringArray(l.fileFormats)
    : (firstString(l.extension) ? [firstString(l.extension).replace(/^\./, '').toLowerCase()] : []);
  if (fileFormats.length === 0 && (firstString(l.pdfUrl) || firstString(l.fullTextUrl))) fileFormats.push('pdf');

  /** @type {string[]} */
  const references = [];
  if (Array.isArray(l.references)) {
    for (const ref of l.references) {
      if (typeof ref === 'string' && ref) references.push(ref);
      else if (isPlainObject(ref)) {
        const target = firstString(ref.doi, ref.id, ref.arxivId, ref.targetId);
        if (target) references.push(target);
      }
    }
  }

  const publishedAt = toIso(l.publishedAt === undefined
    ? (l.published || l.publicationDate || l.publishedAt)
    : l.publishedAt);
  const retrievedAt = toIso(l.retrievedAt || l.metadataRetrievalTimestamp) || new Date().toISOString();

  /** @type {Record<string, unknown>} */
  const raw = hasOwn(l, 'raw') && l.raw !== undefined ? /** @type {object} */ (l.raw)
    : (hasOwn(l, 'rawMetadata') && l.rawMetadata !== undefined && l.rawMetadata !== null
      ? /** @type {object} */ (l.rawMetadata)
      : /** @type {object} */ (clone(l)));

  /** @type {Record<string, unknown>} */
  const provenance = isPlainObject(l.provenance) ? /** @type {object} */ (l.provenance) : {
    connector: source,
    query: asNullableString(l.query),
    endpoint: asNullableString(l.endpoint),
    fetchedAt: retrievedAt
  };
  if (!hasOwn(provenance, 'fetchedAt')) provenance.fetchedAt = retrievedAt;
  if (typeof l.licenseNote === 'string') provenance.licenseNote = l.licenseNote;

  const partial = {
    id,
    fingerprint: typeof l.fingerprint === 'string' && l.fingerprint.indexOf('sha256:') === 0
      ? l.fingerprint
      : computeFingerprint({ doi, isbn, title, year: l.year, authors: l.authors }),
    kind,
    title,
    subtitle: l.subtitle,
    authors: l.authors,
    year: l.year,
    publishedAt,
    abstract: firstString(l.abstract, l.description),
    description: firstString(l.description, l.abstract),
    source,
    sourceName: firstString(l.sourceName, SOURCE_NAMES[source]) || source,
    sourceUrl: firstString(l.sourceUrl, l.landingUrl, l.externalUrl),
    sourceCategory: hasValue(SOURCE_CATEGORIES, l.sourceCategory)
      ? l.sourceCategory
      : (SOURCE_CATEGORY_BY_ID[source] || 'additional'),
    doi,
    isbn,
    identifiers,
    url: firstString(l.url, l.landingUrl, l.externalUrl, l.sourceUrl, l.pdfUrl, l.fullTextUrl) || null,
    license: l.license,
    rights: l.rights,
    availability,
    openAccess,
    fileFormats,
    previewUrl: firstString(l.previewUrl) || null,
    // §9: never expose a download handle without a legal basis.
    downloadUrl: availability === 'open_access'
      ? (firstString(l.downloadUrl, l.pdfUrl, l.fullTextUrl) || null)
      : null,
    thumbnailUrl: firstString(l.thumbnailUrl, l.coverUrl) || null,
    keywords,
    subjects,
    language: l.language,
    citationCount: firstFinite(l.citationCount),
    referencedByCount: firstFinite(l.referencedByCount),
    references,
    entities: l.entities,
    relations: l.relations,
    retrievedAt,
    raw,
    provenance,
    score: firstFinite(l.score),
    explanations: l.explanations
  };
  return makeUnifiedDocument(partial);
}

module.exports = Object.assign({}, C, {
  CONTRACT_VERSION,
  ConnectorError,
  makeUnifiedDocument,
  validateUnifiedDocument,
  makeConnector,
  makeSearchEvent,
  makeGraphNode,
  makeGraphEdge,
  normalizeLegacyResult,
  computeFingerprint,
  normalizeDoi,
  toIso,
  slugId,
  isPlainObject,
  clone
});
