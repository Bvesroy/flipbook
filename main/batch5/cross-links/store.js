/* ============================================================================
   Batch 5 / cross-links — persistence for this feature's own tables.

   Additive only: two b5_ tables, created with IF NOT EXISTS, no ALTER and no
   write to any pre-existing table. The books foreign key is deliberately
   ON DELETE SET NULL: deleting a book must never cascade-delete a reader's
   highlight or a confirmed link, it only removes the navigable book id.

   All statements are deliberately simple (SELECT *, INSERT with explicit ids,
   UPDATE/DELETE by id). That keeps the store testable against a small in-memory
   adapter under plain node while remaining ordinary SQLite in production.
   ========================================================================== */
'use strict';

const { asJson, now } = require('../contract');
const { pairKey } = require('./model');

const DDL = `
CREATE TABLE IF NOT EXISTS b5_concept_anchor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  source_ref_json TEXT NOT NULL DEFAULT '{}',
  quote TEXT NOT NULL,
  note TEXT,
  kind TEXT NOT NULL DEFAULT 'highlight',
  concept_terms_json TEXT NOT NULL DEFAULT '[]',
  links_json TEXT NOT NULL DEFAULT '{}',
  origin TEXT NOT NULL DEFAULT 'local',
  external_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE (origin, external_id)
);
CREATE INDEX IF NOT EXISTS idx_b5_concept_anchor_book ON b5_concept_anchor(book_id);
CREATE TABLE IF NOT EXISTS b5_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  source_anchor_id INTEGER NOT NULL REFERENCES b5_concept_anchor(id) ON DELETE CASCADE,
  target_anchor_id INTEGER NOT NULL REFERENCES b5_concept_anchor(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'proposed',
  method TEXT NOT NULL DEFAULT 'lexical',
  score REAL NOT NULL DEFAULT 0,
  lexical_score REAL NOT NULL DEFAULT 0,
  semantic_score REAL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  matched_terms_json TEXT NOT NULL DEFAULT '[]',
  threshold REAL NOT NULL DEFAULT 0.2,
  min_evidence INTEGER NOT NULL DEFAULT 2,
  confirmed_at TEXT,
  confirmed_by TEXT,
  reject_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE (source_anchor_id, target_anchor_id)
);
CREATE INDEX IF NOT EXISTS idx_b5_link_status ON b5_link(status);
CREATE INDEX IF NOT EXISTS idx_b5_link_source ON b5_link(source_anchor_id);
CREATE INDEX IF NOT EXISTS idx_b5_link_target ON b5_link(target_anchor_id);
`;

const ANCHOR_COLUMNS = [
  'source_ref_json', 'quote', 'note', 'kind', 'concept_terms_json',
  'links_json', 'origin', 'external_id', 'book_id', 'created_at', 'updated_at'
];
const LINK_COLUMNS = [
  'status', 'method', 'score', 'lexical_score', 'semantic_score', 'evidence_json',
  'matched_terms_json', 'threshold', 'min_evidence', 'confirmed_at', 'confirmed_by',
  'reject_reason', 'created_at', 'updated_at'
];

function jsonText(value, fallback) {
  return JSON.stringify(value == null ? fallback : value);
}

