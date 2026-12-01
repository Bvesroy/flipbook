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

const PAPER_TYPES = Object.freeze([
  'plain',
  'ruled',
  'dotted',
  'grid',
  'aged',
  'cream',
  'kraft',
  'black',
  'parchment',
  'vintage',
  'blueprint',
  'scientific'
]);
const DECORATION_TYPES = Object.freeze([
  'header',
  'footer',
  'pageNumber',
  'margin',
  'stamp',
  'postage',
  'sticker',
  'washitape',
  'divider',
  'polaroid',
  'photoborder',
  'paperclip',
  'bookmark',
  'label',
  'arrow',
  'illustration',
  'botanical',
  'star',
  'geometric',
  'handwritten',
  'custom'
]);
// Photo frames are a presentation property, never a destructive crop: the
// original asset is untouched and the frame only decides what is painted.
const EMBED_BORDERS = Object.freeze(['none', 'polaroid', 'photo', 'tape', 'stamp']);
const LINK_ORIGINS = Object.freeze(['user', 'ai', 'ai-accepted', 'import']);
const STROKE_TOOLS = Object.freeze(['pen', 'pencil', 'marker', 'brush']);
// Reading direction. Additive: a journal written before this field existed is a
// left-to-right journal, which is what every page it contains already assumes.
const DIRECTIONS = Object.freeze(['ltr', 'rtl']);
const THEMES = Object.freeze(['auto', 'light', 'dark', 'scientific']);

// How the document was last read. This lives on the document rather than only in
// a tab because a journal outlives any one session: reopening it should put the
// reader back in the presentation it was left in.
const VIEW_MODES = Object.freeze(['book', 'single', 'double', 'scroll', 'grid']);
const FLIP_SPEEDS = Object.freeze(['slow', 'normal', 'quick', 'instant']);
const TEXT_STYLES = Object.freeze([
  'title',
  'subtitle',
  'body',
  'caption',
  'quote',
  'list',
  'date',
  'heading',
  'callout',
  'code',
  'math',
  'chem',
  'diagram',
  'ai_note',
  'handwriting'
]);
const NOTEBOOK_TYPES = Object.freeze(['standard', 'research', 'daily']);
const REFERENCE_TYPES = Object.freeze(['article', 'book', 'paper', 'web', 'note', 'course']);
const LINK_TARGET_TYPES = Object.freeze(['journal', 'book', 'paper', 'concept', 'course', 'lecture']);
const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high']);
const FONT_FAMILIES = Object.freeze([
  'serif',
  'sans',
  'mono',
  'handwriting-caveat',
  'handwriting-kalam',
  'handwriting-patrick',
  'handwriting-architect'
]);
const CALLOUT_TONES = Object.freeze(['note', 'tip', 'warn', 'important']);
const LIST_KINDS = Object.freeze(['bullet', 'numbered', 'check']);
const TABLE_STYLES = Object.freeze(['default', 'minimal', 'striped', 'bordered', 'scientific']);
const SHAPE_KINDS = Object.freeze(['arrow', 'circle', 'rect', 'line', 'sketch']);
const EMBED_KINDS = Object.freeze(['image', 'gif', 'video', 'audio', 'pdf', 'document', 'math', 'diagram', 'link']);
const RESEARCH_ITEM_STATUS = Object.freeze(['open', 'resolved', 'archived']);
const ANNOTATION_KINDS = Object.freeze(['note', 'margin', 'comment', 'callout', 'bookmark']);
const PAGE_FORMATS = Object.freeze({
  a4: { width: 595, height: 842 },
  a5: { width: 420, height: 595 },
  letter: { width: 612, height: 792 },
  square: { width: 700, height: 700 },
  wide: { width: 900, height: 600 }
});

