/* ============================================================================
   Batch 3 grounding adapter.

   Read-only access to the evidence Batch 1/2 already indexed: `book_page_texts`,
   the FTS indexes created in main/store.js, `books`, and `ki_concepts`. Nothing
   here invents a passage, a book id or a quote: when the library has no matching
   text the result is an empty array, and callers must surface that honestly.

   This module deliberately does no AI work. It is the substrate every Batch 3
   engine uses to satisfy contracts.assertGrounded.
   ========================================================================== */
'use strict';

const { sourceRef, stableKey } = require('./contracts');

function get(db, sql, params = []) {
  try {
    return db.prepare(sql).get(...params) || null;
  } catch (_) {
    return null;
  }
}

function all(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch (_) {
    return [];
  }
}

function safeJson(value, fallback = []) {
  if (value == null || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function escapeFts(value) {
  return String(value == null ? '' : value)
    .replace(/["*(){}[\]^~:]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => `"${term}"`)
    .join(' AND ');
}

function normalise(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(value, limit = 12) {
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'are', 'was', 'how', 'what', 'why', 'your', 'about', 'level', 'learn', 'learning', 'course', 'subject']);
  return [...new Set(normalise(value).split(' ').filter((t) => t.length > 2 && !stop.has(t)))]
    .sort((a, b) => b.length - a.length)
    .slice(0, limit);
}

/**
 * Turn a raw page row into a grounded passage with a stable passage id.
 * @param {object} row - { book_id, book_title, page, text, chapter }
 */
function passageFromRow(row) {
  const quote = String(row.text || row.quote || '').trim();
  if (!quote) return null;
  const bookId = Number(row.book_id);
  const page = Number(row.page) || 1;
  return {
    bookId,
    bookTitle: String(row.book_title || row.title || ''),
    chapter: row.chapter ? String(row.chapter) : null,
    page,
    passageId: `p:${stableKey(`${bookId}:${page}:${quote.slice(0, 200)}`)}`,
    quote,
    kind: 'page',
    source: sourceRef({
      bookId,
      page,
      chapter: row.chapter ? String(row.chapter) : null,
      quote,
      kind: 'page'
    })
  };
}

/**
 * Full-text search over the existing FTS indexes, with a lexical fallback when
 * FTS is unavailable or the query has no indexable terms.
 */
function search({ db, query = '', bookIds = [], limit = 20 } = {}) {
  if (!db) throw new Error('grounding.search needs a database');
  const terms = tokens(query);
  if (!terms.length) return [];
  const wanted = Array.isArray(bookIds) ? bookIds.map(Number).filter(Boolean) : [];
  const rows = [];
  const ftsQuery = terms.map((t) => `"${t}*`).join(' OR ');
  const ftsSql = `SELECT p.book_id, p.page, p.text, b.title AS book_title
                    FROM book_page_texts_fts f
                    JOIN book_page_texts p ON p.rowid = f.rowid
                    LEFT JOIN books b ON b.id = p.book_id
                   WHERE book_page_texts_fts MATCH ?
                   ORDER BY bm25(book_page_texts_fts, 0.0, 1.0) ASC
                   LIMIT 200`;
  for (const row of all(db, ftsSql, [ftsQuery])) {
    if (wanted.length && !wanted.includes(Number(row.book_id))) continue;
    const passage = passageFromRow(row);
    if (passage) rows.push(passage);
  }
  if (!rows.length) {
    const params = [];
    let where = 'length(p.text) > 80';
    if (wanted.length) {
      where += ` AND p.book_id IN (${wanted.map(() => '?').join(',')})`;
      params.push(...wanted);
    }
    for (const row of all(db, `SELECT p.book_id, p.page, p.text, b.title AS book_title
                                FROM book_page_texts p LEFT JOIN books b ON b.id = p.book_id
                                WHERE ${where} LIMIT 300`, params)) {
      const text = normalise(row.text);
      const hits = terms.filter((t) => text.includes(t)).length;
      if (hits) rows.push({ ...passageFromRow(row), hits });
    }
    rows.sort((a, b) => (b.hits || 0) - (a.hits || 0));
  }
  const seen = new Set();
  return rows.filter((r) => {
    if (!r || seen.has(r.passageId)) return false;
    seen.add(r.passageId);
    return true;
  }).slice(0, Math.max(1, Math.min(200, Number(limit) || 20)));
}

/** Verbatim passages for a book (used for chapter and module assignment). */
function bookPassages({ db, bookId, limit = 40 } = {}) {
  const rows = all(db, `SELECT p.book_id, p.page, p.text, b.title AS book_title
                          FROM book_page_texts p LEFT JOIN books b ON b.id = p.book_id
                         WHERE p.book_id = ? AND length(p.text) > 80
                         ORDER BY p.page ASC LIMIT ?`, [Number(bookId), Math.max(1, Math.min(200, Number(limit) || 40))]);
  return rows.map(passageFromRow).filter(Boolean);
}

/** Existing concept evidence, kept in the base claim vocabulary. */
function conceptEvidence({ db, conceptKey, limit = 20 } = {}) {
  const row = get(db, `SELECT slug, label, book_id, chapter, page, quote, source, confidence,
                               status, evidence_json
                        FROM ki_concepts WHERE slug = ?`, [String(conceptKey)]);
  if (!row) return { concept: null, sources: [] };
  const evidence = safeJson(row.evidence_json).map((entry) => {
    const ref = sourceRef({
      bookId: entry.bookId ?? entry.book_id ?? row.book_id,
      chapter: entry.chapter ?? row.chapter,
      page: entry.page ?? row.page,
      quote: entry.quote ?? row.quote,
      kind: 'concept'
    });
    return { ...ref, origin: entry.origin || 'extracted', confidence: entry.confidence ?? row.confidence, caveat: entry.caveat || null };
  });
  const direct = passageFromRow({ book_id: row.book_id, chapter: row.chapter, page: row.page, text: row.quote });
  const sources = direct && !evidence.some((s) => s.quote === direct.quote) ? [direct.source, ...evidence] : evidence;
  return {
    concept: {
      key: row.slug,
      label: row.label,
      status: row.status,
      confidence: row.confidence,
      note: row.note,
      origin: row.source,
      bookId: row.book_id ? Number(row.book_id) : null,
      chapter: row.chapter,
      page: row.page
    },
    sources: sources.slice(0, Math.max(1, Number(limit) || 20))
  };
}

/** Concepts already extracted for one or more books, by stable slug. */
function bookConcepts({ db, bookIds = [], limit = 100 } = {}) {
  const wanted = Array.isArray(bookIds) ? bookIds.map(Number).filter(Boolean) : [];
  if (!wanted.length) {
    return all(db, `SELECT slug, label, kind, book_id, chapter, page, confidence, status
                      FROM ki_concepts ORDER BY confidence DESC LIMIT ?`, [Math.max(1, Number(limit) || 100)])
      .map((r) => ({ key: r.slug, label: r.label, kind: r.kind, bookId: r.book_id ? Number(r.book_id) : null, chapter: r.chapter, page: r.page, confidence: r.confidence, status: r.status }));
  }
  return all(db, `SELECT slug, label, kind, book_id, chapter, page, confidence, status
                    FROM ki_concepts WHERE book_id IN (${wanted.map(() => '?').join(',')})
                   ORDER BY confidence DESC LIMIT ?`, [...wanted, Math.max(1, Number(limit) || 100)])
    .map((r) => ({ key: r.slug, label: r.label, kind: r.kind, bookId: r.book_id ? Number(r.book_id) : null, chapter: r.chapter, page: r.page, confidence: r.confidence, status: r.status }));
}

/** Books in the library, reduced to the fields grounding needs. */
function libraryBooks({ db, bookIds = [], limit = 60 } = {}) {
  const wanted = Array.isArray(bookIds) ? bookIds.map(Number).filter(Boolean) : [];
  const where = wanted.length ? `WHERE id IN (${wanted.map(() => '?').join(',')})` : '';
  return all(db, `SELECT id, title, page_count, author FROM books ${where}
                   ORDER BY title ASC LIMIT ?`, [...wanted, Math.max(1, Math.min(500, Number(limit) || 60))])
    .map((b) => ({ id: Number(b.id), title: String(b.title || ''), pages: Number(b.page_count) || 0, author: b.author ? String(b.author) : null }));
}

/** One passage by its stable id — used by tutor/exam source links. */
function passageById({ db, passageId }) {
  if (!passageId) return null;
  for (const row of all(db, `SELECT p.book_id, p.page, p.text, b.title AS book_title
                              FROM book_page_texts p LEFT JOIN books b ON b.id = p.book_id
                             WHERE length(p.text) > 20 LIMIT 2000`)) {
    const passage = passageFromRow(row);
    if (passage && passage.passageId === String(passageId)) return passage;
  }
  return null;
}

module.exports = {
  search,
  bookPassages,
  conceptEvidence,
  bookConcepts,
  libraryBooks,
  passageById,
  passageFromRow,
  tokens,
  normalise,
  safeJson
};
