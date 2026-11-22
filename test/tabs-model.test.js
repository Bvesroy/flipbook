// test/tabs-model.test.js
// The tab workspace model: identity, order, groups, colours and the derived
// render layout. No DOM is involved, which is the point — every rule below is
// the single definition the tab strip paints and the session store persists.
const { test } = require('node:test');
const assert = require('node:assert');
const M = require('../renderer/tabs/tab-model.js');

function workspaceWith(books) {
  const ws = M.createWorkspace();
  const tabs = books.map((bookId) => M.addTab(ws, { bookId }));
  return { ws, tabs };
}

// ------------------------------ identity ----------------------------------

test('a tab id and a document id are independent', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '7' });
  const b = M.addTab(ws, { bookId: '7' });
  assert.notEqual(a.id, b.id, 'two tabs on the same PDF are two tabs');
  assert.equal(a.bookId, b.bookId, 'both point at the same document');
  M.setView(ws, a.id, { page: 12 });
  M.setView(ws, b.id, { page: 300 });
  assert.equal(M.tab(ws, a.id).view.page, 12);
  assert.equal(M.tab(ws, b.id).view.page, 300, 'reading position is per tab, not per document');
});

test('a new tab may have no document at all', () => {
  const ws = M.createWorkspace();
  const blank = M.addTab(ws, {});
  assert.equal(blank.bookId, null);
  assert.equal(M.displayTitle(blank, null), 'New Tab');
});

test('custom names never touch the document title', () => {
  const ws = M.createWorkspace();
  const tab = M.addTab(ws, { bookId: '3' });
  M.rename(ws, tab.id, '  Quantum   Computing ');
  assert.equal(M.tab(ws, tab.id).title, 'Quantum Computing');
  assert.equal(M.displayTitle(M.tab(ws, tab.id), 'quantum_computing_research_2025.pdf'), 'Quantum Computing');
  M.rename(ws, tab.id, '');
  assert.equal(M.tab(ws, tab.id).title, null, 'clearing the name falls back to the document');
  assert.equal(M.displayTitle(M.tab(ws, tab.id), 'real.pdf'), 'real.pdf');
});

// ---------------------------- normalisation -------------------------------

test('normalize survives a corrupt workspace without throwing', () => {
  const ws = M.normalize({
    tabs: [
      { id: 'a', bookId: '1' },
      { id: 'a', bookId: '2' }, // duplicate id
      { id: 'c', bookId: '3', groupId: 'gone', color: 'not-a-colour', pinned: true, view: { page: -4, zoom: 900 } },
      null,
      'nope'
    ],
    groups: [{ id: 'g1', name: 'Physics' }],
    activeTabId: 'does-not-exist',
    recent: [{ tab: { bookId: '9' } }]
  });
  assert.equal(ws.tabs.length, 3, 'junk entries are dropped, duplicate ids are repaired');
  assert.equal(new Set(ws.tabs.map((t) => t.id)).size, 3);
  const orphan = ws.tabs.find((t) => t.bookId === '3');
  assert.equal(orphan.groupId, null, 'a group reference that no longer exists is cleared');
  assert.equal(orphan.color, null, 'an unknown colour is not kept');
  assert.equal(orphan.icon, null, 'an unknown tab icon is not kept');
  assert.equal(orphan.view.page, 1, 'page numbers are clamped');
  assert.equal(orphan.view.zoom, 200, 'zoom is clamped to the supported range');
  assert.equal(ws.activeTabId, ws.tabs[0].id, 'an invalid active tab falls back to the first');
  assert.equal(ws.recent.length, 1);
  assert.ok(ws.recent[0].tab.id, 'a restored recent entry gets a fresh identity');
});

test('normalize returns an empty workspace for garbage input', () => {
  for (const value of [null, undefined, 42, 'x', {}, { tabs: 'nope' }]) {
    const ws = M.normalize(value);
    assert.ok(Array.isArray(ws.tabs));
    assert.equal(ws.tabs.length, 0);
    assert.equal(ws.activeTabId, null);
  }
});

test('pinned tabs sit in their own block and leave their group', () => {
  const ws = M.createWorkspace();
  const group = M.createGroup(ws, { name: 'Robotics', color: 'teal' });
  const a = M.addTab(ws, { bookId: '1' });
  const b = M.addTab(ws, { bookId: '2', groupId: group.id });
  M.setPinned(ws, b.id, true);
  assert.equal(ws.tabs[0].id, b.id, 'pinning moves the tab to the front');
  assert.equal(M.tab(ws, b.id).groupId, null, 'a pinned tab is not also in a group');
  assert.equal(M.tab(ws, a.id).pinned, false);
});

