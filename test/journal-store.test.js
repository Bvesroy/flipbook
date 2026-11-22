// test/journal-store.test.js
// The journal store: one JSON file per journal, an index the shelf reads, and
// atomic writes so a crash mid-save leaves the previous version intact.
//
// The store takes a directory, so this runs against a temp folder under
// ELECTRON_RUN_AS_NODE — no Electron, no window, no operator data.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createJournalStore } = require('../main/journal/store.js');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-journals-'));
  return { dir, store: createJournalStore({ dir }) };
}

test('store: create, read and list', () => {
  const { dir, store } = freshStore();
  const doc = store.create({ title: 'Morning Pages', pageCount: 3 });

  assert.ok(fs.existsSync(path.join(dir, `${doc.id}.json`)), 'the journal is one file');
  assert.ok(fs.existsSync(path.join(dir, 'index.json')), 'the shelf has an index');

  const read = store.get(doc.id);
  assert.equal(read.title, 'Morning Pages');
  assert.equal(read.pageCount, 3);

  const list = store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, doc.id);
  assert.equal(list[0].pageCount, 3);
});

test('store: an update writes the document it was given, never a fork', () => {
  const { dir, store } = freshStore();
  const doc = store.create({ title: 'Draft' });
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && n !== 'index.json');
  assert.equal(files.length, 1);

  const updated = store.update(doc.id, { title: 'Second Draft' });
  assert.equal(updated.id, doc.id);
  assert.equal(updated.title, 'Second Draft');
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.json') && n !== 'index.json').length, 1);
});

test('store: writing a page replaces its content instead of merging it', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Ink', pageCount: 2 });
  const first = doc.pages[0];
  store.updatePage(doc.id, 1, {
    text: [{ text: 'kept' }],
    strokes: [{ points: [[0.1, 0.1], [0.2, 0.2]] }, { points: [[0.3, 0.3], [0.4, 0.4]] }]
  });
  const withInk = store.get(doc.id);
  assert.equal(withInk.pages[0].strokes.length, 2);
  assert.equal(withInk.pages[0].text[0].text, 'kept');

  // Erasing one stroke must not resurrect it from the previous version.
  store.updatePage(doc.id, 1, { strokes: [withInk.pages[0].strokes[0]] });
  const erased = store.get(doc.id);
  assert.equal(erased.pages[0].strokes.length, 1);
  assert.equal(erased.pages[0].text[0].text, 'kept', 'untouched fields survive');
  assert.equal(erased.pages[0].number, first.number);
});

test('store: a page number outside the document is refused, not clamped silently', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Bounds', pageCount: 2 });
  assert.throws(() => store.updatePage(doc.id, 9, { text: [] }), /out of range/);
  assert.throws(() => store.updatePage(doc.id, 0, { text: [] }), /out of range/);
});

test('store: bookmarks are unique per page and toggle', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Marks', pageCount: 5 });
  store.setBookmark(doc.id, 3, 'The turn');
  const once = store.get(doc.id).bookmarks;
  assert.equal(once.length, 1);
  assert.equal(once[0].page, 3);
  assert.equal(once[0].label, 'The turn');

  store.setBookmark(doc.id, 3);
  assert.equal(store.get(doc.id).bookmarks.length, 1, 'no duplicate on the same page');

  store.toggleBookmark(doc.id, 3);
  assert.equal(store.get(doc.id).bookmarks.length, 0);
  store.toggleBookmark(doc.id, 2);
  assert.equal(store.get(doc.id).bookmarks[0].page, 2);
});

test('store: recent pages are most-recent-first and bounded', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Trail', pageCount: 40 });
  store.addRecentPage(doc.id, 4);
  store.addRecentPage(doc.id, 9);
  store.addRecentPage(doc.id, 4);
  const recent = store.get(doc.id).recentPages;
  assert.deepEqual(recent.slice(0, 2), [4, 9]);
  for (let i = 1; i <= 40; i += 1) store.addRecentPage(doc.id, i);
  const after = store.get(doc.id).recentPages;
  assert.ok(after.length <= 24, 'the list does not grow without bound');
  assert.equal(new Set(after).size, after.length, 'no duplicates');
});

test('store: search returns the page and an excerpt around the match', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Lighthouse', pageCount: 3 });
  store.updatePage(doc.id, 2, { text: [{ text: 'the keeper climbed the stairs and wrote about the lighthouse lens' }] });

  const hits = store.search(doc.id, 'lighthouse');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].page, 2);
  assert.match(hits[0].excerpt, /lighthouse/);
  assert.deepEqual(store.search(doc.id, '   '), []);
  assert.deepEqual(store.search(doc.id, 'wombat'), []);
});

test('store: duplicate copies the document under a new id', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Original', pageCount: 2 });
  store.updatePage(doc.id, 1, { text: [{ text: 'copy me' }] });
  const copy = store.duplicate(doc.id, { title: 'Copy' });
  assert.notEqual(copy.id, doc.id);
  assert.equal(copy.title, 'Copy');
  assert.equal(copy.pages[0].text[0].text, 'copy me');
  assert.equal(store.list().length, 2);
});

test('store: delete removes the file and the index entry', () => {
  const { dir, store } = freshStore();
  const doc = store.create({ title: 'Temporary' });
  store.remove(doc.id);
  assert.equal(store.get(doc.id), null);
  assert.equal(store.list().length, 0);
  assert.ok(!fs.existsSync(path.join(dir, `${doc.id}.json`)));
});

test('store: a lost index is rebuilt from the files on disk', () => {
  const { dir, store } = freshStore();
  const doc = store.create({ title: 'Survivor', pageCount: 2 });
  fs.unlinkSync(path.join(dir, 'index.json'));

  const list = store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, doc.id);
  assert.equal(list[0].title, 'Survivor');
});

test('store: a corrupt journal file is skipped, not allowed to break the shelf', () => {
  const { dir, store } = freshStore();
  const doc = store.create({ title: 'Good' });
  fs.writeFileSync(path.join(dir, 'journal_broken.json'), '{ not json', 'utf8');

  assert.equal(store.get('journal_broken'), null);
  const list = store.list();
  assert.ok(list.some((entry) => entry.id === doc.id), 'the readable journal is still listed');
});

test('store: markOpened records progress without rewriting the pages', () => {
  const { store } = freshStore();
  const doc = store.create({ title: 'Progress', pageCount: 8 });
  store.updatePage(doc.id, 1, { text: [{ text: 'still here' }] });
  const opened = store.markOpened(doc.id, 6);
  assert.equal(opened.lastPage, 6);
  assert.ok(opened.lastOpenedAt);
  assert.equal(store.get(doc.id).pages[0].text[0].text, 'still here');
});

test('store: stats report what the shelf has', () => {
  const { store } = freshStore();
  store.create({ title: 'One', pageCount: 3 });
  store.create({ title: 'Two', pageCount: 4 });
  const stats = store.stats();
  assert.equal(stats.journals, 2);
  assert.equal(stats.pages, 7);
});