const MAX_PAGES = 100000;
const MAX_TITLE = 200;
const MAX_COLLECTION = 80;
const MAX_COLLECTIONS = 24;
const MAX_TAGS = 20;
const MAX_JOURNAL_TAGS = 50;
const MAX_PAGE_TAGS = 32;
const MAX_TAG_LENGTH = 64;
const MAX_REFERENCES = 500;
const MAX_LINKS = 500;
const MAX_AI_HISTORY = 50;
const MAX_TEXT = 20000;
const MAX_STROKES = 4000;
const MAX_POINTS = 4000;
const MAX_TABLES = 50;
const MAX_TABLE_ROWS = 100;
const MAX_TABLE_COLS = 30;
const MAX_STICKY_NOTES = 100;
const MAX_HIGHLIGHTS = 200;
const MAX_ANNOTATIONS = 200;
const MAX_SHAPES = 500;
const MAX_EMBEDS = 100;
const MAX_PAPER_LAYERS = 24;
const MAX_HOTSPOTS = 32;
const MAX_RESEARCH_PROJECTS = 40;
const MAX_RESEARCH_QUESTIONS = 200;
const MAX_RESEARCH_DISCOVERIES = 200;
const MAX_HOTSPOT_TARGET = 100000;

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

const asDateString = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
};

const asIsoString = (value, fallback = null) => {
  if (value == null) return fallback;
  const trimmed = asString(value, 40).trim();
  return trimmed || fallback;
};

const asNullablePage = (value) => {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(clamp(n, 1, 100000, 1));
};

function normalizeTags(input, maxCount = MAX_JOURNAL_TAGS) {
  const seen = new Set();
  const result = [];
  for (const raw of asArray(input)) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const tag = asString(raw, 256).trim().toLowerCase().slice(0, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= maxCount) break;
  }
  return result;
}

function normalizeCollections(input) {
  const seen = new Set();
  const result = [];
  for (const raw of asArray(input)) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const col = asString(raw, 256).trim().slice(0, MAX_COLLECTION);
    if (!col || seen.has(col)) continue;
    seen.add(col);
    result.push(col);
    if (result.length >= MAX_COLLECTIONS) break;
  }
  return result;
}

function normalizeSourceRef(input) {
  if (!input || typeof input !== 'object') return null;
  const id = asString(input.id, 120);
  const type = asString(input.type, 40);
  if (!id && !type) return null;
  return {
    type: type || 'note',
    id,
    page: asNullablePage(input.page),
    highlightId: input.highlightId ? asString(input.highlightId, 120) : null,
    quote: asString(input.quote, 2000),
    label: asString(input.label, 200)
  };
}

function normalizeReferences(input, now) {
  return asArray(input)
    .slice(0, MAX_REFERENCES)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      const yearRaw = entry.year;
      const year =
        yearRaw == null || yearRaw === ''
          ? null
          : Number.isFinite(Number(yearRaw))
            ? Math.round(clamp(yearRaw, -9999, 9999, 0))
            : null;
      return {
        id: entry.id ? asString(entry.id, 64) : `ref_${i}`,
        type: REFERENCE_TYPES.includes(entry.type) ? entry.type : 'article',
        title: asTitle(entry.title, MAX_TITLE),
        authors: asArray(entry.authors)
          .map((a) => asTitle(a, 120))
          .filter(Boolean)
          .slice(0, 50),
        year,
        venue: asTitle(entry.venue, 200),
        doi: asString(entry.doi, 200).trim(),
        url: asString(entry.url, 1000).trim(),
        bookId: entry.bookId ? asString(entry.bookId, 120) : null,
        page: asNullablePage(entry.page),
        highlightId: entry.highlightId ? asString(entry.highlightId, 120) : null,
        quote: asString(entry.quote, 4000),
        bibtex: asString(entry.bibtex, 8000),
        notes: asString(entry.notes, 2000),
        important: Boolean(entry.important),
        createdAt: asIsoString(entry.createdAt, now)
      };
    })
    .filter(Boolean);
}

