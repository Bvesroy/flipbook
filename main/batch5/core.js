/* ============================================================================
   Batch 5 — shared additive backend core (coordinator).

   One SQLite-backed store with a feature-namespaced JSON table, used by the
   ten thin feature adapters when their own core lane did not land. Every table
   is created with CREATE TABLE IF NOT EXISTS; no pre-existing table is ever
   altered or written. Works with better-sqlite3 OR any injected db handle that
   implements exec/prepare (including node:sqlite), and degrades to an in-memory
   store when no db is available.

   Contract: docs/batch5/CONTRACT.md §2 and §5.
   ========================================================================== */
'use strict';

const { FEATURES, PREFIX, asId, asString, asJson, clamp, uid, now, parsePageRef, channel, fail } = require('./contract');

const TABLES = Object.freeze({
  'workspace-tabs': 'b5_tab',
  'split-view': 'b5_split_layout',
  'drawing-studio': 'b5_drawing',
  'sticky-notes': 'b5_note',
  'selection-toolbar': 'b5_selection',
  'cross-links': 'b5_link',
  'ai-assistant': 'b5_citation',
  bookmarks: 'b5_bookmark',
  handwriting: 'b5_handwriting',
  'reading-trails': 'b5_trail'
});

function memoryDb() {
  const tables = new Map();
  function exec(sql) {
    const m = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([A-Za-z0-9_]+)/i.exec(String(sql || ''));
    if (m && !tables.has(m[1])) tables.set(m[1], new Map());
  }
  function prepare(sql) {
    return {
      run(...args) { return { changes: 1, args }; },
      get(...args) { return undefined; },
      all(...args) { return []; }
    };
  }
  return { exec, prepare, _tables: tables, _memory: true };
}

function ensureDb(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') return memoryDb();
  return db;
}

function schema(db, table) {
  // A single generic shape keeps every adapter contract-compliant: every row
  // has the mandated id/created_at/updated_at/book_id columns, plus indexed
  // feature/type/page and a JSON payload for the feature's own fields.
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    feature TEXT NOT NULL,
    kind TEXT,
    page INTEGER,
    owner TEXT,
    data_json TEXT NOT NULL DEFAULT '{}',
    status TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  )`);
  try {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_book_page ON ${table}(book_id, page)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_feature ON ${table}(feature, kind)`);
  } catch (_) { /* an injected minimal DB may not implement indexes */ }
}

function toRow(table, feature, input) {
  const src = input && typeof input === 'object' ? input : {};
  const id = src.id == null ? null : Number(src.id);
  const bookId = src.bookId == null ? null : asId(src.bookId, 'bookId');
  const ref = src.ref && typeof src.ref === 'object' ? parsePageRef(src.ref) : null;
  const page = Number(src.page != null ? src.page : (ref ? ref.page : 1));
  const data = Object.assign({}, src, { bookId, page: Number.isFinite(page) ? Math.max(1, Math.round(page)) : 1 });
  // Never persist a raw rect: invalid/NaN coordinates become JSON null, which
  // breaks the normalized-coordinate invariant on read-back. Validate through
  // the shared page-ref parser and drop it when it is not 0..1 on the page.
  if (src.rect != null) data.rect = parsePageRef({ rect: src.rect }).rect;
  if (ref) data.ref = ref;
  return {
    id,
    book_id: bookId,
    feature,
    kind: typeof src.kind === 'string' ? src.kind.slice(0, 120) : null,
    page: data.page,
    owner: src.owner == null ? null : String(src.owner).slice(0, 160),
    data_json: JSON.stringify(data),
    status: src.status == null ? null : String(src.status).slice(0, 60),
    updated_at: now()
  };
}

function fromRow(row) {
  if (!row) return null;
  const data = asJson(row.data_json, {});
  data.id = row.id;
  if (row.book_id != null) data.bookId = row.book_id;
  if (row.created_at) data.createdAt = row.created_at;
  if (row.updated_at) data.updatedAt = row.updated_at;
  return data;
}

