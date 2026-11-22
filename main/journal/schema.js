/* ============================================================================
   Journal document schema.

   A journal is a document type, not an application: it has a stable id, a
   page count, a table of contents and page text, so the reader can open it
   through the same DocumentRegistry, the same DocumentPane and the same
   page-flip engine a PDF uses.

   This module is the single definition of that shape on the main side. The
   renderer's `renderer/journal/model.js` mirrors it, and both are exercised by
   test/journal-model.test.js, so a page written here is a page drawn there.

   Deliberate limits, because a journal file is user data that outlives a
   release:

     * every number is clamped, never trusted;
     * unknown fields are dropped, so an old build never carries a new field
       forward and then writes it back stripped of meaning;
     * text is text — strokes are plain point arrays, so a handwriting stroke
       survives a renderer rewrite.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;

const PAPER_TYPES = Object.freeze(['plain', 'ruled', 'dotted', 'grid', 'aged', 'cream', 'kraft', 'black']);
const DECORATION_TYPES = Object.freeze(['header', 'footer', 'pageNumber', 'margin', 'stamp', 'sticker', 'washitape', 'divider']);
const STROKE_TOOLS = Object.freeze(['pen', 'pencil', 'marker', 'brush']);
// Reading direction. Additive: a journal written before this field existed is a
// left-to-right journal, which is what every page it contains already assumes.
const DIRECTIONS = Object.freeze(['ltr', 'rtl']);

// How the document was last read. This lives on the document rather than only in
// a tab because a journal outlives any one session: reopening it should put the
// reader back in the presentation it was left in.
const VIEW_MODES = Object.freeze(['book', 'single', 'double', 'scroll', 'grid']);
const FLIP_SPEEDS = Object.freeze(['slow', 'normal', 'quick', 'instant']);
const TEXT_STYLES = Object.freeze(['title', 'subtitle', 'body', 'caption', 'quote', 'list', 'date', 'heading']);
const PAGE_FORMATS = Object.freeze({
  a4: { width: 595, height: 842 },
  a5: { width: 420, height: 595 },
  letter: { width: 612, height: 792 },
  square: { width: 700, height: 700 },
  wide: { width: 900, height: 600 }
});

const MAX_PAGES = 2000;
const MAX_TITLE = 200;
const MAX_TEXT = 20000;
const MAX_STROKES = 4000;
const MAX_POINTS = 4000;

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const asString = (value, max = MAX_TITLE) => {
  if (value == null) return '';
  return String(value).replace(/\u0000/g, '').slice(0, max);
};

const asArray = (value) => (Array.isArray(value) ? value : []);

// Titles and names are single lines: collapsing runs of whitespace is the
// difference between "  Field   Notes  " in a sidebar and a name a reader can
// scan. Page text is never passed through this.
const asTitle = (value, max = MAX_TITLE) => asString(value, max).replace(/\s+/g, ' ').trim();

const asColor = (value, fallback) => {
  if (typeof value !== 'string') return fallback;
  const hex = value.trim();
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : fallback;
};

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// --------------------------------- paper ------------------------------------

function normalizePaper(input) {
  const source = input && typeof input === 'object' ? input : {};
  const type = PAPER_TYPES.includes(source.type) ? source.type : 'ruled';
  return {
    type,
    // A colour override lets a journal keep its identity while sharing a
    // ruling style with every other journal.
    background: asColor(source.background, null),
    ink: asColor(source.ink, '#23201c'),
    accent: asColor(source.accent, '#8a6a3f'),
    ruleSpacing: clamp(source.ruleSpacing, 12, 64, 28),
    margin: clamp(source.margin, 0, 160, 56),
    texture: clamp(source.texture, 0, 1, type === 'aged' || type === 'kraft' ? 0.55 : 0.18)
  };
}

function normalizeDecorations(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    header: asString(source.header, 120),
    footer: asString(source.footer, 120),
    pageNumbers: source.pageNumbers !== false,
    margin: source.margin !== false,
    corner: asString(source.corner, 8),
    showDate: Boolean(source.showDate)
  };
}

// -------------------------------- strokes ----------------------------------

function normalizePoints(input) {
  const points = asArray(input)
    .filter((p) => Array.isArray(p) && p.length >= 2)
    .slice(0, MAX_POINTS)
    .map((p) => [clamp(p[0], 0, 1, 0), clamp(p[1], 0, 1, 0)]);
  return points.length >= 2 ? points : [];
}

function normalizeStroke(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const points = normalizePoints(source.points);
  if (!points.length) return null;
  return {
    id: source.id ? asString(source.id, 64) : `str_${index}`,
    tool: STROKE_TOOLS.includes(source.tool) ? source.tool : 'pen',
    color: asColor(source.color, '#1d2430'),
    width: clamp(source.width, 0.4, 24, 2),
    opacity: clamp(source.opacity, 0.05, 1, 1),
    // Points are normalised 0..1 against the page box so a stroke is identical
    // at every zoom, thumbnail size and print resolution.
    points
  };
}

function normalizeStrokes(input) {
  return asArray(input)
    .slice(0, MAX_STROKES)
    .map(normalizeStroke)
    .filter(Boolean);
}

// --------------------------------- text ------------------------------------

function normalizeTextBlock(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const text = asString(source.text, MAX_TEXT);
  if (!text) return null;
  return {
    id: source.id ? asString(source.id, 64) : `txt_${index}`,
    style: TEXT_STYLES.includes(source.style) ? source.style : 'body',
    text,
    // Normalised box. A block without one is laid out by the renderer in
    // reading order, which is what a journal typed into linearly wants.
    x: source.x == null ? null : clamp(source.x, 0, 1, 0),
    y: source.y == null ? null : clamp(source.y, 0, 1, 0),
    width: source.width == null ? null : clamp(source.width, 0.05, 1, 0.8),
    align: ['left', 'center', 'right', 'justify'].includes(source.align) ? source.align : 'left',
    font: asString(source.font, 80) || null,
    size: clamp(source.size, 6, 96, 14)
  };
}

function normalizeText(input) {
  return asArray(input)
    .map(normalizeTextBlock)
    .filter(Boolean);
}

// ------------------------------ decorations --------------------------------

function normalizeSticker(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const kind = DECORATION_TYPES.includes(source.kind) ? source.kind : 'sticker';
  return {
    id: source.id ? asString(source.id, 64) : `dec_${index}`,
    kind,
    x: clamp(source.x, 0, 1, 0.5),
    y: clamp(source.y, 0, 1, 0.5),
    size: clamp(source.size, 0.02, 1, 0.12),
    rotation: clamp(source.rotation, -180, 180, 0),
    color: asColor(source.color, null),
    text: asString(source.text, 120)
  };
}

// --------------------------------- pages -----------------------------------

function normalizePage(input, index, format) {
  const source = input && typeof input === 'object' ? input : {};
  const paper = normalizePaper(source.paper);
  // A page may override the document paper: that is how a printed insert or a
  // photograph page sits inside an otherwise ruled journal.
  const background = PAPER_TYPES.includes(source.background) ? source.background : paper.type;
  return {
    id: source.id ? asString(source.id, 64) : `pg_${index + 1}`,
    number: index + 1,
    background,
    paper,
    decorations: normalizeDecorations({ ...(source.decorations || {}) }),
    stickers: asArray(source.stickers).map(normalizeSticker).filter(Boolean).slice(0, 200),
    text: normalizeText(source.text),
    strokes: normalizeStrokes(source.strokes),
    // Page-level layout provenance: 'hand' means the strokes came from a pen,
    // 'type' means text, 'mixed' means both. The renderer only uses it to pick
    // a default ink colour for new strokes.
    origin: ['hand', 'type', 'mixed', 'import'].includes(source.origin) ? source.origin : 'mixed',
    width: format.width,
    height: format.height
  };
}

function normalizeFormat(input) {
  const source = input && typeof input === 'object' ? input : {};
  const preset = PAGE_FORMATS[source.preset] || null;
  const width = clamp(source.width, 200, 4000, preset ? preset.width : PAGE_FORMATS.a5.width);
  const height = clamp(source.height, 200, 4000, preset ? preset.height : PAGE_FORMATS.a5.height);
  const presetName = PAGE_FORMATS[source.preset] ? source.preset : null;
  return { preset: presetName, width, height };
}

function normalizeToc(input, pageCount) {
  return asArray(input)
    .map((entry) => {
      const source = entry && typeof entry === 'object' ? entry : {};
      const title = asString(source.title, 200);
      if (!title) return null;
      return {
        page: Math.round(clamp(source.page, 1, pageCount, 1)),
        title,
        level: Math.round(clamp(source.level, 1, 4, 1))
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.page - b.page || a.level - b.level)
    // A table of contents that repeats itself is noise, not navigation.
    .filter((entry, i, list) => i === 0 || entry.page !== list[i - 1].page || entry.title !== list[i - 1].title);
}

function normalizeBookmarks(input, pageCount) {
  return asArray(input)
    .map((entry, i) => {
      const source = entry && typeof entry === 'object' ? entry : {};
      return {
        id: source.id ? asString(source.id, 64) : `bm_${i}`,
        page: Math.round(clamp(source.page, 1, pageCount, 1)),
        label: asString(source.label, 200),
        createdAt: asString(source.createdAt, 40) || new Date().toISOString()
      };
    })
    // One bookmark per page keeps the list a map, not a log.
    .filter((entry, i, list) => list.findIndex((other) => other.page === entry.page) === i)
    .sort((a, b) => a.page - b.page);
}

function normalizeRecentPages(input, pageCount) {
  const list = asArray(input)
    .map((value) => Math.round(clamp(value, 1, pageCount, 1)))
    .filter((value, i, all) => all.indexOf(value) === i);
  return list.slice(0, 24);
}

/**
 * Coerce anything that came off disk into a journal the reader can open.
 * A corrupt file degrades to an empty one-page journal rather than throwing,
 * because the alternative is an unopenable document the reader cannot clear.
 */
