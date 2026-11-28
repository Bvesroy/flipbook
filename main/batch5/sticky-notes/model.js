/* ============================================================================
   Feature 44 — sticky notes: pure model.

   No I/O, no Electron, no globals. Every value that reaches the database first
   passes through here: coordinates are normalised 0..1 against the ORIGINAL
   page, rich text is reduced to a small HTML allowlist, and the plain-text
   index is derived from that same sanitised HTML so search can never see text
   that would not be rendered.

   The palette mirrors renderer/annotate/model.js (read-only reference) so a
   Batch 5 note can be painted by the existing sticky-note layer without a
   colour translation table.
   ========================================================================== */
'use strict';

const c = require('../contract.js');

const FEATURE = 'sticky-notes';

const ORIGINS = Object.freeze(['private', 'research', 'ai']);
const SUGGESTED_CATEGORIES = Object.freeze([
  'general', 'idea', 'quote', 'question', 'summary', 'todo', 'research', 'reference'
]);

const PASTEL_COLORS = Object.freeze([
  { id: 'cream', label: 'Warm Cream', value: '#faf3e3', ink: '#4a4034' },
  { id: 'beige', label: 'Soft Beige', value: '#f1e7d9', ink: '#4a4034' },
  { id: 'lavender', label: 'Muted Lavender', value: '#e8e3f4', ink: '#403a55' },
  { id: 'blue', label: 'Pale Blue', value: '#e1ecf7', ink: '#31445a' },
  { id: 'sage', label: 'Sage Green', value: '#e4ede1', ink: '#3a493c' },
  { id: 'rose', label: 'Dusty Rose', value: '#f5e3e3', ink: '#573d3f' },
  { id: 'peach', label: 'Light Peach', value: '#fae7da', ink: '#563f32' },
  { id: 'grey', label: 'Soft Grey', value: '#ebebed', ink: '#3e3e43' }
]);

const LIMITS = Object.freeze({
  html: 50000,
  text: 20000,
  tags: 32,
  tag: 80,
  checklist: 500,
  checklistText: 2000,
  category: 80,
  concept: 200,
  title: 200,
  id: 64
});

const DEFAULTS = Object.freeze({
  x: 0.06,
  y: 0.08,
  width: 0.26,
  height: 0.2,
  color: '#faf3e3',
  origin: 'private'
});

const ALLOWED_TAGS = new Set([
  'p', 'div', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's', 'del',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
  'code', 'pre', 'a', 'span'
]);
const VOID_TAGS = new Set(['br', 'hr']);
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript'
]);
// Sentinels protect the small set of tags we rebuilt from raw '<' escaping.
const OPEN = '\u0001';
const CLOSE = '\u0002';

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', colon: ':', tab: ' ',
  sol: '/', newline: ' ', semicolon: ';', exclamation: '!', question: '?', num: '#'
});

