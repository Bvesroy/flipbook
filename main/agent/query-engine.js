/**
 * main/agent/query-engine.js
 *
 * One search that answers questions, not one endpoint per table.
 *
 * An agent asks "particle physics published after 2015 that is not in the
 * thesis folder, tagged either theory or notes". That is text, an operator, a
 * date range, a negation, a folder exclusion and a tag disjunction in one
 * sentence. This engine turns that into a single query plan:
 *
 *   • the text part compiles to FTS5 syntax, so AND / OR / NOT and phrases are
 *     evaluated by SQLite's index rather than by pulling rows into JavaScript;
 *   • the structured part compiles to SQL predicates over `books` and the
 *     course tables;
 *   • the two are combined in one statement, so the cost of a filter is a scan
 *     of the filtered set, never of the whole library.
 *
 * Every hit carries provenance — which field matched, the snippet, the page,
 * which folder and which courses it belongs to — because an agent that cannot
 * say *why* a document matched cannot cite it.
 */

'use strict';

const { invalid } = require('../mcp/errors');

const FIELDS = new Set(['title', 'author', 'tag', 'category', 'folder', 'subject', 'publisher', 'genre', 'course', 'isbn', 'doi', 'year', 'note', 'annotation']);

const SORTS = {
  relevance: null,
  title: 'b.title COLLATE NOCASE',
  author: 'b.author COLLATE NOCASE',
  created_at: 'b.created_at',
  modified_at: 'b.modified_at',
  last_opened_at: 'b.last_opened_at',
  size_bytes: 'b.size_bytes',
  page_count: 'b.page_count',
  published_at: 'b.published_at'
};

// --------------------------------------------------------------------------
// Boolean expression parsing
// --------------------------------------------------------------------------

const TOKEN = /[()]|"(?:[^"\\]|\\.)*"|[^\s()"]+/g;

function tokenize(input) {
  const out = [];
  const text = String(input || '');
  let match;
  TOKEN.lastIndex = 0;
  while ((match = TOKEN.exec(text))) out.push(match[0]);
  return out;
}

/**
 * Recursive-descent parse of `a AND b OR NOT "c d"`.
 *
 * Precedence, loosest first: OR, AND, NOT, atom. Adjacent atoms mean AND, the
 * way a search box usually behaves.
 */
