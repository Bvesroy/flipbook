/* ============================================================================
   Knowledge Evolution: reading the evidence that already exists.

   This file is the only place in the module that touches library tables. It
   reads; it never writes. Everything downstream receives plain objects, which is
   what makes the graph, the timeline, the clusters and the pathways testable
   without a database and reproducible from the same rows twice.

   Design rules:

   - **One document id per document.** A book is `book:<books.id>`. A catalogue
     paper the reader does not own is `paper:<canonical_key>`. When a book's DOI
     or arXiv id matches a catalogue row, the catalogue row is folded into the
     book instead of being emitted twice. This mirrors the Feature 02 graph.

   - **Evidence carries its date.** The timeline does not guess when a subject
     emerged; it uses the date of the row that first mentioned it. Rows whose date
     is unknown are kept with `at: null` and are *not* counted as evidence of
     history — they are visible in the current graph and absent from every
     historical point.

   - **Concepts are labelled by provenance.** A curated subject matched from the
     subject map is `kind: 'subject'`; a phrase extracted from an abstract is
     `kind: 'concept'`. The two are never merged into one undifferentiated list,
     because "this paper is about control theory" (curated) and "this abstract
     contains the phrase control theory" (extracted) are different claims.

   - **Missing optional tables are not errors.** Feature 05's reading sessions,
     Feature 04's librarian edges and the highlight sidecars are all optional. The
     collector probes for them, records whether they were present in `sources`,
     and continues. A library without them still produces a real graph.
   ========================================================================== */

const fs = require('node:fs');

const { LIMITS, slugify, nodeId, fold, timestamp, dayKey, clamp01 } = require('./contracts');
const { matchSubjects, subjectById, disciplineLabel } = require('./taxonomy');
const { keywords, keyphrases } = require('../research/text');

const MAX_AUTHORS_PER_DOCUMENT = 24;
const MAX_KEYWORDS_PER_DOCUMENT = 24;
const MAX_CONCEPTS_PER_DOCUMENT = 18;

/** Probe `sqlite_master` once. */
function tableExists(db, name) {
  try {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name));
  } catch (_) {
    return false;
  }
}

/** Column names for a table, or an empty set when the table is absent. */
function columnsOf(db, name) {
  const columns = new Set();
  if (!tableExists(db, name)) return columns;
  try {
    for (const row of db.prepare(`PRAGMA table_info(${JSON.stringify(name)})`).all()) {
      if (row && row.name) columns.add(String(row.name));
    }
  } catch (_) {
    // A pragma failure only costs optional columns, never the whole build.
  }
  return columns;
}

/** Parse a stored JSON column without throwing on a corrupt row. */
function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

/** Split an author string into names. Handles "A; B", "A and B", "A, B". */
function splitAuthors(value) {
  const text = String(value || '').trim();
  if (!text) return [];
  if (Array.isArray(value)) return value.map((entry) => String(entry)).filter(Boolean);
  const parts = text
    .replace(/\s+and\s+/gi, ';')
    .split(';')
    .flatMap((chunk) => (chunk.includes(',') && chunk.split(',').length > 2 ? chunk.split(',') : [chunk]))
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  return parts.slice(0, MAX_AUTHORS_PER_DOCUMENT);
}

/** Build an author node id from a name. */
function authorId(name) {
  const slug = slugify(name);
  return slug ? nodeId('author', slug) : null;
}

