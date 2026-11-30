/* ============================================================================
   main/search/indexer.js — Index manager.

   Owns every write to the `sx_*` tables. The engine only reads; the service only
   schedules. Keeping the writes in one module is what makes the guarantees in
   the contract checkable:

     * a document is replaced atomically — old chunks, term counts and vector go
       first, then the new ones arrive inside one transaction, so a crash leaves
       either the old document or the new one, never half of each;
     * term document-frequencies are exact, because the previous contribution is
       recomputed from the chunk rows we are about to delete rather than tracked
       in a parallel table;
     * co-occurrence is additive and rebuilt on demand, which is documented as an
       approximation rather than pretended to be exact.
   ========================================================================== */

'use strict';

const { applySchema } = require('./schema');
const { buildDocVector, tokenize, fold } = require('./semantic');

const COOC_TERMS_PER_CHUNK = 14;
const BODY_FIELD_CHARS = 60_000;
const ABSTRACT_CHARS = 4000;

function safeJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function tableExists(db, name) {
  try {
    const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(String(name));
    return Boolean(row);
  } catch (_) {
    return false;
  }
}

/**
 * Build search source descriptors for Academy courses (`course:<id>`) and
 * lessons (`lesson:<courseId>:<lessonId>`). Guarded so missing academy tables
 * return an empty array without throwing.
 */
function collectAcademySources(db) {
  if (!db || !tableExists(db, 'academy_courses')) return [];
  let courses = [];
  try {
    courses = db.prepare('SELECT * FROM academy_courses ORDER BY repo_order ASC, title ASC').all();
  } catch (_) {
    return [];
  }
  if (!courses.length) return [];

  const pathsByCourse = new Map();
  if (tableExists(db, 'academy_learning_paths')) {
    try {
      const paths = db.prepare('SELECT id, title, description, level, category, course_ids_json FROM academy_learning_paths').all();
      for (const p of paths) {
        const ids = safeJson(p.course_ids_json, []);
        if (!Array.isArray(ids)) continue;
        for (const cid of ids) {
          const key = String(cid);
          const list = pathsByCourse.get(key) || [];
          list.push(p);
          pathsByCourse.set(key, list);
        }
      }
    } catch (_) { /* optional */ }
  }

  const sources = [];
  for (const course of courses) {
    if (!course || !course.id) continue;
    const prerequisites = safeJson(course.prerequisites_json, []);
    const learningOutcomes = safeJson(course.learning_outcomes_json, []);
    const modules = safeJson(course.modules_json, []);
    const learningPaths = pathsByCourse.get(String(course.id)) || [];

    const moduleLines = Array.isArray(modules)
      ? modules.map((m, i) => [m && m.title, m && m.topic, m && m.duration].filter(Boolean).join(' · ') || `Lesson ${i + 1}`)
      : [];
    const pathNames = learningPaths.map((p) => p.title).filter(Boolean);
    const pathDescs = learningPaths.map((p) => [p.title, p.description].filter(Boolean).join(': ')).filter(Boolean);

    const courseText = [
      course.code,
      course.title,
      course.description,
      course.instructor,
      course.institution,
      course.platform,
      course.category,
      course.subtopic,
      course.difficulty,
      ...(Array.isArray(prerequisites) ? prerequisites : []),
      ...(Array.isArray(learningOutcomes) ? learningOutcomes : []),
      ...moduleLines,
      course.note || '',
      ...pathDescs
    ].filter(Boolean).join('\n');

    const courseMetaText = [
      course.code,
      course.institution,
      course.platform,
      course.instructor,
      course.category,
      course.subtopic,
      ...(Array.isArray(prerequisites) ? prerequisites : []),
      ...(Array.isArray(learningOutcomes) ? learningOutcomes : []),
      ...pathNames
    ].filter(Boolean).join('\n');

    sources.push({
      doc_id: `course:${course.id}`,
      kind: 'course',
      book_id: null,
      title: course.title || course.code || course.id,
      filename: course.code || '',
      author: course.instructor || '',
      folder: 'Academy',
      folder_path: ['Academy', course.category, course.subtopic].filter(Boolean).join(' / '),
      format: 'academy',
      availability: 'local',
      pages: Array.isArray(modules) ? modules.length : 0,
      modified_at: course.updated_at || course.note_updated_at || null,
      text: courseText,
      extra: {
        courseId: String(course.id),
        code: course.code || '',
        institution: course.institution || '',
        platform: course.platform || '',
        category: course.category || '',
        subtopic: course.subtopic || '',
        difficulty: course.difficulty || '',
        abstract: course.description || '',
        tags: [course.category, course.subtopic, course.difficulty, ...pathNames].filter(Boolean),
        categories: [course.category, course.subtopic].filter(Boolean),
        metaText: courseMetaText
      }
    });

    if (Array.isArray(modules)) {
      for (let idx = 0; idx < modules.length; idx += 1) {
        const mod = modules[idx];
        if (!mod) continue;
        const lessonId = mod.id != null ? Number(mod.id) : idx + 1;
        const lessonTitle = mod.title || `Lesson ${lessonId}`;
        const lessonText = [
          lessonTitle,
          mod.topic || '',
          mod.duration || '',
          course.code || '',
          course.title || '',
          course.instructor || '',
          course.institution || '',
          course.category || '',
          course.subtopic || ''
        ].filter(Boolean).join('\n');

        sources.push({
          doc_id: `lesson:${course.id}:${lessonId}`,
          kind: 'lesson',
          book_id: null,
          title: lessonTitle,
          filename: course.code ? `${course.code} #${lessonId}` : `#${lessonId}`,
          author: course.instructor || '',
          folder: 'Academy',
          folder_path: ['Academy', course.title, course.category].filter(Boolean).join(' / '),
          format: 'academy',
          availability: 'local',
          pages: 1,
          page: lessonId,
          modified_at: course.updated_at || null,
          text: lessonText,
          extra: {
            courseId: String(course.id),
            lessonId,
            courseTitle: course.title || '',
            code: course.code || '',
            institution: course.institution || '',
            duration: mod.duration || '',
            topic: mod.topic || '',
            abstract: [course.title, mod.topic, mod.duration].filter(Boolean).join(' · '),
            tags: [course.category, mod.topic].filter(Boolean),
            categories: [course.category].filter(Boolean),
            metaText: [course.code, course.title, course.instructor, course.institution, mod.topic].filter(Boolean).join('\n')
          }
        });
      }
    }
  }
  return sources;
}

