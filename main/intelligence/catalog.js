// main/intelligence/catalog.js
//
// Builds one model of the library that every analytics surface reads. This is
// the expensive half of the feature, so it does exactly one pass per table and
// no N+1 queries: books, metadata, categorisation, engagement counts and reading
// totals are joined in memory on `books.id`.
//
// Identity rule: a document is a `books.id` row. Analytics never invents a
// second document model, never writes to library tables, and never treats a
// discovered-but-unimported paper as something the reader has read.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { hasTable } = require('./reading');
const {
  slug,
  titleCase,
  uniqueLabels,
  parseJson,
  parseList,
  clamp01,
  round,
  dayKey,
  parseTime
} = require('./util');

/**
 * arXiv's archive codes are real taxonomy, not decoration. This map turns the
 * raw primary category into the name a reader recognises; an unmapped code is
 * kept verbatim rather than replaced with a guess.
 */
const ARXIV_LABELS = {
  'cs.AI': 'Artificial Intelligence',
  'cs.CL': 'Computation and Language',
  'cs.CV': 'Computer Vision',
  'cs.LG': 'Machine Learning',
  'cs.RO': 'Robotics',
  'cs.NE': 'Neural and Evolutionary Computing',
  'cs.SY': 'Systems and Control',
  'eess.SY': 'Systems and Control',
  'eess.AS': 'Audio and Speech Processing',
  'eess.IV': 'Image and Video Processing',
  'eess.SP': 'Signal Processing',
  'math.OC': 'Optimization and Control',
  'math.NA': 'Numerical Analysis',
  'math.ST': 'Statistics Theory',
  'stat.ML': 'Machine Learning (Statistics)',
  'stat.ME': 'Methodology (Statistics)',
  'cs.IR': 'Information Retrieval',
  'cs.HC': 'Human-Computer Interaction',
  'cs.SE': 'Software Engineering',
  'cs.CR': 'Cryptography and Security',
  'cs.DC': 'Distributed Computing',
  'cs.NI': 'Networking and Internet Architecture',
  'cs.DB': 'Databases',
  'cs.GR': 'Graphics',
  'cs.MM': 'Multimedia',
  'cs.MA': 'Multiagent Systems',
  'cs.DS': 'Data Structures and Algorithms',
  'cs.CC': 'Computational Complexity',
  'cs.CG': 'Computational Geometry',
  'cs.IT': 'Information Theory',
  'cs.PL': 'Programming Languages',
  'cs.LO': 'Logic in Computer Science',
  'cs.FL': 'Formal Languages',
  'cs.CE': 'Computational Engineering',
  'cs.GT': 'Computer Science and Game Theory',
  'cs.SD': 'Sound',
  'cs.ET': 'Emerging Technologies',
  'cs.CY': 'Computers and Society',
  'quant-ph': 'Quantum Physics',
  'cond-mat': 'Condensed Matter',
  'physics': 'Physics',
  'math': 'Mathematics',
  'stat': 'Statistics',
  'eess': 'Electrical Engineering',
  'q-bio': 'Quantitative Biology',
  'q-fin': 'Quantitative Finance',
  'econ': 'Economics'
};

function arxivLabel(code) {
  const raw = String(code || '').trim();
  if (!raw) return '';
  return ARXIV_LABELS[raw] || ARXIV_LABELS[raw.split('.')[0]] || raw;
}

function all(db, sql, params = []) {
  try {
    return db.prepare(sql).all(...params);
  } catch (_) {
    return [];
  }
}

function get(db, sql, params = []) {
  try {
    return db.prepare(sql).get(...params);
  } catch (_) {
    return null;
  }
}

function buildCategoryPaths(db) {
  const rows = all(db, 'SELECT id, name, parent_id FROM categories');
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  const cache = new Map();
  function pathFor(id) {
    if (cache.has(id)) return cache.get(id);
    const chain = [];
    let cursor = byId.get(Number(id));
    let guard = 0;
    while (cursor && guard < 12) {
      chain.unshift(cursor.name);
      cursor = cursor.parent_id == null ? null : byId.get(Number(cursor.parent_id));
      guard += 1;
    }
    cache.set(id, chain);
    return chain;
  }
  return { byId, pathFor };
}

function groupCounts(db, table, column = 'book_id') {
  const map = new Map();
  for (const row of all(db, `SELECT ${column} AS id, COUNT(*) AS n FROM ${table} GROUP BY ${column}`)) {
    map.set(Number(row.id), Number(row.n) || 0);
  }
  return map;
}