/** Trim a label without cutting a word in half. */
function clip(value, limit = 96) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1).trimEnd()}…`;
}

/**
 * Read every book, including its resolved bibliographic metadata.
 *
 * The join is deliberately LEFT: an ISBN book with no arXiv record is still a
 * document, and an unresolved metadata row must not hide it.
 */
function readBooks(db, log) {
  const rows = [];
  try {
    rows.push(...db.prepare(`
      SELECT b.id, b.title, b.author, b.publisher, b.published_at, b.description,
             b.subject, b.category, b.subcategory, b.sub_subcategory,
             b.format, b.origin, b.source, b.storage_status, b.offline_state,
             b.page_count, b.last_page, b.last_opened_at, b.created_at, b.is_favorite,
             b.genre, b.remote_provider, b.folder_id,
             pm.arxiv_id, pm.abstract AS arxiv_abstract, pm.primary_category,
             pm.categories AS arxiv_categories, pm.doi AS arxiv_doi, pm.published AS arxiv_published,
             pub.doi, pub.arxiv_id AS pub_arxiv, pub.venue, pub.year, pub.abstract AS pub_abstract,
             pub.subjects AS pub_subjects, pub.topics AS pub_topics, pub.citation_count
      FROM books b
      LEFT JOIN paper_meta pm ON pm.book_id = b.id
      LEFT JOIN publication_meta pub ON pub.book_id = b.id
      WHERE b.format IS NULL OR b.format != 'folder'
      ORDER BY b.id ASC
      LIMIT ?
    `).all(LIMITS.documents));
  } catch (err) {
    log(`books read failed: ${err && err.message}`);
  }
  return rows;
}

/** Tags per book, as a map, in one query. */
function readTags(db, log) {
  const map = new Map();
  try {
    for (const row of db.prepare(`
      SELECT bt.book_id AS book_id, t.name AS name
      FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
      ORDER BY bt.book_id ASC, t.name COLLATE NOCASE ASC
    `).all()) {
      if (!map.has(row.book_id)) map.set(row.book_id, []);
      map.get(row.book_id).push(String(row.name));
    }
  } catch (err) {
    log(`tags read failed: ${err && err.message}`);
  }
  return map;
}

/** Collections (folders) and category assignments per book. */
function readCollections(db, log) {
  const byBook = new Map();
  const folders = new Map();
  try {
    for (const row of db.prepare('SELECT id, name, parent_id, kind FROM folders ORDER BY id ASC').all()) {
      folders.set(row.id, { id: row.id, label: row.name || `Folder ${row.id}` });
    }
  } catch (err) {
    log(`folders read failed: ${err && err.message}`);
  }
  try {
    for (const row of db.prepare(`
      SELECT bc.book_id AS book_id, c.id AS id, c.name AS name
      FROM book_categories bc JOIN categories c ON c.id = bc.category_id
      ORDER BY bc.book_id ASC, c.name COLLATE NOCASE ASC
    `).all()) {
      if (!byBook.has(row.book_id)) byBook.set(row.book_id, []);
      byBook.get(row.book_id).push({ id: row.id, label: row.name || `Category ${row.id}` });
    }
  } catch (err) {
    log(`categories read failed: ${err && err.message}`);
  }
  return { byBook, folders };
}

const ACTIVITY_COLUMNS = ['book_id', 'page', 'session_started_at', 'recorded_at'];

/** Reading history + page visits + annotations + notes + bookmarks. */
function readActivity(db, log) {
  const opens = new Map();
  const days = new Map(); // `${documentId}|${day}` -> aggregated row
  const counters = { opens: 0, visits: 0, distinct: new Map(), annotations: 0, notes: 0, bookmarks: 0 };

  const dayRow = (documentId, at) => {
    const day = dayKey(at);
    if (!day) return null;
    const key = `${documentId}|${day}`;
    let row = days.get(key);
    if (!row) {
      row = { documentId, day, opens: 0, pageVisits: 0, annotations: 0, notes: 0, highlights: 0, bookmarks: 0, minutes: 0, pages: new Set() };
      days.set(key, row);
    }
    return row;
  };

  try {
    for (const row of db.prepare(`
      SELECT book_id, page, session_started_at, recorded_at
      FROM reading_history ORDER BY id ASC LIMIT ?
    `).all(LIMITS.documents * 4)) {
      const documentId = nodeId('book', row.book_id);
      counters.opens += 1;
      if (!opens.has(documentId)) opens.set(documentId, { count: 0, last: null });
      const entry = opens.get(documentId);
      entry.count += 1;
      const at = timestamp(row.recorded_at || row.session_started_at);
      if (at && (!entry.last || at > entry.last)) entry.last = at;
      const day = dayRow(documentId, at);
      if (day) {
        day.opens += 1;
        if (row.page != null) day.pages.add(Number(row.page));
      }
    }
  } catch (err) {
    log(`reading_history read failed: ${err && err.message}`);
  }

  try {
    for (const row of db.prepare('SELECT book_id, page, visited_at FROM page_visits ORDER BY id ASC LIMIT ?')
      .all(LIMITS.documents * 8)) {
      const documentId = nodeId('book', row.book_id);
      counters.visits += 1;
      if (!counters.distinct.has(documentId)) counters.distinct.set(documentId, new Set());
      counters.distinct.get(documentId).add(Number(row.page));
      const day = dayRow(documentId, row.visited_at);
      if (day) {
        day.pageVisits += 1;
        day.pages.add(Number(row.page));
      }
    }
  } catch (err) {
    // page_visits belongs to another section's schema; absent is normal.
    log(`page_visits read failed: ${err && err.message}`);
  }

  try {
    for (const row of db.prepare('SELECT book_id, created_at FROM annotations ORDER BY id ASC LIMIT ?')
      .all(LIMITS.documents * 2)) {
      counters.annotations += 1;
      const day = dayRow(nodeId('book', row.book_id), row.created_at);
      if (day) day.annotations += 1;
    }
  } catch (err) {
    log(`annotations read failed: ${err && err.message}`);
  }

  try {
    for (const row of db.prepare('SELECT book_id, created_at FROM notes ORDER BY id ASC LIMIT ?')
      .all(LIMITS.notes * 2)) {
      counters.notes += 1;
      const day = dayRow(nodeId('book', row.book_id), row.created_at);
      if (day) day.notes += 1;
    }
  } catch (err) {
    log(`notes read failed: ${err && err.message}`);
  }

  try {
    for (const row of db.prepare('SELECT book_id, created_at FROM bookmarks ORDER BY id ASC LIMIT ?')
      .all(LIMITS.documents * 2)) {
      counters.bookmarks += 1;
      const day = dayRow(nodeId('book', row.book_id), row.created_at);
      if (day) day.bookmarks += 1;
    }
  } catch (err) {
    log(`bookmarks read failed: ${err && err.message}`);
  }

  // Feature 05, when present. The probe reads only columns it recognises, so a
  // different session schema degrades to "no minutes" rather than a crash.
  const readingSessions = readReadingSessions(db, log);
  for (const session of readingSessions.sessions) {
    const day = dayRow(session.documentId, session.at);
    if (day) day.minutes += session.minutes;
  }

  const byDocument = new Map();
  for (const [documentId, open] of opens) {
    byDocument.set(documentId, {
      opens: open.count,
      lastOpenedAt: open.last,
      pageVisits: 0,
      distinctPages: 0,
      revisits: 0,
      minutes: 0,
      annotations: 0,
      notes: 0,
      highlights: 0,
      bookmarks: 0
    });
  }
  const ensure = (documentId) => {
    if (!byDocument.has(documentId)) {
      byDocument.set(documentId, {
        opens: 0, lastOpenedAt: null, pageVisits: 0, distinctPages: 0, revisits: 0,
        minutes: 0, annotations: 0, notes: 0, highlights: 0, bookmarks: 0
      });
    }
    return byDocument.get(documentId);
  };

  for (const day of days.values()) {
    const entry = ensure(day.documentId);
    entry.pageVisits += day.pageVisits;
    entry.annotations += day.annotations;
    entry.notes += day.notes;
    entry.bookmarks += day.bookmarks;
    entry.minutes += day.minutes;
    day.pageVisitCount = day.pageVisits;
    day.distinctPageCount = day.pages.size;
    delete day.pages;
  }

  for (const [documentId, pages] of counters.distinct) {
    const entry = ensure(documentId);
    entry.distinctPages += pages.size;
  }
  for (const [documentId, entry] of byDocument) {
    entry.revisits = Math.max(0, entry.pageVisits - entry.distinctPages);
  }

  return {
    byDocument,
    days: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.documentId.localeCompare(b.documentId))),
    totals: {
      opens: counters.opens,
      visits: counters.visits,
      annotations: counters.annotations,
      notes: counters.notes,
      bookmarks: counters.bookmarks,
      minutes: readingSessions.totalMinutes
    },
    readingSessions: readingSessions.present
  };
}

/**
 * Feature 05's sessions, read defensively.
 *
 * Recognised column spellings are matched by name; a session without a start
 * timestamp is skipped because it cannot enter a timeline honestly.
 */
function readReadingSessions(db, log) {
  if (!tableExists(db, 'reading_sessions')) return { present: false, sessions: [], totalMinutes: 0 };
  const columns = columnsOf(db, 'reading_sessions');
  const pick = (...names) => names.find((name) => columns.has(name)) || null;
  const bookColumn = pick('book_id', 'document_id');
  const startColumn = pick('started_at', 'start_at', 'start_time', 'session_started_at', 'created_at');
  const endColumn = pick('ended_at', 'end_at', 'end_time');
  const durationColumn = pick('active_ms', 'duration_ms', 'active_seconds', 'duration_seconds', 'minutes', 'active_minutes');
  if (!bookColumn || !startColumn) return { present: true, sessions: [], totalMinutes: 0 };

  const sessions = [];
  let totalMinutes = 0;
  try {
    const rows = db.prepare(`SELECT * FROM reading_sessions ORDER BY ${startColumn} ASC LIMIT ?`).all(LIMITS.documents * 4);
    for (const row of rows) {
      const at = timestamp(row[startColumn]);
      if (!at) continue;
      let minutes = 0;
      if (durationColumn) {
        const raw = Number(row[durationColumn]);
        if (Number.isFinite(raw) && raw > 0) {
          if (/ms$/.test(durationColumn)) minutes = raw / 60000;
          else if (/seconds/.test(durationColumn)) minutes = raw / 60;
          else minutes = raw;
        }
      } else if (endColumn) {
        const end = new Date(row[endColumn]).getTime();
        const start = new Date(row[startColumn]).getTime();
        if (Number.isFinite(end) && Number.isFinite(start) && end > start) minutes = (end - start) / 60000;
      }
      // A cap per session keeps a permanently open tab from counting as a day.
      minutes = Math.min(8 * 60, Math.max(0, minutes));
      totalMinutes += minutes;
      sessions.push({ documentId: nodeId('book', row[bookColumn]), at, minutes });
    }
  } catch (err) {
    log(`reading sessions read failed: ${err && err.message}`);
    return { present: true, sessions, totalMinutes };
  }
  return { present: true, sessions, totalMinutes };
}

/** Catalogue papers, with the reader's queue state folded in. */
function readPapers(db, log) {
  const papers = [];
  try {
    for (const row of db.prepare(`
      SELECT canonical_key, doi, arxiv_id, title, authors, abstract, year, published, venue,
             publisher, domains, keywords, concepts, citation_count, pdf_url, landing_url,
             license, first_seen_at, updated_at, is_open_access
      FROM research_papers ORDER BY first_seen_at ASC LIMIT ?
    `).all(LIMITS.documents)) {
      papers.push({
        canonicalKey: row.canonical_key,
        doi: row.doi || null,
        arxivId: row.arxiv_id || null,
        title: row.title || '',
        authors: parseJson(row.authors, []),
        abstract: row.abstract || '',
        year: row.year == null ? null : Number(row.year),
        published: row.published || null,
        venue: row.venue || null,
        publisher: row.publisher || null,
        domains: parseJson(row.domains, []),
        keywords: parseJson(row.keywords, []),
        concepts: parseJson(row.concepts, []),
        citationCount: row.citation_count == null ? null : Number(row.citation_count),
        isOpenAccess: Boolean(row.is_open_access),
        pdfUrl: row.pdf_url || null,
        landingUrl: row.landing_url || null,
        license: row.license || null,
        firstSeenAt: timestamp(row.first_seen_at),
        updatedAt: timestamp(row.updated_at)
      });
    }
  } catch (err) {
    log(`research_papers read failed: ${err && err.message}`);
  }
  return papers;
}

/** The reader's queue, keyed by canonical key. */
function readQueue(db, log) {
  const map = new Map();
  try {
    for (const row of db.prepare('SELECT canonical_key, status, priority, book_id, added_at FROM research_queue').all()) {
      map.set(row.canonical_key, {
        status: row.status,
        priority: Number(row.priority) || 0,
        bookId: row.book_id == null ? null : Number(row.book_id),
        addedAt: timestamp(row.added_at)
      });
    }
  } catch (err) {
    log(`research_queue read failed: ${err && err.message}`);
  }
  return map;
}

/** Citation and semantic edges from the existing discovery catalogue. */
function readResearchEdges(db, log) {
  const edges = [];
  try {
    for (const row of db.prepare(`
      SELECT from_key, to_key, kind, strength, evidence, created_at
      FROM research_edges ORDER BY created_at ASC LIMIT ?
    `).all(LIMITS.edges)) {
      edges.push({
        fromKey: row.from_key,
        toKey: row.to_key,
        kind: row.kind,
        strength: clamp01(row.strength),
        evidence: parseJson(row.evidence, null),
        at: timestamp(row.created_at)
      });
    }
  } catch (err) {
    log(`research_edges read failed: ${err && err.message}`);
  }
  return edges;
}

/** User-confirmed and engine-proposed document links. */
function readDocumentLinks(db, log) {
  if (!tableExists(db, 'document_links')) return [];
  const edges = [];
  try {
    for (const row of db.prepare(`
      SELECT id, from_book_id, to_book_id, kind, source, explanation, evidence_json, confidence, created_at
      FROM document_links ORDER BY created_at ASC LIMIT ?
    `).all(LIMITS.edges)) {
      edges.push({
        id: row.id,
        from: nodeId('book', row.from_book_id),
        to: nodeId('book', row.to_book_id),
        kind: row.kind || 'related',
        origin: row.source === 'manual' ? 'user' : row.source || 'derived',
        confidence: row.confidence == null ? null : clamp01(row.confidence),
        explanation: row.explanation || null,
        evidence: parseJson(row.evidence_json, null),
        at: timestamp(row.created_at)
      });
    }
  } catch (err) {
    log(`document_links read failed: ${err && err.message}`);
  }
  return edges;
}

/** Feature 04's accepted edges, read defensively and only when present. */
function readLibrarianEdges(db, log) {
  if (!tableExists(db, 'librarian_edges')) return [];
  const columns = columnsOf(db, 'librarian_edges');
  if (!columns.has('from_key') || !columns.has('to_key')) return [];
  const hasStatus = columns.has('status');
  const edges = [];
  try {
    const where = hasStatus ? "WHERE status = 'accepted'" : '';
    const rows = db.prepare(`
      SELECT from_key, to_key, kind, weight, confidence, explanation, evidence, source, created_at
      FROM librarian_edges ${where}
      ORDER BY created_at ASC LIMIT ?
    `).all(LIMITS.edges);
    for (const row of rows) {
      edges.push({
        from: row.from_key,
        to: row.to_key,
        kind: row.kind || 'related',
        origin: row.source === 'user' ? 'user' : 'ai',
        confidence: row.confidence == null ? null : clamp01(row.confidence),
        weight: row.weight == null ? null : Number(row.weight),
        explanation: row.explanation || null,
        evidence: parseJson(row.evidence, null),
        at: timestamp(row.created_at)
      });
    }
  } catch (err) {
    log(`librarian_edges read failed: ${err && err.message}`);
  }
  return edges;
}

/** Notes as first-class nodes, because a note is knowledge the reader wrote. */
function readNoteNodes(db, log) {
  const nodes = [];
  try {
    for (const row of db.prepare(`
      SELECT id, book_id, page, content, created_at FROM notes ORDER BY id ASC LIMIT ?
    `).all(LIMITS.notes)) {
      const text = String(row.content || '').trim();
      if (!text) continue;
      nodes.push({
        id: nodeId('note', row.id),
        kind: 'note',
        refId: Number(row.id),
        bookId: row.book_id == null ? null : Number(row.book_id),
        page: row.page == null ? null : Number(row.page),
        label: clip(text, 72),
        text: text.slice(0, 4000),
        at: timestamp(row.created_at)
      });
    }
  } catch (err) {
    log(`notes read failed: ${err && err.message}`);
  }
  try {
    for (const row of db.prepare(`
      SELECT id, book_id, page, title, body, created_at FROM research_notes ORDER BY id ASC LIMIT ?
    `).all(LIMITS.notes)) {
      const text = `${row.title ? `${row.title}. ` : ''}${row.body || ''}`.trim();
      if (!text) continue;
      nodes.push({
        id: nodeId('note', `r${row.id}`),
        kind: 'note',
        refId: `r${row.id}`,
        bookId: row.book_id == null ? null : Number(row.book_id),
        page: row.page == null ? null : Number(row.page),
        label: clip(row.title || text, 72),
        text: text.slice(0, 4000),
        at: timestamp(row.created_at)
      });
    }
  } catch (err) {
    // research_notes belongs to the workspace schema; absent is normal.
    log(`research_notes read failed: ${err && err.message}`);
  }
  return nodes;
}

/**
 * Highlights from the sidecar files.
 *
 * A sidecar belongs to one book and can hold thousands of records; the cap is
 * per book and the reader's own text never leaves this process. A missing or
 * corrupt sidecar is skipped silently — it is not evidence about the library.
 */
function readHighlights(booksDir, books, log) {
  if (!booksDir) return [];
  const nodes = [];
  let budget = LIMITS.highlights;
  for (const book of books) {
    if (budget <= 0) break;
    const file = `${book.id}.highlights.json`;
    // Only the file name is constructed here; the path is the app's own dir.
    const filePath = require('node:path').join(booksDir, file);
    let parsed;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) continue;
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
      continue;
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.highlights) ? parsed.highlights : [];
    for (const item of list) {
      if (budget <= 0 || !item) break;
      const text = String(item.text || item.quote || item.content || '').trim();
      if (!text) continue;
      nodes.push({
        id: nodeId('highlight', `${book.id}h${nodes.length + 1}`),
        kind: 'highlight',
        refId: `${book.id}h${nodes.length + 1}`,
        bookId: Number(book.id),
        page: item.page == null ? null : Number(item.page),
        label: clip(text, 64),
        text: text.slice(0, 2000),
        color: item.color || null,
        at: timestamp(item.createdAt || item.created_at || item.updatedAt)
      });
      budget -= 1;
    }
  }
  if (nodes.length) log(`highlights read: ${nodes.length}`);
  return nodes;
}

/** Curated subjects mentioned by a document, with the field that matched. */
function subjectMentions(doc, fields) {
  const found = new Map();
  for (const field of fields) {
    const value = field.value;
    if (!value) continue;
    for (const match of matchSubjects(Array.isArray(value) ? value.join(' ') : value, { limit: 32 })) {
      const existing = found.get(match.id);
      if (!existing || field.rank < existing.rank) {
        found.set(match.id, { ...match, rank: field.rank, field: field.name, at: field.at || null });
      }
    }
  }
  return [...found.values()].map((entry) => ({
    subjectId: entry.id,
    label: entry.label,
    discipline: entry.discipline,
    matched: entry.matched,
    field: entry.field,
    rank: entry.rank
  }));
}

/** Free-phrase concepts from a document's own words, deduped by slug. */
function phraseConcepts(doc) {
  const text = `${doc.title || ''}. ${doc.abstract || ''}`.trim();
  if (text.replace(/\s/g, '').length < 40) return [];
  const found = new Map();
  const add = (label, source) => {
    const clean = String(label || '').trim();
    if (clean.length < 4 || clean.length > 64) return;
    const slug = slugify(clean);
    if (!slug || slug.length < 4) return;
    if (found.has(slug)) return;
    found.set(slug, { slug, label: clip(clean, 64), source });
  };
  for (const phrase of keyphrases(text, { maxTerms: 10 }) || []) add(phrase, 'keyphrase');
  for (const word of keywords(text, MAX_KEYWORDS_PER_DOCUMENT) || []) add(word, 'keyword');
  for (const keyword of doc.keywords || []) add(keyword, 'metadata');
  return [...found.values()].slice(0, MAX_CONCEPTS_PER_DOCUMENT);
}

/**
 * Collect the whole evidence set.
 *
 * @param {object} options
 * @param {object} options.db
 * @param {string} [options.booksDir] - where highlight sidecars live
 * @param {string} [options.now]
 * @param {(msg: string) => void} [options.log]
 * @returns {object} see the module header for the shape
 */
function collect(options = {}) {
  const db = options.db;
  if (!db) throw new Error('collect() needs a database handle');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = timestamp(options.now) || new Date().toISOString();
  const sources = [];

  const books = readBooks(db, log);
  sources.push({ id: 'books', ok: books.length >= 0, rows: books.length });

  const tags = readTags(db, log);
  const collections = readCollections(db, log);
  const activity = readActivity(db, log);
  const papers = readPapers(db, log);
  const queue = readQueue(db, log);
  const researchEdges = readResearchEdges(db, log);
  const documentLinks = readDocumentLinks(db, log);
  const librarianEdges = readLibrarianEdges(db, log);
  const noteNodes = readNoteNodes(db, log);
  const highlightNodes = readHighlights(options.booksDir, books, log);

  sources.push({ id: 'research_papers', ok: true, rows: papers.length });
  sources.push({ id: 'research_edges', ok: true, rows: researchEdges.length });
  sources.push({ id: 'document_links', ok: true, rows: documentLinks.length });
  sources.push({ id: 'librarian_edges', ok: tableExists(db, 'librarian_edges'), rows: librarianEdges.length });
  sources.push({ id: 'notes', ok: true, rows: noteNodes.length });
  sources.push({ id: 'highlights', ok: Boolean(options.booksDir), rows: highlightNodes.length });
  sources.push({ id: 'reading_sessions', ok: activity.readingSessions, rows: 0 });

  // ------------------------------------------------------------- documents --

  const documents = [];
  const documentsById = new Map();
  const ownedDoi = new Map();
  const ownedArxiv = new Map();
  const ownedExternalId = new Map();

  for (const row of books) {
    const docId = nodeId('book', row.id);
    const doi = String(row.doi || row.arxiv_doi || '').toLowerCase() || null;
    const arxivId = String(row.arxiv_id || row.pub_arxiv || '').toLowerCase() || null;
    const firstSeenAt = timestamp(row.created_at) || timestamp(row.arxiv_published) || null;
    const authors = splitAuthors(row.author).map((name) => ({ name, id: authorId(name) })).filter((entry) => entry.id);
    const openalex = null;
    const doc = {
      id: docId,
      kind: 'book',
      refId: Number(row.id),
      title: String(row.title || '').trim() || `Untitled document ${row.id}`,
      authors,
      year: Number.isFinite(Number(row.year)) ? Number(row.year) : null,
      venue: row.venue || row.publisher || null,
      publisher: row.publisher || null,
      publishedAt: timestamp(row.published_at || row.arxiv_published) || null,
      abstract: row.pub_abstract || row.arxiv_abstract || row.description || '',
      keywords: [...new Set([...(row.pub_topics ? parseJson(row.pub_topics, []) : []), ...(row.pub_subjects ? parseJson(row.pub_subjects, []) : []), ...(row.arxiv_categories ? String(row.arxiv_categories).split(/[\s,]+/) : [])])].filter(Boolean).slice(0, MAX_KEYWORDS_PER_DOCUMENT),
      domains: [],
      tags: tags.get(row.id) || [],
      collections: (collections.byBook.get(row.id) || []).map((entry) => nodeId('collection', entry.id)),
      subject: row.subject || row.primary_category || null,
      category: row.category || null,
      subcategory: row.subcategory || null,
      origin: row.origin === 'remote' || row.source === 'cloud' || row.remote_provider ? 'cloud' : 'local',
      provider: row.remote_provider || null,
      format: row.format || 'pdf',
      pageCount: row.page_count == null ? null : Number(row.page_count),
      lastPage: row.last_page == null ? null : Number(row.last_page),
      createdAt: timestamp(row.created_at),
      firstSeenAt,
      lastOpenedAt: timestamp(row.last_opened_at),
      doi,
      arxivId,
      citationCount: row.citation_count == null ? null : Number(row.citation_count),
      isFavorite: Boolean(row.is_favorite),
      storageStatus: row.storage_status || null,
      offlineState: row.offline_state || null
    };
    // Subjects from metadata fields, strongest field first.
    doc.subjects = subjectMentions(doc, [
      { name: 'title', value: doc.title, rank: 0, at: doc.firstSeenAt },
      { name: 'subjects', value: doc.keywords, rank: 1, at: doc.firstSeenAt },
      { name: 'category', value: [doc.subject, doc.category, doc.subcategory].filter(Boolean).join(' '), rank: 2, at: doc.firstSeenAt },
      { name: 'abstract', value: doc.abstract, rank: 3, at: doc.firstSeenAt }
    ]);
    documents.push(doc);
    documentsById.set(docId, doc);
    if (doi) ownedDoi.set(doi, docId);
    if (arxivId) ownedArxiv.set(arxivId, docId);
    if (row.pub_doi) ownedDoi.set(String(row.pub_doi).toLowerCase(), docId);
  }

  // Catalogue papers the reader does not own.
  for (const paper of papers) {
    const doi = paper.doi ? String(paper.doi).toLowerCase() : null;
    const arxivId = paper.arxivId ? String(paper.arxivId).toLowerCase() : null;
    const owned = (doi && ownedDoi.get(doi)) || (arxivId && ownedArxiv.get(arxivId)) || ownedExternalId.get(paper.canonicalKey);
    if (owned) {
      // Fold the catalogue metadata into the book rather than emitting a twin.
      const doc = documentsById.get(owned);
      if (doc) {
        if (!doc.abstract && paper.abstract) doc.abstract = paper.abstract;
        if (!doc.year && paper.year) doc.year = paper.year;
        if (!doc.venue && paper.venue) doc.venue = paper.venue;
        if (!doc.citationCount && paper.citationCount != null) doc.citationCount = paper.citationCount;
        doc.keywords = [...new Set([...doc.keywords, ...(paper.keywords || []), ...(paper.domains || [])])].slice(0, MAX_KEYWORDS_PER_DOCUMENT);
        doc.catalogueKey = paper.canonicalKey;
      }
      continue;
    }
    const docId = nodeId('paper', paper.canonicalKey);
    const queueEntry = queue.get(paper.canonicalKey) || null;
    const doc = {
      id: docId,
      kind: 'paper',
      refId: paper.canonicalKey,
      title: paper.title || `Untitled paper ${paper.canonicalKey}`,
      authors: (paper.authors || []).slice(0, MAX_AUTHORS_PER_DOCUMENT)
        .map((name) => ({ name: String(name), id: authorId(String(name)) }))
        .filter((entry) => entry.id),
      year: paper.year,
      venue: paper.venue,
      publisher: paper.publisher,
      publishedAt: paper.published,
      abstract: paper.abstract || '',
      keywords: [...new Set([...(paper.keywords || []), ...(paper.domains || []), ...(paper.concepts || [])])].slice(0, MAX_KEYWORDS_PER_DOCUMENT),
      domains: paper.domains || [],
      tags: [],
      collections: [],
      subject: (paper.domains || [])[0] || null,
      category: null,
      subcategory: null,
      origin: 'catalogue',
      provider: null,
      format: 'paper',
      pageCount: null,
      lastPage: null,
      createdAt: paper.firstSeenAt,
      firstSeenAt: paper.firstSeenAt,
      lastOpenedAt: null,
      doi: paper.doi,
      arxivId: paper.arxivId,
      citationCount: paper.citationCount,
      isOpenAccess: paper.isOpenAccess,
      landingUrl: paper.landingUrl,
      pdfUrl: paper.pdfUrl,
      queue: queueEntry ? queueEntry.status : null
    };
    doc.subjects = subjectMentions(doc, [
      { name: 'title', value: doc.title, rank: 0, at: doc.firstSeenAt },
      { name: 'keywords', value: doc.keywords, rank: 1, at: doc.firstSeenAt },
      { name: 'abstract', value: doc.abstract, rank: 2, at: doc.firstSeenAt }
    ]);
    documents.push(doc);
    documentsById.set(docId, doc);
    ownedExternalId.set(paper.canonicalKey, docId);
  }

  // -------------------------------------------------------------- concepts --

  const concepts = new Map();
  const touchConcept = (slug, label, kind, extra = {}) => {
    let entry = concepts.get(slug);
    if (!entry) {
      entry = {
        slug,
        label: label || slug,
        kind,
        taxonomy: extra.taxonomy || null,
        discipline: extra.discipline || null,
        firstSeenAt: extra.at || null,
        mentions: []
      };
      concepts.set(slug, entry);
    } else {
      if (extra.at && (!entry.firstSeenAt || extra.at < entry.firstSeenAt)) entry.firstSeenAt = extra.at;
      if (kind === 'subject') entry.kind = 'subject';
    }
    return entry;
  };

  for (const doc of documents) {
    for (const mention of doc.subjects || []) {
      const entry = touchConcept(mention.subjectId, mention.label, 'subject', {
        taxonomy: 'curated-subject',
        discipline: mention.discipline,
        at: doc.firstSeenAt
      });
      entry.mentions.push({
        documentId: doc.id,
        field: mention.field,
        matched: mention.matched,
        confidence: mention.rank === 0 ? 0.9 : mention.rank === 1 ? 0.8 : mention.rank === 2 ? 0.7 : 0.6,
        at: doc.firstSeenAt
      });
    }
    for (const concept of phraseConcepts(doc)) {
      const entry = touchConcept(concept.slug, concept.label, 'concept', { taxonomy: 'extracted', at: doc.firstSeenAt });
      entry.mentions.push({
        documentId: doc.id,
        field: concept.source,
        matched: concept.label,
        confidence: concept.source === 'metadata' ? 0.55 : 0.45,
        at: doc.firstSeenAt
      });
    }
  }

  // Notes and highlights contribute concepts too: the reader's own words are
  // evidence of what they are working on.
  const supplementary = [...noteNodes, ...highlightNodes];
  for (const node of supplementary) {
    const doc = node.bookId == null ? null : documentsById.get(nodeId('book', node.bookId));
    for (const match of matchSubjects(node.text)) {
      const entry = touchConcept(match.id, match.label, 'subject', {
        taxonomy: 'curated-subject', discipline: match.discipline, at: node.at
      });
      entry.mentions.push({
        documentId: node.id,
        field: 'text',
        matched: match.matched,
        confidence: 0.7,
        at: node.at
      });
    }
    if (doc && node.kind === 'note') {
      const docConcepts = new Set((doc.subjects || []).map((entry) => entry.subjectId));
      for (const match of matchSubjects(node.text)) docConcepts.add(match.id);
      if (docConcepts.size) doc.annotatedSubjects = [...docConcepts];
    }
  }

  // ------------------------------------------------------------ edge seeds --

  const links = [];
  const nodeAlias = new Map(); // canonical key -> node id, for citation remapping
  for (const doc of documents) {
    if (doc.catalogueKey) nodeAlias.set(doc.catalogueKey, doc.id);
    if (doc.kind === 'paper') nodeAlias.set(doc.refId, doc.id);
  }

  for (const edge of documentLinks) {
    links.push({
      id: `link:${edge.id || `${edge.from}->${edge.to}:${edge.kind}`}`,
      from: edge.from,
      to: edge.to,
      kind: edge.kind === 'prerequisite' ? 'prerequisite' : edge.kind === 'related' ? 'related' : 'related',
      origin: edge.origin === 'user' || edge.origin === 'manual' ? 'user' : 'derived',
      confidence: edge.confidence == null ? (edge.origin === 'user' ? 1 : 0.6) : edge.confidence,
      explanation: edge.explanation,
      evidence: edge.evidence,
      at: edge.at
    });
  }

  for (const edge of researchEdges) {
    const from = nodeAlias.get(edge.fromKey);
    const to = nodeAlias.get(edge.toKey);
    if (!from || !to || from === to) continue;
    const kind = edge.kind === 'cites' || edge.kind === 'cited-by' ? edge.kind : 'related';
    links.push({
      id: `catalogue:${edge.fromKey}->${edge.toKey}:${edge.kind}`,
      from,
      to,
      kind,
      origin: kind === 'related' ? 'derived' : 'citation',
      confidence: kind === 'related' ? clamp01(edge.strength || 0.5) : 0.95,
      explanation: kind === 'related'
        ? `Catalogue similarity (${String(edge.kind).replace(/-/g, ' ')}) with strength ${(Number(edge.strength) || 0).toFixed(2)}.`
        : null,
      evidence: edge.evidence,
      at: edge.at,
      originalKind: edge.kind,
      directed: kind !== 'related'
    });
  }

  for (const edge of librarianEdges) {
    const from = normalizeExternalNode(edge.from, documentsById, concepts);
    const to = normalizeExternalNode(edge.to, documentsById, concepts);
    if (!from || !to || from === to) continue;
    const kind = edge.kind === 'cites' || edge.kind === 'cited-by' ? edge.kind : 'related';
    links.push({
      id: `librarian:${from}->${to}:${edge.kind}`,
      from,
      to,
      kind,
      origin: edge.origin,
      confidence: edge.confidence == null ? 0.6 : edge.confidence,
      explanation: edge.explanation,
      evidence: edge.evidence,
      at: edge.at,
      directed: kind !== 'related'
    });
  }

  // Curated prerequisites, only between subjects that actually appear.
  for (const concept of concepts.values()) {
    if (concept.kind !== 'subject') continue;
    const subject = subjectById(concept.slug);
    if (!subject) continue;
    for (const prerequisiteId of subject.prerequisites || []) {
      if (!concepts.has(prerequisiteId)) continue;
      links.push({
        id: `taxonomy:${prerequisiteId}->${concept.slug}`,
        from: nodeId('subject', prerequisiteId),
        to: nodeId('subject', concept.slug),
        kind: 'prerequisite',
        origin: 'taxonomy',
        confidence: 1,
        explanation: `${subjectById(prerequisiteId).label} is listed as a prerequisite of ${subject.label} in Flipbook's curated subject map.`,
        evidence: [{ kind: 'curated-edge', ref: `${prerequisiteId}->${concept.slug}` }],
        at: null,
        directed: true
      });
    }
  }

  // ------------------------------------------------------------ normalise --

  for (const concept of concepts.values()) {
    concept.mentions.sort((a, b) => a.documentId.localeCompare(b.documentId) || String(a.field).localeCompare(String(b.field)));
    concept.documentIds = [...new Set(concept.mentions.map((mention) => mention.documentId))];
  }

  const conceptList = [...concepts.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  const deduped = new Map();
  for (const link of links) {
    if (!link.from || !link.to) continue;
    const key = `${link.from}|${link.to}|${link.kind}|${link.origin}`;
    const previous = deduped.get(key);
    if (previous) {
      // Keep the stronger claim and the earlier date.
      if ((link.confidence || 0) > (previous.confidence || 0)) previous.confidence = link.confidence;
      if (link.at && (!previous.at || link.at < previous.at)) previous.at = link.at;
      continue;
    }
    deduped.set(key, link);
  }

  const orderedLinks = [...deduped.values()].sort((a, b) => a.id.localeCompare(b.id));
  documents.sort((a, b) => a.id.localeCompare(b.id));
  noteNodes.sort((a, b) => a.id.localeCompare(b.id));
  highlightNodes.sort((a, b) => a.id.localeCompare(b.id));

  return {
    builtAt: now,
    documents,
    notes: noteNodes,
    highlights: highlightNodes,
    concepts: conceptList,
    links: orderedLinks,
    activity: {
      byDocument: Object.fromEntries([...activity.byDocument.entries()].sort(([a], [b]) => a.localeCompare(b))),
      days: activity.days,
      totals: activity.totals
    },
    collections: [...collections.folders.values()].sort((a, b) => a.id - b.id),
    sources,
    counts: {
      documents: documents.length,
      books: documents.filter((doc) => doc.kind === 'book').length,
      papers: documents.filter((doc) => doc.kind === 'paper').length,
      concepts: conceptList.length,
      subjects: conceptList.filter((concept) => concept.kind === 'subject').length,
      notes: noteNodes.length,
      highlights: highlightNodes.length,
      links: orderedLinks.length
    },
    caveats: {
      readingSessionsAvailable: activity.readingSessions,
      libraryEmpty: documents.length === 0
    }
  };
}