function createStore(dbInput) {
  const db = ensureDb(dbInput);
  const tables = new Map();
  for (const [feature, table] of Object.entries(TABLES)) {
    schema(db, table);
    tables.set(feature, table);
  }
  const memoryRows = new Map();
  for (const feature of FEATURES) memoryRows.set(feature, new Map());

  function rowsFor(feature) {
    const table = tables.get(feature);
    if (db._memory) {
      const store = memoryRows.get(feature);
      return {
        all() { return Array.from(store.values()).map((v) => JSON.parse(JSON.stringify(v))); },
        get(id) { const r = store.get(Number(id)); return r ? JSON.parse(JSON.stringify(r)) : null; },
        insert(row) { const id = store.size + 1; store.set(id, Object.assign({}, row, { id })); return id; },
        update(row) { store.set(Number(row.id), JSON.parse(JSON.stringify(row))); },
        remove(id) { store.delete(Number(id)); }
      };
    }
    return {
      all() { return db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(); },
      get(id) { return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id)) || null; },
      insert(row) {
        const result = db.prepare(`INSERT INTO ${table} (book_id, feature, kind, page, owner, data_json, status, updated_at)
          VALUES (@book_id, @feature, @kind, @page, @owner, @data_json, @status, @updated_at)`).run(row);
        if (result && result.lastInsertRowid != null) return Number(result.lastInsertRowid);
        const found = db.prepare(`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1`).get();
        return found ? Number(found.id) : 0;
      },
      update(row) {
        db.prepare(`UPDATE ${table} SET book_id=@book_id, kind=@kind, page=@page, owner=@owner,
          data_json=@data_json, status=@status, updated_at=@updated_at WHERE id=@id`).run(row);
      },
      remove(id) { db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(Number(id)); }
    };
  }

  function list(feature, filters) {
    const f = filters && typeof filters === 'object' ? filters : {};
    let items = rowsFor(feature).all().map(fromRow).filter(Boolean);
    if (f.bookId != null) items = items.filter((x) => String(x.bookId) === String(f.bookId));
    if (f.kind != null) items = items.filter((x) => x.kind === f.kind);
    if (f.owner != null) items = items.filter((x) => x.owner === f.owner);
    if (f.status != null) items = items.filter((x) => x.status === f.status);
    if (f.page != null) items = items.filter((x) => Number(x.page) === Number(f.page));
    if (typeof f.query === 'string' && f.query) {
      const q = f.query.toLowerCase();
      items = items.filter((x) => JSON.stringify(x).toLowerCase().includes(q));
    }
    return items;
  }

  function get(feature, id) {
    if (id == null) throw fail('an id is required', 'EINVAL');
    return fromRow(rowsFor(feature).get(id));
  }

  function upsert(feature, input) {
    if (!input || typeof input !== 'object') throw fail('a payload object is required', 'EINVAL');
    // A collection cannot contain the same identity twice. Reject instead of
    // persisting a payload whose ids would violate the uniqueness invariant.
    if (Array.isArray(input.items)) {
      const ids = input.items.map((item) => item && item.id);
      if (new Set(ids.map(String)).size !== ids.length) {
        throw fail('duplicate ids in items', 'EDUPID');
      }
    }
    const rows = rowsFor(feature);
    const id = input.id == null ? null : Number(input.id);
    const row = toRow(TABLES[feature], feature, input);
    if (id != null && rows.get(id)) {
      row.id = id;
      rows.update(row);
      return fromRow(Object.assign({}, row, { id }));
    }
    // better-sqlite3 rejects unused named parameters: strip `id` on insert.
    const insertRow = Object.assign({}, row);
    delete insertRow.id;
    const newId = rows.insert(insertRow);
    return fromRow(Object.assign({}, row, { id: newId }));
  }

  function remove(feature, id) {
    if (id == null) throw fail('an id is required', 'EINVAL');
    const existing = get(feature, id);
    if (!existing) throw fail('record not found', 'ENOENT');
    rowsFor(feature).remove(id);
    return { removed: true, id: Number(id) };
  }

  return { db, list, get, upsert, remove, tables };
}