function mapAnchor(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    bookId: row.book_id == null ? null : Number(row.book_id),
    sourceRef: asJson(row.source_ref_json, {}),
    quote: String(row.quote || ''),
    note: row.note == null ? null : String(row.note),
    kind: String(row.kind || 'highlight'),
    conceptTerms: asJson(row.concept_terms_json, []),
    links: asJson(row.links_json, {}),
    origin: String(row.origin || 'local'),
    externalId: row.external_id == null ? null : String(row.external_id),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

function mapLink(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    bookId: row.book_id == null ? null : Number(row.book_id),
    sourceAnchorId: Number(row.source_anchor_id),
    targetAnchorId: Number(row.target_anchor_id),
    status: String(row.status || 'proposed'),
    method: String(row.method || 'lexical'),
    score: Number(row.score) || 0,
    lexicalScore: Number(row.lexical_score) || 0,
    semanticScore: row.semantic_score == null ? null : Number(row.semantic_score),
    evidence: asJson(row.evidence_json, []),
    matchedTerms: asJson(row.matched_terms_json, []),
    threshold: Number(row.threshold) || 0,
    minEvidence: Number(row.min_evidence) || 0,
    confirmedAt: row.confirmed_at || null,
    confirmedBy: row.confirmed_by || null,
    rejectReason: row.reject_reason || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

function nextId(rows) {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;
}

/**
 * @param {object} options
 * @param {object} options.db - better-sqlite3 handle (store._db / store.getDb())
 */
function createCrossLinkStore(options = {}) {
  const db = options.db;
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('cross-links store needs a database handle');
  }

  function migrate() {
    db.exec(DDL);
    return true;
  }

  function rawAnchors() {
    return db.prepare('SELECT * FROM b5_concept_anchor').all();
  }

  function rawLinks() {
    return db.prepare('SELECT * FROM b5_link').all();
  }

  function insertAnchor(anchor) {
    const stamp = anchor.createdAt || now();
    const values = [
      anchor.id || nextId(rawAnchors()),
      anchor.bookId == null ? null : anchor.bookId,
      jsonText(anchor.sourceRef || {}, {}),
      anchor.quote,
      anchor.note == null ? null : anchor.note,
      anchor.kind || 'highlight',
      jsonText(anchor.conceptTerms || [], []),
      jsonText(anchor.links || {}, {}),
      anchor.origin || 'local',
      anchor.externalId == null ? null : anchor.externalId,
      stamp,
      anchor.updatedAt || stamp
    ];
    const columns = ['id', ...ANCHOR_COLUMNS];
    db.prepare(`INSERT INTO b5_concept_anchor (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
    return mapAnchor(db.prepare('SELECT * FROM b5_concept_anchor WHERE id = ?').get(values[0]));
  }

  function updateAnchor(id, patch) {
    const current = rawAnchors().find((row) => Number(row.id) === Number(id));
    if (!current) return null;
    const next = { ...mapAnchor(current), ...patch, id: Number(id), updatedAt: now() };
    const values = [
      jsonText(next.sourceRef, {}),
      next.quote,
      next.note,
      next.kind,
      jsonText(next.conceptTerms, []),
      jsonText(next.links, {}),
      next.bookId,
      next.updatedAt,
      Number(id)
    ];
    db.prepare(`UPDATE b5_concept_anchor SET ${ANCHOR_COLUMNS.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...values);
    return mapAnchor(db.prepare('SELECT * FROM b5_concept_anchor WHERE id = ?').get(id));
  }

  function upsertAnchor(anchor) {
    if (anchor.externalId != null) {
      const existing = rawAnchors().find((row) => row.external_id === anchor.externalId && row.origin === (anchor.origin || 'local'));
      if (existing) return { anchor: updateAnchor(Number(existing.id), { ...anchor, id: Number(existing.id) }), created: false };
    }
    return { anchor: insertAnchor(anchor), created: true };
  }

  function getAnchor(id) {
    return mapAnchor(db.prepare('SELECT * FROM b5_concept_anchor WHERE id = ?').get(id));
  }

  function listAnchors(options = {}) {
    let rows = rawAnchors().map(mapAnchor);
    if (options.bookId != null) rows = rows.filter((row) => row.bookId === Number(options.bookId));
    if (options.kind != null) rows = rows.filter((row) => row.kind === options.kind);
    if (options.origin != null) rows = rows.filter((row) => row.origin === options.origin);
    rows.sort((a, b) => a.id - b.id);
    const limit = Number(options.limit);
    return Number.isFinite(limit) && limit > 0 ? rows.slice(0, Math.trunc(limit)) : rows;
  }

  function removeAnchor(id) {
    const numeric = Number(id);
    const removed = getAnchor(numeric);
    if (!removed) return false;
    for (const link of rawLinks()) {
      if (Number(link.source_anchor_id) === numeric || Number(link.target_anchor_id) === numeric) {
        db.prepare('DELETE FROM b5_link WHERE id = ?').run(Number(link.id));
      }
    }
    db.prepare('DELETE FROM b5_concept_anchor WHERE id = ?').run(numeric);
    return true;
  }

  function getLink(id) {
    return mapLink(db.prepare('SELECT * FROM b5_link WHERE id = ?').get(id));
  }

  function getLinkByPair(sourceId, targetId) {
    const key = pairKey(Number(sourceId), Number(targetId));
    const row = rawLinks().find((entry) => pairKey(Number(entry.source_anchor_id), Number(entry.target_anchor_id)) === key);
    return row ? mapLink(row) : null;
  }

  function insertLink(link) {
    const stamp = link.createdAt || now();
    const values = [
      link.id || nextId(rawLinks()),
      link.bookId == null ? null : link.bookId,
      link.sourceAnchorId,
      link.targetAnchorId,
      link.status || 'proposed',
      link.method || 'lexical',
      link.score || 0,
      link.lexicalScore || 0,
      link.semanticScore == null ? null : link.semanticScore,
      jsonText(link.evidence || [], []),
      jsonText(link.matchedTerms || [], []),
      link.threshold == null ? 0.2 : link.threshold,
      link.minEvidence == null ? 2 : link.minEvidence,
      link.confirmedAt || null,
      link.confirmedBy || null,
      link.rejectReason || null,
      stamp,
      link.updatedAt || stamp
    ];
    const columns = ['id', 'book_id', 'source_anchor_id', 'target_anchor_id', ...LINK_COLUMNS];
    db.prepare(`INSERT INTO b5_link (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
    return mapLink(db.prepare('SELECT * FROM b5_link WHERE id = ?').get(values[0]));
  }

  /** Idempotent: an anchor pair has exactly one link row, regardless of order. */
  function insertLinkIfAbsent(link) {
    const existing = getLinkByPair(link.sourceAnchorId, link.targetAnchorId);
    if (existing) return { link: existing, created: false };
    return { link: insertLink(link), created: true };
  }

  function updateLink(id, patch) {
    const current = rawLinks().find((row) => Number(row.id) === Number(id));
    if (!current) return null;
    const next = { ...mapLink(current), ...patch, id: Number(id), updatedAt: now() };
    const values = [
      next.status, next.method, next.score, next.lexicalScore, next.semanticScore,
      jsonText(next.evidence, []), jsonText(next.matchedTerms, []), next.threshold,
      next.minEvidence, next.confirmedAt, next.confirmedBy, next.rejectReason,
      next.updatedAt, Number(id)
    ];
    db.prepare(`UPDATE b5_link SET ${LINK_COLUMNS.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...values);
    return mapLink(db.prepare('SELECT * FROM b5_link WHERE id = ?').get(id));
  }

  function listLinks(options = {}) {
    let rows = rawLinks().map(mapLink);
    if (options.status != null) {
      const statuses = Array.isArray(options.status) ? options.status : [options.status];
      rows = rows.filter((row) => statuses.includes(row.status));
    }
    if (options.anchorId != null) {
      rows = rows.filter((row) => row.sourceAnchorId === Number(options.anchorId) || row.targetAnchorId === Number(options.anchorId));
    }
    if (options.bookId != null) rows = rows.filter((row) => row.bookId === Number(options.bookId));
    rows.sort((a, b) => a.id - b.id);
    const limit = Number(options.limit);
    return Number.isFinite(limit) && limit > 0 ? rows.slice(0, Math.trunc(limit)) : rows;
  }

  function removeLink(id) {
    const exists = getLink(id);
    if (!exists) return false;
    db.prepare('DELETE FROM b5_link WHERE id = ?').run(Number(id));
    return true;
  }

  return {
    DDL,
    migrate,
    insertAnchor,
    updateAnchor,
    upsertAnchor,
    getAnchor,
    listAnchors,
    removeAnchor,
    insertLink,
    insertLinkIfAbsent,
    updateLink,
    getLink,
    getLinkByPair,
    listLinks,
    removeLink,
    allAnchors: listAnchors,
    allLinks: listLinks
  };
}

module.exports = { createCrossLinkStore, DDL, mapAnchor, mapLink };
