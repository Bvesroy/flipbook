/* ============================================================================
   Anna's Archive: the book detail page parser.

   The search page gives a card. The detail page (`/md5/<hash>`) is where a
   record says who published it, when, with which ISBN, in which language, how
   long it is, and what the file actually contains. That page is HTML too, and
   the same two rules apply as in `parse.js`:

     - nothing is trusted, so every field is returned raw-ish and the service
       sanitises it before it reaches the database or the renderer;
     - nothing is invented. A field the page did not state is `null`, not '' and
       certainly not a guess. A book with no stated publisher must render with
       no publisher line rather than a plausible-looking wrong one.

   The page is semi-structured rather than schema'd, so extraction is by shape:
   a labelled row ("Publisher: Penguin"), a link with the author icon, a
   description block, a cover image. Any of those failing costs exactly that
   one field.
   ========================================================================== */

const {
  parseHtml,
  findAll,
  findFirst,
  closest,
  attr,
  classAttr,
  textOf,
  hasClass,
  resolveUrl,
  parseMetaLine
} = require('./parse');

/**
 * Labels the detail page prints for the fields Flipbook stores.
 * Keyed by the normalised label text (lowercase, no trailing colon).
 */
const LABELS = new Map([
  ['publisher', 'publisher'],
  ['publishers', 'publisher'],
  ['publication year', 'year'],
  ['year', 'year'],
  ['published', 'year'],
  ['isbn', 'isbn'],
  ['isbn-10', 'isbn'],
  ['isbn-13', 'isbn'],
  ['language', 'language'],
  ['pages', 'pages'],
  ['page count', 'pages'],
  ['number of pages', 'pages'],
  ['file size', 'sizeLabel'],
  ['filesize', 'sizeLabel'],
  ['file format', 'format'],
  ['format', 'format'],
  ['md5', 'md5'],
  ['authors', 'authors'],
  ['author', 'authors'],
  ['title', 'title'],
  ['series', 'series'],
  ['edition', 'edition']
]);

/** A label row: "Publisher : Penguin Random House". */
const LABEL_PATTERN = /^([A-Za-z][A-Za-z0-9 /-]{1,24})\s*:\s*(.+)$/;