function decodeEntities(value) {
  return String(value == null ? '' : value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    const name = String(body).toLowerCase();
    if (name.startsWith('#x')) {
      const code = parseInt(name.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (name.startsWith('#')) {
      const code = parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : whole;
  });
}

/** Only http(s), mailto and same-document anchors can become a live href. */
function safeHref(raw) {
  const decoded = decodeEntities(String(raw == null ? '' : raw)).replace(/[\u0000-\u001f\u007f\s]+/g, '');
  if (!decoded) return null;
  if (/^(https?:\/\/|mailto:|#)/i.test(decoded)) return decoded;
  return null;
}

/**
 * Deterministic allowlist sanitiser. Drops dangerous elements *with their
 * content* (script/style/iframe/...), rebuilds every surviving tag from its
 * name plus a vetted href, and escapes everything else. No dependency needed.
 */
function sanitizeHtml(value) {
  if (value == null) return '';
  let out = String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, LIMITS.html);
  out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  out = out.replace(/<\?[\s\S]*?\?>|<!doctype[^>]*>/gi, '');
  // Paired dangerous elements are removed with their content; an unclosed one
  // is removed with everything after it.
  const paired = new RegExp(`<\\s*(${Array.from(DROP_WITH_CONTENT).join('|')})\\b[^>]*>[\\s\\S]*?<\\s*/\\s*\\1\\s*>`, 'gi');
  const unpaired = new RegExp(`<\\s*/?\\s*(${Array.from(DROP_WITH_CONTENT).join('|')})\\b[^>]*>`, 'gi');
  out = out.replace(paired, '').replace(unpaired, '');
  out = out.replace(/<\s*(\/?)\s*([a-zA-Z][\w:-]*)\s*([^>]*)>/g, (_m, slash, rawName, attrs) => {
    const tag = String(rawName).toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (slash) return `${OPEN}/${tag}${CLOSE}`;
    if (VOID_TAGS.has(tag)) return `${OPEN}${tag}${CLOSE}`;
    if (tag === 'a') {
      const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const raw = match ? (match[1] != null ? match[1] : (match[2] != null ? match[2] : match[3])) : '';
      const href = safeHref(raw);
      return href ? `${OPEN}a href="${escapeHtml(href)}"${CLOSE}` : `${OPEN}a${CLOSE}`;
    }
    return `${OPEN}${tag}${CLOSE}`;
  });
  out = out.replace(/</g, '&lt;').replace(new RegExp(OPEN, 'g'), '<').replace(new RegExp(CLOSE, 'g'), '>');
  return out.slice(0, LIMITS.html);
}

/** Plain-text index derived from the rendered HTML; never from raw input. */
function plainFromHtml(value, options = {}) {
  const breaks = Boolean(options.breaks);
  let out = String(value == null ? '' : value)
    .replace(/<\s*br\s*\/?\s*>/gi, breaks ? '\n' : ' ')
    .replace(/<\s*\/\s*(?:p|div|li|h[1-6]|blockquote|pre|ul|ol)\s*>/gi, breaks ? '\n' : ' ')
    .replace(/<[^>]*>/g, '');
  out = decodeEntities(out).replace(/\r/g, '');
  if (!breaks) return out.replace(/\s+/g, ' ').trim().slice(0, LIMITS.text);
  return out.split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, LIMITS.text);
}

function markdownFromHtml(value) {
  let out = String(value == null ? '' : value)
    .replace(/<\s*a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\s*\/\s*a\s*>/gi,
      (_m, a, b, bare, label) => `${plainFromHtml(label)} (${safeHref(a || b || bare) || ''})`)
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(?:p|div|li|h[1-6]|blockquote|pre|ul|ol)\s*>/gi, '\n')
    .replace(/<\s*h([1-6])\b[^>]*>/gi, (_m, n) => `\n${'#'.repeat(Math.min(6, Math.max(1, Number(n))))} `)
    .replace(/<\s*(?:b|strong)\b[^>]*>/gi, '**').replace(/<\s*\/\s*(?:b|strong)\s*>/gi, '**')
    .replace(/<\s*(?:i|em)\b[^>]*>/gi, '*').replace(/<\s*\/\s*(?:i|em)\s*>/gi, '*')
    .replace(/<\s*code\b[^>]*>/gi, '`').replace(/<\s*\/\s*code\s*>/gi, '`')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(out)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, LIMITS.text);
}

function normalizeColor(value, existing) {
  if (value == null) return existing || DEFAULTS.color;
  const raw = String(value).trim().toLowerCase();
  const byId = PASTEL_COLORS.find((entry) => entry.id === raw);
  if (byId) return byId.value;
  const byValue = PASTEL_COLORS.find((entry) => entry.value === raw);
  if (byValue) return byValue.value;
  return /^#[0-9a-f]{6}$/.test(raw) ? raw : (existing || DEFAULTS.color);
}

function colorInfo(value) {
  const color = normalizeColor(value, DEFAULTS.color);
  return PASTEL_COLORS.find((entry) => entry.value === color) || PASTEL_COLORS[0];
}

function normalizeTags(value, existing = []) {
  if (value == null) return existing.slice();
  let raw;
  if (typeof value === 'string') raw = value.split(/[,\n]/);
  else if (Array.isArray(value)) raw = value;
  else throw c.fail('tags must be an array or comma-separated string', 'EINVAL');
  const seen = new Set();
  const tags = [];
  for (const item of raw) {
    if (item == null || typeof item === 'object') continue;
    const tag = String(item).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, LIMITS.tag);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= LIMITS.tags) break;
  }
  return tags;
}

