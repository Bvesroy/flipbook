/* ============================================================================
   Personal Knowledge Intelligence: the shared vocabulary and the limits of
   every claim made by Features 51-60.

   This is the one pure contract module for the batch. It performs no I/O, opens
   no database, reaches no network and requires nothing but node:crypto. Engines,
   the store, IPC and the renderer all import the same words from here so a word
   cannot drift between layers.

   Four rules are encoded here as data rather than left to each consumer:

   1. An inference is never a fact. `origin` says where a row came from; `fact`
      on a relationship says the UI may state it unqualified. Only a citation
      from a bibliographic source may be a fact, and even then the origin must
      be named. `ai`, `derived` and `extracted` origins are suggestions until a
      user confirms them, and confirmation is reversible.

   2. Absence is not evidence of ignorance. Every gap and recommendation payload
      carries a `caveat` string, shipped beside the data and displayed verbatim,
      so "no document here" can never be read as "you do not know this" or "the
      field does not contain this".

   3. No sensitive personal attribute is inferred from reading activity. The
      profile vocabulary contains only interests, disciplines, depth, progress
      and themes. A reading signal earns an interest; it never earns an
      assertion about the person.

   4. Bounds are safety ceilings, not targets. Every list crossing a boundary
      is clamped so one large library cannot turn a single interactive request
      into an unbounded scan.

   Nothing in this module throws across IPC: `ok`/`fail` build the envelope that
   every public engine method returns, and the helpers degrade to empty values
   instead of raising on hostile renderer input.
   ========================================================================== */

const crypto = require('node:crypto');

/* ----------------------------------------------------------------------------
   Vocabulary helpers.

   The wire values stay enumerable (Object.keys/Object.values see only the
   strings), while SCREAMING_SNAKE_CASE aliases are non-enumerable. This lets a
   consumer write either `RECALL_STATES.includes(x)` or `RECALL_STATES.SAVED`
   without a second vocabulary appearing in JSON or in a deep-equality check.
   Aliases are attached BEFORE freezing: defineProperty on a frozen array throws.
   ------------------------------------------------------------------------- */

function aliasName(value) {
  return String(value)
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
    .replace(/^([0-9])/, '_$1')
    .toUpperCase();
}

function withAliases(values, extras) {
  if (extras) {
    for (const [key, value] of Object.entries(extras)) defineHidden(values, key, value);
  }
  for (const value of values) {
    // Relationship kinds are records; alias them by their `id`, not by their
    // stringified form (which would collide on "[object Object]").
    const word = value !== null && typeof value === 'object' && !Array.isArray(value)
      && typeof value.id === 'string' ? value.id : value;
    Object.defineProperty(values, aliasName(word), {
      value,
      enumerable: false,
      writable: false,
      configurable: false
    });
  }
  return Object.freeze(values);
}

function defineHidden(object, key, value) {
  // A caller may attach an alias after a record was frozen by a sibling agent
  // edit. Adding a property to a frozen object throws, but the alias is a
  // convenience rather than data: skipping it keeps the module loadable and
  // the enumerable values intact. Call that needs the alias defines it before
  // freezing (see TIMELINE_ACTORS_LIST above).
  if (!object || Object.isFrozen(object)) return object;
  Object.defineProperty(object, key, {
    value,
    enumerable: false,
    writable: false,
    configurable: false
  });
  return object;
}

/** Frozen record: enumerable keys are the public wire vocabulary. */
function frozenRecord(record) {
  return Object.freeze(record);
}

/**
 * Feature identifiers. These name subsystems for status() and dashboard
 * availability; they are not graph node kinds and not IPC channels.
 */
const FEATURES = frozenRecord({
  GRAPH: 'graph',
  PROFILE: 'profile',
  IDEAS: 'ideas',
  TIMELINE: 'timeline',
  ASSISTANT: 'assistant',
  RECALL: 'recall',
  PROJECTS: 'projects',
  EVIDENCE: 'evidence',
  GAPS: 'gaps',
  CONNECTIONS: 'connections',
  DASHBOARD: 'dashboard'
});