function normalizeLinks(input, now, options = {}) {
  const includePageFields = Boolean(options.includePageFields);
  return asArray(input)
    .slice(0, MAX_LINKS)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      const link = {
        id: entry.id ? asString(entry.id, 64) : `lnk_${i}`,
        targetType: LINK_TARGET_TYPES.includes(entry.targetType) ? entry.targetType : 'concept',
        targetId: asString(entry.targetId, 120),
        page: asNullablePage(entry.page),
        label: asString(entry.label, 200),
        relation: asString(entry.relation, 80),
        // How the relationship came to exist. AI suggestions are never written
        // here until accepted; an accepted one stays marked so a reader can
        // tell it apart from a hand-authored link.
        origin: LINK_ORIGINS.includes(entry.origin) ? entry.origin : 'user',
        confidence: entry.confidence == null ? null : clamp(entry.confidence, 0, 1, 0.5),
        createdAt: asIsoString(entry.createdAt, now)
      };
      if (includePageFields) {
        link.quote = asString(entry.quote, 4000);
        link.highlightId = entry.highlightId ? asString(entry.highlightId, 120) : null;
      }
      return link;
    })
    .filter(Boolean);
}

function normalizeTasks(input, now) {
  return asArray(input)
    .slice(0, 500)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      const text = asString(entry.text, 500);
      if (!text) return null;
      return {
        id: entry.id ? asString(entry.id, 64) : `tsk_${i}`,
        text,
        done: Boolean(entry.done),
        priority: TASK_PRIORITIES.includes(entry.priority) ? entry.priority : 'medium',
        dueDate: asIsoString(entry.dueDate, null),
        habitId: entry.habitId ? asString(entry.habitId, 64) : null,
        createdAt: asIsoString(entry.createdAt, now),
        completedAt: asIsoString(entry.completedAt, null)
      };
    })
    .filter(Boolean);
}

function normalizeHabits(input, now) {
  return asArray(input)
    .slice(0, 200)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      const name = asTitle(entry.name, 120);
      if (!name) return null;
      const seenDates = new Set();
      const completedDates = [];
      for (const rawDate of asArray(entry.completedDates)) {
        const d = asDateString(rawDate);
        if (!d || seenDates.has(d)) continue;
        seenDates.add(d);
        completedDates.push(d);
        if (completedDates.length >= 1000) break;
      }
      return {
        id: entry.id ? asString(entry.id, 64) : `hab_${i}`,
        name,
        target: clamp(entry.target, 1, 1000, 1),
        unit: asString(entry.unit, 40),
        completedDates,
        streak: Math.round(clamp(entry.streak, 0, 100000, 0)),
        createdAt: asIsoString(entry.createdAt, now)
      };
    })
    .filter(Boolean);
}

function normalizeGoals(input, now) {
  return asArray(input)
    .slice(0, 200)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      const title = asTitle(entry.title, MAX_TITLE);
      if (!title) return null;
      return {
        id: entry.id ? asString(entry.id, 64) : `gol_${i}`,
        title,
        progress: clamp(entry.progress, 0, 1000000, 0),
        target: clamp(entry.target, 0, 1000000, 1),
        unit: asString(entry.unit, 40),
        done: Boolean(entry.done),
        createdAt: asIsoString(entry.createdAt, now)
      };
    })
    .filter(Boolean);
}

function normalizeCitations(input) {
  return asArray(input)
    .slice(0, MAX_REFERENCES)
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const refId = asString(entry.refId, 64);
      if (!refId) return null;
      return {
        refId,
        page: asNullablePage(entry.page),
        quote: asString(entry.quote, 4000),
        highlightId: entry.highlightId ? asString(entry.highlightId, 120) : null
      };
    })
    .filter(Boolean);
}

function normalizeAiHistory(input, now) {
  return asArray(input)
    .slice(0, MAX_AI_HISTORY)
    .map((entry, i) => {
      if (!entry || typeof entry !== 'object') return null;
      return {
        id: entry.id ? asString(entry.id, 64) : `ai_${i}`,
        action: asString(entry.action, 80),
        sourceBlockIds: asArray(entry.sourceBlockIds)
          .map((id) => asString(id, 64))
          .filter(Boolean)
          .slice(0, 100),
        resultPreview: asString(entry.resultPreview, 500),
        model: asString(entry.model, 80),
        createdAt: asIsoString(entry.createdAt, now)
      };
    })
    .filter(Boolean);
}

// --------------------------------- paper ------------------------------------

