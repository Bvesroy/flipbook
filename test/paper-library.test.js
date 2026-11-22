// test/paper-library.test.js
//
// Where the paper feature touches the disk and the database: importing a scan,
// refusing one it cannot license, resolving which paper a page wears, syncing
// two machines through a folder, and carrying all of it through a backup.
//
// A real better-sqlite3 database in a temp directory, real files, and a fake
// HTTP client — no network, no Electron windows.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Database = require('better-sqlite3');

const { createPaperRepo } = require('../main/paper/repo.js');
const { createPaperLibrary } = require('../main/paper/library.js');
const { createPaperService } = require('../main/paper/service.js');
const { createPaperSync } = require('../main/paper/sync.js');
const constants = require('../main/paper/constants.js');
const catalog = require('../main/paper/catalog.js');

// A 2×2 PNG. Small enough to keep in the file, real enough that the magic-byte
// sniff and the IHDR reader both accept it.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAF0lEQVQImWP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64'
);

function sandbox(name = 'flipbook-paper-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  const db = new Database(path.join(dir, 'paper.db'));
  // The paper schema creates itself, but a restore checks that a book still
  // exists before re-attaching its paper, so the books table has to be there.
  db.exec('CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, title TEXT)');
  const repo = createPaperRepo(db);
  const userData = path.join(dir, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  return { dir, db, repo, userData, close: () => db.close() };
}

/** A client that answers every image request with the PNG above. */
function fakeHttp() {
  const calls = [];
  return {
    calls,
    async getImage(url) {
      calls.push(url);
      return { buffer: PNG, contentType: 'image/png' };
    },
    async getJson(url) {
      calls.push(url);
      return { ok: true };
    }
  };
}

// -------------------------------------------------------------------- repo

test('an appearance row is keyed by owner and page, and a re-apply updates it', (t) => {
  const box = sandbox();
  t.after(box.close);
  const { repo } = box;

  repo.setAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: null, paperRef: 'vintage-foxed-ledger', style: {} });
  repo.setAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: null, paperRef: 'academic-graph', style: {} });
  const owner = repo.getAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: null });
  assert.equal(owner.paperRef, 'academic-graph');
  assert.equal(repo.listAppearance({ ownerKind: 'journal', ownerId: 'journal-1' }).pages.length, 0);

  repo.setAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: 4, paperRef: 'vintage-foxed-ledger', style: {} });
  const rows = repo.listAppearance({ ownerKind: 'journal', ownerId: 'journal-1' });
  assert.equal(rows.pages.length, 1);
  assert.equal(rows.owner.paperRef, 'academic-graph');
  assert.equal(repo.getAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: 4 }).paperRef, 'vintage-foxed-ledger');
  assert.equal(repo.getAppearance({ ownerKind: 'journal', ownerId: 'journal-1', page: 5 }), null);
});

test('clearing a page leaves the owner paper alone', (t) => {
  const box = sandbox();
  t.after(box.close);
  const { repo } = box;
  repo.setAppearance({ ownerKind: 'book', ownerId: '7', page: null, paperRef: 'everyday-blank', style: {} });
  repo.setAppearance({ ownerKind: 'book', ownerId: '7', page: 2, paperRef: 'creative-watercolor', style: {} });

  repo.clearAppearance({ ownerKind: 'book', ownerId: '7', page: 2 });
  assert.equal(repo.getAppearance({ ownerKind: 'book', ownerId: '7', page: 2 }), null);
  assert.equal(repo.getAppearance({ ownerKind: 'book', ownerId: '7', page: null }).paperRef, 'everyday-blank');

  repo.clearOwner({ ownerKind: 'book', ownerId: '7' });
  assert.equal(repo.listAppearance({ ownerKind: 'book', ownerId: '7' }).owner, null);
});

test('the global scope has one owner row and no page override', (t) => {
  const box = sandbox();
  t.after(box.close);
  const { repo } = box;
  repo.setAppearance({ ownerKind: 'global', ownerId: '', page: null, paperRef: 'vintage-aged-yellow', style: {} });
  assert.equal(repo.getAppearance({ ownerKind: 'global', ownerId: '', page: null }).paperRef, 'vintage-aged-yellow');
  assert.equal(repo.getJournalAppearance('').owner, null);
});

// ----------------------------------------------------------------- library

test('an imported scan becomes a content-addressed file with a row', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });

  const result = await library.importBuffer(PNG, { name: 'Handmade paper', kind: 'uploaded' });
  assert.equal(result.deduped, false);
  const { texture } = result;
  assert.match(texture.sha256, /^[0-9a-f]{64}$/);
  assert.equal(texture.width, 2);
  assert.equal(texture.height, 2);
  assert.equal(texture.mime, 'image/png');
  assert.ok(fs.existsSync(texture.filePath));
  assert.equal(path.basename(texture.filePath), texture.fileName);
  assert.match(texture.ref, /^tex:[0-9a-f]{16}$/);
});

