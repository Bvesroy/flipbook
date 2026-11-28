/* ============================================================================
   Research workspace store.

   SQLite-backed model for named snapshots, research collections, document
   relationships, research notes, page-level history, the undo trail and
   cross-document search over the existing full-text index.

   Live tabs and workspace layout are *not* here: the renderer owns that session
   and main/session.js persists it atomically. This module holds what must
   outlive a window and be queryable — see schema.js for the split.

   Nothing in this file touches Electron, the network or the DOM, which is what
   lets the whole model be tested against an in-memory database.

   Invariants worth stating up front:

     * an automatic relationship without an explanation and evidence is
       rejected by `addLink`, so the UI cannot show an unexplained "related";
     * search only ever reads the index (book_page_texts_fts); it never parses
       a PDF, so a query costs the same whether the library holds 5 or 5000
       documents;
     * a note keeps its references as rows, not as prose, so a cross-document
       citation survives an export and a rename of the document it points at.
   ========================================================================== */

const crypto = require('node:crypto');

const { ensureWorkspaceSchema } = require('./schema');

const LINK_KINDS = Object.freeze(['related', 'similar', 'cites', 'contradicts', 'supersedes', 'follow-up']);
const ITEM_KINDS = Object.freeze(['book', 'note', 'bookmark', 'excerpt', 'external', 'tab', 'tab-group']);
const EVENT_KIND = Object.freeze({ TAB: 'tab-closed', GROUP: 'group-closed', WORKSPACE: 'workspace-closed' });

const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

function safeJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

/** FTS5 needs its own quoting; a bare `-` or `"` in a query otherwise throws. */
function ftsQuery(query) {
  const tokens = String(query || '').match(/[\p{L}\p{N}_]+/gu) || [];
  if (!tokens.length) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');
}

