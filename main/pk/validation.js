'use strict';

/* ============================================================================
   Personal Knowledge Intelligence — pure input validation boundary.

   Every public engine method validates renderer/IPC payloads through `validate`
   before they reach a store or an existing Batch 1–5 service. Nothing here does
   I/O, touches a database, reads the network or mutates its input.

   Design rules (CONTRACT.md §0 and §4):

     - non-object payloads are rejected; every key not in a schema is dropped;
     - the canonical output keys are column names from CONTRACT.md §2, so a
       renderer object can never smuggle an unexpected column into SQL;
     - sensitive personal attributes (age, gender, religion, health, politics,
       sexuality, ethnicity, …) are rejected wherever they appear, including
       inside nested `extras`/`explanations`/`settings` objects;
     - no public function throws: failures are { ok:false, code, message };
     - inferred origins are never invented — defaults are user/local ones.

   `contracts.js` is owned by another agent in this parallel swarm. It is
   required at load time but every read is guarded: local fallbacks match the
   CONTRACT.md vocabulary so this module stays loadable before that file lands.
   ========================================================================== */

const C = (() => {
  try {
    return require('./contracts') || {};
  } catch (_) {
    return {};
  }
})();

/* ------------------------------------------------------------------ results */

const ERROR_CODES = Object.freeze({
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  UNKNOWN_SCHEMA: 'UNKNOWN_SCHEMA',
  SENSITIVE_FIELD: 'SENSITIVE_FIELD',
  UNSAFE_KEY: 'UNSAFE_KEY',
  MISSING_FIELD: 'MISSING_FIELD',
  INVALID_FIELD: 'INVALID_FIELD',
  BOUND_EXCEEDED: 'BOUND_EXCEEDED',
  VALIDATION_ERROR: 'VALIDATION_ERROR'
});

const ok = (value) => ({ ok: true, value });
const fail = (code, message) => ({ ok: false, code, message });

/* ---------------------------------------------------------------- constants */

const FALLBACK_LIMITS = Object.freeze({
  text: 20000,
  list: 200,
  listItem: 1000,
  keys: 200,
  depth: 4
});

function readLimit(name) {
  const limits = C && C.LIMITS;
  if (!limits || typeof limits !== 'object') return null;
  const candidates = [name, name.toUpperCase()];
  for (const key of candidates) {
    const raw = limits[key];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
    if (raw && typeof raw === 'object' && typeof raw.max === 'number' && Number.isFinite(raw.max) && raw.max > 0) {
      return Math.floor(raw.max);
    }
  }
  return null;
}

const GLOBAL_TEXT_CAP = readLimit('text') || FALLBACK_LIMITS.text;
const GLOBAL_LIST_CAP = readLimit('list') || FALLBACK_LIMITS.list;
const GLOBAL_ITEM_CAP = readLimit('listItem') || readLimit('list_item') || FALLBACK_LIMITS.listItem;
const GLOBAL_KEY_CAP = readLimit('keys') || FALLBACK_LIMITS.keys;
const GLOBAL_DEPTH_CAP = readLimit('depth') || FALLBACK_LIMITS.depth;

/** Field-name → maximum characters. Used by every `text` descriptor. */
const TEXT_FIELDS = Object.freeze({
  id: 200,
  key: 200,
  name: 200,
  title: 300,
  subject: 300,
  label: 300,
  author: 200,
  source: 300,
  url: 500,
  page: 32,
  kind: 64,
  status: 64,
  origin: 64,
  verdict: 64,
  provider: 100,
  model: 120,
  question: 2000,
  text: 12000,
  content: 20000,
  description: 12000,
  rationale: 4000,
  reason: 1000,
  principle: 4000,
  evidence: 8000,
  quote: 4000,
  detail: 8000,
  depth: 1000,
  payload: 20000,
  result: 20000,
  value: 4000,
  default: 2000
});

/** Field-name → array caps. Item caps keep individual strings bounded too. */
const LIST_FIELDS = Object.freeze({
  tags: { max: 40, itemMax: 120 },
  links: { max: 100, itemMax: 300 },
  applications: { max: 40, itemMax: 300 },
  nextSteps: { max: 40, itemMax: 300 },
  questions: { max: 40, itemMax: 1000 },
  refs: { max: 200, itemMax: 200 },
  tasks: { max: 40, itemMax: 500 },
  milestones: { max: 40, itemMax: 500 },
  source_ids: { max: 200, itemMax: 200 },
  interests: { max: 60, itemMax: 200 },
  disciplines: { max: 60, itemMax: 200 },
  themes: { max: 60, itemMax: 300 },
  signals: { max: 100, itemMax: 200 },
  exclusions: { max: 200, itemMax: 200 },
  messages: { max: 40, itemMax: 4000 },
  default: { max: 40, itemMax: 500 }
});

