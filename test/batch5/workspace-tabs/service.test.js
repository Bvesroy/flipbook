/* ============================================================================
   Batch 5 / feature 41 — behavioural contract tests for workspace-tabs.

   Covers CONTRACT §2/§5 and the §9 acceptance list:
     unlimited tabs; rename / color / pin / group / reorder; unsaved-change
     close guard (one / group / all); restart snapshot round-trip; LRU
     suspension under a memory budget; recent access ordering; invalid input
     rejection.

   Method names other than the locked `list` / `openAt` ops are resolved from
   candidate patterns by test/batch5/workspace-tabs/helpers.js. No Electron.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const OP = h.OP;

function tabHasId(tab, id) {
  return String(h.tabId(tab)) === String(id);
}

async function createTabs(service, count, prefix, extra) {
  for (let i = 0; i < count; i += 1) {
    await h.call(service, OP.create, Object.assign({
      bookId: 1000 + i,
      title: `${prefix || 'Doc'} ${i}`,
      name: `${prefix || 'Doc'} ${i}`,
      page: 1
    }, extra || {}), 'create tab');
  }
}

/* ------------------------------------------------------------------ §9 tabs */

test('§9 unlimited tab creation: 200 tabs are all retained', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const N = 200; // well above the old fixed-tab ceiling this feature replaces
  await createTabs(built.service, N, 'Tab');
  const tabs = h.assertTabs(await h.call(built.service, OP.list, {}, 'list'), 'list after 200 creates');
  assert.equal(tabs.length, N, 'workspace must not cap the number of tabs');
  const ids = tabs.map(h.tabId).filter(function (id) { return id != null; });
  assert.equal(new Set(ids.map(String)).size, N, 'every tab must have a distinct id');
  built.box.close();
});

test('§5 openAt: opening a document at a location is reflected in list', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const opened = h.unwrap(await h.call(built.service, OP.openAt, {
    bookId: 900,
    page: 12,
    quote: 'a cited passage',
    pane: 'left',
    rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }
  }, 'openAt'));
  assert.ok(opened != null, 'openAt must return the opened tab');
  const tabs = h.assertTabs(await h.call(built.service, OP.list, {}, 'list'), 'list after openAt');
  const tab = tabs.find(function (t) { return Number(t.bookId) === 900; });
  assert.ok(tab, 'openAt tab must appear in the active tab list');
  assert.equal(Number(tab.page), 12, 'openAt must preserve the requested page');
  built.box.close();
});

/* ------------------------------------------------ §9 tab mutation verbs */

test('§9 rename / color / pin / group / reorder are reflected in list', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const service = built.service;
  // Fail clearly if any required verb is absent, rather than passing vacuously.
  for (const [pattern, label] of [[OP.rename, 'rename'], [OP.color, 'setColor'], [OP.pin, 'pin'], [OP.group, 'group'], [OP.reorder, 'reorder']]) {
    h.findMethod(service, pattern, label);
  }

  await createTabs(service, 3, 'Edit');
  let tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'initial list');
  const target = tabs[0];
  const id = h.tabId(target);
  assert.ok(id != null, 'a tab must expose an id for subsequent operations');

  await h.call(service, OP.rename, { id: id, tabId: id, title: 'Renamed', name: 'Renamed', value: 'Renamed' }, 'rename');
  await h.call(service, OP.color, { id: id, tabId: id, color: '#ff0000', value: '#ff0000' }, 'setColor');
  await h.call(service, OP.pin, { id: id, tabId: id, pinned: true, value: true }, 'pin');
  await h.call(service, OP.group, { id: id, tabId: id, groupId: 'G1', group: 'G1', name: 'G1' }, 'group');
  await h.call(service, OP.reorder, {
    id: id, tabId: id, from: 0, to: tabs.length - 1, index: tabs.length - 1, order: tabs.length - 1
  }, 'reorder');

  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after edits');
  const edited = tabs.find(function (t) { return tabHasId(t, id); });
  assert.ok(edited, 'edited tab must still be present');
  assert.match(String(edited.title || edited.name || ''), /renamed/i, 'rename must be observable');
  assert.equal(String(edited.color || '').toLowerCase(), '#ff0000', 'color must be observable');
  assert.ok(edited.pinned === true || edited.isPinned === true, 'pin must be observable');
  assert.ok(edited.groupId === 'G1' || edited.group === 'G1', 'group must be observable');
  assert.ok(!tabHasId(tabs[0], id), 'reorder must have moved the tab off the first position');
  built.box.close();
});