function collapse(value) {
  return String(value == null ? '' : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cap(value, max = 4000) {
  const text = collapse(value);
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The largest heading the page uses for the book title. */
function findTitle(tree) {
  const heading = findFirst(tree, (node) => node.tag === 'h1');
  const fromHeading = heading ? collapse(textOf(heading)) : '';
  if (fromHeading) return fromHeading;

  // Some layouts drop the h1 and keep the title in the metadata group.
  const marked = findFirst(tree, (node) => {
    const cls = classAttr(node);
    return node.tag === 'div' && (cls.includes('text-2xl') || cls.includes('text-3xl')) && !cls.includes('italic');
  });
  return marked ? collapse(textOf(marked)) : '';
}

/**
 * Author names.
 * The author icon (`mdi--user-edit`) precedes the anchor on a search card and on
 * the detail page, so the anchors it sits next to are the authors.
 */
function findAuthors(tree) {
  const out = [];
  const seen = new Set();
  for (const icon of findAll(tree, (node) => {
    const cls = classAttr(node);
    return cls.includes('mdi--user-edit') || cls.includes('mdi--account');
  })) {
    const link = closest(icon, (node) => node.tag === 'a');
    if (!link) continue;
    const name = collapse(textOf(link));
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out.slice(0, 12);
}

/** The description block. Prefer an explicitly marked one over "the longest div". */
function findDescription(tree) {
  const explicit = findFirst(tree, (node) => {
    const cls = classAttr(node);
    return node.tag === 'div' && (cls.includes('js-md5-top-box-description') || cls.includes('book-description'));
  });
  if (explicit) return cap(textOf(explicit), 6000);

  // Fallback: the longest text block that is prose rather than a metadata row.
  let best = '';
  for (const node of findAll(tree, (n) => n.tag === 'div' && n.attrs)) {
    const text = collapse(textOf(node));
    if (text.length < 120 || text.length <= best.length) continue;
    if (!/[.!?]\s/.test(text)) continue;
    if (LABEL_PATTERN.test(text.slice(0, 60))) continue;
    best = text;
  }
  return cap(best, 6000);
}

/** The cover image: a real image, never the site's own icon sprites. */
function findCover(tree, baseUrl) {
  const byIcon = findAll(tree, (node) => node.tag === 'img').filter((img) => {
    const cls = classAttr(img);
    if (cls.includes('icon')) return false;
    const src = attr(img, 'src') || attr(img, 'data-src');
    if (!src) return false;
    return /cover|covers|img/i.test(src);
  });
  const likely = byIcon.find((img) => /covers?/i.test(attr(img, 'src') || attr(img, 'data-src'))) || byIcon[0] || null;
  if (!likely) return null;
  return resolveUrl(attr(likely, 'src') || attr(likely, 'data-src'), baseUrl);
}

/**
 * Scan leaf elements for `Label: value` rows.
 * Leaf-only so a wrapper that contains the whole page cannot claim a label.
 */
function readLabelRows(tree) {
  const fields = Object.create(null);
  for (const node of findAll(tree, (n) => n.tag === 'div' || n.tag === 'p' || n.tag === 'li' || n.tag === 'span')) {
    const hasElementChild = (node.children || []).some((child) => child.tag !== '#text');
    if (hasElementChild) continue;
    const text = collapse(textOf(node));
    if (!text || text.length > 600) continue;
    const match = LABEL_PATTERN.exec(text);
    if (!match) continue;
    const key = LABELS.get(match[1].toLowerCase().trim());
    if (!key || fields[key]) continue;
    const value = collapse(match[2]);
    if (value) fields[key] = value;
  }
  return fields;
}

/**
 * File formats offered by this record.
 * The download region prints one badge per available file; only allowlisted
 * format tokens are collected, so an unrelated word cannot become a format.
 */
const FORMAT_TOKENS = new Set([
  'pdf', 'epub', 'mobi', 'azw', 'azw3', 'azw4', 'djvu', 'djv', 'fb2', 'cbz',
  'cbr', 'cb7', 'cbt', 'txt', 'rtf', 'doc', 'docx', 'odt', 'html', 'htm',
  'lit', 'pdb', 'chm', 'zip', 'rar'
]);

function findFormats(tree) {
  const found = [];
  const seen = new Set();
  for (const node of findAll(tree, (n) => n.tag === 'div' || n.tag === 'span' || n.tag === 'a' || n.tag === 'li')) {
    const hasElementChild = (node.children || []).some((child) => child.tag !== '#text');
    if (hasElementChild) continue;
    const text = collapse(textOf(node)).toLowerCase().replace(/^\./, '');
    if (!FORMAT_TOKENS.has(text) || seen.has(text)) continue;
    seen.add(text);
    found.push(text);
  }
  return found.slice(0, 12);
}

/**
 * Parse a detail page.
 *
 * @param {string} html   the `/md5/<hash>` page
 * @param {string} baseUrl the mirror the page came from
 * @param {string} [md5]  the hash the caller asked for, echoed back as identity
 * @returns {{ md5:string|null, title:string, authors:string[], publisher:?string,
 *             year:?number, isbn:?string, language:?string, pages:?number,
 *             sizeLabel:?string, sizeBytes:?number, format:?string,
 *             description:string, coverUrl:?string, formats:string[],
 *             metaSegments:string[], parsed:boolean }}
 */
function parseDetailPage(html, baseUrl = 'https://annas-archive.gd', md5 = null) {
  const tree = parseHtml(html);
  const fields = readLabelRows(tree);

  const title = findTitle(tree) || fields.title || '';
  const authors = findAuthors(tree);
  if (!authors.length && fields.authors) {
    for (const name of fields.authors.split(/\s*[;,]\s*/)) {
      const clean = collapse(name);
      if (clean) authors.push(clean);
    }
  }

  const meta = parseMetaLine(fields.sizeLabel ? `${fields.sizeLabel}` : '');
  const language = fields.language ? cap(fields.language, 40) : null;
  const yearValue = fields.year ? parseInt(String(fields.year).replace(/[^\d]/g, ''), 10) : null;
  const pagesValue = fields.pages ? parseInt(String(fields.pages).replace(/[^\d]/g, ''), 10) : null;

  const formats = findFormats(tree);
  const formatFromLabel = fields.format ? collapse(fields.format).toLowerCase() : null;

  return {
    md5: (fields.md5 && /^[a-f0-9]{32}$/i.test(fields.md5) ? fields.md5.toLowerCase() : null) || md5 || null,
    title: cap(title, 400),
    authors: authors.slice(0, 12),
    publisher: fields.publisher ? cap(fields.publisher, 200) : null,
    year: Number.isFinite(yearValue) && yearValue >= 1000 && yearValue <= new Date().getFullYear() + 1 ? yearValue : null,
    isbn: fields.isbn ? cap(fields.isbn, 40) : null,
    language,
    pages: Number.isFinite(pagesValue) && pagesValue > 0 && pagesValue < 100000 ? pagesValue : null,
    sizeLabel: fields.sizeLabel ? cap(fields.sizeLabel, 40) : null,
    sizeBytes: meta.sizeBytes,
    format: formatFromLabel && FORMAT_TOKENS.has(formatFromLabel) ? formatFromLabel : null,
    description: findDescription(tree),
    coverUrl: findCover(tree, baseUrl),
    formats,
    metaSegments: meta.segments,
    // A page that yielded nothing recognisable is reported as unparsed rather
    // than as a record with empty strings: the UI can then say "the mirror did
    // not return a readable detail page" instead of showing a blank panel.
    parsed: !!(title || fields.publisher || fields.isbn || fields.year || formats.length)
  };
}

module.exports = {
  parseDetailPage,
  FORMAT_TOKENS,
  LABELS
};