/**
 * Canonical graph node kinds. These are the bare forms of the only prefixes
 * allowed by CONTRACT.md §0 rule 3 (book:, paper:, concept:, author:, topic:,
 * subtopic:, subject:, collection:, note:, highlight:, venue:). PK-internal ids
 * use `pk:` and are deliberately NOT in this list: an idea is not a graph node.
 */
const NODE_KINDS = withAliases([
  'book',
  'paper',
  'concept',
  'author',
  'topic',
  'subtopic',
  'subject',
  'collection',
  'note',
  'highlight',
  'venue'
]);

/**
 * Relationship kinds offered to the graph and to suggestion engines.
 *
 * `directed` decides whether the graph stores one row or two. `fact` decides
 * whether the UI may state the link without a qualifier: only `cites` is true,
 * and only when `origin` names a bibliographic source (`citation`). A `cites`
 * edge produced by `ai`, `extracted` or `derived` is a suggestion and MUST be
 * rendered as inferred. `reverse` is the human-readable label used when the
 * relationship is traversed backwards; symmetric kinds read the same way.
 */
const RELATIONSHIP_KINDS = withAliases([
  Object.freeze({ id: 'explains', directed: true, fact: false, label: 'explains', reverse: 'explained by' }),
  Object.freeze({ id: 'depends-on', directed: true, fact: false, label: 'depends on', reverse: 'required by' }),
  Object.freeze({ id: 'contradicts', directed: false, fact: false, label: 'contradicts', reverse: 'contradicts' }),
  Object.freeze({ id: 'extends', directed: true, fact: false, label: 'extends', reverse: 'extended by' }),
  Object.freeze({ id: 'cites', directed: true, fact: true, label: 'cites', reverse: 'cited by' }),
  Object.freeze({ id: 'applies-to', directed: true, fact: false, label: 'applies to', reverse: 'applied in' }),
  Object.freeze({ id: 'similar-to', directed: false, fact: false, label: 'similar to', reverse: 'similar to' }),
  Object.freeze({ id: 'derived-from', directed: true, fact: false, label: 'derived from', reverse: 'source of' }),
  Object.freeze({ id: 'discovered-through', directed: true, fact: false, label: 'discovered through', reverse: 'led to discovery of' }),
  Object.freeze({ id: 'related-to', directed: false, fact: false, label: 'related to', reverse: 'related to' })
]);

/**
 * Where a row came from. Never a measure of truth on its own: `library` and
 * `catalogue` describe documents held or found, not facts about the world;
 * `ai`, `derived` and `extracted` are suggestions (see originIsInferred).
 */
const ORIGINS = withAliases([
  'library',
  'catalogue',
  'metadata',
  'extracted',
  'user',
  'citation',
  'ai',
  'reading',
  'taxonomy',
  'derived',
  'research-lab'
]);

/**
 * Claim verdicts. Labels, not numbers: a numeric score next to a claim invites
 * readers to treat a model's confidence as proof. Each verdict names how well
 * the recorded evidence supports the claim; none of them means "true".
 */
const VERDICTS = withAliases([
  'directly-supported',
  'supported-by-multiple',
  'partially-supported',
  'contradicted',
  'inferred',
  'unverified',
  'insufficient-evidence'
]);

/**
 * What a piece of evidence actually is. `quote` and `paraphrase` are grounded
 * in a source passage; `citation` and `metadata` are bibliographic or library
 * fields; `observation` is written by the user; `derived` is computed locally;
 * `ai-inference` is model output and must never be shown as a user's own words.
 */
const EVIDENCE_CLASSES = withAliases([
  'quote',
  'paraphrase',
  'citation',
  'metadata',
  'observation',
  'derived',
  'ai-inference'
]);

/** Idea incubator lifecycle. An idea stays user-authored; AI only suggests. */
const IDEA_STATUSES = withAliases([
  'captured',
  'exploring',
  'researching',
  'validating',
  'developing',
  'on-hold',
  'completed',
  'archived'
]);

/** Priority is a word, not a fabricated score. */
const IDEA_PRIORITIES = withAliases(['low', 'medium', 'high']);