test('the same bytes are never stored twice', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });

  const first = await library.importBuffer(PNG, { name: 'Handmade paper' });
  const second = await library.importBuffer(PNG, { name: 'Same scan again' });
  assert.equal(second.deduped, true);
  assert.equal(second.reason, 'identical-bytes');
  assert.equal(second.texture.id, first.texture.id);
  assert.equal(box.repo.listTextures().length, 1);
  const files = fs.readdirSync(library.paths().textures);
  assert.equal(files.length, 1);
});

test('the same online record is never downloaded twice even if re-encoded', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });
  const meta = { name: 'Linen', source: 'openverse', sourceId: 'abc-123', license: 'CC0 1.0' };
  await library.importBuffer(PNG, meta);
  const other = Buffer.concat([PNG, Buffer.from([0])]);
  const second = await library.importBuffer(other, meta);
  assert.equal(second.deduped, true);
  assert.equal(second.reason, 'same-record');
});

test('a file that is not an image is refused with a reason, not a stack trace', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });
  await assert.rejects(
    () => library.importBuffer(Buffer.from('this is a text file'), { name: 'notes.txt' }),
    /not an image/i
  );
  await assert.rejects(() => library.importBuffer(Buffer.alloc(0), {}), /empty/i);
});

test('a licence that cannot be honoured cannot be downloaded', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const http = fakeHttp();
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, http, thumbnail: () => null });

  await assert.rejects(
    () => library.download({ title: 'NC scan', licenseOk: false, refusal: 'That texture is noncommercial.', imageUrl: 'https://example.test/a.jpg' }),
    /noncommercial/i
  );
  assert.equal(http.calls.length, 0, 'nothing should have been fetched');
  assert.equal(box.repo.listTextures().length, 0);
});

test('deleting a texture removes the row and its bytes, and says what it freed', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });
  const { texture } = await library.importBuffer(PNG, { name: 'Delete me' });

  const removed = library.remove(texture.id);
  assert.ok(removed);
  assert.equal(fs.existsSync(texture.filePath), false);
  assert.equal(box.repo.listTextures().length, 0);
  assert.equal(library.get(texture.id), null);
});

// ----------------------------------------------------------------- service

function serviceFor(box, overrides = {}) {
  return createPaperService({
    // The service only reads the database handle off the store; nothing else in
    // the store belongs to the paper feature.
    store: { getDb: () => box.db },
    userData: box.userData,
    http: overrides.http || fakeHttp(),
    thumbnail: () => null,
    broadcast: () => {},
    log: () => {},
    // No Keychain in a test process, and none needed.
    secrets: { get: async () => null, set: async () => {}, remove: async () => {}, describe: () => ({ present: false }) }
  });
}

/** The library is composed inside the service; tests feed it as the service does. */
function importInto(paper, buffer, meta) {
  return paper._internals.library.importBuffer(buffer, meta);
}

test('resolution runs page, then the owner, then the reader default', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);

  // Nothing chosen yet: the built-in default, and nothing missing.
  const bare = paper.appearanceFor({ bookId: 42, page: 1 });
  assert.equal(bare.ref, 'everyday-blank');
  assert.equal(bare.missing, false);

  // A book-wide choice shows on every page.
  paper.apply({ bookId: 42, ref: 'vintage-foxed-ledger' });
  assert.equal(paper.appearanceFor({ bookId: 42, page: 1 }).ref, 'vintage-foxed-ledger');

  // A page override wins, and its own absence falls back to the book.
  paper.apply({ bookId: 42, page: 3, ref: 'creative-watercolor', scope: 'page' });
  assert.equal(paper.appearanceFor({ bookId: 42, page: 3 }).ref, 'creative-watercolor');
  assert.equal(paper.appearanceFor({ bookId: 42, page: 4 }).ref, 'vintage-foxed-ledger');
  assert.equal(paper.appearanceFor({ bookId: 42, page: 3 }).scope, 'page');

  // The reader default sits under a book, not over it.
  paper.apply({ scope: 'global', ref: 'academic-graph' });
  assert.equal(paper.appearanceFor({ bookId: 42, page: 4 }).ref, 'vintage-foxed-ledger');
  assert.equal(paper.appearanceFor({ bookId: 99, page: 4 }).ref, 'academic-graph');

  // Clearing a page override returns the page to its book's paper.
  paper.clear({ bookId: 42, page: 3, scope: 'page' });
  assert.equal(paper.appearanceFor({ bookId: 42, page: 3 }).ref, 'vintage-foxed-ledger');
});

