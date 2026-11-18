/* ============================================================================
   Document comparison core — the pure half of the comparison panel.

   Everything here works on *extracted text*: an array of page strings produced
   by pdf.js. That boundary is the reason the output wording is careful. A PDF
   can carry text in any order, or none at all (a scan), so this module never
   says "the documents differ visually" and never claims a semantic change. It
   reports what the extraction supports: page counts, metadata, shared phrases,
   and paragraphs that are present on one side and not the other.

   Every report that could be read as a revision claim carries the caveat that
   produced it, in `report.caveats`, so a surface cannot accidentally drop it.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CompareCore = api;
})(typeof window !== 'undefined' ? window : null, () => {
  'use strict';

  const MAX_PHRASES = 40;
  const MAX_PAGES_SCANNED = 400;
  const MAX_CHARS = 2_000_000;
  const MIN_PHRASE_WORDS = 5;
  const MAX_PHRASE_WORDS = 9;
  const PARAGRAPH_MATCH = 0.55;

  const STOPWORDS = new Set(
    (
      'a an the and or but if then than that this these those of in on at to for from by with without into onto over under ' +
      'is are was were be been being it its as not no nor so such we our you your they their he she his her i me my ' +
      'can could may might must shall should will would do does did done have has had here there which who whom whose ' +
      'about above after again against all also am any because before below between both each few further how more most ' +
      'other some only own same too very s t just don now'
    ).split(/\s+/)
  );

  function isNum(n) {
    return typeof n === 'number' && Number.isFinite(n);
  }

  function clean(value) {
    if (value == null) return '';
    return String(value).replace(/\s+/g, ' ').trim();
  }

  /** Lowercase, strip punctuation and diacritics, collapse whitespace. */
  function normalize(text) {
    return clean(text)
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function words(text) {
    const n = normalize(text);
    return n ? n.split(' ') : [];
  }

  function contentWords(text) {
    return words(text).filter((w) => w.length > 2 && !STOPWORDS.has(w));
  }

  /** Jaccard overlap of content words: cheap, explainable, no model involved. */
  function similarity(a, b) {
    const A = new Set(contentWords(a));
    const B = new Set(contentWords(b));
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const w of A) if (B.has(w)) inter++;
    return inter / (A.size + B.size - inter);
  }

  // ------------------------------- metadata --------------------------------

  /**
   * Field-by-field metadata comparison. `status` is one of
   * `same` | `differs` | `missing-left` | `missing-right` | `missing-both`.
   */
  function metadataRows(a, b) {
    const A = a || {};
    const B = b || {};
    const fields = [
      { key: 'title', label: 'Title' },
      { key: 'author', label: 'Author' },
      { key: 'format', label: 'Format' },
      { key: 'pageCount', label: 'Page count' },
      { key: 'sizeBytes', label: 'File size' },
      { key: 'publishedAt', label: 'Published' },
      { key: 'publisher', label: 'Publisher' }
    ];

    return fields.map((f) => {
      const va = A[f.key];
      const vb = B[f.key];
      const sa = clean(va);
      const sb = clean(vb);
      let status;
      if (!sa && !sb) status = 'missing-both';
      else if (!sa) status = 'missing-left';
      else if (!sb) status = 'missing-right';
      else if (String(va).trim().toLowerCase() === String(vb).trim().toLowerCase()) status = 'same';
      else status = 'differs';
      return { key: f.key, label: f.label, left: sa || '—', right: sb || '—', status };
    });
  }

  /** What one document says about itself, phrased without guessing. */
  function describeMetadata(book) {
    const b = book || {};
    return {
      title: clean(b.title) || 'Untitled',
      author: clean(b.author) || '',
      format: clean(b.format) || 'pdf',
      pageCount: isNum(Number(b.pageCount)) ? Number(b.pageCount) : null,
      sizeBytes: isNum(Number(b.sizeBytes)) ? Number(b.sizeBytes) : null,
      publishedAt: clean(b.publishedAt) || '',
      publisher: clean(b.publisher) || ''
    };
  }

  // -------------------------------- pages ----------------------------------

  /** Turn `[{page,text}]` or a plain string array into a normalized page list. */
  function normalizePages(pages) {
    if (!Array.isArray(pages)) return [];
    const out = [];
    let budget = MAX_CHARS;
    for (let i = 0; i < pages.length && out.length < MAX_PAGES_SCANNED; i++) {
      const raw = typeof pages[i] === 'string' ? pages[i] : pages[i] && pages[i].text;
      const text = clean(raw);
      if (!text) {
        out.push({ page: i + 1, text: '', norm: '' });
        continue;
      }
      budget -= text.length;
      if (budget <= 0) break;
      out.push({ page: i + 1, text, norm: normalize(text) });
    }
    return out;
  }

  function totalChars(pages) {
    return pages.reduce((n, p) => n + (p.text ? p.text.length : 0), 0);
  }

  function hasExtractableText(pages) {
    return totalChars(pages) > 20;
  }

  // ------------------------------- searching -------------------------------

  /**
   * Search one document's page texts. Matches are returned per page with the
   * offsets in the *normalized* string plus a readable snippet, which is what
   * the highlight layer needs.
   */
  function searchPages(pages, query, opts = {}) {
    const list = normalizePages(pages);
    const q = normalize(query);
    const limit = Math.max(1, Math.min(500, opts.limit || 200));
    const results = [];
    if (!q) return results;
    const needleParts = q.split(' ').filter(Boolean);
    if (!needleParts.length) return results;

    for (const p of list) {
      if (!p.norm) continue;
      const hits = [];
      let from = 0;
      while (hits.length < limit) {
        const at = p.norm.indexOf(q, from);
        if (at < 0) break;
        hits.push({ start: at, length: q.length });
        from = at + Math.max(1, q.length);
      }
      if (!hits.length) continue;
      const first = hits[0].start;
      const snippet = snippetAround(p.norm, first, q.length);
      results.push({ page: p.page, count: hits.length, hits, snippet });
      if (results.length >= limit) break;
    }
    return results;
  }

  function snippetAround(text, start, length, pad = 70) {
    const from = Math.max(0, start - pad);
    const to = Math.min(text.length, start + length + pad);
    const lead = from > 0 ? '…' : '';
    const tail = to < text.length ? '…' : '';
    return lead + text.slice(from, to).replace(/\s+/g, ' ').trim() + tail;
  }

  /** Search every open document at once, keeping the document identity attached. */
  function crossSearch(docs, query, opts = {}) {
    const out = [];
    for (const doc of docs || []) {
      if (!doc || !doc.id) continue;
      const results = searchPages(doc.pages, query, opts);
      for (const r of results) {
        out.push({
          docId: doc.id,
          docTitle: doc.title || 'Untitled',
          page: r.page,
          count: r.count,
          snippet: r.snippet
        });
      }
    }
    return out;
  }

  // ----------------------------- matching phrases --------------------------

  /**
   * Phrases that appear verbatim in both documents.
   *
   * Built from word shingles at several widths, longest first, so a shared
   * sentence is reported as one match instead of eight overlapping fragments.
   * Pages are compared as separate units, which means a phrase that wraps a
   * page break is not reported — a false negative rather than a false claim.
   */
  function matchingPhrases(pagesA, pagesB, opts = {}) {
    const A = normalizePages(pagesA);
    const B = normalizePages(pagesB);
    const minWords = Math.max(3, opts.minWords || MIN_PHRASE_WORDS);
    const maxWords = Math.max(minWords, opts.maxWords || MAX_PHRASE_WORDS);
    const limit = Math.max(1, opts.limit || MAX_PHRASES);
    if (!A.length || !B.length) return [];

    // Index B once per width. A shingle is only a candidate if it lands inside
    // a single page of both documents.
    const index = new Map();
    for (let n = minWords; n <= maxWords; n++) {
      const byShingle = new Map();
      for (const p of B) {
        const w = p.norm.split(' ');
        for (let i = 0; i + n <= w.length; i++) {
          const key = w.slice(i, i + n).join(' ');
          if (!key || byShingle.has(key)) continue;
          byShingle.set(key, p.page);
        }
      }
      index.set(n, byShingle);
    }

    const found = [];
    const claimed = new Map(); // "page:text" -> true
    for (let n = maxWords; n >= minWords && found.length < limit; n--) {
      const byShingle = index.get(n);
      if (!byShingle || !byShingle.size) continue;
      for (const p of A) {
        if (found.length >= limit) break;
        const w = p.norm.split(' ');
        for (let i = 0; i + n <= w.length; i++) {
          const key = w.slice(i, i + n).join(' ');
          const bPage = byShingle.get(key);
          if (!bPage) continue;
          // Skip anything wholly inside an already-claimed longer match.
          if (found.some((f) => f.text.includes(key) || key.includes(f.text))) continue;
          const tag = `${p.page}:${key}`;
          if (claimed.has(tag)) continue;
          claimed.set(tag, true);
          found.push({
            text: trimStopwordEdges(key),
            words: n,
            aPage: p.page,
            bPage,
            chars: key.length
          });
          if (found.length >= limit) break;
        }
      }
    }

    return found.sort((x, y) => y.words - x.words || x.aPage - y.aPage);

    /** A shingle can begin or end on a stopword; the quote should not. */
    function trimStopwordEdges(key) {
      const w = key.split(' ');
      while (w.length > 2 && STOPWORDS.has(w[0])) w.shift();
      while (w.length > 2 && STOPWORDS.has(w[w.length - 1])) w.pop();
      return w.join(' ');
    }
  }

  // --------------------------- paragraph changes ---------------------------

  function paragraphsOf(pageText) {
    const text = String(pageText || '');
    if (!text) return [];
    // Blank-line separated when the extraction preserved breaks; otherwise
    // sentence groups of a few lines, which is the smallest unit the text layer
    // can be trusted to keep together.
    const blocks = text
      .split(/\n\s*\n+/)
      .map((b) => clean(b))
      .filter((b) => b.length > 0);
    if (blocks.length > 1) return blocks;
    const sentences = clean(text).split(/(?<=[.!?])\s+(?=[A-Z0-9“"'(])/);
    const out = [];
    let buf = '';
    for (const s of sentences) {
      buf = buf ? buf + ' ' + s : s;
      if (buf.length >= 240) {
        out.push(buf);
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out.length ? out : [clean(text)];
  }

  /**
   * Paragraphs present on one side but not the other, by content-word overlap.
   *
   * This is a *presence* comparison over extracted text, not a diff of the
   * rendered page: a paragraph that was merely reflowed may be reported as
   * changed, and a paragraph inside a scanned image is invisible to it. The
   * caller must show `caveat`.
   */
  function changedParagraphs(pagesA, pagesB, opts = {}) {
    const threshold = isNum(opts.threshold) ? opts.threshold : PARAGRAPH_MATCH;
    const limit = Math.max(1, opts.limit || 24);
    const limitPerDoc = Math.max(1, opts.perDoc || 400);

    const collect = (pages) => {
      const out = [];
      for (const p of normalizePages(pages)) {
        for (const para of paragraphsOf(p.text)) {
          const norm = normalize(para);
          if (norm.split(' ').length < 4) continue;
          out.push({ page: p.page, text: para, norm, bag: contentWords(norm) });
          if (out.length >= limitPerDoc) break;
        }
        if (out.length >= limitPerDoc) break;
      }
      return out;
    };

    const A = collect(pagesA);
    const B = collect(pagesB);
    if (!A.length && !B.length) {
      return { onlyLeft: [], onlyRight: [], comparedLeft: 0, comparedRight: 0, caveats: ['no-extractable-text'] };
    }

    // An inverted index over content words turns "does this paragraph appear
    // over there" into a handful of candidate comparisons, so two 400-paragraph
    // documents do not cost 160,000 set intersections.
    const indexOf = (paras) => {
      const idx = new Map();
      paras.forEach((p, i) => {
        for (const w of new Set(p.bag)) {
          if (!idx.has(w)) idx.set(w, []);
          idx.get(w).push(i);
        }
      });
      return idx;
    };

    const bestMatch = (para, paras, idx) => {
      const tally = new Map();
      for (const w of new Set(para.bag)) {
        for (const i of idx.get(w) || []) tally.set(i, (tally.get(i) || 0) + 1);
      }
      let best = 0;
      for (const [i] of tally) {
        const score = similarity(para.norm, paras[i].norm);
        if (score > best) best = score;
      }
      return best;
    };

    const indexA = indexOf(A);
    const indexB = indexOf(B);

    const onlyLeft = [];
    for (const para of A) {
      if (onlyLeft.length >= limit) break;
      const score = bestMatch(para, B, indexB);
      if (score < threshold) onlyLeft.push({ page: para.page, text: para.text, score });
    }

    const onlyRight = [];
    for (const para of B) {
      if (onlyRight.length >= limit) break;
      const score = bestMatch(para, A, indexA);
      if (score < threshold) onlyRight.push({ page: para.page, text: para.text, score });
    }

    const caveats = [];
    if (!hasExtractableText(pagesA) || !hasExtractableText(pagesB)) caveats.push('no-extractable-text');
    if (onlyLeft.length || onlyRight.length) caveats.push('extraction-dependent');

    return { onlyLeft, onlyRight, comparedLeft: A.length, comparedRight: B.length, caveats };
  }

  // --------------------------- selected text -------------------------------

  /** Compare two selected passages the way the panel is allowed to. */
  function compareSelections(leftText, rightText) {
    const L = clean(leftText);
    const R = clean(rightText);
    const lw = words(L);
    const rw = words(R);
    const counts = new Map();
    for (const w of contentWords(R)) counts.set(w, (counts.get(w) || 0) + 1);
    const shared = [];
    const leftOnlyWords = [];
    for (const w of contentWords(L)) {
      if (counts.get(w)) shared.push(w);
      else leftOnlyWords.push(w);
    }
    const rightOnlyWords = contentWords(R).filter((w) => !contentWords(L).includes(w));
    return {
      leftWords: lw.length,
      rightWords: rw.length,
      similarity: similarity(L, R),
      shared: [...new Set(shared)].slice(0, 24),
      leftOnly: [...new Set(leftOnlyWords)].slice(0, 24),
      rightOnly: [...new Set(rightOnlyWords)].slice(0, 24),
      identical: L.length > 0 && L === R
    };
  }

  // ------------------------------ full report ------------------------------

  /**
   * The comparison panel's whole answer. Every claim is either a fact from the
   * file (page count, metadata, extractable text) or a phrase that was actually
   * found in both page strings.
   */
  function compareDocuments(left, right, opts = {}) {
    const a = left || {};
    const b = right || {};
    const pagesA = normalizePages(a.pages || []);
    const pagesB = normalizePages(b.pages || []);
    const meta = metadataRows(describeMetadata(a.book), describeMetadata(b.book));
    const caveats = [];

    if (!hasExtractableText(pagesA) || !hasExtractableText(pagesB)) {
      caveats.push('no-extractable-text');
    }

    const phrases = opts.phrases === false ? [] : matchingPhrases(pagesA, pagesB, opts);
    const changes = opts.changes === false ? null : changedParagraphs(pagesA, pagesB, opts);

    for (const c of (changes && changes.caveats) || []) {
      if (!caveats.includes(c)) caveats.push(c);
    }

    return {
      generatedAt: Date.now(),
      left: describeMetadata(a.book),
      right: describeMetadata(b.book),
      meta,
      pageCount: {
        left: pagesA.length || (a.book && a.book.pageCount) || 0,
        right: pagesB.length || (b.book && b.book.pageCount) || 0,
        same: (pagesA.length || 0) === (pagesB.length || 0)
      },
      extractable: {
        left: totalChars(pagesA),
        right: totalChars(pagesB)
      },
      phrases,
      changes,
      caveats
    };
  }

  /** Human wording for each caveat, so every surface says the same thing. */
  const CAVEAT_TEXT = {
    'no-extractable-text':
      'One of these documents has no extractable text on the pages read (it may be a scanned image). Text comparison, phrase matching and change detection are unavailable for it.',
    'extraction-dependent':
      'Differences are computed from extracted text, not from the rendered page. Reflowed paragraphs can appear changed, and text inside images is not read.'
  };

  return {
    MAX_PHRASES,
    MIN_PHRASE_WORDS,
    normalize,
    words,
    contentWords,
    similarity,
    metadataRows,
    describeMetadata,
    normalizePages,
    totalChars,
    hasExtractableText,
    searchPages,
    crossSearch,
    snippetAround,
    matchingPhrases,
    paragraphsOf,
    changedParagraphs,
    compareSelections,
    compareDocuments,
    CAVEAT_TEXT
  };
});
