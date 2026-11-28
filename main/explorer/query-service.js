/* ============================================================================
   Library Explorer — read queries.

   Six views, three sections, one result set. This module is the only place that
   turns a filter, a sort key, a search string or a smart-collection rule into
   SQL, so "what is in the Offline section" has exactly one answer no matter
   which view is asking.

   Two rules hold throughout:

     1. Every caller value is a bound parameter. The only text interpolated into
        SQL is a statement from a whitelist (a sort expression, a condition
        fragment, an integer-clamped LIMIT). A search box is not a query
        language, and `title; DROP TABLE books` is a document title.
     2. A filter and the facet that counts it must use the same predicate. That
        is why `predicate()` is shared by both: a facet that says "12 Physics"
        next to a list of 9 Physics documents is worse than no facet.
   ========================================================================== */

const {
  SORT_KEYS,
  BOOK_EXTENSIONS,
  NOTE_EXTENSIONS,
  describeDocument,
  validateRule,
  deriveDocType,
  docUid
} = require('./contracts');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/* ---------------------------------------------------------------- SQL pieces
   These mirror the derivations in contracts.js. They are written once here so
   snapshot, facets, timeline and compileRule cannot disagree about, say, what
   "in-progress" means.
   -------------------------------------------------------------------------- */

const READING_STATE_SQL = `(
  CASE
    WHEN b.reading_state IN ('unread','started','in-progress','completed','paused','archived')
      THEN b.reading_state
    WHEN b.page_count > 0 AND b.last_page IS NOT NULL AND b.last_page >= b.page_count
      THEN 'completed'
    WHEN b.last_page IS NOT NULL AND b.last_page > 0
      THEN 'in-progress'
    WHEN b.last_opened_at IS NOT NULL
      THEN 'started'
    ELSE 'unread'
  END
)`;

const PROGRESS_SQL = `(
  CASE
    WHEN b.page_count > 0 AND b.last_page IS NOT NULL AND b.last_page > 0
      THEN MIN(1.0, CAST(b.last_page AS REAL) / b.page_count)
    ELSE 0.0
  END
)`;

const SYNC_STATE_SQL = `(
  CASE
    WHEN b.sync_state IN ('local','synced','pending','conflict','remote-only','error')
      THEN b.sync_state
    WHEN b.storage_status = 'missing' THEN 'error'
    WHEN COALESCE(b.origin, b.source, 'local') = 'remote' OR b.source = 'remote' THEN (
      CASE b.offline_state
        WHEN 'complete' THEN 'synced'
        WHEN 'downloading' THEN 'pending'
        WHEN 'stale' THEN 'conflict'
        ELSE 'remote-only'
      END
    )
    ELSE 'local'
  END
)`;

/**
 * Document kind, derived the same way `deriveDocType` does in JavaScript.
 *
 * A PDF is a paper when something has already established that it is one: the
 * arXiv provider, an explicit genre, or a metadata row carrying an identifier
 * a paper would have. A PDF nobody has described is a document, which is the
 * honest answer — calling every PDF a paper inflates "Unread Papers" with the
 * user's scanned receipts.
 */
const DOC_TYPE_SQL = `(
  COALESCE(
    b.doc_type,
    CASE
      WHEN lower(COALESCE(b.format, '')) IN (${[...BOOK_EXTENSIONS].map((x) => `'${x}'`).join(',')})
        THEN 'book'
      WHEN lower(COALESCE(b.format, '')) IN (${[...NOTE_EXTENSIONS].map((x) => `'${x}'`).join(',')})
        THEN 'note'
      WHEN lower(COALESCE(b.format, 'pdf')) = 'pdf' THEN (
        CASE WHEN b.genre = 'paper'
               OR b.remote_provider = 'arxiv'
               OR EXISTS (
                    SELECT 1 FROM paper_meta x
                     WHERE x.book_id = b.id
                       AND (x.arxiv_id IS NOT NULL OR x.doi IS NOT NULL)
                  )
               OR EXISTS (
                    SELECT 1 FROM publication_meta y
                     WHERE y.book_id = b.id
                       AND (y.arxiv_id IS NOT NULL OR y.doi IS NOT NULL
                            OR y.venue IS NOT NULL OR y.citation_count IS NOT NULL)
                  )
             THEN 'paper'
             ELSE 'document'
        END
      )
      ELSE 'document'
    END
  )
)`;

/** The four-digit publication year, from the row or from its metadata row. */
const YEAR_SQL = `(
  COALESCE(
    CASE WHEN substr(COALESCE(b.published_at, ''), 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
         THEN CAST(substr(b.published_at, 1, 4) AS INTEGER) END,
    (SELECT CASE WHEN substr(COALESCE(pm.year, ''), 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
                 THEN CAST(substr(pm.year, 1, 4) AS INTEGER) END
       FROM publication_meta pm WHERE pm.book_id = b.id LIMIT 1)
  )
)`;

/** Notes plus bookmarks: what "most referenced" actually counts. */
const NOTES_SQL = `(
  (SELECT COUNT(*) FROM notes n WHERE n.book_id = b.id) +
  (SELECT COUNT(*) FROM bookmarks bm WHERE bm.book_id = b.id)
)`;

const SORT_EXPRESSIONS = {
  title: 'b.title COLLATE NOCASE',
  author: 'b.author COLLATE NOCASE',
  size: 'b.size_bytes',
  added: 'b.created_at',
  modified: 'b.modified_at',
  opened: 'b.last_opened_at',
  published: YEAR_SQL,
  pages: 'b.page_count',
  progress: PROGRESS_SQL,
  type: 'b.format COLLATE NOCASE'
};

const SCOPE_SQL = {
  offline: "((b.origin IS NULL OR b.origin != 'remote') AND (b.source IS NULL OR b.source != 'remote'))",
  cloud: "((b.origin = 'remote' OR b.source = 'remote'))",
  all: '1'
};

/** Escape a LIKE pattern so a literal % or _ in a title stays literal. */
function likeValue(value) {
  return String(value).replace(/[\\%_]/g, (match) => '\\' + match);
}

