/* ============================================================================
   Journal store.

   Journals are documents the reader owns, not rows in the library database.
   Each one is a single JSON file under `<userData>/journals/<id>.json` plus an
   index file the list view reads without opening every journal.

   Why files and not SQLite:

     * a journal is written while the reader is drawing, so a save must not
       block on a database lock held by the library indexer;
     * a journal is portable — the file is the document, so export is a copy;
     * a crash mid-save must leave the previous version intact, which an atomic
       rename gives for free.

   Nothing here touches Electron, the DOM or the network. The store takes a
   directory and can therefore be tested against a temp folder.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const schema = require('./schema');

const INDEX_FILE = 'index.json';
const INDEX_VERSION = 1;

function writesJson(target, data, fsModule = fs) {
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fsModule.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fsModule.renameSync(tmp, target);
  } catch (err) {
    try {
      fsModule.unlinkSync(tmp);
    } catch (_) {
      /* best effort cleanup */
    }
    throw err;
  }
}

function readJson(file, fsModule = fs) {
  try {
    return JSON.parse(fsModule.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function createJournalStore({ dir, fsModule = fs, now = () => new Date().toISOString() } = {}) {
  if (!dir) throw new Error('createJournalStore needs a directory');
  const root = path.resolve(String(dir));
  const pageTextCache = new Map();

  function ensure() {
    fsModule.mkdirSync(root, { recursive: true });
    return root;
  }

  const journalFile = (id) => {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return safeId ? path.join(root, `${safeId}.json`) : null;
  };

  // --------------------------------- index ---------------------------------

  function loadIndex() {
    ensure();
    const raw = readJson(path.join(root, INDEX_FILE), fsModule);
    if (raw && Array.isArray(raw.entries) && raw.version === INDEX_VERSION) return raw;
    return { version: INDEX_VERSION, entries: [] };
  }

  function saveIndex(index) {
    writesJson(path.join(root, INDEX_FILE), index, fsModule);
    return index;
  }

  function summaryOf(journal) {
    return {
      id: journal.id,
      kind: 'journal',
      title: journal.title,
      subtitle: journal.subtitle,
      author: journal.author,
      collection: journal.collection || 'General',
      collections: Array.isArray(journal.collections) ? journal.collections : [],
      notebookType: journal.notebookType || 'standard',
      tags: Array.isArray(journal.tags) ? journal.tags : [],
      pageCount: journal.pageCount,
      paper: journal.paper.type,
      format: journal.format,
      lastPage: journal.lastPage,
      createdAt: journal.createdAt,
      updatedAt: journal.updatedAt,
      lastOpenedAt: journal.lastOpenedAt
    };
  }

  function upsertSummary(journal) {
    const index = loadIndex();
    const summary = summaryOf(journal);
    const at = index.entries.findIndex((entry) => entry.id === journal.id);
    if (at === -1) index.entries.push(summary);
    else index.entries[at] = summary;
    saveIndex(index);
    return summary;
  }

  /** Rebuild the index from the files. Used when the index is missing, older
   *  than the files, or a file was copied in from another machine. */
  function rebuildIndex() {
    ensure();
    const entries = [];
    let files = [];
    try {
      files = fsModule.readdirSync(root).filter((name) => name.endsWith('.json') && name !== INDEX_FILE);
    } catch (_) {
      files = [];
    }
    for (const name of files) {
      const raw = readJson(path.join(root, name), fsModule);
      if (!raw) continue;
      const journal = schema.normalizeJournal(raw);
      entries.push(summaryOf(journal));
    }
    entries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    saveIndex({ version: INDEX_VERSION, entries });
    return entries;
  }

  // --------------------------------- reads ---------------------------------

  function list(options = {}) {
    const query = String(options.query || '').trim().toLowerCase();
    let entries = loadIndex().entries;
    // An index that disagrees with the directory is repaired on read, not
    // reported as an empty journal list.
    if (!entries.length) {
      let count = 0;
      try {
        count = fsModule.readdirSync(root).filter((name) => name.endsWith('.json') && name !== INDEX_FILE).length;
      } catch (_) {
        count = 0;
      }
      if (count) entries = rebuildIndex();
    }
    let result = entries.slice();
    if (options.collection) {
      const targetCollection = String(options.collection).trim();
      result = result.filter(
        (entry) =>
          (entry.collection || 'General') === targetCollection ||
          (Array.isArray(entry.collections) && entry.collections.includes(targetCollection))
      );
    }
    if (query) {
      result = result.filter((entry) => {
        const tagText = Array.isArray(entry.tags) ? entry.tags.join(' ') : '';
        const colText = Array.isArray(entry.collections) ? entry.collections.join(' ') : '';
        const haystack = `${entry.title} ${entry.subtitle} ${entry.author} ${entry.collection || ''} ${colText} ${tagText}`.toLowerCase();
        return haystack.includes(query);
      });
    }
    const sort = options.sort === 'title' ? 'title' : options.sort === 'created' ? 'createdAt' : 'updatedAt';
    const order = options.order === 'asc' ? 1 : -1;
    result.sort((a, b) => order * String(a[sort] || '').localeCompare(String(b[sort] || '')));
    const limit = Number(options.limit);
    return Number.isFinite(limit) && limit > 0 ? result.slice(0, limit) : result;
  }

  function get(id) {
    if (!id) return null;
    const file = journalFile(id);
    if (!file) return null;
    const raw = readJson(file, fsModule);
    if (!raw) return null;
    const journal = schema.normalizeJournal(raw);
    if (journal.id !== String(id)) journal.id = String(id);
    return journal;
  }

  function exists(id) {
    return Boolean(get(id));
  }

  // -------------------------------- writes ---------------------------------

  function put(journal, options = {}) {
    ensure();
    // The id belongs to the caller: an update must write the document it was
    // given, never a fresh one, or every save would fork the journal.
    const doc = schema.normalizeJournal(journal, { keepId: true });
    doc.updatedAt = now();
    if (!options.touchOpened) doc.lastOpenedAt = journal.lastOpenedAt || doc.lastOpenedAt || null;
    writesJson(journalFile(doc.id), doc, fsModule);
    upsertSummary(doc);
    pageTextCache.delete(doc.id);
    return doc;
  }

  function create(patch = {}) {
    ensure();
    const doc = schema.createJournal(patch);
    doc.createdAt = now();
    doc.updatedAt = doc.createdAt;
    writesJson(journalFile(doc.id), doc, fsModule);
    upsertSummary(doc);
    return doc;
  }

  function update(id, patch = {}) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    let next = { ...current, ...patch, id: current.id };
    // Pages are authoritative when supplied: a page write must not be merged
    // with the previous stroke list, or deleting a stroke would resurrect it.
    if (patch.pages) next.pages = patch.pages;
    next = schema.normalizeJournal(next);
    return put(next, { touchOpened: Boolean(patch.lastOpenedAt) });
  }

  function remove(id) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const file = journalFile(id);
    let existed = false;
    if (file) {
      try {
        fsModule.unlinkSync(file);
        existed = true;
      } catch (_) {
        existed = false;
      }
    }
    if (safeId) {
      try {
        fsModule.rmSync(path.join(root, 'assets', safeId), { recursive: true, force: true });
      } catch (_) {
        /* best effort cleanup */
      }
      try {
        fsModule.unlinkSync(path.join(root, 'history', `${safeId}.json`));
      } catch (_) {
        /* best effort cleanup */
      }
    }
    const index = loadIndex();
    const before = index.entries.length;
    index.entries = index.entries.filter((entry) => entry.id !== String(id));
    if (index.entries.length !== before) saveIndex(index);
    pageTextCache.delete(String(id));
    return existed;
  }

  function listCollections() {
    const entries = list();
    const seen = new Set();
    for (const entry of entries) {
      seen.add(entry.collection || 'General');
      if (Array.isArray(entry.collections)) {
        for (const col of entry.collections) {
          if (col) seen.add(col);
        }
      }
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b));
  }

  function setCollection(id, collection) {
    const clean = String(collection == null ? '' : collection)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'General';
    return update(id, { collection: clean });
  }

  function duplicate(id, patch = {}) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    return create({
      ...current,
      ...patch,
      id: undefined,
      title: patch.title || `${current.title} copy`,
      bookmarks: current.bookmarks,
      toc: current.toc,
      lastPage: 1
    });
  }

  // ------------------------------ page-level --------------------------------

  function updatePage(id, pageNumber, pagePatch = {}) {
    ensure();
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const index = Math.round(Number(pageNumber)) - 1;
    if (!Number.isFinite(index) || index < 0 || index >= current.pages.length) {
      throw new Error('page out of range');
    }
    const pages = current.pages.slice();
    pages[index] = { ...pages[index], ...pagePatch };
    // A page edit is a document edit: the whole document is normalised, so a
    // bad stroke cannot enter through the page door.
    const next = schema.normalizeJournal({ ...current, pages });
    next.updatedAt = now();
    writesJson(journalFile(next.id), next, fsModule);
    upsertSummary(next);
    pageTextCache.delete(next.id);
    return next.pages[index];
  }

  function reorderPages(id, fromIndex, toIndex) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const rawFrom = Number(fromIndex);
    const rawTo = Number(toIndex);
    if (fromIndex == null || toIndex == null || !Number.isFinite(rawFrom) || !Number.isFinite(rawTo)) {
      throw new Error('page index is required');
    }
    const count = current.pages.length;
    const from = Math.max(0, Math.min(count - 1, Math.trunc(rawFrom)));
    const to = Math.max(0, Math.min(count - 1, Math.trunc(rawTo)));
    if (from === to) return current;

    const order = current.pages.map((_, i) => i + 1);
    const [movedPageNum] = order.splice(from, 1);
    order.splice(to, 0, movedPageNum);

    const newPageForOld = new Map();
    order.forEach((oldPageNum, newIdx) => {
      newPageForOld.set(oldPageNum, newIdx + 1);
    });

    const pages = current.pages.slice();
    const [movedPage] = pages.splice(from, 1);
    pages.splice(to, 0, movedPage);

    const bookmarks = current.bookmarks.map((bm) => ({
      ...bm,
      page: newPageForOld.get(bm.page) || bm.page
    }));
    const recentPages = current.recentPages.map((p) => newPageForOld.get(p) || p);
    const tocEntries = current.toc.map((entry) => ({
      ...entry,
      page: newPageForOld.get(entry.page) || entry.page
    }));
    const lastPage = newPageForOld.get(current.lastPage) || current.lastPage;

    return put({
      ...current,
      pages,
      bookmarks,
      recentPages,
      toc: tocEntries,
      lastPage
    });
  }

  function duplicatePage(id, pageNumber) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const index = Math.round(Number(pageNumber)) - 1;
    if (!Number.isFinite(index) || index < 0 || index >= current.pages.length) {
      throw new Error('page out of range');
    }
    const targetPageNum = index + 1;
    const copy = JSON.parse(JSON.stringify(current.pages[index]));
    copy.id = schema.newId('page');

    const pages = current.pages.slice();
    pages.splice(index + 1, 0, copy);

    const shift = (p) => (p > targetPageNum ? p + 1 : p);
    const bookmarks = current.bookmarks.map((bm) => ({ ...bm, page: shift(bm.page) }));
    const recentPages = current.recentPages.map(shift);
    const tocEntries = current.toc.map((entry) => ({ ...entry, page: shift(entry.page) }));
    const lastPage = shift(current.lastPage);

    return put({
      ...current,
      pages,
      bookmarks,
      recentPages,
      toc: tocEntries,
      lastPage
    });
  }

  function insertPage(id, afterPage = null, pageData = {}) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const count = current.pages.length;
    let insertAt = count;
    if (afterPage != null) {
      const n = Number(afterPage);
      if (!Number.isFinite(n)) throw new Error('invalid afterPage');
      insertAt = Math.max(0, Math.min(count, Math.trunc(n)));
    }
    const rawPage = pageData && typeof pageData === 'object' ? pageData : {};
    const newPage = {
      background: current.paper.type,
      paper: current.paper,
      ...rawPage,
      id: schema.newId('page')
    };

    const pages = current.pages.slice();
    pages.splice(insertAt, 0, newPage);

    const shift = (p) => (p > insertAt ? p + 1 : p);
    const bookmarks = current.bookmarks.map((bm) => ({ ...bm, page: shift(bm.page) }));
    const recentPages = current.recentPages.map(shift);
    const tocEntries = current.toc.map((entry) => ({ ...entry, page: shift(entry.page) }));
    const lastPage = shift(current.lastPage);

    return put({
      ...current,
      pages,
      bookmarks,
      recentPages,
      toc: tocEntries,
      lastPage
    });
  }

  function deletePage(id, pageNumber) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const index = Math.round(Number(pageNumber)) - 1;
    if (!Number.isFinite(index) || index < 0 || index >= current.pages.length) {
      throw new Error('page out of range');
    }

    if (current.pages.length === 1) {
      const only = current.pages[0];
      const emptied = {
        id: only.id,
        background: only.background,
        paper: only.paper,
        decorations: only.decorations
      };
      return put({
        ...current,
        pages: [emptied]
      });
    }

    const targetPageNum = index + 1;
    const pages = current.pages.slice();
    pages.splice(index, 1);

    const shift = (p) => (p > targetPageNum ? p - 1 : p);
    const bookmarks = current.bookmarks
      .filter((bm) => bm.page !== targetPageNum)
      .map((bm) => ({ ...bm, page: shift(bm.page) }));
    const recentPages = current.recentPages
      .filter((p) => p !== targetPageNum)
      .map(shift);
    const tocEntries = current.toc
      .filter((entry) => entry.page !== targetPageNum)
      .map((entry) => ({ ...entry, page: shift(entry.page) }));
    const lastPage = current.lastPage === targetPageNum
      ? Math.min(targetPageNum, pages.length)
      : shift(current.lastPage);

    return put({
      ...current,
      pages,
      bookmarks,
      recentPages,
      toc: tocEntries,
      lastPage
    });
  }

  function markOpened(id, page = null) {
    ensure();
    const current = get(id);
    if (!current) return null;
    const doc = { ...current };
    doc.lastOpenedAt = now();
    if (page != null) doc.lastPage = Math.max(1, Math.min(doc.pageCount, Math.round(Number(page) || 1)));
    writesJson(journalFile(doc.id), doc, fsModule);
    upsertSummary(doc);
    return summaryOf(doc);
  }

  function setBookmark(id, page, label = '') {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const n = Math.max(1, Math.min(current.pageCount, Math.round(Number(page) || 1)));
    const bookmarks = current.bookmarks.filter((entry) => entry.page !== n);
    bookmarks.push({ id: schema.newId('bm'), page: n, label: label || `Page ${n}`, createdAt: now() });
    bookmarks.sort((a, b) => a.page - b.page);
    return update(id, { bookmarks }).bookmarks;
  }

  function removeBookmark(id, page) {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const n = Math.round(Number(page));
    return update(id, { bookmarks: current.bookmarks.filter((entry) => entry.page !== n) }).bookmarks;
  }

  function toggleBookmark(id, page, label = '') {
    const current = get(id);
    if (!current) throw new Error('journal not found');
    const n = Math.max(1, Math.min(current.pageCount, Math.round(Number(page) || 1)));
    if (current.bookmarks.some((entry) => entry.page === n)) return removeBookmark(id, n);
    return setBookmark(id, n, label);
  }

  function addRecentPage(id, page) {
    ensure();
    const current = get(id);
    if (!current) return null;
    const n = Math.max(1, Math.min(current.pageCount, Math.round(Number(page) || 1)));
    const recent = [n, ...current.recentPages.filter((value) => value !== n)].slice(0, 24);
    const index = loadIndex();
    // Recents are written on every page turn, so they go to the index only:
    // rewriting the whole document for a navigation event would be a stall
    // proportional to the journal's size.
    const at = index.entries.findIndex((entry) => entry.id === current.id);
    if (at !== -1) {
      index.entries[at] = { ...index.entries[at], lastPage: n, lastOpenedAt: now() };
      saveIndex(index);
    }
    const doc = { ...current, recentPages: recent, lastPage: n };
    writesJson(journalFile(doc.id), doc, fsModule);
    return recent;
  }

  // --------------------------------- search --------------------------------

  function pageTexts(id) {
    const key = String(id);
    if (pageTextCache.has(key)) return pageTextCache.get(key);
    const journal = get(id);
    if (!journal) return [];
    const texts = journal.pages.map((page, i) => {
      const parts = [
        page.decorations.header,
        ...page.text.map((block) => block.text),
        ...(page.stickyNotes || []).map((note) => note.text),
        ...(page.annotations || []).map((ann) => ann.text),
        ...(page.highlights || []).flatMap((hl) => [hl.text, hl.note]),
        ...(page.tables || []).flatMap((tbl) => (tbl.rows || []).flat()),
        ...(page.embeds || []).flatMap((emb) => [emb.title, emb.caption])
      ];
      return {
        page: i + 1,
        text: parts.filter(Boolean).join(' ')
      };
    });
    pageTextCache.set(key, texts);
    return texts;
  }

  function search(id, query, options = {}) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return [];
    const limit = Number(options.limit) || 200;
    const matches = [];
    for (const entry of pageTexts(id)) {
      const haystack = entry.text.toLowerCase();
      let from = 0;
      while (matches.length < limit) {
        const at = haystack.indexOf(needle, from);
        if (at === -1) break;
        const start = Math.max(0, at - 40);
        matches.push({
          page: entry.page,
          index: at,
          excerpt: entry.text.slice(start, at + needle.length + 40),
          at: at - start
        });
        from = at + Math.max(1, needle.length);
      }
      if (matches.length >= limit) break;
    }
    return matches;
  }

  function toc(id) {
    const journal = get(id);
    if (!journal) return [];
    if (journal.toc.length) return journal.toc;
    // A journal with no authored contents still has headings: the first text
    // block of a page whose style is title, subtitle, heading or date is its
    // label. That makes the table of contents useful before anyone curates it.
    const derived = [];
    journal.pages.forEach((page, i) => {
      const heading = page.text.find((block) => ['title', 'subtitle', 'heading', 'date'].includes(block.style));
      if (heading) derived.push({ page: i + 1, title: heading.text.slice(0, 120), level: heading.style === 'title' ? 1 : 2 });
    });
    return derived.slice(0, 400);
  }

  // --------------------------------- stats ---------------------------------

  function stats() {
    const entries = loadIndex().entries;
    return {
      journals: entries.length,
      pages: entries.reduce((sum, entry) => sum + (entry.pageCount || 0), 0),
      dir: root
    };
  }

  return {
    dir: root,
    ensure,
    list,
    listCollections,
    setCollection,
    get,
    exists,
    create,
    put,
    update,
    updatePage,
    reorderPages,
    duplicatePage,
    insertPage,
    deletePage,
    remove,
    duplicate,
    markOpened,
    setBookmark,
    removeBookmark,
    toggleBookmark,
    addRecentPage,
    search,
    pageTexts,
    toc,
    stats,
    rebuildIndex
  };
}

module.exports = { createJournalStore, writesJson, readJson };