/**
 * Turn an external node id (`book:1`, `concept:x`, `paper:key`, `author:name`)
 * into a node id this module knows, or `null` when it cannot be resolved.
 *
 * An external `concept:` id is kept as a subject only when the curated map knows
 * it; otherwise it is kept as an extracted concept so the edge is not lost, but
 * it is not dressed up as curated.
 */
function normalizeExternalNode(raw, documentsById, concepts) {
  const text = String(raw || '');
  const at = text.indexOf(':');
  if (at <= 0) return null;
  const kind = text.slice(0, at);
  const ref = text.slice(at + 1);
  if (kind === 'book') return documentsById.has(text) ? text : null;
  if (kind === 'paper') return documentsById.has(text) ? text : null;
  if (kind === 'author') return text;
  if (kind === 'concept' || kind === 'subject' || kind === 'topic' || kind === 'subtopic' || kind === 'discipline') {
    const slug = slugify(ref);
    if (!slug) return null;
    if (subjectById(slug)) return nodeId('subject', slug);
    if (concepts.has(slug)) return nodeId('concept', slug);
    // An edge to a concept the graph has not seen yet is still a real claim from
    // its source; keep the id and let the builder mark it as externally sourced.
    return nodeId('concept', slug);
  }
  return null;
}

module.exports = {
  collect,
  splitAuthors,
  authorId,
  readReadingSessions,
  tableExists,
  columnsOf,
  ACTIVITY_COLUMNS
};