/**
 * Exact column whitelist for every pk_* table in CONTRACT.md §2. Constraints
 * (PRIMARY KEY, UNIQUE, FOREIGN KEY) are not columns and are correctly absent.
 * `store.insert`/`store.update` can use this to reject any other identifier.
 */
const TABLE_COLUMNS = Object.freeze({
  pk_state: Object.freeze(['key', 'value', 'updated_at']),
  pk_ideas: Object.freeze(['id', 'title', 'description', 'tags', 'status', 'priority', 'evidence', 'source_links', 'applications', 'next_steps', 'origin', 'book_id', 'node_ref', 'created_at', 'updated_at']),
  pk_idea_links: Object.freeze(['id', 'from_id', 'to_id', 'kind', 'strength', 'evidence', 'origin', 'created_at']),
  pk_profile: Object.freeze(['key', 'value', 'rationale', 'origin', 'evidence', 'explicitly_edited', 'updated_at']),
  pk_signals: Object.freeze(['id', 'kind', 'subject', 'weight', 'source', 'observed_at', 'excluded']),
  pk_timeline_events: Object.freeze(['id', 'ts', 'kind', 'subject', 'ref', 'book_id', 'actor', 'label', 'detail', 'created_at']),
  pk_projects: Object.freeze(['id', 'title', 'description', 'status', 'questions', 'refs', 'tasks', 'milestones', 'progress', 'created_at', 'updated_at']),
  pk_project_refs: Object.freeze(['id', 'project_id', 'ref_id', 'ref_kind', 'created_at']),
  pk_claims: Object.freeze(['id', 'text', 'verdict', 'classification', 'status', 'source_ids', 'quote', 'page', 'published_at', 'author', 'evidence_kind', 'rationale', 'provider', 'model', 'created_at', 'updated_at']),
  pk_evidence: Object.freeze(['id', 'claim_id', 'source_ref', 'source_type', 'quote', 'page', 'published_at', 'author', 'kind', 'url', 'created_at']),
  pk_recall: Object.freeze(['id', 'ref', 'ref_kind', 'reason', 'score', 'state', 'snoozed_until', 'shown_count', 'created_at', 'updated_at']),
  pk_gaps: Object.freeze(['id', 'subject', 'kind', 'reason', 'priority', 'refs', 'caveat', 'created_at']),
  pk_connections: Object.freeze(['id', 'from_subject', 'to_subject', 'principle', 'evidence', 'references', 'applications', 'score', 'verdict', 'provider', 'model', 'created_at']),
  pk_assistant_conversations: Object.freeze(['id', 'title', 'created_at', 'updated_at']),
  pk_assistant_messages: Object.freeze(['id', 'conversation_id', 'role', 'content', 'sources', 'provider', 'model', 'created_at']),
  pk_graph_history: Object.freeze(['id', 'ts', 'action', 'node_id', 'edge_id', 'detail', 'origin', 'actor']),
  pk_graph_layouts: Object.freeze(['id', 'name', 'positions', 'created_at']),
  pk_jobs: Object.freeze(['id', 'kind', 'state', 'payload', 'result', 'created_at', 'updated_at']),
  pk_audit: Object.freeze(['id', 'ts', 'actor', 'action', 'ref', 'detail'])
});

function isAllowedColumn(table, column) {
  const columns = TABLE_COLUMNS[table];
  return Array.isArray(columns) && columns.indexOf(column) !== -1;
}

/* ---------------------------------------------------------------- primitives */

function isPlainObject(value) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  } catch (_) {
    return false;
  }
}

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** §0 invariant 11: the profile may hold interests/disciplines/depth only. */
const SENSITIVE_TOKENS = new Set([
  'age', 'birthday', 'birthdate', 'birth', 'dob',
  'gender', 'sex', 'sexuality', 'sexual', 'orientation', 'pronoun',
  'religion', 'religious', 'faith', 'belief', 'creed',
  'health', 'medical', 'diagnosis', 'disease', 'illness', 'disability', 'pregnancy', 'mental',
  'political', 'politics', 'party', 'affiliation',
  'ethnicity', 'ethnic', 'race', 'racial', 'nationality', 'citizenship',
  'marital', 'marriage', 'partner', 'family', 'children',
  'income', 'salary', 'debt', 'credit', 'ssn', 'socialsecurity', 'passport',
  'biometric', 'genetic', 'criminal', 'union',
  'email', 'phone', 'address', 'location', 'latitude', 'longitude', 'gps'
]);

