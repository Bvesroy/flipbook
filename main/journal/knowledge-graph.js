/* ============================================================================
   Journal Knowledge Graph.

   Builds a unified, read-only-on-SQLite knowledge graph connecting Flipbook
   journals, journal pages, extracted concepts/tags, library books/PDFs, and
   Discovery research papers.

   Design rules:
   - `db` (better-sqlite3) is optional and strictly read-only. Unit tests work
     with `db = null` or an in-memory SQLite instance.
   - Missing optional SQLite tables never throw.
   - Every graph node carries navigation metadata (`journalId`, `page`,
     `bookId`, `paperKey`) so clicking any node navigates to its source.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');

const { slugify, fold, nodeId, timestamp, dayKey } = require('../knowledge/contracts');
const { keywords, keyphrases } = require('../research/text');

const DEFAULT_GRAPH_LIMIT = 300;
const DEFAULT_RELATED_LIMIT = 12;
const MAX_CONCEPTS_PER_PAGE = 10;

// ---------------------------------------------------------------------------
// Text & signal extraction helpers
// ---------------------------------------------------------------------------

function makeId(prefix = 'lnk') {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function clip(value, max = 140) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

/**
 * Parse `[[Target]]`, `[[Target|Alias]]`, `[[Target#2]]`, `[[Target#Page 2|Alias]]`.
 */
function extractWikilinks(text) {
  const raw = String(text || '');
  if (!raw.includes('[[')) return [];
  const results = [];
  const seen = new Set();
  const re = /\[\[([^\[\]\n]{1,200})\]\]/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const inner = match[1].trim();
    if (!inner) continue;
    const pipeIdx = inner.indexOf('|');
    const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : '';
    if (!targetPart) continue;

    let targetTitle = targetPart;
    let targetPage = null;
    const hashIdx = targetPart.lastIndexOf('#');
    if (hashIdx > 0) {
      const fragment = targetPart.slice(hashIdx + 1).trim();
      const pageMatch = /^(?:page\s*)?(\d+)$/i.exec(fragment);
      if (pageMatch) {
        targetTitle = targetPart.slice(0, hashIdx).trim();
        targetPage = Number(pageMatch[1]);
      }
    }

    const key = `${targetTitle.toLowerCase()}#${targetPage || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      raw: match[0],
      target: targetTitle,
      targetPage,
      label: alias || targetTitle
    });
  }
  return results;
}

/**
 * Parse `#tags` while ignoring hex colors (`#fff`, `#1d2430`) and markdown headings.
 */
function extractHashtags(text) {
  const raw = String(text || '');
  if (!raw.includes('#')) return [];
  const results = [];
  const seen = new Set();
  const re = /(?:^|[\s(])#([a-zA-Z][a-zA-Z0-9_/-]{1,63})\b/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const tag = match[1].toLowerCase();
    // Skip 3- or 6-char hex color codes like #abc or #a1b2c3
    if (/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(tag)) continue;
    if (seen.has(tag)) continue;
    seen.add(tag);
    results.push(tag);
  }
  return results;
}

/**
 * Extract keyphrases & keywords from plain text into normalized concept objects.
 */
function extractConcepts(text, maxConcepts = MAX_CONCEPTS_PER_PAGE) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 12) return [];
  const found = new Map();
  const add = (label, source) => {
    const str = String(label || '').trim();
    if (str.length < 3 || str.length > 64) return;
    const slug = slugify(str);
    if (!slug || slug.length < 3 || found.has(slug)) return;
    found.set(slug, { slug, label: clip(str, 64), source });
  };

  for (const kp of keyphrases(clean, { minCount: 2, maxTerms: 8 }) || []) {
    add(kp.phrase || kp, 'keyphrase');
  }
  for (const kw of keywords(clean, maxConcepts) || []) {
    add(kw, 'keyword');
  }
  return [...found.values()].slice(0, maxConcepts);
}

/**
 * Collect all readable text from a journal page.
 */
function pagePlainText(page) {
  if (!page || typeof page !== 'object') return '';
  const parts = [];
  if (page.decorations && page.decorations.header) {
    parts.push(page.decorations.header);
  }
  for (const block of Array.isArray(page.text) ? page.text : []) {
    if (block && block.text) parts.push(block.text);
  }
  for (const note of Array.isArray(page.stickyNotes) ? page.stickyNotes : []) {
    if (note && note.text) parts.push(note.text);
  }
  for (const embed of Array.isArray(page.embeds) ? page.embeds : []) {
    if (embed && embed.title) parts.push(embed.title);
    if (embed && embed.caption) parts.push(embed.caption);
  }
  return parts.join('\n').trim();
}

function pageTitle(journal, page, pageNum) {
  const blocks = Array.isArray(page && page.text) ? page.text : [];
  const heading = blocks.find((b) => b && ['title', 'subtitle', 'heading', 'date'].includes(b.style) && b.text);
  if (heading) return clip(heading.text, 80);
  if (page && page.decorations && page.decorations.header) return clip(page.decorations.header, 80);
  return `${journal.title || 'Untitled Journal'} — p.${pageNum}`;
}

/**
 * Extract all structured signals (wikilinks, tags, links, citations, sourceRefs, concepts)
 * from a single journal page.
 */
function extractPageSignals(journal, page, pageNum) {
  const text = pagePlainText(page);
  const wikilinks = extractWikilinks(text);
  const inlineTags = extractHashtags(text);
  const pageTags = Array.isArray(page && page.tags) ? page.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [];
  const journalTags = Array.isArray(journal && journal.tags) ? journal.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [];
  const tags = [...new Set([...pageTags, ...inlineTags])];
  const concepts = extractConcepts(text);

  const refsById = new Map();
  for (const ref of Array.isArray(journal && journal.references) ? journal.references : []) {
    if (ref && ref.id) refsById.set(String(ref.id), ref);
  }

  const explicitLinks = [];
  for (const link of Array.isArray(page && page.links) ? page.links : []) {
    if (!link || !link.targetType || link.targetId == null) continue;
    explicitLinks.push({
      targetType: String(link.targetType),
      targetId: String(link.targetId),
      targetPage: link.page == null ? null : Number(link.page),
      label: link.label || '',
      relation: link.relation || 'references',
      quote: link.quote || '',
      highlightId: link.highlightId || null,
      createdAt: link.createdAt || null
    });
  }

  const citations = [];
  for (const cit of Array.isArray(page && page.citations) ? page.citations : []) {
    if (!cit || !cit.refId) continue;
    const ref = refsById.get(String(cit.refId)) || null;
    citations.push({
      refId: String(cit.refId),
      page: cit.page == null ? null : Number(cit.page),
      quote: cit.quote || (ref && ref.quote) || '',
      highlightId: cit.highlightId || (ref && ref.highlightId) || null,
      reference: ref
    });
  }

  const sourceRefs = [];
  for (const block of Array.isArray(page && page.text) ? page.text : []) {
    if (block && block.sourceRef && typeof block.sourceRef === 'object' && block.sourceRef.id != null) {
      sourceRefs.push({
        blockId: block.id || null,
        type: String(block.sourceRef.type || 'book'),
        id: String(block.sourceRef.id),
        page: block.sourceRef.page == null ? null : Number(block.sourceRef.page),
        highlightId: block.sourceRef.highlightId || null,
        quote: block.sourceRef.quote || '',
        label: block.sourceRef.label || '',
        excerpt: clip(block.text || block.sourceRef.quote || '', 120)
      });
    }
  }

  return {
    journalId: journal.id,
    page: pageNum,
    title: pageTitle(journal, page, pageNum),
    text,
    excerpt: clip(text, 160),
    wikilinks,
    tags,
    journalTags,
    concepts,
    explicitLinks,
    citations,
    sourceRefs
  };
}

