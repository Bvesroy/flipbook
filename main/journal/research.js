/* ============================================================================
   Journal Research Workspace backend.

   Owns citation & bibliography formatting, PDF/highlight passage linking,
   and querying the local SQLite library & Discovery tables for real sources.

   Invariant: never fabricate citations or metadata. Only store and format
   user-supplied metadata or records backed by the local library / Discovery DB.
   ========================================================================== */

'use strict';

const schema = require('./schema');

const CITATION_STYLES = Object.freeze(['apa', 'ieee', 'mla', 'bibtex', 'ris']);
const REFERENCE_TYPES = schema.REFERENCE_TYPES || Object.freeze(['article', 'book', 'paper', 'web', 'note']);

function safeParseJson(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function parseAuthorsInput(input) {
  if (Array.isArray(input)) {
    return input.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 50);
  }
  if (typeof input !== 'string') return [];
  const raw = input.trim();
  if (!raw) return [];
  if (raw.includes(';') || raw.includes('\n')) {
    return raw.split(/[;\n]+/).map((a) => a.trim()).filter(Boolean).slice(0, 50);
  }
  if (raw.includes(',')) {
    const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
    // Keep "Last, First" as a single author unless every segment looks like a full name.
    const allFullNames = parts.length > 1 && parts.every((p) => /\s+/.test(p));
    return allFullNames ? parts.slice(0, 50) : [raw];
  }
  return [raw];
}

