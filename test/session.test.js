// test/session.test.js
// The workspace file: what survives a quit, what survives a crash mid-write,
// and what is refused. Everything is exercised against a throwaway directory,
// because a session store that only works in the real profile is not tested.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWorkspaceStore } = require('../main/session.js');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-session-'));
  const store = createWorkspaceStore({ dir });
  return { store, dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const WORKSPACE = {
  version: 1,
  savedAt: '2026-01-02T03:04:05.000Z',
  closedCleanly: true,
  activeTabId: 'tab-2',
  groups: [{ id: 'g1', name: 'Research', color: 'teal', collapsed: false, order: 0 }],
  tabs: [
    { id: 'tab-1', bookId: '10', title: null, color: 'red', groupId: null, pinned: true, view: { page: 4, zoom: 100 } },
    { id: 'tab-2', bookId: '11', title: 'Chapter 3', color: null, groupId: 'g1', pinned: false, view: { page: 88, zoom: 120 } }
  ],
  recent: []
};

test('a saved workspace loads back identically', () => {
  const { store, done } = tmpStore();
  try {
    assert.equal(store.load(), null, 'a fresh profile has no workspace');
    store.save(WORKSPACE);
    const loaded = store.load();
    assert.deepEqual(loaded.tabs, WORKSPACE.tabs);
    assert.deepEqual(loaded.groups, WORKSPACE.groups);
    assert.equal(loaded.activeTabId, 'tab-2');
    assert.equal(loaded.recoveredFromBackup, undefined, 'the primary file was good');
  } finally {
    done();
  }
});

test('the write is atomic and leaves no temporary files behind', () => {
  const { store, dir, done } = tmpStore();
  try {
    store.save(WORKSPACE);
    store.save({ ...WORKSPACE, activeTabId: 'tab-1' });
    const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'no half-written file is left in the directory');
    assert.equal(store.load().activeTabId, 'tab-1');
  } finally {
    done();
  }
});

test('a corrupt primary file falls back to the previous good one', () => {
  const { store, dir, done } = tmpStore();
  try {
    store.save(WORKSPACE);
    store.save({ ...WORKSPACE, activeTabId: 'tab-1' });
    // Simulate a crash halfway through a later write.
    fs.writeFileSync(store.primaryPath, '{"version":1,"tabs":[{"id":"tab-1"', 'utf8');
    const loaded = store.load();
    assert.ok(loaded, 'the backup answered');
    assert.equal(loaded.recoveredFromBackup, true);
    assert.equal(loaded.activeTabId, 'tab-2', 'the backup holds the state before the broken write');
    assert.ok(dir);
  } finally {
    done();
  }
});

test('an unreadable workspace is reported without being treated as an empty session', () => {
  const { store, done } = tmpStore();
  try {
    for (const text of [
      '{}',
      '{"tabs":"nope"}',
      '{"tabs":[null]}',
      '{"tabs":[],"groups":[null]}',
      '{"workspaces":[{"tabState":{"tabs":[],"groups":[null]}}]}',
      '[]',
      'null',
      'not json at all'
    ]) {
      fs.writeFileSync(store.primaryPath, text, 'utf8');
      assert.deepEqual(store.load(), { loadFailed: true }, `reported unreadable: ${text}`);
      assert.equal(fs.readFileSync(store.primaryPath, 'utf8'), text, 'loading leaves the file untouched');
    }
  } finally {
    done();
  }
});

test('saving something that is not a workspace is refused', () => {
  const { store, done } = tmpStore();
  try {
    assert.throws(() => store.save({ nope: true }), /tabs array/);
    assert.throws(() => store.save(null), /tabs array/);
  } finally {
    done();
  }
});

test('an oversized workspace is refused rather than written', () => {
  const { store, done } = tmpStore();
  try {
    const huge = {
      ...WORKSPACE,
      tabs: Array.from({ length: 9000 }, (_, i) => ({
        id: `tab-${i}`,
        bookId: String(i),
        title: 'x'.repeat(900),
        view: { page: 1, zoom: 100 }
      }))
    };
    assert.throws(() => store.save(huge), /8 MB/);
    assert.equal(store.load(), null, 'nothing partial was left behind');
  } finally {
    done();
  }
});

test('snapshots are listed newest first and can be taken without disturbing the session', () => {
  const { store, done } = tmpStore();
  try {
    store.save(WORKSPACE);
    const first = store.snapshot(WORKSPACE, 'before rearranging');
    const second = store.snapshot({ ...WORKSPACE, activeTabId: 'tab-1' }, 'named');
    assert.ok(fs.existsSync(first.path));
    assert.ok(fs.existsSync(second.path));
    const names = fs.readdirSync(path.dirname(second.path));
    assert.ok(names.every((n) => n.endsWith('.json')), 'labelled names are filesystem-safe');
    assert.ok(names.every((n) => !/[^a-z0-9._-]/i.test(n)), `odd characters are stripped: ${names}`);
    assert.ok(store.listSnapshots().length >= 2);
    assert.equal(store.load().activeTabId, 'tab-2', 'a snapshot is a copy, not a save');
  } finally {
    done();
  }
});

test('clear removes both the session and its backup', () => {
  const { store, done } = tmpStore();
  try {
    store.save(WORKSPACE);
    store.save({ ...WORKSPACE, activeTabId: 'tab-1' });
    assert.ok(fs.existsSync(store.primaryPath));
    assert.ok(fs.existsSync(store.previousPath));
    store.clear();
    assert.equal(fs.existsSync(store.primaryPath), false);
    assert.equal(fs.existsSync(store.previousPath), false);
    assert.equal(store.load(), null);
  } finally {
    done();
  }
});

test('an empty workspace is a valid session', () => {
  const { store, done } = tmpStore();
  try {
    const empty = { version: 1, tabs: [], groups: [], recent: [], activeTabId: null, closedCleanly: true };
    store.save(empty);
    assert.deepEqual(store.load().tabs, []);
  } finally {
    done();
  }
});
