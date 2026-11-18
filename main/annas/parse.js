/* ============================================================================
   Anna's Archive: search-result HTML parser.

   Anna's Archive publishes no search API. The only machine-readable surface is
   the HTML of the search page, so this module turns that page into records and
   does nothing else: no network, no filesystem, no clock. That is deliberate —
   a parser is the part most likely to break when the site changes, so it is the
   part that must be testable in isolation against a saved page.

   The implementation is Flipbook's own. It is not a port of any other client's
   source: it targets the same documented anchors (a title link pointing at
   /md5/<hash>, a cover slot, an author icon, a metadata line separated by
   middots) and degrades to nulls rather than guessing. A card that cannot be
   understood is skipped, never invented.

   Two rules run through the whole file:

     - one malformed card must not poison the others, so every field is
       extracted inside the card's own subtree;
     - nothing here is trusted, so the caller sanitises the output before it is
       stored or displayed (main/annas/sanitize.js).
   ========================================================================== */

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr'
]);

/** Elements whose content is not markup and must not be tokenised. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'noscript', 'template']);

const TAG_PATTERN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9:_-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·',
  hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“',
  rdquo: '”', copy: '©', shy: ''
};

/** Decode the entities that appear in real search pages. */
function decodeEntities(text) {
  if (!text || text.indexOf('&') === -1) return text;
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch (_) {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

function parseAttributes(raw) {
  const attrs = Object.create(null);
  if (!raw) return attrs;
  ATTR_PATTERN.lastIndex = 0;
  let match;
  while ((match = ATTR_PATTERN.exec(raw)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
    // First occurrence wins: a duplicated attribute is a parsing quirk, not an
    // instruction to override the one the page already gave.
    if (!(name in attrs)) attrs[name] = value === undefined ? '' : decodeEntities(value);
  }
  return attrs;
}

/**
 * Build a light element tree.
 *
 * A full HTML5 tree builder (implicit tbody, foster parenting, …) is not needed
 * for one page shape, and a regex-per-field approach cannot answer "is this
 * author inside *this* card?" — which is the question that keeps one result from
 * borrowing another's metadata. A stack-based tree gives exactly that and
 * nothing more.
 */
function parseHtml(html, { maxNodes = 400000 } = {}) {
  const source = String(html == null ? '' : html);
  const root = { tag: '#root', attrs: Object.create(null), children: [], parent: null };
  const stack = [root];
  let nodes = 0;
  let cursor = 0;

  const pushText = (text) => {
    if (!text) return;
    const decoded = decodeEntities(text);
    if (!decoded) return;
    const parent = stack[stack.length - 1];
    const last = parent.children[parent.children.length - 1];
    if (last && last.tag === '#text') {
      last.text += decoded;
      return;
    }
    parent.children.push({ tag: '#text', text: decoded, parent });
    nodes += 1;
  };

  TAG_PATTERN.lastIndex = 0;
  let match;
  while ((match = TAG_PATTERN.exec(source)) !== null) {
    if (nodes > maxNodes) break;
    if (match.index > cursor) pushText(source.slice(cursor, match.index));
    cursor = TAG_PATTERN.lastIndex;

    // A comment matched the first alternative: nothing to build.
    if (match[0].startsWith('<!--')) continue;

    const closing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrs = closing ? Object.create(null) : parseAttributes(match[3]);

    if (closing) {
      // Pop to the matching open element. Unmatched closes are ignored, which
      // is what a browser does too.
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const parent = stack[stack.length - 1];
    const node = { tag, attrs, children: [], parent };
    parent.children.push(node);
    nodes += 1;

    if (VOID_ELEMENTS.has(tag)) continue;

    if (RAW_TEXT_ELEMENTS.has(tag)) {
      // Skip the raw payload entirely: JS in a page is not content, and letting
      // the tokeniser walk through it invites false tags from string literals.
      const closeRe = new RegExp(`</${tag}\\s*>`, 'ig');
      closeRe.lastIndex = cursor;
      const closeMatch = closeRe.exec(source);
      cursor = closeMatch ? closeMatch.index + closeMatch[0].length : source.length;
      TAG_PATTERN.lastIndex = cursor;
      continue;
    }

    stack.push(node);
  }

  if (cursor < source.length) pushText(source.slice(cursor));
  return root;
}

// ---------------------------------------------------------------- tree queries

function classAttr(node) {
  if (!node || !node.attrs) return '';
  return node.attrs.class || '';
}

function hasClass(node, name) {
  const raw = classAttr(node);
  if (!raw) return false;
  return raw.split(/\s+/).includes(name);
}

function classTokenMatching(node, needle) {
  const raw = classAttr(node);
  if (!raw) return false;
  return raw.split(/\s+/).some((token) => token.includes(needle));
}

function attr(node, name) {
  if (!node || !node.attrs) return '';
  const value = node.attrs[name] === undefined ? node.attrs[name.toLowerCase()] : node.attrs[name];
  return typeof value === 'string' ? value : '';
}

function textOf(node) {
  if (!node) return '';
  if (node.tag === '#text') return node.text || '';
  const parts = [];
  for (const child of node.children || []) {
    if (child.tag === '#text') parts.push(child.text || '');
    else parts.push(` ${textOf(child)} `);
  }
  return parts.join('');
}

function closest(node, predicate) {
  let current = node;
  while (current && current.tag !== '#root') {
    if (predicate(current)) return current;
    current = current.parent;
  }
  return null;
}

function findAll(node, predicate, out = []) {
  for (const child of node.children || []) {
    if (child.tag === '#text') continue;
    if (predicate(child)) out.push(child);
    findAll(child, predicate, out);
  }
  return out;
}

function findFirst(node, predicate) {
  for (const child of node.children || []) {
    if (child.tag === '#text') continue;
    if (predicate(child)) return child;
    const deeper = findFirst(child, predicate);
    if (deeper) return deeper;
  }
  return null;
}

/** True when the element has no element children (a leaf of the tree). */
function isLeaf(node) {
  return !(node.children || []).some((child) => child.tag !== '#text');
}

// ------------------------------------------------------------ field extraction

const LANGUAGE_SEGMENT = /^[A-Za-z][A-Za-z ()'’.-]*\s*\[[a-z]{2}(?:-[a-z]{2,4})?\]$/i;
const SIZE_SEGMENT = /^(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB|TB)$/i;
const YEAR_SEGMENT = /^(1[5-9]\d{2}|20\d{2})$/;
const CONTENT_EMOJI = /^(📕|📘|📗|📄|📰|🗞️|🗞|🎶|🎬|🖼️|🖼|📦)/u;

const UNIT_BYTES = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

/**
 * Pull the fields out of "English [en] · EPUB · 0.4MB · 2014 · 📕 Book (fiction)".
 *
 * The segments are scanned rather than indexed because a card with an extra
 * leading field must not shift every other field by one. A token is a format
 * only when it *starts* with a letter — that is what keeps the year and the file
 * size from matching — and digits are allowed after the first character so
 * `azw3` and `fb2` survive.
 */
function parseMetaLine(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  const out = {
    format: null,
    sizeBytes: null,
    sizeLabel: null,
    year: null,
    language: null,
    contentType: null,
    segments: []
  };
  if (!text) return out;

  for (const piece of text.split('·')) {
    const segment = piece.trim();
    if (!segment) continue;
    out.segments.push(segment);

    const size = SIZE_SEGMENT.exec(segment);
    if (size && out.sizeBytes == null) {
      const value = parseFloat(size[1].replace(',', '.'));
      const unit = size[2].toUpperCase();
      if (Number.isFinite(value)) {
        out.sizeBytes = Math.round(value * UNIT_BYTES[unit]);
        out.sizeLabel = segment;
      }
      continue;
    }

    if (YEAR_SEGMENT.test(segment) && out.year == null) {
      out.year = parseInt(segment, 10);
      continue;
    }

    if (LANGUAGE_SEGMENT.test(segment) && out.language == null) {
      const match = /\[([a-z]{2}(?:-[a-z]{2,4})?)\]/i.exec(segment);
      out.language = match ? match[1].toLowerCase() : segment.replace(/\s*\[[^\]]*\]\s*$/, '').trim() || null;
      continue;
    }

    if (CONTENT_EMOJI.test(segment) && !out.contentType) {
      out.contentType = segment.replace(CONTENT_EMOJI, '').trim() || null;
      continue;
    }

    if (out.format == null) {
      const token = segment.toLowerCase().replace(/-/g, '');
      const bracketed = /[[\]()]/.test(segment);
      if (!bracketed && /^[a-z][a-z0-9]{0,5}$/.test(token) && token.length <= 6) {
        out.format = token;
      }
    }
  }

  return out;
}

/** The element that visibly carries the metadata line. */
function findMetaNode(card) {
  const explicit = findFirst(card, (node) => {
    const raw = classAttr(node);
    return node.tag === 'div' && raw.includes('font-semibold') && raw.includes('text-sm') && raw.includes('leading-[1.2]');
  });
  if (explicit) return explicit;

  // Fallback for a class rename: the deepest div whose text looks like the
  // middot-separated metadata line. Deepest, so a wrapper holding every card's
  // text cannot win.
  let best = null;
  for (const node of findAll(card, (n) => n.tag === 'div')) {
    const text = textOf(node);
    if (!text.includes('·')) continue;
    if (!/\d+\s*(?:KB|MB|GB)/i.test(text)) continue;
    if (!isLeaf(node)) continue;
    best = node;
  }
  return best;
}

function findAuthorNode(card) {
  const icon = findFirst(card, (node) => classTokenMatching(node, 'mdi--user-edit'));
  if (icon) {
    const link = closest(icon, (node) => node.tag === 'a');
    if (link) return link;
  }
  // Fallback: an author link is a search link sitting in the card body.
  const link = findFirst(card, (node) => {
    if (node.tag !== 'a') return false;
    const href = attr(node, 'href');
    if (!href.startsWith('/search')) return false;
    return textOf(node).trim().length > 1;
  });
  return link || null;
}

function findCoverNode(card) {
  const slot = findFirst(card, (node) => {
    const id = attr(node, 'id');
    return id.startsWith('list_cover_aarecord_id') || attr(node, 'data-cover') === '1';
  });
  if (slot) {
    const img = findFirst(slot, (node) => node.tag === 'img');
    if (img) return img;
  }
  // No cover slot: accept a cover-shaped image inside the card, but not one
  // that is part of the site chrome (icons are svg and carry a class marker).
  return findFirst(card, (node) => node.tag === 'img' && !classTokenMatching(node, 'icon'));
}

/** Resolve a src that may be absolute, root-relative, or protocol-relative. */
function resolveUrl(value, baseUrl) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  try {
    return new URL(raw, baseUrl).toString();
  } catch (_) {
    return null;
  }
}

function isResultAnchor(node) {
  if (node.tag !== 'a') return false;
  if (!hasClass(node, 'js-vim-focus')) return false;
  const href = attr(node, 'href');
  return href.startsWith('/md5/') || href.startsWith('https://') && href.includes('/md5/');
}

/** The card root is the ancestor that wraps the whole result. */
function cardFor(anchor) {
  const marked = closest(anchor, (node) => hasClass(node, 'flex') && hasClass(node, 'pt-3'));
  if (marked) return marked;
  // Fallback: climb a bounded number of levels and take the first ancestor that
  // also holds the cover slot or a metadata line. Bounded so a broken page
  // cannot hand back the document body as "the card".
  let node = anchor.parent;
  for (let depth = 0; depth < 6 && node; depth += 1) {
    const holdsCover = !!findFirst(node, (n) => attr(n, 'id').startsWith('list_cover_aarecord_id'));
    const holdsMeta = !!findFirst(node, (n) => {
      const raw = classAttr(n);
      return raw.includes('font-semibold') && raw.includes('text-sm');
    });
    if (holdsCover || holdsMeta) return node;
    node = node.parent;
  }
  return anchor.parent || anchor;
}

function md5FromHref(href) {
  const match = /\/md5\/([^/?#]+)/.exec(String(href || ''));
  if (!match) return null;
  const candidate = match[1].toLowerCase();
  return /^[a-f0-9]{32}$/.test(candidate) ? candidate : null;
}

/**
 * Parse a search page into result records.
 * @param {string} html  the search page
 * @param {string} baseUrl  the mirror the page came from, e.g. https://annas-archive.gd
 * @returns {Array<object>} one record per well-formed result card
 */
function parseSearchResults(html, baseUrl = 'https://annas-archive.gd') {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const tree = parseHtml(html);
  const anchors = findAll(tree, isResultAnchor);
  const results = [];
  const seen = new Set();

  for (const anchor of anchors) {
    const href = attr(anchor, 'href');
    const md5 = md5FromHref(href);
    // A mirror-controlled value that does not hash to 32 hex digits never
    // becomes an identifier; it is also the value that authorises a download.
    if (!md5 || seen.has(md5)) continue;
    seen.add(md5);

    const card = cardFor(anchor);
    const metaNode = findMetaNode(card);
    const meta = metaNode ? parseMetaLine(textOf(metaNode)) : parseMetaLine('');
    const authorNode = findAuthorNode(card);
    const coverNode = findCoverNode(card);

    // The visible title is the anchor text. Pages sometimes append a series
    // name in a second span; both belong to the title, so the anchor's whole
    // text is used and whitespace is collapsed.
    const title = textOf(anchor).replace(/\s+/g, ' ').trim();

    results.push({
      md5,
      title,
      author: authorNode ? textOf(authorNode).replace(/\s+/g, ' ').trim() : '',
      format: meta.format,
      sizeBytes: meta.sizeBytes,
      sizeLabel: meta.sizeLabel,
      year: meta.year,
      language: meta.language,
      contentType: meta.contentType,
      downloads: null,
      coverUrl: coverNode ? resolveUrl(attr(coverNode, 'src') || attr(coverNode, 'data-src'), base) : null,
      sourceUrl: `${base}/md5/${md5}`,
      metaSegments: meta.segments
    });
  }

  return results;
}

/**
 * The total number of results the page claims to have, when it says so.
 * Used only to decide whether a "next page" control makes sense; null means the
 * page did not state a count and the app must not invent one.
 */
function parseResultCount(html) {
  const tree = parseHtml(html);
  const text = textOf(tree).replace(/\s+/g, ' ');
  const match = /([\d][\d,.\s]{0,12})\s+(?:results?|hits)\b/i.exec(text);
  if (!match) return null;
  const n = parseInt(match[1].replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

/** `/dyn/md5/inline_info/<md5>` answers with `{ downloads_total: "15432" }`. */
function parseDownloadCount(payload) {
  let data = payload;
  if (typeof payload === 'string') {
    try {
      data = JSON.parse(payload);
    } catch (_) {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const raw = data.downloads_total != null ? data.downloads_total : data.downloads;
  const n = parseInt(String(raw == null ? '' : raw).replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

module.exports = {
  parseHtml,
  parseSearchResults,
  parseResultCount,
  parseMetaLine,
  parseDownloadCount,
  decodeEntities,
  resolveUrl,
  // exported for tests that want to assert on the tree rather than the records
  hasClass,
  classAttr,
  attr,
  textOf,
  closest,
  findAll,
  findFirst
};