// ---------------------------------------------------------------------------
// SQLite read-only helpers
// ---------------------------------------------------------------------------

function tableExists(db, name) {
  if (!db) return false;
  try {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name));
  } catch (_) {
    return false;
  }
}

function readBooks(db, log) {
  if (!tableExists(db, 'books')) return [];
  try {
    return db.prepare(`
      SELECT id, title, author, publisher, published_at, description,
             subject, category, genre, format, page_count, last_page,
             created_at, last_opened_at
      FROM books
      WHERE format IS NULL OR format != 'folder'
      ORDER BY id ASC
      LIMIT 500
    `).all();
  } catch (err) {
    log(`knowledge-graph books read failed: ${err && err.message}`);
    return [];
  }
}

function readPapers(db, log) {
  if (!tableExists(db, 'research_papers')) return [];
  try {
    return db.prepare(`
      SELECT canonical_key, doi, arxiv_id, title, authors, abstract, year,
             venue, keywords, concepts, first_seen_at, updated_at
      FROM research_papers
      ORDER BY first_seen_at DESC
      LIMIT 500
    `).all().map((row) => ({
      ...row,
      authors: parseJson(row.authors, []),
      keywords: parseJson(row.keywords, []),
      concepts: parseJson(row.concepts, [])
    }));
  } catch (err) {
    log(`knowledge-graph papers read failed: ${err && err.message}`);
    return [];
  }
}

function readAnnotationsCountByBook(db, log) {
  const counts = new Map();
  if (!tableExists(db, 'annotations')) return counts;
  try {
    for (const row of db.prepare('SELECT book_id, COUNT(*) AS cnt FROM annotations GROUP BY book_id').all()) {
      counts.set(Number(row.book_id), Number(row.cnt) || 0);
    }
  } catch (err) {
    log(`knowledge-graph annotations read failed: ${err && err.message}`);
  }
  return counts;
}

function readNotesByBook(db, log) {
  const map = new Map();
  if (!tableExists(db, 'notes')) return map;
  try {
    for (const row of db.prepare('SELECT id, book_id, page, content, created_at FROM notes ORDER BY id ASC LIMIT 1000').all()) {
      const bookId = Number(row.book_id);
      if (!map.has(bookId)) map.set(bookId, []);
      map.get(bookId).push(row);
    }
  } catch (err) {
    log(`knowledge-graph notes read failed: ${err && err.message}`);
  }
  return map;
}

function readAcademyCourses(db, log) {
  if (!tableExists(db, 'academy_courses')) return [];
  try {
    return db.prepare(`
      SELECT id, code, title, category, institution, difficulty
      FROM academy_courses
      ORDER BY id ASC
      LIMIT 500
    `).all();
  } catch (err) {
    log(`knowledge-graph academy_courses read failed: ${err && err.message}`);
    return [];
  }
}