function keyTokens(key) {
  const spaced = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const flat = spaced.replace(/[^a-z0-9]+/g, '');
  return spaced.split(/[^a-z0-9]+/).filter(Boolean).concat(flat ? [flat] : []);
}

function isSensitiveKey(key) {
  try {
    const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SENSITIVE_TOKENS.has(normalized)) return true;
    return keyTokens(key).some((token) => SENSITIVE_TOKENS.has(token));
  } catch (_) {
    return true; // fail closed on unusual keys
  }
}

/** Walk nested renderer data so a sensitive attribute cannot hide in `extras`. */
function scanKeys(value, depth) {
  try {
    if (depth > GLOBAL_DEPTH_CAP) return fail(ERROR_CODES.BOUND_EXCEEDED, 'Payload nesting is too deep.');
    if (Array.isArray(value)) {
      if (!assertBounded(value, GLOBAL_LIST_CAP * 10)) return fail(ERROR_CODES.BOUND_EXCEEDED, 'Payload array is too large.');
      for (let i = 0; i < value.length; i += 1) {
        const nested = scanKeys(value[i], depth + 1);
        if (!nested.ok) return nested;
      }
      return ok(true);
    }
    if (!isPlainObject(value)) return ok(true);
    const keys = Object.keys(value);
    if (!assertBounded(keys, GLOBAL_KEY_CAP * 10)) return fail(ERROR_CODES.BOUND_EXCEEDED, 'Payload has too many keys.');
    for (const key of keys) {
      if (BLOCKED_KEYS.has(key)) return fail(ERROR_CODES.UNSAFE_KEY, 'Unsafe payload key rejected.');
      if (isSensitiveKey(key)) return fail(ERROR_CODES.SENSITIVE_FIELD, 'Sensitive personal attributes are not accepted.');
      const nested = scanKeys(value[key], depth + 1);
      if (!nested.ok) return nested;
    }
    return ok(true);
  } catch (_) {
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Payload could not be inspected.');
  }
}

/** Trim, de-control and cap a string. Objects/arrays never stringify. */
function cleanText(value, max) {
  try {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' || typeof value === 'symbol' || typeof value === 'function') return '';
    const ceiling = Number.isFinite(max) && max > 0 ? Math.floor(max) : GLOBAL_TEXT_CAP;
    const text = String(value)
      .replace(/[\u0000-\u001F\u007F\u200B-\u200D]/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    return text.slice(0, Math.min(ceiling, GLOBAL_TEXT_CAP));
  } catch (_) {
    return '';
  }
}

/** Bounded, de-duplicated list of clean strings. */
function cleanList(value, max, itemMax) {
  try {
    if (!Array.isArray(value)) return [];
    const ceiling = Number.isFinite(max) && max > 0 ? Math.floor(max) : GLOBAL_LIST_CAP;
    const itemCeiling = Number.isFinite(itemMax) && itemMax > 0 ? Math.floor(itemMax) : GLOBAL_ITEM_CAP;
    const out = [];
    const seen = new Set();
    for (const item of value.slice(0, Math.min(ceiling, GLOBAL_LIST_CAP) * 4)) {
      const text = cleanText(item, itemCeiling);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
      if (out.length >= Math.min(ceiling, GLOBAL_LIST_CAP)) break;
    }
    return out;
  } catch (_) {
    return [];
  }
}

/**
 * Canonical ids only: pk-internal ids and the graph node prefixes from
 * CONTRACT.md §0.3. Quotes, semicolons and SQL comment markers cannot pass.
 */
const ID_PATTERN = /^(?:(?:pk:[a-z][a-z0-9_-]*:|book:|paper:|concept:|author:|topic:|subtopic:|subject:|collection:|note:|highlight:|venue:))?[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

function cleanId(value) {
  try {
    if (value === null || value === undefined) return null;
    if (typeof value === 'object' || typeof value === 'symbol' || typeof value === 'function') return null;
    const text = String(value).trim();
    if (!text || text.length > TEXT_FIELDS.id) return null;
    if (!ID_PATTERN.test(text)) return null;
    return text;
  } catch (_) {
    return null;
  }
}

function cleanNumber(value, min, max, fallback) {
  try {
    const lower = Number.isFinite(min) ? min : -1e12;
    const upper = Number.isFinite(max) ? max : 1e12;
    const base = Number.isFinite(fallback) ? fallback : 0;
    let n;
    if (typeof value === 'number') n = value;
    else if (typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value.trim())) n = Number(value.trim());
    else return base;
    if (!Number.isFinite(n)) return base;
    return Math.min(upper, Math.max(lower, n));
  } catch (_) {
    return Number.isFinite(fallback) ? fallback : 0;
  }
}

function cleanBool(value, fallback) {
  try {
    const base = fallback === true;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : base;
    if (typeof value !== 'string') return base;
    const text = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].indexOf(text) !== -1) return true;
    if (['false', '0', 'no', 'off'].indexOf(text) !== -1) return false;
    return base;
  } catch (_) {
    return fallback === true;
  }
}

