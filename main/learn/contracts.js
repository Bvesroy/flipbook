/* ============================================================================
   Learn contracts.

   One file owns the shape of every Learn entity and the rules a value must
   satisfy before it reaches SQLite. The IPC layer calls these validators, the
   store trusts their output, and the transfer layer imports through the same
   door, so a hand-edited export cannot write a half-valid row.

   Nothing here is decorative: each rule is enforced somewhere below.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');

const BUNDLE_FORMAT = 'FLIPBOOK_LEARN';
const BUNDLE_VERSION = '1.0.0';

const SCOPES = Object.freeze(['all', 'folders', 'courses', 'folder', 'course']);
const SCOPE_TYPES = Object.freeze(['course', 'folder', 'category']);
const COVER_KINDS = Object.freeze(['preset', 'custom']);
const LAYOUTS = Object.freeze(['grid', 'list']);
const SORT_MODES = Object.freeze(['custom', 'title', 'date', 'progress']);

/** Cover presets are painted in CSS; the row stores only the id. */
const COVER_PRESETS = Object.freeze([
  'nebula',
  'orbit',
  'quantum',
  'circuit',
  'blueprint',
  'atlas',
  'manuscript',
  'graphite',
  'solar',
  'ember',
  'tide',
  'forest'
]);

const ICON_FALLBACK = 'book';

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