function normalizeJournal(input, options = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const format = normalizeFormat(source.format);
  const rawPages = asArray(source.pages).slice(0, MAX_PAGES);
  const pages = rawPages.map((page, i) => normalizePage(page, i, format));
  if (!pages.length) pages.push(normalizePage({}, 0, format));
  const pageCount = pages.length;
  const paper = normalizePaper(source.paper || pages[0].paper);

  const now = new Date().toISOString();
  return {
    schema: SCHEMA_VERSION,
    id: source.id ? asString(source.id, 64) : newId('journal'),
    kind: 'journal',
    title: asTitle(source.title, MAX_TITLE) || 'Untitled Journal',
    subtitle: asTitle(source.subtitle, MAX_TITLE),
    author: asTitle(source.author, 120),
    direction: DIRECTIONS.includes(source.direction) ? source.direction : 'ltr',
    viewMode: VIEW_MODES.includes(source.viewMode) ? source.viewMode : 'book',
    flipSpeed: FLIP_SPEEDS.includes(source.flipSpeed) ? source.flipSpeed : 'normal',
    format,
    paper,
    decorations: normalizeDecorations(source.decorations),
    pages,
    pageCount,
    toc: normalizeToc(source.toc, pageCount),
    bookmarks: normalizeBookmarks(source.bookmarks, pageCount),
    recentPages: normalizeRecentPages(source.recentPages, pageCount),
    lastPage: Math.round(clamp(source.lastPage, 1, pageCount, 1)),
    createdAt: asString(source.createdAt, 40) || now,
    updatedAt: asString(source.updatedAt, 40) || now,
    lastOpenedAt: asString(source.lastOpenedAt, 40) || null,
    // Provenance only; it never affects what is drawn.
    importedFrom: asString(source.importedFrom, 400) || null,
    ...(options.keepId === false ? { id: newId('journal') } : {})
  };
}