function dateMillis(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    return value < 1e11 ? value * 1000 : value; // seconds vs milliseconds
  }
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return Date.parse(value);
}

function cleanTimestamp(value) {
  try {
    if (value === null || value === undefined) return null;
    const millis = dateMillis(value);
    if (!Number.isFinite(millis)) return null; // never fabricate "now"
    const date = new Date(millis);
    if (Number.isNaN(date.getTime())) return null;
    let normalized = null;
    if (C && typeof C.timestamp === 'function') {
      try {
        normalized = C.timestamp(value);
      } catch (_) {
        normalized = null;
      }
    }
    if (normalized instanceof Date && !Number.isNaN(normalized.getTime())) return normalized.toISOString();
    if (typeof normalized === 'string' && Number.isFinite(Date.parse(normalized))) {
      return new Date(Date.parse(normalized)).toISOString();
    }
    return date.toISOString();
  } catch (_) {
    return null;
  }
}

function oneOf(value, allowed, fallback) {
  try {
    let candidates = allowed;
    if (typeof candidates === 'function') candidates = candidates();
    if (!Array.isArray(candidates) || !candidates.length) return fallback === undefined ? null : fallback;
    for (const item of candidates) {
      if (item === value) return item;
    }
    if (typeof value === 'string') {
      const wanted = value.trim().toLowerCase();
      for (const item of candidates) {
        if (typeof item === 'string' && item.toLowerCase() === wanted) return item;
      }
    }
    return fallback === undefined ? null : fallback;
  } catch (_) {
    return fallback === undefined ? null : fallback;
  }
}

/**
 * Non-throwing bound check. Strings/arrays use length, objects use key count,
 * numbers use absolute value. Returns a boolean, never raises.
 */
function assertBounded(value, ceiling) {
  try {
    if (!Number.isFinite(ceiling) || ceiling < 0) return false;
    if (typeof value === 'string' || Array.isArray(value)) return value.length <= ceiling;
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= ceiling;
    if (value && typeof value === 'object') return Object.keys(value).length <= ceiling;
    return true;
  } catch (_) {
    return false;
  }
}

/* ------------------------------------------------------- contracts enum read */

const FALLBACK_ENUMS = Object.freeze({
  ORIGINS: Object.freeze(['library', 'catalogue', 'metadata', 'extracted', 'user', 'citation', 'ai', 'reading', 'taxonomy', 'derived', 'research-lab']),
  VERDICTS: Object.freeze(['directly-supported', 'supported-by-multiple', 'partially-supported', 'contradicted', 'inferred', 'unverified', 'insufficient-evidence']),
  IDEA_STATUSES: Object.freeze(['captured', 'exploring', 'researching', 'validating', 'developing', 'on-hold', 'completed', 'archived']),
  IDEA_PRIORITIES: Object.freeze(['low', 'medium', 'high']),
  PROJECT_STATUSES: Object.freeze(['active', 'on-hold', 'completed', 'archived']),
  RECALL_STATES: Object.freeze(['suggested', 'saved', 'dismissed', 'snoozed']),
  TIMELINE_KINDS: Object.freeze(['book-added', 'paper-added', 'note', 'highlight', 'idea', 'claim', 'project', 'concept']),
  TIMELINE_ACTORS: Object.freeze(['user', 'system', 'ai']),
  EVIDENCE_CLASSES: Object.freeze(['bibliographic', 'extracted', 'user', 'citation', 'ai'])
});

function enumValues(name) {
  try {
    const raw = C && C[name];
    if (Array.isArray(raw) && raw.length) {
      return raw.map((item) => (item && typeof item === 'object' ? item.id : item))
        .filter((item) => typeof item === 'string' || typeof item === 'number');
    }
  } catch (_) {
    /* fall through */
  }
  return FALLBACK_ENUMS[name] || [];
}

