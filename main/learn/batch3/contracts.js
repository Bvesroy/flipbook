/* ============================================================================
   Learn Batch 3 contracts — INTERFACE LOCK.

   This file is the shared type/validation interface that EVERY FlipBook Batch 3
   agent codes against: engines, grounding, tutors, exams, roadmap, store, IPC,
   renderer and tests.

   House rule inherited from kintel/contracts and knowledge/contracts:
       A CLAIM IS NEVER STRONGER THAN ITS EVIDENCE.
   This module therefore REUSES the base vocabulary (ORIGINS, CONFIDENCE,
   CAVEATS, REVIEW_STATES, FEEDBACK_ACTIONS, CLAIM_KINDS and the coarse
   MASTERY_STATES) instead of inventing a competing one. It depends only on
   node:crypto and those two existing contract modules — no node_modules, no
   I/O, no network.

   Vocabulary split:
     * `MASTERY_STATES` is the inherited coarse kintel state
       (unexplored | partial | covered | advanced).
     * `LEARNING_STATES` is Batch 3's finer seven-state learning progression.
       `LEARNING_TO_MASTERY` documents the mapping from fine to coarse.

   Rules enforced here:
     * vocabularies owned here are frozen wire-value arrays (with
       non-enumerable UPPER_CASE aliases so both `LEVELS.includes(x)` and
       `LEVELS.ADVANCED` work; Object.values/JSON see only wire strings);
     * validators throw with field-specific messages on bad input and return
       clean, normalised values on good input;
     * normalisers return plain JSON-shaped objects and NEVER invent a source.
       Caller-supplied source references are preserved verbatim (normalised);
       every generated artifact carries origin / claimKind / caveat / sources;
     * grounding helpers (assertGrounded / isVerified / assertNoFabrication)
       are the single gate tutors, exams and formulas must pass before
       presenting anything as fact. They accept both Batch 3 sourceRef shape
       and kintel-shaped evidence.

   House style mirrors ../contracts.js: 'use strict', CommonJS, small composable
   validators, JSDoc, zero third-party dependencies.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');
// From main/learn/batch3/: ../ is main/learn/, ../../ is main/.
const kintel = require('../../kintel/contracts');
const knowledge = require('../../knowledge/contracts');

/* -------------------------------------------------------------------------- */
/* Inherited base vocabulary (aliases, never redefined)                        */
/* -------------------------------------------------------------------------- */

/** How strongly a claim may be stated (kintel map of kind -> description). */
const CLAIM_KINDS = kintel.ClaimKinds;
const ClaimKinds = kintel.ClaimKinds; // exact kintel export name, for callers
/** Wire keys of CLAIM_KINDS, frozen for oneOf(). */
const CLAIM_KIND_LIST = Object.freeze(Object.keys(CLAIM_KINDS));
/** Where a row came from — base ORIGINS plus kintel extractors. */
const ORIGINS = kintel.ORIGINS;
/** Origin-based confidence ceilings — the ONE confidence scale in this tree. */
const CONFIDENCE = kintel.CONFIDENCE;
/** Mandatory user-facing caveat strings. */
const CAVEATS = Object.freeze({
  ...kintel.CAVEATS,
  pathway: kintel.CAVEATS.base && kintel.CAVEATS.base.pathway
});
/** Review states for an extracted concept or inferred edge. */
const REVIEW_STATES = kintel.REVIEW_STATES;
/** Append-only reader feedback actions. */
const FEEDBACK_ACTIONS = kintel.FEEDBACK_ACTIONS;
/** Coarse kintel mastery: absence of a row means unexplored, never mastered. */
const MASTERY_STATES = kintel.MASTERY_STATES;

/** Shared clamp from knowledge/contracts — never a second confidence scale. */
const clamp01 = knowledge.clamp01;
/** Base vocabulary helpers reused verbatim. */
const fold = knowledge.fold;
const slugify = knowledge.slugify;

/* -------------------------------------------------------------------------- */
/* Constants owned by Batch 3                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Freeze a wire-value list and add non-enumerable UPPER_CASE aliases.
 * Aliases MUST be defined before Object.freeze (freezing blocks defineProperty).
 * @param {string[]} values
 * @returns {ReadonlyArray<string>}
 */
function enumList(values) {
  const list = values.slice();
  for (const value of list) {
    const alias = value.toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(list, alias)) {
      Object.defineProperty(list, alias, {
        value,
        enumerable: false,
        writable: false,
        configurable: false
      });
    }
  }
  return Object.freeze(list);
}

/**
 * Batch 3's finer learning progression. Distinct from the inherited coarse
 * MASTERY_STATES; see LEARNING_TO_MASTERY / toMasteryState() below.
 */