function normalizePaperType(value, fallback = 'ruled') {
  if (value === 'lined') return 'ruled';
  return PAPER_TYPES.includes(value) ? value : fallback;
}

function normalizePaper(input) {
  const source = input && typeof input === 'object' ? input : {};
  const type = normalizePaperType(source.type, 'ruled');
  const defaultInk = type === 'black' ? '#ece8df' : type === 'blueprint' ? '#e8f1ff' : '#23201c';
  const defaultAccent =
    type === 'blueprint'
      ? '#7fb3e6'
      : type === 'scientific'
        ? '#3b6e8c'
        : type === 'parchment'
          ? '#7a5c36'
          : type === 'vintage'
            ? '#8b5e3c'
            : '#8a6a3f';
  const texturedPaper = type === 'aged' || type === 'kraft' || type === 'parchment' || type === 'vintage';
  return {
    type,
    // A colour override lets a journal keep its identity while sharing a
    // ruling style with every other journal.
    background: asColor(source.background, null),
    ink: asColor(source.ink, defaultInk),
    accent: asColor(source.accent, defaultAccent),
    ruleSpacing: clamp(source.ruleSpacing, 12, 64, 28),
    margin: clamp(source.margin, 0, 160, 56),
    texture: clamp(source.texture, 0, 1, texturedPaper ? 0.55 : 0.18)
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

// ------------------------ scrapbook shared fields ---------------------------
// Groups and locks are identity, not geometry: they may be absent, but when
// present they must be a plain id/bool so two releases agree on what is locked.
function normalizeGroupId(value) {
  const id = asString(value, 64).trim();
  return id || null;
}

function normalizeUnit(value, fallback = 0) {
  return clamp(value, 0, 1, fallback);
}

function normalizeCrop(input) {
  if (!input || typeof input !== 'object') return null;
  return {
    x: normalizeUnit(input.x, 0),
    y: normalizeUnit(input.y, 0),
    w: clamp(input.w, 0.02, 1, 1),
    h: clamp(input.h, 0.02, 1, 1)
  };
}

function normalizeHotspot(input, index) {
  if (!input || typeof input !== 'object') return null;
  const targetPage = input.targetPage == null ? null : Math.round(clamp(input.targetPage, 1, MAX_HOTSPOT_TARGET, 1));
  const url = asString(input.url, 2048).trim();
  if (targetPage == null && !url && !asString(input.label, 120)) return null;
  return {
    id: input.id ? asString(input.id, 64) : `hot_${index}`,
    x: normalizeUnit(input.x, 0.1),
    y: normalizeUnit(input.y, 0.1),
    w: clamp(input.w, 0.01, 1, 0.3),
    h: clamp(input.h, 0.01, 1, 0.2),
    label: asString(input.label, 120),
    targetPage,
    url: url || null
  };
}

function normalizeHotspots(input) {
  return asArray(input)
    .slice(0, MAX_HOTSPOTS)
    .map(normalizeHotspot)
    .filter(Boolean);
}

function normalizePaperLayer(input, index) {
  if (!input || typeof input !== 'object') return null;
  return {
    id: input.id ? asString(input.id, 64) : `layer_${index}`,
    paper: normalizePaperType(input.paper, 'cream'),
    x: normalizeUnit(input.x, 0.04),
    y: normalizeUnit(input.y, 0.04),
    w: clamp(input.w, 0.1, 1, 0.92),
    h: clamp(input.h, 0.1, 1, 0.9),
    rotation: clamp(input.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(input.zIndex, 0, 1000, 1)),
    opacity: clamp(input.opacity, 0.05, 1, 1),
    torn: Boolean(input.torn),
    tornSeed: Math.round(clamp(input.tornSeed, 0, 100000, 0)),
    shadow: input.shadow === false ? false : true,
    locked: Boolean(input.locked)
  };
}

function normalizePaperLayers(input) {
  return asArray(input)
    .slice(0, MAX_PAPER_LAYERS)
    .map(normalizePaperLayer)
    .filter(Boolean);
}

function normalizeSnap(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    enabled: source.enabled !== false,
    size: clamp(source.size, 0.002, 0.25, 0.02),
    guides: source.guides !== false
  };
}

function normalizeResearchItem(input, index, kind, now) {
  if (!input || typeof input !== 'object') return null;
  const title = asTitle(input.title || input.text, MAX_TITLE);
  if (!title) return null;
  return {
    id: input.id ? asString(input.id, 64) : `${kind}_${index}`,
    kind,
    title,
    detail: asString(input.detail, 4000),
    status: RESEARCH_ITEM_STATUS.includes(input.status) ? input.status : 'open',
    // Provenance is explicit: an AI suggestion can never masquerade as a
    // finding the researcher recorded.
    origin: LINK_ORIGINS.includes(input.origin) ? input.origin : 'user',
    confidence: input.confidence == null ? null : clamp(input.confidence, 0, 1, 0.5),
    page: asNullablePage(input.page),
    targetType: LINK_TARGET_TYPES.includes(input.targetType) ? input.targetType : null,
    targetId: input.targetId ? asString(input.targetId, 120) : null,
    createdAt: asIsoString(input.createdAt, now),
    updatedAt: asIsoString(input.updatedAt, now)
  };
}

function normalizeResearch(input, now) {
  const source = input && typeof input === 'object' ? input : {};
  const mapItems = (value, kind, max) =>
    asArray(value)
      .slice(0, max)
      .map((item, i) => normalizeResearchItem(item, i, kind, now))
      .filter(Boolean);
  return {
    projects: mapItems(source.projects, 'project', MAX_RESEARCH_PROJECTS),
    questions: mapItems(source.questions, 'question', MAX_RESEARCH_QUESTIONS),
    discoveries: mapItems(source.discoveries, 'discovery', MAX_RESEARCH_DISCOVERIES)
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
  const rawW = source.w != null ? source.w : source.width;
  const w = rawW == null ? null : clamp(rawW, 0.05, 1, 0.8);
  return {
    id: source.id ? asString(source.id, 64) : `txt_${index}`,
    style: TEXT_STYLES.includes(source.style) ? source.style : 'body',
    text,
    // Normalised box. A block without one is laid out by the renderer in
    // reading order, which is what a journal typed into linearly wants.
    x: source.x == null ? null : clamp(source.x, 0, 1, 0),
    y: source.y == null ? null : clamp(source.y, 0, 1, 0),
    width: w,
    w,
    h: source.h == null ? null : clamp(source.h, 0.02, 1, 0.2),
    align: ['left', 'center', 'right', 'justify'].includes(source.align) ? source.align : 'left',
    font: asString(source.font, 80) || null,
    fontFamily: FONT_FAMILIES.includes(source.fontFamily) ? source.fontFamily : null,
    size: clamp(source.size, 6, 96, 14),
    color: asColor(source.color, null),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 10)),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked),
    opacity: clamp(source.opacity, 0.05, 1, 1),
    calloutTone: CALLOUT_TONES.includes(source.calloutTone) ? source.calloutTone : 'note',
    listKind: LIST_KINDS.includes(source.listKind) ? source.listKind : null,
    checked: Boolean(source.checked),
    sourceRef: normalizeSourceRef(source.sourceRef),
    timestamp: asIsoString(source.timestamp, null),
    aiGenerated: Boolean(source.aiGenerated)
  };
}

