// test/knowledge-build.test.js
// The evidence collector and the graph builder, without Electron and without a
// network. Every assertion is about the two promises the rest of the feature
// rests on: the same rows produce the same graph, and a historical point only
// contains what existed at that instant.
//
// Run with: npm test (or the Electron runner the other suites use).
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const { createStore } = require(path.join(ROOT, 'main/store.js'));
const { ensureWorkspaceSchema } = require(path.join(ROOT, 'main/workspace/schema.js'));
const { collect } = require(path.join(ROOT, 'main/knowledge/sources.js'));
const { buildGraph } = require(path.join(ROOT, 'main/knowledge/build.js'));
const { GAP_CAVEAT } = require(path.join(ROOT, 'main/knowledge/contracts.js'));

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-build-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  ensureWorkspaceSchema(store.getDb());
  return { store, db: store.getDb(), dir, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function addBook(db, over = {}) {
  const row = {
    title: over.title || 'A document',
    author: over.author || 'Ada Lovelace',
    path: over.path || `/tmp/${Math.random().toString(16).slice(2)}.pdf`,
    page_count: over.pageCount || 100,
    created_at: over.createdAt || '2026-01-01T10:00:00.000Z',
    subject: over.subject || null,
    category: over.category || null,
    last_page: over.lastPage == null ? null : over.lastPage,
    last_opened_at: over.lastOpenedAt || null,
    origin: over.origin || 'local',
    remote_provider: over.provider || null
  };
  db.prepare(`INSERT INTO books (title, author, path, page_count, created_at, subject, category, last_page, last_opened_at, origin, remote_provider)
              VALUES (@title, @author, @path, @page_count, @created_at, @subject, @category, @last_page, @last_opened_at, @origin, @remote_provider)`)
    .run(row);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

function addPaper(db, over = {}) {
  const key = over.canonicalKey || `doi:10.1000/${Math.random().toString(16).slice(2)}`;
  db.prepare(`INSERT INTO research_papers (canonical_key, doi, arxiv_id, title, title_norm, authors, abstract, year, venue, first_seen_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    key,
    over.doi || null,
    over.arxivId || null,
    over.title || 'A catalogue paper',
    String(over.title || 'a catalogue paper').toLowerCase(),
    JSON.stringify(over.authors || ['Grace Hopper']),
    over.abstract || '',
    over.year || 2025,
    over.venue || 'A Journal',
    over.firstSeenAt || '2026-02-01T00:00:00.000Z',
    over.firstSeenAt || '2026-02-01T00:00:00.000Z'
  );
  return key;
}

test('the same evidence produces byte-identical graphs', () => {
  const fixture = fresh();
  try {
    addBook(fixture.db, { title: 'Autonomous drone control with sensor fusion', subject: 'Robotics', category: 'Engineering' });
    addBook(fixture.db, { title: 'A study of poetry and metre', author: 'Walt Whitman' });
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const first = buildGraph(sources);
    const second = buildGraph(sources);
    assert.equal(first.id, second.id, 'content hash is stable');
    assert.deepEqual(first.nodes.map((node) => node.id), second.nodes.map((node) => node.id));
    assert.deepEqual(first.edges.map((edge) => edge.id), second.edges.map((edge) => edge.id));
  } finally {
    fixture.close();
  }
});

test('an as-of build excludes documents and activity from after the instant', () => {
  const fixture = fresh();
  try {
    const early = addBook(fixture.db, { title: 'Linear algebra for engineers', createdAt: '2026-01-05T10:00:00.000Z' });
    const late = addBook(fixture.db, { title: 'Robotics and control theory', createdAt: '2026-04-05T10:00:00.000Z' });
    fixture.db.prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)').run(early, 4, '2026-01-06T10:00:00.000Z');
    fixture.db.prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)').run(early, 5, '2026-05-06T10:00:00.000Z');
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });

    const january = buildGraph(sources, { asOf: '2026-01-31T23:59:59.999Z' });
    assert.ok(january.nodes.some((node) => node.id === `book:${early}`));
    assert.ok(!january.nodes.some((node) => node.id === `book:${late}`), 'a document created later is not in January');

    const januaryBook = january.nodes.find((node) => node.id === `book:${early}`);
    assert.equal(januaryBook.metrics.pageVisits, 1, 'only the January visit is counted');

    const may = buildGraph(sources, { asOf: '2026-05-31T23:59:59.999Z' });
    const mayBook = may.nodes.find((node) => node.id === `book:${early}`);
    assert.equal(mayBook.metrics.pageVisits, 2);
  } finally {
    fixture.close();
  }
});

test('undated rows appear live and never in a historical point', () => {
  // The builder is a pure function, so the undated case is tested at its own
  // boundary rather than by trying to write a NULL past a NOT NULL column.
  const sources = {
    builtAt: '2026-06-01T00:00:00.000Z',
    documents: [
      { id: 'book:1', kind: 'book', refId: 1, title: 'Dated document', authors: [], year: null, venue: null, publisher: null, publishedAt: null, abstract: '', keywords: [], domains: [], tags: [], collections: [], subject: null, category: null, subcategory: null, origin: 'local', provider: null, format: 'pdf', pageCount: 10, lastPage: null, createdAt: '2026-01-01T00:00:00.000Z', firstSeenAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: null, doi: null, arxivId: null, citationCount: null, isFavorite: false, subjects: [] },
      { id: 'book:2', kind: 'book', refId: 2, title: 'Undated document', authors: [], year: null, venue: null, publisher: null, publishedAt: null, abstract: '', keywords: [], domains: [], tags: [], collections: [], subject: null, category: null, subcategory: null, origin: 'local', provider: null, format: 'pdf', pageCount: 10, lastPage: null, createdAt: null, firstSeenAt: null, lastOpenedAt: null, doi: null, arxivId: null, citationCount: null, isFavorite: false, subjects: [] }
    ],
    notes: [],
    highlights: [],
    concepts: [],
    links: [],
    activity: { byDocument: {}, days: [], totals: { opens: 0, visits: 0, annotations: 0, notes: 0, bookmarks: 0, minutes: 0 } },
    collections: [],
    sources: [],
    counts: { documents: 2, books: 2, papers: 0, concepts: 0, subjects: 0, notes: 0, highlights: 0, links: 0 },
    caveats: { readingSessionsAvailable: false, libraryEmpty: false }
  };

  const live = buildGraph(sources);
  assert.equal(live.nodes.length, 2, 'both documents are in the live map');

  const historic = buildGraph(sources, { asOf: '2026-12-31T23:59:59.999Z' });
  assert.ok(historic.nodes.some((node) => node.id === 'book:1'));
  assert.ok(!historic.nodes.some((node) => node.id === 'book:2'), 'an undated row cannot be placed in history');
});

test('catalogue metadata folds into the owned book instead of duplicating it', () => {
  const fixture = fresh();
  try {
    const bookId = addBook(fixture.db, { title: 'Owned paper', createdAt: '2026-01-01T00:00:00.000Z' });
    fixture.db.prepare('INSERT INTO paper_meta (book_id, arxiv_id, abstract, primary_category) VALUES (?, ?, ?, ?)')
      .run(bookId, '2401.00001', 'We study sensor fusion for autonomous drones.', 'cs.RO');
    addPaper(fixture.db, { canonicalKey: 'arxiv:2401.00001', arxivId: '2401.00001', title: 'Owned paper', firstSeenAt: '2026-02-01T00:00:00.000Z' });

    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    assert.equal(sources.counts.books, 1);
    assert.equal(sources.counts.papers, 0, 'the catalogue twin is folded, not emitted');
    const graph = buildGraph(sources);
    const documents = graph.nodes.filter((node) => node.kind === 'book' || node.kind === 'paper');
    assert.equal(documents.length, 1);
    assert.equal(documents[0].id, `book:${bookId}`);
    assert.equal(documents[0].payload.catalogueKey, 'arxiv:2401.00001');
  } finally {
    fixture.close();
  }
});

test('curated subjects and extracted concepts keep their provenance', () => {
  const fixture = fresh();
  try {
    addBook(fixture.db, {
      title: 'Sensor fusion and state estimation for autonomous drones',
      author: 'Ada Lovelace',
      createdAt: '2026-01-02T00:00:00.000Z'
    });
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);

    const subject = graph.nodes.find((node) => node.kind === 'subject' && node.label === 'Sensor Fusion');
    assert.ok(subject, 'the curated subject is present');
    assert.equal(subject.payload.curated, true);

    const mention = graph.edges.find((edge) => edge.to === subject.id && edge.kind === 'mentions');
    assert.equal(mention.origin, 'metadata', 'a curated match is metadata, not a guess');

    const extracted = graph.nodes.filter((node) => node.kind === 'concept');
    assert.ok(extracted.length > 0, 'phrases from the text are kept as concepts');
    const extractedEdge = graph.edges.find((edge) => edge.to === extracted[0].id && edge.kind === 'mentions');
    assert.equal(extractedEdge.origin, 'extracted');
    assert.ok(extractedEdge.confidence <= 0.6, 'an extracted phrase is never as strong as a curated match');
  } finally {
    fixture.close();
  }
});

test('a prerequisite edge exists only between subjects the curated map names', () => {
  const fixture = fresh();
  try {
    addBook(fixture.db, { title: 'Machine learning with linear algebra', createdAt: '2026-01-02T00:00:00.000Z' });
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);
    const prerequisites = graph.edges.filter((edge) => edge.kind === 'prerequisite');
    assert.ok(prerequisites.length > 0, 'linear algebra is a documented prerequisite of machine learning');
    for (const edge of prerequisites) {
      assert.equal(edge.origin, 'taxonomy');
      assert.ok(edge.explanation.includes('curated subject map'));
      assert.equal(edge.confidence, 1);
    }
  } finally {
    fixture.close();
  }
});

test('co-occurrence needs repetition and never couples background vocabulary', () => {
  const fixture = fresh();
  try {
    addBook(fixture.db, { title: 'Sensor fusion and state estimation', createdAt: '2026-01-01T00:00:00.000Z' });
    addBook(fixture.db, { title: 'Sensor fusion and trajectory optimization', createdAt: '2026-01-02T00:00:00.000Z' });

    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);
    const pairs = graph.edges.filter((edge) => edge.kind === 'co-mentioned');
    for (const edge of pairs) {
      const match = /both appear in (\d+) document/.exec(edge.explanation || '');
      assert.ok(Number(match[1]) >= 2, 'a pair seen once is not drawn');
      assert.equal(edge.origin, 'derived');
      assert.ok(edge.confidence < 1, 'co-occurrence never reaches certainty');
    }
  } finally {
    fixture.close();
  }
});

test('a note is a node, is linked to its document, and contributes its subjects', () => {
  const fixture = fresh();
  try {
    const bookId = addBook(fixture.db, { title: 'A robotics survey', createdAt: '2026-01-01T00:00:00.000Z' });
    const noteId = fixture.db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
      .run(bookId, 7, 'Kalman filtering for state estimation and trajectory optimization', '2026-02-01T00:00:00.000Z').lastInsertRowid;

    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);
    const note = graph.nodes.find((node) => node.id === `note:${noteId}`);
    assert.ok(note, 'the note is a first-class node');
    assert.ok(graph.edges.some((edge) => edge.from === note.id && edge.to === `book:${bookId}` && edge.kind === 'annotated-with'));
    assert.ok(
      graph.edges.some((edge) => edge.from === note.id && edge.kind === 'mentions'),
      'what the reader wrote is evidence of what they are working on'
    );
  } finally {
    fixture.close();
  }
});

test('an empty library is an honest empty graph', () => {
  const fixture = fresh();
  try {
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);
    assert.equal(graph.nodes.length, 0);
    assert.equal(graph.edges.length, 0);
    assert.equal(graph.stats.documents, 0);
    assert.equal(sources.caveats.libraryEmpty, true);
    assert.ok(GAP_CAVEAT.includes('not evidence'), 'the caveat the UI displays exists verbatim');
  } finally {
    fixture.close();
  }
});

test('cloud books stay distinguishable from local ones without leaking paths', () => {
  const fixture = fresh();
  try {
    addBook(fixture.db, { title: 'A cloud paper', origin: 'remote', provider: 'drive', createdAt: '2026-01-01T00:00:00.000Z' });
    addBook(fixture.db, { title: 'A local paper', origin: 'local', createdAt: '2026-01-02T00:00:00.000Z' });
    const sources = collect({ db: fixture.db, now: '2026-06-01T00:00:00.000Z' });
    const graph = buildGraph(sources);
    const cloud = graph.nodes.find((node) => node.payload.origin === 'cloud');
    assert.ok(cloud);
    assert.equal(cloud.payload.provider, 'drive');
    for (const node of graph.nodes) {
      assert.ok(!JSON.stringify(node).includes('/tmp/'), 'no file path is copied into the graph');
    }
  } finally {
    fixture.close();
  }
});