const LEARNING_STATES = enumList([
  'not_started', 'exploring', 'learning', 'practicing', 'needs_revision', 'proficient', 'mastered'
]);
const LEVELS = enumList(['beginner', 'intermediate', 'advanced', 'professional', 'research', 'custom']);
const QUESTION_TYPES = enumList([
  'flashcard', 'short_answer', 'long_answer', 'conceptual', 'mathematical', 'formula_recall',
  'definition_recall', 'compare_contrast', 'application', 'multiple_choice', 'numerical',
  'true_false', 'match', 'derivation', 'diagram', 'case_based'
]);
const DIFFICULTIES = enumList(['easy', 'medium', 'hard']);
const TUTOR_MODES = enumList(['socratic', 'instructor', 'examiner']);
const REVIEW_OUTCOMES = enumList(['again', 'hard', 'good', 'easy']);
const SCHEDULER_KINDS = enumList(['fsrs', 'sm2', 'fixed']);
const SOURCE_KINDS = enumList(['book', 'chapter', 'page', 'passage', 'graph_node', 'note']);
const VERIFICATION = enumList(['verified', 'unverifiable', 'failed']);
const COURSE_STATUSES = enumList(['draft', 'generating', 'ready', 'needs_review']);
const VISUALIZATION_KINDS = enumList(['threejs', 'plotly', 'observable', 'd3', 'desmos', 'svg']);
const ROADMAP_NODE_TYPES = enumList(['subject', 'module', 'concept', 'milestone', 'assessment', 'reading']);
const TUTOR_ROLES = enumList(['user', 'tutor']);

/**
 * Fine -> coarse mapping. Reading time is never understanding: the coarse state
 * only claims coverage when there is evidence of practice or mastery.
 */
const LEARNING_TO_MASTERY = Object.freeze({
  not_started: 'unexplored',
  exploring: 'unexplored',
  learning: 'partial',
  practicing: 'covered',
  needs_revision: 'partial',
  proficient: 'covered',
  mastered: 'advanced'
});

/**
 * Logical name -> physical learn3_* table name. The schema agent creates these
 * tables; every other agent addresses them through SCHEMA_KEYS.
 */
const SCHEMA_KEYS = Object.freeze({
  courses: 'learn3_courses',
  modules: 'learn3_modules',
  chapters: 'learn3_chapters',
  concepts: 'learn3_concepts',
  concept_prereqs: 'learn3_concept_prereqs',
  concept_sources: 'learn3_concept_sources',
  assessments: 'learn3_assessments',
  attempts: 'learn3_attempts',
  mastery: 'learn3_mastery',
  cards: 'learn3_cards',
  reviews: 'learn3_reviews',
  questions: 'learn3_questions',
  decks: 'learn3_decks',
  exams: 'learn3_exams',
  exam_questions: 'learn3_exam_questions',
  formulas: 'learn3_formulas',
  visualizations: 'learn3_visualizations',
  roadmap_nodes: 'learn3_roadmap_nodes',
  roadmap_edges: 'learn3_roadmap_edges',
  events: 'learn3_events',
  settings: 'learn3_settings',
  meta: 'learn3_meta'
});

/* -------------------------------------------------------------------------- */
/* Validators                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Trim a string field. Absent values return null unless required.
 * @param {*} value
 * @param {{max?:number, required?:boolean, field?:string}} [opts]
 * @returns {string|null}
 */
function text(value, { max = 500, required = false, field = 'value' } = {}) {
  if (value == null) {
    if (required) throw new Error(`${field} is required`);
    return null;
  }
  const s = String(value).trim();
  if (!s) {
    if (required) throw new Error(`${field} is required`);
    return null;
  }
  if (s.length > max) throw new Error(`${field} is too long (max ${max})`);
  return s;
}

/**
 * Positive integer database id.
 * @param {*} value
 * @param {string} [field]
 * @returns {number}
 */
function id(value, field = 'id') {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${field} must be a positive integer`);
  return Math.trunc(n);
}

/**
 * Optional positive integer id. Absent/empty -> null.
 * @param {*} value
 * @param {string} [field]
 * @returns {number|null}
 */
function optionalId(value, field = 'id') {
  if (value == null || value === '') return null;
  return id(value, field);
}

/**
 * Coerce common wire forms to a strict boolean.
 * @param {*} value
 * @returns {boolean}
 */
function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/**
 * Finite number inside the inclusive range [min, max]. Absent -> fallback;
 * out-of-range or non-numeric values throw with the field name.
 * @param {*} value
 * @param {number} min
 * @param {number} max
 * @param {string} [field]
 * @param {*} [fallback]
 * @returns {*}
 */
function numberIn(value, min, max, field = 'value', fallback = null) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new Error(`${field} range must satisfy min <= max`);
  }
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${field} must be a finite number`);
  if (n < min || n > max) throw new Error(`${field} must be between ${min} and ${max}`);
  return n;
}

