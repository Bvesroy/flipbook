/* ============================================================================
   Knowledge Evolution: the shared vocabulary and the limits of every claim.

   Three rules are encoded as constants here rather than left to each module:

   1. A fact and an inference are different rows. `cites` is a bibliographic
      fact; `co-mentioned` is a count of co-occurrence; `prerequisite` comes
      from the curated curriculum map. No consumer may render them the same way.

   2. Interest is earned by engagement, not by opening. An open is worth almost
      nothing on its own; sustained reading, revisits, notes and highlights are
      what move a weight. This is why the activity weights are not uniform.

   3. Absence is not evidence. Every gap and recommendation payload carries a
      caveat string that the UI is expected to display verbatim, and it is
      shipped with the data so it cannot drift from the engine.

   Nothing in this file reaches the network. Bounds exist so a large library
   cannot turn one interactive request into an unbounded scan.
   ========================================================================== */

/** Node kinds. `book` is an owned document; `paper` is catalogue-only. */
const NODE_KINDS = [
  'book',
  'paper',
  'concept',
  'subject',
  'author',
  'collection',
  'note',
  'highlight'
];

/**
 * Edge kinds.
 *
 * `directed` decides whether the graph stores one row or two. `fact` decides
 * whether the UI may state it without a qualifier.
 */
const EDGE_KINDS = [
  { id: 'mentions', directed: true, fact: false, label: 'mentions' },
  { id: 'authored-by', directed: true, fact: true, label: 'authored by' },
  { id: 'member-of', directed: true, fact: true, label: 'in collection' },
  { id: 'cites', directed: true, fact: true, label: 'cites' },
  { id: 'cited-by', directed: true, fact: true, label: 'cited by' },
  { id: 'related', directed: false, fact: false, label: 'related' },
  { id: 'annotated-with', directed: true, fact: true, label: 'annotated with' },
  { id: 'about-subject', directed: true, fact: false, label: 'about' },
  { id: 'prerequisite', directed: true, fact: true, label: 'prerequisite of' },
  { id: 'co-mentioned', directed: false, fact: false, label: 'co-occurs with' }
];

const EDGE_KIND_IDS = EDGE_KINDS.map((entry) => entry.id);
const FACT_EDGE_KINDS = new Set(EDGE_KINDS.filter((entry) => entry.fact).map((entry) => entry.id));

/**
 * Where a row came from. `taxonomy` is the only origin allowed to assert a
 * prerequisite; `derived` marks a statistic this module computed itself.
 */
const ORIGINS = [
  'library',
  'catalogue',
  'metadata',
  'extracted',
  'user',
  'citation',
  'ai',
  'reading',
  'taxonomy',
  'derived'
];

/** Confidence assigned to an edge when the source did not provide one. */
const ORIGIN_CONFIDENCE = {
  user: 1,
  taxonomy: 1,
  citation: 0.95,
  library: 0.9,
  catalogue: 0.9,
  metadata: 0.8,
  extracted: 0.7,
  ai: 0.6,
  reading: 0.75,
  derived: 0.5
};

/**
 * Activity weights.
 *
 * The numbers encode one judgement: a page that was read is worth more than a
 * book that was opened, and a note is worth more than a visit because the reader
 * chose to write something. Opening a document appears only so a document that
 * has been opened once is not *identical* to one never opened; it is deliberately
 * the smallest term.
 */
const ACTIVITY_WEIGHTS = {
  open: 0.2,
  pageVisit: 0.6,
  distinctPage: 1.0,
  revisit: 1.5,
  minute: 0.12,
  annotation: 3,
  note: 4,
  highlight: 2.5,
  bookmark: 1.5,
  queueSave: 1.0,
  completed: 5
};

/** Caps so one 900-page book cannot dominate the whole map. */
const ACTIVITY_CAPS = {
  pageVisits: 120,
  distinctPages: 200,
  revisits: 40,
  minutes: 900,
  annotations: 80,
  notes: 60,
  highlights: 120,
  bookmarks: 40
};

/** The string every gap report must display. */
const GAP_CAVEAT = 'These observations describe the documents collected in this library, not the state of any field. '
  + 'A subject with no documents here is a gap in this collection; it is not evidence that you lack the knowledge '
  + 'or that the literature is missing.';

