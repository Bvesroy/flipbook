/* ============================================================================
   Document relationship engine.

   Produces *explainable* relationships between documents already in the
   library. Three signals, each recorded separately in `evidence` so the panel
   can show why two documents are considered related instead of asserting it:

     authors    normalised author names shared by both documents
     keywords   content terms that appear in both, with the term and its count
     citation   one document naming the other (title, arXiv id or DOI) on a page

   Nothing is inferred beyond what the library actually contains. There is no
   model call here and no invented relationship: a document with no shared
   author, no shared content term and no citation simply gets no suggestion, and
   the panel says "no relationships found" rather than filling the space.

   The engine is deliberately conservative about confidence: a single shared
   word is not a relationship, so keyword similarity requires at least four
   shared content terms before it contributes.
   ========================================================================== */

const STOPWORDS = new Set(`the and for with that this from are was were will would can could should has have had not but its their they them there these those which who whom whose what when where why how all any both each few more most other some such only own same than too very just about into over after before between during through under above below out off up down on in of to by at as is be been being do does did doing or if then else while because both also may might must shall should a an it he she we you i his her our your one two three first second new using use used based paper study results result method methods approach data model analysis show shown found findings table figure section chapter page pages vol no pp ie eg et al`.split(/\s+/));

const AUTHOR_SPLIT = /\s*(?:;|,|\band\b|&)\s*/i;
const MIN_KEYWORD_OVERLAP = 4;

