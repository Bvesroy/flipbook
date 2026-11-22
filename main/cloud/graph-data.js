/* ============================================================================
   Cloud and unified graph data.

   The graph *engine* is not here. Feature 02 owns one renderer and one IPC
   surface (`window.KnowledgeGraph`, `graph:*`), and this module's whole job is
   to hand it relationships it cannot derive from `books` alone, in the exact
   shape its merge hook accepts:

     { from, to, kind, origin: 'integration', confidence, evidence }

   Every edge produced here is checkable, and the evidence says how:

     author            two documents name the same author. Evidence = the name.
     topic             two documents sit in the same subject/category/subtopic.
                       Evidence = the field and its value; confidence is lower
                       for a broad category than for a narrow subtopic.
     shared-reference  the same bytes in two places (duplicate scan) or the same
                       cloud folder. Evidence = the hash or the folder path.

   Nothing here invents a relationship from a keyword overlap: "both mention
   robotics" is not an edge unless a stored field says so. Cross-source edges
   (local paper <-> Drive paper) fall out naturally because both sides are
   `books` rows; source is carried in node metadata so the renderer can draw a
   local node and a Drive node differently without breaking the edge.

   Node ids are `book:<id>`, matching Feature 04's and Feature 07's scheme, so a
   knowledge-evolution snapshot can join on them without a translation table.
   ========================================================================== */

const { PROVIDERS, sourceLabel } = require('./constants');

/** Pair generation ceiling per group: a 5,000-document subject must not become 12M edges. */
const MAX_PAIRS_PER_GROUP = 120;
const MAX_FOLDER_PAIRS = 60;

function normalizeValue(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function authorKey(book) {
  const authors = String(book.author || '')
    .split(/;|,|\band\b|&/)
    .map((part) => normalizeValue(part))
    .filter((part) => part.length > 1);
  return authors;
}

function isCloudBook(book) {
  return Boolean(book && (book.cloud_item_id || book.origin === 'remote' || book.source === 'remote'));
}

function nodeFor(book, cloudItem) {
  const provider = book.remote_provider || (cloudItem && cloudItem.provider) || null;
  return {
    id: `book:${book.id}`,
    bookId: book.id,
    type: 'document',
    title: book.title || 'Untitled',
    subtitle: book.author || null,
    // The renderer draws this: local, google-drive, dropbox, onedrive, icloud.
    source: isCloudBook(book) ? (provider || 'cloud') : 'local',
    sourceLabel: isCloudBook(book) ? sourceLabel(provider) : 'On this Mac',
    origin: isCloudBook(book) ? 'cloud' : 'local',
    provider: isCloudBook(book) ? provider : null,
    cloudAccountId: book.cloud_account_id || null,
    cloudItemId: book.cloud_item_id || null,
    path: cloudItem ? cloudItem.path : book.path,
    subject: book.subject || null,
    category: book.category || null,
    subcategory: book.subcategory || null,
    format: book.format || 'pdf',
    pageCount: book.page_count || null,
    lastOpenedAt: book.last_opened_at || null,
    readProgress: null
  };
}

/** Star-free pairing, capped: every emitted pair is a direct, checkable claim. */
function pairsOf(group, cap) {
  const out = [];
  for (let i = 0; i < group.length && out.length < cap; i += 1) {
    for (let j = i + 1; j < group.length && out.length < cap; j += 1) {
      out.push([group[i], group[j]]);
    }
  }
  return out;
}

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} options.repo
 * @param {Function} [options.log]
 */