/**
 * Non-negative integer ordering position. Non-finite input falls back.
 * @param {*} value
 * @param {number} [fallback]
 * @returns {number}
 */
function position(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

/**
 * Enum membership. Absent -> fallback; unknown value throws.
 * @param {*} value
 * @param {ReadonlyArray<string>} allowed
 * @param {string} field
 * @param {{fallback?:*}} [opts]
 * @returns {*}
 */
function oneOf(value, allowed, field, { fallback = null } = {}) {
  if (value == null || value === '') return fallback;
  const s = String(value);
  if (!allowed.includes(s)) throw new Error(`${field} must be one of ${allowed.join(', ')}`);
  return s;
}

/**
 * Normalise a Date, epoch millisecond count or ISO string to an ISO string.
 * Absent -> fallback; malformed input throws.
 * @param {*} value
 * @param {string} [field]
 * @param {*} [fallback]
 * @returns {string|null}
 */
function timestamp(value, field = 'timestamp', fallback = null) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) {
    throw new Error(`${field} must be a Date, an epoch milliseconds number or an ISO string`);
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return date.toISOString();
}

/**
 * Confidence on the SHARED 0..1 scale. Absent -> 0 (never a fabricated
 * confidence). Out-of-range values are clamped by knowledge/contracts.clamp01
 * so this module cannot define a competing scale. Non-numeric input throws.
 * @param {*} value
 * @returns {number}
 */
function confidence(value) {
  if (value == null || value === '') return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('confidence must be a finite number between 0 and 1');
  }
  return clamp01(value);
}

/**
 * Claim strength validator using the inherited kintel vocabulary.
 * Absent -> 'unverified' (a claim is never stronger than its evidence).
 * @param {*} value
 * @param {string} [field]
 * @returns {string}
 */
function claimKind(value, field = 'claimKind') {
  return oneOf(value, CLAIM_KIND_LIST, field, { fallback: 'unverified' });
}

/**
 * Caveat normaliser. Every claim ships the user-visible caveat verbatim;
 * absent caveats fall back to the inherited concept caveat rather than being
 * silently dropped.
 * @param {*} value
 * @param {string} [field]
 * @returns {string}
 */
function caveat(value, field = 'caveat') {
  if (value == null || value === '') return CAVEATS.concept;
  return text(value, { max: 2000, required: true, field });
}

/**
 * Fine learning state -> coarse kintel mastery state.
 * @param {*} value
 * @returns {string|null}
 */
function toMasteryState(value) {
  const state = oneOf(value, LEARNING_STATES, 'learningState', { fallback: null });
  return state ? LEARNING_TO_MASTERY[state] : null;
}

/**
 * Canonical UUID. Valid input is returned lower-case; anything else throws.
 * @param {*} value
 * @param {string} [field]
 * @returns {string}
 */
function uuid(value, field = 'uuid') {
  if (value == null) throw new Error(`${field} is required`);
  const s = String(value).trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)) {
    throw new Error(`${field} must be a UUID`);
  }
  return s;
}

/**
 * Array of unique, lower-cased, trimmed tags. Accepts an array or a
 * comma-separated string. Absent -> [].
 * @param {*} input
 * @param {string} [field]
 * @returns {string[]}
 */