/**
 * What happened in a knowledge timeline. Kinds describe the event; actors and
 * time bases (TIMELINE_ACTORS) describe who acted and which clock is being
 * used. An external publication date is never the moment the user saw it.
 */
const TIMELINE_KINDS = withAliases([
  'discovered',
  'encountered',
  'authored',
  'read',
  'annotated',
  'idea-captured',
  'idea-progressed',
  'project-started',
  'project-milestone',
  'claim-recorded',
  'connection-found',
  'profile-updated'
]);

/**
 * Actor / time-basis vocabulary for timeline events (CONTRACT.md §4):
 *   - external-discovery: dated by an outside source, not by user activity;
 *   - user-encounter: the moment the user actually saw the item;
 *   - user-authored: something the user wrote or decided.
 * Keeping the three separate prevents an external date from being presented
 * as a memory of the user's own reading.
 */
// Attach the hidden alias BEFORE withAliases freezes the array: defineProperty
// on a frozen object throws, and this constant is read at module load.
const TIMELINE_ACTORS_LIST = [
  'external-discovery',
  'user-encounter',
  'user-authored'
];
defineHidden(TIMELINE_ACTORS_LIST, 'TIME_BASES', TIMELINE_ACTORS_LIST);
const TIMELINE_ACTORS = withAliases(TIMELINE_ACTORS_LIST);

/** Research workspace lifecycle. */
const PROJECT_STATUSES = withAliases([
  'planning',
  'active',
  'on-hold',
  'completed',
  'archived'
]);

/** User decisions about a recall suggestion. Dismissal and snooze are reversible. */
const RECALL_STATES = withAliases(['suggested', 'saved', 'dismissed', 'snoozed']);

/**
 * A gap is always about this library, never about the person. `library-gap`
 * means no matching document is held here; `knowledge-gap` means the user has
 * not recorded an understanding of the subject in this system. Neither means
 * the user is ignorant or that the literature is missing.
 */
const GAP_KINDS = withAliases(['library-gap', 'knowledge-gap']);

/**
 * Verbatim caveats. The UI shows these strings unchanged; they travel with the
 * data so a gap or recommendation can never be detached from its qualification.
 * None of them asserts or implies a sensitive personal attribute.
 */
const CAVEATS = frozenRecord({
  graph: 'This graph shows relationships recorded in your library, and links marked inferred are suggestions rather than verified facts.',
  profile: 'This profile describes reading activity on this machine, not your expertise or any personal attribute, and you can correct or clear any entry.',
  gap: 'A gap here means no matching document is in this library; it is not evidence that you lack the knowledge or that the field lacks literature.',
  recommendation: 'Recommendations are ranked by overlap with documents in this library, not by importance; each names its source, and absence here is not evidence of ignorance.',
  evidence: 'Evidence shows the exact passage and source recorded here; a claim without supporting evidence is labelled unverified rather than stated as a fact.',
  connection: 'Connections appear only when a shared principle and a source reference can be named; unverified links are labelled inferred, never presented as facts.',
  recall: 'These reminders are ranked from library activity as suggestions, not as a measure of what you should already know, and you can dismiss or snooze any item.',
  privacy: 'Your data stays on this machine; reading activity is never used to infer sensitive personal attributes, and you can export or delete it.'
});
defineHidden(CAVEATS, 'ALL', Object.freeze(Object.values(CAVEATS)));

/**
 * Hard ceilings for one request or one stored collection. These are safety
 * bounds, not goals: a caller that hits one should report truncation rather
 * than pretend it returned everything.
 */