/** The shape the renderer sees in a tab's `book` handle. */
function toBookRecord(journal) {
  const doc = normalizeJournal(journal);
  return {
    id: journalBookId(doc.id),
    journalId: doc.id,
    title: doc.title,
    subtitle: doc.subtitle,
    author: doc.author,
    pageCount: doc.pageCount,
    lastPage: doc.lastPage,
    source: 'journal',
    readVia: 'journal',
    kind: 'journal',
    direction: doc.direction,
    viewMode: doc.viewMode,
    flipSpeed: doc.flipSpeed,
    format: doc.format,
    paper: doc.paper
  };
}

const JOURNAL_PREFIX = 'journal:';

function journalBookId(journalId) {
  const raw = String(journalId || '');
  return raw.startsWith(JOURNAL_PREFIX) ? raw : `${JOURNAL_PREFIX}${raw}`;
}

function journalIdFromBookId(bookId) {
  const raw = String(bookId || '');
  return raw.startsWith(JOURNAL_PREFIX) ? raw.slice(JOURNAL_PREFIX.length) : null;
}

function createJournal(patch = {}) {
  const pageCount = Math.round(clamp(patch.pageCount, 1, MAX_PAGES, 24));
  const format = normalizeFormat(patch.format || { preset: 'a5' });
  const paper = normalizePaper(patch.paper || { type: 'ruled' });
  // Pages supplied by the caller win: duplicating a journal copies its content,
  // and a caller building a document page by page must not have them replaced
  // by blanks. Only a count without pages produces blank paper.
  const supplied = asArray(patch.pages);
  const pages = [];
  for (let i = 0; i < (supplied.length || pageCount); i += 1) {
    if (supplied.length) {
      pages.push(supplied[i]);
      continue;
    }
    pages.push(
      normalizePage(
        {
          background: i === 0 && patch.coverPaper ? patch.coverPaper : paper.type,
          paper,
          decorations: { date: false }
        },
        i,
        format
      )
    );
  }
  return normalizeJournal(
    {
      ...patch,
      format,
      paper,
      pages,
      title: patch.title || 'Untitled Journal',
      // A caller may legitimately supply bookmarks (duplicate does), so they are
      // carried through instead of reset: creating a copy of a journal should
      // keep the reader's marks on the pages they belong to.
      bookmarks: asArray(patch.bookmarks),
      toc: patch.toc || [],
      recentPages: [1]
    },
    { keepId: Boolean(patch.id) }
  );
}

module.exports = {
  SCHEMA_VERSION,
  PAPER_TYPES,
  DECORATION_TYPES,
  STROKE_TOOLS,
  TEXT_STYLES,
  DIRECTIONS,
  VIEW_MODES,
  FLIP_SPEEDS,
  PAGE_FORMATS,
  JOURNAL_PREFIX,
  createJournal,
  normalizeJournal,
  normalizePage,
  normalizePaper,
  normalizeStrokes,
  normalizeText,
  normalizeFormat,
  normalizeToc,
  toBookRecord,
  journalBookId,
  journalIdFromBookId,
  newId,
  clamp
};