function createGraphData(options = {}) {
  const { store, repo } = options;
  const log = typeof options.log === 'function' ? options.log : () => {};

  function booksFor(scope) {
    const all = store.listAll({}) || [];
    if (scope === 'cloud') return all.filter(isCloudBook);
    if (scope === 'library') return all.filter((book) => !isCloudBook(book));
    return all;
  }

  /** Cloud item rows keyed by book id, in one query rather than N. */
  function itemsByBook(books) {
    const ids = new Set(books.map((book) => book.cloud_item_id).filter(Boolean));
    if (ids.size === 0) return new Map();
    const rows = repo.raw.prepare(
      `SELECT * FROM cloud_items WHERE id IN (${Array.from(ids).map(() => '?').join(',')})`
    ).all(...ids);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const out = new Map();
    for (const book of books) {
      if (book.cloud_item_id && byId.has(book.cloud_item_id)) out.set(book.id, byId.get(book.cloud_item_id));
    }
    return out;
  }

  /**
   * Build the full graph payload for the Cloud and All Files surfaces.
   *
   * @param {object} [request]
   * @param {'cloud'|'all'|'library'} [request.scope]
   * @param {boolean} [request.includeAuthors]
   */
  function build(request = {}) {
    const scope = request.scope || 'all';
    const books = booksFor(scope);
    const items = itemsByBook(books);

    // A document that exists on disk and in a cloud account is one document
    // with two copies, not two nodes. The All Files list already collapses
    // these pairs; the graph must agree, or the same paper appears twice in
    // one picture. Only collapse when the canonical row is inside this scope:
    // in the Cloud graph a duplicate of a purely local row keeps its own node
    // rather than vanishing into an id the scope filtered out.
    const alias = new Map();
    try {
      const ids = new Set(books.map((book) => Number(book.id)));
      for (const pair of repo.duplicates.list()) {
        const primary = Number(pair.primaryBookId);
        const duplicate = Number(pair.duplicateBookId);
        if (primary === duplicate) continue;
        if (!ids.has(primary) || !ids.has(duplicate)) continue;
        alias.set(duplicate, primary);
      }
    } catch (err) {
      log(`cloud: graph duplicate collapse failed: ${err && err.message}`);
    }

    const canonicalBooks = new Map();
    for (const book of books) {
      const id = alias.get(Number(book.id)) || Number(book.id);
      if (!canonicalBooks.has(id)) canonicalBooks.set(id, book);
    }
    const nodes = Array.from(canonicalBooks.entries()).map(([id, book]) => {
      const node = nodeFor(book, items.get(book.id));
      const copies = books
        .filter((candidate) => (alias.get(Number(candidate.id)) || Number(candidate.id)) === id)
        .map((candidate) => ({
          bookId: candidate.id,
          source: isCloudBook(candidate) ? (candidate.remote_provider || 'cloud') : 'local',
          sourceLabel: isCloudBook(candidate) ? sourceLabel(candidate.remote_provider) : 'On this Mac'
        }));
      if (copies.length > 1) {
        node.sources = copies;
        node.duplicateCount = copies.length - 1;
      }
      return node;
    });
    const nodeIds = new Set(nodes.map((node) => node.id));
    const edges = [];
    const seen = new Set();

    const canonicalId = (id) => alias.get(Number(id)) || Number(id);

    const addEdge = (from, to, kind, confidence, evidence) => {
      const left0 = canonicalId(from);
      const right0 = canonicalId(to);
      if (left0 === right0) return;
      const a = `book:${left0}`;
      const b = `book:${right0}`;
      if (!nodeIds.has(a) || !nodeIds.has(b)) return;
      const [left, right] = a < b ? [a, b] : [b, a];
      const key = `${left}|${right}|${kind}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({
        from: left,
        to: right,
        kind,
        origin: 'integration',
        confidence,
        evidence
      });
    };

    // ---- authors ---------------------------------------------------------
    if (request.includeAuthors !== false) {
      const byAuthor = new Map();
      for (const book of books) {
        for (const author of authorKey(book)) {
          if (!byAuthor.has(author)) byAuthor.set(author, []);
          byAuthor.get(author).push(book);
        }
      }
      for (const [author, group] of byAuthor) {
        if (group.length < 2) continue;
        for (const [a, b] of pairsOf(group, MAX_PAIRS_PER_GROUP)) {
          addEdge(a.id, b.id, 'author', 1, { author });
        }
      }
    }

    // ---- topics ----------------------------------------------------------
    const topicFields = [
      { field: 'subject', confidence: 0.9 },
      { field: 'subcategory', confidence: 0.85 },
      { field: 'category', confidence: 0.7 }
    ];
    for (const { field, confidence } of topicFields) {
      const groups = new Map();
      for (const book of books) {
        const value = normalizeValue(book[field]);
        if (!value) continue;
        if (!groups.has(value)) groups.set(value, []);
        groups.get(value).push(book);
      }
      for (const [value, group] of groups) {
        if (group.length < 2) continue;
        for (const [a, b] of pairsOf(group, MAX_PAIRS_PER_GROUP)) {
          addEdge(a.id, b.id, 'topic', confidence, { field, value });
        }
      }
    }

    // ---- duplicates: the same bytes in two places ------------------------
    // Collapsed above into one node with `sources`; counted here so the UI can
    // say "3 documents are also stored elsewhere" without inventing edges that
    // loop from a node to itself.
    let duplicatePairs = 0;
    for (const [, primary] of alias) {
      if (nodeIds.has(`book:${primary}`)) duplicatePairs += 1;
    }

    // ---- shared cloud folder --------------------------------------------
    const byFolder = new Map();
    for (const [bookId, item] of items) {
      if (item.isFolder || item.trashed) continue;
      const key = `${item.provider}:${item.parentRemoteId || '/'}`;
      if (!byFolder.has(key)) byFolder.set(key, { provider: item.provider, folder: item.path.replace(/\/[^/]+$/, '') || '/', books: [] });
      byFolder.get(key).books.push({ bookId, item });
    }
    for (const group of byFolder.values()) {
      if (group.books.length < 2) continue;
      for (const [a, b] of pairsOf(group.books, MAX_FOLDER_PAIRS)) {
        addEdge(a.bookId, b.bookId, 'shared-reference', 0.6, {
          reason: 'shared-cloud-folder',
          provider: group.provider,
          folder: group.folder
        });
      }
    }

    const bySource = {};
    for (const node of nodes) bySource[node.source] = (bySource[node.source] || 0) + 1;

    return {
      scope,
      nodes,
      edges,
      stats: {
        documents: nodes.length,
        local: nodes.filter((node) => node.origin === 'local').length,
        cloud: nodes.filter((node) => node.origin === 'cloud').length,
        edges: edges.length,
        duplicatePairs,
        bySource,
        // Honest about what the relationships mean.
        edgeKinds: edges.reduce((acc, edge) => {
          acc[edge.kind] = (acc[edge.kind] || 0) + 1;
          return acc;
        }, {})
      }
    };
  }

  /** Edges only, for Feature 02's `graph:snapshot({extraEdges})` merge hook. */
  function extraEdges(request = {}) {
    return build(request).edges;
  }

  /** Source legend for the renderer, so colours are defined in one place. */
  function legend() {
    return [
      { id: 'local', label: 'On this Mac', kind: 'local' },
      { id: PROVIDERS.GOOGLE_DRIVE, label: 'Google Drive', kind: 'cloud' },
      { id: PROVIDERS.DROPBOX, label: 'Dropbox', kind: 'cloud' },
      { id: PROVIDERS.ONEDRIVE, label: 'OneDrive', kind: 'cloud' },
      { id: PROVIDERS.ICLOUD, label: 'iCloud Drive', kind: 'cloud' }
    ];
  }

  return { build, extraEdges, legend, isCloudBook };
}

module.exports = { createGraphData, nodeFor, isCloudBook };