test('a journal id and a book id are separate owners that never collide', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);

  paper.apply({ journalId: 'book-42', ref: 'vintage-foxed-ledger' });
  paper.apply({ bookId: 42, ref: 'creative-watercolor' });

  assert.equal(paper.appearanceFor({ journalId: 'book-42', page: 1 }).ref, 'vintage-foxed-ledger');
  assert.equal(paper.appearanceFor({ bookId: 42, page: 1 }).ref, 'creative-watercolor');
  assert.equal(paper.appearanceFor({ journalId: 'book-42', page: 1 }).ownerKind, 'journal');
});

test('a deleted texture leaves the page readable and reports it missing', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);

  const { texture } = await importInto(paper, PNG, { name: 'Temporary' });
  paper.apply({ bookId: 7, ref: texture.ref });
  assert.equal(paper.appearanceFor({ bookId: 7, page: 1 }).ref, texture.ref);

  await paper.deleteTexture({ id: texture.id });
  const after = paper.appearanceFor({ bookId: 7, page: 1 });
  assert.equal(after.missing, true);
  assert.equal(after.ref, 'everyday-blank');
  assert.equal(after.requestedRef, texture.ref);
  assert.ok(after.css && after.css['--fb-paper-base'], 'the fallback is still painted');
});

test('a style patch changes the paper, not the choice, and clamps what it is given', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);

  paper.apply({ bookId: 5, ref: 'vintage-foxed-ledger' });
  const customized = paper.customize({ bookId: 5, style: { intensity: 3, grain: -1, color: '#dcd0b0' } });
  assert.equal(customized.ref, 'vintage-foxed-ledger');
  const appearance = paper.appearanceFor({ bookId: 5, page: 1 });
  assert.equal(appearance.style.intensity, 1);
  assert.equal(appearance.style.grain, 0);
  assert.equal(appearance.style.color, '#dcd0b0');

  // The painted variables follow the patch, not the catalogue's recipe.
  assert.notEqual(appearance.css['--fb-paper-base'], '');
});

test('the overview counts what is in the library, not what could be', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);
  await importInto(paper, PNG, { name: 'One' });

  const overview = paper.overview();
  assert.ok(overview.papers.length >= 20);
  assert.equal(overview.textures.length, 1);
  assert.ok(Array.isArray(overview.categories));
  assert.ok(overview.defaultPaper, 'the built-in default is reported');
});

test('exporting for backup carries rows and files, restoring rebuilds both', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);
  const { texture } = await importInto(paper, PNG, { name: 'Carried' });
  paper.apply({ bookId: 11, ref: texture.ref });
  paper.apply({ journalId: 'trip-2025', ref: 'vintage-foxed-ledger' });

  const exported = paper.exportForBackup();
  assert.ok(exported.files.length >= 1);
  const fileEntry = exported.files.find((entry) => entry.kind === 'texture');
  assert.ok(fileEntry && fs.existsSync(fileEntry.path));
  assert.ok(exported.data.textures.length === 1);

  // Restore into a second, empty installation. A restore assigns new book ids,
  // so the book the paper belonged to must exist here for the row to be kept.
  const other = sandbox();
  t.after(other.close);
  other.db.prepare('INSERT INTO books (id, title) VALUES (?, ?)').run(101, 'Restored book');
  const restored = serviceFor(other);
  const bytes = new Map(exported.files.filter((entry) => entry.exists).map((entry) => [entry.archivePath, fs.readFileSync(entry.path)]));
  const result = await restored.restoreForBackup({
    data: exported.data,
    readFile: (name) => bytes.get(name) || null,
    bookIdMap: new Map([['11', 101]])
  });

  assert.equal(result.restored, 1);
  assert.equal(other.repo.listTextures().length, 1);
  const back = restored.appearanceFor({ bookId: 101, page: 1 });
  assert.equal(back.ref, texture.ref);
  assert.equal(back.missing, false);
  // A journal id is a string and survives the round trip unchanged.
  assert.equal(restored.appearanceFor({ journalId: 'trip-2025', page: 1 }).ref, 'vintage-foxed-ledger');
  // A book that was not carried over does not take its paper with it.
  assert.equal(restored.appearanceFor({ bookId: 11, page: 1 }).ref, 'everyday-blank');
});

test('restoring the same archive twice does not double the library', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);
  const { texture } = await importInto(paper, PNG, { name: 'Twice' });
  const exported = paper.exportForBackup();
  const bytes = new Map(exported.files.filter((entry) => entry.exists).map((entry) => [entry.archivePath, fs.readFileSync(entry.path)]));

  await paper.restoreForBackup({ data: exported.data, readFile: (name) => bytes.get(name) || null });
  await paper.restoreForBackup({ data: exported.data, readFile: (name) => bytes.get(name) || null });

  assert.equal(box.repo.listTextures().length, 1);
  assert.deepEqual(box.repo.listTextures()[0].sha256, texture.sha256);
});

