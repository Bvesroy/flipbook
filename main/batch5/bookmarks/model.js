/* ============================================================================
   Feature 48 — Advanced bookmarks & reading navigation: pure model.

   Everything here is dependency-free apart from the shared batch5 helpers.
   No database, no clock, no Electron. The store layer persists the records
   this module produces; the service layer sequences them. Keeping the rules
   here means the ordering, filtering, tag matching and folder-cycle decisions
   can be exercised against fixed inputs rather than against a live library.

   Important boundary: this module never touches the legacy `bookmarks` table.
   The read-only bridge in the store is the only code that reads it.
   ========================================================================== */
'use strict';

const { asId, asString, asJson, clamp, fail } = require('../contract');

const KINDS = Object.freeze(['chapter', 'equation', 'figure', 'reference', 'page']);
const ORG_KINDS = Object.freeze(['subject', 'course', 'project', 'research-topic']);
const SORTS = Object.freeze(['created', 'updated', 'name', 'page']);

const MAX_NAME = 200;
const MAX_TEXT = 20000;
const MAX_TAG_LEN = 64;
const MAX_TAGS = 32;
const MAX_PAGE = 1000000;
const COLOR_RE = /^(#[0-9a-f]{3,8}|[a-z][a-z0-9-]{0,30})$/i;

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail(`${label || 'input'} must be an object`, 'EINVAL');
  }
  return value;
}

function requireString(value, label, max) {
  const s = asString(value, label, max);
  if (!s) throw fail(`${label || 'value'} is required`, 'EINVAL');
  return s;
}

/** Notes and quotations keep their line breaks; only their length is capped. */
function optionalText(value, max) {
  if (value == null) return null;
  if (typeof value !== 'string') throw fail('text must be a string', 'EINVAL');
  const s = value.trim();
  return s ? s.slice(0, max || MAX_TEXT) : null;
}

function optionalPage(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > MAX_PAGE) {
    throw fail(`page must be an integer between 1 and ${MAX_PAGE}`, 'EINVAL');
  }
  return Math.round(n);
}

function requiredPage(value, label) {
  const n = optionalPage(value);
  if (n == null) throw fail(`${label || 'page'} is required`, 'EINVAL');
  return n;
}

function requiredId(value, label) {
  const id = asId(value, label);
  if (id == null) throw fail(`${label || 'id'} is required`, 'EINVAL');
  return id;
}

function normalizeColor(value) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (s.length > 32 || !COLOR_RE.test(s)) throw fail('invalid color', 'EINVAL');
  return s;
}

function normalizeKind(value) {
  if (value == null || value === '') return 'page';
  const s = String(value).toLowerCase();
  if (!KINDS.includes(s)) throw fail(`kind must be one of ${KINDS.join('|')}`, 'EINVAL');
  return s;
}

function normalizeOrgKind(value) {
  if (value == null || value === '') return 'subject';
  const s = String(value).toLowerCase();
  if (!ORG_KINDS.includes(s)) throw fail(`orgKind must be one of ${ORG_KINDS.join('|')}`, 'EINVAL');
  return s;
}