function normalizeText(input) {
  return asArray(input)
    .map(normalizeTextBlock)
    .filter(Boolean);
}

// --------------------------------- tables ----------------------------------

function normalizeTable(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const rows = asArray(source.rows)
    .filter((row) => Array.isArray(row))
    .slice(0, MAX_TABLE_ROWS)
    .map((row) => row.slice(0, MAX_TABLE_COLS).map((cell) => asString(cell, 1000)));
  if (!rows.length) return null;
  return {
    id: source.id ? asString(source.id, 64) : `tbl_${index}`,
    x: clamp(source.x, 0, 1, 0.1),
    y: clamp(source.y, 0, 1, 0.1),
    w: clamp(source.w, 0.05, 1, 0.8),
    h: clamp(source.h, 0.04, 1, 0.25),
    rows,
    headerRow: Boolean(source.headerRow),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 10)),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked),
    opacity: clamp(source.opacity, 0.05, 1, 1),
    style: TABLE_STYLES.includes(source.style) ? source.style : 'default'
  };
}

function normalizeTables(input) {
  return asArray(input)
    .slice(0, MAX_TABLES)
    .map(normalizeTable)
    .filter(Boolean);
}

// ------------------------------ sticky notes -------------------------------

function normalizeStickyNote(input, index) {
  if (!input || typeof input !== 'object') return null;
  const source = input;
  return {
    id: source.id ? asString(source.id, 64) : `note_${index}`,
    text: asString(source.text, 4000),
    color: asColor(source.color, '#fff3a8'),
    x: clamp(source.x, 0, 1, 0.15),
    y: clamp(source.y, 0, 1, 0.15),
    w: clamp(source.w, 0.05, 1, 0.28),
    h: clamp(source.h, 0.05, 1, 0.24),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 20)),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked),
    opacity: clamp(source.opacity, 0.05, 1, 1)
  };
}