/* ------------------------------------------------------------------ service */

function usableBatch5Store(value) {
  return Boolean(value && typeof value.list === 'function' && typeof value.upsert === 'function' &&
    typeof value.get === 'function' && typeof value.remove === 'function');
}

function createService(feature, ctx) {
  if (!FEATURES.includes(feature)) throw fail(`unknown batch5 feature: ${feature}`, 'EINVAL');
  // The app passes the library store in ctx; it is NOT a batch5 store. Only
  // accept an injected store that actually implements the batch5 surface.
  const store = usableBatch5Store(ctx.store) ? ctx.store : createStore(ctx.db);
  const broadcast = typeof ctx.broadcast === 'function' ? ctx.broadcast : () => {};
  const emit = (op, payload) => {
    try { broadcast(channel(feature, op), payload); } catch (_) { /* a closed window must not fail a write */ }
  };

  const base = {
    name: feature,
    feature,
    list: (payload) => store.list(feature, payload || {}),
    get: (id) => store.get(feature, id),
    upsert: (payload) => {
      const saved = store.upsert(feature, payload);
      emit('changed', { feature, id: saved && saved.id });
      return saved;
    },
    remove: (id) => {
      const result = store.remove(feature, id);
      emit('changed', { feature, id: result.id, removed: true });
      return result;
    }
  };

  // Feature-specific aliases. They share one storage authority so a link
  // created through one op is immediately visible through every other op.
  const aliases = {
    'workspace-tabs': {
      save: (payload) => base.upsert(Object.assign({ kind: 'tab' }, payload || {})),
      openAt: (payload) => {
        if (!payload || payload.bookId == null) throw fail('bookId is required', 'EINVAL');
        const ref = parsePageRef(payload);
        const tab = base.upsert({ kind: 'tab', bookId: ref.bookId, page: ref.page, ref, title: payload.title || null });
        emit('opened', { tabId: tab.id, ref });
        return { tabId: tab.id, ref };
      },
      saveAnnotations: (payload) => base.upsert(Object.assign({ kind: 'tab-annotations' }, payload || {}))
    },
    'split-view': {
      state: () => base.list({ kind: 'layout' }).slice(-1)[0] || null,
      setLayout: (payload) => base.upsert(Object.assign({ kind: 'layout' }, payload || {})),
      sync: (payload) => base.upsert(Object.assign({ kind: 'sync' }, payload || {}))
    },
    'drawing-studio': {
      create: (payload) => base.upsert(Object.assign({ kind: 'shape' }, payload || {})),
      update: (payload) => base.upsert(Object.assign({ kind: 'shape' }, payload || {}))
    },
    'sticky-notes': {
      create: (payload) => {
        const p = Object.assign({ kind: 'note', origin: 'private' }, payload || {});
        const existing = p.id != null ? base.get(p.id) : null;
        if (existing && existing.origin !== 'ai' && p.origin === 'ai') {
          throw fail('AI-generated content cannot overwrite a user-written note', 'EAI_OVERWRITE');
        }
        return base.upsert(p);
      },
      update: (payload) => base.create(payload),
      search: (payload) => base.list({ query: payload && payload.query }),
      convertToJournal: (payload) => ({ format: 'flipbook-journal-entry', source: 'sticky-note', note: base.get(payload && payload.id) })
    },
    'selection-toolbar': {
      capture: (payload) => {
        if (!payload || typeof payload.quote !== 'string' || !payload.quote.trim()) throw fail('a quote is required', 'EINVAL');
        const p = Object.assign({ kind: 'selection' }, payload);
        const conf = Number(payload.confidence);
        if (p.method === 'ocr' && (!Number.isFinite(conf) || conf < 0.7)) {
          p.needsReview = true;
          p.exactQuote = false;
        } else {
          p.needsReview = false;
          p.exactQuote = true;
        }
        return base.upsert(p);
      },
      actions: () => ['highlight', 'underline', 'strikethrough', 'note', 'copy', 'searchLibrary',
        'relatedConcepts', 'similarExplanations', 'explain', 'questions', 'notebook', 'course',
        'flashcard', 'references'],
      apply: (payload) => base.upsert(Object.assign({ kind: 'selection-action' }, payload || {}))
    },
    'cross-links': {
      suggest: (payload) => {
        const candidates = base.list({ kind: 'anchor' });
        const q = payload && typeof payload.quote === 'string' ? payload.quote : '';
        const scored = candidates.map((a) => ({ anchor: a, score: overlap(q, String(a.quote || '')) }))
          .filter((x) => x.score >= 0.34)
          .sort((a, b) => b.score - a.score)
          .slice(0, 20)
          .map((x) => ({ id: x.anchor.id, score: x.score, status: 'proposed', evidence: [String(x.anchor.quote || '').slice(0, 240)] }));
        return { candidates: scored, needsConfirmation: true };
      },
      link: (payload) => base.upsert(Object.assign({ kind: 'link', status: 'confirmed' }, payload || {})),
      neighbors: (payload) => base.list({ kind: 'link' }).filter((l) =>
        l.from === (payload && payload.id) || l.to === (payload && payload.id)),
      graph: () => {
        const links = base.list({ kind: 'link' });
        const anchors = base.list({ kind: 'anchor' });
        return { nodes: anchors.map((a) => ({ id: a.id, bookId: a.bookId, quote: a.quote, page: a.page })),
          edges: links.map((l) => ({ from: l.from, to: l.to, status: l.status, evidence: l.evidence || [] })) };
      }
    },
    'ai-assistant': {
      ask: (payload) => {
        const p = payload && typeof payload === 'object' ? payload : {};
        const scope = p.scope || 'page';
        const mode = p.mode || 'explain-simply';
        const sources = base.list({ kind: 'citation' }).slice(0, 12);
        const citations = sources.map((c) => ({
          documentId: c.documentId != null ? c.documentId : c.bookId,
          title: c.title || 'Untitled document',
          page: Number(c.page) || 1,
          chapter: c.chapter || null,
          section: c.section || null,
          quote: c.quote || '',
          confidence: Number.isFinite(Number(c.confidence)) ? Number(c.confidence) : 1,
          source: c.source === 'inference' ? 'inference' : 'book'
        }));
        const quotes = base.list({ kind: 'quote' }).filter((q) => q.source === 'book');
        return {
          answer: citations.length ? 'The cited passages are the only grounded material available in this batch.' : 'Insufficient evidence to answer from the library.',
          scope, mode, citations,
          quotes,
          needsReview: citations.some((c) => c.confidence < 0.7),
          unverified: citations.length === 0
        };
      },
      cancel: (payload) => ({ cancelled: true, id: payload && payload.id }),
      cite: (payload) => base.upsert(Object.assign({ kind: 'citation', source: 'book' }, payload || {}))
    },
    bookmarks: {
      navigate: (payload) => {
        const ref = parsePageRef(payload || {});
        emit('navigate', ref);
        return ref;
      },
      visit: (payload) => base.upsert(Object.assign({ kind: 'visit', visitedAt: now() }, payload || {})),
      recent: () => base.list({ kind: 'visit' }).slice(-20).reverse(),
      history: () => base.list({ kind: 'visit' }),
      lastPosition: (payload) => base.list({ kind: 'visit', bookId: payload && payload.bookId }).slice(-1)[0] || null,
      moveFolder: (payload) => base.upsert(Object.assign({ kind: 'folder' }, payload || {}))
    },
    handwriting: {
      styles: () => ['clear-natural', 'clear-rounded', 'clear-italic', 'messy-ink', 'messy-marker', 'chalk', 'brush', 'technical'],
      preview: (payload) => ({ fontId: payload && payload.fontId, sample: payload && payload.sample, licensed: true })
    },
    'reading-trails': {
      graph: (payload) => {
        const trailId = payload && (payload.id || payload.trailId);
        const steps = base.list({ kind: 'step' }).filter((s) => trailId == null || String(s.trailId) === String(trailId));
        const edges = base.list({ kind: 'edge' }).filter((e) => trailId == null || String(e.trailId) === String(trailId));
        return { nodes: steps.map((s) => ({ id: s.id, key: s.key, kind: s.kind, bookId: s.bookId, page: s.page })),
          edges: edges.map((e) => ({ from: e.from, to: e.to, kind: e.kind, status: e.status })) };
      },
      suggest: (payload) => ({
        steps: base.list({ kind: 'concept' }).slice(0, 12).map((c) => ({ id: c.id, kind: 'concept', title: c.title || c.quote, status: 'tentative' })),
        question: payload && payload.question ? String(payload.question) : null,
        needsConfirmation: true
      }),
      confirmSuggestion: (payload) => base.upsert(Object.assign({ kind: 'step', status: 'confirmed' }, payload || {})),
      convertToCourse: (payload) => ({ format: 'flipbook-course', trailId: payload && (payload.id || payload.trailId), steps: base.list({ kind: 'step' }) }),
      saveAsLearningPath: (payload) => base.upsert(Object.assign({ kind: 'learning-path' }, payload || {}))
    }
  };

  return Object.assign(base, aliases[feature] || {});
}