test('a group keeps its members contiguous when a tab moves', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'AI', color: 'purple' });
  const a = M.addTab(ws, { bookId: '1' });
  const b = M.addTab(ws, { bookId: '2' });
  const c = M.addTab(ws, { bookId: '3' });
  M.assignGroup(ws, [c.id], g.id);
  M.moveTab(ws, c.id, 0);
  const order = ws.tabs.map((t) => t.id);
  const members = order.map((id) => (M.tab(ws, id).groupId === g.id ? 1 : 0)).join('');
  assert.ok(members.includes('1'), 'the group is present');
  assert.equal(members.match(/1+/g).length, 1, 'the group is one run, not scattered');
  assert.equal(M.layout(ws).filter((n) => n.kind === 'group').length, 1, 'one chip for one group');
  assert.ok(a && b);
});

// -------------------------------- layout ----------------------------------

test('layout puts a chip before the group and hides collapsed members', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'Physics Research', color: 'blue' });
  const a = M.addTab(ws, { bookId: '1' });
  const b = M.addTab(ws, { bookId: '2', groupId: g.id });
  const c = M.addTab(ws, { bookId: '3', groupId: g.id });
  const d = M.addTab(ws, { bookId: '4' });

  let nodes = M.layout(ws);
  assert.deepEqual(
    nodes.map((n) => n.kind),
    ['tab', 'group', 'tab', 'tab', 'tab'],
    'chip, then the members, then the tabs after the group'
  );
  assert.equal(nodes[1].count, 2);
  assert.equal(nodes[1].group.id, g.id);

  M.setGroupCollapsed(ws, g.id, true);
  nodes = M.layout(ws);
  assert.deepEqual(
    nodes.map((n) => n.kind),
    ['tab', 'group', 'tab'],
    'a collapsed group renders as its chip only'
  );
  assert.equal(M.reachableTabs(ws).length, 2, 'hidden members are not reachable from the keyboard');
  assert.ok(a && b && c && d);
});

test('collapsing the group of the active tab moves the active tab out', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'Biz', color: 'orange' });
  M.addTab(ws, { bookId: '1' });
  const inside = M.addTab(ws, { bookId: '2', groupId: g.id });
  M.setActive(ws, inside.id);
  M.setGroupCollapsed(ws, g.id, true);
  assert.notEqual(ws.activeTabId, inside.id, 'the reader is never left on a tab that is not on screen');
  assert.ok(M.reachableTabs(ws).some((t) => t.id === ws.activeTabId));
});

// -------------------------------- closing ---------------------------------

test('closing a tab selects its neighbour and leaves the rest alone', () => {
  const { ws, tabs } = workspaceWith(['1', '2', '3']);
  M.setActive(ws, tabs[1].id);
  M.removeTab(ws, tabs[1].id);
  assert.equal(ws.tabs.length, 2);
  assert.equal(ws.activeTabId, tabs[2].id, 'next tab to the right takes over');
  M.removeTab(ws, tabs[2].id);
  assert.equal(ws.activeTabId, tabs[0].id, 'the last remaining tab is the fallback');
  M.removeTab(ws, tabs[0].id);
  assert.equal(ws.activeTabId, null);
});

test('close other tabs keeps the pinned ones', () => {
  const { ws, tabs } = workspaceWith(['1', '2', '3', '4']);
  M.setPinned(ws, tabs[0].id, true);
  M.setActive(ws, tabs[2].id);
  const removed = M.closeOthers(ws, tabs[2].id);
  assert.deepEqual(removed.map((t) => t.id).sort(), [tabs[1].id, tabs[3].id].sort());
  assert.equal(ws.tabs.length, 2);
  assert.ok(ws.tabs.some((t) => t.id === tabs[0].id), 'pinned tab survives');
  assert.equal(ws.activeTabId, tabs[2].id);
});