/* ------------------------------------------------------- §9 close guards */

test('§9 unsaved-change close guard: one tab survives unconfirmed close', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const service = built.service;
  h.findMethod(service, OP.close, 'close');

  await h.call(service, OP.create, { bookId: 300, title: 'Unsaved', name: 'Unsaved', page: 1, dirty: true, unsaved: true }, 'create');
  let tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after create');
  const id = h.tabId(tabs[0]);
  const markUnsaved = h.findMethodOrNull(service, [/dirty|unsaved|mark/i]);
  if (markUnsaved) {
    await markUnsaved({ id: id, tabId: id, dirty: true, unsaved: true, value: true });
  }

  const guarded = await h.attempt(function () {
    return h.call(service, OP.close, { id: id, tabId: id, force: false, confirm: false, discard: false }, 'close (guard)');
  });
  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after guarded close');
  assert.ok(tabs.some(function (t) { return tabHasId(t, id); }),
    `unsaved tab must survive an unconfirmed close (guard returned ${JSON.stringify(guarded.value || String(guarded.error && guarded.error.message))})`);

  await h.call(service, OP.close, { id: id, tabId: id, force: true, confirm: true, discard: true }, 'close (confirmed)');
  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after confirmed close');
  assert.ok(!tabs.some(function (t) { return tabHasId(t, id); }), 'confirmed close must remove the tab');
  built.box.close();
});

test('§9 unsaved-change close guard: group and all respect confirmation', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const service = built.service;
  const closeGroup = h.findMethod(service, OP.closeGroup, 'closeGroup');
  const closeAll = h.findMethod(service, OP.closeAll, 'closeAll');

  await createTabs(service, 2, 'Grouped', { dirty: true, unsaved: true });
  let tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'initial list');
  const ids = tabs.map(h.tabId);

  const guardedGroup = await h.attempt(function () {
    return closeGroup({ groupId: 'G1', group: 'G1', force: false, confirm: false, discard: false });
  });
  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after guarded group close');
  assert.equal(tabs.length, 2,
    `group close without confirmation must keep both tabs (got ${JSON.stringify(guardedGroup.value || String(guardedGroup.error && guardedGroup.error.message))})`);

  await closeAll({ groupId: 'G1', group: 'G1', force: false, confirm: false, discard: false });
  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after guarded closeAll');
  assert.equal(tabs.length, 2, 'closeAll without confirmation must keep unsaved tabs');

  await closeAll({ force: true, confirm: true, discard: true, groupId: 'G1', group: 'G1' });
  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after confirmed closeAll');
  assert.equal(tabs.length, 0, 'confirmed closeAll must leave no tabs');
  assert.ok(ids.length === 2, 'setup sanity: two distinct tabs were created');
  built.box.close();
});

/* -------------------------------------------------------- §9 persistence */

test('§9 restart snapshot round-trip restores tabs', async function () {
  const mod = h.loadModule();
  const box = h.createDb();
  try {
    const first = await h.fresh(mod, { box: box });
    await h.call(first.service, OP.create, { bookId: 400, title: 'Persist me', name: 'Persist me', page: 7 }, 'create');

    const snapshot = h.unwrap(await h.call(first.service, OP.snapshot, {}, 'snapshot'));
    assert.ok(snapshot != null, 'snapshot must return serializable state');
    const serial = JSON.stringify(snapshot);
    assert.ok(serial.length > 2, 'snapshot must be JSON-serializable and non-empty');

    // A fresh service over the same DB models an application restart.
    const second = await h.fresh(mod, { box: box });
    await h.call(second.service, OP.restore, h.restorePayload(snapshot), 'restore');
    const tabs = h.assertTabs(await h.call(second.service, OP.list, {}, 'list'), 'list after restore');
    assert.ok(tabs.some(function (t) { return /persist me/i.test(String(t.title || t.name || '')); }),
      'restored snapshot must bring back the saved tab');

    // Independent of an explicit restore, a fresh service over the same DB
    // must see persisted tabs (restore-after-restart requirement).
    const third = await h.fresh(mod, { box: box });
    const persisted = h.assertTabs(await h.call(third.service, OP.list, {}, 'list'), 'list from fresh service');
    assert.ok(persisted.length >= 1, 'tabs must be visible to a fresh service over the same DB');
  } finally {
    box.close();
  }
});

