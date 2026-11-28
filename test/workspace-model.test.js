// test/workspace-model.test.js
// The multi-workspace model is pure data, so it is tested as data: no DOM, no
// Electron, no IPC. Every assertion below is a guarantee the UI depends on.
const { test } = require('node:test');
const assert = require('node:assert');

const Space = require('../renderer/workspace/space-model.js');

function fresh() {
  const state = Space.createState({ workspace: { name: 'Research' } });
  return { state, ws: Space.active(state) };
}

test('a new state has exactly one usable workspace', () => {
  const { state, ws } = fresh();
  assert.equal(state.workspaces.length, 1);
  assert.equal(ws.name, 'Research');
  assert.equal(state.activeId, ws.id);
  assert.equal(ws.layout.panes.length, 1);
  assert.deepEqual(ws.tabState.tabs, []);
});

test('opening a document adds one tab and shows it in the focused pane', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 1, title: 'Attention' });
  assert.equal(ws.tabState.tabs.length, 1);
  assert.equal(ws.layout.panes[0].tabId, tab.id);
  assert.equal(ws.tabState.activeTabId, tab.id);
  assert.equal(Space.bookIds(state, ws.id).length, 1);
});

test('the same document is never opened twice in one workspace', () => {
  const { state, ws } = fresh();
  const first = Space.openTab(state, ws.id, { bookId: 7, title: 'A' });
  const second = Space.openTab(state, ws.id, { bookId: 7, title: 'A' });
  assert.equal(first.id, second.id);
  assert.equal(ws.tabState.tabs.length, 1);
});

test('forceNew permits a deliberate second view of one document', () => {
  const { state, ws } = fresh();
  Space.openTab(state, ws.id, { bookId: 7 });
  Space.openTab(state, ws.id, { bookId: 7, forceNew: true });
  assert.equal(ws.tabState.tabs.length, 2);
  assert.equal(Space.duplicates(state, ws.id).length, 1);
});

test('a tab moved between workspaces keeps its reading position', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 3, title: 'Paper', page: 12 });
  tab.view.zoom = 140;
  const other = Space.addWorkspace(state, { name: 'Physics' });
  const moved = Space.moveTabToWorkspace(state, tab.id, other.id);
  assert.ok(moved, 'tab moved');
  assert.equal(ws.tabState.tabs.length, 0, 'source no longer holds it');
  assert.equal(other.tabState.tabs.length, 1);
  assert.equal(moved.view.page, 12);
  assert.equal(moved.view.zoom, 140);
});

test('moving a document that is already open in the target focuses it instead of duplicating', () => {
  const { state, ws } = fresh();
  const a = Space.openTab(state, ws.id, { bookId: 5, title: 'Shared' });
  const other = Space.addWorkspace(state, { name: 'Second' });
  const existing = Space.openTab(state, other.id, { bookId: 5, title: 'Shared' });
  const result = Space.moveTabToWorkspace(state, a.id, other.id);
  assert.equal(result.id, existing.id);
  assert.equal(other.tabState.tabs.length, 1);
  assert.equal(ws.tabState.tabs.length, 0);
});

test('closing a tab removes it from the pane but keeps the pane', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 2 });
  Space.closeTab(state, ws.id, tab.id);
  assert.equal(ws.tabState.tabs.length, 0);
  assert.equal(ws.layout.panes.length, 1);
  assert.equal(ws.layout.panes[0].tabId, null);
  assert.equal(ws.paneStates[tab.id], undefined);
});

test('splitting adds an empty pane and collapsing keeps the focused document', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 1 });
  Space.toggleSplit(state, ws.id);
  assert.equal(ws.layout.panes.length, 2);
  assert.equal(ws.layout.panes[1].tabId, null, 'the new pane is empty on purpose');
  const second = Space.openTab(state, ws.id, { bookId: 2 });
  assert.equal(ws.layout.panes[1].tabId, second.id, 'opening fills the empty pane');
  Space.toggleSplit(state, ws.id);
  assert.equal(ws.layout.panes.length, 1);
  assert.equal(ws.layout.panes[0].tabId, second.id);
  assert.ok(tab, 'the other tab remains open in the strip');
  assert.equal(ws.tabState.tabs.length, 2);
});

test('splitting with a document that is already on screen does nothing', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 1 });
  const before = JSON.stringify(ws.layout.panes);
  Space.splitWith(state, ws.id, tab.id);
  assert.equal(JSON.stringify(ws.layout.panes), before);
});

test('duplicating a workspace copies tabs, groups and layout with fresh ids', () => {
  const { state, ws } = fresh();
  const group = Space.addGroup(state, ws.id, { name: 'Background', color: 'teal' });
  const a = Space.openTab(state, ws.id, { bookId: 1, groupId: group.id });
  const b = Space.openTab(state, ws.id, { bookId: 2 });
  const copy = Space.duplicateWorkspace(state, ws.id, { activate: true });
  assert.equal(copy.tabState.tabs.length, 2);
  assert.notEqual(copy.tabState.tabs[0].id, a.id);
  assert.equal(copy.tabState.groups.length, 1);
  assert.equal(copy.tabState.tabs.find((t) => Number(t.bookId) === 1).groupId, copy.tabState.groups[0].id);
  assert.equal(copy.layout.panes[0].tabId, copy.tabState.tabs.find((t) => Number(t.bookId) === Number(b.bookId)).id);
  assert.equal(state.activeId, copy.id);
  assert.equal(ws.tabState.tabs.length, 2, 'the original is untouched');
});

