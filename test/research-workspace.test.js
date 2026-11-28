// test/research-workspace.test.js
// The durable half of the research workspace: collections, relationships,
// notes, history and cross-document search, against a real SQLite database in
// memory. These are the guarantees the UI cannot enforce on its own — the
// auto-link explanation rule, the visit de-duplication, and "search reads the
// index instead of re-parsing a PDF".
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../main/store');
const { createWorkspaceStore, LINK_KINDS } = require('../main/workspace/store');
const { createRelationshipEngine } = require('../main/workspace/relationships');
const { ensureWorkspaceSchema } = require('../main/workspace/schema');

function fixture() {
  const store = createStore(':memory:');
  ensureWorkspaceSchema(store.getDb());
  const workspace = createWorkspaceStore({ db: store.getDb() });
  const relationships = createRelationshipEngine({ db: store.getDb() });

  const a = store.addBook({ title: 'Attention Is All You Need', author: 'Ashish Vaswani', path: '/lib/attention.pdf' });
  const b = store.addBook({ title: 'BERT Pre-training', author: 'Jacob Devlin; Ashish Vaswani', path: '/lib/bert.pdf' });
  const c = store.addBook({ title: 'Wavelet Methods', author: 'Stephane Mallat', path: '/lib/wavelets.pdf' });

  store.indexBookPages(a, [
    { page: 1, text: 'We propose the Transformer, a model architecture relying entirely on attention mechanisms.' },
    { page: 2, text: 'Multi-head attention allows the model to jointly attend to information from different representation subspaces.' },
    { page: 3, text: 'Scaled dot-product attention computes compatibility between queries and keys.' }
  ]);
  store.indexBookPages(b, [
    { page: 1, text: 'BERT pre-trains deep bidirectional representations with attention over masked tokens.' },
    { page: 4, text: 'Attention heads in BERT attend to different syntactic relations.' }
  ]);
  store.indexBookPages(c, [{ page: 1, text: 'Wavelets localise a signal in time and frequency.' }]);

  return { store, workspace, relationships, books: { a, b, c } };
}

test('cross-document search reads the index and groups hits per document', () => {
  const { workspace, books } = fixture();
  try {
    const result = workspace.search('attention', { limit: 50 });
    assert.equal(result.query, 'attention');
    assert.equal(result.scope, 'library');
    const ids = result.results.map((r) => r.bookId);
    assert.deepEqual(ids.sort(), [books.a, books.b].sort(), 'both documents with the term are returned');
    const attention = result.results.find((r) => r.bookId === books.a);
    assert.ok(attention.hits.length >= 2, 'every hit carries its page');
    assert.ok(attention.hits.every((h) => h.page >= 1));
    assert.ok(attention.title.includes('Attention'), 'the document title travels with the group');
    assert.ok(typeof result.tookMs === 'number');

    const scoped = workspace.search('attention', { bookIds: [books.b] });
    assert.equal(scoped.scope, 'document');
    assert.equal(scoped.results.length, 1);
    assert.equal(scoped.results[0].bookId, books.b);
  } finally {
    // better-sqlite3 keeps the handle; the in-memory database dies with it.
  }
});

test('search ranks titles and refuses to invent documents', () => {
  const { workspace } = fixture();
  const empty = workspace.search('zzzznotpresent');
  assert.deepEqual(empty.results, []);
  const byTitle = workspace.search('wavelet');
  assert.equal(byTitle.results.length, 1);
  assert.ok(byTitle.results[0].title.startsWith('Wavelet'));
});

test('collections are many-to-many and never duplicate a file', () => {
  const { workspace, books } = fixture();
  const papers = workspace.createCollection({
    name: 'Transformers',
    color: 'violet',
    icon: 'bookmark',
    sourceType: 'google-drive',
    sourceUrl: 'https://drive.google.com/file/d/example',
    description: 'Reading list'
  });
  const background = workspace.createCollection({ name: 'Background' });
  assert.equal(papers.icon, 'bookmark');
  assert.equal(papers.sourceType, 'google-drive');
  assert.equal(papers.sourceUrl, 'https://drive.google.com/file/d/example');
  workspace.addCollectionItem(papers.id, { bookId: books.a });
  workspace.addCollectionItem(papers.id, { bookId: books.b, note: 'Baseline' });
  workspace.addCollectionItem(background.id, { bookId: books.a });

  assert.equal(workspace.listCollectionItems(papers.id).length, 2, 'one row per membership');
  assert.equal(workspace.listCollectionItems(background.id).length, 1);
  assert.deepEqual(workspace.collectionBooks(papers.id, { sort: 'title', order: 'asc' }).map((book) => book.title), [
    'Attention Is All You Need',
    'BERT Pre-training'
  ]);
  const list = workspace.listCollections();
  assert.equal(list.length, 2);
  assert.equal(list.find((c) => c.id === papers.id).itemCount, 2);

  const forA = workspace.collectionsForBook(books.a);
  assert.equal(forA.length, 2, 'the same document appears in both collections');

  workspace.addCollectionItem(papers.id, { bookId: books.a });
  assert.equal(workspace.listCollectionItems(papers.id).length, 2, 're-adding is idempotent');

  const membership = workspace.listCollectionItems(papers.id).find((i) => i.bookId === books.a);
  workspace.removeCollectionItem(membership.id);
  assert.equal(workspace.listCollectionItems(papers.id).length, 1);
});