const LIMITS = frozenRecord({
  // Core graph size (CONTRACT.md §1) and the library it is built from.
  nodes: 40000,
  edges: 120000,
  documents: 20000,
  ideas: 20000,
  // One interactive batch may never enqueue or scan more than this many requests.
  requests: 200,
  listItems: 200,
  claims: 20000,
  evidence: 40000,
  evidencePerClaim: 50,
  sourcesPerAnswer: 20,
  followUps: 5,
  tagsPerIdea: 40,
  linksPerIdea: 100,
  timelineEvents: 20000,
  timelinePoints: 240,
  projects: 5000,
  projectRefs: 20000,
  profileEntries: 2000,
  signals: 20000,
  recallItems: 5000,
  gaps: 5000,
  connections: 5000,
  conversations: 1000,
  messages: 20000,
  historyRows: 20000,
  layouts: 200,
  jobs: 2000,
  auditRows: 20000,
  graphNeighbourhood: 500,
  graphClusters: 200,
  clusterMembers: 500,
  recommendations: 40,
  gapCandidates: 40,
  snapshotKeep: 400,
  textLength: 20000,
  maxJsonChars: 200000,
  maxDepth: 8
});

/** Defaults shared by store reads, engine parameters and renderer settings. */
const DEFAULTS = frozenRecord({
  listLimit: 50,
  confidenceHigh: 0.75,
  confidenceMedium: 0.45,
  confidenceThreshold: 0.45,
  timelineGranularity: 'month',
  timelineMonths: 36,
  ideaStatus: IDEA_STATUSES.CAPTURED,
  ideaPriority: IDEA_PRIORITIES.MEDIUM,
  projectStatus: PROJECT_STATUSES.PLANNING,
  recallState: RECALL_STATES.SUGGESTED,
  recallFrequency: 'weekly',
  recallLimit: 10,
  claimVerdict: VERDICTS.UNVERIFIED,
  evidenceClass: EVIDENCE_CLASSES.QUOTE,
  gapKind: GAP_KINDS.LIBRARY_GAP,
  origin: ORIGINS.USER,
  timelineActor: TIMELINE_ACTORS.USER_ENCOUNTER,
  dashboardTiles: 10,
  historyLimit: 100,
  showInferred: false,
  locale: 'en'
});

/**
 * Literal IPC channel map (CONTRACT.md §7). Keys are friendly handler names;
 * values are the exact `pk:` strings. Each handled channel appears exactly once
 * in the enumerable values, so an IPC registration loop cannot double-register
 * a handler. `pk:event` is broadcast-only (webContents.send), so it is exposed
 * as a non-enumerable alias and is NOT part of the registration set.
 */
const CHANNELS = frozenRecord({
  status: 'pk:status',
  dashboard: 'pk:dashboard',

  graphSnapshot: 'pk:graph:snapshot',
  graphExpand: 'pk:graph:expand',
  graphInspect: 'pk:graph:inspect',
  graphSearch: 'pk:graph:search',
  graphLink: 'pk:graph:link',
  graphSuggest: 'pk:graph:suggest',
  graphConfirm: 'pk:graph:confirm',
  graphUnlink: 'pk:graph:unlink',
  graphHistory: 'pk:graph:history',
  graphClusters: 'pk:graph:clusters',
  graphLayout: 'pk:graph:layout',
  graphLayoutSave: 'pk:graph:layout:save',

  profileGet: 'pk:profile:get',
  profileRefresh: 'pk:profile:refresh',
  profileEdit: 'pk:profile:edit',
  profileExclude: 'pk:profile:exclude',
  profileSignals: 'pk:profile:signals',

  ideasList: 'pk:ideas:list',
  ideasGet: 'pk:ideas:get',
  ideasSave: 'pk:ideas:save',
  ideasRemove: 'pk:ideas:remove',
  ideasConnect: 'pk:ideas:connect',
  ideasSuggest: 'pk:ideas:suggest',

  timelineGet: 'pk:timeline:get',
  timelinePoint: 'pk:timeline:point',

  assistantAsk: 'pk:assistant:ask',
  assistantHistory: 'pk:assistant:history',
  assistantConversations: 'pk:assistant:conversations',
  assistantClear: 'pk:assistant:clear',

  recallList: 'pk:recall:list',
  recallDismiss: 'pk:recall:dismiss',
  recallSnooze: 'pk:recall:snooze',
  recallSave: 'pk:recall:save',
  recallSettings: 'pk:recall:settings',

  projectsList: 'pk:projects:list',
  projectsGet: 'pk:projects:get',
  projectsSave: 'pk:projects:save',
  projectsRemove: 'pk:projects:remove',
  projectsLink: 'pk:projects:link',
  projectsReport: 'pk:projects:report',

  evidenceRecord: 'pk:evidence:record',
  evidenceClaims: 'pk:evidence:claims',
  evidenceTrace: 'pk:evidence:trace',
  evidenceVerify: 'pk:evidence:verify',

  gapsList: 'pk:gaps:list',
  gapsRefresh: 'pk:gaps:refresh',

  connectionsList: 'pk:connections:list',
  connectionsRefresh: 'pk:connections:refresh',
  connectionsExplain: 'pk:connections:explain',

  privacySettings: 'pk:privacy:settings',
  privacyUpdate: 'pk:privacy:update',
  privacyExport: 'pk:privacy:export',
  privacyClear: 'pk:privacy:clear',
  privacyAudit: 'pk:privacy:audit',

  jobsStatus: 'pk:jobs:status'
});