function relationshipKinds() {
  const kinds = enumValues('RELATIONSHIP_KINDS');
  return kinds.length ? kinds : Object.freeze([
    'explains', 'depends-on', 'contradicts', 'extends', 'cites', 'applies-to',
    'similar-to', 'derived-from', 'discovered-through', 'related-to'
  ]);
}

/* -------------------------------------------------------- schema descriptors */

function textMax(name) {
  const local = TEXT_FIELDS[name] === undefined ? TEXT_FIELDS.default : TEXT_FIELDS[name];
  return Math.min(local, GLOBAL_TEXT_CAP);
}

const text = (name, opts) => Object.assign({ type: 'text', max: textMax(name) }, opts || {});
const list = (name, opts) => {
  const cfg = LIST_FIELDS[name] || LIST_FIELDS.default;
  return Object.assign({
    type: 'list',
    max: Math.min(cfg.max, GLOBAL_LIST_CAP),
    itemMax: Math.min(cfg.itemMax, GLOBAL_ITEM_CAP)
  }, opts || {});
};
const ident = (opts) => Object.assign({ type: 'id' }, opts || {});
const stamp = (opts) => Object.assign({ type: 'timestamp' }, opts || {});
const num = (min, max, fallback, opts) => Object.assign({ type: 'number', min, max, fallback }, opts || {});
const flag = (fallback, opts) => Object.assign({ type: 'bool', fallback }, opts || {});
const en = (sourceOrValues, fallback, opts) => Object.assign(
  { type: 'enum', fallback },
  Array.isArray(sourceOrValues) ? { allowed: sourceOrValues } : { source: sourceOrValues },
  opts || {}
);
const mapping = (name, opts) => Object.assign({ type: 'map', max: textMax(name) }, opts || {});
const flexible = (name, opts) => Object.assign({ type: 'flex', max: textMax(name) }, opts || {});

