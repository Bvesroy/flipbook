/* ============================================================================
   Feature 48 — Advanced bookmarks: service / composition root.

   The service owns sequencing and validation; the store owns SQL and the
   model owns pure rules. Nothing is written to the legacy `bookmarks` or
   `reading_history` tables. Every mutation emits a namespaced event through
   the optional broadcaster supplied by the IPC layer.
   ========================================================================== */
'use strict';

const { asId, asString, fail } = require('../contract');
const model = require('./model');
const { createBookmarkStore } = require('./store');

function copyFields(source, keys) {
  const out = {};
  for (const key of keys) {
    if (source && Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

const FOLDER_FIELDS = ['parentId', 'bookId', 'name', 'color', 'orgKind', 'orgId'];
const LOCATION_FIELDS = ['bookId', 'page', 'chapter', 'section', 'quote', 'rect'];

function mergeBookmarkInput(previous, input) {
  const base = {
    name: previous.name,
    kind: previous.kind,
    color: previous.color,
    page: previous.page,
    chapter: previous.chapter,
    section: previous.section,
    quote: previous.quote,
    note: previous.note,
    rect: previous.rect,
    tags: previous.tags,
    bookId: previous.bookId,
    folderId: previous.folderId,
    orgKind: previous.orgKind,
    orgId: previous.orgId,
    legacyBookmarkId: previous.legacyBookmarkId
  };
  for (const key of Object.keys(input || {})) {
    if (key === 'location' && input.location && typeof input.location === 'object') {
      Object.assign(base, copyFields(input.location, LOCATION_FIELDS));
    } else if (key === 'label') {
      base.name = input.label;
    } else {
      base[key] = input[key];
    }
  }
  return base;
}

function createBookmarkService(ctx = {}) {
  const { db, app, settings, ai, log } = ctx;
  const store = createBookmarkStore({ db, now: ctx.now, log });
  let broadcast = typeof ctx.broadcast === 'function' ? ctx.broadcast : null;

  function emit(op, payload) {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(`batch5:bookmarks:${op}`, payload || {});
    } catch (err) {
      if (typeof log === 'function') log(`bookmark broadcast failed: ${err && err.message}`);
    }
  }

  function hydrateBookmark(row) {
    return model.hydrateBookmark(row);
  }

  function allFolders() {
    return store.listFolderRows({}).map(model.hydrateFolder);
  }

  function folders(filters = {}) {
    const src = filters && typeof filters === 'object' ? filters : {};
    const rows = store.listFolderRows({
      bookId: asId(src.bookId, 'bookId'),
      parentId: asId(src.parentId, 'parentId'),
      orgKind: src.orgKind,
      orgId: src.orgId
    });
    return rows.map(model.hydrateFolder);
  }

  function folderTree(filters = {}) {
    return model.folderTree(folders(filters));
  }

  function get(id) {
    const row = store.getBookmark(asId(id, 'id'));
    if (!row) throw fail(`bookmark ${id} not found`, 'ENOENT');
    return hydrateBookmark(row);
  }

  function list(query) {
    const q = model.normalizeQuery(query);
    const folderList = allFolders();
    let folderIds;
    if (q.folderId != null) {
      folderIds = q.includeDescendants ? model.folderDescendants(folderList, q.folderId) : [q.folderId];
      if (!folderIds.length) folderIds = [q.folderId];
    }
    const rows = store.listBookmarkRows({
      bookmarkId: q.bookmarkId,
      bookId: q.bookId,
      kind: q.kind,
      orgKind: q.orgKind,
      orgId: q.orgId,
      folderIds,
      folderId: q.folderId != null && !q.includeDescendants ? q.folderId : null
    });
    const items = rows.map(hydrateBookmark).filter((bookmark) => model.matchesQuery(bookmark, q));
    items.sort((a, b) => model.compareBookmarks(a, b, q.sort));
    return q.limit === 0 ? items : items.slice(q.offset, q.offset + q.limit);
  }

  function search(query) {
    return list(Object.assign({}, query && typeof query === 'object' ? query : {}, { limit: (query && query.limit) || 200 }));
  }

  function upsertFolder(input) {
    const rec = model.normalizeFolder(input);
    const existingFolders = allFolders();
    const id = asId(input && input.id, 'id');
    if (id != null) {
      const current = store.getFolder(id);
      if (!current) throw fail(`folder ${id} not found`, 'ENOENT');
      if (rec.parentId != null) {
        if (!store.getFolder(rec.parentId)) throw fail(`parent folder ${rec.parentId} not found`, 'ENOENT');
        if (model.wouldCreateCycle(existingFolders, id, rec.parentId)) throw fail('folder nesting would create a cycle', 'EINVAL');
      }
      const merged = Object.assign({}, model.hydrateFolder(current), copyFields(input, FOLDER_FIELDS));
      const next = model.normalizeFolder(merged);
      const row = store.updateFolder(id, next);
      emit('folder-upserted', { folder: model.hydrateFolder(row) });
      return model.hydrateFolder(row);
    }
    if (rec.parentId != null && !store.getFolder(rec.parentId)) throw fail(`parent folder ${rec.parentId} not found`, 'ENOENT');
    const newId = store.insertFolder(rec);
    const result = model.hydrateFolder(store.getFolder(newId));
    emit('folder-upserted', { folder: result });
    return result;
  }

  function removeFolder(id) {
    const folderId = asId(id, 'id');
    const current = store.getFolder(folderId);
    if (!current) throw fail(`folder ${folderId} not found`, 'ENOENT');
    const parentId = current.parent_id == null ? null : current.parent_id;
    store.clearBookmarkFolder(folderId);
    store.reparentChildren(folderId, parentId);
    store.deleteFolder(folderId);
    emit('folder-removed', { id: folderId });
    return { id: folderId, removed: true, parentId };
  }

  function upsert(input) {
    const src = input && typeof input === 'object' ? input : null;
    if (!src) throw fail('bookmark input is required', 'EINVAL');
    const id = asId(src.id, 'id');
    let rec;
    if (id != null) {
      const current = store.getBookmark(id);
      if (!current) throw fail(`bookmark ${id} not found`, 'ENOENT');
      rec = model.normalizeBookmark(mergeBookmarkInput(model.hydrateBookmark(current), src));
    } else {
      rec = model.normalizeBookmark(src);
    }
    if (rec.folderId != null && !store.getFolder(rec.folderId)) {
      throw fail(`folder ${rec.folderId} not found`, 'ENOENT');
    }
    const resultId = id != null ? (store.updateBookmark(id, rec) ? id : null) : store.insertBookmark(rec);
    if (resultId == null) throw fail(`bookmark ${id} not found`, 'ENOENT');
    const result = model.hydrateBookmark(store.getBookmark(resultId));
    emit('upserted', { bookmark: result });
    return result;
  }

  function remove(id) {
    const bookmarkId = asId(id, 'id');
    const removed = store.deleteBookmark(bookmarkId);
    if (!removed) throw fail(`bookmark ${bookmarkId} not found`, 'ENOENT');
    emit('removed', { id: bookmarkId });
    return { id: bookmarkId, removed: true };
  }

  function resolveTarget(src) {
    const targetId = asId(src.bookmarkId == null ? (src.id == null ? src.targetId : src.id) : src.bookmarkId, 'bookmarkId');
    if (targetId != null) {
      const row = store.getBookmark(targetId);
      if (!row) throw fail(`bookmark ${targetId} not found`, 'ENOENT');
      const bookmark = model.hydrateBookmark(row);
      const bookId = bookmark.bookId == null ? asId(src.bookId, 'bookId') : bookmark.bookId;
      if (bookId == null) throw fail('navigate requires a bookId', 'EINVAL');
      return {
        bookmark,
        bookId,
        page: bookmark.page == null ? (asId(src.page, 'page') || 1) : bookmark.page,
        location: model.bookmarkLocation(bookmark)
      };
    }
    const bookId = asId(src.bookId, 'bookId');
    if (bookId == null) throw fail('navigate requires a bookmarkId or bookId', 'EINVAL');
    const page = asId(src.page, 'page') || 1;
    const location = {
      bookId,
      page,
      chapter: asString(src.chapter, 'chapter', 500),
      section: asString(src.section, 'section', 500),
      quote: null,
      rect: null,
      note: null
    };
    return { bookmark: null, bookId, page, location };
  }

  function navigate(input) {
    const src = input && typeof input === 'object' ? input : {};
    const fromId = asId(src.fromId, 'fromId');
    let from = null;
    if (fromId != null) {
      const fromRow = store.getBookmark(fromId);
      if (!fromRow) throw fail(`bookmark ${fromId} not found`, 'ENOENT');
      from = model.hydrateBookmark(fromRow);
    }
    const target = resolveTarget(src);
    const toId = target.bookmark ? target.bookmark.id : null;
    const visitRow = store.insertVisit({
      bookId: target.bookId,
      bookmarkId: toId,
      page: target.page,
      visitedAt: src.visitedAt
    });
    const positionRow = store.setPositionRow({
      bookId: target.bookId,
      page: target.page,
      chapter: target.location.chapter,
      section: target.location.section,
      bookmarkId: toId
    });
    let link = null;
    if (from && toId != null && from.id !== toId) {
      link = model.hydrateLink(store.insertLinkRow({
        fromId: from.id,
        toId,
        label: asString(src.label, 'label', 200)
      }));
    }
    const payload = {
      from: from ? model.bookmarkLocation(from) : null,
      location: target.location,
      bookmark: target.bookmark,
      visitId: visitRow,
      link,
      lastPosition: model.hydratePosition(positionRow)
    };
    emit('navigated', payload);
    return payload;
  }

  function history(filters = {}) {
    const src = filters && typeof filters === 'object' ? filters : {};
    const rows = store.listVisitRows({
      bookId: asId(src.bookId, 'bookId'),
      bookmarkId: asId(src.bookmarkId, 'bookmarkId'),
      since: src.since == null ? null : String(src.since),
      limit: src.limit == null ? 500 : Number(src.limit)
    });
    return rows.map((row) => {
      const visit = model.hydrateVisit(row);
      visit.bookmark = row.bookmark_id == null ? null : model.hydrateBookmark(store.getBookmark(row.bookmark_id));
      return visit;
    });
  }

  function recent(filters = {}) {
    const src = filters && typeof filters === 'object' ? filters : {};
    const limit = src.limit == null ? 20 : Number(src.limit);
    if (!Number.isFinite(limit) || limit < 0) throw fail('limit must be non-negative', 'EINVAL');
    const rows = store.listVisitRows({
      bookId: asId(src.bookId, 'bookId'),
      limit: Math.max(limit * 5, 50)
    });
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const key = `${row.book_id == null ? 'null' : row.book_id}:${row.page}:${row.bookmark_id == null ? 'null' : row.bookmark_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const visit = model.hydrateVisit(row);
      visit.bookmark = row.bookmark_id == null ? null : model.hydrateBookmark(store.getBookmark(row.bookmark_id));
      out.push(visit);
      if (out.length >= limit) break;
    }
    return out;
  }

  function lastPosition(filters = {}) {
    const bookId = asId(filters && filters.bookId, 'bookId');
    if (bookId == null) throw fail('bookId is required', 'EINVAL');
    return model.hydratePosition(store.getPositionRow(bookId));
  }

  function setLastPosition(input) {
    const rec = model.normalizePosition(input);
    const row = store.setPositionRow(rec);
    const result = model.hydratePosition(row);
    emit('position-saved', { position: result });
    return result;
  }

  function links(filters = {}) {
    const src = filters && typeof filters === 'object' ? filters : {};
    const rows = store.listLinkRows({
      bookmarkId: asId(src.bookmarkId, 'bookmarkId'),
      fromId: asId(src.fromId, 'fromId'),
      toId: asId(src.toId, 'toId')
    });
    return rows.map((row) => {
      const link = model.hydrateLink(row);
      link.from = model.hydrateBookmark(store.getBookmark(row.from_id));
      link.to = model.hydrateBookmark(store.getBookmark(row.to_id));
      return link;
    });
  }

  function link(input) {
    const rec = model.normalizeLink(input);
    if (!store.getBookmark(rec.fromId)) throw fail(`bookmark ${rec.fromId} not found`, 'ENOENT');
    if (!store.getBookmark(rec.toId)) throw fail(`bookmark ${rec.toId} not found`, 'ENOENT');
    const result = model.hydrateLink(store.insertLinkRow(rec));
    emit('linked', { link: result });
    return result;
  }

  function unlink(input) {
    const src = input && typeof input === 'object' ? input : {};
    const id = asId(src.id, 'id');
    let removed = 0;
    if (id != null) {
      removed = store.deleteLinkById(id);
    } else {
      const rec = model.normalizeLink(src);
      const existing = store.getLinkRow(rec.fromId, rec.toId);
      if (existing) removed = store.deleteLinkById(existing.id);
    }
    if (!removed) throw fail('link not found', 'ENOENT');
    emit('unlinked', { id: id || null });
    return { removed: true };
  }

  function legacy(filters = {}) {
    const src = filters && typeof filters === 'object' ? filters : {};
    return store.listLegacyRows({ bookId: asId(src.bookId, 'bookId') }).map((row) => ({
      id: row.id,
      bookId: row.book_id,
      page: row.page,
      label: row.label == null ? null : row.label,
      createdAt: row.created_at,
      readOnly: true
    }));
  }

  return {
    store,
    model,
    list,
    get,
    search,
    upsert,
    remove,
    folders,
    folderTree,
    upsertFolder,
    removeFolder,
    navigate,
    history,
    recent,
    lastPosition,
    setLastPosition,
    links,
    link,
    unlink,
    legacy,
    setBroadcaster(fn) {
      broadcast = typeof fn === 'function' ? fn : null;
    }
  };
}

module.exports = { createBookmarkService };