function normalizeTags(value) {
  if (value == null) return [];
  const arr = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  const seen = new Set();
  for (const entry of arr) {
    const tag = asString(entry, 'tag', MAX_TAG_LEN);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Page coordinates are normalized 0..1 relative to the ORIGINAL PDF page. */
function normalizeRect(value) {
  if (value == null) return null;
  const src = requireObject(value, 'rect');
  const x = clamp(src.x, 0, 1, null);
  const y = clamp(src.y, 0, 1, null);
  const w = clamp(src.w == null ? src.width : src.w, 0, 1, null);
  const h = clamp(src.h == null ? src.height : src.h, 0, 1, null);
  if (x == null || y == null || w == null || h == null) return null;
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}

function normalizeBookmark(input) {
  const src = requireObject(input, 'bookmark');
  const location = src.location && typeof src.location === 'object' ? src.location : src;
  return {
    name: requireString(src.name == null ? src.label : src.name, 'name', MAX_NAME),
    kind: normalizeKind(src.kind),
    color: normalizeColor(src.color),
    page: optionalPage(location.page == null ? src.page : location.page),
    chapter: asString(location.chapter == null ? src.chapter : location.chapter, 'chapter', 500),
    section: asString(location.section == null ? src.section : location.section, 'section', 500),
    quote: optionalText(location.quote == null ? src.quote : location.quote, MAX_TEXT),
    note: optionalText(src.note, MAX_TEXT),
    rect: normalizeRect(location.rect),
    tags: normalizeTags(src.tags),
    bookId: asId(src.bookId == null ? location.bookId : src.bookId, 'bookId'),
    folderId: asId(src.folderId, 'folderId'),
    orgKind: normalizeOrgKind(src.orgKind),
    orgId: asString(src.orgId, 'orgId', 200)
  };
}

function normalizeFolder(input) {
  const src = requireObject(input, 'folder');
  return {
    name: requireString(src.name, 'name', MAX_NAME),
    parentId: asId(src.parentId, 'parentId'),
    bookId: asId(src.bookId, 'bookId'),
    color: normalizeColor(src.color),
    orgKind: normalizeOrgKind(src.orgKind),
    orgId: asString(src.orgId, 'orgId', 200)
  };
}

function normalizeVisit(input) {
  const src = requireObject(input, 'visit');
  return {
    bookId: requiredId(src.bookId, 'bookId'),
    bookmarkId: asId(src.bookmarkId, 'bookmarkId'),
    page: requiredPage(src.page, 'page'),
    visitedAt: src.visitedAt == null ? null : String(src.visitedAt).slice(0, 60)
  };
}

function normalizePosition(input) {
  const src = requireObject(input, 'position');
  return {
    bookId: requiredId(src.bookId, 'bookId'),
    page: requiredPage(src.page, 'page'),
    chapter: asString(src.chapter, 'chapter', 500),
    section: asString(src.section, 'section', 500),
    bookmarkId: asId(src.bookmarkId, 'bookmarkId')
  };
}

function normalizeLink(input) {
  const src = requireObject(input, 'link');
  const fromId = requiredId(src.fromId == null ? src.from : src.fromId, 'fromId');
  const toId = requiredId(src.toId == null ? src.to : src.toId, 'toId');
  if (fromId === toId) throw fail('a bookmark cannot link to itself', 'EINVAL');
  return {
    fromId,
    toId,
    label: asString(src.label, 'label', 200)
  };
}

function normalizeQuery(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const sort = src.sort == null ? 'created' : String(src.sort).toLowerCase();
  if (!SORTS.includes(sort)) throw fail(`sort must be one of ${SORTS.join('|')}`, 'EINVAL');
  const limit = src.limit == null ? 200 : Number(src.limit);
  const offset = src.offset == null ? 0 : Number(src.offset);
  if (!Number.isFinite(limit) || limit < 0 || limit > 5000) throw fail('limit must be 0..5000', 'EINVAL');
  if (!Number.isFinite(offset) || offset < 0) throw fail('offset must be non-negative', 'EINVAL');
  const q = src.q == null ? null : src.q;
  if (q != null && typeof q !== 'string') throw fail('q must be a string', 'EINVAL');
  return {
    bookmarkId: asId(src.bookmarkId, 'bookmarkId'),
    bookId: asId(src.bookId, 'bookId'),
    folderId: asId(src.folderId, 'folderId'),
    kind: src.kind == null ? null : normalizeKind(src.kind),
    orgKind: src.orgKind == null ? null : normalizeOrgKind(src.orgKind),
    orgId: asString(src.orgId, 'orgId', 200),
    tag: src.tag == null ? null : asString(src.tag, 'tag', MAX_TAG_LEN),
    tags: normalizeTags(src.tags),
    q: q == null ? null : q.slice(0, 200),
    includeDescendants: src.includeDescendants !== false,
    sort,
    limit: Math.trunc(limit),
    offset: Math.trunc(offset)
  };
}

/* ------------------------------------------------------------------ hydration */

function hydrateBookmark(row) {
  if (!row) return null;
  return {
    id: row.id,
    bookId: row.book_id == null ? null : row.book_id,
    folderId: row.folder_id == null ? null : row.folder_id,
    name: row.name,
    kind: row.kind,
    color: row.color == null ? null : row.color,
    page: row.page == null ? null : row.page,
    chapter: row.chapter == null ? null : row.chapter,
    section: row.section == null ? null : row.section,
    quote: row.quote == null ? null : row.quote,
    note: row.note == null ? null : row.note,
    rect: asJson(row.rect_json, null),
    tags: asJson(row.tags_json, []),
    orgKind: row.org_kind,
    orgId: row.org_id == null ? null : row.org_id,
    legacyBookmarkId: row.legacy_bookmark_id == null ? null : row.legacy_bookmark_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at == null ? null : row.updated_at
  };
}

function hydrateFolder(row) {
  if (!row) return null;
  return {
    id: row.id,
    parentId: row.parent_id == null ? null : row.parent_id,
    bookId: row.book_id == null ? null : row.book_id,
    name: row.name,
    color: row.color == null ? null : row.color,
    orgKind: row.org_kind,
    orgId: row.org_id == null ? null : row.org_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at == null ? null : row.updated_at
  };
}

function hydrateVisit(row) {
  if (!row) return null;
  return {
    id: row.id,
    bookId: row.book_id == null ? null : row.book_id,
    bookmarkId: row.bookmark_id == null ? null : row.bookmark_id,
    page: row.page,
    visitedAt: row.visited_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at == null ? null : row.updated_at
  };
}

function hydratePosition(row) {
  if (!row) return null;
  return {
    id: row.id,
    bookId: row.book_id,
    page: row.page,
    chapter: row.chapter == null ? null : row.chapter,
    section: row.section == null ? null : row.section,
    bookmarkId: row.bookmark_id == null ? null : row.bookmark_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at == null ? null : row.updated_at
  };
}

function hydrateLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    fromId: row.from_id,
    toId: row.to_id,
    label: row.label == null ? null : row.label,
    createdAt: row.created_at,
    updatedAt: row.updated_at == null ? null : row.updated_at
  };
}