const SCHEMAS = Object.freeze({
  /** ideas.save / pk_ideas — CONTRACT.md §4 accepts only whitelisted fields. */
  idea: Object.freeze({
    id: ident(),
    title: text('title', { required: true }),
    description: text('description'),
    tags: list('tags'),
    status: en('IDEA_STATUSES', 'captured'),
    priority: en('IDEA_PRIORITIES', undefined),
    evidence: text('evidence'),
    source_links: list('links', { aliases: ['sourceLinks'] }),
    applications: list('applications'),
    next_steps: list('nextSteps', { aliases: ['nextSteps'] }),
    origin: en('ORIGINS', 'user'),
    book_id: ident({ aliases: ['bookId'] }),
    node_ref: ident({ aliases: ['nodeRef'] }),
    created_at: stamp({ aliases: ['createdAt'] }),
    updated_at: stamp({ aliases: ['updatedAt'] })
  }),

  /** projects.save / pk_projects — refs are references, never document copies. */
  project: Object.freeze({
    id: ident(),
    title: text('title', { required: true }),
    description: text('description'),
    status: en('PROJECT_STATUSES', undefined),
    questions: list('questions'),
    refs: list('refs', { aliases: ['refIds'] }),
    tasks: list('tasks'),
    milestones: list('milestones'),
    progress: num(0, 1, 0),
    created_at: stamp({ aliases: ['createdAt'] }),
    updated_at: stamp({ aliases: ['updatedAt'] })
  }),

  /** claims.save / pk_claims — verdicts are labels, not numbers. */
  claim: Object.freeze({
    id: ident(),
    text: text('text', { required: true }),
    verdict: en('VERDICTS', 'unverified'),
    classification: en('VERDICTS', undefined),
    status: text('status'),
    source_ids: list('source_ids', { aliases: ['sourceIds'] }),
    quote: text('quote'),
    page: text('page'),
    published_at: stamp({ aliases: ['publishedAt'] }),
    author: text('author'),
    evidence_kind: en('EVIDENCE_CLASSES', undefined, { aliases: ['evidenceKind'] }),
    rationale: text('rationale'),
    provider: text('provider'),
    model: text('model'),
    created_at: stamp({ aliases: ['createdAt'] }),
    updated_at: stamp({ aliases: ['updatedAt'] })
  }),

  /**
   * profile.edit / pk_profile. Only interests, disciplines, depth and progress
   * themes are editable; a nested sensitive key is rejected, not stripped.
   */
  profileEdit: Object.freeze({
    key: text('key'),
    value: flexible('value'),
    rationale: text('rationale'),
    origin: en('ORIGINS', 'user'),
    evidence: text('evidence'),
    explicitly_edited: flag(true, { aliases: ['explicitlyEdited'] }),
    updated_at: stamp({ aliases: ['lastUpdated'] }),
    mainInterests: list('interests', { aliases: ['main_interests'] }),
    emergingInterests: list('interests', { aliases: ['emerging_interests'] }),
    disciplines: list('disciplines'),
    relatedDisciplines: list('disciplines', { aliases: ['related_disciplines'] }),
    unexplored: list('themes'),
    themes: list('themes'),
    progress: flexible('value'),
    depth: text('depth'),
    explanations: mapping('value'),
    extras: flexible('value')
  }),

  /** graph.link / graph.suggest — canonical graph edge columns. */
  graphLink: Object.freeze({
    id: ident(),
    from_id: ident({ required: true, aliases: ['from', 'source', 'source_id'] }),
    to_id: ident({ required: true, aliases: ['to', 'target', 'target_id'] }),
    kind: en(relationshipKinds(), 'related-to'),
    strength: num(0, 1, 0.5, { aliases: ['weight'] }),
    evidence: text('evidence'),
    origin: en('ORIGINS', 'user'),
    directed: flag(false),
    book_id: ident({ aliases: ['bookId'] }),
    node_ref: ident({ aliases: ['nodeRef'] }),
    created_at: stamp({ aliases: ['createdAt'] })
  }),

  /** graph.suggest — a bounded proposal; origin defaults to ai, never fact. */
  graphSuggest: Object.freeze({
    __requireAny: Object.freeze(['subject', 'node_id', 'from_id']),
    subject: text('subject'),
    node_id: ident({ aliases: ['nodeId'] }),
    from_id: ident({ aliases: ['from'] }),
    to_id: ident({ aliases: ['to', 'candidate'] }),
    kind: en(relationshipKinds(), undefined),
    origin: en('ORIGINS', 'ai'),
    reason: text('reason'),
    evidence: text('evidence'),
    confidence: num(0, 1, 0),
    score: num(0, 1, 0),
    limit: num(1, 100, 20),
    provider: text('provider'),
    model: text('model'),
    created_at: stamp({ aliases: ['createdAt'] })
  }),

  /** timeline.get — from/to are time bases, never used as publication dates. */
  timelineQuery: Object.freeze({
    granularity: en(Object.freeze([
      'day', 'daily', 'week', 'weekly', 'month', 'monthly', 'long-term', 'subject', 'project', 'all'
    ]), 'month'),
    subject: text('subject'),
    project: text('subject', { aliases: ['projectId'] }),
    from: stamp({ aliases: ['fromDate', 'startDate'] }),
    to: stamp({ aliases: ['toDate', 'endDate'] }),
    kind: en('TIMELINE_KINDS', undefined),
    actor: en('TIMELINE_ACTORS', undefined),
    book_id: ident({ aliases: ['bookId'] }),
    ref: text('source'),
    limit: num(1, 500, 100),
    offset: num(0, 100000, 0)
  }),

  /** assistant.ask — question text plus optional conversation and sources. */
  assistantQuestion: Object.freeze({
    question: text('question', { required: true }),
    conversation_id: ident({ aliases: ['conversationId'] }),
    history: list('messages'),
    sources: list('links'),
    provider: text('provider'),
    model: text('model'),
    limit: num(1, 20, 8)
  }),

  /** recall.dismiss / snooze / save — one of id or ref must identify the item. */
  recallDecision: Object.freeze({
    __requireAny: Object.freeze(['id', 'ref']),
    id: ident({ aliases: ['recallId'] }),
    ref: text('source'),
    ref_kind: text('kind', { aliases: ['refKind'] }),
    state: en('RECALL_STATES', undefined),
    decision: en(Object.freeze(['dismiss', 'save', 'snooze', 'keep']), undefined),
    reason: text('reason'),
    score: num(0, 1, 0),
    snoozed_until: stamp({ aliases: ['snoozedUntil'] }),
    shown_count: num(0, 100000, 0, { aliases: ['shownCount'] }),
    frequency: text('kind'),
    caveat: text('reason'),
    created_at: stamp({ aliases: ['createdAt'] }),
    updated_at: stamp({ aliases: ['updatedAt'] })
  }),

  /** evidence.record — the exact passage and its source are non-negotiable. */
  evidenceRecord: Object.freeze({
    id: ident(),
    claim_id: ident({ aliases: ['claimId'] }),
    source_ref: ident({ required: true, aliases: ['sourceRef', 'source'] }),
    source_type: text('kind', { aliases: ['sourceType'] }),
    quote: text('quote', { required: true }),
    page: text('page'),
    published_at: stamp({ aliases: ['publishedAt'] }),
    author: text('author'),
    kind: en('EVIDENCE_CLASSES', undefined),
    url: text('url'),
    text: text('text'),
    verdict: en('VERDICTS', undefined),
    classification: en('VERDICTS', undefined),
    rationale: text('rationale'),
    provider: text('provider'),
    model: text('model'),
    created_at: stamp({ aliases: ['createdAt'] })
  }),

  /** connections.save — CONTRACT.md §4: explicit principle + source refs. */
  connection: Object.freeze({
    id: ident(),
    from_subject: text('subject', { required: true, aliases: ['fromSubject'] }),
    to_subject: text('subject', { required: true, aliases: ['toSubject'] }),
    principle: text('principle', { required: true }),
    evidence: text('evidence'),
    references: list('links', { aliases: ['refs'] }),
    applications: list('applications'),
    score: num(0, 1, 0),
    verdict: en('VERDICTS', 'inferred'),
    provider: text('provider'),
    model: text('model'),
    created_at: stamp({ aliases: ['createdAt'] })
  }),

  /** privacy.update — settings only; sensitive keys are refused by scanKeys. */
  privacyUpdate: Object.freeze({
    key: text('key'),
    value: flexible('value'),
    enabled: flag(undefined),
    consent: flag(undefined),
    allowInference: flag(undefined, { aliases: ['allow_inference'] }),
    allowAI: flag(undefined, { aliases: ['allow_ai'] }),
    telemetry: flag(undefined),
    localOnly: flag(undefined, { aliases: ['local_only'] }),
    clearOnExit: flag(undefined, { aliases: ['clear_on_exit'] }),
    retentionDays: num(0, 3650, undefined, { aliases: ['retention_days'] }),
    exclusions: list('exclusions'),
    signals: list('signals'),
    settings: mapping('value'),
    action: text('kind'),
    limit: num(1, 100000, undefined),
    reason: text('reason')
  })
});