function normalizeStickyNotes(input) {
  return asArray(input)
    .slice(0, MAX_STICKY_NOTES)
    .map(normalizeStickyNote)
    .filter(Boolean);
}

// ------------------------------- highlights --------------------------------

function normalizeHighlight(input, index) {
  if (!input || typeof input !== 'object') return null;
  const source = input;
  const rects = asArray(source.rects)
    .filter((r) => r && typeof r === 'object')
    .slice(0, 50)
    .map((r) => ({
      x: clamp(r.x, 0, 1, 0),
      y: clamp(r.y, 0, 1, 0),
      w: clamp(r.w, 0.005, 1, 0.1),
      h: clamp(r.h, 0.005, 1, 0.03)
    }));
  return {
    id: source.id ? asString(source.id, 64) : `hl_${index}`,
    x: clamp(source.x, 0, 1, 0.1),
    y: clamp(source.y, 0, 1, 0.1),
    w: clamp(source.w, 0.01, 1, 0.3),
    h: clamp(source.h, 0.01, 1, 0.04),
    color: asColor(source.color, '#ffe066'),
    opacity: clamp(source.opacity, 0.05, 1, 0.38),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 5)),
    text: asString(source.text, 2000),
    note: asString(source.note, 2000),
    blockId: source.blockId ? asString(source.blockId, 64) : null,
    rects
  };
}

function normalizeHighlights(input) {
  return asArray(input)
    .slice(0, MAX_HIGHLIGHTS)
    .map(normalizeHighlight)
    .filter(Boolean);
}

// ------------------------------- annotations -------------------------------

function normalizeAnnotation(input, index) {
  if (!input || typeof input !== 'object') return null;
  const source = input;
  return {
    id: source.id ? asString(source.id, 64) : `ann_${index}`,
    kind: ANNOTATION_KINDS.includes(source.kind) ? source.kind : 'note',
    text: asString(source.text, 4000),
    x: clamp(source.x, 0, 1, 0.72),
    y: clamp(source.y, 0, 1, 0.15),
    w: clamp(source.w, 0.04, 1, 0.22),
    h: clamp(source.h, 0.03, 1, 0.12),
    color: asColor(source.color, '#e8eef7'),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 15)),
    targetId: source.targetId ? asString(source.targetId, 64) : null,
    createdAt: asIsoString(source.createdAt, null)
  };
}

function normalizeAnnotations(input) {
  return asArray(input)
    .slice(0, MAX_ANNOTATIONS)
    .map(normalizeAnnotation)
    .filter(Boolean);
}

// --------------------------------- shapes ----------------------------------

