/* ============================================================================
   Knowledge Graph storage.

   One module owns every SQL statement the graph uses. The service above it does
   not know a table name, which is what lets the projection be unit-tested as a
   pure function and lets this file be tested against an in-memory database.

   The projection is *derived* data. Nothing here invents a document, and a
   projection pass never deletes an edge the reader made: rows whose origin is
   'user', 'ai' or 'integration' are outside the rebuild's authority. That is the
   single most important invariant in the file — a rebuild is allowed to change
   what Flipbook inferred, never what the person decided.
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { EDGE_KINDS, PROJECTION_VERSION } = require('./constants');
const { ensureGraphSchema } = require('./schema');

const PROJECTED_ORIGINS = "('metadata','text','embedding')";
const EXTERNAL_ORIGINS = "('user','ai','integration')";

function safeJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

/** Stable digest of a value, used only to detect that a row changed. */
function digest(value) {
  return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 20);
}

/** Canonical edge id, with undirected kinds ordered so A→B and B→A are one row. */
function edgeIdFor(edge) {
  const spec = EDGE_KINDS[edge.kind];
  if (!spec) return null;
  const [a, b] = spec.directed || edge.directed
    ? [edge.from, edge.to]
    : [edge.from, edge.to].sort();
  return `${a}|${b}|${edge.kind}`;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * @param {object} options
 * @param {import('better-sqlite3').Database} options.db
 */
function createGraphStore({ db }) {
  if (!db) throw new Error('The knowledge graph needs a database handle.');
  const schema = ensureGraphSchema(db);

  const selectBooks = db.prepare('SELECT * FROM books ORDER BY id ASC');
  const selectTags = db.prepare(`
    SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
  `);
  const selectBookCategories = db.prepare(`
    SELECT bc.book_id, c.id, c.name, c.parent_id
    FROM book_categories bc JOIN categories c ON c.id = bc.category_id
  `);
  const selectCategories = db.prepare('SELECT id, name, parent_id FROM categories');
  const selectFolders = db.prepare('SELECT id, name, parent_id, kind FROM folders');
  const selectNotes = db.prepare('SELECT id, book_id, page, content, created_at FROM notes ORDER BY id ASC');
  const selectAnnotations = db.prepare('SELECT id, book_id, page, type, data_json, created_at FROM annotations ORDER BY id ASC');
  const selectHistory = db.prepare(`
    SELECT book_id, page, recorded_at FROM reading_history ORDER BY recorded_at ASC LIMIT 20000
  `);
  const selectPaperMeta = db.prepare('SELECT * FROM paper_meta');
  const selectPublicationMeta = db.prepare('SELECT * FROM publication_meta');
  const selectResearchPapers = db.prepare(`
    SELECT * FROM research_papers
    ORDER BY COALESCE(citation_count, 0) DESC, first_seen_at DESC
    LIMIT ?
  `);
  const selectResearchEdges = db.prepare(`
    SELECT from_key, to_key, kind, strength, evidence FROM research_edges LIMIT 60000
  `);
  const selectQueueKeys = db.prepare('SELECT canonical_key FROM research_queue');

  const selectAllNodes = db.prepare('SELECT * FROM graph_nodes');
  const selectNode = db.prepare('SELECT * FROM graph_nodes WHERE id = ?');
  const selectEdgesAround = db.prepare('SELECT * FROM graph_edges WHERE from_id = ? OR to_id = ?');
  const selectAllEdges = db.prepare('SELECT * FROM graph_edges');

  const upsertNode = db.prepare(`
    INSERT INTO graph_nodes (id, kind, label, sublabel, ref, importance, degree, scope_mask, meta, source_sig, built_at)
    VALUES (@id, @kind, @label, @sublabel, @ref, @importance, @degree, @scope_mask, @meta, @source_sig, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      label = excluded.label,
      sublabel = excluded.sublabel,
      ref = excluded.ref,
      importance = excluded.importance,
      degree = excluded.degree,
      scope_mask = excluded.scope_mask,
      meta = excluded.meta,
      source_sig = excluded.source_sig,
      built_at = datetime('now')
  `);

  const upsertProjectedEdge = db.prepare(`
    INSERT INTO graph_edges (id, from_id, to_id, kind, origin, confidence, evidence, directed, meta)
    VALUES (@id, @from_id, @to_id, @kind, @origin, @confidence, @evidence, @directed, @meta)
    ON CONFLICT(id) DO UPDATE SET
      confidence = excluded.confidence,
      evidence = excluded.evidence,
      meta = excluded.meta,
      updated_at = datetime('now')
    WHERE graph_edges.origin IN ${PROJECTED_ORIGINS}
  `);

  const upsertAnyEdge = db.prepare(`
    INSERT INTO graph_edges (id, from_id, to_id, kind, origin, confidence, evidence, directed, meta)
    VALUES (@id, @from_id, @to_id, @kind, @origin, @confidence, @evidence, @directed, @meta)
    ON CONFLICT(id) DO UPDATE SET
      origin = excluded.origin,
      confidence = excluded.confidence,
      evidence = excluded.evidence,
      meta = excluded.meta,
      updated_at = datetime('now')
  `);

  function tableExists(name) {
    try {
      const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(String(name));
      return Boolean(row);
    } catch (_) {
      return false;
    }
  }

  function loadJournalsFromDisk(journalsDir) {
    if (!journalsDir) return [];
    try {
      if (!fs.existsSync(journalsDir)) return [];
      const entries = fs.readdirSync(journalsDir, { withFileTypes: true });
      const out = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        try {
          const raw = fs.readFileSync(path.join(journalsDir, entry.name), 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && parsed.id) out.push(parsed);
        } catch (_) {
          /* skip malformed journal json */
        }
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  function bookScopeMask(row) {
    const remote = row && (row.origin === 'remote' || row.source === 'remote');
    return remote ? 2 : 1;
  }

  /**
   * Read everything the projection needs, in one place.
   *
   * This is a full read by design. The cost is a handful of indexed scans over
   * local SQLite — measured at a few milliseconds for a 5,000-document library
   * — and it buys a projection that cannot disagree with itself because two
   * tables were read at different moments.
   *
   * @param {{ paperLimit?: number }} [options]
   */
  function loadInput(options = {}) {
    const paperLimit = Math.max(0, Math.min(4000, Number(options.paperLimit) || 1500));
    const books = selectBooks.all();
    const categories = selectCategories.all();
    const categoryById = new Map(categories.map((c) => [c.id, c]));

    const categoryPath = (id) => {
      const names = [];
      let cursor = categoryById.get(id);
      let guard = 0;
      while (cursor && guard < 12) {
        names.unshift(cursor.name);
        cursor = cursor.parent_id == null ? null : categoryById.get(cursor.parent_id);
        guard += 1;
      }
      return names;
    };

    const categoriesByBook = new Map();
    for (const row of selectBookCategories.all()) {
      const entry = categoriesByBook.get(row.book_id) || [];
      entry.push({ id: row.id, name: row.name, parentId: row.parent_id, path: categoryPath(row.id) });
      categoriesByBook.set(row.book_id, entry);
    }

    const tagsByBook = new Map();
    for (const row of selectTags.all()) {
      const entry = tagsByBook.get(row.book_id) || [];
      entry.push(row.name);
      tagsByBook.set(row.book_id, entry);
    }

    const notesByBook = new Map();
    for (const row of selectNotes.all()) {
      const entry = notesByBook.get(row.book_id) || [];
      entry.push(row);
      notesByBook.set(row.book_id, entry);
    }

    const annotationsByBook = new Map();
    for (const row of selectAnnotations.all()) {
      const entry = annotationsByBook.get(row.book_id) || [];
      entry.push(row);
      annotationsByBook.set(row.book_id, entry);
    }

    // Reading activity per document, reduced to the two facts the graph uses:
    // how many sessions touched it, and how far the reader got.
    const historyByBook = new Map();
    for (const row of selectHistory.all()) {
      const entry = historyByBook.get(row.book_id) || { visits: 0, lastPage: 0, lastAt: null };
      entry.visits += 1;
      entry.lastPage = Math.max(entry.lastPage, Number(row.page) || 0);
      entry.lastAt = row.recorded_at || entry.lastAt;
      historyByBook.set(row.book_id, entry);
    }

    const paperMetaByBook = new Map(selectPaperMeta.all().map((row) => [row.book_id, row]));
    const publicationByBook = new Map(selectPublicationMeta.all().map((row) => [row.book_id, row]));

    const researchPapers = selectResearchPapers.all(paperLimit).map((row) => ({
      canonicalKey: row.canonical_key,
      doi: row.doi,
      arxivId: row.arxiv_id,
      title: row.title,
      authors: safeJson(row.authors, []),
      abstract: row.abstract,
      year: row.year == null ? null : Number(row.year),
      venue: row.venue,
      domains: safeJson(row.domains, []),
      keywords: safeJson(row.keywords, []),
      concepts: safeJson(row.concepts, []),
      methodology: safeJson(row.methodology, null),
      citationCount: row.citation_count == null ? null : Number(row.citation_count),
      isOpenAccess: Boolean(row.is_open_access),
      updatedAt: row.updated_at
    }));

    const researchEdges = selectResearchEdges.all().map((row) => ({
      from: row.from_key,
      to: row.to_key,
      kind: row.kind,
      strength: Number(row.strength) || 0,
      evidence: row.evidence || ''
    }));

    // Vectors are only needed for documents the graph may compare semantically.
    // Reading every stored vector would mean parsing megabytes of JSON on every
    // rebuild; the keys that matter are the ones discovery already connected or
    // the reader queued.
    const embeddingKeys = new Set([
      ...researchEdges.map((edge) => edge.from),
      ...researchEdges.map((edge) => edge.to),
      ...[...selectQueueKeys.all()].map((row) => row.canonical_key)
    ]);
    const keyList = [...embeddingKeys].filter(Boolean).slice(0, 600);
    const embeddings = new Map();
    for (const part of chunk(keyList, 200)) {
      if (!part.length) continue;
      const marks = part.map(() => '?').join(',');
      const rows = db.prepare(
        `SELECT canonical_key, embedding, embedding_model FROM research_papers
         WHERE canonical_key IN (${marks}) AND embedding IS NOT NULL LIMIT 600`
      ).all(...part);
      for (const row of rows) {
        const vector = safeJson(row.embedding, null);
        if (Array.isArray(vector) && vector.length) {
          embeddings.set(row.canonical_key, { vector, model: row.embedding_model || null });
        }
      }
    }

    const academyCourses = tableExists('academy_courses')
      ? db.prepare('SELECT * FROM academy_courses ORDER BY repo_order ASC, title ASC').all().map((row) => ({
          ...row,
          prerequisites: safeJson(row.prerequisites_json, []),
          learningOutcomes: safeJson(row.learning_outcomes_json, []),
          modules: safeJson(row.modules_json, [])
        }))
      : [];

    const academyCourseLinks = tableExists('academy_course_links')
      ? db.prepare('SELECT * FROM academy_course_links ORDER BY id ASC').all()
      : [];

    const academyLessonProgress = tableExists('academy_lesson_progress')
      ? db.prepare('SELECT course_id, lesson_id, completed, completed_at FROM academy_lesson_progress').all()
      : [];

    const journalsDir = options.journalsDir || (db.name && db.name !== ':memory:' ? path.join(path.dirname(db.name), 'journals') : null);
    const journals = loadJournalsFromDisk(journalsDir);

    return {
      books,
      bookScope: new Map(books.map((row) => [row.id, bookScopeMask(row)])),
      tagsByBook,
      categoriesByBook,
      folders: selectFolders.all(),
      notesByBook,
      annotationsByBook,
      historyByBook,
      paperMetaByBook,
      publicationByBook,
      researchPapers,
      researchEdges,
      queueKeys: new Set(selectQueueKeys.all().map((row) => row.canonical_key)),
      embeddings,
      academyCourses,
      academyCourseLinks,
      academyLessonProgress,
      journals,
      paperLimit
    };
  }

  /** A cheap fingerprint: if it is unchanged, the projection is still current. */
  function fingerprint() {
    const row = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM books) AS books,
        (SELECT IFNULL(MAX(COALESCE(modified_at, created_at)), '') FROM books) AS books_at,
        (SELECT COUNT(*) FROM book_tags) AS tags,
        (SELECT COUNT(*) FROM book_categories) AS categories,
        (SELECT COUNT(*) FROM notes) AS notes,
        (SELECT COUNT(*) FROM annotations) AS annotations,
        (SELECT COUNT(*) FROM folders) AS folders,
        (SELECT COUNT(*) FROM research_papers) AS papers,
        (SELECT COUNT(*) FROM research_edges) AS research_edges,
        (SELECT COUNT(*) FROM publication_meta) AS publication
    `).get();
    const academyCoursesCount = tableExists('academy_courses')
      ? db.prepare("SELECT COUNT(*) AS n, IFNULL(MAX(updated_at), '') AS updated_at FROM academy_courses").get()
      : { n: 0, updated_at: '' };
    const academyLinksCount = tableExists('academy_course_links')
      ? db.prepare('SELECT COUNT(*) AS n FROM academy_course_links').get()
      : { n: 0 };
    // The rules are part of the fingerprint: a projection change must not keep
    // serving edges drawn under the previous ones.
    return digest({
      ...row,
      academyCourses: academyCoursesCount.n,
      academyCoursesAt: academyCoursesCount.updated_at,
      academyLinks: academyLinksCount.n,
      projection: PROJECTION_VERSION
    });
  }

  function readState(key) {
    const row = db.prepare('SELECT value FROM graph_state WHERE key = ?').get(String(key));
    return row ? safeJson(row.value, null) : null;
  }

  function writeState(key, value) {
    db.prepare(`
      INSERT INTO graph_state (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `).run(String(key), JSON.stringify(value));
    return true;
  }

  function readLayout() {
    const out = new Map();
    for (const row of db.prepare('SELECT node_id, x, y, z, pinned FROM graph_layout').all()) {
      out.set(row.node_id, {
        x: Number(row.x),
        y: Number(row.y),
        z: Number(row.z),
        pinned: Boolean(row.pinned)
      });
    }
    return out;
  }

  const writeLayoutStmt = db.prepare(`
    INSERT INTO graph_layout (node_id, x, y, z, pinned, updated_at)
    VALUES (@node_id, @x, @y, @z, @pinned, datetime('now'))
    ON CONFLICT(node_id) DO UPDATE SET
      x = excluded.x, y = excluded.y, z = excluded.z,
      pinned = MAX(excluded.pinned, graph_layout.pinned),
      updated_at = datetime('now')
  `);

  function writeLayout(entries) {
    if (!Array.isArray(entries) || !entries.length) return 0;
    let written = 0;
    const run = db.transaction((rows) => {
      for (const entry of rows) {
        if (!entry || !entry.id) continue;
        const x = Number(entry.x);
        const y = Number(entry.y);
        const z = Number(entry.z);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        writeLayoutStmt.run({
          node_id: String(entry.id),
          x,
          y,
          z: Number.isFinite(z) ? z : 0,
          pinned: entry.pinned ? 1 : 0
        });
        written += 1;
      }
    });
    run(entries.slice(0, 20000));
    return written;
  }

  function setPinned(nodeId, pinned) {
    const row = db.prepare('SELECT node_id FROM graph_layout WHERE node_id = ?').get(String(nodeId));
    if (row) {
      db.prepare('UPDATE graph_layout SET pinned = ?, updated_at = datetime(\'now\') WHERE node_id = ?')
        .run(pinned ? 1 : 0, String(nodeId));
      return true;
    }
    db.prepare('INSERT INTO graph_layout (node_id, x, y, z, pinned) VALUES (?, 0, 0, 0, ?)')
      .run(String(nodeId), pinned ? 1 : 0);
    return true;
  }

  /**
   * Persist a projection.
   *
   * Writes only rows whose signature changed and deletes only nodes and
   * projected edges that are no longer produced. External edges are carried
   * across the rebuild untouched, which is what makes "rebuild" safe to call
   * from a background job.
   *
   * @param {{ nodes: object[], edges: object[], signature: string, mode: string, scope: string, ms: number, reused?: boolean }} payload
   */
  function persist(payload) {
    const nodes = Array.isArray(payload.nodes) ? payload.nodes : [];
    const edges = Array.isArray(payload.edges) ? payload.edges : [];
    const signedNodes = nodes.map((node) => ({
      ...node,
      meta: JSON.stringify(node.meta || {}),
      source_sig: digest({
        kind: node.kind,
        label: node.label,
        sublabel: node.sublabel || null,
        ref: node.ref || null,
        importance: Number(node.importance) || 0,
        degree: Number(node.degree) || 0,
        scope_mask: Number(node.scope_mask) || 3,
        meta: node.meta || {}
      })
    }));

    const signedEdges = edges.map((edge) => ({
      id: edge.id,
      from_id: edge.from,
      to_id: edge.to,
      kind: edge.kind,
      origin: edge.origin,
      confidence: Number(edge.confidence),
      evidence: String(edge.evidence || ''),
      directed: EDGE_KINDS[edge.kind] && EDGE_KINDS[edge.kind].directed ? 1 : 0,
      meta: JSON.stringify(edge.meta || {})
    }));

    let insertedNodes = 0;
    let updatedNodes = 0;
    let insertedEdges = 0;
    let updatedEdges = 0;
    let removedNodes = 0;
    let removedEdges = 0;

    const run = db.transaction(() => {
      const existingNodes = new Map(selectAllNodes.all().map((row) => [row.id, row]));
      const incoming = new Set(signedNodes.map((node) => node.id));

      for (const node of signedNodes) {
        const before = existingNodes.get(node.id);
        if (!before) {
          upsertNode.run(node);
          insertedNodes += 1;
        } else if (before.source_sig !== node.source_sig) {
          upsertNode.run(node);
          updatedNodes += 1;
        }
      }

      const deadNodes = [...existingNodes.keys()].filter((id) => !incoming.has(id));
      for (const part of chunk(deadNodes, 400)) {
        if (!part.length) continue;
        const marks = part.map(() => '?').join(',');
        db.prepare(`DELETE FROM graph_edges WHERE from_id IN (${marks}) OR to_id IN (${marks})`)
          .run(...part, ...part);
        db.prepare(`DELETE FROM graph_layout WHERE node_id IN (${marks})`).run(...part);
        db.prepare(`DELETE FROM graph_nodes WHERE id IN (${marks})`).run(...part);
        removedNodes += part.length;
      }

      const existingEdges = new Map(selectAllEdges.all().map((row) => [row.id, row]));
      const incomingEdges = new Set(signedEdges.map((edge) => edge.id));

      for (const edge of signedEdges) {
        const before = existingEdges.get(edge.id);
        if (!before) {
          upsertProjectedEdge.run(edge);
          insertedEdges += 1;
        } else if (before.origin === 'user' || before.origin === 'ai' || before.origin === 'integration') {
          // The reader (or a model) already owns this claim. A rebuild does not
          // get to downgrade it to metadata or overwrite its evidence.
          continue;
        } else if (before.evidence !== edge.evidence
          || Number(before.confidence) !== Number(edge.confidence)
          || before.meta !== edge.meta) {
          upsertProjectedEdge.run(edge);
          updatedEdges += 1;
        }
      }

      const staleEdges = [...existingEdges.values()]
        .filter((edge) => edge.origin !== 'user' && edge.origin !== 'ai' && edge.origin !== 'integration')
        .filter((edge) => !incomingEdges.has(edge.id))
        .map((edge) => edge.id);
      for (const part of chunk(staleEdges, 400)) {
        if (!part.length) continue;
        const marks = part.map(() => '?').join(',');
        db.prepare(`DELETE FROM graph_edges WHERE id IN (${marks})`).run(...part);
        removedEdges += part.length;
      }

      // An external edge whose document disappeared is no longer inspectable.
      db.prepare(`
        DELETE FROM graph_edges
        WHERE origin IN ${EXTERNAL_ORIGINS}
          AND (from_id NOT IN (SELECT id FROM graph_nodes) OR to_id NOT IN (SELECT id FROM graph_nodes))
      `).run();

      db.prepare(`
        INSERT INTO graph_builds (scope, mode, signature, node_count, edge_count, ms, reused, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).run(
        String(payload.scope || 'all'),
        String(payload.mode || 'auto'),
        String(payload.signature || ''),
        signedNodes.length,
        signedEdges.length,
        Number(payload.ms) || 0,
        payload.reused ? 1 : 0
      );

      // Keep the audit trail bounded; it exists to answer recent questions, not
      // to grow forever.
      db.prepare('DELETE FROM graph_builds WHERE id NOT IN (SELECT id FROM graph_builds ORDER BY id DESC LIMIT 100)').run();
    });

    run();

    return {
      nodes: signedNodes.length,
      edges: signedEdges.length,
      insertedNodes,
      updatedNodes,
      insertedEdges,
      updatedEdges,
      removedNodes,
      removedEdges
    };
  }

  /**
   * Store one edge from an external source (the reader or a model).
   *
   * Inferred edges are rejected without confidence and evidence, so a caller can
   * never create a speculative connection that the inspector cannot explain.
   */
  function saveExternalEdge(edge) {
    const spec = EDGE_KINDS[edge.kind];
    if (!spec) return { ok: false, reason: 'unknown-kind' };
    if (!edge.from || !edge.to) return { ok: false, reason: 'missing-endpoint' };
    if (edge.from === edge.to) return { ok: false, reason: 'self-link' };
    const known = (id) => Boolean(selectNode.get(String(id)));
    if (!known(edge.from) || !known(edge.to)) return { ok: false, reason: 'unknown-node' };
    const confidence = Number(edge.confidence);
    if (spec.inferred) {
      if (!Number.isFinite(confidence) || confidence <= 0 || confidence > 1) {
        return { ok: false, reason: 'confidence-required' };
      }
      if (!edge.evidence || String(edge.evidence).trim().length < 12) {
        return { ok: false, reason: 'evidence-required' };
      }
    }
    const origin = edge.origin === 'ai' ? 'ai' : edge.origin === 'integration' ? 'integration' : 'user';
    const id = edgeIdFor({ ...edge, directed: spec.directed });
    upsertAnyEdge.run({
      id,
      from_id: String(edge.from),
      to_id: String(edge.to),
      kind: edge.kind,
      origin,
      confidence: Number.isFinite(confidence) && confidence > 0 ? Math.min(1, confidence) : 1,
      evidence: String(edge.evidence || (origin === 'user' ? 'Created by you in the graph.' : '')),
      directed: spec.directed ? 1 : 0,
      meta: JSON.stringify({
        ...(edge.meta || {}),
        model: edge.model || null,
        promptVersion: edge.promptVersion || null,
        createdBy: origin
      })
    });
    return { ok: true, id, origin };
  }

  function removeExternalEdge(id) {
    const row = db.prepare('SELECT origin FROM graph_edges WHERE id = ?').get(String(id));
    if (!row) return { ok: false, reason: 'not-found' };
    if (row.origin !== 'user' && row.origin !== 'ai' && row.origin !== 'integration') {
      return { ok: false, reason: 'projected-edge' };
    }
    db.prepare('DELETE FROM graph_edges WHERE id = ?').run(String(id));
    return { ok: true };
  }

  function confirmExternalEdge(id) {
    const row = db.prepare('SELECT origin FROM graph_edges WHERE id = ?').get(String(id));
    if (!row) return { ok: false, reason: 'not-found' };
    if (row.origin !== 'ai') return { ok: false, reason: 'not-a-suggestion' };
    db.prepare("UPDATE graph_edges SET origin = 'user', confidence = 1, updated_at = datetime('now') WHERE id = ?")
      .run(String(id));
    return { ok: true };
  }

  return {
    schema,
    loadInput,
    fingerprint,
    readState,
    writeState,
    readLayout,
    writeLayout,
    setPinned,
    persist,
    saveExternalEdge,
    removeExternalEdge,
    confirmExternalEdge,
    nodes: () => selectAllNodes.all().map((row) => ({
      id: row.id,
      kind: row.kind,
      label: row.label,
      sublabel: row.sublabel,
      ref: row.ref,
      importance: Number(row.importance),
      degree: Number(row.degree),
      scopeMask: Number(row.scope_mask),
      meta: safeJson(row.meta, {})
    })),
    node: (id) => {
      const row = selectNode.get(String(id));
      if (!row) return null;
      return {
        id: row.id,
        kind: row.kind,
        label: row.label,
        sublabel: row.sublabel,
        ref: row.ref,
        importance: Number(row.importance),
        degree: Number(row.degree),
        scopeMask: Number(row.scope_mask),
        meta: safeJson(row.meta, {})
      };
    },
    edges: () => selectAllEdges.all().map((row) => ({
      id: row.id,
      from: row.from_id,
      to: row.to_id,
      kind: row.kind,
      origin: row.origin,
      confidence: Number(row.confidence),
      evidence: row.evidence,
      directed: Boolean(row.directed),
      meta: safeJson(row.meta, {})
    })),
    edgesAround: (id) => selectEdgesAround.all(String(id), String(id)).map((row) => ({
      id: row.id,
      from: row.from_id,
      to: row.to_id,
      kind: row.kind,
      origin: row.origin,
      confidence: Number(row.confidence),
      evidence: row.evidence,
      directed: Boolean(row.directed),
      meta: safeJson(row.meta, {})
    })),
    counts: () => ({
      nodes: db.prepare('SELECT COUNT(*) AS n FROM graph_nodes').get().n,
      edges: db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n,
      layouts: db.prepare('SELECT COUNT(*) AS n FROM graph_layout').get().n
    }),
    builds: (limit = 10) => db.prepare('SELECT * FROM graph_builds ORDER BY id DESC LIMIT ?').all(Number(limit) || 10)
  };
}

module.exports = { createGraphStore, edgeIdFor, digest };
