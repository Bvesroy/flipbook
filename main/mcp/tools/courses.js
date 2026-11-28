/**
 * main/mcp/tools/courses.js
 *
 * Courses live in `main/learn`: a course is an ordered list of library books
 * with per-book completion. Every call here lands on the Learn store, so a
 * change an agent makes is the same change the interface would make — same
 * rules, same progress arithmetic, same rows.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { notFound, invalid } = require('../errors');
const { clampLimit } = require('../envelope');

function registerCourseTools(registry, ctx) {
  const learn = ctx.services.learn;
  if (!learn) {
    ctx.log('[mcp] courses unavailable: the learn service did not start');
    return;
  }
  const store = learn.store;

  const requireCourse = (id) => {
    const course = store.getCourse(id);
    if (!course) throw notFound(`No course with id ${id}.`, { courseId: id }, 'Use list_courses to see available ids.');
    return course;
  };
  const requireBook = (bookId) => {
    const row = ctx.services.store.getBook(bookId);
    if (!row) throw notFound(`No book with id ${bookId}.`, { bookId });
    return row;
  };
  const bookIdsOf = (courseId) => (store.courseBooks(courseId) || []).map((entry) => entry.bookId);

  registry.tool({
    name: 'list_courses',
    title: 'List courses',
    description: 'Every Learn course with its book count and completion. Optionally include each course’s ordered books.',
    capability: CAPABILITIES.COURSE_READ,
    idempotent: true,
    inputSchema: {
      include_books: z.boolean().optional().describe('Include the ordered book list for each course.'),
      limit: z.coerce.number().int().min(1).optional(),
      offset: z.coerce.number().int().min(0).optional()
    },
    handler: async (args) => {
      const all = store.listCourses() || [];
      const limit = clampLimit(args.limit, { fallback: all.length || 1, max: 200 });
      const offset = args.offset || 0;
      const slice = all.slice(offset, offset + limit);
      const courses = slice.map((course) => {
        const shaped = shapeCourse(course);
        if (args.include_books) shaped.books = shapeCourseBooks(store.courseBooks(course.id));
        return shaped;
      });
      return {
        courses,
        page: {
          limit,
          offset,
          count: courses.length,
          total: all.length,
          hasMore: offset + courses.length < all.length,
          nextCursor: null
        }
      };
    }
  });

  registry.tool({
    name: 'create_course',
    title: 'Create a course',
    description: 'Create a Learn course, optionally inside a category and seeded with an ordered list of books.',
    capability: CAPABILITIES.COURSE_WRITE,
    inputSchema: {
      title: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      category_id: z.coerce.number().int().positive().nullable().optional(),
      icon: z.string().max(40).optional(),
      color: z.string().max(40).optional(),
      book_ids: z.array(z.coerce.number().int().positive()).max(500).optional()
    },
    handler: async (args, scoped) => {
      for (const bookId of args.book_ids || []) requireBook(bookId);
      const created = store.createCourse({
        title: args.title,
        description: args.description || null,
        categoryId: args.category_id ?? null,
        icon: args.icon || null,
        color: args.color || null
      });
      scoped.capture({ kind: 'course.delete', payload: { courseId: created.id } });
      let seeded = null;
      if (args.book_ids && args.book_ids.length) {
        seeded = store.addBooksToCourse(created.id, args.book_ids, {});
      }
      return {
        course: shapeCourse(store.getCourse(created.id)),
        books: shapeCourseBooks(store.courseBooks(created.id)),
        seeded
      };
    }
  });

  registry.tool({
    name: 'update_course',
    title: 'Update a course',
    description:
      'Change a course’s title, description, category, icon or colour; or mark one book complete/incomplete inside it.',
    capability: CAPABILITIES.COURSE_WRITE,
    inputSchema: {
      course_id: z.coerce.number().int().positive(),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
      category_id: z.coerce.number().int().positive().nullable().optional(),
      icon: z.string().max(40).nullable().optional(),
      color: z.string().max(40).nullable().optional(),
      book_id: z.coerce.number().int().positive().optional().describe('With completed, marks this book inside the course.'),
      completed: z.boolean().optional()
    },
    handler: async (args, scoped) => {
      const course = requireCourse(args.course_id);
      const applied = [];

      if (args.book_id !== undefined) {
        if (args.completed === undefined) throw invalid('completed is required when book_id is supplied.');
        requireBook(args.book_id);
        store.setBookCompleted('course', course.id, args.book_id, args.completed);
        scoped.capture({
          kind: 'course.set-completed',
          payload: { courseId: course.id, bookId: args.book_id, completed: !args.completed }
        });
        applied.push(`book:${args.book_id}=${args.completed ? 'completed' : 'incomplete'}`);
      }

      const patch = {};
      for (const [from, to] of [
        ['title', 'title'],
        ['description', 'description'],
        ['category_id', 'categoryId'],
        ['icon', 'icon'],
        ['color', 'color']
      ]) {
        if (args[from] !== undefined) patch[to] = args[from];
      }
      if (Object.keys(patch).length) {
        const previous = {
          title: course.title,
          description: course.description,
          categoryId: course.categoryId,
          icon: course.icon,
          color: course.color
        };
        store.updateCourse(course.id, patch);
        scoped.capture({ kind: 'course.restore', payload: { courseId: course.id, fields: previous } });
        applied.push('fields');
      }
      return {
        course: shapeCourse(store.getCourse(course.id)),
        books: shapeCourseBooks(store.courseBooks(course.id)),
        applied
      };
    }
  });

  registry.tool({
    name: 'add_course_book',
    title: 'Add books to a course',
    description:
      'Append library books to a course in order. A book already in the course is reported as skipped rather than duplicated.',
    capability: CAPABILITIES.COURSE_WRITE,
    inputSchema: {
      course_id: z.coerce.number().int().positive(),
      book_ids: z.array(z.coerce.number().int().positive()).min(1).max(500),
      section: z.string().max(160).optional().describe('Optional section label carried by the added rows.')
    },
    handler: async (args, scoped) => {
      const course = requireCourse(args.course_id);
      for (const bookId of args.book_ids) requireBook(bookId);
      const before = new Set(bookIdsOf(course.id));
      const result = store.addBooksToCourse(course.id, args.book_ids, args.section ? { section: args.section } : {});
      const addedIds = args.book_ids.filter((id) => !before.has(id));
      for (const bookId of addedIds) {
        scoped.capture({ kind: 'course.remove-book', payload: { courseId: course.id, bookId } });
      }
      return {
        course: shapeCourse(store.getCourse(course.id)),
        books: shapeCourseBooks(store.courseBooks(course.id)),
        added: addedIds,
        skipped: args.book_ids.filter((id) => before.has(id)),
        storeResult: result
      };
    }
  });

  registry.tool({
    name: 'reorder_course_books',
    title: 'Reorder course books',
    description: 'Set the exact reading order of a course. The id list must be a permutation of the books already in it.',
    capability: CAPABILITIES.COURSE_WRITE,
    inputSchema: {
      course_id: z.coerce.number().int().positive(),
      book_ids: z.array(z.coerce.number().int().positive()).min(1).max(500)
    },
    handler: async (args, scoped) => {
      const course = requireCourse(args.course_id);
      const current = bookIdsOf(course.id);
      const requested = args.book_ids;
      const isPermutation =
        current.length === requested.length &&
        new Set(requested).size === requested.length &&
        requested.every((id) => current.includes(id));
      if (!isPermutation) {
        throw invalid('reorder_course_books needs a permutation of the books already in the course.', {
          courseId: course.id,
          expected: current,
          received: requested
        });
      }
      store.reorderCourseBooks(course.id, requested);
      scoped.capture({ kind: 'course.reorder', payload: { courseId: course.id, bookIds: current } });
      return {
        course: shapeCourse(store.getCourse(course.id)),
        books: shapeCourseBooks(store.courseBooks(course.id))
      };
    }
  });

  // ------------------------------------------------------ rollback handlers --

  ctx.onRollback('course.delete', ({ courseId }) => {
    if (!store.getCourse(courseId)) return { skipped: true, reason: 'course already gone' };
    store.deleteCourse(courseId);
    return { removedCourseId: courseId };
  });

  ctx.onRollback('course.remove-book', ({ courseId, bookId }) => {
    store.removeBookFromCourse(courseId, bookId);
    return { courseId, removedBookId: bookId };
  });

  ctx.onRollback('course.reorder', ({ courseId, bookIds }) => {
    store.reorderCourseBooks(courseId, bookIds);
    return { courseId, order: bookIds };
  });

  ctx.onRollback('course.set-completed', ({ courseId, bookId, completed }) => {
    store.setBookCompleted('course', courseId, bookId, completed);
    return { courseId, bookId, completed };
  });

  ctx.onRollback('course.restore', ({ courseId, fields }) => {
    store.updateCourse(courseId, fields);
    return { courseId, restored: fields };
  });
}

function shapeCourse(course) {
  if (!course) return null;
  return {
    id: Number(course.id),
    title: course.title || '',
    description: course.description || null,
    categoryId: idOrNull(course.categoryId),
    icon: course.icon || null,
    color: course.color || null,
    sortOrder: course.sortOrder != null ? Number(course.sortOrder) : null,
    bookCount: course.bookCount != null ? Number(course.bookCount) : null,
    progress: course.progress
      ? {
          total: Number(course.progress.total) || 0,
          completed: Number(course.progress.completed) || 0,
          inProgress: Number(course.progress.inProgress) || 0,
          remaining: Number(course.progress.remaining) || 0,
          percent: Number(course.progress.percent) || 0
        }
      : null,
    createdAt: course.createdAt || null,
    updatedAt: course.updatedAt || null,
    lastOpenedAt: course.lastOpenedAt || null
  };
}

function shapeCourseBooks(rows) {
  return (rows || []).map((entry) => ({
    bookId: Number(entry.bookId),
    position: Number(entry.position) || 0,
    section: entry.section || null,
    completed: Boolean(entry.completed),
    percent: entry.percent == null ? 0 : Number(entry.percent),
    lastPage: entry.lastPage == null ? null : Number(entry.lastPage),
    title: entry.book ? entry.book.title : null,
    author: entry.book ? entry.book.author : null,
    pageCount: entry.book && entry.book.pageCount != null ? Number(entry.book.pageCount) : null
  }));
}

function idOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

module.exports = { registerCourseTools, shapeCourse, shapeCourseBooks };