function createWorkspaceStore({ db } = {}) {
  if (!db) throw new Error('createWorkspaceStore needs a database handle');
  ensureWorkspaceSchema(db);

  const stmt = (sql) => db.prepare(sql);
  const now = () => new Date().toISOString();
  const bookRow = (id) => (id == null ? null : stmt('SELECT * FROM books WHERE id = ?').get(id));

  // -------------------------------------------------------------- snapshots --

  function listSnapshots(workspaceId = null) {
    const rows = workspaceId
      ? stmt('SELECT * FROM workspace_snapshots WHERE workspace_id = ? ORDER BY created_at DESC').all(String(workspaceId))
      : stmt('SELECT * FROM workspace_snapshots ORDER BY created_at DESC').all();
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name,
      name: row.name,
      tabCount: row.tab_count,
      createdAt: row.created_at
    }));
  }

  function saveSnapshot({ workspaceId, workspaceName = null, name = null, state } = {}) {
    // A snapshot is either one workspace's tab state or the whole spaces state;
    // both are restorable, both must actually carry tabs.
    const single = state && Array.isArray(state.tabs);
    const whole = state && Array.isArray(state.workspaces);
    if (!single && !whole) throw new Error('A snapshot needs a workspace state with tabs');
    const id = newId('snap');
    const label = String(name || `Snapshot ${new Date().toLocaleString()}`).slice(0, 120);
    // A workspace in the session payload keeps its tabs under `tabState`; an
    // older single-workspace snapshot keeps them at the top level.
    const tabsOf = (w) => {
      if (!w) return 0;
      if (Array.isArray(w.tabs)) return w.tabs.length;
      if (w.tabState && Array.isArray(w.tabState.tabs)) return w.tabState.tabs.length;
      return 0;
    };
    const tabs = single ? state.tabs.length : state.workspaces.reduce((n, w) => n + tabsOf(w), 0);
    stmt(`INSERT INTO workspace_snapshots (id, workspace_id, workspace_name, name, state_json, tab_count, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, workspaceId == null ? null : String(workspaceId), workspaceName, label, JSON.stringify(state), tabs, now());
    return listSnapshots(workspaceId == null ? null : String(workspaceId)).find((s) => s.id === id);
  }

  function getSnapshot(snapshotId) {
    const row = stmt('SELECT * FROM workspace_snapshots WHERE id = ?').get(snapshotId);
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name,
      name: row.name,
      tabCount: row.tab_count,
      createdAt: row.created_at,
      state: safeJson(row.state_json, null)
    };
  }

  function deleteSnapshot(snapshotId) {
    return stmt('DELETE FROM workspace_snapshots WHERE id = ?').run(snapshotId).changes > 0;
  }

  // ------------------------------------------------------------- collections --

  function mapCollectionItem(row) {
    const book = bookRow(row.book_id);
    return {
      id: row.id,
      collectionId: row.collection_id,
      kind: row.kind,
      refId: row.ref_id,
      bookId: row.book_id == null ? null : Number(row.book_id),
      title: row.title || (book && book.title) || '',
      page: row.page == null ? null : Number(row.page),
      note: row.note || '',
      snapshot: safeJson(row.snapshot_json, null),
      position: Number(row.position) || 0,
      createdAt: row.created_at,
      book: book
        ? {
            id: book.id,
            title: book.title,
            author: book.author,
            pageCount: book.page_count,
            lastPage: book.last_page,
            coverPath: book.cover_path
          }
        : null
    };
  }

  function mapCollection(row, { withItems = false } = {}) {
    if (!row) return null;
    const collection = {
      id: row.id,
      name: row.name,
      description: row.description || '',
      color: row.color || null,
      icon: row.icon || null,
      sourceType: row.source_type || 'local',
      sourceUrl: row.source_url || null,
      coverPath: row.cover_path || null,
      folderId: row.folder_id || null,
      parentId: row.parent_id || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      itemCount: stmt('SELECT COUNT(*) AS n FROM collection_items WHERE collection_id = ?').get(row.id).n
    };
    if (withItems) collection.items = listCollectionItems(row.id);
    return collection;
  }

  function listCollections({ withItems = false } = {}) {
    return stmt('SELECT * FROM research_collections ORDER BY name COLLATE NOCASE ASC')
      .all()
      .map((row) => mapCollection(row, { withItems }));
  }

  function validateParentLink(id, parentId) {
    if (parentId == null || parentId === '') return null;
    const targetParentId = String(parentId);
    if (id != null && targetParentId === id) {
      throw new Error('Cannot link a collection inside itself or its own sub-collection');
    }
    const parent = stmt('SELECT id, parent_id FROM research_collections WHERE id = ?').get(targetParentId);
    if (!parent) throw new Error('Target parent collection does not exist');
    let cursor = parent.parent_id;
    const seen = new Set([targetParentId]);
    while (cursor) {
      if (id != null && cursor === id) {
        throw new Error('Cannot link a collection inside itself or its own sub-collection');
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const row = stmt('SELECT parent_id FROM research_collections WHERE id = ?').get(cursor);
      cursor = row ? row.parent_id : null;
    }
    return targetParentId;
  }

  function createCollection({
    name,
    description = '',
    color = null,
    icon = null,
    sourceType = 'local',
    sourceUrl = null,
    coverPath = null,
    folderId = null,
    parentId = null
  } = {}) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('A collection needs a name');
    const safeIcon = ['books', 'bookmark', 'heart', 'sparkles', 'tag', 'flask', 'doc', 'folder', 'note', 'clock'].includes(icon)
      ? icon
      : null;
    const safeSourceType = sourceType === 'google-drive' ? 'google-drive' : 'local';
    const safeSourceUrl = safeSourceType === 'google-drive' && sourceUrl ? String(sourceUrl).trim() : null;
    const safeParentId = validateParentLink(null, parentId);
    const id = newId('col');
    stmt(`INSERT INTO research_collections
      (id, name, description, color, icon, source_type, source_url, cover_path, folder_id, parent_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, trimmed, description, color, safeIcon, safeSourceType, safeSourceUrl, coverPath, folderId, safeParentId, now(), now());
    return mapCollection(stmt('SELECT * FROM research_collections WHERE id = ?').get(id), { withItems: true });
  }

  function updateCollection(id, patch = {}) {
    const row = stmt('SELECT * FROM research_collections WHERE id = ?').get(id);
    if (!row) return null;
    const coverVal = patch.coverPath !== undefined ? patch.coverPath : (patch.cover !== undefined ? patch.cover : row.cover_path);
    const folderVal = patch.folderId !== undefined ? patch.folderId : row.folder_id;
    const parentVal = patch.parentId !== undefined ? validateParentLink(id, patch.parentId) : row.parent_id;
    const iconVal = patch.icon !== undefined
      ? (['books', 'bookmark', 'heart', 'sparkles', 'tag', 'flask', 'doc', 'folder', 'note', 'clock'].includes(patch.icon) ? patch.icon : null)
      : row.icon;
    const sourceType = patch.sourceType === undefined
      ? (row.source_type || 'local')
      : (patch.sourceType === 'google-drive' ? 'google-drive' : 'local');
    const sourceUrl = sourceType === 'google-drive'
      ? (patch.sourceUrl !== undefined ? (patch.sourceUrl ? String(patch.sourceUrl).trim() : null) : row.source_url)
      : null;
    stmt(`UPDATE research_collections
      SET name = ?, description = ?, color = ?, icon = ?, source_type = ?, source_url = ?, cover_path = ?, folder_id = ?, parent_id = ?, updated_at = ?
      WHERE id = ?`)
      .run(patch.name != null ? String(patch.name).trim() || row.name : row.name,
        patch.description != null ? patch.description : row.description,
        patch.color !== undefined ? patch.color : row.color,
        iconVal, sourceType, sourceUrl, coverVal, folderVal, parentVal,
        now(), id);
    return mapCollection(stmt('SELECT * FROM research_collections WHERE id = ?').get(id), { withItems: true });
  }

  function linkCollection(id, parentId) {
    const row = stmt('SELECT * FROM research_collections WHERE id = ?').get(id);
    if (!row) throw new Error('Unknown collection');
    const safeParentId = validateParentLink(id, parentId);
    stmt('UPDATE research_collections SET parent_id = ?, updated_at = ? WHERE id = ?')
      .run(safeParentId, now(), id);
    return mapCollection(stmt('SELECT * FROM research_collections WHERE id = ?').get(id), { withItems: true });
  }

  function deleteCollection(id) {
    db.transaction(() => {
      const row = stmt('SELECT parent_id FROM research_collections WHERE id = ?').get(id);
      if (row) {
        stmt('UPDATE research_collections SET parent_id = ? WHERE parent_id = ?').run(row.parent_id || null, id);
      }
      stmt('DELETE FROM collection_items WHERE collection_id = ?').run(id);
      stmt('DELETE FROM research_collections WHERE id = ?').run(id);
    })();
    return true;
  }

  function addCollectionItem(collectionId, item = {}) {
    const collection = stmt('SELECT id FROM research_collections WHERE id = ?').get(collectionId);
    if (!collection) throw new Error('Unknown collection');
    const kind = ITEM_KINDS.includes(item.kind) ? item.kind : 'book';
    const bookId = item.bookId == null ? null : Number(item.bookId);
    const refId = String(item.refId != null ? item.refId : (bookId != null ? `book:${bookId}` : crypto.randomUUID()));
    const existing = stmt('SELECT * FROM collection_items WHERE collection_id = ? AND kind = ? AND ref_id = ?')
      .get(collectionId, kind, refId);
    if (existing) return mapCollectionItem(existing);
    const max = stmt('SELECT IFNULL(MAX(position), -1) AS p FROM collection_items WHERE collection_id = ?')
      .get(collectionId).p;
    const id = newId('item');
    const book = bookId != null ? bookRow(bookId) : null;
    stmt(`INSERT INTO collection_items (id, collection_id, kind, ref_id, book_id, title, page, note, snapshot_json, position, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, collectionId, kind, refId, bookId, item.title || (book && book.title) || null,
        item.page == null ? null : Number(item.page), item.note || null,
        item.snapshot ? JSON.stringify(item.snapshot) : null, max + 1, now());
    stmt('UPDATE research_collections SET updated_at = ? WHERE id = ?').run(now(), collectionId);
    return mapCollectionItem(stmt('SELECT * FROM collection_items WHERE id = ?').get(id));
  }

  function removeCollectionItem(itemId) {
    return stmt('DELETE FROM collection_items WHERE id = ?').run(itemId).changes > 0;
  }

  function listCollectionItems(collectionId) {
    return stmt('SELECT * FROM collection_items WHERE collection_id = ? ORDER BY position ASC, rowid ASC')
      .all(collectionId)
      .map(mapCollectionItem);
  }

  function collectionBooks(collectionId, { sort = 'created_at', order = 'desc' } = {}) {
    const sortColumns = {
      title: 'b.title',
      author: 'b.author',
      category: 'b.category',
      subcategory: 'b.subcategory',
      created_at: 'b.created_at',
      last_opened_at: 'b.last_opened_at',
      page_count: 'b.page_count',
      published_at: 'b.published_at',
      file_size: 'b.file_size'
    };
    const column = sortColumns[sort] || sortColumns.created_at;
    const direction = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    return stmt(`SELECT b.* FROM books b
      JOIN collection_items i ON i.book_id = b.id
      WHERE i.collection_id = ? AND i.kind = 'book'
      ORDER BY (${column} IS NULL), ${column} COLLATE NOCASE ${direction}, b.title COLLATE NOCASE ASC`)
      .all(collectionId);
  }

  function moveCollectionItem(itemId, targetCollectionId) {
    const target = stmt('SELECT id FROM research_collections WHERE id = ?').get(targetCollectionId);
    if (!target) throw new Error('Target collection does not exist');
    const item = stmt('SELECT * FROM collection_items WHERE id = ?').get(itemId);
    if (!item) throw new Error('Collection item not found');
    const sourceCollectionId = item.collection_id;
    stmt('UPDATE collection_items SET collection_id = ? WHERE id = ?').run(targetCollectionId, itemId);
    stmt('UPDATE research_collections SET updated_at = ? WHERE id IN (?, ?)').run(now(), targetCollectionId, sourceCollectionId);
    return mapCollectionItem(stmt('SELECT * FROM collection_items WHERE id = ?').get(itemId));
  }

  function searchCollection(collectionId, query = '') {
    const q = `%${String(query || '').trim().toLowerCase()}%`;
    let rows;
    if (collectionId && collectionId !== 'all') {
      rows = stmt(`SELECT i.* FROM collection_items i
                   LEFT JOIN books b ON b.id = i.book_id
                   WHERE i.collection_id = ? AND (
                     LOWER(i.title) LIKE ? OR
                     LOWER(IFNULL(i.note, '')) LIKE ? OR
                     LOWER(IFNULL(b.title, '')) LIKE ? OR
                     LOWER(IFNULL(b.author, '')) LIKE ?
                   )
                   ORDER BY i.position ASC, i.rowid ASC`).all(collectionId, q, q, q, q);
    } else {
      rows = stmt(`SELECT i.* FROM collection_items i
                   LEFT JOIN books b ON b.id = i.book_id
                   WHERE LOWER(i.title) LIKE ? OR
                         LOWER(IFNULL(i.note, '')) LIKE ? OR
                         LOWER(IFNULL(b.title, '')) LIKE ? OR
                         LOWER(IFNULL(b.author, '')) LIKE ?
                   ORDER BY i.position ASC, i.rowid ASC`).all(q, q, q, q);
    }
    return rows.map(mapCollectionItem);
  }

  function createCollectionFolder(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new Error('A folder needs a name');
    const id = newId('cfolder');
    stmt('INSERT INTO collection_folders (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, trimmed, now(), now());
    return { id, name: trimmed, collections: [] };
  }

  function listCollectionFolders() {
    const folders = stmt('SELECT * FROM collection_folders ORDER BY name COLLATE NOCASE ASC').all();
    const cols = listCollections({ withItems: false });
    return folders.map((f) => ({
      id: f.id,
      name: f.name,
      createdAt: f.created_at,
      updatedAt: f.updated_at,
      collections: cols.filter((c) => c.folderId === f.id)
    }));
  }

  function setCollectionFolder(collectionId, folderId) {
    const col = stmt('SELECT id FROM research_collections WHERE id = ?').get(collectionId);
    if (!col) throw new Error('Collection not found');
    stmt('UPDATE research_collections SET folder_id = ?, updated_at = ? WHERE id = ?').run(folderId || null, now(), collectionId);
    return mapCollection(stmt('SELECT * FROM research_collections WHERE id = ?').get(collectionId));
  }

  function exportCollectionMetadata(collectionId, format = 'json') {
    const collection = stmt('SELECT * FROM research_collections WHERE id = ?').get(collectionId);
    if (!collection) throw new Error('Collection not found');
    const mapped = mapCollection(collection, { withItems: true });
    const fmt = String(format || 'json').toLowerCase();

    if (fmt === 'bibtex') {
      const entries = mapped.items.map((item, idx) => {
        const citeKey = (item.book && item.book.author ? item.book.author.split(/\s+/).pop().toLowerCase() : 'ref') + (item.bookId || idx);
        const title = item.title || (item.book && item.book.title) || 'Untitled';
        const author = (item.book && item.book.author) || 'Unknown';
        return `@article{${citeKey},\n  title = {${title}},\n  author = {${author}},\n  note = {${item.note || ''}}\n}`;
      }).join('\n\n');
      return { format: 'bibtex', mimeType: 'application/x-bibtex', content: entries, filename: `${mapped.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.bib` };
    }

    if (fmt === 'markdown') {
      const lines = [
        `# ${mapped.name}`,
        '',
        mapped.description ? `${mapped.description}\n` : '',
        `**Exported:** ${new Date().toISOString()}`,
        `**Documents:** ${mapped.items.length}`,
        '',
        '## Documents',
        ''
      ];
      for (const item of mapped.items) {
        lines.push(`### ${item.title}`);
        if (item.book && item.book.author) lines.push(`- **Author:** ${item.book.author}`);
        if (item.page) lines.push(`- **Page:** ${item.page}`);
        if (item.note) lines.push(`- **Note:** ${item.note}`);
        lines.push('');
      }
      return { format: 'markdown', mimeType: 'text/markdown', content: lines.join('\n'), filename: `${mapped.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.md` };
    }

    return {
      format: 'json',
      mimeType: 'application/json',
      content: JSON.stringify(mapped, null, 2),
      filename: `${mapped.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.json`,
      collection: mapped
    };
  }

  /** Collections a book belongs to, for the "add to collection" checkmarks. */
  function collectionsForBook(bookId) {
    return stmt(`SELECT c.* FROM research_collections c
                 JOIN collection_items i ON i.collection_id = c.id
                 WHERE i.book_id = ? ORDER BY c.name COLLATE NOCASE ASC`)
      .all(bookId)
      .map((row) => mapCollection(row));
  }

  // ----------------------------------------------------------- relationships --

  const mapLink = (row) => {
    if (!row) return null;
    const from = bookRow(row.from_book_id);
    const to = bookRow(row.to_book_id);
    return {
      id: row.id,
      fromBookId: Number(row.from_book_id),
      toBookId: Number(row.to_book_id),
      kind: row.kind,
      source: row.source,
      explanation: row.explanation || '',
      evidence: safeJson(row.evidence_json, []),
      confidence: row.confidence == null ? null : Number(row.confidence),
      createdAt: row.created_at,
      fromBook: from ? { id: from.id, title: from.title, author: from.author } : null,
      toBook: to ? { id: to.id, title: to.title, author: to.author } : null
    };
  };

  function listLinks(bookId) {
    if (bookId == null) return stmt('SELECT * FROM document_links ORDER BY created_at DESC').all().map(mapLink);
    return stmt('SELECT * FROM document_links WHERE from_book_id = ? OR to_book_id = ? ORDER BY created_at DESC')
      .all(bookId, bookId)
      .map(mapLink);
  }

  /**
   * Add or update a relationship.
   *
   * An `auto` link without an explanation or without evidence is refused: the
   * panel promises that a suggested relationship can always say why it exists.
   */
  function addLink({ fromBookId, toBookId, kind = 'related', source = 'manual', explanation = '', evidence = [], confidence = null } = {}) {
    const from = bookRow(fromBookId);
    const to = bookRow(toBookId);
    if (!from || !to) throw new Error('Both documents must exist in the library');
    if (Number(fromBookId) === Number(toBookId)) throw new Error('A document cannot be related to itself');
    if (!LINK_KINDS.includes(kind)) throw new Error(`Unknown relationship kind: ${kind}`);
    if (source === 'auto' && (!explanation || !Array.isArray(evidence) || !evidence.length)) {
      throw new Error('A suggested relationship needs an explanation and evidence');
    }
    const existing = stmt('SELECT * FROM document_links WHERE from_book_id = ? AND to_book_id = ? AND kind = ?')
      .get(Number(fromBookId), Number(toBookId), kind);
    if (existing) {
      stmt('UPDATE document_links SET source = ?, explanation = ?, evidence_json = ?, confidence = ? WHERE id = ?')
        .run(source, explanation || null, JSON.stringify(evidence || []), confidence, existing.id);
      return mapLink(stmt('SELECT * FROM document_links WHERE id = ?').get(existing.id));
    }
    const id = newId('link');
    stmt(`INSERT INTO document_links (id, from_book_id, to_book_id, kind, source, explanation, evidence_json, confidence, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, Number(fromBookId), Number(toBookId), kind, source, explanation || null,
        JSON.stringify(evidence || []), confidence, now());
    return mapLink(stmt('SELECT * FROM document_links WHERE id = ?').get(id));
  }

  function removeLink(id) {
    return stmt('DELETE FROM document_links WHERE id = ?').run(id).changes > 0;
  }

  /** Replace the engine's own suggestions for one document, leaving manual edges alone. */
  function replaceAutoLinks(bookId, links = []) {
    const insert = (link) => {
      // Callers pass the suggestions they got from the engine, which describe
      // the other end only; the near end is the argument.
      const from = bookRow(link.fromBookId == null ? bookId : link.fromBookId);
      const to = bookRow(link.toBookId);
      if (!from || !to || Number(from.id) === Number(to.id)) return;
      if (!link.explanation || !Array.isArray(link.evidence) || !link.evidence.length) return;
      stmt(`INSERT OR IGNORE INTO document_links (id, from_book_id, to_book_id, kind, source, explanation, evidence_json, confidence, created_at)
            VALUES (?, ?, ?, ?, 'auto', ?, ?, ?, ?)`)
        .run(newId('link'), Number(from.id), Number(to.id), link.kind || 'related',
          link.explanation, JSON.stringify(link.evidence), link.confidence == null ? null : link.confidence, now());
    };
    db.transaction(() => {
      stmt("DELETE FROM document_links WHERE from_book_id = ? AND source = 'auto'").run(Number(bookId));
      for (const link of links) {
        try {
          insert(link);
        } catch (_) {
          /* one bad suggestion must not abort the batch */
        }
      }
    })();
    return listLinks(bookId);
  }

  // ------------------------------------------------------------------ notes --

  function mapNote(row, { withRefs = true } = {}) {
    const book = bookRow(row.book_id);
    const note = {
      id: row.id,
      workspaceId: row.workspace_id,
      bookId: row.book_id == null ? null : Number(row.book_id),
      page: row.page == null ? null : Number(row.page),
      title: row.title || '',
      body: row.body || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      book: book ? { id: book.id, title: book.title, author: book.author } : null,
      refs: []
    };
    if (withRefs) {
      note.refs = stmt('SELECT * FROM research_note_refs WHERE note_id = ? ORDER BY id ASC').all(row.id).map((ref) => {
        const refBook = bookRow(ref.book_id);
        return {
          id: ref.id,
          bookId: ref.book_id == null ? null : Number(ref.book_id),
          page: ref.page == null ? null : Number(ref.page),
          snippet: ref.snippet || '',
          kind: ref.kind,
          title: refBook ? refBook.title : ''
        };
      });
    }
    return note;
  }

  function indexNote(noteId) {
    const note = stmt('SELECT * FROM research_notes WHERE id = ?').get(noteId);
    stmt('DELETE FROM research_notes_fts WHERE note_id = ?').run(noteId);
    if (note) {
      stmt('INSERT INTO research_notes_fts (note_id, title, body) VALUES (?, ?, ?)')
        .run(note.id, note.title || '', note.body || '');
    }
  }

  function listNotes({ workspaceId = null, bookId = null, query = '', limit = 500 } = {}) {
    const clauses = [];
    const params = [];
    if (workspaceId) { clauses.push('(workspace_id = ? OR workspace_id IS NULL)'); params.push(String(workspaceId)); }
    if (bookId != null) { clauses.push('book_id = ?'); params.push(Number(bookId)); }
    if (query && String(query).trim()) {
      clauses.push('(title LIKE ? OR body LIKE ?)');
      const like = `%${String(query).trim()}%`;
      params.push(like, like);
    }
    const sql = `SELECT * FROM research_notes ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
                 ORDER BY updated_at DESC LIMIT ?`;
    return stmt(sql).all(...params, Math.max(1, Math.min(Number(limit) || 500, 2000))).map((row) => mapNote(row));
  }

  function getNote(id) {
    const row = stmt('SELECT * FROM research_notes WHERE id = ?').get(id);
    return row ? mapNote(row) : null;
  }

  function addRefs(noteId, refs = []) {
    for (const ref of refs) {
      stmt('INSERT INTO research_note_refs (note_id, book_id, page, snippet, kind) VALUES (?, ?, ?, ?, ?)')
        .run(noteId, ref.bookId == null ? null : Number(ref.bookId), ref.page == null ? null : Number(ref.page),
          ref.snippet || null, ref.kind || 'reference');
    }
  }

  function createNote({ workspaceId = null, bookId = null, page = null, title = '', body = '', refs = [] } = {}) {
    const id = newId('note');
    db.transaction(() => {
      stmt(`INSERT INTO research_notes (id, workspace_id, book_id, page, title, body, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, workspaceId, bookId == null ? null : Number(bookId), page == null ? null : Number(page),
          title || null, body || '', now(), now());
      addRefs(id, refs);
      indexNote(id);
    })();
    return getNote(id);
  }

  function updateNote(id, patch = {}) {
    const row = stmt('SELECT * FROM research_notes WHERE id = ?').get(id);
    if (!row) return null;
    db.transaction(() => {
      stmt(`UPDATE research_notes SET workspace_id = ?, book_id = ?, page = ?, title = ?, body = ?, updated_at = ?
            WHERE id = ?`)
        .run(patch.workspaceId !== undefined ? patch.workspaceId : row.workspace_id,
          patch.bookId !== undefined ? (patch.bookId == null ? null : Number(patch.bookId)) : row.book_id,
          patch.page !== undefined ? (patch.page == null ? null : Number(patch.page)) : row.page,
          patch.title !== undefined ? patch.title : row.title,
          patch.body !== undefined ? patch.body : row.body,
          now(), id);
      if (patch.refs !== undefined) {
        stmt('DELETE FROM research_note_refs WHERE note_id = ?').run(id);
        addRefs(id, patch.refs || []);
      }
      indexNote(id);
    })();
    return getNote(id);
  }

  function deleteNote(id) {
    db.transaction(() => {
      stmt('DELETE FROM research_note_refs WHERE note_id = ?').run(id);
      stmt('DELETE FROM research_notes_fts WHERE note_id = ?').run(id);
      stmt('DELETE FROM research_notes WHERE id = ?').run(id);
    })();
    return true;
  }

  function searchNotes(query, limit = 40) {
    const q = ftsQuery(query);
    if (q) {
      try {
        const rows = stmt('SELECT note_id FROM research_notes_fts WHERE research_notes_fts MATCH ? LIMIT ?')
          .all(q, Math.max(1, Math.min(Number(limit) || 40, 200)));
        const notes = rows.map((r) => getNote(r.note_id)).filter(Boolean);
        if (notes.length) return notes;
      } catch (_) {
        /* fall through to LIKE */
      }
    }
    return listNotes({ query, limit });
  }

  /** Markdown export. One heading per note, and every reference carries the
   *  document title and page so the export is traceable outside Flipbook. */
  function exportNotesMarkdown({ workspaceId = null, bookId = null, workspaceName = null } = {}) {
    const notes = listNotes({ workspaceId, bookId, limit: 2000 });
    const lines = ['# Flipbook research notes', ''];
    if (workspaceName) lines.push(`Workspace: **${workspaceName}**`, '');
    if (bookId != null) {
      const book = bookRow(bookId);
      if (book) lines.push(`Document: **${book.title}**`, '');
    }
    lines.push(`Exported ${new Date().toISOString()}`, '');
    for (const note of notes) {
      lines.push(`## ${note.title || (note.book ? note.book.title : 'Note')}`, '');
      if (note.book) lines.push(`*Document:* ${note.book.title}${note.page ? ` — page ${note.page}` : ''}`, '');
      lines.push(note.body || '', '');
      if (note.refs.length) {
        lines.push('References:');
        for (const ref of note.refs) {
          lines.push(`- ${ref.title || 'Document'}${ref.page ? `, page ${ref.page}` : ''}${ref.snippet ? ` — “${ref.snippet}”` : ''}`);
        }
        lines.push('');
      }
    }
    return { markdown: lines.join('\n'), count: notes.length };
  }

  // ---------------------------------------------------------------- history --

  function recordVisit({ bookId, page, workspaceId = null } = {}) {
    if (bookId == null || page == null) return false;
    const book = bookRow(bookId);
    if (!book) return false;
    const number = Math.max(1, Number(page) || 1);
    const last = stmt('SELECT * FROM page_visits WHERE book_id = ? ORDER BY visited_at DESC, id DESC LIMIT 1')
      .get(Number(bookId));
    // Re-visiting the page you are already on is not a new event.
    if (last && Number(last.page) === number && Date.now() - Date.parse(last.visited_at) < 5 * 60 * 1000) return false;
    const at = now();
    stmt('INSERT INTO page_visits (book_id, page, workspace_id, visited_at) VALUES (?, ?, ?, ?)')
      .run(Number(bookId), number, workspaceId, at);
    // Reading a page is also opening the document: recently-opened and the
    // library's progress bar read from the books row, so a visit has to feed it
    // or "continue reading" would point at a page the reader has moved past.
    stmt('UPDATE books SET last_page = ?, last_opened_at = ? WHERE id = ?').run(number, at, Number(bookId));
    return true;
  }

  function listVisits({ bookId = null, limit = 100 } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || 100, 1000));
    const select = `SELECT v.*, b.title, b.author, b.page_count FROM page_visits v
                    JOIN books b ON b.id = v.book_id`;
    const rows = bookId != null
      ? stmt(`${select} WHERE v.book_id = ? ORDER BY v.visited_at DESC, v.id DESC LIMIT ?`).all(Number(bookId), cap)
      : stmt(`${select} ORDER BY v.visited_at DESC, v.id DESC LIMIT ?`).all(cap);
    return rows.map((row) => ({
      id: row.id,
      bookId: row.book_id,
      title: row.title,
      author: row.author,
      page: row.page,
      pageCount: row.page_count,
      workspaceId: row.workspace_id,
      visitedAt: row.visited_at
    }));
  }

  /** Recent documents, with the page the reader is on and how far through. */
  function recentlyOpened(limit = 20) {
    return stmt(`SELECT id, title, author, cover_path, page_count, last_page, last_opened_at
                 FROM books WHERE last_opened_at IS NOT NULL
                 ORDER BY last_opened_at DESC LIMIT ?`)
      .all(Math.max(1, Math.min(Number(limit) || 20, 100)))
      .map((row) => ({
        bookId: row.id,
        title: row.title,
        author: row.author,
        coverPath: row.cover_path,
        page: row.last_page,
        pageCount: row.page_count,
        lastOpenedAt: row.last_opened_at,
        progress: row.page_count ? Math.max(0, Math.min(1, (row.last_page || 0) / row.page_count)) : 0
      }));
  }

  // ----------------------------------------------------------------- events --

  function recordEvent(kind, payload) {
    stmt('INSERT INTO workspace_events (kind, workspace_id, payload_json, created_at) VALUES (?, ?, ?, ?)')
      .run(kind, (payload && payload.id) || (payload && payload.workspaceId) || null, JSON.stringify(payload || {}), now());
    // Keep the undo trail short; this is a convenience, not an archive.
    stmt('DELETE FROM workspace_events WHERE id NOT IN (SELECT id FROM workspace_events ORDER BY id DESC LIMIT 80)').run();
    return true;
  }

  function listEvents(kind = null, limit = 20) {
    const cap = Math.max(1, Math.min(Number(limit) || 20, 100));
    const rows = kind
      ? stmt('SELECT * FROM workspace_events WHERE kind = ? ORDER BY id DESC LIMIT ?').all(kind, cap)
      : stmt('SELECT * FROM workspace_events ORDER BY id DESC LIMIT ?').all(cap);
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      workspaceId: row.workspace_id,
      payload: safeJson(row.payload_json, null),
      createdAt: row.created_at
    }));
  }

  // ----------------------------------------------------------------- search --

  /**
   * Cross-document search over the existing page-text index.
   *
   * `bookIds` is the scope the reader chose (current document, tab group,
   * workspace, open documents, whole library → null). Results are grouped per
   * book so the UI can show "3 matches in this paper" without re-reading
   * anything; `perBook` caps the snippets per document.
   */
  function search(query, { bookIds = null, limit = 200, perBook = 3 } = {}) {
    const raw = String(query || '').trim();
    const initialScope = Array.isArray(bookIds) && bookIds.length ? 'document' : 'library';
    if (!raw) return { query: '', results: [], tookMs: 0, scope: initialScope };
    const started = Date.now();
    const q = ftsQuery(raw);
    if (!q) return { query: raw, results: [], tookMs: Date.now() - started, scope: initialScope };

    const scopeIds = Array.isArray(bookIds) && bookIds.length ? bookIds.map(Number).filter((n) => Number.isFinite(n)) : null;
    const placeholders = scopeIds ? scopeIds.map(() => '?').join(',') : '';
    const cap = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const per = Math.max(1, Math.min(Number(perBook) || 3, 20));

    let rows = [];
    try {
      rows = stmt(`
        SELECT f.book_id, f.page,
               snippet(book_page_texts_fts, 2, '<mark class="ws-hit">', '</mark>', '…', 30) AS snippet,
               bm25(book_page_texts_fts) AS rank
        FROM book_page_texts_fts f
        ${scopeIds ? `WHERE f.book_id IN (${placeholders}) AND` : 'WHERE'} book_page_texts_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `).all(...(scopeIds || []), q, cap * 4);
    } catch (_) {
      rows = [];
    }

    // Group by document, keep the best `per` snippets and report the document
    // once with all of its hits. A list where one document occupies forty rows
    // hides the other nineteen documents.
    const grouped = new Map();
    for (const row of rows) {
      const id = Number(row.book_id);
      if (!grouped.has(id)) grouped.set(id, []);
      const hits = grouped.get(id);
      if (hits.length >= per) continue;
      hits.push({ page: Number(row.page), snippet: row.snippet, score: row.rank });
    }

    const results = [];
    for (const [bookId, hits] of grouped) {
      const book = bookRow(bookId);
      if (!book) continue;
      results.push({
        bookId,
        title: book.title,
        author: book.author,
        coverPath: book.cover_path,
        pageCount: book.page_count,
        lastPage: book.last_page,
        hits,
        bestScore: hits.length ? hits[0].score : 0
      });
    }
    results.sort((a, b) => a.bestScore - b.bestScore);

    // A title/author match still deserves to appear when the query is a paper's
    // name and its pages never spell it out.
    if (results.length < 8) {
      try {
        const titleRows = stmt(`
          SELECT id, title, author, cover_path, page_count, last_page FROM books
          WHERE (title LIKE ? OR author LIKE ?)
          ${scopeIds ? `AND id IN (${placeholders})` : ''}
          LIMIT 8
        `).all(`%${raw}%`, `%${raw}%`, ...(scopeIds || []));
        for (const row of titleRows) {
          if (results.some((r) => r.bookId === row.id)) continue;
          results.push({
            bookId: row.id,
            title: row.title,
            author: row.author,
            coverPath: row.cover_path,
            pageCount: row.page_count,
            lastPage: row.last_page,
            hits: [],
            titleMatch: true,
            bestScore: -1
          });
        }
      } catch (_) {}
    }

    return { query: raw, results, tookMs: Date.now() - started, scope: scopeIds ? 'document' : 'library' };
  }

  /** Index coverage, so the search panel can say how much of the scope is searchable. */
  function indexStatus(bookIds = null) {
    const scopeIds = Array.isArray(bookIds) && bookIds.length ? bookIds.map(Number) : null;
    const placeholders = scopeIds ? scopeIds.map(() => '?').join(',') : '';
    const row = stmt(`
      SELECT COUNT(*) AS total,
             SUM(CASE WHEN s.status = 'indexed' THEN 1 ELSE 0 END) AS indexed,
             SUM(CASE WHEN s.book_id IS NULL OR s.status = 'pending' THEN 1 ELSE 0 END) AS pending
      FROM books b LEFT JOIN search_index_status s ON s.book_id = b.id
      ${scopeIds ? `WHERE b.id IN (${placeholders})` : ''}
    `).get(...(scopeIds || []));
    return {
      total: Number(row.total) || 0,
      indexed: Number(row.indexed) || 0,
      pending: Number(row.pending) || 0
    };
  }

  return {
    // snapshots
    listSnapshots,
    saveSnapshot,
    getSnapshot,
    deleteSnapshot,
    // collections
    listCollections,
    createCollection,
    updateCollection,
    linkCollection,
    deleteCollection,
    addCollectionItem,
    removeCollectionItem,
    listCollectionItems,
    collectionBooks,
    collectionsForBook,
    moveCollectionItem,
    searchCollection,
    createCollectionFolder,
    listCollectionFolders,
    setCollectionFolder,
    exportCollectionMetadata,
    // relationships
    listLinks,
    addLink,
    removeLink,
    replaceAutoLinks,
    // notes
    listNotes,
    getNote,
    createNote,
    updateNote,
    deleteNote,
    searchNotes,
    exportNotesMarkdown,
    // history
    recordVisit,
    listVisits,
    recentlyOpened,
    recordEvent,
    listEvents,
    // search
    search,
    indexStatus,
    LINK_KINDS,
    ITEM_KINDS,
    EVENT_KIND
  };
}

module.exports = { createWorkspaceStore, LINK_KINDS, ITEM_KINDS, EVENT_KIND, ftsQuery };