/**
 * Highlight sidecars are JSON files keyed by book id, not database rows. They
 * are read on demand and cached by mtime, and the cache is bounded so a large
 * library cannot turn one dashboard paint into hundreds of disk reads.
 */
function createHighlightReader(booksDir, { maxBooks = 400 } = {}) {
  const cache = new Map();
  let reads = 0;

  function readOne(bookId) {
    const id = Number(bookId);
    if (!booksDir || !Number.isFinite(id)) return null;
    const file = path.join(booksDir, `${id}.annotations.json`);
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch (_) {
      return { mtimeMs: 0, highlights: [], notes: 0 };
    }
    const cached = cache.get(id);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached;
    if (reads >= maxBooks && !cached) return null;
    reads += 1;
    let value = null;
    try {
      const raw = fs.readFileSync(file, 'utf8');
      value = JSON.parse(raw);
    } catch (_) {
      value = null;
    }
    const list = Array.isArray(value) ? value : value && Array.isArray(value.annotations) ? value.annotations : [];
    const highlights = [];
    let noteCount = 0;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (item.kind && item.kind !== 'text-highlight') continue;
      const text = String(item.text || (item.ai && item.ai.quote) || '').replace(/\s+/g, ' ').trim();
      const note = String(item.note || '').trim();
      if (note) noteCount += 1;
      if (!text) continue;
      highlights.push({
        id: item.id || null,
        page: Number(item.page) || null,
        text,
        note: note || '',
        createdAt: item.createdAt || null,
        color: item.color || null
      });
    }
    const entry = { mtimeMs: stat.mtimeMs, highlights, notes: noteCount };
    cache.set(id, entry);
    return entry;
  }

  return {
    read: readOne,
    get: (bookId) => cache.get(Number(bookId)) || readOne(bookId),
    reset: () => cache.clear()
  };
}

function pageProgress(book, docStats) {
  if (docStats && docStats.progressPercent != null && Number.isFinite(docStats.progressPercent)) {
    return clamp01(docStats.progressPercent / 100);
  }
  const total = Number(book.page_count) || 0;
  const last = Number(book.last_page) || 0;
  if (!total || !last) return 0;
  return clamp01(last / total);
}

function isCompleted(book, docStats) {
  if (docStats && docStats.status === 'completed') return true;
  const total = Number(book.page_count) || 0;
  const last = Number(book.last_page) || 0;
  return total > 0 && last >= total * 0.98;
}

function isPaper(book, paperMeta, publication) {
  if (paperMeta && paperMeta.arxiv_id) return true;
  const kind = String((publication && publication.kind) || '').toLowerCase();
  if (kind && /paper|article|preprint|proceedings|conference|journal/.test(kind)) return true;
  if (publication && (publication.doi || publication.arxiv_id)) return true;
  return /paper|preprint|article/i.test(String(book.genre || ''));
}

/**
 * Build the book models for one snapshot.
 *
 * @param {object} db
 * @param {{reading: object, booksDir?: string, highlightReader?: object}} ctx
 */