function normalizeChecklist(value, existing = []) {
  if (value == null) return existing.map((item) => ({ ...item }));
  if (!Array.isArray(value)) throw c.fail('checklist must be an array', 'EINVAL');
  const seen = new Set();
  const out = [];
  for (const item of value.slice(0, LIMITS.checklist)) {
    const raw = item && typeof item === 'object' ? (item.text != null ? item.text : item.label) : item;
    const text = plainFromHtml(raw).slice(0, LIMITS.checklistText);
    if (!text) continue;
    const suppliedId = item && typeof item === 'object' && item.id != null ? String(item.id).slice(0, LIMITS.id) : null;
    const id = suppliedId && !seen.has(suppliedId) ? suppliedId : c.uid('ck');
    seen.add(id);
    out.push({ id, text, done: Boolean(item && typeof item === 'object' && item.done) });
  }
  return out;
}

function normalizeGeometry(input, existing = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const minW = 0.05;
  const minH = 0.05;
  const width = c.clamp(
    source.width != null ? source.width : source.w != null ? source.w : existing.width,
    minW, 1, DEFAULTS.width
  );
  const height = c.clamp(
    source.height != null ? source.height : source.h != null ? source.h : existing.height,
    minH, 1, DEFAULTS.height
  );
  return {
    x: c.clamp(source.x != null ? source.x : existing.x, 0, 1 - width, DEFAULTS.x),
    y: c.clamp(source.y != null ? source.y : existing.y, 0, 1 - height, DEFAULTS.y),
    width,
    height
  };
}

function originOf(value, fallback) {
  if (value == null) return fallback;
  if (!ORIGINS.includes(value)) throw c.fail(`origin must be one of ${ORIGINS.join(', ')}`, 'EINVAL');
  return value;
}

function firstDefined(...values) {
  for (const value of values) if (value != null) return value;
  return undefined;
}

/**
 * Identity is descriptive, not a command: a persisted id may be a legacy
 * string token (e.g. "n_test") as well as an integer primary key. Normalizing
 * must never throw on either, otherwise a round-trip cannot be idempotent.
 */
function safeId(value) {
  if (value == null) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  const s = String(value).trim().slice(0, LIMITS.id);
  return s || null;
}

/**
 * The canonical record. `existing` is a hydrated record (or null); `input` is
 * a partial patch. Unknown fields are dropped, numbers are clamped, and text
 * fields authored by a user set `userEdited` — the flag the AI guard reads.
 */