const SCHEMA_ALIASES = Object.freeze({
  ideas: 'idea', pk_ideas: 'idea',
  projects: 'project', pk_projects: 'project',
  claims: 'claim', pk_claims: 'claim',
  profile: 'profileEdit', pk_profile: 'profileEdit', profile_edit: 'profileEdit',
  graph_link: 'graphLink', graph_link_payload: 'graphLink', pk_idea_links: 'graphLink',
  graph_suggest: 'graphSuggest',
  timeline: 'timelineQuery', timeline_query: 'timelineQuery',
  assistant: 'assistantQuestion', question: 'assistantQuestion',
  recall: 'recallDecision', recall_decision: 'recallDecision',
  evidence: 'evidenceRecord', pk_evidence: 'evidenceRecord',
  pk_connections: 'connection'
});

/* ------------------------------------------------------------ field cleaning */

function sanitizeMap(value, spec) {
  if (!isPlainObject(value)) return { present: false };
  const keys = Object.keys(value).slice(0, Math.min(spec.max || 40, GLOBAL_KEY_CAP));
  const out = {};
  let count = 0;
  for (const key of keys) {
    if (BLOCKED_KEYS.has(key) || isSensitiveKey(key)) return { present: false, error: true };
    const item = value[key];
    if (Array.isArray(item)) out[key] = cleanList(item, 20, Math.min(spec.max || 500, GLOBAL_ITEM_CAP));
    else if (isPlainObject(item)) out[key] = sanitizeMap(item, { max: 20 }).value || {};
    else if (typeof item === 'boolean') out[key] = item; // settings must keep their type
    else if (typeof item === 'number') out[key] = cleanNumber(item, -1e12, 1e12, 0);
    else if (typeof item === 'string') out[key] = cleanText(item, spec.max);
    else out[key] = '';
    count += 1;
  }
  return { present: count > 0, value: out };
}