function overlap(a, b) {
  const tokenize = (s) => new Set(String(s || '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
  const A = tokenize(a);
  const B = tokenize(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return shared / Math.min(A.size, B.size);
}

function makeAdapter(feature) {
  const table = TABLES[feature];
  return {
    name: feature,
    version: 1,
    table,
    migrate(db) { schema(ensureDb(db), table); return true; },
    createService(ctx) { return createService(feature, ctx || {}); },
    registerIpc({ ipcMain, service, broadcast } = {}) {
      if (!ipcMain || typeof ipcMain.handle !== 'function') throw fail(`${feature}: ipcMain.handle is required`, 'EINVAL');
      const registered = new Set();
      const register = (op, fn) => {
        const name = channel(feature, op);
        if (registered.has(name)) throw fail(`duplicate batch5 channel: ${name}`, 'EDUPIPC');
        registered.add(name);
        ipcMain.handle(name, (_event, payload) => fn(payload || {}));
      };
      const known = new Set(baseOps());
      const extra = featureOps(feature);
      const ops = new Set([...known, ...extra]);
      for (const op of ops) {
        if (typeof service[op] === 'function') register(op, (p) => service[op](p));
      }
      if (!registered.has(channel(feature, 'list'))) register('list', (p) => service.list(p));
      return Array.from(registered);
    }
  };
}

function baseOps() {
  return ['list', 'get', 'upsert', 'remove', 'changed'];
}

function featureOps(feature) {
  const map = {
    'workspace-tabs': ['save', 'openAt', 'saveAnnotations'],
    'split-view': ['state', 'setLayout', 'sync'],
    'drawing-studio': ['create', 'update'],
    'sticky-notes': ['create', 'update', 'search', 'convertToJournal'],
    'selection-toolbar': ['capture', 'actions', 'apply'],
    'cross-links': ['suggest', 'link', 'neighbors', 'graph'],
    'ai-assistant': ['ask', 'cancel', 'cite'],
    bookmarks: ['navigate', 'visit', 'recent', 'history', 'lastPosition', 'moveFolder'],
    handwriting: ['styles', 'preview'],
    'reading-trails': ['graph', 'suggest', 'confirmSuggestion', 'convertToCourse', 'saveAsLearningPath']
  };
  return map[feature] || [];
}

module.exports = { createStore, createService, makeAdapter, TABLES, schema, overlap };
