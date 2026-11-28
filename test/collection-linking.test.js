const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { createStore } = require('../main/store');
const { ensureWorkspaceSchema } = require('../main/workspace/schema');
const { createWorkspaceStore } = require('../main/workspace/store');

function createTempWorkspace() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-col-link-'));
  const dbPath = path.join(tmpDir, 'flipbook.db');
  const store = createStore(dbPath);
  const db = store.getDb();
  ensureWorkspaceSchema(db);
  const workspace = createWorkspaceStore({ db });
  return {
    workspace,
    db,
    cleanup() {
      try {
        db.close();
      } catch (_) {}
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test('linking Anthropology under Science sets parentId and listCollections returns parentId on both', () => {
  const { workspace, cleanup } = createTempWorkspace();
  try {
    const science = workspace.createCollection({ name: 'Science' });
    const anthropology = workspace.createCollection({ name: 'Anthropology' });

    assert.equal(science.parentId, null);
    assert.equal(anthropology.parentId, null);

    const linked = workspace.linkCollection(anthropology.id, science.id);
    assert.equal(linked.parentId, science.id);

    const all = workspace.listCollections();
    const scienceRow = all.find((c) => c.id === science.id);
    const anthropologyRow = all.find((c) => c.id === anthropology.id);

    assert.ok(scienceRow, 'Science should exist in listCollections()');
    assert.ok(anthropologyRow, 'Anthropology should exist in listCollections()');
    assert.equal(scienceRow.parentId, null);
    assert.equal(anthropologyRow.parentId, science.id);
  } finally {
    cleanup();
  }
});

test('cycle prevention rejects self-linking and linking a parent under its own descendant', () => {
  const { workspace, cleanup } = createTempWorkspace();
  try {
    const science = workspace.createCollection({ name: 'Science' });
    const anthropology = workspace.createCollection({ name: 'Anthropology' });
    const archaeology = workspace.createCollection({ name: 'Archaeology' });

    workspace.linkCollection(anthropology.id, science.id);
    workspace.linkCollection(archaeology.id, anthropology.id);

    assert.throws(() => workspace.linkCollection(science.id, science.id));
    assert.throws(() => workspace.linkCollection(science.id, anthropology.id));
    assert.throws(() => workspace.linkCollection(science.id, archaeology.id));
  } finally {
    cleanup();
  }
});

test('unlinking clears parentId back to null', () => {
  const { workspace, cleanup } = createTempWorkspace();
  try {
    const science = workspace.createCollection({ name: 'Science' });
    const anthropology = workspace.createCollection({ name: 'Anthropology' });

    workspace.linkCollection(anthropology.id, science.id);
    const unlinked = workspace.linkCollection(anthropology.id, null);
    assert.equal(unlinked.parentId, null);

    const all = workspace.listCollections();
    assert.equal(all.find((c) => c.id === anthropology.id).parentId, null);
  } finally {
    cleanup();
  }
});

test('deleting a parent collection re-parents its children cleanly without deleting them', () => {
  const { workspace, cleanup } = createTempWorkspace();
  try {
    const root = workspace.createCollection({ name: 'Root' });
    const science = workspace.createCollection({ name: 'Science' });
    const anthropology = workspace.createCollection({ name: 'Anthropology' });
    const physics = workspace.createCollection({ name: 'Physics' });

    workspace.linkCollection(science.id, root.id);
    workspace.linkCollection(anthropology.id, science.id);
    workspace.linkCollection(physics.id, root.id);

    // Deleting middle parent Science re-parents Anthropology to Root
    workspace.deleteCollection(science.id);

    let all = workspace.listCollections();
    assert.equal(all.find((c) => c.id === science.id), undefined);
    assert.equal(all.find((c) => c.id === anthropology.id).parentId, root.id);
    assert.equal(all.find((c) => c.id === physics.id).parentId, root.id);

    // Deleting top-level Root re-parents Anthropology and Physics to null
    workspace.deleteCollection(root.id);

    all = workspace.listCollections();
    assert.equal(all.find((c) => c.id === root.id), undefined);
    assert.equal(all.find((c) => c.id === anthropology.id).parentId, null);
    assert.equal(all.find((c) => c.id === physics.id).parentId, null);
  } finally {
    cleanup();
  }
});