function normalizeShape(input, index) {
  if (!input || typeof input !== 'object') return null;
  const source = input;
  return {
    id: source.id ? asString(source.id, 64) : `shp_${index}`,
    kind: SHAPE_KINDS.includes(source.kind) ? source.kind : 'rect',
    x: clamp(source.x, 0, 1, 0.2),
    y: clamp(source.y, 0, 1, 0.2),
    w: clamp(source.w, 0.01, 1, 0.25),
    h: clamp(source.h, 0.01, 1, 0.2),
    x2: source.x2 == null ? null : clamp(source.x2, 0, 1, 0.5),
    y2: source.y2 == null ? null : clamp(source.y2, 0, 1, 0.5),
    points: Array.isArray(source.points) ? normalizePoints(source.points) : [],
    color: asColor(source.color, '#23201c'),
    fill: asColor(source.fill, null),
    strokeWidth: clamp(source.strokeWidth, 0.5, 24, 2),
    opacity: clamp(source.opacity, 0.05, 1, 1),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 10)),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked)
  };
}

function normalizeShapes(input) {
  return asArray(input)
    .slice(0, MAX_SHAPES)
    .map(normalizeShape)
    .filter(Boolean);
}

// --------------------------------- embeds ----------------------------------

function normalizeEmbed(input, index) {
  if (!input || typeof input !== 'object') return null;
  const source = input;
  return {
    id: source.id ? asString(source.id, 64) : `emb_${index}`,
    kind: EMBED_KINDS.includes(source.kind) ? source.kind : 'image',
    assetId: asString(source.assetId, 128) || null,
    src: asString(source.src, 4096) || null,
    title: asString(source.title, 200),
    caption: asString(source.caption, 500),
    latex: asString(source.latex, 4000),
    diagramSpec: asString(source.diagramSpec, 10000),
    url: asString(source.url, 2048) || null,
    targetPage: source.targetPage == null ? null : Math.round(clamp(source.targetPage, 1, MAX_PAGES, 1)),
    x: clamp(source.x, 0, 1, 0.15),
    y: clamp(source.y, 0, 1, 0.15),
    w: clamp(source.w, 0.04, 1, 0.5),
    h: clamp(source.h, 0.04, 1, 0.35),
    rotation: clamp(source.rotation, -180, 180, 0),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 10)),
    opacity: clamp(source.opacity, 0.05, 1, 1),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked),
    border: EMBED_BORDERS.includes(source.border) ? source.border : 'none',
    crop: normalizeCrop(source.crop),
    hotspots: normalizeHotspots(source.hotspots),
    linkPage: source.linkPage == null ? null : Math.round(clamp(source.linkPage, 1, MAX_PAGES, 1))
  };
}

function normalizeEmbeds(input) {
  return asArray(input)
    .slice(0, MAX_EMBEDS)
    .map(normalizeEmbed)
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
    w: source.w == null ? null : clamp(source.w, 0.01, 1, 0.2),
    h: source.h == null ? null : clamp(source.h, 0.01, 1, 0.14),
    rotation: clamp(source.rotation, -180, 180, 0),
    color: asColor(source.color, null),
    text: asString(source.text, 120),
    variant: asString(source.variant, 40) || null,
    assetId: asString(source.assetId, 128) || null,
    opacity: clamp(source.opacity, 0.05, 1, 0.95),
    zIndex: Math.round(clamp(source.zIndex, 0, 1000, 30)),
    groupId: normalizeGroupId(source.groupId),
    locked: Boolean(source.locked),
    targetPage: source.targetPage == null ? null : Math.round(clamp(source.targetPage, 1, MAX_PAGES, 1)),
    href: asString(source.href, 2048) || null,
    caption: asString(source.caption, 300)
  };
}

// --------------------------------- pages -----------------------------------