/* --------------------------------------------------------------- pure queries */

function folderDescendants(folders, rootId) {
  if (rootId == null) return [];
  const out = [];
  const seen = new Set([rootId]);
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    out.push(id);
    for (const folder of folders) {
      if (folder.parentId === id && !seen.has(folder.id)) {
        seen.add(folder.id);
        stack.push(folder.id);
      }
    }
  }
  return out;
}

function wouldCreateCycle(folders, id, parentId) {
  if (id == null || parentId == null) return false;
  if (id === parentId) return true;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set([id]);
  let cursor = parentId;
  while (cursor != null && byId.has(cursor)) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = byId.get(cursor).parentId;
  }
  return false;
}

function folderTree(folders) {
  const nodes = folders.map((folder) => Object.assign({}, folder, { children: [] }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const roots = [];
  for (const node of nodes) {
    const parent = node.parentId != null ? byId.get(node.parentId) : null;
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function bookmarkLocation(bookmark) {
  if (!bookmark) return null;
  return {
    bookId: bookmark.bookId == null ? null : bookmark.bookId,
    page: bookmark.page == null ? null : bookmark.page,
    chapter: bookmark.chapter == null ? null : bookmark.chapter,
    section: bookmark.section == null ? null : bookmark.section,
    quote: bookmark.quote == null ? null : bookmark.quote,
    rect: bookmark.rect || null,
    note: bookmark.note == null ? null : bookmark.note
  };
}

function searchHaystack(bookmark) {
  return [
    bookmark.name,
    bookmark.kind,
    bookmark.chapter,
    bookmark.section,
    bookmark.quote,
    bookmark.note,
    bookmark.orgKind,
    bookmark.orgId,
    Array.isArray(bookmark.tags) ? bookmark.tags.join(' ') : ''
  ].filter((part) => part != null && part !== '').join(' ').toLowerCase();
}

function matchesQuery(bookmark, query) {
  if (!bookmark) return false;
  if (query.bookmarkId != null && bookmark.id !== query.bookmarkId) return false;
  if (query.kind && bookmark.kind !== query.kind) return false;
  if (query.orgKind && bookmark.orgKind !== query.orgKind) return false;
  if (query.orgId && bookmark.orgId !== query.orgId) return false;
  const tags = (bookmark.tags || []).map((tag) => String(tag).toLowerCase());
  if (query.tag && !tags.includes(query.tag.toLowerCase())) return false;
  if (query.tags.length && !query.tags.every((tag) => tags.includes(tag.toLowerCase()))) return false;
  if (query.q) {
    const haystack = searchHaystack(bookmark);
    if (!query.q.toLowerCase().trim().split(/\s+/).filter(Boolean).every((token) => haystack.includes(token))) {
      return false;
    }
  }
  return true;
}

function compareBookmarks(a, b, sort) {
  if (sort === 'name') return String(a.name).localeCompare(String(b.name)) || (a.id - b.id);
  if (sort === 'page') return (a.page == null ? Number.MAX_SAFE_INTEGER : a.page) -
    (b.page == null ? Number.MAX_SAFE_INTEGER : b.page) || (a.id - b.id);
  if (sort === 'updated') return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')) || (b.id - a.id);
  return String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || (b.id - a.id);
}

module.exports = {
  KINDS,
  ORG_KINDS,
  SORTS,
  MAX_TAGS,
  normalizeBookmark,
  normalizeFolder,
  normalizeVisit,
  normalizePosition,
  normalizeLink,
  normalizeQuery,
  hydrateBookmark,
  hydrateFolder,
  hydrateVisit,
  hydratePosition,
  hydrateLink,
  folderDescendants,
  wouldCreateCycle,
  folderTree,
  bookmarkLocation,
  matchesQuery,
  compareBookmarks,
  normalizeRect,
  normalizeTags
};