function parseYear(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const match = String(value).match(/-?\d{4}/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function normalizeReferenceInput(reference, now = new Date().toISOString()) {
  if (!reference || typeof reference !== 'object') {
    throw new Error('reference object is required');
  }
  const title = String(reference.title || '').replace(/\s+/g, ' ').trim();
  const authors = parseAuthorsInput(reference.authors);
  const year = parseYear(reference.year);
  const venue = String(reference.venue || '').replace(/\s+/g, ' ').trim();
  const doi = String(reference.doi || '').trim();
  const url = String(reference.url || '').trim();
  const bookId = reference.bookId != null && String(reference.bookId).trim() !== '' ? String(reference.bookId).trim() : null;
  const pageRaw = reference.page;
  const page = pageRaw != null && pageRaw !== '' && Number.isFinite(Number(pageRaw))
    ? Math.max(1, Math.trunc(Number(pageRaw)))
    : null;
  const highlightId = reference.highlightId != null && String(reference.highlightId).trim() !== ''
    ? String(reference.highlightId).trim()
    : null;
  const quote = String(reference.quote || '');
  const bibtex = String(reference.bibtex || '').trim();

  if (!title && !doi && !url && !bookId && !quote && !bibtex) {
    throw new Error('reference must include at least a title, doi, url, bookId, quote, or bibtex');
  }

  return {
    id: reference.id ? String(reference.id).trim() : schema.newId('ref'),
    type: REFERENCE_TYPES.includes(reference.type) ? reference.type : 'article',
    title,
    authors,
    year,
    venue,
    doi,
    url,
    bookId,
    page,
    highlightId,
    quote,
    bibtex,
    createdAt: reference.createdAt ? String(reference.createdAt) : now
  };
}

// --------------------------- Author name helpers ---------------------------

function splitAuthorName(raw) {
  const s = String(raw || '').trim();
  if (!s) return { first: '', last: '' };
  if (s.includes(',')) {
    const [last, ...rest] = s.split(',');
    return { last: last.trim(), first: rest.join(',').trim() };
  }
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { first: '', last: parts[0] };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

function toInitials(firstNames) {
  return String(firstNames || '')
    .split(/[\s.-]+/)
    .filter(Boolean)
    .map((p) => `${p[0].toUpperCase()}.`)
    .join(' ');
}

function formatAuthorsApa(authors) {
  if (!authors.length) return '';
  const formatted = authors.map((a) => {
    const { first, last } = splitAuthorName(a);
    const initials = toInitials(first);
    return initials ? `${last}, ${initials}` : last;
  });
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
  if (formatted.length <= 20) {
    return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  }
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`;
}

function formatAuthorsIeee(authors) {
  if (!authors.length) return '';
  const formatted = authors.map((a) => {
    const { first, last } = splitAuthorName(a);
    const initials = toInitials(first);
    return initials ? `${initials} ${last}` : last;
  });
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`;
}

function formatAuthorsMla(authors) {
  if (!authors.length) return '';
  const firstAuthor = splitAuthorName(authors[0]);
  const lead = firstAuthor.first ? `${firstAuthor.last}, ${firstAuthor.first}` : firstAuthor.last;
  if (authors.length === 1) return lead;
  if (authors.length === 2) {
    const second = splitAuthorName(authors[1]);
    const secondStr = second.first ? `${second.first} ${second.last}` : second.last;
    return `${lead}, and ${secondStr}`;
  }
  return `${lead}, et al.`;
}

function formatDoiOrUrl(ref) {
  if (ref.doi) {
    return /^https?:\/\//i.test(ref.doi) ? ref.doi : `https://doi.org/${ref.doi}`;
  }
  return ref.url || '';
}

function escapeBibtex(value) {
  return String(value || '').replace(/[{}]/g, (m) => `\\${m}`);
}

function buildBibtexKey(ref) {
  const firstAuthor = ref.authors.length ? splitAuthorName(ref.authors[0]).last : '';
  const authorPart = firstAuthor.toLowerCase().replace(/[^a-z0-9]/g, '') || 'ref';
  const yearPart = ref.year != null ? String(ref.year) : 'nd';
  const titleWord = (ref.title || '')
    .toLowerCase()
    .split(/\s+/)
    .find((w) => w.replace(/[^a-z0-9]/g, '').length >= 3);
  const wordPart = titleWord ? titleWord.replace(/[^a-z0-9]/g, '') : '';
  return `${authorPart}${yearPart}${wordPart}`;
}

function formatCitationRecord(ref, style = 'apa', index = null) {
  const normStyle = String(style || 'apa').trim().toLowerCase();
  if (!CITATION_STYLES.includes(normStyle)) {
    throw new Error(`unsupported citation style: ${style}`);
  }

  if (normStyle === 'apa') {
    const parts = [];
    const authors = formatAuthorsApa(ref.authors);
    if (authors) parts.push(authors.endsWith('.') ? authors : `${authors}.`);
    if (ref.year != null) parts.push(`(${ref.year}).`);
    else if (authors || ref.title) parts.push('(n.d.).');
    if (ref.title) parts.push(ref.title.endsWith('.') ? ref.title : `${ref.title}.`);
    if (ref.venue) parts.push(ref.venue.endsWith('.') ? ref.venue : `${ref.venue}.`);
    if (ref.page != null) parts.push(`p. ${ref.page}.`);
    const link = formatDoiOrUrl(ref);
    if (link) parts.push(link);
    return parts.join(' ').trim();
  }

  if (normStyle === 'ieee') {
    const segments = [];
    const authors = formatAuthorsIeee(ref.authors);
    if (authors) segments.push(authors);
    if (ref.title) {
      segments.push(ref.type === 'book' ? ref.title : `"${ref.title}"`);
    }
    if (ref.venue) segments.push(ref.venue);
    if (ref.page != null) segments.push(`p. ${ref.page}`);
    if (ref.year != null) segments.push(String(ref.year));
    let body = segments.join(', ');
    if (body && !body.endsWith('.')) body += '.';
    if (ref.doi) body += `${body ? ' ' : ''}doi: ${ref.doi}.`;
    else if (ref.url) body += `${body ? ' ' : ''}Available: ${ref.url}`;
    const prefix = index != null && Number.isFinite(Number(index)) ? `[${index}] ` : '';
    return `${prefix}${body}`.trim();
  }

  if (normStyle === 'mla') {
    const parts = [];
    const authors = formatAuthorsMla(ref.authors);
    if (authors) parts.push(authors.endsWith('.') ? authors : `${authors}.`);
    if (ref.title) {
      parts.push(ref.type === 'book' ? `${ref.title}.` : `"${ref.title}."`);
    }
    const pubBits = [];
    if (ref.venue) pubBits.push(ref.venue);
    if (ref.year != null) pubBits.push(String(ref.year));
    if (ref.page != null) pubBits.push(`p. ${ref.page}`);
    if (pubBits.length) parts.push(`${pubBits.join(', ')}.`);
    const link = formatDoiOrUrl(ref);
    if (link) parts.push(`${link}.`);
    return parts.join(' ').trim();
  }

  if (normStyle === 'bibtex') {
    if (ref.bibtex) return ref.bibtex;
    const entryType = ref.type === 'book' ? 'book' : (ref.type === 'web' || ref.type === 'note') ? 'misc' : 'article';
    const key = buildBibtexKey(ref);
    const fields = [];
    if (ref.authors.length) fields.push(`  author = {${escapeBibtex(ref.authors.join(' and '))}}`);
    if (ref.title) fields.push(`  title = {${escapeBibtex(ref.title)}}`);
    if (ref.venue) {
      const venueField = entryType === 'book' ? 'publisher' : 'journal';
      fields.push(`  ${venueField} = {${escapeBibtex(ref.venue)}}`);
    }
    if (ref.year != null) fields.push(`  year = {${ref.year}}`);
    if (ref.page != null) fields.push(`  pages = {${ref.page}}`);
    if (ref.doi) fields.push(`  doi = {${escapeBibtex(ref.doi)}}`);
    if (ref.url) fields.push(`  url = {${escapeBibtex(ref.url)}}`);
    return `@${entryType}{${key},\n${fields.join(',\n')}\n}`;
  }

  // ris
  const risType = ref.type === 'book' ? 'BOOK' : ref.type === 'web' ? 'ELEC' : 'JOUR';
  const lines = [`TY  - ${risType}`];
  if (ref.title) lines.push(`TI  - ${ref.title}`);
  for (const author of ref.authors) {
    lines.push(`AU  - ${author}`);
  }
  if (ref.year != null) lines.push(`PY  - ${ref.year}`);
  if (ref.venue) lines.push(`${risType === 'BOOK' ? 'PB' : 'JO'}  - ${ref.venue}`);
  if (ref.page != null) lines.push(`SP  - ${ref.page}`);
  if (ref.doi) lines.push(`DO  - ${ref.doi}`);
  if (ref.url) lines.push(`UR  - ${ref.url}`);
  lines.push('ER  - ');
  return lines.join('\n');
}

// --------------------------- Factory ---------------------------------------

function createJournalResearch({ journalStore, db = null, logger = () => {} } = {}) {
  if (!journalStore) throw new Error('createJournalResearch needs a journalStore');

  function getTableSet() {
    if (!db || typeof db.prepare !== 'function') return new Set();
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      return new Set(rows.map((r) => r.name));
    } catch (err) {
      logger('research.getTableSet failed', err);
      return new Set();
    }
  }

  function lookupBookMeta(bookId) {
    if (!db || typeof db.prepare !== 'function') return null;
    const tables = getTableSet();
    if (!tables.has('books')) return null;
    try {
      const row = db
        .prepare('SELECT id, title, author, publisher, published_at, page_count FROM books WHERE id = ?')
        .get(bookId);
      return row || null;
    } catch (err) {
      logger('research.lookupBookMeta failed', err);
      return null;
    }
  }

  // 1. Citation & bibliography management

  function addReference({ journalId, reference } = {}) {
    if (!journalId) throw new Error('journalId is required');
    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');

    const normalized = normalizeReferenceInput(reference);
    const existing = Array.isArray(journal.references) ? journal.references.slice() : [];
    const idx = existing.findIndex((r) => r.id === normalized.id);
    if (idx === -1) existing.push(normalized);
    else existing[idx] = normalized;

    const updated = journalStore.update(journal.id, { references: existing });
    const saved = updated.references.find((r) => r.id === normalized.id) || normalized;
    return { ok: true, reference: saved, references: updated.references };
  }

  function removeReference({ journalId, refId } = {}) {
    if (!journalId) throw new Error('journalId is required');
    if (!refId) throw new Error('refId is required');
    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');

    const before = Array.isArray(journal.references) ? journal.references : [];
    const next = before.filter((r) => r.id !== String(refId));
    const removed = next.length !== before.length;
    const updated = removed ? journalStore.update(journal.id, { references: next }) : journal;
    return { ok: true, removed, references: updated.references || [] };
  }

  function formatCitation({ reference, style = 'apa', index = null } = {}) {
    const normalized = normalizeReferenceInput(reference);
    const normStyle = String(style || 'apa').trim().toLowerCase();
    const text = formatCitationRecord(normalized, normStyle, index);
    return {
      ok: true,
      style: normStyle,
      citation: text,
      text,
      reference: normalized
    };
  }

  function generateBibliography({ journalId, style = 'apa' } = {}) {
    if (!journalId) throw new Error('journalId is required');
    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');

    const normStyle = String(style || 'apa').trim().toLowerCase();
    if (!CITATION_STYLES.includes(normStyle)) {
      throw new Error(`unsupported citation style: ${style}`);
    }

    const refs = Array.isArray(journal.references) ? journal.references : [];
    const entries = refs.map((ref, i) => {
      const normalized = normalizeReferenceInput(ref);
      const formatted = formatCitationRecord(normalized, normStyle, i + 1);
      return {
        id: normalized.id,
        text: formatted,
        reference: normalized
      };
    });

    return {
      ok: true,
      journalId: journal.id,
      style: normStyle,
      count: entries.length,
      entries,
      text: entries.map((e) => e.text).join('\n\n')
    };
  }

  // 2. PDF & Highlight linking

  function linkPdfPassage({
    journalId,
    page,
    bookId,
    bookTitle = '',
    bookPage = 1,
    highlightId = null,
    quote = '',
    note = ''
  } = {}) {
    if (!journalId) throw new Error('journalId is required');
    if (bookId == null || String(bookId).trim() === '') throw new Error('bookId is required');
    const journal = journalStore.get(journalId);
    if (!journal) throw new Error('journal not found');

    const targetPageNum = Math.trunc(Number(page));
    if (!Number.isFinite(targetPageNum) || targetPageNum < 1 || targetPageNum > journal.pages.length) {
      throw new Error('page out of range');
    }

    const now = new Date().toISOString();
    const cleanBookId = String(bookId).trim();
    const cleanBookPage = Math.max(1, Math.trunc(Number(bookPage) || 1));
    const cleanHighlightId = highlightId != null && String(highlightId).trim() !== '' ? String(highlightId).trim() : null;
    const cleanQuote = String(quote || '').trim();
    const cleanNote = String(note || '').trim();

    const dbBook = lookupBookMeta(cleanBookId);
    const resolvedTitle = String(bookTitle || (dbBook && dbBook.title) || '').trim();
    const resolvedAuthors = dbBook && dbBook.author ? parseAuthorsInput(dbBook.author) : [];
    const resolvedYear = dbBook && dbBook.published_at ? parseYear(dbBook.published_at) : null;
    const resolvedVenue = dbBook && dbBook.publisher ? String(dbBook.publisher).trim() : '';

    const references = Array.isArray(journal.references) ? journal.references.slice() : [];
    let ref = references.find((r) => r.type === 'book' && String(r.bookId || '') === cleanBookId);
    if (!ref) {
      ref = normalizeReferenceInput(
        {
          type: 'book',
          title: resolvedTitle || `Book ${cleanBookId}`,
          authors: resolvedAuthors,
          year: resolvedYear,
          venue: resolvedVenue,
          bookId: cleanBookId,
          page: cleanBookPage,
          highlightId: cleanHighlightId,
          quote: cleanQuote,
          createdAt: now
        },
        now
      );
      references.push(ref);
    } else if (resolvedTitle && (!ref.title || ref.title === `Book ${cleanBookId}`)) {
      const idx = references.indexOf(ref);
      ref = { ...ref, title: resolvedTitle };
      references[idx] = ref;
    }

    const label = `${resolvedTitle || ref.title || `Book ${cleanBookId}`} (p. ${cleanBookPage})`;
    const linkTargetId = cleanBookId.startsWith('book:') ? cleanBookId : `book:${cleanBookId}`;

    const pages = journal.pages.slice();
    const pageIndex = targetPageNum - 1;
    const currentPage = pages[pageIndex];

    const pageLinks = Array.isArray(currentPage.links) ? currentPage.links.slice() : [];
    const newLink = {
      id: schema.newId('lnk'),
      targetType: 'book',
      targetId: linkTargetId,
      page: cleanBookPage,
      label,
      relation: cleanHighlightId || cleanQuote ? 'quotes' : 'references',
      quote: cleanQuote,
      highlightId: cleanHighlightId,
      createdAt: now
    };
    pageLinks.push(newLink);

    const pageCitations = Array.isArray(currentPage.citations) ? currentPage.citations.slice() : [];
    const citationExists = pageCitations.some(
      (c) => c.refId === ref.id && c.page === cleanBookPage && (c.highlightId || null) === cleanHighlightId
    );
    if (!citationExists) {
      pageCitations.push({
        refId: ref.id,
        page: cleanBookPage,
        quote: cleanQuote,
        highlightId: cleanHighlightId
      });
    }

    const pageText = Array.isArray(currentPage.text) ? currentPage.text.slice() : [];
    const addedBlocks = [];
    const sourceRef = {
      type: 'book',
      id: cleanBookId,
      page: cleanBookPage,
      highlightId: cleanHighlightId,
      quote: cleanQuote,
      label
    };

    if (cleanQuote) {
      const quoteBlock = {
        id: schema.newId('txt'),
        style: 'quote',
        text: cleanQuote,
        sourceRef,
        timestamp: now
      };
      pageText.push(quoteBlock);
      addedBlocks.push(quoteBlock);
    }
    if (cleanNote) {
      const noteBlock = {
        id: schema.newId('txt'),
        style: 'body',
        text: cleanNote,
        sourceRef,
        timestamp: now
      };
      pageText.push(noteBlock);
      addedBlocks.push(noteBlock);
    }

    pages[pageIndex] = {
      ...currentPage,
      links: pageLinks,
      citations: pageCitations,
      text: pageText
    };

    const updated = journalStore.update(journal.id, { references, pages });
    const updatedPage = updated.pages[pageIndex];

    return {
      ok: true,
      reference: updated.references.find((r) => r.id === ref.id) || ref,
      link: updatedPage.links[updatedPage.links.length - 1] || newLink,
      addedBlocks,
      page: updatedPage
    };
  }

  // 3. Library & Discovery source picker

  function listLibrarySources({ query = '', limit = 40 } = {}) {
    if (!db || typeof db.prepare !== 'function') return [];

    const maxItems = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 40)));
    const needle = String(query || '').trim().toLowerCase();
    const like = `%${needle}%`;
    const tables = getTableSet();
    const results = [];

    if (tables.has('books')) {
      try {
        const sql = needle
          ? `SELECT id, title, author, path, page_count, format, publisher, published_at
             FROM books
             WHERE lower(title) LIKE ? OR lower(coalesce(author, '')) LIKE ?
             ORDER BY coalesce(last_opened_at, modified_at, created_at) DESC
             LIMIT ?`
          : `SELECT id, title, author, path, page_count, format, publisher, published_at
             FROM books
             ORDER BY coalesce(last_opened_at, modified_at, created_at) DESC
             LIMIT ?`;
        const rows = needle ? db.prepare(sql).all(like, like, maxItems) : db.prepare(sql).all(maxItems);
        for (const row of rows) {
          results.push({
            sourceType: 'book',
            id: String(row.id),
            bookId: String(row.id),
            title: row.title || '',
            authors: parseAuthorsInput(row.author || ''),
            author: row.author || '',
            pageCount: row.page_count || null,
            format: row.format || 'pdf',
            publisher: row.publisher || '',
            year: parseYear(row.published_at),
            path: row.path || ''
          });
        }
      } catch (err) {
        logger('research.listLibrarySources books failed', err);
      }
    }

    if (tables.has('annotations')) {
      try {
        const hasBooks = tables.has('books');
        const sql = hasBooks
          ? `SELECT a.id, a.book_id, a.page, a.type, a.data_json, a.created_at, b.title AS book_title
             FROM annotations a
             LEFT JOIN books b ON b.id = a.book_id
             ORDER BY a.created_at DESC
             LIMIT ?`
          : `SELECT id, book_id, page, type, data_json, created_at, '' AS book_title
             FROM annotations
             ORDER BY created_at DESC
             LIMIT ?`;
        const rows = db.prepare(sql).all(maxItems * 2);
        for (const row of rows) {
          const data = safeParseJson(row.data_json, {});
          const quote = String(data.text || data.quote || data.selectedText || '').trim();
          const note = String(data.note || data.comment || '').trim();
          const bookTitle = String(row.book_title || '').trim();
          if (needle) {
            const hay = `${quote} ${note} ${bookTitle}`.toLowerCase();
            if (!hay.includes(needle)) continue;
          }
          results.push({
            sourceType: 'highlight',
            id: String(row.id),
            highlightId: String(row.id),
            bookId: String(row.book_id),
            bookTitle,
            page: row.page || 1,
            type: row.type || 'highlight',
            quote,
            note,
            title: quote ? quote.slice(0, 120) : `${bookTitle || `Book ${row.book_id}`} (p. ${row.page || 1})`,
            createdAt: row.created_at || null
          });
        }
      } catch (err) {
        logger('research.listLibrarySources annotations failed', err);
      }
    }

    if (tables.has('research_papers')) {
      try {
        const sql = needle
          ? `SELECT id, canonical_key, doi, arxiv_id, title, authors, abstract, year, venue, publisher, pdf_url, landing_url
             FROM research_papers
             WHERE lower(title) LIKE ? OR lower(authors) LIKE ? OR lower(coalesce(doi, '')) LIKE ? OR lower(coalesce(venue, '')) LIKE ?
             ORDER BY year DESC, id DESC
             LIMIT ?`
          : `SELECT id, canonical_key, doi, arxiv_id, title, authors, abstract, year, venue, publisher, pdf_url, landing_url
             FROM research_papers
             ORDER BY year DESC, id DESC
             LIMIT ?`;
        const rows = needle
          ? db.prepare(sql).all(like, like, like, like, maxItems)
          : db.prepare(sql).all(maxItems);
        for (const row of rows) {
          const parsedAuthors = safeParseJson(row.authors, null);
          const authors = Array.isArray(parsedAuthors)
            ? parsedAuthors.map((a) => String(a || '').trim()).filter(Boolean)
            : parseAuthorsInput(row.authors);
          results.push({
            sourceType: 'paper',
            id: row.canonical_key || String(row.id),
            paperKey: row.canonical_key || String(row.id),
            title: row.title || '',
            authors,
            year: row.year != null ? Number(row.year) : null,
            venue: row.venue || row.publisher || '',
            doi: row.doi || '',
            arxivId: row.arxiv_id || '',
            url: row.landing_url || row.pdf_url || '',
            pdfUrl: row.pdf_url || '',
            abstract: row.abstract || ''
          });
        }
      } catch (err) {
        logger('research.listLibrarySources research_papers failed', err);
      }
    }

    return results.slice(0, maxItems);
  }

  return {
    CITATION_STYLES,
    addReference,
    removeReference,
    formatCitation,
    generateBibliography,
    linkPdfPassage,
    listLibrarySources
  };
}

module.exports = {
  CITATION_STYLES,
  createJournalResearch
};