function buildCatalog(db, { reading, booksDir = null, highlightReader = null } = {}) {
  const books = all(db, 'SELECT * FROM books');
  const categories = buildCategoryPaths(db);
  const categoryRows = all(db, 'SELECT book_id, category_id FROM book_categories');
  const categoriesByBook = new Map();
  for (const row of categoryRows) {
    const id = Number(row.book_id);
    if (!categoriesByBook.has(id)) categoriesByBook.set(id, []);
    categoriesByBook.get(id).push(Number(row.category_id));
  }

  const paperMeta = new Map(all(db, 'SELECT * FROM paper_meta').map((row) => [Number(row.book_id), row]));
  const publication = new Map(all(db, 'SELECT * FROM publication_meta').map((row) => [Number(row.book_id), row]));
  const queueRows = hasTable(db, 'research_queue')
    ? all(db, 'SELECT book_id, canonical_key FROM research_queue WHERE book_id IS NOT NULL')
    : [];
  const researchByBook = new Map(queueRows.map((row) => [Number(row.book_id), row.canonical_key]));
  const researchPapers = new Map();
  if (hasTable(db, 'research_papers') && researchByBook.size) {
    const keys = [...new Set([...researchByBook.values()])];
    const placeholders = keys.map(() => '?').join(',');
    for (const row of all(db, `SELECT * FROM research_papers WHERE canonical_key IN (${placeholders})`, keys)) {
      researchPapers.set(row.canonical_key, row);
    }
  }

  const noteCounts = groupCounts(db, 'notes');
  const bookmarkCounts = groupCounts(db, 'bookmarks');
  const annotationCounts = groupCounts(db, 'annotations');
  const pageStats = new Map();
  for (const row of all(db, 'SELECT book_id, SUM(visits) AS visits, SUM(active_ms) AS active, COUNT(*) AS pages FROM reading_page_stats GROUP BY book_id')) {
    pageStats.set(Number(row.book_id), {
      visits: Number(row.visits) || 0,
      activeMs: Number(row.active) || 0,
      pages: Number(row.pages) || 0
    });
  }
  const documentStats = reading && reading.documentStats ? reading.documentStats : new Map();
  const perBookReading = reading && reading.perBook ? reading.perBook : new Map();
  const highlights = highlightReader || (booksDir ? createHighlightReader(booksDir) : null);

  const models = books.map((book) => {
    const id = Number(book.id);
    const meta = paperMeta.get(id) || null;
    const pub = publication.get(id) || null;
    const researchKey = researchByBook.get(id) || null;
    const research = researchKey ? researchPapers.get(researchKey) || null : null;
    const docStats = documentStats.get(id) || null;
    const read = perBookReading.get(id) || { activeMs: 0, sessions: 0, pages: 0 };
    const highlightEntry = highlights ? highlights.get(id) : null;

    const disciplineTags = [];
    const subtopicTags = [];
    const conceptTags = [];

    if (book.category) disciplineTags.push({ label: titleCase(book.category), source: 'category' });
    for (const categoryId of categoriesByBook.get(id) || []) {
      const chain = categories.pathFor(categoryId);
      if (!chain.length) continue;
      disciplineTags.push({ label: chain[0], source: 'ai-category' });
      if (chain.length > 1) subtopicTags.push({ label: chain[chain.length - 1], source: 'ai-category' });
    }
    if (pub) {
      for (const subject of parseList(pub.subjects).slice(0, 3)) {
        disciplineTags.push({ label: titleCase(subject), source: 'publication' });
      }
      for (const topic of parseList(pub.topics).slice(0, 10)) {
        subtopicTags.push({ label: titleCase(topic), source: 'publication' });
        conceptTags.push({ label: titleCase(topic), source: 'publication' });
      }
    }
    if (meta) {
      const label = arxivLabel(meta.primary_category);
      if (label) disciplineTags.push({ label, source: 'arxiv' });
      for (const code of parseList(meta.categories).slice(0, 8)) {
        const sub = arxivLabel(code);
        if (sub) subtopicTags.push({ label: sub, source: 'arxiv' });
      }
    }
    if (research) {
      for (const domain of parseList(research.domains).slice(0, 3)) {
        disciplineTags.push({ label: titleCase(domain), source: 'discovery' });
      }
      for (const keyword of parseList(research.keywords).slice(0, 10)) {
        subtopicTags.push({ label: titleCase(keyword), source: 'discovery' });
        conceptTags.push({ label: titleCase(keyword), source: 'discovery' });
      }
      for (const concept of parseList(research.concepts).slice(0, 14)) {
        conceptTags.push({ label: titleCase(concept), source: 'discovery' });
      }
    }
    if (book.subject) disciplineTags.push({ label: titleCase(book.subject), source: 'subject' });
    if (book.subcategory) subtopicTags.push({ label: titleCase(book.subcategory), source: 'subcategory' });
    if (book.sub_subcategory) conceptTags.push({ label: titleCase(book.sub_subcategory), source: 'sub_subcategory' });

    const disciplines = uniqueLabels(disciplineTags).slice(0, 4);
    if (!disciplines.length) disciplines.push({ label: 'General', source: 'fallback' });
    const disciplineSlugs = new Set(disciplines.map((d) => slug(d.label)));
    const subtopics = uniqueLabels(subtopicTags)
      .filter((tag) => !disciplineSlugs.has(slug(tag.label)))
      .slice(0, 10);
    // Topics are concepts as well as subtopics. Keeping them in both lists is
    // deliberate: the subtopic list names the branch of the discipline, while
    // the concept list is what coverage, recurring-concept and quiz logic count.
    const concepts = uniqueLabels(conceptTags)
      .filter((tag) => !disciplineSlugs.has(slug(tag.label)))
      .slice(0, 14);

    const pageCount = Number(book.page_count) || 0;
    const lastPage = Number(book.last_page) || 0;
    const highlightList = highlightEntry ? highlightEntry.highlights : [];
    const progress = pageProgress(book, docStats);
    const completed = isCompleted(book, docStats);
    const opened = Boolean(book.last_opened_at);
    const sessions = Math.max(Number(read.sessions) || 0, docStats ? Number(docStats.sessionCount) || 0 : 0);
    const visits = pageStats.get(id) || { visits: 0, activeMs: 0, pages: 0 };

    return {
      id,
      title: book.title || 'Untitled',
      author: book.author || '',
      cover: book.cover_path || null,
      format: book.format || 'pdf',
      origin: book.origin || book.source || 'local',
      pageCount,
      lastPage,
      progress,
      completed,
      opened,
      isFavorite: Boolean(book.is_favorite),
      createdAt: book.created_at || null,
      lastOpenedAt: book.last_opened_at || null,
      lastReadAt: (docStats && docStats.lastReadAt) || book.last_opened_at || null,
      status: docStats ? docStats.status : completed ? 'completed' : opened ? 'in-progress' : 'unread',
      year: pub && pub.year ? Number(pub.year) : null,
      venue: (pub && pub.venue) || (meta && meta.journal_ref) || (research && research.venue) || '',
      publisher: book.publisher || (pub && pub.publisher) || '',
      citationCount: pub && pub.citation_count != null ? Number(pub.citation_count) : research && research.citation_count != null ? Number(research.citation_count) : null,
      abstract: String((pub && pub.abstract) || (meta && meta.abstract) || (research && research.abstract) || book.description || '').trim(),
      doi: (pub && pub.doi) || (meta && meta.doi) || (research && research.doi) || null,
      arxivId: (meta && meta.arxiv_id) || (pub && pub.arxiv_id) || (research && research.arxiv_id) || null,
      researchKey,
      researchReferences: research ? parseJson(research.references_json, []) : [],
      isPaper: isPaper(book, meta, pub),
      disciplines,
      subtopics,
      concepts,
      // Ordinal reading signals. `sessions` and `revisits` are what separate
      // genuine interest from a single open.
      minutes: round((Number(read.activeMs) || 0) / 60000, 1),
      minutesAllTime: round((Number(docStats ? docStats.totalActiveMs : 0) || visits.activeMs || 0) / 60000, 1),
      sessions,
      revisits: Math.max(0, sessions - 1),
      opens: opened ? Math.max(1, sessions) : 0,
      distinctPages: Math.max(Number(read.pages) || 0, visits.pages || 0, highlights.length ? 1 : 0),
      pageVisits: visits.visits,
      notes: noteCounts.get(id) || 0,
      bookmarks: bookmarkCounts.get(id) || 0,
      legacyAnnotations: annotationCounts.get(id) || 0,
      highlights: highlightList.length,
      highlightNotes: highlightEntry ? highlightEntry.notes : 0,
      // Engagement that is not a count of minutes.
      annotationCount: (noteCounts.get(id) || 0) + (highlightEntry ? highlightEntry.notes : 0) + (annotationCounts.get(id) || 0),
      highlightList,
      highlightsLoaded: Boolean(highlightEntry)
    };
  });

  return models;
}

function catalogStats(models) {
  const total = models.length;
  const opened = models.filter((b) => b.opened).length;
  const completed = models.filter((b) => b.completed).length;
  const inProgress = models.filter((b) => b.opened && !b.completed).length;
  const unread = models.filter((b) => !b.opened).length;
  const papers = models.filter((b) => b.isPaper).length;
  return { total, opened, completed, inProgress, unread, papers };
}

/** The day a document first entered the library, used for "new topic" dates. */
function firstSeenDay(model) {
  return dayKey(model.createdAt || Date.now());
}

/** The most recent day any activity touched a model. */
function lastActiveDay(model) {
  return model.lastReadAt ? dayKey(parseTime(model.lastReadAt) || new Date(model.lastReadAt)) : dayKey(model.lastOpenedAt || 0) || null;
}

module.exports = {
  buildCatalog,
  catalogStats,
  createHighlightReader,
  arxivLabel,
  firstSeenDay,
  lastActiveDay
};