function toSqlTimestamp(date) {
  // SQLite stores `datetime('now')` as UTC 'YYYY-MM-DD HH:MM:SS'.
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function daysAgo(days) {
  const date = new Date(Date.now() - Number(days) * 86400000);
  return toSqlTimestamp(date);
}

function compileRule(rule) {
  const checked = validateRule(rule);
  if (!checked.ok) throw new Error(checked.reason);

  const fragments = [];
  const params = [];

  for (const condition of checked.rule.conditions) {
    const { field, op, value } = condition;

    const numeric = ['year', 'progress', 'addedWithinDays', 'openedWithinDays', 'notesMin'].includes(field);

    const columnFor = () => {
      switch (field) {
        case 'category': return 'b.category';
        case 'subcategory': return 'b.subcategory';
        case 'author': return 'b.author';
        case 'publisher': return 'b.publisher';
        case 'format': return 'b.format';
        case 'docType': return DOC_TYPE_SQL;
        case 'year': return YEAR_SQL;
        case 'readingState': return READING_STATE_SQL;
        case 'syncState': return SYNC_STATE_SQL;
        case 'progress': return PROGRESS_SQL;
        default: return null;
      }
    };

    const lower = (text) => String(text).toLowerCase();

    // A category lives in two places: the legacy `books.category` string and
    // the `book_categories` assignment table the organisation features write.
    // A smart collection that matched only one of them would quietly miss half
    // the user's documents, so every operator here checks both.
    const categoryCondition = (operator, values) => {
      // The legacy string column, matched directly.
      let legacySql;
      let legacyParams;
      // The assignment table, matched against the named category *and its
      // descendants*: a document filed under "Neural Networks" belongs to the
      // "Artificial Intelligence" collection, because the user's tree says so.
      let nameSql;
      let nameParams;

      if (operator === 'contains') {
        legacySql = "b.category LIKE ? ESCAPE '\\'";
        legacyParams = [`%${likeValue(values)}%`];
        nameSql = "name LIKE ? ESCAPE '\\'";
        nameParams = [`%${likeValue(values)}%`];
      } else if (operator === 'in') {
        const list = Array.isArray(values) ? values : [values];
        const marks = list.map(() => '?').join(',');
        legacySql = `b.category IN (${marks})`;
        legacyParams = list.map(String);
        nameSql = `lower(name) IN (${marks})`;
        nameParams = list.map(lower);
      } else {
        legacySql = 'b.category = ?';
        legacyParams = [String(values)];
        nameSql = 'name = ?';
        nameParams = [String(values)];
      }

      const subtree = `WITH RECURSIVE match(id) AS (
          SELECT id FROM categories WHERE ${nameSql}
          UNION ALL
          SELECT c.id FROM categories c JOIN match m ON c.parent_id = m.id
        ) SELECT id FROM match`;

      fragments.push(`(
        ${legacySql}
        OR EXISTS (
          SELECT 1 FROM book_categories bc
           WHERE bc.book_id = b.id AND bc.category_id IN (${subtree})
        )
      )`);
      params.push(...legacyParams, ...nameParams);
    };

    switch (field) {
      case 'category': {
        categoryCondition(op, value);
        break;
      }
      case 'tag': {
        if (op === 'eq' || op === 'contains') {
          fragments.push(`EXISTS (
            SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = b.id AND t.name LIKE ? ESCAPE '\\'
          )`);
          params.push(op === 'eq' ? String(value) : `%${likeValue(value)}%`);
        } else if (op === 'in') {
          const list = Array.isArray(value) ? value : [value];
          fragments.push(`EXISTS (
            SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = b.id AND lower(t.name) IN (${list.map(() => '?').join(',')})
          )`);
          params.push(...list.map(lower));
        }
        break;
      }
      case 'addedWithinDays': {
        fragments.push('julianday(b.created_at) >= julianday(?)');
        params.push(daysAgo(value));
        break;
      }
      case 'openedWithinDays': {
        fragments.push('b.last_opened_at IS NOT NULL AND julianday(b.last_opened_at) >= julianday(?)');
        params.push(daysAgo(value));
        break;
      }
      case 'notesMin': {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new Error('notesMin needs a number.');
        fragments.push(`${NOTES_SQL} >= ?`);
        params.push(n);
        break;
      }
      default: {
        const column = columnFor();
        if (!column) throw new Error(`Unknown condition field: ${field}`);
        if (op === 'contains') {
          fragments.push(`${column} LIKE ? ESCAPE '\\'`);
          params.push(`%${likeValue(value)}%`);
        } else if (op === 'in') {
          const list = Array.isArray(value) ? value : [value];
          fragments.push(`${column} IN (${list.map(() => '?').join(',')})`);
          params.push(...list.map((entry) => (numeric ? Number(entry) : String(entry))));
        } else if (op === 'between') {
          if (!Array.isArray(value) || value.length !== 2) throw new Error('between needs [min, max].');
          fragments.push(`${column} BETWEEN ? AND ?`);
          params.push(...value.map((entry) => (numeric ? Number(entry) : String(entry))));
        } else if (op === 'gte') {
          fragments.push(`${column} >= ?`);
          params.push(numeric ? Number(value) : String(value));
        } else if (op === 'lte') {
          fragments.push(`${column} <= ?`);
          params.push(numeric ? Number(value) : String(value));
        } else {
          fragments.push(`${column} = ?`);
          params.push(numeric ? Number(value) : String(value));
        }
        break;
      }
    }
  }

  if (!fragments.length) throw new Error('A smart collection needs at least one usable condition.');
  const joiner = checked.rule.match === 'any' ? ' OR ' : ' AND ';
  return { where: fragments.map((fragment) => `(${fragment})`).join(joiner), params };
}

function createQueryService({ store } = {}) {
  if (!store || !store._db) throw new Error('createQueryService needs a store');
  const db = store._db;

  const statements = new Map();
  function stmt(sql) {
    const hit = statements.get(sql);
    if (hit) return hit;
    const prepared = db.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }

  // ------------------------------- predicates -------------------------------

  /**
   * Build the WHERE body for a filter set.
   *
   * Returns `{ clauses, params }` so a caller can AND another predicate on (as
   * snapshot does for smart collections) without re-parsing anything.
   */
  function predicate({ filters = {}, query = '' } = {}) {
    const clauses = ['b.deleted_at IS NULL'];
    const params = [];

    const scope = filters.scope && SCOPE_SQL[filters.scope] ? filters.scope : null;
    if (scope) clauses.push(SCOPE_SQL[scope]);

    const add = (sql, ...values) => {
      clauses.push(sql);
      params.push(...values);
    };

    if (filters.categoryId != null) {
      add(`b.id IN (
        WITH RECURSIVE subtree(id) AS (
          SELECT id FROM categories WHERE id = ?
          UNION ALL
          SELECT c.id FROM categories c JOIN subtree s ON c.parent_id = s.id
        )
        SELECT bc.book_id FROM book_categories bc JOIN subtree s ON s.id = bc.category_id
      )`, Number(filters.categoryId));
    }
    if (filters.category) {
      const like = `%${likeValue(filters.category)}%`;
      add(`(b.category LIKE ? ESCAPE '\\' OR b.id IN (
        SELECT bc.book_id FROM book_categories bc
          JOIN categories c ON c.id = bc.category_id
         WHERE c.name LIKE ? ESCAPE '\\'
      ))`, like, like);
    }
    if (filters.subcategory) {
      const like = `%${likeValue(filters.subcategory)}%`;
      add(`(b.subcategory LIKE ? ESCAPE '\\' OR b.sub_subcategory LIKE ? ESCAPE '\\')`, like, like);
    }
    if (filters.subject) {
      add("b.subject LIKE ? ESCAPE '\\'", `%${likeValue(filters.subject)}%`);
    }
    if (filters.author) {
      add("b.author LIKE ? ESCAPE '\\'", `%${likeValue(filters.author)}%`);
    }
    if (filters.publisher) {
      add("b.publisher LIKE ? ESCAPE '\\'", `%${likeValue(filters.publisher)}%`);
    }
    if (filters.year != null && filters.year !== '') {
      add(`${YEAR_SQL} = ?`, Number(filters.year));
    }
    if (filters.yearFrom != null && filters.yearFrom !== '') {
      add(`${YEAR_SQL} >= ?`, Number(filters.yearFrom));
    }
    if (filters.yearTo != null && filters.yearTo !== '') {
      add(`${YEAR_SQL} <= ?`, Number(filters.yearTo));
    }
    if (filters.fileType) {
      add('lower(b.format) = lower(?)', String(filters.fileType));
    }
    if (filters.docType) {
      add(`${DOC_TYPE_SQL} = ?`, String(filters.docType));
    }
    if (filters.tag) {
      add(`EXISTS (
        SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
         WHERE bt.book_id = b.id AND t.name LIKE ? ESCAPE '\\'
      )`, `%${likeValue(filters.tag)}%`);
    }
    if (filters.readingState) {
      add(`${READING_STATE_SQL} = ?`, String(filters.readingState));
    }
    if (filters.syncState) {
      add(`${SYNC_STATE_SQL} = ?`, String(filters.syncState));
    }
    if (filters.folderId != null) {
      add(`b.folder_id IN (
        WITH RECURSIVE subtree(id) AS (
          SELECT id FROM folders WHERE id = ?
          UNION
          SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
        )
        SELECT id FROM subtree
      )`, Number(filters.folderId));
    }
    if (filters.dirPath) {
      const dir = String(filters.dirPath).replace(/[\\/]+$/, '');
      add("(b.path = ? OR b.path LIKE ? ESCAPE '\\')", dir, `${likeValue(dir)}/%`);
    }
    if (filters.favorite) {
      add('b.is_favorite = 1');
    }
    if (filters.addedWithinDays != null) {
      add('julianday(b.created_at) >= julianday(?)', daysAgo(filters.addedWithinDays));
    }
    if (filters.openedWithinDays != null) {
      add('b.last_opened_at IS NOT NULL AND julianday(b.last_opened_at) >= julianday(?)', daysAgo(filters.openedWithinDays));
    }

    const text = String(query || '').trim();
    if (text) {
      const like = `%${likeValue(text)}%`;
      add(`(
        b.title LIKE ? ESCAPE '\\'
        OR b.author LIKE ? ESCAPE '\\'
        OR b.path LIKE ? ESCAPE '\\'
        OR b.publisher LIKE ? ESCAPE '\\'
        OR b.subject LIKE ? ESCAPE '\\'
        OR b.description LIKE ? ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM book_tags bt2 JOIN tags t2 ON t2.id = bt2.tag_id
           WHERE bt2.book_id = b.id AND t2.name LIKE ? ESCAPE '\\'
        )
      )`, like, like, like, like, like, like, like);
    }

    return { clauses, params, like: text ? `%${likeValue(text)}%` : null };
  }

  // ------------------------------- ordering -------------------------------

  function orderBy(sort, order) {
    const key = SORT_KEYS[sort] ? sort : 'added';
    const spec = SORT_KEYS[key];
    const direction = order === 'asc' || order === 'desc' ? order : spec.defaultOrder;
    const expression = SORT_EXPRESSIONS[key] || SORT_EXPRESSIONS.added;
    // NULLs sort last in both directions: a document with no publication year
    // is not "older than everything", it is simply undated.
    return `ORDER BY (${expression}) IS NULL ASC, ${expression} ${direction.toUpperCase()}, b.id DESC`;
  }

  // -------------------------------- snapshot --------------------------------

  function snapshot({
    scope = 'offline',
    filters = {},
    sort = 'added',
    order = null,
    query = '',
    limit = 200,
    offset = 0
  } = {}) {
    const started = Date.now();
    const safeScope = SCOPE_SQL[scope] ? scope : 'offline';
    // `0` is a deliberate request for the smallest page, not a missing value:
    // a caller that computed an empty window should get one row back, not two
    // hundred. Only a non-number falls back to the default.
    const rawLimit = Number(limit);
    const boundedLimit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(1000, Math.trunc(rawLimit)))
      : 200;
    const boundedOffset = Math.max(0, Number(offset) || 0);

    const effective = { ...filters, scope: safeScope };
    let clauses, params;
    if (filters.smartCollectionId != null) {
      const resolved = resolveSmartCollection(filters.smartCollectionId);
      const built = predicate({ filters: effective, query });
      clauses = built.clauses;
      params = built.params;
      if (resolved) {
        const compiled = compileRule(resolved.rule);
        clauses.push(`(${compiled.where})`);
        params.push(...compiled.params);
      }
    } else {
      const built = predicate({ filters: effective, query });
      clauses = built.clauses;
      params = built.params;
    }

    const where = clauses.join(' AND ');
    const total = stmt(`SELECT COUNT(*) AS n FROM books b WHERE ${where}`).get(...params).n;

    // A search is ranked by where the match landed, then by the chosen sort.
    // Without this, searching a title that also appears in twelve paths returns
    // the paths first, which is not what the reader meant.
    let ordering = orderBy(sort, order);
    let orderParams = [];
    if (query && String(query).trim()) {
      const like = `%${likeValue(query)}%`;
      ordering = `ORDER BY CASE
        WHEN b.title LIKE ? ESCAPE '\\' THEN 0
        WHEN b.author LIKE ? ESCAPE '\\' THEN 1
        ELSE 2
      END,
      CASE WHEN b.title LIKE ? ESCAPE '\\' THEN length(b.title) ELSE 1000000 END ASC,
      ${ordering.replace(/^ORDER BY /, '')}`;
      orderParams = [like, like, like];
    }

    const rows = stmt(`SELECT b.* FROM books b WHERE ${where} ${ordering} LIMIT ? OFFSET ?`)
      .all(...params, ...orderParams, boundedLimit, boundedOffset);

    const described = describeRows(rows);

    return {
      scope: safeScope,
      rows: described,
      total,
      limit: boundedLimit,
      offset: boundedOffset,
      sort: SORT_KEYS[sort] ? sort : 'added',
      order: order || SORT_KEYS[SORT_KEYS[sort] ? sort : 'added'].defaultOrder,
      tookMs: Date.now() - started
    };
  }

  /** Attach tags, note counts and a resolved doc type to raw rows, in bulk. */
  function describeRows(rows) {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(',');

    const tagRows = stmt(`
      SELECT bt.book_id AS book_id, t.name AS name
        FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
       WHERE bt.book_id IN (${placeholders})
       ORDER BY t.name COLLATE NOCASE
    `).all(...ids);
    const tagsByBook = new Map();
    for (const row of tagRows) {
      if (!tagsByBook.has(row.book_id)) tagsByBook.set(row.book_id, []);
      tagsByBook.get(row.book_id).push(row.name);
    }

    const noteRows = stmt(`
      SELECT book_id, SUM(n) AS n FROM (
        SELECT book_id, COUNT(*) AS n FROM notes WHERE book_id IN (${placeholders}) GROUP BY book_id
        UNION ALL
        SELECT book_id, COUNT(*) AS n FROM bookmarks WHERE book_id IN (${placeholders}) GROUP BY book_id
      ) GROUP BY book_id
    `).all(...ids, ...ids);
    const notesByBook = new Map(noteRows.map((row) => [row.book_id, row.n]));

    return rows.map((row) =>
      describeDocument(row, {
        tags: tagsByBook.get(row.id) || [],
        notes: notesByBook.get(row.id) || 0
      })
    );
  }

  // --------------------------------- facets ---------------------------------

  function facets({ scope = 'offline', filters = {}, query = '' } = {}) {
    const built = predicate({ filters: { ...filters, scope }, query });
    const where = built.clauses.join(' AND ');
    const params = built.params;

    const group = (expression, { limit = 50, alias = 'value' } = {}) =>
      stmt(`
        SELECT ${expression} AS ${alias}, COUNT(*) AS count
          FROM books b
         WHERE ${where} AND ${expression} IS NOT NULL AND ${expression} != ''
         GROUP BY ${alias}
         ORDER BY count DESC, ${alias} COLLATE NOCASE ASC
         LIMIT ?
      `).all(...params, limit);

    const categories = stmt(`
      SELECT c.id AS id, c.name AS name, c.parent_id AS parentId, c.color AS color, COUNT(*) AS count
        FROM books b
        JOIN book_categories bc ON bc.book_id = b.id
        JOIN categories c ON c.id = bc.category_id
       WHERE ${where}
       GROUP BY c.id
       ORDER BY count DESC, c.name COLLATE NOCASE ASC
    `).all(...params);

    const folders = stmt(`
      SELECT f.id AS id, f.name AS name, f.kind AS kind, COUNT(*) AS count
        FROM books b JOIN folders f ON f.id = b.folder_id
       WHERE ${where}
       GROUP BY f.id
       ORDER BY count DESC, f.name COLLATE NOCASE ASC
    `).all(...params);

    const tags = stmt(`
      SELECT t.name AS value, COUNT(DISTINCT b.id) AS count
        FROM books b
        JOIN book_tags bt ON bt.book_id = b.id
        JOIN tags t ON t.id = bt.tag_id
       WHERE ${where}
       GROUP BY t.id
       ORDER BY count DESC, t.name COLLATE NOCASE ASC
       LIMIT 50
    `).all(...params);

    const totalsRow = stmt(`
      SELECT COUNT(*) AS documents,
             IFNULL(SUM(b.size_bytes), 0) AS sizeBytes,
             IFNULL(SUM(b.page_count), 0) AS pages
        FROM books b WHERE ${where}
    `).get(...params);

    const readingRows = stmt(`
      SELECT ${READING_STATE_SQL} AS value, COUNT(*) AS count
        FROM books b WHERE ${where} GROUP BY value
    `).all(...params);
    const readingMap = Object.fromEntries(readingRows.map((row) => [row.value, row.count]));

    return {
      categories,
      folders,
      tags,
      authors: group('b.author'),
      publishers: group('b.publisher'),
      years: group(YEAR_SQL).map((row) => ({ value: String(row.value), label: String(row.value), count: row.count })),
      docTypes: group(DOC_TYPE_SQL),
      formats: group('b.format'),
      readingStates: readingRows,
      syncStates: stmt(`
        SELECT ${SYNC_STATE_SQL} AS value, COUNT(*) AS count
          FROM books b WHERE ${where} GROUP BY value
      `).all(...params),
      totals: {
        ...totalsRow,
        unread: readingMap.unread || 0,
        inProgress: (readingMap['in-progress'] || 0) + (readingMap.started || 0),
        completed: readingMap.completed || 0
      }
    };
  }

  // -------------------------------- timeline --------------------------------

  function timeline({ scope = 'offline', filters = {}, by = 'published' } = {}) {
    const columns = { published: 'b.published_at', added: 'b.created_at', opened: 'b.last_opened_at' };
    const column = columns[by] || columns.published;
    const built = predicate({ filters: { ...filters, scope } });
    const where = built.clauses.join(' AND ');
    const params = built.params;

    const keySql = `CASE WHEN ${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]*'
                         THEN substr(${column}, 1, 7) END`;

    const buckets = stmt(`
      SELECT ${keySql} AS key, COUNT(*) AS count
        FROM books b
       WHERE ${where}
       GROUP BY key
       ORDER BY key DESC
    `).all(...params).filter((bucket) => bucket.key);

    const undated = stmt(`
      SELECT COUNT(*) AS n FROM books b WHERE ${where} AND ${keySql} IS NULL
    `).get(...params).n;

    // One windowed query for every bucket's documents: asking SQLite for the
    // first fifty of each bucket keeps the payload bounded without a query per
    // month, and a library with thirty years of papers still answers in one
    // statement.
    const docs = stmt(`
      WITH keyed AS (
        SELECT b.*, ${keySql} AS bucket_key,
               ROW_NUMBER() OVER (PARTITION BY ${keySql} ORDER BY b.created_at DESC, b.id DESC) AS rn
          FROM books b
         WHERE ${where} AND ${keySql} IS NOT NULL
      )
      SELECT * FROM keyed WHERE rn <= 50 ORDER BY bucket_key DESC, rn ASC
    `).all(...params);

    const docsByBucket = new Map();
    for (const row of docs) {
      if (!docsByBucket.has(row.bucket_key)) docsByBucket.set(row.bucket_key, []);
      docsByBucket.get(row.bucket_key).push(row);
    }

    return {
      by: columns[by] ? by : 'published',
      buckets: buckets.map((bucket) => {
        const [yearText, monthText] = bucket.key.split('-');
        const year = Number(yearText);
        const month = Number(monthText);
        return {
          key: bucket.key,
          label: `${MONTHS[Math.max(0, Math.min(11, month - 1))]} ${year}`,
          year,
          month,
          count: bucket.count,
          documents: describeRows(docsByBucket.get(bucket.key) || [])
        };
      }),
      undated
    };
  }

  // --------------------------------- folders --------------------------------

  /**
   * The user's filesystem and registered folder links share one browseable tree.
   *
   * Local directories still follow the paths documents actually occupy; links
   * add identity and cloud folders add a place to browse documents with no disk
   * path at all.
   */
  function folders({ scope = 'offline', filters = {} } = {}) {
    const built = predicate({ filters: { ...filters, scope } });
    const where = built.clauses.join(' AND ');
    const nodePath = require('node:path');
    const fs = require('node:fs');

    // Only documents that live on this filesystem have a folder structure.
    // A cloud row's `path` is a provider path, not a mount point, so drawing it
    // into a local tree would be a lie about where the file is.
    const rows = stmt(`
      SELECT b.path AS path
        FROM books b
       WHERE ${where}
         AND b.path IS NOT NULL
         AND (b.origin IS NULL OR b.origin != 'remote')
         AND (b.source IS NULL OR b.source != 'remote')
    `).all(...built.params);

    const dirs = new Set();
    for (const row of rows) {
      const dir = nodePath.dirname(row.path);
      if (!dir || dir === '.' || dir === row.path) continue;
      dirs.add(nodePath.resolve(dir));
    }
    const rootFolders = store.listRootFolders();
    const folderRows = [];
    const seenFolders = new Set();
    const visitFolder = (folder) => {
      if (!folder || folder.kind === 'collection' || seenFolders.has(folder.id)) return;
      seenFolders.add(folder.id);
      folderRows.push(folder);
      for (const child of store.listChildFolders(folder.id)) visitFolder(child);
    };
    rootFolders.forEach(visitFolder);

    for (const folder of folderRows) {
      if (folder.path) dirs.add(nodePath.resolve(folder.path));
    }

    // Root the tree at the deepest directory every document shares. A single
    // library in ~/Documents/Papers therefore opens at Papers, not at "/" with
    // Users and Volumes beside it, and two libraries on different volumes open
    // at the one place they genuinely have in common.
    const split = (value) => value.split('/').filter(Boolean);
    let prefix = dirs.size ? split([...dirs][0]) : [];
    for (const dir of dirs) {
      const parts = split(dir);
      let index = 0;
      while (index < prefix.length && index < parts.length && prefix[index] === parts[index]) index += 1;
      prefix = prefix.slice(0, index);
    }
    const rootPath = prefix.length ? '/' + prefix.join('/') : '/';

    const nodes = new Map();
    const ensure = (dir) => {
      if (nodes.has(dir)) return nodes.get(dir);
      const node = {
        key: `dir:${dir}`,
        path: dir,
        name: nodePath.basename(dir) || dir,
        folderId: null,
        provider: null,
        remoteId: null,
        bookCount: 0,
        totalCount: 0,
        children: [],
        missing: false,
        kind: 'directory'
      };
      nodes.set(dir, node);
      return node;
    };

    // Add every directory and the chain between it and the shared root, so the
    // intermediate levels exist to hang the leaves from.
    for (const dir of dirs) {
      ensure(dir);
      let cursor = dir;
      while (cursor !== rootPath && cursor !== '/' && cursor.length > rootPath.length) {
        const parent = nodePath.dirname(cursor);
        if (parent === cursor) break;
        ensure(parent);
        cursor = parent;
      }
    }
    if (dirs.size) ensure(rootPath);

    for (const row of rows) {
      const dir = nodePath.dirname(row.path);
      if (!dir || dir === '.' || dir === row.path) continue;
      const node = nodes.get(nodePath.resolve(dir));
      if (node) node.bookCount += 1;
    }

    const folderNodes = new Map();
    if (folderRows.length) {
      const ids = folderRows.map((folder) => folder.id);
      const counts = stmt(`
        SELECT folder_id, COUNT(*) AS count
          FROM books
         WHERE deleted_at IS NULL AND folder_id IN (${ids.map(() => '?').join(',')})
         GROUP BY folder_id
      `).all(...ids);
      const countsByFolder = new Map(counts.map((row) => [row.folder_id, row.count]));
      for (const folder of folderRows) {
        let node;
        if (folder.path) {
          node = nodes.get(nodePath.resolve(folder.path));
          if (!node) continue;
          node.kind = 'folder-link';
          node.folderId = folder.id;
          node.provider = folder.provider || null;
          node.remoteId = folder.remote_id || null;
          node.name = folder.name || node.name;
          node.bookCount = countsByFolder.get(folder.id) || 0;
          try {
            fs.statSync(node.path);
          } catch (_) {
            node.missing = true;
          }
        } else {
          node = {
            key: `link:${folder.id}`,
            name: folder.name,
            kind: 'cloud-folder',
            path: null,
            folderId: folder.id,
            provider: folder.provider || null,
            remoteId: folder.remote_id || null,
            bookCount: countsByFolder.get(folder.id) || 0,
            totalCount: 0,
            missing: false,
            children: []
          };
        }
        folderNodes.set(folder.id, node);
      }
    }

    const roots = [];
    const byPath = [...nodes.values()].sort((a, b) => a.path.length - b.path.length);
    for (const node of byPath) {
      if (node.path === rootPath) {
        roots.push(node);
        continue;
      }
      const parent = nodes.get(nodePath.dirname(node.path));
      if (parent) parent.children.push(node);
      else roots.push(node);
    }

    for (const folder of folderRows) {
      const node = folderNodes.get(folder.id);
      if (!node) continue;
      if (folder.parent_id != null && folderNodes.has(folder.parent_id)) {
        const parent = folderNodes.get(folder.parent_id);
        const hasDescendant = (candidate, target, seen = new Set()) => {
          if (candidate === target) return true;
          if (seen.has(candidate)) return false;
          seen.add(candidate);
          return candidate.children.some((child) => hasDescendant(child, target, seen));
        };
        if (!parent.children.includes(node) && !hasDescendant(node, parent)) parent.children.push(node);
        const priorParent = node.path && nodes.get(nodePath.dirname(node.path));
        if (priorParent && priorParent !== parent) {
          priorParent.children = priorParent.children.filter((child) => child !== node);
        }
        const rootIndex = roots.indexOf(node);
        if (rootIndex !== -1) roots.splice(rootIndex, 1);
      } else if (!node.path && !roots.includes(node)) {
        roots.push(node);
      }
    }

    const rollUp = (node) => {
      node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      node.totalCount = node.bookCount + node.children.reduce((sum, child) => sum + rollUp(child), 0);
      return node.totalCount;
    };
    roots.forEach(rollUp);
    roots.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    return { roots };
  }

  // -------------------------------- categories -------------------------------

  function categories({ scope = 'offline', filters = {} } = {}) {
    const built = predicate({ filters: { ...filters, scope } });
    const where = built.clauses.join(' AND ');

    const counts = stmt(`
      SELECT bc.category_id AS id, COUNT(DISTINCT b.id) AS count
        FROM books b JOIN book_categories bc ON bc.book_id = b.id
       WHERE ${where}
       GROUP BY bc.category_id
    `).all(...built.params);
    const direct = new Map(counts.map((row) => [row.id, row.count]));

    let tree = [];
    try {
      tree = store.listCategoryTree({ includeCounts: false });
    } catch (_) {
      tree = [];
    }

    const rollUp = (node) => {
      const children = (node.children || []).map(rollUp);
      const count = direct.get(node.id) || 0;
      const totalCount = count + children.reduce((sum, child) => sum + child.totalCount, 0);
      return {
        id: node.id,
        name: node.name,
        color: node.color || null,
        icon: node.icon || null,
        parentId: node.parentId == null ? (node.parent_id == null ? null : node.parent_id) : node.parentId,
        count,
        totalCount,
        children
      };
    };

    return { tree: tree.map(rollUp) };
  }

  // ------------------------------ graph fallback -----------------------------

  /**
   * A degraded graph, used only when the dedicated graph engine is not present.
   *
   * Edges come from facts already in the database — a shared author, a shared
   * category, a shared tag. Never from words that happen to appear in two
   * titles: that produces a picture that looks like knowledge and is not.
   */
  function graphFallback({ scope = 'offline', filters = {}, limit = 300 } = {}) {
    const bounded = Math.max(10, Math.min(1000, Number(limit) || 300));
    const built = predicate({ filters: { ...filters, scope } });
    const where = built.clauses.join(' AND ');

    const rows = stmt(`
      SELECT b.id, b.doc_uid, b.title, b.author, b.category, ${DOC_TYPE_SQL} AS doc_type,
             b.origin, b.source
        FROM books b WHERE ${where}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ?
    `).all(...built.params, bounded);

    if (!rows.length) return { nodes: [], edges: [], truncated: false };

    const ids = rows.map((row) => row.id);
    const placeholders = ids.map(() => '?').join(',');
    const nodes = new Map();
    for (const row of rows) {
      nodes.set(row.id, {
        id: `book:${row.id}`,
        bookId: row.id,
        docUid: docUid(row),
        label: row.title,
        type: 'document',
        docType: row.doc_type,
        scope: row.origin === 'remote' || row.source === 'remote' ? 'cloud' : 'offline',
        weight: 0
      });
    }

    const edges = new Map();
    const link = (a, b, kind, weight) => {
      if (a === b) return;
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      const key = `${from}:${to}:${kind}`;
      const existing = edges.get(key);
      if (existing) existing.weight += weight;
      else edges.set(key, { from: `book:${from}`, to: `book:${to}`, kind, weight });
    };

    // Shared authors.
    const byAuthor = new Map();
    for (const row of rows) {
      for (const name of String(row.author || '').split(/;|\band\b|&/i)) {
        const clean = name.trim().toLowerCase();
        if (clean.length < 3 || clean === 'unknown') continue;
        if (!byAuthor.has(clean)) byAuthor.set(clean, []);
        byAuthor.get(clean).push(row.id);
      }
    }
    for (const group of byAuthor.values()) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) link(group[i], group[j], 'author', 1);
      }
    }

    // Shared category, both as an assigned id and as a plain string.
    const categoryRows = stmt(`
      SELECT book_id, category_id FROM book_categories WHERE book_id IN (${placeholders})
    `).all(...ids);
    const byCategory = new Map();
    for (const row of categoryRows) {
      if (!byCategory.has(row.category_id)) byCategory.set(row.category_id, []);
      byCategory.get(row.category_id).push(row.book_id);
    }
    for (const row of rows) {
      const name = String(row.category || '').trim().toLowerCase();
      if (!name) continue;
      const key = `name:${name}`;
      if (!byCategory.has(key)) byCategory.set(key, []);
      byCategory.get(key).push(row.id);
    }
    for (const group of byCategory.values()) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) link(group[i], group[j], 'category', 2);
      }
    }

    // Shared tag.
    const tagRows = stmt(`
      SELECT book_id, tag_id FROM book_tags WHERE book_id IN (${placeholders})
    `).all(...ids);
    const byTag = new Map();
    for (const row of tagRows) {
      if (!byTag.has(row.tag_id)) byTag.set(row.tag_id, []);
      byTag.get(row.tag_id).push(row.book_id);
    }
    for (const group of byTag.values()) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) link(group[i], group[j], 'tag', 2);
      }
    }

    for (const edge of edges.values()) {
      const from = nodes.get(Number(edge.from.split(':')[1]));
      const to = nodes.get(Number(edge.to.split(':')[1]));
      if (from) from.weight += edge.weight;
      if (to) to.weight += edge.weight;
    }

    return {
      nodes: [...nodes.values()],
      edges: [...edges.values()],
      truncated: rows.length >= bounded
    };
  }

  // --------------------------------- totals ---------------------------------

  function totals({ scope = 'offline' } = {}) {
    const built = predicate({ filters: { scope } });
    const where = built.clauses.join(' AND ');
    const row = stmt(`
      SELECT COUNT(*) AS documents,
             IFNULL(SUM(b.size_bytes), 0) AS sizeBytes,
             IFNULL(SUM(b.page_count), 0) AS pages,
             IFNULL(SUM(CASE WHEN ${PROGRESS_SQL} > 0 THEN 1 ELSE 0 END), 0) AS withProgress,
             IFNULL(SUM(CASE WHEN ${READING_STATE_SQL} = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
             IFNULL(SUM(CASE WHEN ${READING_STATE_SQL} = 'unread' THEN 1 ELSE 0 END), 0) AS unread
        FROM books b WHERE ${where}
    `).get(...built.params);
    return row;
  }

  // ---------------------------- smart collections ----------------------------

  /**
   * Compile a stored rule into SQL.
   *
   * Exported as a module function because it is the one piece of this file that
   * deserves its own direct test, and because the organize service validates a
   * rule with it before saving one.
   */

  function monthKey(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }

  function monthLabel(key) {
    const match = /^([0-9]{4})-([0-9]{2})$/.exec(String(key || ''));
    if (!match) return key || '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const idx = Math.max(0, Math.min(11, Number(match[2]) - 1));
    return `${months[idx]} ${match[1]}`;
  }

  function pushBucket(map, rawKey, label, countDelta, pagesDelta) {
    const key = String(rawKey || '').trim();
    if (!key) return;
    if (!map.has(key)) map.set(key, { key, label: label || key, count: 0, pagesRead: 0, documents: 0 });
    const entry = map.get(key);
    entry.count += Number(countDelta || 0);
    entry.pagesRead += Number(pagesDelta || 0);
    entry.documents += 1;
  }

  function stats({ scope = 'offline' } = {}) {
    const rows = [];
    const pageSize = 1000;
    let offset = 0;
    for (;;) {
      const page = snapshot({ scope, sort: 'added', order: 'desc', limit: pageSize, offset });
      const batch = Array.isArray(page && page.rows) ? page.rows : [];
      rows.push(...batch);
      offset += batch.length;
      const total = Number(page && page.total || 0);
      if (!batch.length || offset >= total || batch.length < pageSize) break;
      if (offset > 200000) break; // safety bound
    }

    const byState = { unread: 0, in_progress: 0, finished: 0 };
    const byType = {};
    let totalBytes = 0;
    let totalPages = 0;
    let pagesKnownCount = 0;
    let pagesRead = 0;
    let progressSum = 0;
    let progressCount = 0;

    const tagCounts = new Map();
    const authorCounts = new Map();
    const addedByMonth = new Map();
    const openedByMonth = new Map();

    for (const row of rows) {
      const state = row.readingState || 'unread';
      byState[state] = (byState[state] || 0) + 1;
      const type = row.docType || row.type || 'other';
      byType[type] = (byType[type] || 0) + 1;
      totalBytes += Number(row.fileSize || row.sizeBytes || row.size || 0);

      const pageCount = Number(row.pageCount || row.pages || row.numPages || 0);
      const progress = Math.max(0, Math.min(1, Number(row.progress || 0)));
      let readPages = 0;
      if (pageCount > 0) {
        totalPages += pageCount;
        pagesKnownCount += 1;
        if (state === 'finished') readPages = pageCount;
        else if (progress > 0) readPages = Math.max(0, Math.min(pageCount, Math.round(progress * pageCount)));
        pagesRead += readPages;
      }
      row._pagesReadEstimate = readPages;

      if (Number.isFinite(progress)) {
        progressSum += progress;
        progressCount += 1;
      }

      const tags = Array.isArray(row.tags) ? row.tags : [];
      for (const tag of tags) {
        const name = String(tag || '').trim();
        if (!name) continue;
        pushBucket(tagCounts, `tag:${name.toLowerCase()}`, name, 1, readPages);
      }

      const authors = Array.isArray(row.authors) ? row.authors : (row.author ? [row.author] : []);
      for (const author of authors) {
        const name = String(author || '').trim();
        if (!name) continue;
        pushBucket(authorCounts, `author:${name.toLowerCase()}`, name, 1, readPages);
      }

      const addedKey = monthKey(row.addedAt || row.sourceCreatedAt || row.createdAt || row.modifiedAt);
      if (addedKey) {
        if (!addedByMonth.has(addedKey)) addedByMonth.set(addedKey, { key: addedKey, label: monthLabel(addedKey), count: 0, pagesRead: 0 });
        addedByMonth.get(addedKey).count += 1;
      }
      const openedKey = monthKey(row.lastOpenedAt);
      if (openedKey) {
        if (!openedByMonth.has(openedKey)) openedByMonth.set(openedKey, { key: openedKey, label: monthLabel(openedKey), count: 0, pagesRead: 0 });
        const bucket = openedByMonth.get(openedKey);
        bucket.count += 1;
        bucket.pagesRead += readPages;
      }
    }

    const sortTop = (map, key = 'count', limit = 10) => [...map.values()]
      .sort((a, b) => (Number(b[key] || 0) - Number(a[key] || 0))
        || (Number(b.pagesRead || 0) - Number(a.pagesRead || 0))
        || String(a.label || '').localeCompare(String(b.label || '')))
      .slice(0, limit);

    const sortMonths = (map, limit = 12) => [...map.values()]
      .sort((a, b) => String(a.key).localeCompare(String(b.key)))
      .slice(-limit);

    const mostReadDocuments = rows
      .filter((row) => Number(row._pagesReadEstimate || 0) > 0 || Number(row.progress || 0) > 0 || row.readingState === 'finished' || row.lastOpenedAt)
      .sort((a, b) => (Number(b._pagesReadEstimate || 0) - Number(a._pagesReadEstimate || 0))
        || (Number(b.progress || 0) - Number(a.progress || 0))
        || (new Date(b.lastOpenedAt || 0).getTime() - new Date(a.lastOpenedAt || 0).getTime()))
      .slice(0, 10)
      .map((row) => ({
        id: row.id,
        path: row.path,
        title: row.title || row.name || '',
        author: row.author || (Array.isArray(row.authors) ? row.authors[0] : '') || '',
        progress: Number(row.progress || 0),
        readingState: row.readingState || 'unread',
        pagesRead: Number(row._pagesReadEstimate || 0),
        pageCount: Number(row.pageCount || row.pages || row.numPages || 0),
        lastOpenedAt: row.lastOpenedAt || null
      }));

    for (const row of rows) delete row._pagesReadEstimate;

    return {
      scope,
      count: rows.length,
      totalBytes,
      totalPages,
      pagesKnownCount,
      pagesRead,
      averageProgress: progressCount ? progressSum / progressCount : 0,
      byState,
      byType,
      topTags: sortTop(tagCounts, 'count', 10),
      topAuthors: sortTop(authorCounts, 'count', 10),
      mostReadDocuments,
      activity: {
        addedByMonth: sortMonths(addedByMonth, 12),
        openedByMonth: sortMonths(openedByMonth, 12)
      },
      generatedAt: new Date().toISOString()
    };
  }

  function smartCollections() {
    const rows = stmt(`
      SELECT * FROM explorer_smart_collections ORDER BY sort_order ASC, name COLLATE NOCASE ASC
    `).all();

    return rows.map((row) => {
      let rule = null;
      let count = 0;
      try {
        rule = JSON.parse(row.rule_json);
        const compiled = compileRule(rule);
        count = stmt(
          `SELECT COUNT(*) AS n FROM books b WHERE b.deleted_at IS NULL AND (${compiled.where})`
        ).get(...compiled.params).n;
      } catch (_) {
        count = 0;
      }
      return {
        id: row.id,
        name: row.name,
        icon: row.icon,
        color: row.color,
        rule,
        sortOrder: row.sort_order,
        isSeed: Boolean(row.is_seed),
        count
      };
    });
  }

  function resolveSmartCollection(id) {
    const row = stmt('SELECT * FROM explorer_smart_collections WHERE id = ?').get(Number(id));
    if (!row) return null;
    let rule = null;
    try {
      rule = JSON.parse(row.rule_json);
    } catch (_) {
      return null;
    }
    return {
      collection: {
        id: row.id,
        name: row.name,
        icon: row.icon,
        color: row.color,
        sortOrder: row.sort_order,
        isSeed: Boolean(row.is_seed)
      },
      rule
    };
  }

  function dispose() {
    statements.clear();
  }

  return {
    snapshot,
    facets,
    timeline,
    folders,
    categories,
    graphFallback,
    totals,
    stats,
    smartCollections,
    resolveSmartCollection,
    compileRule,
    dispose,
    // Exposed so the organize service reuses one statement cache.
    db
  };
}

module.exports = { createQueryService, compileRule };