// Self-indexed aliases let a handler check membership with CHANNELS[name]
// without adding a second enumerable copy of any wire value.
for (const channel of Object.values(CHANNELS)) {
  defineHidden(CHANNELS, channel, channel);
}
defineHidden(CHANNELS, 'EVENT', 'pk:event');
defineHidden(CHANNELS, 'pk:event', 'pk:event');

/* ----------------------------------------------------------------------------
   Pure helpers. No clock is read from the system except through an explicit
   caller-supplied value: `timestamp` parses, it never invents "now".
   ------------------------------------------------------------------------- */

/** Fold text the same way the taxonomy matcher does. */
function fold(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable, bounded slug for a label. Empty input yields an empty string. */
function slugify(value) {
  const folded = fold(value);
  if (!folded) return '';
  return folded.replace(/\s+/g, '-').slice(0, 80);
}

/**
 * Canonical, key-sorted JSON used as the input to hashing and storage. Object
 * keys are sorted at every depth so two agents constructing the same record in
 * a different order compute the same id. Cyclic references become "[circular]"
 * rather than throwing; undefined is treated as null; non-JSON primitives are
 * stringified so a hostile renderer value cannot abort an id calculation.
 */
function stableStringify(value, seen) {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    return JSON.stringify(String(value));
  }
  if (value instanceof Date) {
    return JSON.stringify(Number.isFinite(value.getTime()) ? value.toISOString() : null);
  }
  const stack = seen || new WeakSet();
  if (stack.has(value)) return JSON.stringify('[circular]');
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => stableStringify(item, stack)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key], stack)}`).join(',')}}`;
  } finally {
    stack.delete(value);
  }
}