function tags(input, field = 'tags') {
  if (input == null || input === '') return [];
  let list;
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') list = input.split(',');
  else throw new Error(`${field} must be an array of strings or a comma-separated string`);
  if (list.length > 32) throw new Error(`${field} has too many entries (max 32)`);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    if (typeof list[i] !== 'string') throw new Error(`${field}[${i}] must be a string`);
    const tag = list[i].trim().toLowerCase().replace(/^#/, '');
    if (!tag) continue;
    if (tag.length > 60) throw new Error(`${field}[${i}] is too long (max 60)`);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Structural test for kintel-shaped evidence (no mutation, no repair). */
function isKintelEvidenceShape(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false;
  if (typeof ref.origin !== 'string' || !ORIGINS.includes(ref.origin)) return false;
  if (ref.confidence != null &&
      (typeof ref.confidence !== 'number' || !Number.isFinite(ref.confidence) ||
       ref.confidence < 0 || ref.confidence > 1)) return false;
  if (ref.caveat != null && typeof ref.caveat !== 'string') return false;
  if (ref.evidenceJson != null && typeof ref.evidenceJson !== 'string' &&
      typeof ref.evidenceJson !== 'object') return false;
  const hasBook = ref.bookId != null && Number.isFinite(Number(ref.bookId)) && Number(ref.bookId) > 0;
  const hasJson = typeof ref.evidenceJson === 'string' && ref.evidenceJson.trim().length > 0 ||
    (ref.evidenceJson && typeof ref.evidenceJson === 'object' && Object.keys(ref.evidenceJson).length > 0);
  const hasQuote = typeof ref.quote === 'string' && ref.quote.trim().length > 0;
  return hasBook || hasJson || hasQuote;
}

/**
 * A single grounding reference. NEVER invents an id: it requires either a
 * caller-supplied real bookId (positive integer) or an explicit graph/note id,
 * or kintel-shaped evidence with an origin and an evidence anchor.
 * For kind 'graph_node'/'note' the explicit id is carried in `passageId` and
 * `kind` records how to interpret it.
 *
 * @param {*} input
 * @returns {object}
 */
function sourceRef(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('sourceRef must be an object with a real bookId or an explicit graph/note id');
  }

  // Kintel-shaped evidence is accepted and its metadata preserved verbatim;
  // the canonical Batch 3 fields are still always present.
  if (isKintelEvidenceShape(input)) {
    const hasBook = input.bookId != null && input.bookId !== '';
    let page = null;
    if (input.page != null && input.page !== '') {
      const n = Number(input.page);
      if (!Number.isFinite(n) || n < 0) throw new Error('sourceRef.page must be a non-negative integer');
      page = Math.trunc(n);
    }
    const out = {
      bookId: hasBook ? id(input.bookId, 'sourceRef.bookId') : null,
      chapter: text(input.chapter, { max: 200, field: 'sourceRef.chapter' }),
      page,
      passageId: text(input.passageId || input.nodeId || input.noteId, { max: 200, field: 'sourceRef.passageId' }),
      quote: text(input.quote, { max: 2000, field: 'sourceRef.quote' }),
      kind: oneOf(input.kind, SOURCE_KINDS, 'sourceRef.kind', {
        fallback: page != null ? 'page' : input.chapter != null ? 'chapter' :
          input.passageId != null || input.nodeId != null || input.noteId != null ? 'passage' : 'book'
      }),
      origin: oneOf(input.origin, ORIGINS, 'sourceRef.origin', { fallback: 'derived' }),
      confidence: confidence(input.confidence),
      caveat: caveat(input.caveat)
    };
    if (input.evidenceJson != null) out.evidenceJson = input.evidenceJson;
    return out;
  }

  const explicitId =
    text(input.graphNodeId, { max: 200, field: 'sourceRef.graphNodeId' }) ||
    text(input.nodeId, { max: 200, field: 'sourceRef.nodeId' }) ||
    text(input.noteId, { max: 200, field: 'sourceRef.noteId' }) ||
    text(input.passageId, { max: 200, field: 'sourceRef.passageId' }) ||
    null;

  const hasBook = input.bookId != null && input.bookId !== '';
  if (!hasBook && !explicitId) {
    throw new Error(
      'sourceRef requires a real bookId or an explicit graph/note id; refusing to invent a source'
    );
  }

  const bookId = hasBook ? id(input.bookId, 'sourceRef.bookId') : null;

  let page = null;
  if (input.page != null && input.page !== '') {
    const n = Number(input.page);
    if (!Number.isFinite(n) || n < 0) throw new Error('sourceRef.page must be a non-negative integer');
    page = Math.trunc(n);
  }

  let kind = oneOf(input.kind, SOURCE_KINDS, 'sourceRef.kind', { fallback: null });
  if (!kind) {
    if (input.graphNodeId != null || input.nodeId != null) kind = 'graph_node';
    else if (input.noteId != null) kind = 'note';
    else if (input.passageId != null) kind = 'passage';
    else if (page != null) kind = 'page';
    else if (input.chapter != null) kind = 'chapter';
    else kind = 'book';
  }

  const passageId =
    (kind === 'graph_node' || kind === 'note') ? explicitId
      : text(input.passageId, { max: 200, field: 'sourceRef.passageId' });

  return {
    bookId,
    chapter: text(input.chapter, { max: 200, field: 'sourceRef.chapter' }),
    page,
    passageId,
    quote: text(input.quote, { max: 2000, field: 'sourceRef.quote' }),
    kind
  };
}

/**
 * Normalise a list of grounding references, with indexed error paths.
 * Accepts Batch 3 sourceRefs and kintel-shaped evidence alike.
 * @param {*} input
 * @returns {object[]}
 */
function sourceList(input) {
  if (input == null || input === '') return [];
  if (!Array.isArray(input)) throw new Error('sources must be an array of source references');
  const out = [];
  for (let i = 0; i < input.length; i += 1) {
    try {
      out.push(sourceRef(input[i]));
    } catch (err) {
      throw new Error(`sources[${i}]: ${err.message}`);
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Internal composition helpers                                               */
/* -------------------------------------------------------------------------- */

/** Array of text items (or a comma-separated string), deduplicated. */
function textList(input, field, { max = 64, maxItem = 500 } = {}) {
  if (input == null || input === '') return [];
  let list;
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') list = input.split(',');
  else throw new Error(`${field} must be an array of strings`);
  if (list.length > max) throw new Error(`${field} has too many entries (max ${max})`);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const value = text(list[i], { max: maxItem, field: `${field}[${i}]` });
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

/** Caller id preserved as text; generated prefixed id when absent. */
function entityId(value, prefix, field = 'id') {
  if (value == null || value === '') return makeId(prefix);
  return text(value, { max: 160, required: true, field });
}

/** Optional string foreign key; never synthesised. */
function refId(value, field) {
  if (value == null || value === '') return null;
  return text(value, { max: 160, required: true, field });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Random id with a deterministic, short prefix, e.g. `course_<uuid>`.
 * @param {string} prefix
 * @returns {string}
 */
function makeId(prefix) {
  const p = text(prefix, { max: 30, required: true, field: 'makeId prefix' });
  if (!/^[a-z][a-z0-9_-]*$/i.test(p)) {
    throw new Error('makeId prefix must be a short slug (letters, digits, - or _)');
  }
  return `${p}_${crypto.randomUUID()}`;
}

/**
 * ISO timestamp for `now` (Date / epoch ms / ISO string), defaulting to wall clock.
 * @param {*} [now]
 * @returns {string}
 */
function nowIso(now) {
  if (now == null) return new Date().toISOString();
  return timestamp(now, 'now');
}

/**
 * Clamp a finite number into [min, max]. Non-finite input -> min.
 * @param {*} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new Error('clamp requires finite bounds with min <= max');
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/**
 * Arithmetic mean of a finite-number array. Empty -> 0.
 * @param {number[]} values
 * @returns {number}
 */
function mean(values) {
  if (!Array.isArray(values)) throw new Error('mean expects an array of finite numbers');
  if (values.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (typeof values[i] !== 'number' || !Number.isFinite(values[i])) {
      throw new Error(`mean[${i}] must be a finite number`);
    }
    total += values[i];
  }
  return total / values.length;
}

/**
 * Median of a finite-number array. Empty -> 0.
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  if (!Array.isArray(values)) throw new Error('median expects an array of finite numbers');
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    if (typeof sorted[i] !== 'number' || !Number.isFinite(sorted[i])) {
      throw new Error(`median[${i}] must be a finite number`);
    }
  }
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * SHA-256 hex digest of the UTF-8 text.
 * @param {*} value
 * @returns {string}
 */
function sha256(value) {
  const s = typeof value === 'string' ? value : String(value == null ? '' : value);
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

/**
 * Deterministic JSON serialisation: object keys sorted, arrays kept in order,
 * undefined omitted, circular structures rejected.
 * @param {*} value
 * @param {WeakSet<object>} [seen]
 * @returns {string}
 */
function canonicalJson(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (seen.has(value)) throw new Error('canonicalJson cannot serialise circular structures');
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`;
  } else {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    out = `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`)
      .join(',')}}`;
  }
  seen.delete(value);
  return out;
}

/**
 * Short stable identity key (32 hex chars) for any JSON-shaped value.
 * @param {*} value
 * @returns {string}
 */
function stableKey(value) {
  return sha256(canonicalJson(value)).slice(0, 32);
}

/** Structural test for a Batch 3 sourceRef-shaped object (no mutation). */
function isSourceRefShape(ref) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false;
  const hasBook = ref.bookId != null && Number.isFinite(Number(ref.bookId)) && Number(ref.bookId) > 0;
  const explicit =
    (typeof ref.passageId === 'string' && ref.passageId.trim().length > 0) ||
    (typeof ref.graphNodeId === 'string' && ref.graphNodeId.trim().length > 0) ||
    (typeof ref.nodeId === 'string' && ref.nodeId.trim().length > 0) ||
    (typeof ref.noteId === 'string' && ref.noteId.trim().length > 0);
  if (!hasBook && !explicit) return false;
  if (ref.kind != null && !SOURCE_KINDS.includes(String(ref.kind))) return false;
  return true;
}

/**
 * Throw unless `artifact.sources` is a non-empty array of grounded references.
 * Accepts Batch 3 sourceRef shape AND kintel-shaped evidence, either in
 * `sources` or (kintel claim envelope) in `evidence`. Returns the artifact for
 * chaining.
 * @param {*} artifact
 * @returns {*}
 */
function assertGrounded(artifact) {
  if (!artifact || typeof artifact !== 'object') {
    throw new Error('assertGrounded expects an artifact object');
  }
  let refs = artifact.sources;
  if ((!Array.isArray(refs) || refs.length === 0) &&
      Array.isArray(artifact.evidence) && artifact.evidence.length > 0) {
    refs = artifact.evidence; // kintel claim envelope
  }
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new Error('artifact is ungrounded: sources must be a non-empty array of source references');
  }
  for (let i = 0; i < refs.length; i += 1) {
    if (!isSourceRefShape(refs[i]) && !isKintelEvidenceShape(refs[i])) {
      throw new Error(`artifact.sources[${i}] is not a valid source reference`);
    }
  }
  return artifact;
}

/**
 * True only when the artifact is explicitly marked verified. Accepts the
 * inherited kintel review vocabulary (`reviewState === 'confirmed'`) as well
 * as Batch 3's verification marker and boolean.
 * @param {*} artifact
 * @returns {boolean}
 */
function isVerified(artifact) {
  if (!artifact || typeof artifact !== 'object') return false;
  return artifact.verification === 'verified' ||
    artifact.verified === true ||
    artifact.reviewState === 'confirmed';
}

/**
 * Guard for tutors, exams and formulas: the artifact must be grounded, must be
 * verified, and its confidence (when present) must be on the shared [0,1] scale.
 * Returns the artifact for chaining.
 * @param {*} artifact
 * @returns {*}
 */
function assertNoFabrication(artifact) {
  assertGrounded(artifact);
  if (!isVerified(artifact)) {
    throw new Error('artifact is not verified: refusing to present unverifiable or failed content as fact');
  }
  if (artifact.confidence != null &&
      (typeof artifact.confidence !== 'number' || !Number.isFinite(artifact.confidence) ||
       artifact.confidence < 0 || artifact.confidence > 1)) {
    throw new Error('artifact.confidence must be a finite number between 0 and 1');
  }
  return artifact;
}

/* -------------------------------------------------------------------------- */
/* Normalisers                                                                */
/* -------------------------------------------------------------------------- */

/** Common evidence envelope shared by every normalised Batch 3 artifact. */
function evidenceEnvelope(input) {
  return {
    origin: oneOf(input.origin, ORIGINS, 'origin', { fallback: 'derived' }),
    claimKind: claimKind(input.claimKind),
    caveat: caveat(input.caveat),
    sources: sourceList(input.sources)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeCourse(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'course', 'course.id'),
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    description: text(input.description, { max: 2000, field: 'description' }),
    level: oneOf(input.level, LEVELS, 'level', { fallback: 'custom' }),
    status: oneOf(input.status, COURSE_STATUSES, 'status', { fallback: 'draft' }),
    moduleIds: textList(input.moduleIds, 'moduleIds', { max: 500, maxItem: 160 }),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeModule(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'module', 'module.id'),
    courseId: refId(input.courseId, 'courseId'),
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    summary: text(input.summary, { max: 2000, field: 'summary' }),
    level: oneOf(input.level, LEVELS, 'level', { fallback: 'custom' }),
    position: position(input.position, 0),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeChapter(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'chapter', 'chapter.id'),
    moduleId: refId(input.moduleId, 'moduleId'),
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    summary: text(input.summary, { max: 2000, field: 'summary' }),
    position: position(input.position, 0),
    pageStart: optionalId(input.pageStart, 'pageStart'),
    pageEnd: optionalId(input.pageEnd, 'pageEnd'),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeConcept(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  const learningState = oneOf(input.learningState, LEARNING_STATES, 'learningState', { fallback: 'not_started' });
  return {
    id: entityId(input.id, 'concept', 'concept.id'),
    moduleId: refId(input.moduleId, 'moduleId'),
    chapterId: refId(input.chapterId, 'chapterId'),
    name: text(input.name, { max: 200, required: true, field: 'name' }),
    definition: text(input.definition, { max: 4000, field: 'definition' }),
    level: oneOf(input.level, LEVELS, 'level', { fallback: 'custom' }),
    // Fine seven-state progression; coarse view derived unless explicitly given.
    learningState,
    masteryState: oneOf(
      input.masteryState, MASTERY_STATES, 'masteryState',
      { fallback: LEARNING_TO_MASTERY[learningState] }
    ),
    confidence: confidence(input.confidence),
    tags: tags(input.tags),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeQuestion(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  const type = oneOf(input.type, QUESTION_TYPES, 'type', { fallback: 'flashcard' });
  const options = textList(input.options, 'options', { max: 26, maxItem: 500 });
  let correctIndex = null;
  if (input.correctIndex != null && input.correctIndex !== '') {
    const max = options.length > 0 ? options.length - 1 : 0;
    correctIndex = Math.trunc(numberIn(input.correctIndex, 0, max, 'correctIndex', null));
  }
  return {
    id: entityId(input.id, 'question', 'question.id'),
    conceptId: refId(input.conceptId, 'conceptId'),
    type,
    prompt: text(input.prompt, { max: 4000, required: true, field: 'prompt' }),
    answer: text(input.answer, { max: 4000, field: 'answer' }),
    explanation: text(input.explanation, { max: 4000, field: 'explanation' }),
    difficulty: oneOf(input.difficulty, DIFFICULTIES, 'difficulty', { fallback: 'medium' }),
    options,
    correctIndex,
    points: numberIn(input.points, 0, 1000, 'points', 1),
    verification: oneOf(input.verification, VERIFICATION, 'verification', { fallback: 'unverifiable' }),
    confidence: confidence(input.confidence),
    tags: tags(input.tags),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeAssessmentRecord(input = {}) {
  const verified = bool(input.verified);
  return {
    id: entityId(input.id, 'assessment', 'assessment.id'),
    questionId: refId(input.questionId, 'questionId'),
    conceptId: refId(input.conceptId, 'conceptId'),
    response: text(input.response, { max: 8000, field: 'response' }),
    feedback: text(input.feedback, { max: 4000, field: 'feedback' }),
    correct: bool(input.correct),
    score: numberIn(input.score, 0, 1, 'score', 0),
    verified,
    verification: oneOf(
      input.verification, VERIFICATION, 'verification',
      { fallback: verified ? 'verified' : 'unverifiable' }
    ),
    confidence: confidence(input.confidence),
    reviewState: oneOf(input.reviewState, REVIEW_STATES, 'reviewState', { fallback: 'unverified' }),
    ...evidenceEnvelope(input),
    gradedAt: timestamp(input.gradedAt, 'gradedAt', nowIso())
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeMasteryRecord(input = {}) {
  const updatedAt = timestamp(input.updatedAt, 'updatedAt', nowIso());
  const learningState = oneOf(input.learningState, LEARNING_STATES, 'learningState', { fallback: 'not_started' });
  return {
    id: entityId(input.id, 'mastery', 'mastery.id'),
    conceptId: refId(input.conceptId, 'conceptId'),
    learningState,
    state: learningState, // alias for engines using the shorter field name
    masteryState: LEARNING_TO_MASTERY[learningState],
    confidence: confidence(input.confidence),
    exposureCount: Math.trunc(numberIn(input.exposureCount, 0, 1e9, 'exposureCount', 0)),
    schedulerKind: oneOf(input.schedulerKind, SCHEDULER_KINDS, 'schedulerKind', { fallback: 'fsrs' }),
    ease: numberIn(input.ease, 0, 10, 'ease', 2.5),
    intervalDays: numberIn(input.intervalDays, 0, 36500, 'intervalDays', 0),
    lastReviewedAt: timestamp(input.lastReviewedAt, 'lastReviewedAt', null),
    nextReviewAt: timestamp(input.nextReviewAt, 'nextReviewAt', null),
    ...evidenceEnvelope(input),
    updatedAt
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeReview(input = {}) {
  const reviewedAt = timestamp(input.reviewedAt, 'reviewedAt', nowIso());
  return {
    id: entityId(input.id, 'review', 'review.id'),
    cardId: refId(input.cardId, 'cardId'),
    conceptId: refId(input.conceptId, 'conceptId'),
    outcome: oneOf(input.outcome, REVIEW_OUTCOMES, 'outcome', { fallback: 'good' }),
    schedulerKind: oneOf(input.schedulerKind, SCHEDULER_KINDS, 'schedulerKind', { fallback: 'fsrs' }),
    ease: numberIn(input.ease, 0, 10, 'ease', 2.5),
    intervalDays: numberIn(input.intervalDays, 0, 36500, 'intervalDays', 0),
    elapsedMs: numberIn(input.elapsedMs, 0, 2.147e9, 'elapsedMs', 0),
    reviewedAt,
    nextReviewAt: timestamp(input.nextReviewAt, 'nextReviewAt', null),
    ...evidenceEnvelope(input)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeExam(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'exam', 'exam.id'),
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    description: text(input.description, { max: 2000, field: 'description' }),
    courseId: refId(input.courseId, 'courseId'),
    mode: oneOf(input.mode, TUTOR_MODES, 'mode', { fallback: 'examiner' }),
    questionIds: textList(input.questionIds, 'questionIds', { max: 500, maxItem: 160 }),
    durationMinutes: numberIn(input.durationMinutes, 0, 10080, 'durationMinutes', 0),
    passingScore: numberIn(input.passingScore, 0, 1, 'passingScore', 0.7),
    verification: oneOf(input.verification, VERIFICATION, 'verification', { fallback: 'unverifiable' }),
    confidence: confidence(input.confidence),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeFormula(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'formula', 'formula.id'),
    conceptId: refId(input.conceptId, 'conceptId'),
    title: text(input.title, { max: 200, field: 'title' }),
    latex: text(input.latex, { max: 4000, required: true, field: 'latex' }),
    notation: text(input.notation, { max: 2000, field: 'notation' }),
    variables: textList(input.variables, 'variables', { max: 64, maxItem: 200 }),
    conditions: text(input.conditions, { max: 2000, field: 'conditions' }),
    derivation: text(input.derivation, { max: 8000, field: 'derivation' }),
    verification: oneOf(input.verification, VERIFICATION, 'verification', { fallback: 'unverifiable' }),
    confidence: confidence(input.confidence),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeRoadmapNode(input = {}) {
  const createdAt = timestamp(input.createdAt, 'createdAt', nowIso());
  return {
    id: entityId(input.id, 'roadmap', 'roadmapNode.id'),
    type: oneOf(input.type, ROADMAP_NODE_TYPES, 'type', { fallback: 'concept' }),
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    summary: text(input.summary, { max: 2000, field: 'summary' }),
    parentId: refId(input.parentId, 'parentId'),
    positionX: numberIn(input.positionX, -1e6, 1e6, 'positionX', 0),
    positionY: numberIn(input.positionY, -1e6, 1e6, 'positionY', 0),
    locked: bool(input.locked),
    ...evidenceEnvelope(input),
    createdAt,
    updatedAt: timestamp(input.updatedAt, 'updatedAt', createdAt)
  };
}

/**
 * @param {*} [input]
 * @returns {object}
 */
function normalizeTutorMessage(input = {}) {
  return {
    id: entityId(input.id, 'tutor', 'tutorMessage.id'),
    role: oneOf(input.role, TUTOR_ROLES, 'role', { fallback: 'user' }),
    mode: oneOf(input.mode, TUTOR_MODES, 'mode', { fallback: 'socratic' }),
    content: text(input.content, { max: 8000, required: true, field: 'content' }),
    verification: oneOf(input.verification, VERIFICATION, 'verification', { fallback: 'unverifiable' }),
    confidence: confidence(input.confidence),
    ...evidenceEnvelope(input),
    createdAt: timestamp(input.createdAt, 'createdAt', nowIso())
  };
}

module.exports = {
  // Inherited base vocabulary (aliases from kintel / knowledge)
  CLAIM_KINDS,
  ClaimKinds,
  CLAIM_KIND_LIST,
  ORIGINS,
  CONFIDENCE,
  CAVEATS,
  REVIEW_STATES,
  FEEDBACK_ACTIONS,
  MASTERY_STATES,
  clamp01,
  fold,
  slugify,

  // Batch 3 constants
  LEARNING_STATES,
  LEARNING_TO_MASTERY,
  LEVELS,
  QUESTION_TYPES,
  DIFFICULTIES,
  TUTOR_MODES,
  REVIEW_OUTCOMES,
  SCHEDULER_KINDS,
  SOURCE_KINDS,
  VERIFICATION,
  COURSE_STATUSES,
  VISUALIZATION_KINDS,
  ROADMAP_NODE_TYPES,
  TUTOR_ROLES,
  SCHEMA_KEYS,

  // Validators
  text,
  id,
  optionalId,
  bool,
  numberIn,
  position,
  oneOf,
  timestamp,
  confidence,
  claimKind,
  caveat,
  toMasteryState,
  uuid,
  tags,
  sourceRef,
  sourceList,

  // Normalisers
  normalizeCourse,
  normalizeModule,
  normalizeChapter,
  normalizeConcept,
  normalizeQuestion,
  normalizeAssessmentRecord,
  normalizeMasteryRecord,
  normalizeReview,
  normalizeExam,
  normalizeFormula,
  normalizeRoadmapNode,
  normalizeTutorMessage,

  // Helpers
  makeId,
  nowIso,
  clamp,
  mean,
  median,
  sha256,
  canonicalJson,
  stableKey,
  assertGrounded,
  isVerified,
  assertNoFabrication
};