function id(value, field = 'id') {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${field} must be a positive integer`);
  return Math.trunc(n);
}

function optionalId(value, field = 'id') {
  if (value == null || value === '') return null;
  return id(value, field);
}

function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function position(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function oneOf(value, allowed, field, { fallback = null } = {}) {
  if (value == null || value === '') return fallback;
  const s = String(value);
  if (!allowed.includes(s)) throw new Error(`${field} must be one of ${allowed.join(', ')}`);
  return s;
}

function color(value) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s.toLowerCase();
  if (COVER_PRESETS.includes(s)) return s;
  throw new Error('color must be a hex value such as #4c6ef5 or a preset id');
}

function icon(value) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (!/^[a-z0-9-]{1,40}$/i.test(s)) throw new Error('icon must be an icon key');
  return s;
}

function coverPreset(value) {
  if (value == null || value === '') return null;
  const s = String(value);
  if (!COVER_PRESETS.includes(s)) throw new Error('cover preset is not one of the bundled presets');
  return s;
}

function coverKind(value, coverPath, preset) {
  if (coverPath) return 'custom';
  return oneOf(value, COVER_KINDS, 'coverKind', { fallback: preset ? 'preset' : 'preset' });
}

function normalizeCategory(input = {}) {
  return {
    name: text(input.name, { max: 120, required: true, field: 'name' }),
    description: text(input.description, { max: 600, field: 'description' }),
    icon: icon(input.icon),
    color: color(input.color),
    sortOrder: position(input.sortOrder, 0)
  };
}

function normalizeFolder(input = {}) {
  const preset = coverPreset(input.coverPreset);
  const coverPath = text(input.coverPath, { max: 2000, field: 'coverPath' });
  return {
    name: text(input.name, { max: 160, required: true, field: 'name' }),
    parentId: optionalId(input.parentId, 'parentId'),
    categoryId: optionalId(input.categoryId, 'categoryId'),
    description: text(input.description, { max: 1200, field: 'description' }),
    icon: icon(input.icon),
    color: color(input.color),
    coverPath,
    coverKind: coverKind(input.coverKind, coverPath, preset),
    coverPreset: preset,
    layout: oneOf(input.layout, LAYOUTS, 'layout', { fallback: 'grid' }),
    sortMode: oneOf(input.sortMode, SORT_MODES, 'sortMode', { fallback: 'custom' })
  };
}

function normalizeCourse(input = {}) {
  const preset = coverPreset(input.coverPreset);
  const coverPath = text(input.coverPath, { max: 2000, field: 'coverPath' });
  return {
    title: text(input.title, { max: 200, required: true, field: 'title' }),
    description: text(input.description, { max: 2000, field: 'description' }),
    icon: icon(input.icon),
    color: color(input.color),
    categoryId: optionalId(input.categoryId, 'categoryId'),
    coverPath,
    coverKind: coverKind(input.coverKind, coverPath, preset),
    coverPreset: preset
  };
}

function normalizeSection(value) {
  return text(value, { max: 160, field: 'section' });
}

/** Entity → wire shape. The renderer only ever sees this shape. */
function mapCategory(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description || null,
    icon: row.icon || null,
    color: row.color || null,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    bookCount: row.book_count == null ? 0 : Number(row.book_count),
    folderCount: row.folder_count == null ? 0 : Number(row.folder_count)
  };
}

function mapFolder(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    parentId: row.parent_id == null ? null : Number(row.parent_id),
    categoryId: row.category_id == null ? null : Number(row.category_id),
    description: row.description || null,
    icon: row.icon || null,
    color: row.color || null,
    coverPath: row.cover_path || null,
    coverKind: row.cover_kind || 'preset',
    coverPreset: row.cover_preset || null,
    sortOrder: Number(row.sort_order) || 0,
    layout: row.layout || 'grid',
    sortMode: row.sort_mode || 'custom',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at || null,
    bookCount: row.book_count == null ? Number(row.direct_book_count || 0) : Number(row.book_count),
    directBookCount: row.direct_book_count == null ? null : Number(row.direct_book_count),
    depth: row.depth == null ? 0 : Number(row.depth)
  };
}

function mapCourse(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description || null,
    icon: row.icon || null,
    color: row.color || null,
    categoryId: row.category_id == null ? null : Number(row.category_id),
    coverPath: row.cover_path || null,
    coverKind: row.cover_kind || 'preset',
    coverPreset: row.cover_preset || null,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at || null,
    bookCount: row.book_count == null ? Number(row.direct_book_count || 0) : Number(row.book_count),
    directBookCount: row.direct_book_count == null ? null : Number(row.direct_book_count)
  };
}

function mapBook(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    author: row.author || null,
    coverPath: row.cover_path || null,
    pageCount: row.page_count == null ? null : Number(row.page_count),
    lastPage: row.last_page == null ? null : Number(row.last_page),
    lastOpenedAt: row.last_opened_at || null,
    format: row.format || 'pdf',
    origin: row.origin || 'local',
    createdAt: row.created_at || null
  };
}

function mapCourseBook(row) {
  return {
    courseId: Number(row.course_id),
    bookId: Number(row.book_id),
    section: row.section || null,
    position: Number(row.position) || 0,
    addedAt: row.added_at,
    completed: !!row.completed,
    completedAt: row.completed_at || null,
    percent: row.percent == null ? 0 : Number(row.percent),
    lastPage: row.progress_page == null ? null : Number(row.progress_page),
    book: {
      id: Number(row.book_id),
      title: row.book_title || '',
      author: row.book_author || null,
      coverPath: row.book_cover_path || null,
      pageCount: row.book_page_count == null ? null : Number(row.book_page_count),
      lastPage: row.book_last_page == null ? null : Number(row.book_last_page),
      lastOpenedAt: row.book_last_opened_at || null,
      format: row.book_format || 'pdf',
      origin: row.book_origin || 'local',
      createdAt: row.book_created_at || null
    }
  };
}

function mapProgress(row) {
  if (!row) return null;
  return {
    scopeType: row.scope_type,
    scopeId: Number(row.scope_id),
    bookId: Number(row.book_id),
    completed: !!row.completed,
    completedAt: row.completed_at || null,
    lastPage: row.last_page == null ? null : Number(row.last_page),
    pageCount: row.page_count == null ? null : Number(row.page_count),
    percent: row.percent == null ? 0 : Number(row.percent),
    updatedAt: row.updated_at
  };
}

/**
 * Stable, deterministic key for a book reference inside an export. Using the
 * content identity (path + title) rather than the database id means a Learn
 * bundle restores onto a library that re-imported the same files and received
 * fresh row ids.
 */
function bookKey(book) {
  if (!book) return null;
  const basis = `${book.title || ''}\u0000${book.path || book.origin || ''}\u0000${book.page_count || 0}`;
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

module.exports = {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  SCOPES,
  SCOPE_TYPES,
  COVER_KINDS,
  COVER_PRESETS,
  LAYOUTS,
  SORT_MODES,
  ICON_FALLBACK,
  text,
  id,
  optionalId,
  bool,
  position,
  oneOf,
  color,
  icon,
  coverPreset,
  normalizeCategory,
  normalizeFolder,
  normalizeCourse,
  normalizeSection,
  mapCategory,
  mapFolder,
  mapCourse,
  mapBook,
  mapCourseBook,
  mapProgress,
  bookKey
};