function parseExpression(input) {
  const tokens = tokenize(input);
  let index = 0;

  const peek = () => (index < tokens.length ? tokens[index] : null);
  const next = () => tokens[index++];
  const isOperator = (token) => /^(and|or|not)$/i.test(token || '');

  function parseOr() {
    let left = parseAnd();
    while (peek() && /^or$/i.test(peek())) {
      next();
      left = { type: 'or', left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    for (;;) {
      const token = peek();
      if (!token) break;
      if (/^or$/i.test(token) || token === ')') break;
      if (/^and$/i.test(token)) {
        next();
        left = { type: 'and', left, right: parseNot() };
        continue;
      }
      // `a AND b AND NOT c` and `a b NOT c` are the same query: a bare NOT
      // after a term is an implied AND, not an operator that ends the clause.
      // Only `or` and `)` can end one.
      if (isOperator(token) && !/^not$/i.test(token)) break;
      // Implicit AND between adjacent terms.
      left = { type: 'and', left, right: parseNot() };
    }
    return left;
  }

  function parseNot() {
    if (peek() && /^not$/i.test(peek())) {
      next();
      return { type: 'not', child: parseNot() };
    }
    return parseAtom();
  }

  function parseAtom() {
    const token = next();
    if (token == null) return null;
    if (token === '(') {
      const inner = parseOr();
      if (peek() === ')') next();
      return inner;
    }
    if (token === ')') return null;
    if (/^and$|^or$|^not$/i.test(token)) return parseAtom();

    const quoted = token.startsWith('"') && token.endsWith('"');
    const text = quoted ? token.slice(1, -1).replace(/\\"/g, '"') : token;
    const fieldMatch = /^([a-z_]+):(.+)$/i.exec(text);
    if (fieldMatch && FIELDS.has(fieldMatch[1].toLowerCase())) {
      return { type: 'term', field: fieldMatch[1].toLowerCase(), value: fieldMatch[2] };
    }
    return { type: 'term', field: null, value: text };
  }

  const ast = parseOr();
  return ast;
}

/** FTS5 string for one term: prefix match on the last token, phrase if quoted. */
function termToFts(term) {
  const value = String(term.value || '').trim();
  if (!value) return null;
  const words = value.match(/[\p{L}\p{N}_]+/gu) || [];
  if (!words.length) return null;
  if (words.length === 1) return `"${words[0].replace(/"/g, '""')}"*`;
  return `"${words.join(' ').replace(/"/g, '""')}"`;
}

/**
 * Compile to FTS5.
 *
 * Negation is only meaningful against a positive anchor; FTS5 has no unary NOT,
 * so `NOT x` alone is returned as an exclusion for the caller to apply.
 */
function toFts(ast, { negated = false } = {}) {
  if (!ast) return { match: null, exclude: [] };
  if (ast.type === 'term') {
    const fts = termToFts(ast);
    if (!fts) return { match: null, exclude: [] };
    return negated ? { match: null, exclude: [fts] } : { match: fts, exclude: [] };
  }
  if (ast.type === 'not') {
    return toFts(ast.child, { negated: !negated });
  }
  if (ast.type === 'and' || ast.type === 'or') {
    const left = toFts(ast.left, negated);
    const right = toFts(ast.right, negated);
    // De Morgan under negation: NOT (a AND b) is not something FTS5 can say;
    // the exclude list is applied as "must not match" per clause instead.
    if (negated) return { match: null, exclude: [...left.exclude, ...right.exclude, left.match, right.match].filter(Boolean) };
    const parts = [left.match, right.match].filter(Boolean);
    const joiner = ast.type === 'and' ? ' AND ' : ' OR ';
    return {
      match: parts.length ? `(${parts.join(joiner)})` : null,
      exclude: [...left.exclude, ...right.exclude]
    };
  }
  return { match: null, exclude: [] };
}

/** Collect every field-restricted term, which SQL answers better than FTS. */
function collectFields(ast, out = []) {
  if (!ast) return out;
  if (ast.type === 'term' && ast.field) out.push(ast);
  if (ast.left) collectFields(ast.left, out);
  if (ast.right) collectFields(ast.right, out);
  if (ast.child) collectFields(ast.child, out);
  return out;
}

// --------------------------------------------------------------------------
// SQL building
// --------------------------------------------------------------------------

function isoOrNull(value, label) {
  if (value == null || value === '') return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw invalid(`${label} is not a date: ${value}`, { value });
  return new Date(time).toISOString();
}

function buildConditions(filters = {}, { alias = 'b' } = {}) {
  const where = [];
  const params = [];
  const notes = [];

  const push = (sql, value) => {
    where.push(sql);
    if (value !== undefined) params.push(value);
  };

  if (filters.ids && filters.ids.length) {
    push(`${alias}.id IN (${filters.ids.map(() => '?').join(',')})`, ...[]);
    params.push(...filters.ids.map(Number));
  }
  if (filters.folderIds && filters.folderIds.length) {
    push(`${alias}.folder_id IN (${filters.folderIds.map(() => '?').join(',')})`);
    params.push(...filters.folderIds.map(Number));
  }
  if (filters.excludeFolderIds && filters.excludeFolderIds.length) {
    push(`${alias}.folder_id NOT IN (${filters.excludeFolderIds.map(() => '?').join(',')})`);
    params.push(...filters.excludeFolderIds.map(Number));
  }
  if (filters.fileTypes && filters.fileTypes.length) {
    push(`${alias}.format IN (${filters.fileTypes.map(() => '?').join(',')})`);
    params.push(...filters.fileTypes.map((type) => String(type).toLowerCase()));
  }
  if (filters.favorites === true) where.push(`${alias}.is_favorite = 1`);
  if (filters.shelf) push(`${alias}.shelf = ?`, String(filters.shelf));
  if (filters.origin) push(`${alias}.origin = ?`, String(filters.origin));
  if (filters.offlineState) push(`${alias}.offline_state = ?`, String(filters.offlineState));
  if (filters.author) push(`${alias}.author LIKE ?`, `%${filters.author}%`);

  for (const [key, column] of [['createdRange', 'created_at'], ['modifiedRange', 'modified_at'], ['openedRange', 'last_opened_at'], ['publishedRange', 'published_at']]) {
    const range = filters[key];
    if (!range) continue;
    const from = isoOrNull(range.from, `${key}.from`);
    const to = isoOrNull(range.to, `${key}.to`);
    if (from) push(`${alias}.${column} >= ?`, from);
    if (to) push(`${alias}.${column} <= ?`, to);
    notes.push({ filter: key, column, from, to });
  }

  if (filters.tags && filters.tags.length) {
    const mode = filters.tagsAny === false ? 'all' : 'any';
    if (mode === 'all') {
      where.push(`(
        SELECT COUNT(DISTINCT t.name) FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
        WHERE bt.book_id = ${alias}.id AND t.name IN (${filters.tags.map(() => '?').join(',')})
      ) = ${filters.tags.length}`);
      params.push(...filters.tags.map(String));
    } else {
      where.push(`EXISTS (
        SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
        WHERE bt.book_id = ${alias}.id AND t.name IN (${filters.tags.map(() => '?').join(',')})
      )`);
      params.push(...filters.tags.map(String));
    }
  }

  if (filters.courseIds && filters.courseIds.length) {
    where.push(`EXISTS (
      SELECT 1 FROM learn_course_books lcb WHERE lcb.book_id = ${alias}.id
        AND lcb.course_id IN (${filters.courseIds.map(() => '?').join(',')})
    )`);
    params.push(...filters.courseIds.map(Number));
  }
  if (filters.excludeCourseIds && filters.excludeCourseIds.length) {
    where.push(`NOT EXISTS (
      SELECT 1 FROM learn_course_books lcb WHERE lcb.book_id = ${alias}.id
        AND lcb.course_id IN (${filters.excludeCourseIds.map(() => '?').join(',')})
    )`);
    params.push(...filters.excludeCourseIds.map(Number));
  }
  if (filters.categoryIds && filters.categoryIds.length) {
    where.push(`EXISTS (
      SELECT 1 FROM book_categories bc WHERE bc.book_id = ${alias}.id
        AND bc.category_id IN (${filters.categoryIds.map(() => '?').join(',')})
    )`);
    params.push(...filters.categoryIds.map(Number));
  }
  if (filters.minPages != null) push(`${alias}.page_count >= ?`, Number(filters.minPages));
  if (filters.maxPages != null) push(`${alias}.page_count <= ?`, Number(filters.maxPages));

  return { where, params, notes };
}

/** Descendant ids for folders/courses so a parent filter means the subtree. */
function descendantFolderIds(store, rootIds) {
  const out = new Set();
  const walk = (id) => {
    if (out.has(id)) return;
    out.add(id);
    for (const child of store.listChildFolders(id) || []) walk(child.id);
  };
  for (const id of rootIds) walk(Number(id));
  return [...out];
}

// --------------------------------------------------------------------------
// The engine
// --------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {object} options.services  Flipbook services (store required)
 * @param {object} [options.events]
 */
function createQueryEngine({ services, events = null, log = () => {} } = {}) {
  const store = services.store;
  const db = store.getDb();

  const stmtCache = new Map();
  function prepare(sql) {
    const hit = stmtCache.get(sql);
    if (hit) return hit;
    const stmt = db.prepare(sql);
    if (stmtCache.size > 200) stmtCache.clear();
    stmtCache.set(sql, stmt);
    return stmt;
  }

  /** Which embedding-capable columns exist? Semantic search is opt-in. */
  function semanticAvailability() {
    try {
      const row = db.prepare("SELECT COUNT(*) AS n FROM research_papers WHERE embedding IS NOT NULL AND embedding != ''").get();
      const n = Number(row && row.n) || 0;
      return { available: n > 0, vectors: n, model: 'research_papers.embedding' };
    } catch (err) {
      return { available: false, vectors: 0, reason: err.message };
    }
  }

  function shapeHit(row, extra = {}) {
    return {
      source: 'library',
      type: row.format || 'pdf',
      id: Number(row.id),
      title: row.title || '',
      author: row.author || null,
      format: row.format || 'pdf',
      pageCount: row.page_count == null ? null : Number(row.page_count),
      sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
      folderId: row.folder_id == null ? null : Number(row.folder_id),
      folderPath: extra.folderPath || null,
      courses: extra.courses || [],
      tags: extra.tags || [],
      categories: extra.categories || [],
      isFavorite: Boolean(row.is_favorite),
      shelf: row.shelf || null,
      lastOpenedAt: row.last_opened_at || null,
      createdAt: row.created_at || null,
      modifiedAt: row.modified_at || null,
      ...extra
    };
  }

  /** Metadata the UI shows next to a search hit, in two batched queries. */
  function decorate(rows) {
    if (!rows.length) return [];
    const ids = rows.map((row) => Number(row.id));
    const placeholders = ids.map(() => '?').join(',');
    const tagsByBook = new Map();
    const catsByBook = new Map();
    const coursesByBook = new Map();
    const folders = new Map(store.listFolders().map((folder) => [Number(folder.id), folder]));

    try {
      for (const row of prepare(`SELECT bt.book_id AS id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id IN (${placeholders})`).all(...ids)) {
        if (!tagsByBook.has(row.id)) tagsByBook.set(row.id, []);
        tagsByBook.get(row.id).push(row.name);
      }
    } catch (_) {}
    try {
      for (const row of prepare(`SELECT bc.book_id AS id, c.name FROM book_categories bc JOIN categories c ON c.id = bc.category_id WHERE bc.book_id IN (${placeholders})`).all(...ids)) {
        if (!catsByBook.has(row.id)) catsByBook.set(row.id, []);
        catsByBook.get(row.id).push(row.name);
      }
    } catch (_) {}
    try {
      for (const row of prepare(`SELECT lcb.book_id AS id, lc.id AS courseId, lc.title FROM learn_course_books lcb JOIN learn_courses lc ON lc.id = lcb.course_id WHERE lcb.book_id IN (${placeholders})`).all(...ids)) {
        if (!coursesByBook.has(row.id)) coursesByBook.set(row.id, []);
        coursesByBook.get(row.id).push({ id: Number(row.courseId), title: row.title });
      }
    } catch (_) {}

    const trail = (folderId) => {
      if (folderId == null) return null;
      const folder = folders.get(Number(folderId));
      if (!folder) return null;
      const parts = [folder.name];
      let parent = folder.parent_id == null ? null : folders.get(Number(folder.parent_id));
      let guard = 0;
      while (parent && guard++ < 40) {
        parts.unshift(parent.name);
        parent = parent.parent_id == null ? null : folders.get(Number(parent.parent_id));
      }
      return parts.join(' / ');
    };

    return rows.map((row) =>
      shapeHit(row, {
        folderPath: trail(row.folder_id),
        tags: tagsByBook.get(row.id) || [],
        categories: catsByBook.get(row.id) || [],
        courses: coursesByBook.get(row.id) || []
      })
    );
  }

  /**
   * The library half of a search.
   *
   * @param {object} spec
   * @param {string} spec.query
   * @param {object} [spec.filters]
   * @param {boolean} [spec.includePageText]  search indexed page text too
   */
  function searchLibrary({ query = '', filters = {}, includePageText = true, limit = 50, offset = 0, sort = 'relevance', order = 'desc' } = {}) {
    const ast = parseExpression(query);
    const { match, exclude } = toFts(ast);
    const fieldTerms = collectFields(ast);
    const effective = { ...filters };

    // Field directives become SQL filters: author:feynman is an equality-ish
    // match on a column, not a full-text token.
    for (const term of fieldTerms) {
      if (term.field === 'title') effective.titleLike = term.value;
      else if (term.field === 'author') effective.author = term.value;
      else if (term.field === 'tag') effective.tags = [term.value];
      else if (term.field === 'publisher') effective.publisher = term.value;
      else if (term.field === 'genre') effective.genre = term.value;
      else if (term.field === 'subject') effective.subject = term.value;
    }
    if (effective.folderIds && effective.folderIds.length) {
      effective.folderIds = descendantFolderIds(store, effective.folderIds.map(Number));
    }

    const { where, params, notes } = buildConditions(effective);
    if (effective.titleLike) {
      where.push('b.title LIKE ?');
      params.push(`%${effective.titleLike}%`);
    }
    if (effective.publisher) {
      where.push('b.publisher LIKE ?');
      params.push(`%${effective.publisher}%`);
    }
    if (effective.genre) {
      where.push('b.genre LIKE ?');
      params.push(`%${effective.genre}%`);
    }
    if (effective.subject) {
      where.push('b.subject LIKE ?');
      params.push(`%${effective.subject}%`);
    }

    const provenance = [];
    const joins = [];
    let rankSelect = '0 AS rank';
    let scoreExpr = '0';

    if (match) {
      joins.push('JOIN book_search_fts f ON f.book_id = b.id');
      where.push('book_search_fts MATCH ?');
      params.unshift(match);
      rankSelect = 'bm25(book_search_fts, 10.0, 8.0, 6.0, 5.0, 5.0, 4.0, 4.0, 4.0, 2.5, 2.0, 1.5, 1.5) AS rank';
      scoreExpr = 'ABS(rank)';
      provenance.push({ clause: 'metadata', fts: match });
    }

    for (const excluded of exclude) {
      where.push(`b.id NOT IN (SELECT book_id FROM book_search_fts WHERE book_search_fts MATCH ?)`);
      params.push(excluded);
      provenance.push({ clause: 'excluded', fts: excluded });
    }

    const sortColumn = SORTS[sort] || null;
    const direction = String(order || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const orderBy = match && (sort === 'relevance' || !sortColumn)
      ? 'rank ASC'
      : `${sortColumn || SORTS.title} ${direction}`;

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const countSql = `SELECT COUNT(*) AS n FROM books b ${joins.join(' ')} ${whereSql}`;
    const rowsSql = `SELECT b.*, ${rankSelect} FROM books b ${joins.join(' ')} ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;

    let total = 0;
    let rows = [];
    try {
      const countRow = prepare(countSql).get(...params);
      total = Number(countRow && countRow.n) || 0;
      rows = prepare(rowsSql).all(...params, limit, offset);
    } catch (err) {
      log(`[agent] library query failed: ${err.message}`);
      throw invalid(`That query could not be run: ${err.message}`, { query, filters: effective });
    }

    let hits = decorate(rows).map((hit, index) => ({
      ...hit,
      score: match ? Math.round((1 / (1 + Math.abs(Number(rows[index].rank) || 0))) * 10000) / 10000 : null,
      matchedFields: match ? matchedFieldsFor(rows[index].id, match) : []
    }));

    // Page-text matches are separate evidence: a book whose title does not
    // contain the term but whose page 214 does is still a hit.
    if (includePageText && match) {
      const pageHits = searchPageText(match, { limit: Math.min(limit * 4, 200) });
      const byId = new Map(hits.map((hit) => [hit.id, hit]));
      const extraIds = [];
      for (const pageHit of pageHits) {
        if (byId.has(pageHit.bookId)) {
          const hit = byId.get(pageHit.bookId);
          hit.matchedPage = hit.matchedPage || pageHit.page;
          if (!hit.snippet) hit.snippet = pageHit.snippet;
          if (!hit.matchedFields.includes('pageText')) hit.matchedFields.push('pageText');
        } else {
          extraIds.push(pageHit.bookId);
        }
      }
      if (extraIds.length) {
        const extraWhere = [`b.id IN (${extraIds.map(() => '?').join(',')})`];
        const extraParams = [...extraIds];
        if (effective.folderIds && effective.folderIds.length) {
          extraWhere.push(`b.folder_id IN (${effective.folderIds.map(() => '?').join(',')})`);
          extraParams.push(...effective.folderIds);
        }
        try {
          const extraRows = prepare(`SELECT b.* FROM books b WHERE ${extraWhere.join(' AND ')} LIMIT ?`).all(...extraParams, 25);
          for (const hit of decorate(extraRows)) {
            const pageHit = pageHits.find((entry) => entry.bookId === hit.id);
            hits.push({
              ...hit,
              score: 0.5,
              matchedFields: ['pageText'],
              matchedPage: pageHit ? pageHit.page : null,
              snippet: pageHit ? pageHit.snippet : null
            });
          }
        } catch (_) {}
      }
      if (pageHits.length) provenance.push({ clause: 'pageText', hits: pageHits.length });
    }

    if (sort === 'relevance' && match) {
      hits.sort((a, b) => (b.score || 0) - (a.score || 0));
    }

    return { hits, total: Math.max(total, hits.length), provenance, filterNotes: notes, fts: match, excluded: exclude };
  }

  function matchedFieldsFor(bookId, fts) {
    try {
      const row = prepare(`SELECT title, author, tags, category, category_path, subject, description, publisher, genre FROM book_search_fts WHERE book_search_fts MATCH ? AND book_id = ?`).all(fts, bookId);
      if (!row.length) return [];
      const entry = row[0];
      const tokens = (fts.match(/[\p{L}\p{N}_]+/gu) || []).map((token) => token.toLowerCase());
      const out = [];
      for (const [field, value] of Object.entries(entry)) {
        const haystack = String(value || '').toLowerCase();
        if (!haystack) continue;
        if (tokens.some((token) => haystack.includes(token))) out.push(field === 'category_path' ? 'categoryPath' : field);
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  /** Cross-document page text search, with the snippet FTS5 computed. */
  function searchPageText(fts, { limit = 50 } = {}) {
    try {
      const rows = prepare(
        `SELECT book_id AS bookId, page, snippet(book_page_texts_fts, 2, '«', '»', '…', 18) AS snippet, rank
           FROM book_page_texts_fts WHERE book_page_texts_fts MATCH ? ORDER BY rank LIMIT ?`
      ).all(fts, Number(limit) || 50);
      return rows.map((row) => ({
        bookId: Number(row.bookId),
        page: Number(row.page),
        snippet: String(row.snippet || '').replace(/<[^>]+>/g, ''),
        rank: Number(row.rank) || 0
      }));
    } catch (err) {
      return [];
    }
  }

  /** Journal documents, matched on their extracted page text. */
  function searchJournals(query, { limit = 25 } = {}) {
    const journal = services.journal;
    if (!journal) return { available: false, hits: [] };
    try {
      const stats = journal.stats();
      const documents = journal.list({ limit: 500 }) || [];
      const words = (String(query).match(/[\p{L}\p{N}_]+/gu) || []).map((word) => word.toLowerCase());
      const hits = [];
      for (const doc of documents) {
        if (!words.length) break;
        let result = null;
        try {
          result = journal.search(doc.id, query, { limit: 5 });
        } catch (_) {
          result = null;
        }
        const matches = result && (result.matches || result.results || result.hits);
        if (Array.isArray(matches) && matches.length) {
          hits.push({
            source: 'journal',
            type: 'journal',
            id: doc.id,
            title: doc.title || 'Untitled journal',
            pageCount: doc.pageCount || null,
            matchedPage: matches[0].page || null,
            snippet: matches[0].snippet || matches[0].text || null,
            score: 1,
            matchedFields: ['pageText']
          });
        }
        if (hits.length >= limit) break;
      }
      return { available: true, hits, indexed: stats };
    } catch (err) {
      return { available: false, hits: [], reason: err.message };
    }
  }

  /** The research catalogue, which is the only place embeddings live. */
  function searchPapers(query, { limit = 25 } = {}) {
    if (!store.queryResearchPapers) return { available: false, hits: [] };
    try {
      const rows = store.queryResearchPapers(query, limit) || [];
      return {
        available: true,
        hits: rows.map((paper) => ({
          source: 'research',
          type: 'paper',
          id: paper.canonicalKey,
          title: paper.title,
          author: Array.isArray(paper.authors) ? paper.authors.slice(0, 3).join(', ') : null,
          year: paper.year || null,
          venue: paper.venue || null,
          doi: paper.doi || null,
          score: 1,
          matchedFields: ['catalogue']
        }))
      };
    } catch (err) {
      return { available: false, hits: [], reason: err.message };
    }
  }

  /**
   * The unified query. One call, one ranked list, provenance on every hit.
   */
  function search(input = {}) {
    const started = Date.now();
    const query = String(input.query || input.q || '').trim();
    const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 200);
    const offset = Math.max(Number(input.offset) || 0, 0);
    const filters = input.filters && typeof input.filters === 'object' ? input.filters : {};
    const sources = Array.isArray(input.sources) && input.sources.length ? new Set(input.sources) : new Set(['library', 'journals', 'research']);
    const mode = input.mode || 'auto';
    const semantic = semanticAvailability();

    let semanticInfo = null;
    if (mode === 'semantic') {
      semanticInfo = semantic.available
        ? { requested: 'semantic', used: 'catalogue-vector', ...semantic }
        : { requested: 'semantic', used: 'fulltext', fellBack: true, reason: 'No embeddings are stored in this library yet.', ...semantic };
    }

    const library = sources.has('library')
      ? searchLibrary({
          query,
          filters,
          includePageText: input.includePageText !== false,
          limit,
          offset,
          sort: input.sort || 'relevance',
          order: input.order || 'desc'
        })
      : { hits: [], total: 0, provenance: [], fts: null, excluded: [] };

    const journals = sources.has('journals') ? searchJournals(query, { limit: Math.min(limit, 25) }) : { hits: [] };
    const papers = sources.has('research') ? searchPapers(query, { limit: Math.min(limit, 25) }) : { hits: [] };

    const items = [...library.hits, ...journals.hits, ...papers.hits].slice(0, limit);
    const took = Date.now() - started;

    if (events) {
      events.emit('query.completed', { query, sources: [...sources], hits: items.length, tookMs: took }, { source: 'query' });
    }

    return {
      query,
      mode,
      items,
      page: {
        limit,
        offset,
        count: items.length,
        total: library.total + (journals.hits ? journals.hits.length : 0) + (papers.hits ? papers.hits.length : 0),
        hasMore: items.length === limit
      },
      tookMs: took,
      plan: {
        sources: [...sources],
        fts: library.fts,
        excluded: library.excluded,
        provenance: library.provenance,
        filters: library.filterNotes,
        index: { metadata: 'book_search_fts', pageText: 'book_page_texts_fts' }
      },
      semantic: semanticInfo || { requested: mode, ...semantic },
      availability: {
        library: Boolean(services.store),
        journals: Boolean(services.journal),
        research: Boolean(store.queryResearchPapers)
      }
    };
  }

  /** Facets an agent needs to build a follow-up filter without guessing. */
  function facets() {
    const out = { formats: {}, folders: [], tags: [], courses: [], years: [], shelves: {} };
    try {
      for (const row of prepare('SELECT IFNULL(format, "pdf") AS f, COUNT(*) AS n FROM books GROUP BY f').all()) out.formats[row.f] = Number(row.n);
      for (const row of prepare("SELECT IFNULL(shelf, 'unsorted') AS s, COUNT(*) AS n FROM books GROUP BY s").all()) out.shelves[row.s] = Number(row.n);
      for (const row of prepare('SELECT COUNT(*) AS n FROM books WHERE folder_id IS NULL').all()) out.unshelved = Number(row.n);
    } catch (_) {}
    try {
      out.folders = (store.listFoldersWithCounts() || []).map((folder) => ({ id: folder.id, name: folder.name, parentId: folder.parent_id, count: folder.count || 0 }));
    } catch (_) {}
    try {
      out.tags = (store.listAllTags() || []).map((tag) => ({ id: tag.id, name: tag.name }));
    } catch (_) {}
    try {
      out.courses = prepare('SELECT id, title FROM learn_courses ORDER BY sort_order, id').all().map((row) => ({ id: Number(row.id), title: row.title }));
    } catch (_) {}
    try {
      out.years = prepare("SELECT substr(IFNULL(published_at, created_at), 1, 4) AS y, COUNT(*) AS n FROM books GROUP BY y ORDER BY y DESC LIMIT 40").all().map((row) => ({ year: row.y, count: Number(row.n) }));
    } catch (_) {}
    return out;
  }

  return { search, searchLibrary, searchPageText, searchJournals, searchPapers, facets, semanticAvailability, parseExpression, toFts, buildConditions, _db: db };
}

module.exports = { createQueryEngine, parseExpression, toFts, buildConditions, collectFields, SORTS, FIELDS };