test('close tabs to the right never touches pinned tabs', () => {
  const { ws, tabs } = workspaceWith(['1', '2', '3']);
  M.setPinned(ws, tabs[2].id, true); // pinned tabs sort to the front
  M.setActive(ws, tabs[1].id);
  // After pinning, order is [pinned t3, t1, t2]; closing to the right of t1
  // must remove t2 only, and must not remove the pinned t3 on its left.
  const removed = M.closeToRight(ws, tabs[0].id);
  assert.deepEqual(removed.map((t) => t.id), [tabs[1].id]);
  assert.deepEqual(ws.tabs.map((t) => t.id).sort(), [tabs[0].id, tabs[2].id].sort());
});

test('closing a group can either ungroup or close its tabs', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'Temp', color: 'grey' });
  const a = M.addTab(ws, { bookId: '1', groupId: g.id });
  const b = M.addTab(ws, { bookId: '2', groupId: g.id });
  const ungrouped = M.deleteGroup(ws, g.id, { closeTabs: false });
  assert.equal(ungrouped.removed.length, 0);
  assert.equal(M.tab(ws, a.id).groupId, null);
  assert.equal(ws.groups.length, 0);

  const g2 = M.createGroup(ws, { name: 'Gone', color: 'red' });
  M.assignGroup(ws, [a.id, b.id], g2.id);
  const closed = M.deleteGroup(ws, g2.id, { closeTabs: true });
  assert.equal(closed.removed.length, 2);
  assert.equal(ws.tabs.length, 0);
  assert.equal(ws.activeTabId, null);
});

// -------------------------------- ordering --------------------------------

test('groups can be reordered and their blocks follow', () => {
  const ws = M.createWorkspace();
  const g1 = M.createGroup(ws, { name: 'One', color: 'red' });
  const g2 = M.createGroup(ws, { name: 'Two', color: 'blue' });
  const a = M.addTab(ws, { bookId: '1', groupId: g1.id });
  const b = M.addTab(ws, { bookId: '2', groupId: g2.id });
  M.moveGroup(ws, g2.id, 0);
  const chips = M.layout(ws).filter((n) => n.kind === 'group').map((n) => n.group.id);
  assert.deepEqual(chips, [g2.id, g1.id], 'group order is the strip order');
  assert.ok(a && b);
});

test('duplicate copies the reading position into a fresh tab', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '5', title: 'Notes' });
  M.setView(ws, a.id, { page: 44, zoom: 140 });
  const copy = M.duplicate(ws, a.id);
  assert.notEqual(copy.id, a.id);
  assert.equal(copy.bookId, a.bookId);
  assert.equal(copy.title, 'Notes');
  assert.equal(copy.view.page, 44);
  assert.equal(copy.view.zoom, 140);
  assert.equal(M.indexOf(ws, copy.id), M.indexOf(ws, a.id) + 1, 'it opens next to its source');
});

// -------------------------------- recent ----------------------------------

test('recently closed tabs are remembered and reopen with a new identity', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '8' });
  M.setView(ws, a.id, { page: 31 });
  M.removeTab(ws, a.id);
  M.pushRecent(ws, a, 0);
  const restore = M.takeRecent(ws);
  assert.ok(restore);
  assert.equal(restore.tab.bookId, '8');
  assert.equal(restore.tab.view.page, 31);
  assert.notEqual(restore.tab.id, a.id, 'reopening must not resurrect a stale id');
  assert.equal(ws.recent.length, 0);
  assert.equal(M.takeRecent(ws), null);
});

test('the recent list is bounded', () => {
  const ws = M.createWorkspace();
  for (let i = 0; i < M.MAX_RECENT + 5; i += 1) {
    M.pushRecent(ws, M.createTab({ bookId: String(i) }), 0);
  }
  assert.equal(ws.recent.length, M.MAX_RECENT);
});

// ------------------------------- selection --------------------------------

test('slot selection maps Cmd+1…9 and the ninth slot is the last tab', () => {
  const { ws } = workspaceWith(['1', '2', '3']);
  assert.equal(M.bySlot(ws, 1).bookId, '1');
  assert.equal(M.bySlot(ws, 2).bookId, '2');
  assert.equal(M.bySlot(ws, 9).bookId, '3');
  assert.equal(M.bySlot(ws, 5), null, 'an empty slot is not a jump to the end');
});

test('cycling walks only the tabs that are on screen', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'Folded', color: 'grey' });
  const a = M.addTab(ws, { bookId: '1' });
  const b = M.addTab(ws, { bookId: '2', groupId: g.id });
  M.setGroupCollapsed(ws, g.id, true);
  M.setActive(ws, a.id);
  assert.equal(M.cycle(ws, 1).id, a.id, 'a single visible tab cycles to itself');
  assert.ok(b);
});