test('the last workspace cannot be deleted, and deleting the active one activates a neighbour', () => {
  const { state, ws } = fresh();
  assert.equal(Space.deleteWorkspace(state, ws.id).ok, false);
  const second = Space.addWorkspace(state, { name: 'Second' });
  Space.setActive(state, second.id);
  assert.equal(Space.deleteWorkspace(state, second.id).ok, true);
  assert.equal(state.workspaces.length, 1);
  assert.equal(Space.active(state).id, ws.id);
});

test('switching workspaces records recency and never touches tab data', () => {
  const { state, ws } = fresh();
  Space.openTab(state, ws.id, { bookId: 1 });
  const second = Space.addWorkspace(state, { name: 'Second' });
  Space.openTab(state, second.id, { bookId: 2 });
  Space.setActive(state, second.id);
  Space.setActive(state, ws.id);
  assert.deepEqual(state.recentIds.slice(0, 2), [ws.id, second.id]);
  assert.equal(ws.tabState.tabs.length, 1);
  assert.equal(second.tabState.tabs.length, 1);
});

test('unload candidates exclude visible, active and recently used tabs', () => {
  const { state, ws } = fresh();
  const tabs = [];
  for (let i = 1; i <= 6; i += 1) tabs.push(Space.openTab(state, ws.id, { bookId: i }));
  for (const tab of ws.tabState.tabs) tab.status = 'ready';
  // Only the last opened is on screen; keep two warm.
  const candidates = Space.unloadCandidates(state, ws.id, { keep: 2 });
  assert.ok(candidates.length >= 3, `expected candidates, got ${candidates.length}`);
  assert.ok(!candidates.some((t) => t.id === tabs[5].id), 'the active tab is never a candidate');
  assert.ok(!candidates.some((t) => ws.layout.panes.some((p) => p.tabId === t.id)), 'shown tabs are never candidates');
});

test('serialize/normalize round-trips workspaces and their panels', () => {
  const { state, ws } = fresh();
  const tab = Space.openTab(state, ws.id, { bookId: 9, title: 'Round trip', page: 33 });
  ws.paneStates[tab.id] = { page: 33, zoom: 120, scroll: 0, query: 'x' };
  ws.panels = { right: 'notes', rightWidth: 420, left: null };
  const second = Space.addWorkspace(state, { name: 'Other', color: 'rose' });
  const saved = JSON.parse(JSON.stringify(Space.serialize(state, { closedCleanly: true })));
  const back = Space.normalize(saved);
  assert.equal(back.version, Space.VERSION);
  assert.equal(back.workspaces.length, 2);
  assert.equal(back.activeId, state.activeId);
  const restored = Space.workspaceById(back, ws.id);
  assert.equal(restored.tabState.tabs[0].title, 'Round trip');
  assert.equal(restored.paneStates[restored.tabState.tabs[0].id].page, 33);
  assert.equal(restored.panels.right, 'notes');
  assert.equal(restored.panels.rightWidth, 420);
  assert.equal(Space.workspaceById(back, second.id).color, 'rose');
});

test('a Phase-1/2 session is lifted into one workspace instead of being discarded', () => {
  const legacy = {
    open: true,
    tabs: [{ id: 'tab_old', bookId: 5, title: 'Legacy paper' }],
    layout: { panes: [{ tabId: 'tab_old' }], sizes: [1], orientation: 'vertical', active: 0 },
    paneStates: { tab_old: { page: 41, zoom: 100, scroll: 0 } }
  };
  const state = Space.normalize(legacy);
  const ws = Space.active(state);
  assert.equal(state.workspaces.length, 1);
  assert.equal(state.migratedFrom, 1);
  assert.equal(ws.tabState.tabs.length, 1);
  assert.equal(ws.layout.panes[0].tabId, 'tab_old');
  assert.equal(ws.paneStates.tab_old.page, 41);
});

test('corrupt input degrades to an empty workspace rather than throwing', () => {
  for (const bad of [
    null,
    undefined,
    42,
    'nope',
    {},
    { workspaces: 'x' },
    { workspaces: [null, 3] },
    { tabs: [null] },
    { tabs: 'nope', layout: { panes: [{ tabId: 'ghost' }] } },
    { workspaces: [{ tabState: { tabs: [], groups: [null] } }] }
  ]) {
    const state = Space.normalize(bad);
    assert.equal(state.workspaces.length, 1);
    assert.ok(Space.active(state));
  }
  const partial = Space.normalize({ tabs: [null, { id: 'kept', bookId: 4, title: 'Still readable' }] });
  assert.equal(Space.active(partial).tabState.tabs.length, 1, 'valid legacy tabs survive malformed neighbours');
  assert.equal(Space.active(partial).tabState.tabs[0].id, 'kept');
  const odd = Space.normalize({
    workspaces: [{ id: 'w', name: '   ', color: 'not-a-colour', layout: { panes: [{ tabId: 'ghost' }] } }],
    activeId: 'missing'
  });
  assert.equal(odd.activeId, 'w');
  assert.equal(Space.active(odd).name, 'Workspace');
  assert.equal(Space.active(odd).color, 'blue');
  assert.equal(Space.active(odd).layout.panes[0].tabId, null, 'a pane pointing at a missing tab is emptied');
});

test('overview rows span every workspace and flag what is on screen', () => {
  const { state, ws } = fresh();
  Space.openTab(state, ws.id, { bookId: 1, title: 'One' });
  const second = Space.addWorkspace(state, { name: 'Second' });
  Space.openTab(state, second.id, { bookId: 2, title: 'Two' });
  const rows = Space.overviewRows(state);
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((r) => r.workspaceId === second.id).length, 1);
  assert.equal(rows.filter((r) => r.shown).length, 2);
  assert.deepEqual(rows.map((r) => r.title).sort(), ['One', 'Two']);
});