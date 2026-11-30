/* ============================================================================
   Academy Course Links.

   CRUD and bidirectional queries for `academy_course_links`, connecting
   Academy courses and lessons to Flipbook books/PDFs, journal entries,
   research papers, knowledge-graph concepts, and annotations.
   ========================================================================== */

'use strict';

const VALID_TARGET_TYPES = new Set(['book', 'journal', 'paper', 'concept', 'annotation']);

function rowToLink(row) {
  if (!row) return null;
  const link = {
    id: Number(row.id),
    courseId: row.course_id,
    lessonId: row.lesson_id != null ? Number(row.lesson_id) : null,
    targetType: row.target_type,
    targetId: row.target_id,
    page: row.page != null ? Number(row.page) : null,
    highlightId: row.highlight_id || null,
    quote: row.quote || null,
    relation: row.relation || 'related',
    label: row.label || null,
    createdAt: row.created_at || null,
  };
  if (row.course_title !== undefined) {
    link.course = {
      id: row.course_id,
      code: row.course_code,
      title: row.course_title,
      category: row.course_category,
      institution: row.course_institution,
      difficulty: row.course_difficulty,
    };
  }
  return link;
}

function createAcademyLinks({ db, emit = null, log = console } = {}) {
  if (!db) throw new Error('createAcademyLinks requires a SQLite db instance');

  function notify(reason, payload = {}) {
    if (typeof emit !== 'function') return;
    try {
      emit('academy:changed', { reason, ...payload });
    } catch (err) {
      if (log && typeof log.warn === 'function') {
        log.warn('[academy:links] emit error:', err.message);
      }
    }
  }

  function getLink(id) {
    const numId = Number(id);
    if (!Number.isFinite(numId)) return null;
    const row = db.prepare('SELECT * FROM academy_course_links WHERE id = ?').get(numId);
    return rowToLink(row);
  }

  function createLink(input = {}) {
    const courseId = String(input.courseId || '').trim();
    if (!courseId) throw new Error('courseId is required');
    const courseExists = db.prepare('SELECT 1 FROM academy_courses WHERE id = ?').get(courseId);
    if (!courseExists) throw new Error(`Course not found: ${courseId}`);

    const targetType = String(input.targetType || '').trim().toLowerCase();
    if (!VALID_TARGET_TYPES.has(targetType)) {
      throw new Error(
        `Invalid targetType "${targetType}". Expected one of: ${Array.from(VALID_TARGET_TYPES).join(', ')}`
      );
    }

    const targetId = String(input.targetId ?? '').trim();
    if (!targetId) throw new Error('targetId is required');

    const lessonId =
      input.lessonId != null && Number.isFinite(Number(input.lessonId))
        ? Number(input.lessonId)
        : null;
    const page =
      input.page != null && Number.isFinite(Number(input.page)) ? Number(input.page) : null;
    const highlightId = input.highlightId != null ? String(input.highlightId) : null;
    const quote = input.quote != null ? String(input.quote) : null;
    const relation = String(input.relation || 'related').trim() || 'related';
    const label = input.label != null ? String(input.label) : null;
    const createdAt = new Date().toISOString();

    const info = db
      .prepare(
        `INSERT INTO academy_course_links (
          course_id, lesson_id, target_type, target_id,
          page, highlight_id, quote, relation, label, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        courseId,
        lessonId,
        targetType,
        targetId,
        page,
        highlightId,
        quote,
        relation,
        label,
        createdAt
      );

    const created = getLink(info.lastInsertRowid);
    notify('link-created', { id: created.id, courseId, targetType, targetId });
    return created;
  }

  function updateLink(id, patch = {}) {
    const numId = Number(id);
    const existing = db.prepare('SELECT * FROM academy_course_links WHERE id = ?').get(numId);
    if (!existing) throw new Error(`Link not found: ${id}`);

    const lessonId =
      patch.lessonId !== undefined
        ? patch.lessonId != null && Number.isFinite(Number(patch.lessonId))
          ? Number(patch.lessonId)
          : null
        : existing.lesson_id;
    const page =
      patch.page !== undefined
        ? patch.page != null && Number.isFinite(Number(patch.page))
          ? Number(patch.page)
          : null
        : existing.page;
    const highlightId =
      patch.highlightId !== undefined
        ? patch.highlightId != null
          ? String(patch.highlightId)
          : null
        : existing.highlight_id;
    const quote =
      patch.quote !== undefined ? (patch.quote != null ? String(patch.quote) : null) : existing.quote;
    const relation =
      patch.relation !== undefined
        ? String(patch.relation || 'related').trim() || 'related'
        : existing.relation;
    const label =
      patch.label !== undefined ? (patch.label != null ? String(patch.label) : null) : existing.label;

    db.prepare(
      `UPDATE academy_course_links
       SET lesson_id = ?, page = ?, highlight_id = ?, quote = ?, relation = ?, label = ?
       WHERE id = ?`
    ).run(lessonId, page, highlightId, quote, relation, label, numId);

    const updated = getLink(numId);
    notify('link-updated', { id: numId, courseId: updated.courseId });
    return updated;
  }

  function deleteLink(id) {
    const numId = Number(id);
    if (!Number.isFinite(numId)) return { deleted: false, id };
    const existing = db.prepare('SELECT id, course_id FROM academy_course_links WHERE id = ?').get(numId);
    if (!existing) return { deleted: false, id: numId };
    db.prepare('DELETE FROM academy_course_links WHERE id = ?').run(numId);
    notify('link-deleted', { id: numId, courseId: existing.course_id });
    return { deleted: true, id: numId };
  }

  function getLinksForCourse(courseId, lessonId = null) {
    const cid = String(courseId || '').trim();
    if (!cid) return [];
    if (lessonId != null && Number.isFinite(Number(lessonId))) {
      const rows = db
        .prepare(
          'SELECT * FROM academy_course_links WHERE course_id = ? AND lesson_id = ? ORDER BY created_at DESC, id DESC'
        )
        .all(cid, Number(lessonId));
      return rows.map(rowToLink);
    }
    const rows = db
      .prepare(
        'SELECT * FROM academy_course_links WHERE course_id = ? ORDER BY created_at DESC, id DESC'
      )
      .all(cid);
    return rows.map(rowToLink);
  }

  function getCoursesForTarget(targetType, targetId) {
    const type = String(targetType || '').trim().toLowerCase();
    const tid = String(targetId ?? '').trim();
    if (!type || !tid) return [];

    const rows = db
      .prepare(
        `SELECT l.*, c.code AS course_code, c.title AS course_title,
                c.category AS course_category, c.institution AS course_institution,
                c.difficulty AS course_difficulty
         FROM academy_course_links l
         JOIN academy_courses c ON c.id = l.course_id
         WHERE l.target_type = ? AND l.target_id = ?
         ORDER BY l.created_at DESC, l.id DESC`
      )
      .all(type, tid);
    return rows.map(rowToLink);
  }

  function listLinks(filter = {}) {
    const clauses = [];
    const params = [];

    if (filter.courseId) {
      clauses.push('l.course_id = ?');
      params.push(String(filter.courseId));
    }
    if (filter.lessonId != null && Number.isFinite(Number(filter.lessonId))) {
      clauses.push('l.lesson_id = ?');
      params.push(Number(filter.lessonId));
    }
    if (filter.targetType) {
      clauses.push('l.target_type = ?');
      params.push(String(filter.targetType).toLowerCase());
    }
    if (filter.targetId != null) {
      clauses.push('l.target_id = ?');
      params.push(String(filter.targetId));
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT l.*, c.code AS course_code, c.title AS course_title,
                c.category AS course_category, c.institution AS course_institution,
                c.difficulty AS course_difficulty
         FROM academy_course_links l
         JOIN academy_courses c ON c.id = l.course_id
         ${where}
         ORDER BY l.created_at DESC, l.id DESC`
      )
      .all(...params);
    return rows.map(rowToLink);
  }

  return {
    createLink,
    addLink: createLink,
    getLink,
    updateLink,
    deleteLink,
    getLinksForCourse,
    getCoursesForTarget,
    listLinks,
    VALID_TARGET_TYPES: Array.from(VALID_TARGET_TYPES),
  };
}

module.exports = {
  createAcademyLinks,
  VALID_TARGET_TYPES: Array.from(VALID_TARGET_TYPES),
};