// -------------------------------------------------------------------- sync

test('a sync folder merges two libraries without losing either side', async (t) => {
  const a = sandbox('flipbook-paper-a-');
  const b = sandbox('flipbook-paper-b-');
  t.after(() => {
    a.close();
    b.close();
  });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-paper-sync-'));

  const libraryA = createPaperLibrary({ userData: a.userData, repo: a.repo, thumbnail: () => null });
  const libraryB = createPaperLibrary({ userData: b.userData, repo: b.repo, thumbnail: () => null });
  const syncA = createPaperSync({ userData: a.userData, repo: a.repo, library: libraryA });
  const syncB = createPaperSync({ userData: b.userData, repo: b.repo, library: libraryB });

  const one = await libraryA.importBuffer(Buffer.concat([PNG, Buffer.from([1])]), { name: 'From A' });
  const two = await libraryB.importBuffer(Buffer.concat([PNG, Buffer.from([2])]), { name: 'From B' });

  syncA.setFolder(folder);
  syncB.setFolder(folder);
  await syncA.run();
  await syncB.run();
  await syncA.run();

  const names = (repo) => repo.listTextures().map((texture) => texture.name).sort();
  assert.deepEqual(names(a.repo), ['From A', 'From B']);
  assert.deepEqual(names(b.repo), ['From A', 'From B']);
  // The bytes travelled: each side can open the other's file.
  for (const repo of [a.repo, b.repo]) {
    for (const texture of repo.listTextures()) {
      const fileA = libraryA.fileFor(texture.id);
      assert.ok(fileA && fs.existsSync(fileA.filePath), `missing bytes for ${texture.name}`);
    }
  }
  assert.ok(one && two);
});

test('a deletion travels as a tombstone instead of resurrecting', async (t) => {
  const a = sandbox('flipbook-paper-a-');
  const b = sandbox('flipbook-paper-b-');
  t.after(() => {
    a.close();
    b.close();
  });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-paper-sync-'));
  const libraryA = createPaperLibrary({ userData: a.userData, repo: a.repo, thumbnail: () => null });
  const libraryB = createPaperLibrary({ userData: b.userData, repo: b.repo, thumbnail: () => null });
  const syncA = createPaperSync({ userData: a.userData, repo: a.repo, library: libraryA });
  const syncB = createPaperSync({ userData: b.userData, repo: b.repo, library: libraryB });
  syncA.setFolder(folder);
  syncB.setFolder(folder);

  const { texture } = await libraryA.importBuffer(PNG, { name: 'Doomed' });
  await syncA.run();
  await syncB.run();
  assert.equal(b.repo.listTextures().length, 1);

  libraryA.remove(texture.id);
  await syncA.tombstone(texture);
  await syncA.run();
  await syncB.run();
  assert.equal(b.repo.listTextures().length, 0, 'the tombstone should have removed it');
  await syncA.run();
  assert.equal(a.repo.listTextures().length, 0);
});

test('a sync folder that disappears is reported, not crashed on', async (t) => {
  const box = sandbox();
  t.after(box.close);
  const library = createPaperLibrary({ userData: box.userData, repo: box.repo, thumbnail: () => null });
  const sync = createPaperSync({ userData: box.userData, repo: box.repo, library });

  // Choosing a folder creates nothing, so the directory is real until it is
  // removed from under the app — which is exactly what a detached drive does.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-paper-gone-'));
  sync.setFolder(folder);
  assert.equal(sync.status().available, true);
  fs.rmSync(folder, { recursive: true, force: true });

  const status = sync.status();
  assert.equal(status.configured, true);
  assert.equal(status.available, false);
  const result = await sync.run();
  assert.equal(result.ok, false);
  assert.match(result.error, /not available/i);
});

// The catalogue is the one input a user can see directly; a paper that cannot
// be painted is worse than a paper that is missing.
test('every built-in paper paints usable variables', (t) => {
  const box = sandbox();
  t.after(box.close);
  const paper = serviceFor(box);
  for (const entry of catalog.PAPERS) {
    paper.apply({ scope: 'global', ref: entry.id });
    const appearance = paper.appearanceFor({});
    assert.equal(appearance.ref, entry.id);
    assert.equal(appearance.missing, false);
    assert.match(appearance.css['--fb-paper-base'], /^#[0-9a-f]{6}$/i);
    assert.match(appearance.css['--fb-paper-ink'], /^#[0-9a-f]{6}$/i);
  }
});