test('legacy All Books collections migrate into durable multi-book collections', () => {
  const store = createStore(':memory:');
  const folderId = store.addFolder('Legacy reading list');
  const bookId = store.addBook({
    title: 'A book from the old collection',
    path: '/lib/legacy.pdf',
    folderId
  });

  ensureWorkspaceSchema(store.getDb());
  const workspace = createWorkspaceStore({ db: store.getDb() });
  const migrated = workspace.listCollections().find((collection) => collection.name === 'Legacy reading list');

  assert.ok(migrated, 'the collection remains available after migration');
  assert.deepEqual(workspace.listCollectionItems(migrated.id).map((item) => item.bookId), [bookId]);
  assert.equal(store.getBook(bookId).folder_id, null, 'the obsolete single-collection link is cleared');
  assert.equal(store.getFolder(folderId), undefined, 'the obsolete collection folder is removed');
});

test('an automatic relationship without explanation and evidence is refused', () => {
  const { workspace, books } = fixture();
  assert.throws(
    () => workspace.addLink({ fromBookId: books.a, toBookId: books.b, kind: 'similar', source: 'auto', confidence: 0.9 }),
    /explanation and evidence/
  );
  assert.throws(
    () => workspace.addLink({ fromBookId: books.a, toBookId: books.b, kind: 'similar', source: 'auto', explanation: 'both are about attention' }),
    /explanation and evidence/
  );
  const ok = workspace.addLink({
    fromBookId: books.a,
    toBookId: books.b,
    kind: 'similar',
    source: 'auto',
    confidence: 0.82,
    explanation: 'BERT reuses the Transformer encoder and cites this paper.',
    evidence: [{ page: 4, quote: 'attention heads in BERT' }]
  });
  assert.ok(ok.id);
  const links = workspace.listLinks(books.a);
  assert.equal(links.length, 1);
  assert.equal(links[0].source, 'auto');
  assert.equal(links[0].evidence.length, 1);
  assert.ok(LINK_KINDS.includes('similar'));
});

test('a manual relationship needs no machine evidence but keeps its note', () => {
  const { workspace, books } = fixture();
  workspace.addLink({ fromBookId: books.a, toBookId: books.c, kind: 'cites', source: 'manual', explanation: 'I read these together for chapter 2.' });
  const links = workspace.listLinks(books.a);
  assert.equal(links.length, 1);
  assert.equal(links[0].source, 'manual');
  assert.equal(links[0].explanation, 'I read these together for chapter 2.');
});

test('the relationship engine explains every suggestion it makes', () => {
  const { relationships, books } = fixture();
  const suggestions = relationships.suggest(books.a, { limit: 5 });
  assert.ok(suggestions.length >= 1, 'shared author and shared vocabulary produce a suggestion');
  for (const s of suggestions) {
    assert.ok(s.explanation && s.explanation.length > 12, 'a suggestion always says why');
    assert.ok(Array.isArray(s.evidence) && s.evidence.length >= 1, 'a suggestion always carries evidence');
    assert.ok(s.confidence > 0 && s.confidence <= 1);
  }
  const bert = suggestions.find((s) => s.toBookId === books.b);
  assert.ok(bert, 'BERT is suggested for the Transformer paper');
  assert.match(bert.explanation, /author|terms|page/i);
  assert.ok(!suggestions.some((s) => s.toBookId === books.a), 'a document is never suggested to itself');
});

test('replacing automatic links leaves manual ones untouched', () => {
  const { workspace, books } = fixture();
  workspace.addLink({ fromBookId: books.a, toBookId: books.c, kind: 'related', source: 'manual', explanation: 'kept' });
  workspace.addLink({
    fromBookId: books.a,
    toBookId: books.b,
    kind: 'similar',
    source: 'auto',
    confidence: 0.7,
    explanation: 'shared vocabulary',
    evidence: [{ page: 1 }]
  });
  workspace.replaceAutoLinks(books.a, [{
    toBookId: books.b,
    kind: 'similar',
    confidence: 0.9,
    explanation: 'shared author',
    evidence: [{ page: 4 }]
  }]);
  const links = workspace.listLinks(books.a);
  assert.equal(links.length, 2);
  assert.equal(links.filter((l) => l.source === 'manual').length, 1);
  const auto = links.find((l) => l.source === 'auto');
  assert.equal(auto.explanation, 'shared author');
  assert.equal(auto.confidence, 0.9);
});

