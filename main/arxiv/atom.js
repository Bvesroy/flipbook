/* ============================================================================
   arXiv Atom parser.

   A small, dependency-free XML reader plus the Atom/arXiv normalisation the
   portal needs. It is deliberately not a validating parser: it reads elements,
   attributes, CDATA and the five predefined entities, resolves namespaces from
   the document itself, and ignores anything else. Every failure mode the arXiv
   API produces in practice (an error entry instead of results, a truncated
   document, an HTML error page, a missing field) lands on a normalised result
   or a thrown ParseError — never on a half-filled object.

   Safety: a DOCTYPE declaration is skipped without being interpreted, so
   internal-subset entities are never expanded and no external resource is ever
   fetched. A payload of nested "billion laughs" entities therefore resolves to
   literal text, not to memory exhaustion.
   ========================================================================== */

class ParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ParseError';
  }
}

const PREDEFINED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
};

/**
 * Decode XML character references.
 *
 * Only the predefined entities and numeric references are understood. A named
 * entity that is not predefined is left as written: expanding one would require
 * a DTD, and reading a DTD from a network response is exactly what turns an XML
 * feed into an XXE gadget.
 */
function decodeEntities(text) {
  if (!text || text.indexOf('&') === -1) return text;
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch (_) {
        return whole;
      }
    }
    const mapped = PREDEFINED[body];
    return mapped === undefined ? whole : mapped;
  });
}

/** Collapse the whitespace arXiv wraps abstracts and titles with. */
function normalizeText(value) {
  if (value == null) return '';
  return decodeEntities(String(value))
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One line, no runs of whitespace: for titles, authors and references. */
function oneLine(value) {
  return normalizeText(value).replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// --------------------------------- tokenizer -------------------------------

const NAME = /^[A-Za-z_:][A-Za-z0-9_:.\-]*/;
const ATTR = /([A-Za-z_:][A-Za-z0-9_:.\-]*)\s*=\s*("([^"]*)"|'([^']*)')/y;

/**
 * Turn the document into a tree of `{ name, local, prefix, ns, attrs, children, text }`.
 *
 * Namespaces are resolved as the tree is built, so `arxiv:primary_category`
 * becomes local `primary_category` in the arXiv namespace and the default Atom
 * namespace stays separate from it.
 */
function parseDocument(xml) {
  if (typeof xml !== 'string' || !xml.trim()) throw new ParseError('the response was empty');
  const root = { name: '#document', local: '#document', ns: null, attrs: {}, children: [], text: '', parent: null };
  let node = root;
  let i = 0;
  const length = xml.length;

  const readTag = () => {
    const start = i;
    i += 1; // consume "<"
    const closing = xml[i] === '/';
    if (closing) i += 1;
    const nameMatch = NAME.exec(xml.slice(i, i + 200));
    if (!nameMatch) throw new ParseError(`malformed tag at offset ${start}`);
    const name = nameMatch[0];
    i += name.length;
    const attrs = {};
    for (;;) {
      while (i < length && /\s/.test(xml[i])) i += 1;
      if (i >= length) throw new ParseError(`unterminated tag <${name}>`);
      if (xml[i] === '>') { i += 1; break; }
      if (xml[i] === '/' && xml[i + 1] === '>') { i += 2; return { name, attrs, closing, selfClosing: true }; }
      ATTR.lastIndex = i;
      const attr = ATTR.exec(xml);
      if (!attr) throw new ParseError(`malformed attribute in <${name}>`);
      attrs[attr[1]] = decodeEntities(attr[3] !== undefined ? attr[3] : attr[4]);
      i = ATTR.lastIndex;
    }
    return { name, attrs, closing, selfClosing: false };
  };

  // Text is recorded twice: concatenated on the parent (cheap to read when an
  // element has no markup) and as an ordered child node (so a title like
  // "O(n<sup>2</sup>) flow" reads back in the order it was written instead of
  // losing the contents of the markup or moving them to the end).
  const pushText = (target, chunk) => {
    if (!chunk) return;
    target.text += chunk;
    target.children.push({ text: chunk, parent: target });
  };

  while (i < length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      pushText(node, decodeEntities(xml.slice(i)));
      break;
    }
    if (lt > i) pushText(node, decodeEntities(xml.slice(i, lt)));
    i = lt;

    // Comment
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i + 4);
      if (end === -1) throw new ParseError('unterminated comment');
      i = end + 3;
      continue;
    }
    // CDATA: literal text, entities not decoded
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i + 9);
      if (end === -1) throw new ParseError('unterminated CDATA section');
      pushText(node, xml.slice(i + 9, end));
      i = end + 3;
      continue;
    }
    // Prolog, doctype, processing instruction: skipped, never interpreted
    if (xml.startsWith('<?', i)) {
      const end = xml.indexOf('?>', i + 2);
      if (end === -1) throw new ParseError('unterminated processing instruction');
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!', i)) {
      // DOCTYPE, including an internal subset, is consumed and discarded.
      let depth = 0;
      let j = i + 2;
      for (; j < length; j += 1) {
        if (xml[j] === '[') depth += 1;
        else if (xml[j] === ']') depth -= 1;
        else if (xml[j] === '>' && depth <= 0) break;
      }
      if (j >= length) throw new ParseError('unterminated declaration');
      i = j + 1;
      continue;
    }

    const tag = readTag();
    const colon = tag.name.indexOf(':');
    const prefix = colon === -1 ? '' : tag.name.slice(0, colon);
    const local = colon === -1 ? tag.name : tag.name.slice(colon + 1);

    if (tag.closing) {
      if (node.local !== local) {
        throw new ParseError(`closing </${tag.name}> does not match <${node.name}>`);
      }
      node = node.parent;
      if (!node) throw new ParseError('unexpected closing tag at document level');
      continue;
    }

    // Namespace declarations apply to this element and its descendants.
    const nsMap = Object.create(node.nsMap || null);
    for (const [key, value] of Object.entries(tag.attrs)) {
      if (key === 'xmlns') nsMap[''] = value;
      else if (key.startsWith('xmlns:')) nsMap[key.slice(6)] = value;
    }
    const element = {
      name: tag.name,
      local,
      prefix,
      ns: prefix === '' ? nsMap[''] || null : nsMap[prefix] || null,
      attrs: tag.attrs,
      children: [],
      text: '',
      parent: node,
      nsMap
    };
    node.children.push(element);
    if (!tag.selfClosing) node = element;
  }

  if (node !== root) throw new ParseError(`unclosed element <${node.name}>`);
  return root;
}