/* --------------------------------------------------------- §9 LRU + recent */

test('§9 LRU suspension under a memory budget keeps the most recent tabs loaded', async function () {
  const mod = h.loadModule();
  const budget = 2;
  const settingsValues = {
    'workspaceTabs.memoryBudget': budget,
    'workspace-tabs.memoryBudget': budget,
    memoryBudget: budget,
    maxLoadedTabs: budget,
    maxActiveTabs: budget,
    tabsMemoryBudget: budget
  };
  const built = await h.fresh(mod, { settingsValues: settingsValues });
  const service = built.service;
  h.findMethod(service, OP.activate, 'activate/touch');

  await createTabs(service, 5, 'LRU');
  let tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after create');
  const ids = tabs.map(h.tabId);
  assert.equal(ids.length, 5, 'setup sanity: five tabs created');

  // Access every tab in a known order; the last one is the most recent.
  for (const id of ids) {
    await h.call(service, OP.activate, { id: id, tabId: id, loaded: true, active: true }, 'activate');
  }

  tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after accesses');
  const suspended = tabs.filter(h.isSuspended);
  assert.ok(suspended.length > 0, 'at least one tab must be suspended under a 2-tab budget');
  assert.ok(suspended.length < tabs.length, 'not every tab may be suspended');
  const mostRecent = tabs.find(function (t) { return tabHasId(t, ids[ids.length - 1]); });
  assert.ok(mostRecent, 'most recently accessed tab must still be listed');
  assert.ok(!h.isSuspended(mostRecent), 'most recently accessed tab must NOT be suspended');
  built.box.close();
});

test('§9 recent access ordering is most-recent-first', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const service = built.service;
  h.findMethod(service, OP.recent, 'recent');

  await createTabs(service, 4, 'Recent');
  const tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after create');
  const ids = tabs.map(h.tabId);
  assert.equal(ids.length, 4, 'setup sanity: four tabs created');

  for (const id of [ids[2], ids[0], ids[3]]) {
    await h.call(service, OP.activate, { id: id, tabId: id, loaded: true }, 'activate');
  }

  const recent = h.unwrap(await h.call(service, OP.recent, {}, 'recent'));
  const seq = Array.isArray(recent)
    ? recent
    : (recent && typeof recent === 'object' && Array.isArray(recent.items) ? recent.items : []);
  const recentIds = seq.map(function (x) {
    const id = h.tabId(x);
    return String(id != null ? id : x);
  });
  assert.ok(recentIds.length >= 3, 'recent() must return at least the three accessed tabs');
  assert.equal(recentIds[0], String(ids[3]), 'the last accessed tab must be first in the recent list');
  built.box.close();
});

/* -------------------------------------------------------- §7(b) invalid input */

test('§7(b) invalid input is rejected (not silently accepted)', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const service = built.service;
  // Require all verbs up front so a missing method cannot masquerade as a
  // passing "rejected invalid input" assertion.
  for (const [pattern, label] of [
    [OP.create, 'create'], [OP.rename, 'rename'], [OP.close, 'close'], [OP.color, 'setColor']
  ]) {
    h.findMethod(service, pattern, label);
  }

  const badCreates = [null, undefined, 42, 'x', { bookId: -1 }, { bookId: NaN }];
  for (const payload of badCreates) {
    const result = await h.attempt(function () { return h.call(service, OP.create, payload, 'create'); });
    const rejected = !result.ok || (result.value && result.value.ok === false);
    assert.ok(rejected, `create must reject invalid input ${JSON.stringify(payload) === '' ? String(payload) : JSON.stringify(payload)}`);
  }

  for (const [pattern, label] of [[OP.rename, 'rename'], [OP.close, 'close'], [OP.color, 'setColor']]) {
    const result = await h.attempt(function () {
      return h.call(service, pattern, { id: -1, tabId: -1, bogus: true }, label);
    });
    assert.ok(!result.ok || (result.value && result.value.ok === false), `${label} must reject an invalid id`);
  }

  const tabs = h.assertTabs(await h.call(service, OP.list, {}, 'list'), 'list after invalid-input attempts');
  assert.equal(tabs.length, 0, 'invalid inputs must not create or mutate tabs');
  built.box.close();
});