test('notes attach to a page, cite other documents and export as Markdown', () => {
  const { store, workspace, books } = fixture();
  const note = workspace.createNote({
    title: 'Attention is the whole architecture',
    body: 'The paper drops recurrence entirely.\n\nCompare with the bidirectional objective.',
    bookId: books.a,
    page: 2,
    quote: 'Multi-head attention allows the model to jointly attend',
    refs: [{ bookId: books.b, page: 1 }]
  });
  assert.ok(note.id);
  const loaded = workspace.getNote(note.id);
  assert.equal(loaded.page, 2);
  assert.equal(loaded.refs.length, 1);
  assert.equal(loaded.refs[0].bookId, books.b);

  const hits = workspace.searchNotes('bidirectional');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, note.id);

  const updated = workspace.updateNote(note.id, { body: 'The paper drops recurrence entirely.' });
  assert.equal(updated.body, 'The paper drops recurrence entirely.');

  const exported = workspace.exportNotesMarkdown({ bookId: books.a });
  assert.equal(exported.count, 1);
  assert.match(exported.markdown, /Attention is the whole architecture/);
  assert.match(exported.markdown, /page 2/, 'the page is carried into the export');
  assert.match(exported.markdown, /BERT Pre-training/, 'the cross-document reference is named');

  workspace.deleteNote(note.id);
  assert.equal(workspace.listNotes({ bookId: books.a }).length, 0);
  assert.equal(store.getDb().prepare('SELECT COUNT(*) AS n FROM research_notes_fts').get().n, 0, 'the FTS row goes with it');
});

test('page visits de-duplicate within the throttle window and record history order', () => {
  const { workspace, books } = fixture();
  workspace.recordVisit({ bookId: books.a, page: 2 });
  workspace.recordVisit({ bookId: books.a, page: 2 });
  workspace.recordVisit({ bookId: books.a, page: 2 });
  assert.equal(workspace.listVisits({ bookId: books.a }).length, 1, 're-reading one page is one visit');
  workspace.recordVisit({ bookId: books.a, page: 3 });
  workspace.recordVisit({ bookId: books.b, page: 1 });
  assert.equal(workspace.listVisits({ limit: 10 }).length, 3);
  const recent = workspace.recentlyOpened(5);
  assert.equal(recent[0].bookId, books.b, 'most recent first');
  assert.equal(recent[0].page, 1);
});

test('workspace events are pruned to a bounded timeline', () => {
  const { workspace, books } = fixture();
  workspace.recordEvent('workspace-closed', { id: 'w1', name: 'Physics', color: 'teal', tabCount: 2, workspace: { tabs: [] } });
  const events = workspace.listEvents(null, 10);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'workspace-closed');
  assert.equal(events[0].payload.name, 'Physics');
  for (let i = 0; i < 120; i += 1) workspace.recordEvent('visit', { n: i });
  assert.ok(workspace.listEvents(null, 100).length <= 80, 'the timeline stays bounded');
});

test('snapshots save, list and restore a workspace payload', () => {
  const { workspace } = fixture();
  const payload = {
    version: 2,
    workspaces: [{ id: 'w', name: 'Research', tabs: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] }],
    activeId: 'w'
  };
  const saved = workspace.saveSnapshot({ name: 'Before cleanup', kind: 'manual', state: payload, tabCount: 3 });
  assert.ok(saved.id);
  assert.equal(workspace.listSnapshots().length, 1);
  const one = workspace.getSnapshot(saved.id);
  assert.deepEqual(one.state.workspaces[0].name, 'Research');
  assert.equal(one.tabCount, 3);
  assert.equal(one.state.workspaces[0].tabs.length, 3);
  workspace.deleteSnapshot(saved.id);
  assert.equal(workspace.listSnapshots().length, 0);
});

test('a whole-spaces snapshot counts tabs held under tabState', () => {
  // This is the shape `TabManager.sessionPayload()` produces, and it differs
  // from a single-workspace snapshot: the tabs sit one level deeper. Counting
  // only `w.tabs` reported every saved workspace as empty.
  const { workspace } = fixture();
  const payload = {
    version: 2,
    activeId: 'w1',
    workspaces: [
      { id: 'w1', name: 'Research', tabState: { tabs: [{ id: 'a' }, { id: 'b' }] } },
      { id: 'w2', name: 'Reading', tabState: { tabs: [{ id: 'c' }] } },
      { id: 'w3', name: 'Empty', tabState: { tabs: [] } }
    ]
  };
  const saved = workspace.saveSnapshot({ name: 'Whole set', state: payload });
  assert.equal(saved.tabCount, 3, 'tabs are counted across workspaces');
  assert.equal(workspace.getSnapshot(saved.id).state.workspaces.length, 3, 'the payload round-trips');
  workspace.deleteSnapshot(saved.id);
});

test('index status tells the UI how much of the library is searchable', () => {
  const { workspace } = fixture();
  const status = workspace.indexStatus();
  assert.equal(status.total, 3);
  assert.equal(status.indexed, 3);
  assert.equal(status.pending, 0);
});