/** The string every recommendation list must display. */
const RECOMMENDATION_CAVEAT = 'Recommendations are ranked by lexical and metadata overlap with your library, not by a '
  + 'scientific measure of importance. Every entry names the source that supplied it and the fields that were verified.';

/** The string the research identity panel must display. */
const IDENTITY_CAVEAT = 'This profile describes activity recorded on this machine. It is a description of your reading, '
  + 'not an assessment of your expertise, and you can correct or clear any part of it.';

/** The string a pathway must display. */
const PATHWAY_CAVEAT = 'The order comes from a curated prerequisite map, not from your documents. Steps marked "missing" '
  + 'mean no matching document is in this library yet; they do not mean the subject is unknown to you.';

/** Hard limits for one request. */
const LIMITS = {
  documents: 20000,
  nodes: 40000,
  edges: 120000,
  notes: 5000,
  highlights: 5000,
  clusterMembers: 500,
  pathwaySteps: 24,
  recommendations: 40,
  gapCandidates: 40,
  timelinePoints: 240,
  snapshotKeep: 400
};

/** Default number of monthly buckets the timeline exposes. */
const DEFAULT_TIMELINE_MONTHS = 36;

/** A snapshot is written when the graph hash changes, at most once per day. */
const SNAPSHOT_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Concept slugs shorter than this are ignored as noise. */
const MIN_CONCEPT_LENGTH = 3;

/** Evidence fields that count as a real signal, strongest first. */
const EVIDENCE_FIELDS = ['title', 'abstract', 'keywords', 'subjects', 'tags', 'category', 'filename'];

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

/** A stable slug for a concept or author label. */
function slugify(value) {
  const folded = fold(value);
  if (!folded) return '';
  return folded.replace(/\s+/g, '-').slice(0, 80);
}

/** Canonical node id. The scheme is shared with the Feature 02 graph. */
function nodeId(kind, ref) {
  return `${kind}:${String(ref)}`;
}

/** Split a node id; returns `null` for a malformed id. */
function parseNodeId(id) {
  const text = String(id || '');
  const at = text.indexOf(':');
  if (at <= 0) return null;
  return { kind: text.slice(0, at), ref: text.slice(at + 1) };
}

/** Canonical, stable JSON for hashing: object keys sorted at every depth. */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

const crypto = require('node:crypto');

/** sha256 of the stable form, used as a graph id. */
function hashOf(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** Clamp into [0, 1]; NaN becomes 0 so a weight never becomes null. */
function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

/** Parse a timestamp; invalid input is `null`, never `Date.now()`. */
function timestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Day bucket `YYYY-MM-DD` in local time. */
function dayKey(value) {
  const iso = timestamp(value);
  if (!iso) return null;
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Month bucket `YYYY-MM`. */
function monthKey(value) {
  const iso = timestamp(value);
  return iso ? iso.slice(0, 7) : null;
}

/** All month keys between two buckets, inclusive. */
function monthsBetween(fromMonth, toMonth) {
  const parse = (key) => {
    const match = /^(\d{4})-(\d{2})$/.exec(String(key || ''));
    return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
  };
  const start = parse(fromMonth);
  const end = parse(toMonth);
  if (!start || !end) return [];
  const out = [];
  let year = start.year;
  let month = start.month;
  // Bound the walk even if a caller passes a corrupt pair of dates.
  for (let guard = 0; guard < LIMITS.timelinePoints; guard += 1) {
    out.push(`${year}-${String(month).padStart(2, '0')}`);
    if (year === end.year && month === end.month) break;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

module.exports = {
  NODE_KINDS,
  EDGE_KINDS,
  EDGE_KIND_IDS,
  FACT_EDGE_KINDS,
  ORIGINS,
  ORIGIN_CONFIDENCE,
  ACTIVITY_WEIGHTS,
  ACTIVITY_CAPS,
  GAP_CAVEAT,
  RECOMMENDATION_CAVEAT,
  IDENTITY_CAVEAT,
  PATHWAY_CAVEAT,
  LIMITS,
  DEFAULT_TIMELINE_MONTHS,
  SNAPSHOT_MIN_INTERVAL_MS,
  MIN_CONCEPT_LENGTH,
  EVIDENCE_FIELDS,
  fold,
  slugify,
  nodeId,
  parseNodeId,
  stableStringify,
  hashOf,
  clamp01,
  timestamp,
  dayKey,
  monthKey,
  monthsBetween
};