function readAcademyCourseLinks(db, log) {
  if (!tableExists(db, 'academy_course_links')) return [];
  try {
    const hasCourses = tableExists(db, 'academy_courses');
    const sql = hasCourses
      ? `SELECT l.*, c.code AS course_code, c.title AS course_title,
                c.category AS course_category, c.institution AS course_institution
         FROM academy_course_links l
         LEFT JOIN academy_courses c ON c.id = l.course_id
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 1000`
      : `SELECT l.*, NULL AS course_code, NULL AS course_title,
                NULL AS course_category, NULL AS course_institution
         FROM academy_course_links l
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 1000`;
    return db.prepare(sql).all();
  } catch (err) {
    log(`knowledge-graph academy_course_links read failed: ${err && err.message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Main factory
// ---------------------------------------------------------------------------

function createJournalKnowledgeGraph({ journalStore, db = null, logger = () => {} } = {}) {
  if (!journalStore) throw new Error('createJournalKnowledgeGraph needs a journalStore');
  const log = typeof logger === 'function' ? logger : () => {};

  function loadAllJournals() {
    const summaries = journalStore.list() || [];
    const journals = [];
    for (const summary of summaries) {
      if (!summary || !summary.id) continue;
      const doc = journalStore.get(summary.id);
      if (doc) journals.push(doc);
    }
    return journals;
  }

  function buildJournalLookup(journals) {
    const byId = new Map();
    const byTitleFold = new Map();
    for (const j of journals) {
      byId.set(j.id, j);
      const folded = fold(j.title);
      if (folded && !byTitleFold.has(folded)) {
        byTitleFold.set(folded, j);
      }
    }
    return { byId, byTitleFold };
  }

  function resolveWikilinkTarget(wl, lookup) {
    const raw = String(wl.target || '').trim();
    if (!raw) return null;
    if (lookup.byId.has(raw)) {
      return { targetType: wl.targetPage ? 'journal_page' : 'journal', targetId: raw, targetPage: wl.targetPage || null };
    }
    const folded = fold(raw);
    const matched = lookup.byTitleFold.get(folded);
    if (matched) {
      return { targetType: wl.targetPage ? 'journal_page' : 'journal', targetId: matched.id, targetPage: wl.targetPage || null };
    }
    const slug = slugify(raw);
    if (slug) {
      return { targetType: 'concept', targetId: slug, label: raw, targetPage: null };
    }
    return null;
  }

  function resolveReferenceTarget(ref) {
    if (!ref || typeof ref !== 'object') return null;
    if (ref.bookId != null) {
      return { targetType: 'book', targetId: String(ref.bookId), targetPage: ref.page == null ? null : Number(ref.page) };
    }
    if (ref.type === 'course' || ref.courseId) {
      return { targetType: 'course', targetId: String(ref.courseId || ref.id), targetPage: ref.page == null ? null : Number(ref.page) };
    }
    if (ref.doi || ref.type === 'paper') {
      return { targetType: 'paper', targetId: String(ref.doi || ref.id), targetPage: null };
    }
    return { targetType: ref.type || 'reference', targetId: String(ref.id), targetPage: ref.page == null ? null : Number(ref.page) };
  }

  // -------------------------------------------------------------------------
  // 1 & 2. buildGraph
  // -------------------------------------------------------------------------

  function buildGraph({
    journalId = null,
    includeBooks = true,
    includePapers = true,
    includeConcepts = true,
    includeCourses = true,
    limit = DEFAULT_GRAPH_LIMIT
  } = {}) {
    const maxNodes = Math.max(1, Math.min(2000, Number(limit) || DEFAULT_GRAPH_LIMIT));
    const journals = loadAllJournals();
    const lookup = buildJournalLookup(journals);
    const books = includeBooks ? readBooks(db, log) : [];
    const papers = includePapers ? readPapers(db, log) : [];
    const courses = includeCourses ? readAcademyCourses(db, log) : [];
    const courseLinks = includeCourses ? readAcademyCourseLinks(db, log) : [];
    const annotationCounts = includeBooks ? readAnnotationsCountByBook(db, log) : new Map();

    const booksById = new Map(books.map((b) => [String(b.id), b]));
    const coursesById = new Map(courses.map((c) => [String(c.id), c]));
    const papersByKey = new Map();
    for (const p of papers) {
      papersByKey.set(String(p.canonical_key), p);
      if (p.doi) papersByKey.set(String(p.doi).toLowerCase(), p);
    }

    const nodesMap = new Map();
    const edgesMap = new Map();

    const addNode = (node) => {
      if (!node || !node.id) return false;
      if (nodesMap.has(node.id)) return true;
      if (nodesMap.size >= maxNodes) return false;
      nodesMap.set(node.id, {
        journalId: null,
        page: null,
        bookId: null,
        paperKey: null,
        courseId: null,
        lessonId: null,
        ...node
      });
      return true;
    };

    const addEdge = (source, target, type, meta = {}) => {
      if (!source || !target || source === target) return;
      const key = `${source}|${type}|${target}`;
      if (edgesMap.has(key)) return;
      edgesMap.set(key, {
        id: `edge:${edgesMap.size + 1}`,
        source,
        target,
        type,
        kind: type,
        weight: meta.weight == null ? 1 : meta.weight,
        relation: meta.relation || type,
        label: meta.label || '',
        page: meta.page == null ? null : meta.page
      });
    };

    const ensureConceptNode = (slug, label, isTag = false) => {
      if (!includeConcepts || !slug) return null;
      const id = nodeId('concept', slug);
      addNode({
        id,
        type: 'concept',
        kind: 'concept',
        label: label || slug,
        title: label || slug,
        slug,
        isTag: Boolean(isTag)
      });
      return id;
    };

    const ensureBookNode = (bookId, fallbackTitle = '') => {
      if (!includeBooks || bookId == null) return null;
      const row = booksById.get(String(bookId));
      const id = nodeId('book', String(bookId));
      addNode({
        id,
        type: 'book',
        kind: 'book',
        label: (row && row.title) || fallbackTitle || `Book ${bookId}`,
        title: (row && row.title) || fallbackTitle || `Book ${bookId}`,
        author: (row && row.author) || '',
        bookId: Number(bookId),
        annotationCount: annotationCounts.get(Number(bookId)) || 0
      });
      return id;
    };

    const ensurePaperNode = (paperKey, fallbackTitle = '') => {
      if (!includePapers || !paperKey) return null;
      const row = papersByKey.get(String(paperKey)) || papersByKey.get(String(paperKey).toLowerCase());
      const canonical = row ? row.canonical_key : String(paperKey);
      const id = nodeId('paper', canonical);
      addNode({
        id,
        type: 'paper',
        kind: 'paper',
        label: (row && row.title) || fallbackTitle || canonical,
        title: (row && row.title) || fallbackTitle || canonical,
        authors: (row && row.authors) || [],
        year: (row && row.year) || null,
        venue: (row && row.venue) || null,
        doi: (row && row.doi) || null,
        paperKey: canonical
      });
      return id;
    };

    const ensureCourseNode = (courseId, fallbackTitle = '') => {
      if (!includeCourses || !courseId) return null;
      const cid = String(courseId);
      const row = coursesById.get(cid);
      const id = nodeId('course', cid);
      addNode({
        id,
        type: 'course',
        kind: 'course',
        label: (row && row.title) || fallbackTitle || cid,
        title: (row && row.title) || fallbackTitle || cid,
        code: (row && row.code) || '',
        category: (row && row.category) || '',
        institution: (row && row.institution) || '',
        courseId: cid
      });
      return id;
    };

    const ensureLectureNode = (lectureId, fallbackTitle = '', meta = {}) => {
      if (!includeCourses || !lectureId) return null;
      const lidStr = String(lectureId);
      const colonIdx = lidStr.indexOf(':');
      const courseId = meta.courseId || (colonIdx > 0 ? lidStr.slice(0, colonIdx) : null);
      const lessonNumRaw = meta.lessonId != null ? meta.lessonId : (colonIdx > 0 ? lidStr.slice(colonIdx + 1) : lidStr);
      const lessonId = Number.isFinite(Number(lessonNumRaw)) ? Number(lessonNumRaw) : null;
      const id = nodeId('lecture', lidStr);
      addNode({
        id,
        type: 'lecture',
        kind: 'lecture',
        label: fallbackTitle || (lessonId != null ? `Lesson ${lessonId}` : lidStr),
        title: fallbackTitle || (lessonId != null ? `Lesson ${lessonId}` : lidStr),
        courseId,
        lessonId
      });
      return id;
    };

    // Track concept/tag sets per entity for `related_to` edges
    const entityTerms = new Map();
    const recordTerm = (entityId, termSlug) => {
      if (!entityTerms.has(entityId)) entityTerms.set(entityId, new Set());
      entityTerms.get(entityId).add(termSlug);
    };

    const targetJournals = journalId
      ? journals.filter((j) => j.id === String(journalId))
      : journals;

    for (const journal of targetJournals) {
      const jNodeId = nodeId('journal', journal.id);
      addNode({
        id: jNodeId,
        type: 'journal',
        kind: 'journal',
        label: journal.title || 'Untitled Journal',
        title: journal.title || 'Untitled Journal',
        journalId: journal.id,
        page: 1,
        notebookType: journal.notebookType || 'standard',
        tags: Array.isArray(journal.tags) ? journal.tags : [],
        updatedAt: journal.updatedAt || null
      });

      // Journal-level tags
      for (const tag of Array.isArray(journal.tags) ? journal.tags : []) {
        const slug = slugify(tag);
        if (!slug) continue;
        recordTerm(jNodeId, slug);
        const cId = ensureConceptNode(slug, tag, true);
        if (cId) addEdge(jNodeId, cId, 'tagged', { relation: 'tagged' });
      }

      // Journal-level explicit links
      for (const link of Array.isArray(journal.links) ? journal.links : []) {
        if (!link || !link.targetType || link.targetId == null) continue;
        if (link.targetType === 'book') {
          const bId = ensureBookNode(link.targetId, link.label);
          if (bId) addEdge(jNodeId, bId, 'links_to_pdf', { relation: link.relation || 'references', page: link.page });
        } else if (link.targetType === 'paper') {
          const pId = ensurePaperNode(link.targetId, link.label);
          if (pId) addEdge(jNodeId, pId, 'cites', { relation: link.relation || 'cites' });
        } else if (link.targetType === 'journal') {
          addEdge(jNodeId, nodeId('journal', link.targetId), 'wikilink', { relation: link.relation || 'links_to', page: link.page });
        } else if (link.targetType === 'concept') {
          const slug = slugify(link.targetId);
          const cId = ensureConceptNode(slug, link.label || link.targetId, false);
          if (cId) addEdge(jNodeId, cId, 'mentions_concept', { relation: link.relation || 'mentions' });
        } else if (link.targetType === 'course') {
          const cId = ensureCourseNode(link.targetId, link.label);
          if (cId) addEdge(jNodeId, cId, 'links_to_course', { relation: link.relation || 'references', label: link.label, page: link.page });
        } else if (link.targetType === 'lecture') {
          const lId = ensureLectureNode(link.targetId, link.label);
          if (lId) addEdge(jNodeId, lId, 'links_to_lecture', { relation: link.relation || 'references', label: link.label, page: link.page });
        }
      }

      // Journal pages
      const pages = Array.isArray(journal.pages) ? journal.pages : [];
      for (let i = 0; i < pages.length; i += 1) {
        const page = pages[i];
        const pageNum = page.number || i + 1;
        const signals = extractPageSignals(journal, page, pageNum);
        const hasContent = Boolean(
          signals.text ||
          signals.tags.length ||
          signals.explicitLinks.length ||
          signals.citations.length ||
          signals.sourceRefs.length
        );
        if (!hasContent && pages.length > 1) continue;

        const pNodeId = nodeId('journal_page', `${journal.id}:${pageNum}`);
        const added = addNode({
          id: pNodeId,
          type: 'journal_page',
          kind: 'journal_page',
          label: signals.title,
          title: signals.title,
          journalId: journal.id,
          page: pageNum,
          date: page.date || null,
          tags: signals.tags,
          excerpt: signals.excerpt
        });
        if (!added) continue;

        addEdge(jNodeId, pNodeId, 'related_to', { relation: 'contains', page: pageNum, weight: 0.5 });

        for (const tag of signals.tags) {
          const slug = slugify(tag);
          if (!slug) continue;
          recordTerm(pNodeId, slug);
          const cId = ensureConceptNode(slug, tag, true);
          if (cId) addEdge(pNodeId, cId, 'tagged', { relation: 'tagged', page: pageNum });
        }

        for (const concept of signals.concepts) {
          recordTerm(pNodeId, concept.slug);
          const cId = ensureConceptNode(concept.slug, concept.label, false);
          if (cId) addEdge(pNodeId, cId, 'mentions_concept', { relation: 'mentions_concept', page: pageNum });
        }

        for (const wl of signals.wikilinks) {
          const resolved = resolveWikilinkTarget(wl, lookup);
          if (!resolved) continue;
          if (resolved.targetType === 'journal') {
            const targetJ = lookup.byId.get(resolved.targetId);
            if (targetJ) {
              addNode({
                id: nodeId('journal', targetJ.id),
                type: 'journal',
                kind: 'journal',
                label: targetJ.title,
                title: targetJ.title,
                journalId: targetJ.id,
                page: 1
              });
            }
            addEdge(pNodeId, nodeId('journal', resolved.targetId), 'wikilink', { label: wl.label, page: pageNum });
          } else if (resolved.targetType === 'journal_page') {
            const targetJ = lookup.byId.get(resolved.targetId);
            const targetPageId = nodeId('journal_page', `${resolved.targetId}:${resolved.targetPage}`);
            if (targetJ) {
              addNode({
                id: targetPageId,
                type: 'journal_page',
                kind: 'journal_page',
                label: `${targetJ.title} — p.${resolved.targetPage}`,
                title: `${targetJ.title} — p.${resolved.targetPage}`,
                journalId: targetJ.id,
                page: resolved.targetPage
              });
            }
            addEdge(pNodeId, targetPageId, 'wikilink', { label: wl.label, page: resolved.targetPage });
          } else if (resolved.targetType === 'concept') {
            recordTerm(pNodeId, resolved.targetId);
            const cId = ensureConceptNode(resolved.targetId, resolved.label, false);
            if (cId) addEdge(pNodeId, cId, 'wikilink', { label: wl.label, page: pageNum });
          }
        }

        for (const link of signals.explicitLinks) {
          if (link.targetType === 'book') {
            const bId = ensureBookNode(link.targetId, link.label);
            if (bId) addEdge(pNodeId, bId, 'links_to_pdf', { relation: link.relation, label: link.label, page: link.targetPage });
          } else if (link.targetType === 'paper') {
            const pId = ensurePaperNode(link.targetId, link.label);
            if (pId) addEdge(pNodeId, pId, 'cites', { relation: link.relation, label: link.label });
          } else if (link.targetType === 'journal') {
            const targetId = link.targetPage
              ? nodeId('journal_page', `${link.targetId}:${link.targetPage}`)
              : nodeId('journal', link.targetId);
            addEdge(pNodeId, targetId, 'wikilink', { relation: link.relation, label: link.label, page: link.targetPage });
          } else if (link.targetType === 'concept') {
            const slug = slugify(link.targetId);
            const cId = ensureConceptNode(slug, link.label || link.targetId, false);
            if (cId) addEdge(pNodeId, cId, 'mentions_concept', { relation: link.relation });
          } else if (link.targetType === 'course') {
            const cId = ensureCourseNode(link.targetId, link.label);
            if (cId) addEdge(pNodeId, cId, 'links_to_course', { relation: link.relation, label: link.label, page: link.targetPage });
          } else if (link.targetType === 'lecture') {
            const lId = ensureLectureNode(link.targetId, link.label);
            if (lId) addEdge(pNodeId, lId, 'links_to_lecture', { relation: link.relation, label: link.label, page: link.targetPage });
          }
        }

        for (const cit of signals.citations) {
          const refTarget = resolveReferenceTarget(cit.reference);
          if (!refTarget) continue;
          if (refTarget.targetType === 'book') {
            const bId = ensureBookNode(refTarget.targetId, cit.reference && cit.reference.title);
            if (bId) addEdge(pNodeId, bId, 'cites', { relation: 'cites', page: cit.page || refTarget.targetPage });
          } else if (refTarget.targetType === 'paper') {
            const pId = ensurePaperNode(refTarget.targetId, cit.reference && cit.reference.title);
            if (pId) addEdge(pNodeId, pId, 'cites', { relation: 'cites' });
          } else if (refTarget.targetType === 'course') {
            const cId = ensureCourseNode(refTarget.targetId, cit.reference && cit.reference.title);
            if (cId) addEdge(pNodeId, cId, 'cites', { relation: 'cites' });
          }
        }

        for (const sref of signals.sourceRefs) {
          if (sref.type === 'book') {
            const bId = ensureBookNode(sref.id, sref.label);
            if (bId) addEdge(pNodeId, bId, 'links_to_pdf', { relation: 'sourceRef', label: sref.label, page: sref.page });
          } else if (sref.type === 'paper') {
            const pId = ensurePaperNode(sref.id, sref.label);
            if (pId) addEdge(pNodeId, pId, 'cites', { relation: 'sourceRef', label: sref.label });
          } else if (sref.type === 'journal') {
            const targetId = sref.page ? nodeId('journal_page', `${sref.id}:${sref.page}`) : nodeId('journal', sref.id);
            addEdge(pNodeId, targetId, 'wikilink', { relation: 'sourceRef', label: sref.label, page: sref.page });
          } else if (sref.type === 'course') {
            const cId = ensureCourseNode(sref.id, sref.label);
            if (cId) addEdge(pNodeId, cId, 'links_to_course', { relation: 'sourceRef', label: sref.label, page: sref.page });
          } else if (sref.type === 'lecture') {
            const lId = ensureLectureNode(sref.id, sref.label);
            if (lId) addEdge(pNodeId, lId, 'links_to_lecture', { relation: 'sourceRef', label: sref.label, page: sref.page });
          }
        }
      }
    }

    // Add library books & papers when not scoped to a single journal (or if room remains)
    if (!journalId) {
      for (const b of books) {
        if (nodesMap.size >= maxNodes) break;
        const bId = ensureBookNode(b.id, b.title);
        if (!bId) continue;
        const bTerms = extractConcepts(`${b.title || ''} ${b.subject || ''} ${b.category || ''} ${b.description || ''}`, 6);
        for (const term of bTerms) {
          recordTerm(bId, term.slug);
          const cId = ensureConceptNode(term.slug, term.label, false);
          if (cId) addEdge(bId, cId, 'mentions_concept', { relation: 'mentions_concept' });
        }
      }

      for (const p of papers) {
        if (nodesMap.size >= maxNodes) break;
        const pId = ensurePaperNode(p.canonical_key, p.title);
        if (!pId) continue;
        const rawTerms = [...(p.concepts || []), ...(p.keywords || [])].slice(0, 6);
        for (const term of rawTerms) {
          const slug = slugify(term);
          if (!slug) continue;
          recordTerm(pId, slug);
          const cId = ensureConceptNode(slug, String(term), false);
          if (cId) addEdge(pId, cId, 'mentions_concept', { relation: 'mentions_concept' });
        }
      }
    }

    // Compute `related_to` edges between entities sharing >= 2 terms
    const entityIds = [...entityTerms.keys()].filter((id) => nodesMap.has(id));
    for (let i = 0; i < entityIds.length; i += 1) {
      const aId = entityIds[i];
      const aSet = entityTerms.get(aId);
      if (!aSet || aSet.size < 2) continue;
      for (let j = i + 1; j < entityIds.length; j += 1) {
        const bId = entityIds[j];
        const bSet = entityTerms.get(bId);
        if (!bSet || bSet.size < 2) continue;
        let shared = 0;
        for (const term of aSet) {
          if (bSet.has(term)) shared += 1;
        }
        if (shared >= 2) {
          const weight = Number((shared / Math.max(aSet.size, bSet.size)).toFixed(3));
          addEdge(aId, bId, 'related_to', { relation: 'shared_concepts', weight });
        }
      }
    }

    // Add academy_course_links connecting courses/lectures to journals, books, and papers
    for (const row of courseLinks) {
      if (nodesMap.size >= maxNodes) break;
      const tType = String(row.target_type || '').toLowerCase();
      const rawTid = String(row.target_id || '').trim();
      if (!row.course_id || !rawTid) continue;

      let targetNodeId = null;
      if (tType === 'journal' || tType === 'journal_page') {
        const cleanJId = rawTid.replace(/^journal:/, '');
        if (journalId && cleanJId !== String(journalId)) continue;
        targetNodeId = row.page != null
          ? nodeId('journal_page', `${cleanJId}:${Number(row.page)}`)
          : nodeId('journal', cleanJId);
        if (!nodesMap.has(targetNodeId) && lookup.byId.has(cleanJId)) {
          const tj = lookup.byId.get(cleanJId);
          addNode({
            id: nodeId('journal', cleanJId),
            type: 'journal',
            kind: 'journal',
            label: tj.title || 'Untitled Journal',
            title: tj.title || 'Untitled Journal',
            journalId: cleanJId,
            page: 1
          });
          targetNodeId = nodeId('journal', cleanJId);
        }
      } else if (!journalId && tType === 'book') {
        targetNodeId = ensureBookNode(rawTid, row.label);
      } else if (!journalId && tType === 'paper') {
        targetNodeId = ensurePaperNode(rawTid, row.label);
      } else if (!journalId && tType === 'concept') {
        const slug = slugify(rawTid);
        targetNodeId = ensureConceptNode(slug, row.label || rawTid, false);
      }
      if (!targetNodeId || !nodesMap.has(targetNodeId)) continue;

      const cId = ensureCourseNode(row.course_id, row.course_title);
      if (row.lesson_id != null) {
        const lId = ensureLectureNode(`${row.course_id}:${row.lesson_id}`, row.label || `Lesson ${row.lesson_id}`, {
          courseId: row.course_id,
          lessonId: Number(row.lesson_id)
        });
        if (cId && lId) addEdge(cId, lId, 'related_to', { relation: 'contains' });
        if (lId) addEdge(lId, targetNodeId, 'links_to_lecture', { relation: row.relation || 'related', label: row.label || '', page: row.page });
      } else if (cId) {
        addEdge(cId, targetNodeId, 'links_to_course', { relation: row.relation || 'related', label: row.label || '', page: row.page });
      }
    }

    const nodes = [...nodesMap.values()];
    const edges = [...edgesMap.values()].filter((e) => nodesMap.has(e.source) && nodesMap.has(e.target));

    const stats = {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      journals: nodes.filter((n) => n.type === 'journal').length,
      pages: nodes.filter((n) => n.type === 'journal_page').length,
      concepts: nodes.filter((n) => n.type === 'concept').length,
      books: nodes.filter((n) => n.type === 'book').length,
      papers: nodes.filter((n) => n.type === 'paper').length,
      courses: nodes.filter((n) => n.type === 'course').length,
      lectures: nodes.filter((n) => n.type === 'lecture').length
    };

    return { ok: true, nodes, edges, stats };
  }

  // -------------------------------------------------------------------------
  // 3. getBacklinks
  // -------------------------------------------------------------------------

  function matchesTarget(candidate, targetType, targetId, targetPage, lookup) {
    if (!candidate) return false;
    const tType = String(targetType || '');
    const tId = String(targetId || '');
    const cType = String(candidate.targetType || '');
    const cId = String(candidate.targetId || '');

    if (tType === 'concept') {
      const targetSlug = slugify(tId);
      return cType === 'concept' && (cId === tId || slugify(cId) === targetSlug);
    }

    if (tType === 'journal' || tType === 'journal_page') {
      if (cType !== 'journal' && cType !== 'journal_page') return false;
      const targetJournal = lookup.byId.get(tId);
      const idMatches = cId === tId || (targetJournal && fold(cId) === fold(targetJournal.title));
      if (!idMatches) return false;
      if (targetPage != null && candidate.targetPage != null) {
        return Number(candidate.targetPage) === Number(targetPage);
      }
      if (tType === 'journal_page' && targetPage != null) {
        return Number(candidate.targetPage) === Number(targetPage);
      }
      return true;
    }

    if (cType !== tType) return false;
    if (cId.toLowerCase() !== tId.toLowerCase()) return false;
    if (targetPage != null && candidate.targetPage != null) {
      return Number(candidate.targetPage) === Number(targetPage);
    }
    return true;
  }

  function getBacklinks({ targetType, targetId, page = null } = {}) {
    const journals = loadAllJournals();
    const lookup = buildJournalLookup(journals);
    const incoming = [];
    const outgoing = [];
    const targetPage = page == null ? null : Number(page);

    for (const journal of journals) {
      const isSourceJournal =
        (targetType === 'journal' || targetType === 'journal_page') &&
        journal.id === String(targetId);

      // Journal-level explicit links
      for (const link of Array.isArray(journal.links) ? journal.links : []) {
        if (!link || !link.targetType || link.targetId == null) continue;
        const candidate = {
          targetType: link.targetType,
          targetId: String(link.targetId),
          targetPage: link.page == null ? null : Number(link.page)
        };
        const entry = {
          journalId: journal.id,
          page: null,
          title: journal.title || 'Untitled Journal',
          excerpt: link.label || '',
          relation: link.relation || 'references',
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          targetPage: candidate.targetPage,
          label: link.label || '',
          createdAt: link.createdAt || null
        };
        if (matchesTarget(candidate, targetType, targetId, targetPage, lookup)) {
          incoming.push(entry);
        }
        if (isSourceJournal && targetPage == null) {
          outgoing.push(entry);
        }
      }

      const pages = Array.isArray(journal.pages) ? journal.pages : [];
      for (let i = 0; i < pages.length; i += 1) {
        const p = pages[i];
        const pageNum = p.number || i + 1;
        const signals = extractPageSignals(journal, p, pageNum);
        const isSourcePage = isSourceJournal && (targetPage == null || targetPage === pageNum);

        const pushRecord = (candidate, relation, excerpt, extra = {}) => {
          const item = {
            journalId: journal.id,
            page: pageNum,
            title: signals.title,
            excerpt: excerpt || signals.excerpt,
            relation,
            targetType: candidate.targetType,
            targetId: candidate.targetId,
            targetPage: candidate.targetPage == null ? null : candidate.targetPage,
            label: extra.label || '',
            quote: extra.quote || '',
            highlightId: extra.highlightId || null,
            createdAt: extra.createdAt || p.updatedAt || journal.updatedAt || null
          };
          if (matchesTarget(candidate, targetType, targetId, targetPage, lookup)) {
            incoming.push(item);
          }
          if (isSourcePage) {
            outgoing.push(item);
          }
        };

        for (const wl of signals.wikilinks) {
          const resolved = resolveWikilinkTarget(wl, lookup);
          if (!resolved) continue;
          pushRecord(resolved, 'wikilink', signals.excerpt, { label: wl.label });
        }

        for (const link of signals.explicitLinks) {
          pushRecord(
            { targetType: link.targetType, targetId: link.targetId, targetPage: link.targetPage },
            link.relation || 'references',
            link.quote || signals.excerpt,
            { label: link.label, quote: link.quote, highlightId: link.highlightId, createdAt: link.createdAt }
          );
        }

        for (const cit of signals.citations) {
          const refTarget = resolveReferenceTarget(cit.reference);
          if (!refTarget) continue;
          pushRecord(refTarget, 'cites', cit.quote || signals.excerpt, {
            label: (cit.reference && cit.reference.title) || cit.refId,
            quote: cit.quote,
            highlightId: cit.highlightId
          });
        }

        for (const sref of signals.sourceRefs) {
          pushRecord(
            { targetType: sref.type, targetId: sref.id, targetPage: sref.page },
            'sourceRef',
            sref.quote || sref.excerpt || signals.excerpt,
            { label: sref.label, quote: sref.quote, highlightId: sref.highlightId }
          );
        }

        if (targetType === 'concept') {
          const targetSlug = slugify(targetId);
          if (signals.tags.some((t) => slugify(t) === targetSlug)) {
            pushRecord({ targetType: 'concept', targetId: targetSlug, targetPage: null }, 'tagged', signals.excerpt);
          } else if (signals.concepts.some((c) => c.slug === targetSlug)) {
            pushRecord({ targetType: 'concept', targetId: targetSlug, targetPage: null }, 'mentions_concept', signals.excerpt);
          }
        }
      }
    }

    // Query academy_course_links (if table exists) for bidirectional backlinks
    // between journals and courses/lectures.
    const academyLinks = readAcademyCourseLinks(db, log);
    if (academyLinks.length > 0) {
      const tType = String(targetType || '').toLowerCase();
      const tId = String(targetId || '').trim();
      const cleanJournalTarget = tId.replace(/^journal:/, '');

      for (const row of academyLinks) {
        const rType = String(row.target_type || '').toLowerCase();
        const rTid = String(row.target_id || '').trim();
        const cleanRowTarget = rTid.replace(/^journal:/, '');

        if (tType === 'journal' || tType === 'journal_page') {
          if (rType !== 'journal' && rType !== 'journal_page') continue;
          if (cleanRowTarget !== cleanJournalTarget) continue;
          if (targetPage != null && row.page != null && Number(row.page) !== targetPage) continue;
          incoming.push({
            sourceType: row.lesson_id != null ? 'lecture' : 'course',
            courseId: row.course_id,
            lessonId: row.lesson_id != null ? Number(row.lesson_id) : null,
            journalId: cleanRowTarget,
            page: row.page != null ? Number(row.page) : null,
            title: row.course_title || row.course_code || row.course_id,
            excerpt: row.quote || row.label || '',
            relation: row.relation || 'related',
            targetType: rType,
            targetId: rTid,
            targetPage: row.page != null ? Number(row.page) : null,
            label: row.label || row.course_title || row.course_id,
            quote: row.quote || '',
            highlightId: row.highlight_id || null,
            createdAt: row.created_at || null
          });
        } else if (tType === 'course' || tType === 'lecture') {
          if (rType !== 'journal' && rType !== 'journal_page') continue;
          const matchesCourse = tType === 'course' && row.course_id === tId;
          const matchesLecture =
            tType === 'lecture' &&
            row.lesson_id != null &&
            (`${row.course_id}:${row.lesson_id}` === tId || String(row.lesson_id) === tId);
          if (!matchesCourse && !matchesLecture) continue;

          const targetJournal = lookup.byId.get(cleanRowTarget);
          outgoing.push({
            sourceType: tType,
            courseId: row.course_id,
            lessonId: row.lesson_id != null ? Number(row.lesson_id) : null,
            journalId: cleanRowTarget,
            page: row.page != null ? Number(row.page) : null,
            title: (targetJournal && targetJournal.title) || row.label || cleanRowTarget,
            excerpt: row.quote || row.label || '',
            relation: row.relation || 'related',
            targetType: rType,
            targetId: cleanRowTarget,
            targetPage: row.page != null ? Number(row.page) : null,
            label: row.label || (targetJournal && targetJournal.title) || cleanRowTarget,
            quote: row.quote || '',
            highlightId: row.highlight_id || null,
            createdAt: row.created_at || null
          });
        }
      }
    }

    return {
      ok: true,
      target: { targetType, targetId: String(targetId || ''), page: targetPage },
      incoming,
      outgoing
    };
  }

  // -------------------------------------------------------------------------
  // 4. getRelated
  // -------------------------------------------------------------------------

  function getRelated({ journalId, page = null, limit = DEFAULT_RELATED_LIMIT } = {}) {
    const maxItems = Math.max(1, Math.min(100, Number(limit) || DEFAULT_RELATED_LIMIT));
    const journals = loadAllJournals();
    const sourceJournal = journals.find((j) => j.id === String(journalId));
    if (!sourceJournal) {
      return { ok: true, source: { journalId, page }, items: [] };
    }

    const targetPage = page == null ? null : Number(page);
    const sourceTags = new Set((sourceJournal.tags || []).map((t) => slugify(t)).filter(Boolean));
    const sourceConcepts = new Set();
    const sourceLinkedBooks = new Set();
    const sourceLinkedPapers = new Set();
    const sourceLinkedJournals = new Set();

    const collectSourceSignals = (sig) => {
      for (const t of sig.tags) sourceTags.add(slugify(t));
      for (const c of sig.concepts) sourceConcepts.add(c.slug);
      for (const l of sig.explicitLinks) {
        if (l.targetType === 'book') sourceLinkedBooks.add(String(l.targetId));
        if (l.targetType === 'paper') sourceLinkedPapers.add(String(l.targetId));
        if (l.targetType === 'journal' || l.targetType === 'journal_page') sourceLinkedJournals.add(String(l.targetId));
      }
      for (const s of sig.sourceRefs) {
        if (s.type === 'book') sourceLinkedBooks.add(String(s.id));
        if (s.type === 'paper') sourceLinkedPapers.add(String(s.id));
      }
      for (const c of sig.citations) {
        const refTarget = resolveReferenceTarget(c.reference);
        if (refTarget && refTarget.targetType === 'book') sourceLinkedBooks.add(String(refTarget.targetId));
        if (refTarget && refTarget.targetType === 'paper') sourceLinkedPapers.add(String(refTarget.targetId));
      }
    };

    const pages = Array.isArray(sourceJournal.pages) ? sourceJournal.pages : [];
    for (let i = 0; i < pages.length; i += 1) {
      const pNum = pages[i].number || i + 1;
      if (targetPage != null && pNum !== targetPage) continue;
      collectSourceSignals(extractPageSignals(sourceJournal, pages[i], pNum));
    }

    const candidates = [];

    // Candidate journal pages
    for (const j of journals) {
      const jPages = Array.isArray(j.pages) ? j.pages : [];
      for (let i = 0; i < jPages.length; i += 1) {
        const pNum = jPages[i].number || i + 1;
        if (j.id === sourceJournal.id && (targetPage == null || pNum === targetPage)) continue;
        const sig = extractPageSignals(j, jPages[i], pNum);
        const sharedTags = [...new Set([...sig.tags, ...sig.journalTags].map(slugify))].filter((t) => sourceTags.has(t));
        const sharedConcepts = sig.concepts.map((c) => c.slug).filter((s) => sourceConcepts.has(s));
        const directLink = sourceLinkedJournals.has(j.id);

        const score = (directLink ? 3 : 0) + sharedTags.length * 2 + sharedConcepts.length * 1.2;
        if (score <= 0) continue;

        const reasons = [];
        if (directLink) reasons.push('linked');
        if (sharedTags.length) reasons.push(`shared tags: ${sharedTags.slice(0, 3).join(', ')}`);
        if (sharedConcepts.length) reasons.push(`shared concepts: ${sharedConcepts.slice(0, 3).join(', ')}`);

        candidates.push({
          type: 'journal_page',
          kind: 'journal_page',
          id: nodeId('journal_page', `${j.id}:${pNum}`),
          title: sig.title,
          excerpt: sig.excerpt,
          score: Number(score.toFixed(3)),
          reasons,
          sharedTags,
          sharedConcepts,
          journalId: j.id,
          page: pNum,
          bookId: null,
          paperKey: null
        });
      }
    }

    // Candidate SQLite books
    for (const book of readBooks(db, log)) {
      const bConcepts = extractConcepts(`${book.title || ''} ${book.subject || ''} ${book.category || ''} ${book.description || ''}`, 10);
      const bSlugs = bConcepts.map((c) => c.slug);
      const sharedTags = bSlugs.filter((s) => sourceTags.has(s));
      const sharedConcepts = bSlugs.filter((s) => sourceConcepts.has(s));
      const directLink = sourceLinkedBooks.has(String(book.id));
      const score = (directLink ? 3 : 0) + sharedTags.length * 1.8 + sharedConcepts.length * 1.2;
      if (score <= 0) continue;

      const reasons = [];
      if (directLink) reasons.push('referenced');
      if (sharedTags.length) reasons.push(`matches tags: ${sharedTags.slice(0, 3).join(', ')}`);
      if (sharedConcepts.length) reasons.push(`shared concepts: ${sharedConcepts.slice(0, 3).join(', ')}`);

      candidates.push({
        type: 'book',
        kind: 'book',
        id: nodeId('book', book.id),
        title: book.title || `Book ${book.id}`,
        author: book.author || '',
        score: Number(score.toFixed(3)),
        reasons,
        sharedTags,
        sharedConcepts,
        journalId: null,
        page: null,
        bookId: Number(book.id),
        paperKey: null
      });
    }

    // Candidate SQLite Discovery papers
    for (const paper of readPapers(db, log)) {
      const rawTerms = [...(paper.concepts || []), ...(paper.keywords || [])];
      const extracted = extractConcepts(`${paper.title || ''} ${paper.abstract || ''}`, 8).map((c) => c.slug);
      const pSlugs = [...new Set([...rawTerms.map(slugify).filter(Boolean), ...extracted])];
      const sharedTags = pSlugs.filter((s) => sourceTags.has(s));
      const sharedConcepts = pSlugs.filter((s) => sourceConcepts.has(s));
      const directLink =
        sourceLinkedPapers.has(String(paper.canonical_key)) ||
        (paper.doi && sourceLinkedPapers.has(String(paper.doi)));

      const score = (directLink ? 3 : 0) + sharedTags.length * 1.8 + sharedConcepts.length * 1.2;
      if (score <= 0) continue;

      const reasons = [];
      if (directLink) reasons.push('cited');
      if (sharedTags.length) reasons.push(`matches tags: ${sharedTags.slice(0, 3).join(', ')}`);
      if (sharedConcepts.length) reasons.push(`shared concepts: ${sharedConcepts.slice(0, 3).join(', ')}`);

      candidates.push({
        type: 'paper',
        kind: 'paper',
        id: nodeId('paper', paper.canonical_key),
        title: paper.title || paper.canonical_key,
        authors: paper.authors || [],
        year: paper.year || null,
        score: Number(score.toFixed(3)),
        reasons,
        sharedTags,
        sharedConcepts,
        journalId: null,
        page: null,
        bookId: null,
        paperKey: paper.canonical_key
      });
    }

    candidates.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title)));
    return {
      ok: true,
      source: { journalId, page: targetPage },
      items: candidates.slice(0, maxItems)
    };
  }

  // -------------------------------------------------------------------------
  // 5. getTimeline
  // -------------------------------------------------------------------------

  function getTimeline({ journalId = null, from = null, to = null } = {}) {
    const fromIso = from ? timestamp(from) : null;
    const toIso = to ? timestamp(to) : null;
    const fromDay = from ? dayKey(from) || String(from).slice(0, 10) : null;
    const toDay = to ? dayKey(to) || String(to).slice(0, 10) : null;

    const inRange = (at) => {
      if (!at) return false;
      const d = dayKey(at) || String(at).slice(0, 10);
      if (fromDay && d < fromDay) return false;
      if (toDay && d > toDay) return false;
      if (fromIso && at.length > 10 && at < fromIso) return false;
      if (toIso && at.length > 10 && at > toIso) return false;
      return true;
    };

    const journals = loadAllJournals().filter((j) => !journalId || j.id === String(journalId));
    const events = [];

    for (const j of journals) {
      const createdAt = timestamp(j.createdAt);
      if (createdAt && inRange(createdAt)) {
        events.push({
          id: `tl:j_create:${j.id}`,
          type: 'journal_created',
          at: createdAt,
          day: dayKey(createdAt),
          journalId: j.id,
          page: 1,
          title: j.title || 'Untitled Journal',
          notebookType: j.notebookType || 'standard',
          summary: `Created ${j.notebookType || 'standard'} journal "${j.title || 'Untitled Journal'}"`
        });
      }

      for (const link of Array.isArray(j.links) ? j.links : []) {
        const at = timestamp(link && link.createdAt) || timestamp(j.updatedAt);
        if (at && inRange(at)) {
          events.push({
            id: `tl:j_link:${j.id}:${link.id || link.targetId}`,
            type: 'reference_linked',
            at,
            day: dayKey(at),
            journalId: j.id,
            page: link.page == null ? 1 : Number(link.page),
            title: link.label || `${link.targetType}:${link.targetId}`,
            targetType: link.targetType,
            targetId: String(link.targetId),
            relation: link.relation || 'references',
            summary: `Linked ${link.targetType} "${link.label || link.targetId}"`
          });
        }
      }

      for (const ref of Array.isArray(j.references) ? j.references : []) {
        const at = timestamp(ref && ref.createdAt);
        if (at && inRange(at)) {
          events.push({
            id: `tl:ref:${j.id}:${ref.id}`,
            type: 'reference_linked',
            at,
            day: dayKey(at),
            journalId: j.id,
            page: ref.page == null ? 1 : Number(ref.page),
            title: ref.title || ref.id,
            targetType: ref.bookId != null ? 'book' : ref.type || 'reference',
            targetId: String(ref.bookId != null ? ref.bookId : ref.id),
            relation: 'cites',
            summary: `Added reference "${ref.title || ref.id}"`
          });
        }
      }

      const pages = Array.isArray(j.pages) ? j.pages : [];
      for (let i = 0; i < pages.length; i += 1) {
        const p = pages[i];
        const pNum = p.number || i + 1;
        const pTitle = pageTitle(j, p, pNum);

        if (p.date) {
          const dateAt = timestamp(`${p.date}T00:00:00.000Z`) || p.date;
          if (inRange(dateAt)) {
            events.push({
              id: `tl:daily:${j.id}:${pNum}:${p.date}`,
              type: 'daily_entry',
              at: dateAt,
              day: p.date,
              journalId: j.id,
              page: pNum,
              title: pTitle,
              summary: `Daily entry on ${p.date}: ${pTitle}`
            });
          }
        }

        const pUpdated = timestamp(p.updatedAt || p.createdAt);
        if (pUpdated && inRange(pUpdated)) {
          events.push({
            id: `tl:p_upd:${j.id}:${pNum}`,
            type: 'page_updated',
            at: pUpdated,
            day: dayKey(pUpdated),
            journalId: j.id,
            page: pNum,
            title: pTitle,
            summary: `Updated "${pTitle}"`
          });
        }

        for (const link of Array.isArray(p.links) ? p.links : []) {
          const at = timestamp(link && link.createdAt) || pUpdated || timestamp(j.updatedAt);
          if (at && inRange(at)) {
            events.push({
              id: `tl:p_link:${j.id}:${pNum}:${link.id || link.targetId}`,
              type: 'reference_linked',
              at,
              day: dayKey(at),
              journalId: j.id,
              page: pNum,
              title: link.label || `${link.targetType}:${link.targetId}`,
              targetType: link.targetType,
              targetId: String(link.targetId),
              relation: link.relation || 'references',
              summary: `Linked ${link.targetType} "${link.label || link.targetId}" on p.${pNum}`
            });
          }
        }
      }
    }

    events.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { ok: true, events, count: events.length };
  }

  // -------------------------------------------------------------------------
  // 6. getSmartCollections
  // -------------------------------------------------------------------------

  function getSmartCollections() {
    const journals = loadAllJournals();
    const collections = [];

    // 1. Group by notebookType
    const byType = new Map();
    const typeLabels = {
      research: 'Research Notebooks',
      daily: 'Daily Journals',
      standard: 'Standard Notebooks'
    };
    for (const j of journals) {
      const nbType = j.notebookType || 'standard';
      if (!byType.has(nbType)) byType.set(nbType, []);
      byType.get(nbType).push({
        journalId: j.id,
        page: 1,
        title: j.title || 'Untitled Journal',
        notebookType: nbType,
        updatedAt: j.updatedAt || null
      });
    }
    for (const [nbType, items] of byType) {
      collections.push({
        id: `col:type:${nbType}`,
        kind: 'notebook_type',
        title: typeLabels[nbType] || nbType,
        count: items.length,
        tags: [],
        concepts: [],
        items
      });
    }

    // 2. Group by tags & concepts across journals/pages
    const byTag = new Map();
    const byConcept = new Map();
    const researchItems = [];

    for (const j of journals) {
      const jTags = (j.tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
      for (const tag of jTags) {
        if (!byTag.has(tag)) byTag.set(tag, new Map());
        byTag.get(tag).set(`${j.id}:1`, {
          journalId: j.id,
          page: 1,
          title: j.title || 'Untitled Journal',
          notebookType: j.notebookType || 'standard',
          updatedAt: j.updatedAt || null
        });
      }

      let hasResearchSignals = j.notebookType === 'research' || (Array.isArray(j.references) && j.references.length > 0);
      const pages = Array.isArray(j.pages) ? j.pages : [];
      for (let i = 0; i < pages.length; i += 1) {
        const p = pages[i];
        const pNum = p.number || i + 1;
        const sig = extractPageSignals(j, p, pNum);

        for (const tag of sig.tags) {
          if (!byTag.has(tag)) byTag.set(tag, new Map());
          byTag.get(tag).set(`${j.id}:${pNum}`, {
            journalId: j.id,
            page: pNum,
            title: sig.title,
            notebookType: j.notebookType || 'standard',
            updatedAt: p.updatedAt || j.updatedAt || null,
            excerpt: sig.excerpt
          });
        }

        for (const concept of sig.concepts) {
          if (!byConcept.has(concept.slug)) byConcept.set(concept.slug, { label: concept.label, items: new Map() });
          byConcept.get(concept.slug).items.set(`${j.id}:${pNum}`, {
            journalId: j.id,
            page: pNum,
            title: sig.title,
            notebookType: j.notebookType || 'standard',
            updatedAt: p.updatedAt || j.updatedAt || null,
            excerpt: sig.excerpt
          });
        }

        if (sig.citations.length || sig.sourceRefs.length || sig.explicitLinks.some((l) => l.targetType === 'book' || l.targetType === 'paper')) {
          hasResearchSignals = true;
        }
      }

      if (hasResearchSignals) {
        researchItems.push({
          journalId: j.id,
          page: 1,
          title: j.title || 'Untitled Journal',
          notebookType: j.notebookType || 'standard',
          updatedAt: j.updatedAt || null
        });
      }
    }

    // Recent Research collection
    if (researchItems.length) {
      researchItems.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      collections.push({
        id: 'col:recent_research',
        kind: 'recent_research',
        title: 'Recent Research',
        count: researchItems.length,
        tags: [],
        concepts: [],
        items: researchItems.slice(0, 20)
      });
    }

    // Top tag collections
    const sortedTags = [...byTag.entries()]
      .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
      .slice(0, 12);
    for (const [tag, itemMap] of sortedTags) {
      const items = [...itemMap.values()];
      collections.push({
        id: `col:tag:${slugify(tag)}`,
        kind: 'tag',
        title: `#${tag}`,
        count: items.length,
        tags: [tag],
        concepts: [],
        items
      });
    }

    // Concept clusters (concepts appearing in >= 2 items)
    const sortedConcepts = [...byConcept.entries()]
      .filter(([, group]) => group.items.size >= 2)
      .sort((a, b) => b[1].items.size - a[1].items.size || a[0].localeCompare(b[0]))
      .slice(0, 10);
    for (const [slug, group] of sortedConcepts) {
      const items = [...group.items.values()];
      collections.push({
        id: `col:concept:${slug}`,
        kind: 'concept_cluster',
        title: group.label,
        count: items.length,
        tags: [],
        concepts: [slug],
        items
      });
    }

    return { ok: true, collections };
  }

  // -------------------------------------------------------------------------
  // 7. linkSource
  // -------------------------------------------------------------------------

  function linkSource({
    journalId,
    page,
    targetType,
    targetId,
    targetPage = null,
    label = '',
    relation = 'references',
    quote = '',
    highlightId = null
  } = {}) {
    if (!journalId) throw new Error('linkSource needs journalId');
    if (!targetType || targetId == null || targetId === '') {
      throw new Error('linkSource needs targetType and targetId');
    }

    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');

    const pageNum = page == null ? 1 : Math.round(Number(page));
    if (!Number.isFinite(pageNum) || pageNum < 1 || pageNum > journal.pages.length) {
      throw new Error('page out of range');
    }

    const nowIso = new Date().toISOString();
    const link = {
      id: makeId('lnk'),
      targetType: String(targetType),
      targetId: String(targetId),
      page: targetPage == null ? null : Math.round(Number(targetPage)),
      label: clip(label, 200),
      relation: String(relation || 'references').slice(0, 64),
      quote: String(quote || '').slice(0, 2000),
      highlightId: highlightId == null ? null : String(highlightId),
      createdAt: nowIso
    };

    const pages = journal.pages.slice();
    const targetPageObj = { ...pages[pageNum - 1] };
    const existingPageLinks = Array.isArray(targetPageObj.links) ? targetPageObj.links : [];
    const dupPage = existingPageLinks.some(
      (l) =>
        l.targetType === link.targetType &&
        String(l.targetId) === link.targetId &&
        (l.page == null ? null : Number(l.page)) === link.page &&
        l.relation === link.relation &&
        (l.highlightId || null) === link.highlightId
    );
    if (!dupPage) {
      targetPageObj.links = [...existingPageLinks, link];
    }
    pages[pageNum - 1] = targetPageObj;

    const existingJournalLinks = Array.isArray(journal.links) ? journal.links : [];
    const dupJournal = existingJournalLinks.some(
      (l) =>
        l.targetType === link.targetType &&
        String(l.targetId) === link.targetId &&
        (l.page == null ? null : Number(l.page)) === link.page &&
        l.relation === link.relation
    );
    const nextJournalLinks = dupJournal
      ? existingJournalLinks
      : [
          ...existingJournalLinks,
          {
            id: link.id,
            targetType: link.targetType,
            targetId: link.targetId,
            page: link.page,
            label: link.label,
            relation: link.relation,
            createdAt: link.createdAt
          }
        ];

    journalStore.update(journalId, {
      links: nextJournalLinks,
      pages
    });

    return {
      ok: true,
      journalId,
      page: pageNum,
      link
    };
  }

  return {
    buildGraph,
    getBacklinks,
    getRelated,
    getTimeline,
    getSmartCollections,
    linkSource,
    extractPageSignals
  };
}

module.exports = {
  createJournalKnowledgeGraph,
  extractWikilinks,
  extractHashtags,
  extractConcepts,
  extractPageSignals
};