function normalizeNote(input, existing = null, options = {}) {
  if (input != null && typeof input !== 'object') throw c.fail('note must be an object', 'EINVAL');
  const src = input || {};
  const fromDb = Boolean(options.fromDb);
  const touchesText = ['html', 'body', 'text', 'checklist', 'checklistItems']
    .some((key) => Object.prototype.hasOwnProperty.call(src, key));

  let origin;
  try {
    origin = originOf(src.origin, existing ? existing.origin : DEFAULTS.origin);
  } catch (err) {
    if (!fromDb) throw err;
    origin = DEFAULTS.origin;
  }

  let html;
  if (src.html != null || src.body != null) html = sanitizeHtml(firstDefined(src.html, src.body));
  else if (typeof src.text === 'string') html = `<p>${escapeHtml(src.text)}</p>`;
  else html = existing ? (existing.html || '') : '';

  const checklist = normalizeChecklist(
    firstDefined(src.checklist, src.checklistItems),
    existing ? existing.checklist : []
  );
  const tags = normalizeTags(src.tags, existing ? existing.tags : []);
  const userEdited = Object.prototype.hasOwnProperty.call(src, 'userEdited')
    ? Boolean(src.userEdited)
    : (touchesText && origin !== 'ai') || (existing ? Boolean(existing.userEdited) : false);

  const passageInput = firstDefined(src.passage, src.pageRef, src.location);
  let passage = existing ? existing.passage || null : null;
  if (passageInput != null) passage = c.parsePageRef(passageInput);
  else if (Object.prototype.hasOwnProperty.call(src, 'passage') && src.passage == null) passage = null;

  const bookId = c.asId(firstDefined(src.bookId, passage ? passage.bookId : undefined,
    existing ? existing.bookId : undefined), 'bookId');
  const page = Math.round(c.clamp(
    firstDefined(src.page, passage ? passage.page : undefined, existing ? existing.page : undefined),
    1, 1000000, 1
  ));

  const geomSource = {};
  if (!Object.prototype.hasOwnProperty.call(src, 'x') &&
      !Object.prototype.hasOwnProperty.call(src, 'y') &&
      !Object.prototype.hasOwnProperty.call(src, 'width') &&
      !Object.prototype.hasOwnProperty.call(src, 'height') &&
      !Object.prototype.hasOwnProperty.call(src, 'w') &&
      !Object.prototype.hasOwnProperty.call(src, 'h') &&
      passage && passage.rect) {
    geomSource.x = passage.rect.x;
    geomSource.y = passage.rect.y;
    geomSource.width = passage.rect.w;
    geomSource.height = passage.rect.h;
  } else {
    Object.assign(geomSource, src);
  }
  const geometry = normalizeGeometry(geomSource, existing || DEFAULTS);

  const conceptRaw = firstDefined(src.conceptId,
    src.concept && typeof src.concept === 'object' ? src.concept.id : src.concept,
    existing ? existing.conceptId : undefined);
  const conceptId = c.asString(conceptRaw, 'conceptId', LIMITS.concept);

  const linkRaw = firstDefined(src.linkedBookId, src.bookLink,
    existing ? existing.linkedBookId : undefined);
  const linkedBookId = c.asId(linkRaw && typeof linkRaw === 'object' ? linkRaw.bookId : linkRaw, 'linkedBookId');
  const linkedPage = Math.round(c.clamp(
    firstDefined(src.linkedPage,
      linkRaw && typeof linkRaw === 'object' ? linkRaw.page : undefined,
      existing ? existing.linkedPage : undefined),
    1, 1000000, 1
  ));

  const categoryRaw = Object.prototype.hasOwnProperty.call(src, 'category')
    ? src.category : (existing ? existing.category : undefined);
  const idRaw = fromDb ? src.id : firstDefined(src.id, existing ? existing.id : undefined);

  return {
    id: safeId(idRaw),
    bookId,
    page,
    ...geometry,
    color: normalizeColor(src.color, existing ? existing.color : DEFAULTS.color),
    html,
    text: plainFromHtml(html),
    checklist,
    tags,
    category: c.asString(categoryRaw, 'category', LIMITS.category),
    origin,
    hidden: Object.prototype.hasOwnProperty.call(src, 'hidden') ? Boolean(src.hidden) : (existing ? Boolean(existing.hidden) : false),
    minimized: Object.prototype.hasOwnProperty.call(src, 'minimized') ? Boolean(src.minimized) : (existing ? Boolean(existing.minimized) : false),
    userEdited,
    passage,
    conceptId,
    linkedBookId,
    linkedPage,
    createdAt: firstDefined(src.createdAt, src.created_at, existing ? existing.createdAt : undefined) || c.now(),
    updatedAt: firstDefined(src.updatedAt, src.updated_at, existing ? existing.updatedAt : undefined) || c.now()
  };
}

/** Map a database row (snake_case + JSON columns) to the canonical record. */
function hydrateRow(row) {
  if (!row) return null;
  const input = {
    id: row.id,
    bookId: row.book_id,
    page: row.page,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    color: row.color,
    html: row.html,
    text: row.text,
    checklist: c.asJson(row.checklist_json, []),
    tags: c.asJson(row.tags_json, []),
    category: row.category,
    origin: row.origin,
    hidden: Boolean(row.hidden),
    minimized: Boolean(row.minimized),
    userEdited: Boolean(row.user_edited),
    passage: c.asJson(row.passage_json, null),
    conceptId: row.concept_id,
    linkedBookId: row.linked_book_id,
    linkedPage: row.linked_page,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  return normalizeNote(input, null, { fromDb: true });
}

/** Resolve the four measured edges of whatever page box the caller sees. */
function pageBox(pageRect) {
  const rect = pageRect && typeof pageRect === 'object' ? pageRect : {};
  const left = Number(rect.left != null ? rect.left : rect.x);
  const top = Number(rect.top != null ? rect.top : rect.y);
  const width = Number(rect.width != null ? rect.width : rect.w);
  const height = Number(rect.height != null ? rect.height : rect.h);
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw c.fail('pageRect needs a finite origin and positive width/height', 'EINVAL');
  }
  return { left, top, width, height };
}