/** Fold + dedupe the tokens of a set of chunks. */
function uniqueTerms(texts) {
  const set = new Set();
  for (const text of texts) {
    for (const token of tokenize(text)) set.add(token);
  }
  return set;
}

function createIndexManager({ db, log = () => {} } = {}) {
  applySchema(db, log);

  // ---- prepared statements ------------------------------------------------
  const stmt = {
    docByDocId: db.prepare('SELECT * FROM sx_doc WHERE doc_id = ?'),
    docById: db.prepare('SELECT * FROM sx_doc WHERE id = ?'),
    insertDoc: db.prepare(`
      INSERT INTO sx_doc (doc_id, kind, book_id, path, title, filename, author, folder, folder_path,
                          format, availability, pages, chunk_count, chars, tokens, content_hash,
                          mtime, size, modified_at, extra, indexed_at)
      VALUES (@doc_id, @kind, @book_id, @path, @title, @filename, @author, @folder, @folder_path,
              @format, @availability, @pages, @chunk_count, @chars, @tokens, @content_hash,
              @mtime, @size, @modified_at, @extra, datetime('now'))
    `),
    updateDoc: db.prepare(`
      UPDATE sx_doc SET kind=@kind, book_id=@book_id, path=@path, title=@title, filename=@filename,
        author=@author, folder=@folder, folder_path=@folder_path, format=@format,
        availability=@availability, pages=@pages, chunk_count=@chunk_count, chars=@chars,
        tokens=@tokens, content_hash=@content_hash, mtime=@mtime, size=@size,
        modified_at=@modified_at, extra=@extra, indexed_at=datetime('now')
      WHERE doc_id=@doc_id
    `),
    deleteDoc: db.prepare('DELETE FROM sx_doc WHERE doc_id = ?'),
    chunksOf: db.prepare('SELECT id, text FROM sx_chunk WHERE doc_id = ? ORDER BY ord'),
    insertChunk: db.prepare('INSERT INTO sx_chunk (doc_id, page, ord, kind, len, text) VALUES (?,?,?,?,?,?)'),
    insertChunkFts: db.prepare('INSERT INTO sx_chunk_fts (rowid, text) VALUES (?, ?)'),
    deleteChunkFts: db.prepare("INSERT INTO sx_chunk_fts (sx_chunk_fts, rowid, text) VALUES ('delete', ?, ?)"),
    deleteChunk: db.prepare('DELETE FROM sx_chunk WHERE id = ?'),
    deleteDocFts: db.prepare('DELETE FROM sx_doc_fts WHERE rowid = ?'),
    insertDocFts: db.prepare('INSERT INTO sx_doc_fts (rowid, title, headings, abstract, meta, body) VALUES (?,?,?,?,?,?)'),
    termGet: db.prepare('SELECT df FROM sx_term WHERE term = ?'),
    termAdd: db.prepare(`
      INSERT INTO sx_term (term, df) VALUES (?, 1)
      ON CONFLICT(term) DO UPDATE SET df = df + 1
    `),
    termSub: db.prepare('UPDATE sx_term SET df = df - 1 WHERE term = ?'),
    termPrune: db.prepare('DELETE FROM sx_term WHERE df <= 0'),
    coocAdd: db.prepare(`
      INSERT INTO sx_cooc (a, b, n) VALUES (?, ?, 1)
      ON CONFLICT(a, b) DO UPDATE SET n = n + 1
    `),
    coocClear: db.prepare('DELETE FROM sx_cooc'),
    coocCount: db.prepare('SELECT COUNT(*) AS n FROM sx_cooc'),
    statusGet: db.prepare('SELECT * FROM sx_status WHERE doc_id = ?'),
    statusUpsert: db.prepare(`
      INSERT INTO sx_status (doc_id, status, reason, error, attempts, updated_at)
      VALUES (?, ?, ?, ?, 0, datetime('now'))
      ON CONFLICT(doc_id) DO UPDATE SET status=excluded.status, reason=excluded.reason,
        error=excluded.error, updated_at=datetime('now'),
        attempts = sx_status.attempts + CASE WHEN excluded.status = 'failed' THEN 1 ELSE 0 END
    `),
    statusByStatus: db.prepare('SELECT doc_id FROM sx_status WHERE status = ? LIMIT ?'),
    statusDelete: db.prepare('DELETE FROM sx_status WHERE doc_id = ?')
  };

  // ---- writes -------------------------------------------------------------

  /**
   * Replace a document and all of its passages atomically.
   *
   * @param {object} record   sx_doc-shaped document row
   * @param {Array}  chunks   [{ page, ord, kind, text }]
   */
  const save = db.transaction((record, chunks) => {
    const docId = String(record.doc_id);
    const existing = stmt.docByDocId.get(docId);

    // 1. Retire the previous contribution using the stored passages.
    if (existing) {
      const oldChunks = stmt.chunksOf.all(docId);
      const oldTerms = uniqueTerms([
        ...oldChunks.map((c) => c.text),
        `${existing.title || ''} ${existing.filename || ''} ${existing.author || ''}`
      ]);
      for (const term of oldTerms) stmt.termSub.run(term);
      for (const chunk of oldChunks) {
        stmt.deleteChunkFts.run(chunk.id, chunk.text);
        stmt.deleteChunk.run(chunk.id);
      }
      stmt.deleteDocFts.run(existing.id);
    }

    // 2. Insert the document row (id is the FTS rowid, so it must exist first).
    const passageText = chunks.map((c) => c.text);
    const bodyText = passageText.join('\n\n').slice(0, BODY_FIELD_CHARS);
    const headings = chunks.filter((c) => c.kind === 'heading').map((c) => c.text).join('\n').slice(0, 8000);
    const extra = safeJson(record.extra, {});
    const vector = buildDocVector({
      title: record.title || '',
      headings,
      abstract: extra.abstract || '',
      meta: extra.metaText || '',
      body: bodyText
    });
    extra.vec = vector;
    extra.concepts = extra.concepts || [];

    const row = {
      doc_id: docId,
      kind: record.kind || 'book',
      book_id: record.book_id == null ? null : Number(record.book_id),
      path: record.path || null,
      title: record.title || '',
      filename: record.filename || '',
      author: record.author || '',
      folder: record.folder || '',
      folder_path: record.folder_path || '',
      format: record.format || '',
      availability: record.availability || 'local',
      pages: Number(record.pages) || 0,
      chunk_count: chunks.length,
      chars: record.chars == null ? passageText.reduce((n, t) => n + t.length, 0) : Number(record.chars),
      tokens: record.tokens == null ? tokenize(bodyText).length : Number(record.tokens),
      content_hash: record.content_hash || '',
      mtime: record.mtime == null ? null : Number(record.mtime),
      size: record.size == null ? null : Number(record.size),
      modified_at: record.modified_at || null,
      extra: JSON.stringify(extra)
    };

    if (existing) stmt.updateDoc.run(row);
    else stmt.insertDoc.run(row);

    const docRow = stmt.docByDocId.get(docId);

    // 3. Passages, their FTS mirror, and the term dictionary.
    const docTerms = new Set();
    let ord = 0;
    for (const chunk of chunks) {
      const text = String(chunk.text || '');
      if (!text) continue;
      const info = stmt.insertChunk.run(docId, chunk.page == null ? null : Number(chunk.page), ord++, chunk.kind || 'body', text.length, text);
      stmt.insertChunkFts.run(info.lastInsertRowid, text);
      for (const token of tokenize(text)) docTerms.add(token);
    }
    // The vocabulary is what fuzzy rescue and suggestions read, so a word that
    // only ever appears in a title must still live there: "Telescope Optics" is
    // a document about telescopes even when the word appears in no passage.
    for (const token of tokenize(`${record.title || ''} ${record.filename || ''} ${record.author || ''}`)) {
      docTerms.add(token);
    }
    for (const term of docTerms) stmt.termAdd.run(term);

    // 4. Field-separated document index for weighted BM25.
    stmt.insertDocFts.run(
      docRow.id,
      String(record.title || ''),
      headings,
      String(extra.abstract || '').slice(0, ABSTRACT_CHARS),
      String(extra.metaText || ''),
      bodyText
    );

    // 5. Co-occurrence, learned from the passages we just wrote.
    for (const chunk of chunks) {
      const terms = [...new Set(tokenize(chunk.text || ''))].slice(0, COOC_TERMS_PER_CHUNK);
      for (let i = 0; i < terms.length; i += 1) {
        for (let j = i + 1; j < terms.length; j += 1) {
          const a = terms[i] < terms[j] ? terms[i] : terms[j];
          const b = terms[i] < terms[j] ? terms[j] : terms[i];
          stmt.coocAdd.run(a, b);
        }
      }
    }

    stmt.statusUpsert.run(docId, 'indexed', record.reason || null, null);
    return { docId, chunks: chunks.length, terms: docTerms.size, vector: vector.length };
  });

  /** Delete one document and every trace of it. */
  const remove = db.transaction((docId) => {
    const existing = stmt.docByDocId.get(String(docId));
    if (!existing) {
      stmt.statusDelete.run(String(docId));
      return { removed: false };
    }
    const oldChunks = stmt.chunksOf.all(String(docId));
    const oldTerms = uniqueTerms([
      ...oldChunks.map((c) => c.text),
      `${existing.title || ''} ${existing.filename || ''} ${existing.author || ''}`
    ]);
    for (const term of oldTerms) stmt.termSub.run(term);
    for (const chunk of oldChunks) {
      stmt.deleteChunkFts.run(chunk.id, chunk.text);
      stmt.deleteChunk.run(chunk.id);
    }
    stmt.deleteDocFts.run(existing.id);
    stmt.deleteDoc.run(String(docId));
    stmt.statusDelete.run(String(docId));
    return { removed: true };
  });

  /** Recompute the whole co-occurrence table from the passages on disk. */
  function rebuildCooccurrence({ batch = 2000 } = {}) {
    stmt.coocClear.run();
    const rows = db.prepare('SELECT text FROM sx_chunk ORDER BY id').all();
    const pairs = new Map();
    for (const row of rows) {
      const terms = [...new Set(tokenize(row.text))].slice(0, COOC_TERMS_PER_CHUNK);
      for (let i = 0; i < terms.length; i += 1) {
        for (let j = i + 1; j < terms.length; j += 1) {
          const a = terms[i] < terms[j] ? terms[i] : terms[j];
          const b = terms[i] < terms[j] ? terms[j] : terms[i];
          const key = `${a}\u0000${b}`;
          pairs.set(key, (pairs.get(key) || 0) + 1);
        }
      }
    }
    const insert = db.prepare('INSERT INTO sx_cooc (a, b, n) VALUES (?, ?, ?)');
    const run = db.transaction((entries) => {
      for (const [key, n] of entries) {
        const [a, b] = key.split('\u0000');
        insert.run(a, b, n);
      }
    });
    const entries = [...pairs.entries()];
    for (let i = 0; i < entries.length; i += batch) run(entries.slice(i, i + batch));
    return { pairs: entries.length };
  }

  // ---- reads --------------------------------------------------------------

  const get = (docId) => {
    const row = stmt.docByDocId.get(String(docId));
    if (!row) return null;
    return { ...row, extra: safeJson(row.extra, {}) };
  };

  const statusOf = (docId) => stmt.statusGet.get(String(docId)) || null;

  const setStatus = (docId, status, { reason = null, error = null } = {}) =>
    stmt.statusUpsert.run(String(docId), status, reason, error);
  const forgetStatus = (docId) => stmt.statusDelete.run(String(docId));

  const pending = (limit = 500, status = 'pending') => stmt.statusByStatus.all(status, limit).map((r) => r.doc_id);

  function coverage() {
    const total = db.prepare('SELECT COUNT(*) AS n FROM sx_doc').get().n;
    const chunks = db.prepare('SELECT COUNT(*) AS n FROM sx_chunk').get().n;
    const chars = db.prepare('SELECT IFNULL(SUM(chars),0) AS n FROM sx_doc').get().n;
    const terms = db.prepare('SELECT COUNT(*) AS n FROM sx_term WHERE df > 0').get().n;
    const byStatus = db.prepare('SELECT status, COUNT(*) AS n FROM sx_status GROUP BY status').all();
    const kinds = db.prepare('SELECT kind, COUNT(*) AS n FROM sx_doc GROUP BY kind').all();
    const formats = db.prepare("SELECT format, COUNT(*) AS n FROM sx_doc WHERE format != '' GROUP BY format ORDER BY n DESC LIMIT 12").all();
    const status = {};
    for (const row of byStatus) status[row.status] = row.n;
    return {
      documents: total,
      chunks,
      chars,
      terms,
      cooccurrence: stmt.coocCount.get().n,
      byKind: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
      byFormat: Object.fromEntries(formats.map((f) => [f.format, f.n])),
      status
    };
  }

  /** Documents whose stored row no longer matches the file on disk. */
  function staleDocuments({ limit = 500 } = {}) {
    const fs = require('node:fs');
    const rows = db.prepare('SELECT doc_id, path, mtime, size FROM sx_doc WHERE path IS NOT NULL').all();
    const out = [];
    for (const row of rows) {
      if (out.length >= limit) break;
      try {
        const stat = fs.statSync(row.path);
        if (row.mtime == null || Math.abs(stat.mtimeMs - row.mtime) > 1 || (row.size != null && stat.size !== row.size)) {
          out.push({ docId: row.doc_id, path: row.path, reason: 'changed' });
        }
      } catch (_) {
        out.push({ docId: row.doc_id, path: row.path, reason: 'missing' });
      }
    }
    return out;
  }

  /** Duplicate detection: identical content, different paths. */
  function duplicates({ limit = 200 } = {}) {
    const rows = db.prepare(`
      SELECT content_hash, COUNT(*) AS n, GROUP_CONCAT(doc_id, '|') AS ids
      FROM sx_doc WHERE content_hash != '' GROUP BY content_hash HAVING n > 1 LIMIT ?`).all(limit);
    return rows.map((row) => ({ hash: row.content_hash, count: row.n, docIds: String(row.ids).split('|') }));
  }

  /**
   * Integrity check. Fails closed: anything reported here is a real divergence
   * between the SQL tables and the FTS mirrors, not a guess.
   */
  function integrity({ deep = false } = {}) {
    const problems = [];
    const docCount = db.prepare('SELECT COUNT(*) AS n FROM sx_doc').get().n;
    const chunkCount = db.prepare('SELECT COUNT(*) AS n FROM sx_chunk').get().n;
    const ftsChunks = db.prepare('SELECT COUNT(*) AS n FROM sx_chunk_fts').get().n;
    if (ftsChunks !== chunkCount) problems.push({ kind: 'chunk-mirror', detail: `sx_chunk_fts has ${ftsChunks} rows, sx_chunk has ${chunkCount}` });

    const orphanChunks = db.prepare('SELECT COUNT(*) AS n FROM sx_chunk c LEFT JOIN sx_doc d ON d.doc_id = c.doc_id WHERE d.doc_id IS NULL').get().n;
    if (orphanChunks) problems.push({ kind: 'orphan-chunks', detail: `${orphanChunks} passages have no document` });

    const emptyDocs = db.prepare('SELECT doc_id FROM sx_doc WHERE chunk_count > 0 AND id NOT IN (SELECT rowid FROM sx_doc_fts)').all();
    if (emptyDocs.length) problems.push({ kind: 'missing-doc-fts', detail: `${emptyDocs.length} documents are absent from sx_doc_fts`, docs: emptyDocs.slice(0, 20).map((r) => r.doc_id) });

    const negativeTerms = db.prepare('SELECT COUNT(*) AS n FROM sx_term WHERE df < 0').get().n;
    if (negativeTerms) problems.push({ kind: 'negative-df', detail: `${negativeTerms} terms have a negative document frequency` });

    if (deep) {
      try {
        db.exec("INSERT INTO sx_chunk_fts (sx_chunk_fts) VALUES ('integrity-check')");
      } catch (err) {
        problems.push({ kind: 'fts-integrity', detail: err.message });
      }
      const hashDuplicates = duplicates({ limit: 5 });
      if (hashDuplicates.length) problems.push({ kind: 'duplicates', detail: `${hashDuplicates.length} content hashes are shared`, hashes: hashDuplicates });
    }

    return { ok: problems.length === 0, documents: docCount, chunks: chunkCount, problems };
  }

  /** Remove rows that refer to documents Flipbook no longer knows about. */
  function pruneUnknown(knownDocIds) {
    const known = new Set(knownDocIds);
    const rows = db.prepare('SELECT doc_id FROM sx_doc').all();
    let removed = 0;
    for (const row of rows) {
      if (!known.has(row.doc_id)) {
        remove(row.doc_id);
        removed += 1;
      }
    }
    return { removed };
  }

  function reset() {
    db.exec(`
      DELETE FROM sx_chunk_fts;
      DELETE FROM sx_chunk;
      DELETE FROM sx_doc_fts;
      DELETE FROM sx_doc;
      DELETE FROM sx_term;
      DELETE FROM sx_cooc;
      DELETE FROM sx_status;
    `);
    return true;
  }

  /** History helpers live here because they share the same database handle. */
  function recordSearch(query, hits, tookMs) {
    const text = String(query || '').trim();
    if (text.length < 2) return;
    db.prepare('INSERT INTO sx_history (query, hits, took_ms) VALUES (?, ?, ?)').run(text, Number(hits) || 0, Math.round(Number(tookMs) || 0));
    db.prepare('DELETE FROM sx_history WHERE id NOT IN (SELECT id FROM sx_history ORDER BY at DESC, id DESC LIMIT 200)').run();
  }

  function history(limit = 12) {
    return db.prepare(`
      SELECT query, MAX(at) AS at, COUNT(*) AS times, MAX(hits) AS hits
      FROM sx_history GROUP BY lower(query) ORDER BY at DESC LIMIT ?`).all(limit);
  }

  function clearHistory() {
    db.prepare('DELETE FROM sx_history').run();
  }

  function setting(key, fallback = null) {
    const row = db.prepare('SELECT value FROM sx_settings WHERE key = ?').get(key);
    if (!row) return fallback;
    return safeJson(row.value, row.value);
  }

  function setSetting(key, value) {
    db.prepare('INSERT INTO sx_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  /** Index all Academy courses and lessons into sx_doc / sx_doc_fts / sx_chunk / sx_chunk_fts. */
  function indexAcademy() {
    const sources = collectAcademySources(db);
    let indexed = 0;
    for (const src of sources) {
      const chunks = [{ page: src.page || null, ord: 0, kind: 'body', text: src.text || src.title }];
      save(src, chunks);
      indexed += 1;
    }
    return { indexed };
  }

  return {
    db,
    save,
    remove,
    get,
    indexAcademy,
    statusOf,
    setStatus,
    forgetStatus,
    pending,
    coverage,
    staleDocuments,
    duplicates,
    integrity,
    pruneUnknown,
    reset,
    rebuildCooccurrence,
    recordSearch,
    history,
    clearHistory,
    setting,
    setSetting,
    fold
  };
}

module.exports = { createIndexManager, uniqueTerms, collectAcademySources };