function normalizePage(input, index, format) {
  const source = input && typeof input === 'object' ? input : {};
  const paper = normalizePaper(source.paper);
  // A page may override the document paper: that is how a printed insert or a
  // photograph page sits inside an otherwise ruled journal.
  const background = normalizePaperType(source.background, paper.type);
  const now = new Date().toISOString();
  return {
    id: source.id ? asString(source.id, 64) : `pg_${index + 1}`,
    number: index + 1,
    background,
    paper,
    decorations: normalizeDecorations({ ...(source.decorations || {}) }),
    stickers: asArray(source.stickers).map(normalizeSticker).filter(Boolean).slice(0, 200),
    text: normalizeText(source.text),
    strokes: normalizeStrokes(source.strokes),
    tables: normalizeTables(source.tables),
    stickyNotes: normalizeStickyNotes(source.stickyNotes),
    highlights: normalizeHighlights(source.highlights),
    annotations: normalizeAnnotations(source.annotations),
    shapes: normalizeShapes(source.shapes),
    embeds: normalizeEmbeds(source.embeds),
    // Scrapbook paper stack: independent sheets under the page's own paper.
    layers: normalizePaperLayers(source.layers),
    snap: normalizeSnap(source.snap),
    // Page-level layout provenance: 'hand' means the strokes came from a pen,
    // 'type' means text, 'mixed' means both. The renderer only uses it to pick
    // a default ink colour for new strokes.
    origin: ['hand', 'type', 'mixed', 'import'].includes(source.origin) ? source.origin : 'mixed',
    width: format.width,
    height: format.height,
    tags: normalizeTags(source.tags, MAX_PAGE_TAGS),
    date: asDateString(source.date),
    tasks: normalizeTasks(source.tasks, now),
    habits: normalizeHabits(source.habits, now),
    goals: normalizeGoals(source.goals, now),
    links: normalizeLinks(source.links, now, { includePageFields: true }),
    citations: normalizeCitations(source.citations),
    aiHistory: normalizeAiHistory(source.aiHistory, now),
    createdAt: asIsoString(source.createdAt, now),
    updatedAt: asIsoString(source.updatedAt, now)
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

function normalizePreferences(input, fallbackTheme = 'auto') {
  const source = input && typeof input === 'object' ? input : {};
  const theme = THEMES.includes(source.theme)
    ? source.theme
    : THEMES.includes(fallbackTheme)
      ? fallbackTheme
      : 'auto';
  return {
    theme,
    zoom: clamp(source.zoom, 0.25, 4, 1),
    sidebar: typeof source.sidebar === 'boolean' ? source.sidebar : true
  };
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
  const rawPrefs = source.preferences && typeof source.preferences === 'object' ? source.preferences : {};
  const theme = THEMES.includes(source.theme)
    ? source.theme
    : THEMES.includes(rawPrefs.theme)
      ? rawPrefs.theme
      : 'auto';
  const preferences = normalizePreferences(rawPrefs, theme);

  const now = new Date().toISOString();
  return {
    schema: SCHEMA_VERSION,
    id: source.id ? asString(source.id, 64) : newId('journal'),
    kind: 'journal',
    title: asTitle(source.title, MAX_TITLE) || 'Untitled Journal',
    subtitle: asTitle(source.subtitle, MAX_TITLE),
    author: asTitle(source.author, 120),
    collection: asTitle(source.collection, MAX_COLLECTION) || 'General',
    theme,
    preferences,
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
    notebookType: NOTEBOOK_TYPES.includes(source.notebookType) ? source.notebookType : 'standard',
    tags: normalizeTags(source.tags, MAX_JOURNAL_TAGS),
    collections: normalizeCollections(source.collections),
    references: normalizeReferences(source.references, now),
    links: normalizeLinks(source.links, now),
    research: normalizeResearch(source.research, now),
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
    collection: doc.collection,
    tags: doc.tags,
    theme: doc.theme,
    preferences: doc.preferences,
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
  NOTEBOOK_TYPES,
  REFERENCE_TYPES,
  LINK_TARGET_TYPES,
  TASK_PRIORITIES,
  FONT_FAMILIES,
  CALLOUT_TONES,
  LIST_KINDS,
  TABLE_STYLES,
  SHAPE_KINDS,
  EMBED_KINDS,
  EMBED_BORDERS,
  ANNOTATION_KINDS,
  LINK_ORIGINS,
  RESEARCH_ITEM_STATUS,
  THEMES,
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
  normalizeTables,
  normalizeStickyNotes,
  normalizeHighlights,
  normalizeAnnotations,
  normalizeShapes,
  normalizeEmbeds,
  normalizePaperLayers,
  normalizeHotspots,
  normalizeResearch,
  normalizePreferences,
  normalizeTags,
  normalizeFormat,
  normalizeToc,
  toBookRecord,
  journalBookId,
  journalIdFromBookId,
  newId,
  clamp
};