/* ============================================================================
   main/search/engine.js — Search engine core.

   One `search()` call does the whole retrieval and ranking job:

       parse → lexical retrieval (document fields + passages)
             → fuzzy rescue when the strict pass is thin
             → semantic expansion (concepts + learned co-occurrence)
             → filter
             → fuse signals per document
             → sort, facet, snippet

   Retrieval is always bounded: the FTS passes are LIMITed, candidates are
   capped, and nothing here ever loads a document's full text to answer a query.
   That is what keeps a warm search in single-digit milliseconds over tens of
   thousands of documents while the palette is open and the reader is flipping.
   ========================================================================== */

'use strict';

const { parseQuery, compile, describe, negationTerms } = require('./query');
const { expandQueryTerms } = require('./fuzzy');
const {
  buildQueryVector,
  similarity,
  expandConcepts,
  conceptsOf
} = require('./semantic');
const {
  DEFAULT_WEIGHTS,
  fuse,
  coverage,
  proximityScore,
  recencyScore,
  usageScore,
  indicator
} = require('./rank');
const { tokenize, fold, STOPWORDS } = require('../text/search');

const DOC_FIELD_WEIGHTS = [4.0, 3.0, 2.5, 2.0, 1.0]; // title, headings, abstract, meta, body
const MAX_CANDIDATES = 500;
const MAX_CHUNK_HITS = 400;
const SNIPPET_CHARS = 260;
const MIN_RESULTS_BEFORE_RESCUE = 6;

/* ------------------------------------------------------------------------- */
/* Snippet + highlight                                                        */
/* ------------------------------------------------------------------------- */

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/**
 * Wrap matches in <mark>. Matching is done on folded text so "café" highlights
 * "cafe" and "Networks" highlights "network", and the original characters are
 * preserved in the output.
 */
/**
 * Where the *stems* in `needles` occur in `source`.
 *
 * The index stores stems ("collimate"); a page shows surface forms
 * ("Collimation"). A stem is not always a prefix of its word, so matching has to
 * run through the same tokenizer that built the index: every word in the snippet
 * is stemmed and compared. Snippets are short, so this stays cheap.
 */
function stemRanges(source, needles, limit = 24) {
  const wanted = new Set(needles.map((n) => fold(n)).filter(Boolean));
  if (!wanted.size) return [];
  const out = [];
  const wordRe = /[\p{L}\p{N}']+/gu;
  let match;
  while ((match = wordRe.exec(source)) !== null && out.length < limit) {
    const stem = tokenize(match[0])[0];
    if (stem && wanted.has(stem)) out.push([match.index, match.index + match[0].length]);
  }
  return out;
}

/** Escape a literal for use inside a RegExp. */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlight(text, needles, { maxMarks = 24 } = {}) {
  const source = String(text == null ? '' : text);
  if (!source) return '';
  const wanted = [...new Set(needles.map((n) => fold(n)).filter((n) => n && !STOPWORDS.has(n)))];
  if (!wanted.length) return escapeHtml(source);

  const folded = source.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const ranges = [];
  for (const needle of wanted) {
    if (needle.length < 2) continue;
    let from = 0;
    while (ranges.length < maxMarks) {
      const at = folded.indexOf(needle, from);
      if (at === -1) break;
      ranges.push([at, at + needle.length]);
      from = at + needle.length;
    }
  }
  if (!ranges.length) {
    // Nothing literal matched: fall back to stem equality, which is what the
    // index itself compares on.
    ranges.push(...stemRanges(folded, wanted, maxMarks));
  }
  if (!ranges.length) return escapeHtml(source);

  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }

  let out = '';
  let cursor = 0;
  for (const [start, end] of merged) {
    out += escapeHtml(source.slice(cursor, start));
    out += `<mark class="sx-mark">${escapeHtml(source.slice(start, end))}</mark>`;
    cursor = end;
  }
  out += escapeHtml(source.slice(cursor));
  return out;
}

