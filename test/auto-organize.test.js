// test/auto-organize.test.js
// The automation layer: the built-in organizer runs with no CLI installed, the
// archives report shows only AI-created folders grouped by category, and the
// debounced scheduler fires exactly once per burst of imports.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const { createStore } = require('../main/store.js');
const { createAutoOrganizer, DEFAULT_SETTINGS, normalizeSettings } = require('../main/auto-organize.js');
const { describeAgentFailure, DEFAULT_AGENT_PRESETS } = require('../main/agent-runner.js');

async function makePdf(dir, name, title, text) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 560]);
  page.drawText(title, { x: 30, y: 500, size: 14 });
  page.drawText(text, { x: 30, y: 470, size: 10 });
  const file = path.join(dir, name + '.pdf');
  fs.writeFileSync(file, await doc.save());
  return file;
}

function fixture({ books = 3 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-auto-test-'));
  const store = createStore(':memory:');
  return { dir, store, books };
}

async function seed(store, dir) {
  const specs = [
    ['genetics', 'Molecular Genetics and Genomics', 'DNA, RNA, heredity, genes and cellular organisms.'],
    ['rome', 'Ancient History of Rome', 'Historical civilization, republic, empire and revolution.'],
    ['linear', 'Linear Algebra and Geometry', 'Matrices, vector spaces, eigenvalues, topology and proofs.'],
    ['thermo', 'Thermodynamics and Entropy', 'Heat transfer, statistical mechanics, energy and entropy.'],
    ['astro', 'Astrophysics and Cosmology', 'Stars, galaxies, redshift and the expansion of the universe.']
  ];
  const ids = [];
  for (const [name, title, text] of specs) {
    const file = await makePdf(dir, name, title, text);
    const book = store.addBook({ title, path: file });
    ids.push(book.id);
  }
  return ids;
}

test('built-in agent preset exists and needs no CLI', () => {
  const builtin = DEFAULT_AGENT_PRESETS.find((a) => a.id === 'builtin');
  assert.ok(builtin, 'a builtin preset must be available');
  assert.equal(builtin.builtin, true, 'the preset is flagged as the in-process analyzer');
  assert.equal(builtin.id, 'builtin');
});

test('describeAgentFailure names quota, auth and network failures', () => {
  assert.match(describeAgentFailure('', 'Error 429: quota exceeded for model'), /quota|429/i);
  assert.match(describeAgentFailure('', '401 Unauthorized: invalid api key'), /auth|sign in|key/i);
  assert.match(describeAgentFailure('', 'getaddrinfo ENOTFOUND api.example.com'), /network|connection/i);
  assert.equal(describeAgentFailure('fine', ''), null);
});

test('normalizeSettings clamps the debounce and keeps known fields', () => {
  const s = normalizeSettings({ enabled: true, debounceMs: 5, minBooks: 0, agentId: 'builtin' });
  assert.equal(s.enabled, true);
  assert.ok(s.debounceMs >= 250, 'debounce is clamped up to 250ms');
  assert.ok(s.minBooks >= 0);
  assert.equal(normalizeSettings({ debounceMs: 999999 }).debounceMs, 120000);
  assert.equal(DEFAULT_SETTINGS.enabled, false);
});

test('a manual run with no agent CLI still files every document (built-in path)', async () => {
  const { dir, store } = fixture();
  const ids = await seed(store, dir);
  const auto = createAutoOrganizer({ store, userDataPath: dir });

  const res = await auto.runNow({ reason: 'manual' });
  assert.equal(res.status, 'completed', res.error || '');
  assert.equal(res.documentsAssigned, ids.length);
  assert.ok(res.categoriesCreated > 0, 'categories must be created');
  assert.equal(res.builtin, true, 'the built-in analyzer must be the executor');

  // Every book must now sit in a leaf category: nothing left unorganized.
  assert.equal(store.countUncategorizedBooks(), 0);

  // And the run is recorded with its outcome.
  const runs = store.listOrganizeRuns(5);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].mode, 'manual');
  assert.equal(runs[0].agentId, 'builtin');
  assert.equal(runs[0].documentsAssigned, ids.length);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('archives report groups AI folders by their top-level category', async () => {
  const { dir, store } = fixture();
  await seed(store, dir);

  // A folder the reader made by hand must never appear in Archives.
  store.addCategory({ name: 'My Shelf', parentId: null });

  const auto = createAutoOrganizer({ store, userDataPath: dir });
  const res = await auto.runNow({ reason: 'manual' });
  assert.equal(res.status, 'completed', res.error || '');

  const report = store.archiveReport({ runsLimit: 10 });
  assert.ok(report.groups.length > 0, 'at least one root group');

  const names = report.groups.flatMap((g) => g.folders.map((f) => f.name));
  assert.ok(!names.includes('My Shelf'), 'a user folder must not be listed as AI-created');

  for (const group of report.groups) {
    assert.ok(group.root, 'every group has a root name');
    for (const folder of group.folders) {
      assert.equal(folder.path[0], group.root, 'a folder belongs to the group of its root');
      assert.equal(folder.root, group.root);
      assert.ok(typeof folder.documentCount === 'number');
      assert.ok(folder.agent, 'provenance agent is stamped');
    }
  }

  // Parent counts include descendants: a root holding leaves counts their books.
  const totals = report.stats;
  assert.equal(totals.folderCount, names.length);
  assert.ok(totals.documentCount >= 3, 'a root documents its descendants');

  const folders = store.listAiCategoryFolders();
  assert.equal(folders.length, totals.folderCount);
  // Provenance lives in the raw row; the mapped folder carries the run that made it.
  assert.ok(folders.every((f) => f.runId != null), 'every AI folder names its run');
  const raw = store.listCategories().filter((c) => folders.some((f) => f.id === c.id));
  assert.ok(raw.every((c) => c.source === 'ai'), 'no user folder leaks into the AI list');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('scheduling is inert while automation is off, and fires once when on', async () => {
  const { dir, store } = fixture();
  await seed(store, dir);

  let statusCalls = 0;
  let changes = 0;
  const auto = createAutoOrganizer({
    store,
    userDataPath: dir,
    onChange: () => changes++,
    onStatus: () => statusCalls++
  });

  assert.equal(auto.readSettings().enabled, false);
  assert.deepEqual(auto.schedule('import'), { scheduled: false, reason: 'disabled' });

  await new Promise((r) => setTimeout(r, 400));
  assert.equal(store.listOrganizeRuns(5).length, 0, 'nothing runs while disabled');

  auto.saveSettings({ enabled: true, debounceMs: 250, minBooks: 1, agentId: 'builtin' });
  assert.equal(auto.schedule('import').scheduled, true);
  assert.equal(auto.schedule('import').scheduled, true, 'a second import joins the pending run');

  await new Promise((r) => setTimeout(r, 1200));

  const runs = store.listOrganizeRuns(5);
  assert.equal(runs.length, 1, 'the debounce collapses a burst into one run');
  assert.equal(runs[0].mode, 'auto');
  assert.equal(runs[0].status, 'completed');
  assert.ok(changes > 0, 'the renderer is told to refresh');
  assert.ok(statusCalls > 0, 'status is broadcast');
  assert.equal(store.countUncategorizedBooks(), 0);

  // Turning it off cancels anything pending and blocks new work.
  auto.saveSettings({ enabled: false });
  assert.equal(auto.schedule('import').scheduled, false);
  assert.equal((await auto.runNow({ reason: 'manual', automatic: true })).status, 'disabled');
  // A manual run is still allowed with automation off: the reader asked for it.
  assert.notEqual((await auto.runNow({ reason: 'manual' })).status, 'disabled');

  auto.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a run with nothing to organize is reported as empty, not as a failure', async () => {
  const { dir, store } = fixture();
  await seed(store, dir);
  const auto = createAutoOrganizer({ store, userDataPath: dir });

  assert.equal((await auto.runNow({ reason: 'manual' })).status, 'completed');
  const second = await auto.runNow({ reason: 'manual' });
  assert.equal(second.status, 'nothing-to-do');
  assert.equal(second.uncategorized, 0);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('settings survive a restart of the organizer', async () => {
  const { dir, store } = fixture();
  const auto = createAutoOrganizer({ store, userDataPath: dir });
  auto.saveSettings({ enabled: true, agentId: 'builtin', minBooks: 2, debounceMs: 5000 });

  const reopened = createAutoOrganizer({ store, userDataPath: dir });
  const settings = reopened.readSettings();
  assert.equal(settings.enabled, true);
  assert.equal(settings.minBooks, 2);
  assert.equal(settings.debounceMs, 5000);
  reopened.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});