// ------------------------------ persistence -------------------------------

test('storage round-trips the whole workspace', () => {
  const ws = M.createWorkspace();
  const g = M.createGroup(ws, { name: 'Physics Research', color: 'red' });
  const a = M.addTab(ws, { bookId: '1', groupId: g.id, color: 'blue' });
  M.rename(ws, a.id, 'Quantum Computing');
  M.setView(ws, a.id, { page: 77, zoom: 125, scrollTop: 40 });
  M.setPinned(ws, M.addTab(ws, { bookId: '2' }).id, true);

  const stored = JSON.parse(JSON.stringify(M.toStorage(ws, { closedCleanly: false })));
  const restored = M.normalize(stored);
  assert.equal(restored.tabs.length, 2);
  const tab = restored.tabs.find((t) => t.bookId === '1');
  assert.equal(tab.title, 'Quantum Computing');
  assert.equal(tab.color, 'blue');
  assert.equal(tab.groupId, g.id);
  assert.equal(tab.view.page, 77);
  assert.equal(tab.view.zoom, 125);
  assert.equal(tab.view.scrollTop, 40);
  assert.equal(restored.groups[0].name, 'Physics Research');
  assert.equal(restored.closedCleanly, false);
  assert.equal(restored.tabs[0].pinned, true);
});

test('the signature ignores timestamps but catches real edits', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '1' });
  const first = M.signature(ws);
  M.setActive(ws, a.id);
  assert.equal(M.signature(ws), first, 'selecting a tab is not a workspace edit');
  M.setView(ws, a.id, { page: 9 });
  assert.notEqual(M.signature(ws), first);
  const second = M.signature(ws);
  ws.savedAt = '2001-01-01T00:00:00.000Z';
  assert.equal(M.signature(ws), second, 'the save time is not part of the state');
});

test('colours are restricted to the palette or a hex value', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '1' });
  M.setColor(ws, [a.id], 'teal');
  assert.equal(M.tab(ws, a.id).color, 'teal');
  M.setColor(ws, [a.id], '#A1B2C3');
  assert.equal(M.tab(ws, a.id).color, '#a1b2c3');
  M.setColor(ws, [a.id], 'neon');
  assert.equal(M.tab(ws, a.id).color, null, 'an unsupported name is refused rather than stored');
  assert.equal(M.COLORS.length, 9);
  for (const name of M.COLORS) assert.match(M.colorHex(name), /^#[0-9a-f]{6}$/);
});

test('multi-select colouring applies to every selected tab', () => {
  const { ws, tabs } = workspaceWith(['1', '2', '3']);
  M.setColor(ws, [tabs[0].id, tabs[2].id], 'orange');
  assert.deepEqual(ws.tabs.map((t) => t.color), ['orange', null, 'orange']);
});

test('a tab can carry one of the known glyphs, and the choice survives a round trip', () => {
  const ws = M.createWorkspace();
  const a = M.addTab(ws, { bookId: '1' });
  const b = M.addTab(ws, { bookId: '2' });

  M.setIcon(ws, [a.id, b.id], 'flask');
  assert.equal(M.tab(ws, a.id).icon, 'flask');
  assert.equal(M.tab(ws, b.id).icon, 'flask', 'a multi-selection gets the same glyph');

  const reloaded = M.normalize(JSON.parse(JSON.stringify(M.toStorage(ws))));
  assert.equal(reloaded.tabs[0].icon, 'flask', 'the icon is persisted with the workspace');
  assert.notEqual(M.signature(reloaded), null);

  M.setIcon(ws, a.id, 'not-a-glyph');
  assert.equal(M.tab(ws, a.id).icon, null, 'an unknown glyph clears rather than renders a hole');

  M.setIcon(ws, a.id, 'books');
  M.setIcon(ws, a.id, null);
  assert.equal(M.tab(ws, a.id).icon, null, 'the icon can be removed again');
  M.setIcon(ws, b.id, 'flask');
  const before = M.signature(ws);
  M.setIcon(ws, a.id, null);
  assert.equal(M.signature(ws), before, 'clearing an already empty icon does not dirty the workspace');

  assert.ok(M.ICONS.length >= 6, 'there is a usable palette of glyphs');
  for (const icon of M.ICONS) assert.equal(M.setIcon(ws, a.id, icon)[0].icon, icon);
});