/** A window around the densest match inside a passage. */
function excerpt(text, needles, { chars = SNIPPET_CHARS } = {}) {
  const source = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!source) return '';
  if (source.length <= chars) return source;

  const folded = source.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let at = -1;
  for (const needle of needles) {
    const n = fold(needle);
    if (!n || n.length < 2) continue;
    const found = folded.indexOf(n);
    if (found !== -1 && (at === -1 || found < at)) at = found;
  }
  if (at === -1) {
    // Centre on the first stem match when no literal form was found.
    const stemmed = stemRanges(folded, needles.map((n) => fold(n)), 1);
    if (stemmed.length) at = stemmed[0][0];
  }
  if (at === -1) return `${source.slice(0, chars).trim()}…`;

  const half = Math.floor(chars / 2);
  let start = Math.max(0, at - half);
  if (start > 0) {
    const space = source.indexOf(' ', start);
    if (space !== -1 && space - start < 30) start = space + 1;
  }
  const end = Math.min(source.length, start + chars);
  return `${start > 0 ? '…' : ''}${source.slice(start, end).trim()}${end < source.length ? '…' : ''}`;
}

/* ------------------------------------------------------------------------- */
/* Filtering                                                                  */
/* ------------------------------------------------------------------------- */

function matchesFilters(doc, filters) {
  if (!filters) return true;
  const asList = (value) => (value == null ? [] : Array.isArray(value) ? value : String(value).split(',').map((v) => v.trim()).filter(Boolean));

  const formats = asList(filters.format || filters.fileType);
  if (formats.length && formats[0] !== 'all') {
    const mine = String(doc.format || '').toLowerCase();
    if (!formats.some((f) => mine === String(f).toLowerCase() || mine.includes(String(f).toLowerCase()))) return false;
  }

  const kinds = asList(filters.kind || filters.section);
  if (kinds.length && kinds[0] !== 'all' && !kinds.some((k) => String(doc.kind) === String(k).toLowerCase())) return false;

  const folder = filters.folder || filters.path;
  if (folder && folder !== 'all') {
    const needle = String(folder).toLowerCase();
    const hay = `${doc.folder || ''} ${doc.folder_path || ''} ${doc.path || ''}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }

  if (filters.author) {
    if (!String(doc.author || '').toLowerCase().includes(String(filters.author).toLowerCase())) return false;
  }

  if (filters.title) {
    if (!String(doc.title || '').toLowerCase().includes(String(filters.title).toLowerCase())) return false;
  }

  const extra = doc.extra || {};
  if (filters.tag) {
    const tags = asList(extra.tags).map((t) => String(t).toLowerCase());
    const wanted = asList(filters.tag).map((t) => String(t).toLowerCase());
    if (wanted.length && !wanted.some((w) => tags.some((t) => t.includes(w)))) return false;
  }
  if (filters.category) {
    const hay = `${(extra.categories || []).join(' ')} ${extra.categoryPath || ''}`.toLowerCase();
    if (!hay.includes(String(filters.category).toLowerCase())) return false;
  }
  if (filters.subject) {
    const hay = `${extra.subject || ''} ${(extra.subjects || []).join(' ')}`.toLowerCase();
    if (!hay.includes(String(filters.subject).toLowerCase())) return false;
  }
  if (filters.availability && filters.availability !== 'all') {
    if (String(doc.availability || 'local') !== String(filters.availability)) return false;
  }
  if (filters.status && filters.status !== 'all') {
    if (String(extra.readingStatus || 'unread') !== String(filters.status)) return false;
  }
  if (filters.page) {
    const page = Number(filters.page);
    if (Number.isFinite(page) && Number(doc.pages || 0) && page > Number(doc.pages)) return false;
  }
  if (filters.year) {
    const year = String(filters.year);
    if (!String(extra.year || extra.published || '').includes(year)) return false;
  }
  if (filters.after) {
    const time = Date.parse(doc.modified_at || extra.createdAt || 0);
    if (!Number.isFinite(time) || time < Date.parse(filters.after)) return false;
  }
  if (filters.before) {
    const time = Date.parse(doc.modified_at || extra.createdAt || 0);
    if (!Number.isFinite(time) || time > Date.parse(filters.before)) return false;
  }
  if (filters.ids) {
    const ids = new Set(asList(filters.ids));
    if (ids.size && !ids.has(String(doc.doc_id))) return false;
  }
  return true;
}

/* ------------------------------------------------------------------------- */
/* Engine                                                                     */
/* ------------------------------------------------------------------------- */

function createSearchEngine({ db, indexManager, log = () => {}, weights = DEFAULT_WEIGHTS } = {}) {
  const stmt = {
    docById: db.prepare('SELECT * FROM sx_doc WHERE id = ?'),
    termDf: db.prepare('SELECT df FROM sx_term WHERE term = ?'),
    docByDocId: db.prepare('SELECT * FROM sx_doc WHERE doc_id = ?'),
    docFts: db.prepare(`
      SELECT rowid AS rid, bm25(sx_doc_fts, ${DOC_FIELD_WEIGHTS.join(', ')}) AS rank
      FROM sx_doc_fts WHERE sx_doc_fts MATCH ? ORDER BY rank LIMIT ?`),
    chunkFts: db.prepare(`
      SELECT c.doc_id AS doc_id, c.page AS page, c.text AS text, c.kind AS kind,
             bm25(sx_chunk_fts) AS rank
      FROM sx_chunk_fts f JOIN sx_chunk c ON c.id = f.rowid
      WHERE sx_chunk_fts MATCH ? ORDER BY rank LIMIT ?`),
    titles: db.prepare("SELECT doc_id, title FROM sx_doc WHERE title LIKE ? ORDER BY length(title) LIMIT ?"),
    // Metadata rescue. FTS indexes title/filename/author/folder, so a reader who
    // types a folder name ("Telescope Archive") still needs a way in: this is the
    // bounded LIKE pass over the columns a human browses by.
    metadataLike: db.prepare(`
      SELECT id FROM sx_doc
      WHERE title LIKE @like ESCAPE '\\' OR filename LIKE @like ESCAPE '\\'
         OR author LIKE @like ESCAPE '\\' OR folder LIKE @like ESCAPE '\\'
         OR folder_path LIKE @like ESCAPE '\\'
      LIMIT 250`)
  };

  let totalDocs = 0;
  const countDocs = db.prepare('SELECT COUNT(*) AS n FROM sx_doc');

  function refreshCounts() {
    totalDocs = Number(countDocs.get().n) || 0;
  }

  /** Documents that contain any of the negative terms, excluded from results. */
  function negativeMatches(terms) {
    if (!terms.length) return new Set();
    const expr = terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' OR ');
    try {
      const rows = db.prepare(`
        SELECT DISTINCT c.doc_id AS doc_id FROM sx_chunk_fts f
        JOIN sx_chunk c ON c.id = f.rowid
        WHERE sx_chunk_fts MATCH ? LIMIT 2000`).all(expr);
      return new Set(rows.map((r) => r.doc_id));
    } catch (_) {
      return new Set();
    }
  }

  function loadDocs(ids) {
    const out = [];
    const CHUNK = 400;
    const list = [...ids];
    for (let i = 0; i < list.length; i += CHUNK) {
      const slice = list.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      const rows = db.prepare(`SELECT * FROM sx_doc WHERE id IN (${placeholders})`).all(...slice);
      for (const row of rows) {
        let extra = {};
        try { extra = row.extra ? JSON.parse(row.extra) : {}; } catch (_) { extra = {}; }
        out.push({ ...row, extra });
      }
    }
    return out;
  }

  /**
   * Run the query.
   *
   * @param {string} rawQuery
   * @param {object} filters
   * @param {object} options
   * @param {number} [options.limit=60]
   * @param {'relevance'|'date'|'title'} [options.sort='relevance']
   * @param {AbortSignal} [options.signal]
   * @param {string[]} [options.scopeDocs]  restrict to these doc ids (search within results)
   */
  function search(rawQuery, filters = {}, options = {}) {
    const started = process.hrtime.bigint();
    const limit = Math.max(1, Math.min(Number(options.limit) || 60, 500));
    const sort = options.sort || 'relevance';
    const plan = parseQuery(rawQuery, {});
    const compiled = compile(plan);
    // Settings can change at runtime (the diagnostics panel exposes them), so the
    // per-call weights win over whatever the engine was built with.
    const activeWeights = options.weights ? { ...weights, ...options.weights } : weights;
    const usedFilters = { ...plan.filters, ...(filters || {}) };

    refreshCounts();

    const docRanks = new Map();     // id → best doc bm25 raw
    const metaHits = new Set();      // ids matched only through title/folder/etc.
    const chunkRanks = new Map();   // id → { rank, page, text, kind }
    const rescued = [];
    let ftsExpr = compiled.strict;
    let pass = 'strict';
    let semanticOnly = false;
    let addedByRescue = 0;

    /** Candidate count, used to decide whether a rescue is still worth running. */
    const seen = () => new Set([...docRanks.keys(), ...chunkRanks.keys()]).size;

    const runDocPass = (expr, cap = MAX_CANDIDATES) => {
      if (!expr) return 0;
      let rows = [];
      try {
        rows = stmt.docFts.all(expr, cap);
      } catch (err) {
        log(`[search] doc MATCH rejected (${err.message}) for ${expr}`);
        return 0;
      }
      for (const row of rows) {
        const previous = docRanks.get(row.rid);
        if (previous == null || row.rank < previous) docRanks.set(row.rid, row.rank);
      }
      return rows.length;
    };

    const runChunkPass = (expr, cap = MAX_CHUNK_HITS) => {
      if (!expr || options.includeContent === false) return 0;
      let rows = [];
      try {
        rows = stmt.chunkFts.all(expr, cap);
      } catch (err) {
        log(`[search] chunk MATCH rejected (${err.message}) for ${expr}`);
        return 0;
      }
      for (const row of rows) {
        const doc = stmt.docByDocId.get(row.doc_id);
        if (!doc) continue;
        const previous = chunkRanks.get(doc.id);
        if (!previous || row.rank < previous.rank) {
          chunkRanks.set(doc.id, { rank: row.rank, page: row.page, text: row.text, kind: row.kind });
        }
      }
      return rows.length;
    };

    if (compiled.hasUnits) {
      runDocPass(compiled.strict);
      runChunkPass(compiled.strict);

      // A folder, an author or a filename the reader typed: FTS cannot see the
      // folder column, so these candidates come from a bounded LIKE pass.
      try {
        const needle = `%${String(rawQuery || '').trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
        if (needle.length > 3) {
          for (const row of stmt.metadataLike.all({ like: needle })) metaHits.add(row.id);
        }
        for (const token of plan.terms) {
          if (token.text.length < 3) continue;
          const like = `%${token.text.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
          for (const row of stmt.metadataLike.all({ like })) metaHits.add(row.id);
        }
      } catch (err) {
        log(`[search] metadata LIKE rejected (${err.message})`);
      }

      // How thin the strict pass may get before it is widened. A small library
      // answering a typed word with one exact hit is right; a large library that
      // answers with one hit out of fifty thousand has probably mis-heard.
      const rescueFloor = totalDocs >= 200 ? 3 : 0;
      const mayRescue = !plan.hasBoolean && seen() <= rescueFloor;

      // Rescues only run for natural-language queries. Once a reader writes
      // AND / OR / NOT they have said exactly what they want, and widening their
      // query behind their back is how a boolean search stops being boolean.
      // Rescue 1: a typo made the term imaginary to the index.
      if (mayRescue && seen() < MIN_RESULTS_BEFORE_RESCUE) {
        const tokens = plan.terms.map((t) => t.stem).filter(Boolean);
        const expansions = expandQueryTerms(db, tokens, { maxPerTerm: 3 }).slice(0, 12);
        if (expansions.length) {
          const before = seen();
          for (const expansion of expansions) {
            rescued.push({ from: expansion.from, to: expansion.term, via: 'fuzzy', weight: 0.85 });
          }
          const fuzzyExpr = expansions.map((e) => `"${e.term.replace(/"/g, '""')}"*`).join(' ');
          ftsExpr = fuzzyExpr;
          runDocPass(fuzzyExpr, 200);
          runChunkPass(fuzzyExpr, 200);
          if (seen() > before) { pass = 'fuzzy'; addedByRescue += seen() - before; }
        }
      }

      // Rescue 2: the reader's words are not the library's words.
      if (mayRescue && seen() < MIN_RESULTS_BEFORE_RESCUE) {
        const tokens = plan.terms.map((t) => t.stem).filter(Boolean);
        const concepts = expandConcepts(tokens);
        // Strongest first, and only the head of the list: a rescue that drags in
        // forty brothers of the word is a different query, not a wider one.
        // Only words this library actually contains can widen a query. Without
        // this, a ring's strongest members ("nebula", "quasar") outrank the
        // linked ones ("eyepiece", "aperture") and the rescue retrieves nothing
        // while reporting a hit — the worst of both.
        const inVocabulary = (term) => {
          try {
            return Boolean(stmt.termDf.get(term));
          } catch (_) {
            return false;
          }
        };
        const expanded = [...concepts.entries()]
          .filter(([term]) => !tokens.includes(term) && inVocabulary(term))
          .sort((a, b) => b[1].weight - a[1].weight)
          .slice(0, 8)
          .map(([term]) => term);
        if (expanded.length) {
          const before = seen();
          for (const term of expanded) {
            rescued.push({ to: term, via: 'concept', weight: concepts.get(term).weight });
          }
          const conceptExpr = expanded.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' OR ');
          runDocPass(conceptExpr, 300);
          runChunkPass(conceptExpr, 300);
          if (seen() > before) {
            pass = pass === 'fuzzy' ? 'fuzzy+concept' : 'concept';
            semanticOnly = true;
            addedByRescue += seen() - before;
          }
        }
      }

      // Rescue 3: relaxed OR over the original terms.
      if (mayRescue && compiled.relaxed && seen() < MIN_RESULTS_BEFORE_RESCUE) {
        runDocPass(compiled.relaxed, 300);
        runChunkPass(compiled.relaxed, 300);
        if (pass === 'strict') pass = 'relaxed';
      }
    }

    const negatives = negativeMatches(negationTerms(plan));
    const scope = options.scopeDocs ? new Set(options.scopeDocs.map(String)) : null;

    // Candidate universe.
    const candidateIds = new Set([...docRanks.keys(), ...chunkRanks.keys(), ...metaHits]);
    if (!compiled.hasUnits && !Object.keys(usedFilters).length) {
      // Empty query with no filters is a browse, not a search: return the most
      // recently indexed documents so the palette has something to show.
      const recent = db.prepare('SELECT id FROM sx_doc ORDER BY indexed_at DESC LIMIT ?').all(MAX_CANDIDATES);
      for (const row of recent) candidateIds.add(row.id);
    }

    // Scoring is linear in the candidate set, and everything past the few
    // hundred best lexical matches can never reach the visible page. Cut by
    // rank first, so the expensive per-document work stays bounded on a
    // 50,000-document library.
    const MAX_SCORED = 320;
    let ids = [...candidateIds];
    if (ids.length > MAX_SCORED) {
      ids = ids
        .map((id) => {
          const docRank = docRanks.has(id) ? docRanks.get(id) : 0;
          const chunkRank = chunkRanks.has(id) ? chunkRanks.get(id).rank : 0;
          return { id, weight: Math.min(docRank, chunkRank) };
        })
        .sort((a, b) => a.weight - b.weight)
        .slice(0, MAX_SCORED)
        .map((entry) => entry.id);
    }
    const docs = loadDocs(ids);

    /**
     * Normalise bm25 for the candidate set.
     *
     * bm25 is unbounded-negative and collapses to 0 when a term is in every
     * document in the corpus (IDF = 0). Dividing by that maximum would turn a
     * perfect match into a 0/0 and rank on luck, so the degenerate case is
     * handled explicitly: every document that matched the term gets a full 1 and
     * the remaining discrimination is left to the field signals, which is where
     * it belongs — a term in every document is not a discriminator.
     */
    const normalise = (ranks, key) => {
      let best = 0;
      let worst = 0;
      for (const [, value] of ranks) {
        const v = -((key === 'chunk' ? value.rank : value));
        if (v > best) best = v;
        if (v < worst) worst = v;
      }
      return (rawRank) => {
        const v = -rawRank;
        if (best <= 0) return 1;                 // ubiquitous term: matched = full credit
        if (best === worst) return 1;
        return Math.max(0, Math.min(1, v / best));
      };
    };
    const docNorm = normalise(docRanks, 'doc');
    const chunkNorm = normalise(chunkRanks, 'chunk');

    const queryTokens = [
      ...plan.terms.map((t) => t.stem),
      ...plan.phrases.flatMap((p) => tokenize(p.text))
    ].filter(Boolean);
    const queryVector = compiled.hasUnits
      ? buildQueryVector(db, queryTokens, { useConcepts: true, useCooccurrence: true })
      : new Map();

    // Terms that a rescue earned, kept apart from the typed terms so they can
    // score at a discount instead of counting as if the reader had typed them.
    const expandedTokens = [...new Set(rescued.map((r) => r.to).filter((t) => t && !queryTokens.includes(t)))];
    const expandedWeight = 0.6;

    /** Coverage of the typed terms, then of the rescued ones at a discount. */
    const blended = (tokenSet) => {
      const base = coverage(queryTokens, tokenSet);
      if (!expandedTokens.length) return base;
      const extra = coverage(expandedTokens, tokenSet);
      return Math.min(1, base + expandedWeight * extra * (1 - base));
    };
    const matchTokens = [...queryTokens, ...expandedTokens];

    const phraseTexts = plan.phrases.map((p) => fold(p.text));
    const results = [];

    for (const doc of docs) {
      if (options.signal && options.signal.aborted) break;
      if (!matchesFilters(doc, usedFilters)) continue;
      if (negatives.has(doc.doc_id) || negatives.has(String(doc.id))) continue;
      if (scope && !scope.has(doc.doc_id)) continue;

      const titleTokens = new Set(tokenize(doc.title || ''));
      const headingTokens = new Set(tokenize(doc.extra?.headings || ''));
      const metaTokens = new Set(tokenize([
        doc.author,
        doc.extra?.tags?.join(' '),
        doc.extra?.categories?.join(' '),
        doc.extra?.subject,
        doc.extra?.publisher,
        doc.extra?.abstract,
        doc.extra?.metaText
      ].filter(Boolean).join(' ')));
      const folderTokens = new Set(tokenize(`${doc.folder} ${doc.folder_path} ${doc.filename}`));

      const chunk = chunkRanks.get(doc.id);
      const bodyTokens = new Set(chunk ? tokenize(chunk.text) : []);

      const titleCov = blended(titleTokens);
      const phraseInTitle = phraseTexts.length && phraseTexts.some((p) => fold(doc.title || '').includes(p)) ? 1 : 0;
      const phraseInBody = phraseTexts.length && chunk && phraseTexts.some((p) => fold(chunk.text || '').includes(p)) ? 1 : 0;

      const signals = {
        title: titleCov >= 0.999 ? 1 : 0,
        titlePartial: titleCov >= 0.999 ? 0 : titleCov,
        filename: blended(new Set(tokenize(doc.filename || ''))),
        heading: blended(headingTokens),
        abstract: blended(new Set(tokenize(doc.extra?.abstract || ''))),
        meta: blended(metaTokens),
        folder: blended(folderTokens) * 0.8,
        body: docRanks.has(doc.id) ? docNorm(docRanks.get(doc.id)) : 0,
        passage: chunk ? chunkNorm(chunk.rank) : 0,
        phrase: Math.max(phraseInTitle, phraseInBody),
        proximity: chunk ? proximityScore(tokenize(chunk.text || ''), matchTokens) : 0,
        semantic: queryVector.size ? similarity(queryVector, doc.extra?.vec || []) : 0,
        recency: recencyScore(doc.modified_at || doc.extra?.createdAt),
        usage: usageScore({
          opened: doc.extra?.openCount || 0,
          favorite: Boolean(doc.extra?.favorite),
          progress: doc.extra?.lastPage || 0
        })
      };

      // With no lexical evidence at all (browse, or a pure concept hit) the
      // document still needs a floor so it can be ordered sensibly.
      const hasEvidence = docRanks.has(doc.id) || chunk || Object.values(signals).some((v) => v > 0);
      if (!hasEvidence && !scope) continue;

      const fused = fuse({ signals }, activeWeights);
      const matchedTerms = [...new Set([
        ...queryTokens.filter((t) => titleTokens.has(t) || headingTokens.has(t) || metaTokens.has(t) || bodyTokens.has(t)),
        ...expandedTokens.filter((t) => titleTokens.has(t) || bodyTokens.has(t) || headingTokens.has(t))
      ])].slice(0, 12);

      // Snippets and highlights are the expensive part of a result, and a reader
      // only ever sees one page of them. The source text travels with the
      // candidate and is turned into markup after the sort, for the page only.
      const sourceText = chunk ? chunk.text : (doc.extra?.abstract || doc.title || '');

      results.push({
        docId: doc.doc_id,
        id: doc.book_id == null ? null : Number(doc.book_id),
        kind: doc.kind,
        title: doc.title || doc.filename || '(untitled)',
        author: doc.author || '',
        filename: doc.filename || '',
        folder: doc.folder || '',
        folderPath: doc.folder_path || '',
        format: doc.format || '',
        availability: doc.availability || 'local',
        pages: doc.pages || 0,
        page: chunk && chunk.page != null ? Number(chunk.page) : null,
        chunkKind: chunk ? chunk.kind : null,
        snippet: '',
        snippetHtml: '',
        matchedTerms,
        concepts: [],
        _sourceText: sourceText,
        _metaText: `${doc.title} ${doc.extra?.tags?.join(' ') || ''} ${doc.extra?.abstract || ''}`,
        modifiedAt: doc.modified_at || doc.extra?.createdAt || null,
        indexedAt: doc.indexed_at,
        score: fused.score,
        relevance: indicator(fused.score),
        breakdown: fused.breakdown,
        thumbRef: doc.extra?.coverPath || (doc.book_id ? `book:${doc.book_id}` : null)
      });
    }

    // ---- ordering ---------------------------------------------------------
    if (sort === 'date') {
      results.sort((a, b) => Date.parse(b.modifiedAt || 0) - Date.parse(a.modifiedAt || 0) || b.score - a.score);
    } else if (sort === 'title') {
      results.sort((a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' }));
    } else {
      results.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title)));
    }

    const total = results.length;
    const page = results.slice(0, limit);

    // Enrich the page: one snippet, one highlight pass, one concept lookup per
    // visible row instead of per candidate.
    const markTerms = [
      ...plan.terms.map((t) => t.text),
      ...queryTokens,
      ...expandedTokens,
      ...phraseTexts
    ];
    for (const row of page) {
      const source = row._sourceText || '';
      row.snippet = excerpt(source, markTerms);
      row.snippetHtml = highlight(row.snippet, markTerms);
      row.concepts = conceptsOf(row._metaText || '').slice(0, 4);
      delete row._sourceText;
      delete row._metaText;
    }
    const tookMs = Number(process.hrtime.bigint() - started) / 1e6;

    return {
      query: rawQuery,
      parsed: {
        terms: plan.terms.map((t) => t.text),
        phrases: plan.phrases.map((p) => p.text),
        negations: plan.negations,
        filters: usedFilters,
        described: describe(plan),
        boolean: plan.hasBoolean
      },
      pass,
      semanticOnly,
      rescued: rescued.slice(0, 12),
      rescuedHits: addedByRescue,
      filters: usedFilters,
      total,
      tookMs: Number(tookMs.toFixed(2)),
      results: page,
      facets: facetsOf(results, usedFilters)
    };
  }

  /** Facet counts over the *unfiltered* candidate set are recomputed by the
   *  caller when the palette asks for them; here we summarise what was returned
   *  so the chips can show live counts. */
  function facetsOf(results, filters) {
    const count = (key, value) => results.filter((r) => String(r[key] || '').toLowerCase() === String(value).toLowerCase()).length;
    const formats = {};
    const folders = {};
    const kinds = {};
    for (const result of results) {
      if (result.format) formats[result.format] = (formats[result.format] || 0) + 1;
      if (result.folder) folders[result.folder] = (folders[result.folder] || 0) + 1;
      kinds[result.kind] = (kinds[result.kind] || 0) + 1;
    }
    return {
      formats,
      folders,
      kinds,
      active: filters || {},
      count
    };
  }

  /**
   * Instant suggestions: title prefixes, index vocabulary, and remembered
   * searches. Deliberately cheap — this runs on every keystroke.
   */
  function suggest(prefix, { limit = 8 } = {}) {
    const text = String(prefix || '').trim();
    if (text.length < 2) {
      return { titles: [], terms: [], history: [] };
    }
    const like = `%${text.replace(/[%_]/g, (m) => `\\${m}`)}%`;
    let titles = [];
    try {
      titles = stmt.titles.all(like, limit);
    } catch (_) {
      titles = [];
    }
    const folded = fold(text);
    let terms = [];
    try {
      terms = db
        .prepare('SELECT term, df FROM sx_term WHERE term >= ? AND term < ? AND df > 0 ORDER BY df DESC LIMIT ?')
        .all(folded, `${folded}\uFFFF`, limit);
    } catch (_) {
      terms = [];
    }
    let history = [];
    try {
      history = db.prepare('SELECT query FROM sx_history WHERE lower(query) LIKE ? GROUP BY lower(query) ORDER BY MAX(at) DESC LIMIT ?')
        .all(`%${text.toLowerCase()}%`, 4);
    } catch (_) {
      history = [];
    }
    return {
      titles: titles.map((t) => ({ docId: t.doc_id, title: t.title })),
      terms: terms.map((t) => ({ term: t.term, df: t.df })),
      history: history.map((h) => h.query)
    };
  }

  /** Concept rings shared by a set of results — the "same subject" strip. */
  function related(docIds, { limit = 6 } = {}) {
    const ids = (docIds || []).map(String).slice(0, 20);
    if (!ids.length) return [];
    const counts = new Map();
    for (const docId of ids) {
      const row = stmt.docByDocId.get(docId);
      if (!row) continue;
      let extra = {};
      try { extra = row.extra ? JSON.parse(row.extra) : {}; } catch (_) { extra = {}; }
      for (const concept of conceptsOf(`${row.title} ${extra.abstract || ''} ${(extra.tags || []).join(' ')}`)) {
        counts.set(concept, (counts.get(concept) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .filter(([, n]) => n >= Math.max(2, Math.ceil(ids.length / 3)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([concept, n]) => ({ concept, count: n }));
  }

  return { search, suggest, related, highlight, excerpt, matchesFilters, refreshCounts, get totalDocs() { return totalDocs; } };
}

module.exports = { createSearchEngine, highlight, excerpt, matchesFilters, DOC_FIELD_WEIGHTS };