function cleanField(raw, spec) {
  try {
    switch (spec.type) {
      case 'text': {
        const value = cleanText(raw, spec.max);
        return { present: value.length > 0, value };
      }
      case 'list': {
        const value = cleanList(raw, spec.max, spec.itemMax);
        return { present: value.length > 0, value };
      }
      case 'id': {
        const value = cleanId(raw);
        return value ? { present: true, value } : { present: false };
      }
      case 'number': {
        const value = cleanNumber(raw, spec.min, spec.max, spec.fallback === undefined ? 0 : spec.fallback);
        return { present: true, value };
      }
      case 'bool': {
        const value = cleanBool(raw, spec.fallback === true);
        return { present: true, value };
      }
      case 'timestamp': {
        const value = cleanTimestamp(raw);
        return value ? { present: true, value } : { present: false };
      }
      case 'enum': {
        const allowed = spec.allowed || enumValues(spec.source);
        const value = oneOf(raw, allowed, spec.fallback);
        return value === null || value === undefined ? { present: false } : { present: true, value };
      }
      case 'map': {
        return sanitizeMap(raw, spec);
      }
      case 'flex': {
        if (Array.isArray(raw)) {
          const value = cleanList(raw, 40, Math.min(spec.max || 500, GLOBAL_ITEM_CAP));
          return { present: value.length > 0, value };
        }
        if (isPlainObject(raw)) return sanitizeMap(raw, spec);
        const value = cleanText(raw, spec.max);
        return { present: value.length > 0, value };
      }
      default:
        return { present: false };
    }
  } catch (_) {
    return { present: false };
  }
}

/**
 * Validate and normalise a renderer payload.
 *
 * @returns {{ok:true, value:Object}|{ok:false, code:string, message:string}}
 *   `value` contains only canonical whitelisted keys with cleaned values.
 *   It never throws, even for hostile/proxy-like inputs.
 */
function validate(payload, schemaName) {
  try {
    const name = typeof schemaName === 'string'
      ? (SCHEMA_ALIASES[schemaName] || schemaName)
      : '';
    const schema = Object.prototype.hasOwnProperty.call(SCHEMAS, name) ? SCHEMAS[name] : null;
    if (!schema) return fail(ERROR_CODES.UNKNOWN_SCHEMA, 'Unknown validation schema.');
    if (!isPlainObject(payload)) return fail(ERROR_CODES.INVALID_PAYLOAD, 'Payload must be a plain object.');

    const scanned = scanKeys(payload, 0);
    if (!scanned.ok) return scanned;

    const value = {};
    const supplied = new Set();
    for (const field of Object.keys(schema)) {
      if (field.indexOf('__') === 0) continue;
      const spec = schema[field];
      const names = [field].concat(Array.isArray(spec.aliases) ? spec.aliases : []);
      let raw;
      let found = false;
      for (const candidate of names) {
        if (Object.prototype.hasOwnProperty.call(payload, candidate)) {
          raw = payload[candidate];
          found = true;
          supplied.add(field);
          break;
        }
      }
      if (!found || raw === undefined || raw === null || raw === '') {
        if (spec.required) return fail(ERROR_CODES.MISSING_FIELD, 'Field "' + field + '" is required.');
        if (spec.fallback !== undefined) value[field] = spec.fallback;
        continue;
      }
      const cleaned = cleanField(raw, spec);
      if (cleaned.error) return fail(ERROR_CODES.SENSITIVE_FIELD, 'Field "' + field + '" contains a rejected key.');
      if (cleaned.present) value[field] = cleaned.value;
      else if (spec.required) return fail(ERROR_CODES.MISSING_FIELD, 'Field "' + field + '" is required.');
      else if (spec.fallback !== undefined) value[field] = spec.fallback;
    }

    const requireAny = schema.__requireAny;
    if (Array.isArray(requireAny) && !requireAny.some((field) => supplied.has(field) && value[field] !== undefined)) {
      return fail(ERROR_CODES.MISSING_FIELD, 'One of ' + requireAny.join(', ') + ' is required.');
    }
    if (!assertBounded(Object.keys(value), GLOBAL_KEY_CAP)) {
      return fail(ERROR_CODES.BOUND_EXCEEDED, 'Validated payload has too many fields.');
    }
    return ok(value);
  } catch (_) {
    return fail(ERROR_CODES.VALIDATION_ERROR, 'Validation failed.');
  }
}

module.exports = {
  TEXT_FIELDS,
  LIST_FIELDS,
  TABLE_COLUMNS,
  SCHEMAS,
  schemas: SCHEMAS,
  SCHEMA_ALIASES,
  SENSITIVE_TOKENS,
  ERROR_CODES,
  validate,
  cleanText,
  cleanList,
  cleanId,
  cleanNumber,
  cleanBool,
  cleanTimestamp,
  oneOf,
  assertBounded,
  isAllowedColumn
};