// --------------------------------- accessors --------------------------------

const ATOM_NS = 'http://www.w3.org/2005/Atom';
const ARXIV_NS = 'http://arxiv.org/schemas/atom';
const OPENSEARCH_NS = 'http://a9.com/-/spec/opensearch/1.1/';

function childElements(node, local, ns) {
  if (!node) return [];
  return node.children.filter((c) => c.local === local && (ns === undefined || c.ns === ns));
}

function firstChild(node, local, ns) {
  return childElements(node, local, ns)[0] || null;
}

/** Text of the first matching child, or '' when it is absent. */
function childText(node, local, ns) {
  const child = firstChild(node, local, ns);
  return child ? normalizeText(deepText(child)) : '';
}

/** Follow the Atom convention that an element without a namespace is Atom. */
function atomChild(node, local) {
  const child = node ? node.children.find((c) => c.local === local && (c.ns === ATOM_NS || c.ns === null)) : null;
  return child || null;
}

function atomChildren(node, local) {
  if (!node) return [];
  return node.children.filter((c) => c.local === local && (c.ns === ATOM_NS || c.ns === null));
}

/**
 * All text inside a node, in document order.
 *
 * arXiv writes titles and abstracts with inline markup (`<sub>`, `<sup>`,
 * `<em>`, `<scp>`), so reading only an element's direct text silently drops
 * part of the sentence - a title reading "Attention Is All You Need" would lose
 * any subscript it had. Text nodes are kept in order by the tokenizer, so this
 * walk reconstructs the original string.
 */