/** Stored normalized point -> screen point in the supplied (possibly zoomed) box. */
function toScreenPos(nx, ny, pageRect) {
  const x = Number(nx);
  const y = Number(ny);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw c.fail('normalized coordinates must be finite', 'EINVAL');
  }
  const box = pageBox(pageRect);
  return { x: box.left + x * box.width, y: box.top + y * box.height };
}

/** Screen point in any zoomed box -> the SAME stored normalized point. */
function toPagePos(sx, sy, pageRect) {
  const x = Number(sx);
  const y = Number(sy);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw c.fail('screen coordinates must be finite', 'EINVAL');
  }
  const box = pageBox(pageRect);
  return { x: (x - box.left) / box.width, y: (y - box.top) / box.height };
}

/**
 * Project a normalised note onto a measured page box. The caller supplies
 * whatever box it currently sees (original-page pixels or a zoomed CSS rect);
 * no zoom factor is stored, so the anchor is identical at every zoom level.
 */
function projectGeometry(note, pageRect) {
  if (!note) throw c.fail('note is required', 'EINVAL');
  const rect = pageRect && typeof pageRect === 'object' ? pageRect : {};
  const left = Number(rect.left != null ? rect.left : rect.x);
  const top = Number(rect.top != null ? rect.top : rect.y);
  const width = Number(rect.width != null ? rect.width : rect.w);
  const height = Number(rect.height != null ? rect.height : rect.h);
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw c.fail('pageRect needs a finite origin and positive width/height', 'EINVAL');
  }
  return {
    left: left + note.x * width,
    top: top + note.y * height,
    width: note.width * width,
    height: note.height * height,
    right: left + (note.x + note.width) * width,
    bottom: top + (note.y + note.height) * height
  };
}

function excerpt(text, query, radius = 60) {
  const haystack = String(text || '');
  const needle = String(query || '');
  const at = needle ? haystack.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (at === -1) return haystack.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  return haystack.slice(start, at + needle.length + radius);
}

/** Journal / research-notebook payloads. No journal file is written here. */
function buildConversion(note, target = 'journal', options = {}) {
  if (!note) throw c.fail('note is required', 'EINVAL');
  const title = plainFromHtml(note.html).slice(0, LIMITS.title) || 'Sticky note';
  const paragraphs = plainFromHtml(note.html, { breaks: true }).split('\n').filter(Boolean);
  const checklistLines = note.checklist.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`);
  const markdown = [
    `# ${title}`,
    '',
    markdownFromHtml(note.html),
    checklistLines.length ? '\n## Checklist\n' + checklistLines.join('\n') : '',
    note.tags.length ? `\nTags: ${note.tags.map((tag) => `#${tag}`).join(' ')}` : ''
  ].filter(Boolean).join('\n').slice(0, LIMITS.text * 2);
  const provenance = {
    feature: FEATURE,
    noteId: note.id,
    origin: note.origin,
    aiGenerated: note.origin === 'ai',
    userEdited: Boolean(note.userEdited),
    conceptId: note.conceptId,
    passage: note.passage,
    linkedBookId: note.linkedBookId,
    linkedPage: note.linkedPage,
    tags: note.tags.slice(),
    convertedAt: options.now || c.now()
  };
  if (target === 'research' || target === 'research-notebook') {
    return { kind: 'research-notebook', title, markdown, provenance };
  }
  const blocks = paragraphs.map((text) => ({ style: 'body', text }));
  if (note.passage && note.passage.quote) {
    blocks.push({ style: 'quote', text: note.passage.quote });
  }
  if (checklistLines.length) blocks.push({ style: 'list', text: checklistLines.join('\n') });
  return {
    kind: 'journal',
    title,
    format: { preset: 'a5' },
    paper: { type: 'ruled' },
    pageCount: 1,
    pages: [{ text: blocks, decorations: { pageNumbers: true } }],
    provenance
  };
}

module.exports = {
  FEATURE,
  ORIGINS,
  SUGGESTED_CATEGORIES,
  PASTEL_COLORS,
  LIMITS,
  DEFAULTS,
  escapeHtml,
  decodeEntities,
  safeHref,
  sanitizeHtml,
  plainFromHtml,
  markdownFromHtml,
  normalizeColor,
  colorInfo,
  normalizeTags,
  normalizeChecklist,
  normalizeGeometry,
  normalizeNote,
  hydrateRow,
  pageBox,
  toScreenPos,
  toPagePos,
  projectGeometry,
  excerpt,
  buildConversion
};