function normalizeText(text) {
  return String(text == null ? '' : text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizeSpace(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function authorList(value) {
  return String(value || '')
    .split(AUTHOR_SPLIT)
    .map((name) => normalizeSpace(name).toLowerCase())
    .filter((name) => name.length >= 3 && !/^\d+$/.test(name));
}

/** Content terms of a document: metadata plus a bounded sample of indexed text. */
function keywordProfile({ title = '', description = '', subject = '', category = '', tags = [], pages = [] }) {
  const weights = new Map();
  const add = (text, weight) => {
    const tokens = normalizeText(text).match(/[a-z][a-z0-9-]{3,}/g) || [];
    for (const token of tokens) {
      if (STOPWORDS.has(token)) continue;
      if (/^\d+$/.test(token)) continue;
      weights.set(token, (weights.get(token) || 0) + weight);
    }
  };
  add(title, 3);
  add(subject, 2);
  add(description, 1);
  add(category, 1);
  add(tags.join(' '), 2);
  // Body text contributes once per page at most, so a single repetitive page
  // cannot dominate a book's profile.
  for (const page of pages) {
    const seen = new Set();
    const tokens = normalizeText(page.text).match(/[a-z][a-z0-9-]{3,}/g) || [];
    for (const token of tokens) {
      if (STOPWORDS.has(token) || seen.has(token)) continue;
      seen.add(token);
      weights.set(token, (weights.get(token) || 0) + 0.35);
    }
  }
  return weights;
}

function cosineLike(a, b) {
  const shared = [];
  let dot = 0;
  for (const [term, weight] of a) {
    if (!b.has(term)) continue;
    dot += weight * b.get(term);
    shared.push({ term, a: weight, b: b.get(term) });
  }
  let na = 0;
  let nb = 0;
  for (const w of a.values()) na += w * w;
  for (const w of b.values()) nb += w * w;
  if (!na || !nb) return { score: 0, shared };
  shared.sort((x, y) => (y.a + y.b) - (x.a + x.b));
  return { score: dot / (Math.sqrt(na) * Math.sqrt(nb)), shared };
}

function createRelationshipEngine({ db, maxSamplePages = 10 } = {}) {
  if (!db) throw new Error('createRelationshipEngine needs a database handle');

  const profileCache = new Map();

  function bookRow(id) {
    return db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  }

  function tagsFor(bookId) {
    return db.prepare(`SELECT t.name FROM tags t JOIN book_tags bt ON bt.tag_id = t.id WHERE bt.book_id = ?`)
      .all(bookId)
      .map((r) => r.name);
  }

  function samplePages(bookId) {
    // First pages carry the abstract/introduction; the page cap stops a
    // 900-page scan from being read in full to compute a similarity score.
    return db.prepare('SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT ?')
      .all(bookId, 40)
      .slice(0, Math.max(1, maxSamplePages));
  }

  function profileFor(bookId) {
    const key = Number(bookId);
    if (profileCache.has(key)) return profileCache.get(key);
    const book = bookRow(key);
    if (!book) return null;
    const tags = tagsFor(key);
    const pages = samplePages(key);
    const profile = {
      book,
      tags,
      authors: authorList(book.author),
      keywords: keywordProfile({
        title: book.title,
        description: book.description,
        subject: book.subject,
        category: [book.category, book.subcategory, book.sub_subcategory].filter(Boolean).join(' '),
        tags,
        pages
      }),
      pages
    };
    profileCache.set(key, profile);
    return profile;
  }

  function invalidate(bookId = null) {
    if (bookId == null) profileCache.clear();
    else profileCache.delete(Number(bookId));
  }

  function candidates(bookId, { limit = 400 } = {}) {
    return db.prepare('SELECT id FROM books WHERE id != ? ORDER BY last_opened_at DESC NULLS LAST LIMIT ?')
      .all(Number(bookId), limit)
      .map((r) => r.id);
  }

  /** Page where `needle` appears in another book, or null. */
  function findPage(bookId, needle) {
    const q = normalizeSpace(needle).toLowerCase();
    if (q.length < 6) return null;
    const rows = db.prepare('SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT 60')
      .all(Number(bookId));
    for (const row of rows) {
      if (normalizeText(row.text).includes(normalizeText(q))) return Number(row.page);
    }
    return null;
  }

  function citationEvidence(fromBookId, toProfile) {
    const toBook = toProfile.book;
    const title = normalizeSpace(toBook.title || '');
    const evidence = [];
    if (title.length >= 8) {
      const page = findPage(fromBookId, title);
      if (page) evidence.push({ type: 'citation', value: toBook.title, page, targetBookId: toBook.id });
    }
    if (toBook.remote_id && String(toBook.remote_id).length >= 6) {
      const page = findPage(fromBookId, String(toBook.remote_id));
      if (page) evidence.push({ type: 'citation', value: String(toBook.remote_id), page, targetBookId: toBook.id });
    }
    return evidence;
  }

  /**
   * Score every other document against this one.
   * @returns {Array<{fromBookId,toBookId,kind,explanation,evidence,confidence}>}
   */
  function suggest(bookId, { limit = 6 } = {}) {
    const source = profileFor(bookId);
    if (!source) return [];
    const out = [];
    for (const otherId of candidates(bookId)) {
      const other = profileFor(otherId);
      if (!other) continue;
      const evidence = [];

      const sharedAuthors = source.authors.filter((a) => other.authors.includes(a));
      if (sharedAuthors.length) {
        evidence.push({ type: 'author', value: sharedAuthors.slice(0, 4) });
      }

      const { score, shared } = cosineLike(source.keywords, other.keywords);
      if (shared.length >= MIN_KEYWORD_OVERLAP) {
        evidence.push({
          type: 'keywords',
          value: shared.slice(0, 6).map((s) => s.term),
          detail: `${shared.length} shared content terms`
        });
      }

      const sharedTags = source.tags.filter((t) => other.tags.some((o) => normalizeText(o) === normalizeText(t)));
      if (sharedTags.length) evidence.push({ type: 'tag', value: sharedTags.slice(0, 4) });

      const citations = citationEvidence(Number(bookId), other);
      if (citations.length) evidence.push(...citations);

      if (!evidence.length) continue;

      // Only a keyword overlap with a real weight, or any explicit signal, makes
      // a relationship. Four shared words that are all rare in the whole
      // library is still weak, hence the multiplication by the cosine score.
      const keywordWeight = shared.length >= MIN_KEYWORD_OVERLAP ? score : 0;
      const confidence = Math.max(
        sharedAuthors.length ? 0.75 : 0,
        citations.length ? 0.9 : 0,
        keywordWeight,
        sharedTags.length ? 0.5 : 0
      );
      if (confidence < 0.18 && !citations.length) continue;

      const explanationParts = [];
      if (sharedAuthors.length) explanationParts.push(`shares ${sharedAuthors.length} author${sharedAuthors.length === 1 ? '' : 's'} (${sharedAuthors.slice(0, 3).join(', ')})`);
      if (shared.length >= MIN_KEYWORD_OVERLAP) explanationParts.push(`overlaps on ${shared.length} content terms (${shared.slice(0, 4).map((s) => s.term).join(', ')})`);
      if (sharedTags.length) explanationParts.push(`same tag${sharedTags.length === 1 ? '' : 's'}: ${sharedTags.slice(0, 3).join(', ')}`);
      if (citations.length) explanationParts.push(`is cited on page ${citations[0].page}`);

      out.push({
        fromBookId: Number(bookId),
        toBookId: Number(otherId),
        kind: citations.length ? 'cites' : 'related',
        explanation: `${other.book.title} ${explanationParts.join('; ')}.`,
        evidence,
        confidence: Number(Math.min(0.99, confidence).toFixed(2))
      });
    }
    out.sort((a, b) => b.confidence - a.confidence);
    return out.slice(0, Math.max(1, Math.min(Number(limit) || 6, 40)));
  }

  return { suggest, profileFor, invalidate, findPage };
}

module.exports = { createRelationshipEngine, keywordProfile, authorList, normalizeText, normalizeSpace, STOPWORDS };