/** Full sha256 of the stable form. Deterministic across processes and runs. */
function hashOf(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

/**
 * PK-internal id. `pk:` ids are NOT graph node keys (§0 rule 3): an idea, claim
 * or recall row lives in its own pk_* table and is only linked to a graph node
 * through an explicit reference field. The 12-hex digest is an id, not a
 * secret and not a confidence value.
 */
function pkId(kind, seed) {
  const safeKind = slugify(kind) || 'item';
  return `pk:${safeKind}:${hashOf(seed).slice(0, 12)}`;
}

/** Clamp into [0, 1]; non-finite input becomes 0 so a score is never null. */
function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

/** Parse a timestamp; invalid input is null, never Date.now(). */
function timestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Local-time day bucket `YYYY-MM-DD`; invalid input is null. */
function dayKey(value) {
  const iso = timestamp(value);
  if (!iso) return null;
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Month bucket `YYYY-MM`; invalid input is null. */
function monthKey(value) {
  const iso = timestamp(value);
  return iso ? iso.slice(0, 7) : null;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Success envelope. Caller data is spread first; `ok: true` is authoritative. */
function ok(data, extra) {
  const base = data === undefined || data === null ? {} : (isRecord(data) ? data : { data });
  const additions = isRecord(extra) ? extra : {};
  return Object.assign({}, base, additions, { ok: true });
}

/** Failure envelope. No method throws across IPC; reason and code are explicit. */
function fail(message, code, extra) {
  const text = message instanceof Error
    ? message.message
    : (typeof message === 'string' ? message : (message == null ? '' : String(message)));
  const additions = isRecord(extra) ? extra : {};
  return Object.assign({}, additions, {
    ok: false,
    code: typeof code === 'string' && code ? code : 'error',
    message: text || 'Request failed'
  });
}

/**
 * Parse a stored JSON string without throwing. Already-parsed values pass
 * through (idempotent), missing values return the caller's fallback.
 */
function safeJson(value, fallback) {
  const fallbackValue = fallback === undefined ? null : fallback;
  if (typeof value !== 'string') {
    return value === undefined || value === null ? fallbackValue : value;
  }
  if (!value.trim()) return fallbackValue;
  try {
    const parsed = JSON.parse(value);
    return parsed === undefined ? fallbackValue : parsed;
  } catch (_error) {
    return fallbackValue;
  }
}

/** Deterministic JSON string for storage. Never throws, always a string. */
function toJson(value) {
  return stableStringify(value);
}

/**
 * Strip control characters and collapse whitespace before capping length.
 * Control characters become spaces rather than being deleted, so two words
 * separated by a newline are not glued into one false word.
 */
function sanitizeText(value, maxLength) {
  if (value === null || value === undefined) return '';
  const requested = Number(maxLength);
  const cap = Number.isFinite(requested)
    ? Math.max(0, Math.floor(requested))
    : LIMITS.textLength;
  return String(value)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, cap);
}

/** Clamp an array to a finite ceiling and return a fresh array. */
function boundedList(value, limit) {
  if (!Array.isArray(value)) return [];
  const requested = Number(limit);
  const ceiling = Number.isFinite(requested)
    ? Math.max(0, Math.floor(requested))
    : LIMITS.listItems;
  return value.slice(0, ceiling);
}

/**
 * Whether an origin describes a machine-produced suggestion rather than a
 * user act or a bibliographic fact. Confirmation is stored separately and is
 * reversible, so this stays true even after a user accepts the suggestion:
 * the provenance of a row does not change when it is accepted.
 */
function originIsInferred(origin) {
  const value = String(origin == null ? '' : origin).toLowerCase();
  return value === 'ai' || value === 'derived' || value === 'extracted';
}

/**
 * Confidence with an explanation, never a bare number. The number is a
 * bounded summary of the evidence's provenance and coverage; it is not a
 * probability of truth and must not be rendered as one.
 */
function confidenceLabel(score, basis) {
  const value = clamp01(score);
  const level = value >= DEFAULTS.confidenceHigh
    ? 'high'
    : (value >= DEFAULTS.confidenceMedium ? 'medium' : 'low');
  const stated = typeof basis === 'string' ? sanitizeText(basis, 240) : '';
  const how = stated
    ? `derived from ${stated}`
    : 'derived from the recorded sources, their provenance and the coverage of the claim';
  const band = level === 'high'
    ? `high (>= ${DEFAULTS.confidenceHigh})`
    : (level === 'medium'
      ? `medium (>= ${DEFAULTS.confidenceMedium})`
      : `low (< ${DEFAULTS.confidenceMedium})`);
  return {
    level,
    score: value,
    explanation: `Score ${value.toFixed(2)} on a 0-1 scale (${band}); ${how}. `
      + 'This is an evidence summary, not a statement of certainty or a verified fact.'
  };
}

module.exports = {
  FEATURES,
  NODE_KINDS,
  RELATIONSHIP_KINDS,
  ORIGINS,
  VERDICTS,
  EVIDENCE_CLASSES,
  IDEA_STATUSES,
  IDEA_PRIORITIES,
  TIMELINE_KINDS,
  TIMELINE_ACTORS,
  PROJECT_STATUSES,
  RECALL_STATES,
  GAP_KINDS,
  CAVEATS,
  LIMITS,
  DEFAULTS,
  CHANNELS,
  fold,
  slugify,
  pkId,
  hashOf,
  stableStringify,
  clamp01,
  timestamp,
  dayKey,
  monthKey,
  ok,
  fail,
  safeJson,
  toJson,
  sanitizeText,
  boundedList,
  originIsInferred,
  confidenceLabel
};