function deepText(node) {
  if (!node) return '';
  if (node.local == null && typeof node.text === 'string') return node.text;
  let out = '';
  for (const child of node.children || []) out += deepText(child);
  return out;
}

function atomText(node, local) {
  const child = atomChild(node, local);
  return child ? normalizeText(deepText(child)) : '';
}

// ------------------------------- normalisation ------------------------------

/**
 * Turn anything a user or a feed might hand us into `{ id, version }`.
 *
 * Handles the URL (`http://arxiv.org/abs/2211.02350v1`), the citation form
 * (`arXiv:2211.02350`), the bare id, and the pre-2007 archive form, whose slash
 * is part of the identifier (`hep-th/9901001v2`) and must not be mistaken for a
 * path separator.
 */
function splitArxivId(value) {
  let raw = oneLine(value);
  if (!raw) return { id: '', version: null };
  raw = raw
    .replace(/^https?:\/\/(www\.)?arxiv\.org\//i, '')
    .replace(/^(abs|pdf)\//i, '')
    .replace(/\.pdf$/i, '')
    .replace(/^arxiv:\s*/i, '');

  // New style: YYMM.NNNN[N] with an optional version.
  const modern = /^(\d{4}\.\d{4,5})(?:v(\d+))?$/.exec(raw);
  if (modern) return { id: modern[1], version: modern[2] ? Number(modern[2]) : null };

  // Archive style: archive[.sub]/YYMMNNN with an optional version.
  const legacy = /^([a-z][a-z-]*(?:\.[A-Za-z-]+)?\/\d{7})(?:v(\d+))?$/.exec(raw);
  if (legacy) return { id: legacy[1], version: legacy[2] ? Number(legacy[2]) : null };

  const tail = raw.split('/').filter(Boolean).pop() || raw;
  const match = /^(.+?)(?:v(\d+))?$/.exec(tail);
  if (!match) return { id: tail, version: null };
  const version = match[2] ? Number(match[2]) : null;
  return { id: match[1], version: Number.isFinite(version) ? version : null };
}

/**
 * Validate an identifier before it is used to build a URL.
 *
 * Accepts the modern `YYMM.NNNN[N]` form, the older archive form
 * (`hep-th/9901001`) and a few legacy forms. Anything else is rejected, so a
 * value from a feed can never steer a request at another host.
 */
function isArxivId(value) {
  const raw = oneLine(value);
  if (!raw) return false;
  // A version suffix is part of a legitimate identifier (arXiv:1706.03762v7),
  // so it is accepted here rather than rejected as a malformed id.
  const { id } = splitArxivId(raw);
  if (/^\d{4}\.\d{4,5}$/.test(id)) return true;
  if (/^[a-z][a-z-]*(\.[A-Za-z-]+)?\/\d{7}$/.test(id)) return true;
  return false;
}

/** Resolve a link element by its relations, falling back to well-known URLs. */
function entryLinks(entry) {
  const links = { alternate: '', pdf: '', doi: '' };
  for (const link of atomChildren(entry, 'link')) {
    const rel = link.attrs.rel || '';
    const type = link.attrs.type || '';
    const title = link.attrs.title || '';
    const href = link.attrs.href || '';
    if (!href) continue;
    if (type === 'application/pdf' || title === 'pdf' || rel === 'related/pdf') {
      links.pdf = links.pdf || href;
    } else if (rel === 'alternate') {
      links.alternate = links.alternate || href;
    } else if (title === 'doi' || (rel === 'related' && /doi\.org/.test(href))) {
      links.doi = links.doi || href;
    }
  }
  return links;
}

/** True when the feed is an arXiv error entry rather than a search result. */
function isErrorEntry(entry) {
  const id = atomText(entry, 'id');
  const title = atomText(entry, 'title');
  return /\/api\/errors#/.test(id) || title === 'Error';
}

/**
 * Normalise one `<entry>` element into the paper shape the rest of the app uses.
 *
 * Missing fields become empty strings or empty arrays, never undefined, so
 * callers never have to guard. A paper without a title or identifier is not a
 * paper: it returns null and the caller drops it.
 */
function normalizeEntry(entry) {
  const rawId = atomText(entry, 'id');
  const { id: arxivId, version } = splitArxivId(rawId);
  const title = oneLine(atomText(entry, 'title'));
  if (!title || !arxivId) return null;

  const authors = atomChildren(entry, 'author')
    .map((author) => oneLine(childText(author, 'name')))
    .filter(Boolean);

  const categories = atomChildren(entry, 'category')
    .map((category) => oneLine(category.attrs.term))
    .filter(Boolean);

  const primary = firstChild(entry, 'primary_category', ARXIV_NS);
  const primaryCategory = primary ? oneLine(primary.attrs.term) : categories[0] || '';

  const links = entryLinks(entry);
  const absUrl = links.alternate || `https://arxiv.org/abs/${arxivId}`;
  const pdfUrl = links.pdf || `https://arxiv.org/pdf/${arxivId}`;

  const summary = atomText(entry, 'summary');
  const published = atomText(entry, 'published');
  const updated = atomText(entry, 'updated');

  return {
    arxivId,
    version,
    rawId,
    title,
    authors,
    abstract: summary,
    published: published || null,
    updated: updated || null,
    categories,
    primaryCategory,
    journalRef: oneLine(childText(entry, 'journal_ref', ARXIV_NS)),
    doi: oneLine(childText(entry, 'doi', ARXIV_NS)),
    comment: oneLine(childText(entry, 'comment', ARXIV_NS)),
    license: oneLine(childText(entry, 'license', ARXIV_NS)),
    absUrl,
    pdfUrl,
    doiUrl: links.doi || (childText(entry, 'doi', ARXIV_NS) ? `https://doi.org/${oneLine(childText(entry, 'doi', ARXIV_NS))}` : '')
  };
}

/**
 * Parse a full Atom feed.
 *
 * Returns `{ total, startIndex, itemsPerPage, updated, entries, error }`.
 * `error` is set when arXiv answered with an error entry: that is a normal
 * response for a malformed query, not an exception.
 */
function parseFeed(xml) {
  const document = parseDocument(xml);
  const feed = document.children.find((c) => c.local === 'feed');
  if (!feed) throw new ParseError('the response is not an Atom feed');

  const entries = atomChildren(feed, 'entry');
  const errorEntry = entries.find(isErrorEntry);
  const totalText = firstChild(feed, 'totalResults', OPENSEARCH_NS) || firstChild(feed, 'totalResults');
  const startText = firstChild(feed, 'startIndex', OPENSEARCH_NS) || firstChild(feed, 'startIndex');
  const perPageText = firstChild(feed, 'itemsPerPage', OPENSEARCH_NS) || firstChild(feed, 'itemsPerPage');

  const papers = [];
  for (const entry of entries) {
    if (isErrorEntry(entry)) continue;
    const paper = normalizeEntry(entry);
    if (paper) papers.push(paper);
  }

  return {
    title: atomText(feed, 'title'),
    updated: atomText(feed, 'updated') || null,
    total: totalText ? Number(normalizeText(totalText.text)) : papers.length,
    startIndex: startText ? Number(normalizeText(startText.text)) : 0,
    itemsPerPage: perPageText ? Number(normalizeText(perPageText.text)) : papers.length,
    entries: papers,
    error: errorEntry
      ? {
          id: atomText(errorEntry, 'id'),
          title: atomText(errorEntry, 'title'),
          message: atomText(errorEntry, 'summary')
        }
      : null
  };
}

/** Parse a feed that is expected to describe exactly one paper. */
function parseSingle(xml) {
  const feed = parseFeed(xml);
  if (feed.error) return { paper: null, error: feed.error };
  return { paper: feed.entries[0] || null, error: null };
}

module.exports = {
  ParseError,
  ATOM_NS,
  ARXIV_NS,
  OPENSEARCH_NS,
  decodeEntities,
  normalizeText,
  oneLine,
  parseDocument,
  parseFeed,
  parseSingle,
  normalizeEntry,
  splitArxivId,
  isArxivId,
  atomChild,
  atomChildren,
  atomText,
  childText
};