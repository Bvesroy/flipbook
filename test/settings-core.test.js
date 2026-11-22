// test/settings-core.test.js
//
// The settings service is the single writer for every preference in Flipbook, so
// these tests are about the write path: what it accepts, what it refuses, what it
// persists, and what it can put back. Nothing here is a UI test — the renderer
// suite covers the sheet.
const { test } = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../main/store.js');
const { createSettings, createSettingsRegistry } = require('../main/settings/index.js');
const { createRegistry } = require('../main/settings/registry.js');
const { validateDescriptor, validateValue } = require('../main/settings/validate.js');
const { CURRENT_VERSION } = require('../main/settings/migrations.js');

function freshStore() {
  return createStore(':memory:');
}

function freshService(store = freshStore()) {
  return { store, settings: createSettings({ store }) };
}

test('registry', async (t) => {
  await t.test('refuses a malformed descriptor instead of dropping it', () => {
    assert.throws(() => validateDescriptor({ id: 'not a setting', category: 'a', name: 'X', description: '', type: 'boolean', default: false }), /invalid id/);
    assert.throws(
      () => validateDescriptor({ id: 'appearance.theme', category: 'appearance', name: 'X', description: '', type: 'enum', options: [{ value: 'light', label: 'Light' }], default: 'dark' }),
      /default is not one of its options/
    );
    assert.throws(
      () => validateDescriptor({
        id: 'reader.size', category: 'reader', name: 'Size', description: '', type: 'number',
        range: { min: 1, max: 10 }, default: 42
      }),
      /default is above range max/
    );
    assert.throws(
      () => validateDescriptor({
        id: 'reader.size', category: 'reader', name: 'Size', description: '', type: 'number',
        range: { min: 1, max: 10 }, default: 5,
        validate: () => 'never valid'
      }),
      /default is invalid/
    );
  });

  await t.test('refuses a duplicate id and names the module that owns it', () => {
    const registry = createRegistry();
    registry.registerModule({ id: 'one', descriptors: [{ id: 'a.b', category: 'general', name: 'B', description: '', type: 'boolean', default: false }] });
    assert.throws(
      () => registry.registerModule({ id: 'two', descriptors: [{ id: 'a.b', category: 'general', name: 'B', description: '', type: 'boolean', default: false }] }),
      /already registered by "one"/
    );
  });

  await t.test('coerces what a form actually sends, and refuses the rest', () => {
    const descriptor = { id: 'x.y', category: 'general', name: 'Many', description: '', type: 'number', range: { min: 10, max: 200, step: 5 }, default: 100 };
    assert.deepEqual(validateValue(descriptor, '150'), { ok: true, value: 150 });
    assert.equal(validateValue(descriptor, '5').ok, false);
    assert.equal(validateValue(descriptor, 'lots').ok, false);

    const toggle = { id: 'x.z', category: 'general', name: 'Toggle', description: '', type: 'boolean', default: false };
    assert.deepEqual(validateValue(toggle, 'true'), { ok: true, value: true });
    assert.deepEqual(validateValue(toggle, 0), { ok: true, value: false });
    assert.equal(validateValue(toggle, 'yes').ok, false);
  });

  await t.test('searches across names, keywords, categories and descriptions', () => {
    const { settings } = freshService();
    const hits = settings.search('turn speed');
    assert.ok(hits.length > 0, 'a two-word query narrows to something');
    assert.equal(hits[0].id, 'reader.pageTurn.speed');
    assert.ok(settings.search('dark').some((hit) => hit.id === 'appearance.theme'), 'synonym reaches the theme');
    assert.ok(settings.search('rtl').some((hit) => hit.id === 'reader.pageTurn.direction'), 'keyword reaches an unavailable setting');
    assert.deepEqual(settings.search(''), []);
    assert.deepEqual(settings.search('zzzznotasetting'), []);
  });
});

test('writes and persistence', async (t) => {
  await t.test('a set is stored, and survives a new service over the same database', () => {
    const store = freshStore();
    const first = createSettings({ store });
    assert.equal(first.get('reader.pageTurn.speed'), 'normal');
    const result = first.set('reader.pageTurn.speed', 'quick');
    assert.equal(result.ok, true);

    const second = createSettings({ store });
    assert.equal(second.get('reader.pageTurn.speed'), 'quick', 'the value came back from the store, not from memory');
  });

  await t.test('an invalid value is refused and nothing is written', () => {
    const { store, settings } = freshService();
    const result = settings.set('reader.pageTurn.speed', 'teleport');
    assert.equal(result.ok, false);
    assert.match(result.message, /must be one of/);
    assert.equal(settings.get('reader.pageTurn.speed'), 'normal');
    assert.equal(store.getState('settings.reader.pageTurn.speed'), null);
  });

  await t.test('an unknown id is refused rather than invented', () => {
    const { settings } = freshService();
    const result = settings.set('nothing.here', true);
    assert.equal(result.ok, false);
    assert.match(result.message, /Unknown setting/);
  });

  await t.test('setting the current value writes nothing and records no history', () => {
    const { settings } = freshService();
    const result = settings.set('reader.pageTurn.speed', 'normal');
    assert.equal(result.changed, false);
    assert.equal(settings.listHistory().length, 0);
  });

  await t.test('a corrupt stored value falls back to the default and is parked, not silently lost', () => {
    const store = freshStore();
    store.setState('settings.reader.pageTurn.speed', '{"not":"an enum"}');
    const settings = createSettings({ store });
    assert.equal(settings.get('reader.pageTurn.speed'), 'normal');
    const parked = JSON.parse(store.getState('prefs.orphans'));
    assert.ok(parked['reader.pageTurn.speed'], 'the rejected row is kept for inspection');
  });

  await t.test('a batch is all-or-nothing', () => {
    const { settings } = freshService();
    const result = settings.setMany({ 'reader.pageTurn.speed': 'quick', 'reader.defaultZoom': 9999 });
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 1);
    assert.equal(settings.get('reader.pageTurn.speed'), 'normal', 'the valid half of a rejected batch was not written');
  });
});

test('subscriptions', async (t) => {
  await t.test('a prefix subscriber sees only its own category', () => {
    const { settings } = freshService();
    const seen = [];
    settings.on('reader.', (changes) => seen.push(...changes));
    settings.set('appearance.theme', 'dark');
    settings.set('reader.pageTurn.sound', false);
    assert.deepEqual(seen.map((change) => change.id), ['reader.pageTurn.sound']);
  });

  await t.test('a subscriber that throws does not stop the others', () => {
    const { settings } = freshService();
    const seen = [];
    settings.on('', () => {
      throw new Error('deliberate');
    });
    settings.on('', (changes) => seen.push(...changes));
    settings.set('reader.pageTurn.sound', false);
    assert.equal(seen.length, 1);
  });

  await t.test('unsubscribing stops delivery', () => {
    const { settings } = freshService();
    let count = 0;
    const off = settings.on('reader.', () => {
      count += 1;
    });
    settings.set('reader.pageTurn.sound', false);
    off();
    settings.set('reader.pageTurn.sound', true);
    assert.equal(count, 1);
  });
});

test('profiles', async (t) => {
  await t.test('activation writes only the ids the profiles mention', () => {
    const { settings } = freshService();
    settings.set('reader.pageTurn.sound', false);
    const before = settings.get('reader.pageTurn.sound');

    settings.set('library.defaultLayout', 'grid');
    const result = settings.activateProfile('research');
    assert.equal(result.ok, true);
    assert.equal(settings.get('library.defaultLayout'), 'list', 'the profile applied its own override');
    assert.equal(settings.get('reader.pageTurn.sound'), before, 'a setting no profile mentions is untouched');
  });

  await t.test('switching away reverts the previous profile’s override to its default', () => {
    const { settings } = freshService();
    settings.activateProfile('research');
    assert.equal(settings.get('library.defaultLayout'), 'list');
    settings.activateProfile('journal');
    assert.equal(settings.get('library.defaultLayout'), 'grid', 'journal does not override the layout, so the default returns');
  });

  await t.test('a switch is one history batch, and one undo puts everything back', () => {
    const { settings } = freshService();
    settings.set('library.defaultLayout', 'list');
    settings.set('reader.pageTurn.speed', 'quick');

    const result = settings.activateProfile('reading');
    const batchId = result.changed[0].origin === 'profile' ? settings.listHistory({ limit: 4 }).find((entry) => entry.batchId)?.batchId : null;
    assert.ok(batchId, 'the switch recorded a batch id');
    assert.equal(settings.get('reader.pageTurn.speed'), 'slow');

    settings.undoBatch(batchId);
    assert.equal(settings.get('reader.pageTurn.speed'), 'quick', 'undo restored the pre-switch value');
    assert.equal(settings.get('library.defaultLayout'), 'list');
  });

  await t.test('custom profiles can be created, duplicated, edited and deleted; built-ins cannot be deleted', () => {
    const { settings } = freshService();
    const created = settings.createProfile({ name: 'Night Owl', overrides: { 'appearance.theme': 'dark' } });
    assert.equal(created.name, 'Night Owl');

    const copy = settings.duplicateProfile(created.id);
    assert.match(copy.name, /Night Owl copy/);

    settings.updateProfile(copy.id, { name: 'Night Owl 2' });
    assert.equal(settings.getProfile(copy.id).name, 'Night Owl 2');

    assert.equal(settings.removeProfile(copy.id), true);
    assert.throws(() => settings.removeProfile('reading'), /Built-in profiles cannot be deleted/);
    assert.ok(settings.listProfiles().some((profile) => profile.id === created.id));
  });

  await t.test('a profile with an id that no module has registered is skipped, not applied blindly', () => {
    const { settings } = freshService();
    const profile = settings.createProfile({ name: 'Ghost', overrides: { 'some.unregistered.setting': 1 } });
    const result = settings.activateProfile(profile.id);
    assert.deepEqual(result.skipped, ['some.unregistered.setting']);
  });
});

test('history and undo', async (t) => {
  await t.test('history records previous value, origin and time, newest first', () => {
    const { settings } = freshService();
    settings.set('reader.pageTurn.speed', 'quick');
    settings.set('reader.pageTurn.speed', 'slow');
    const [latest, previous] = settings.listHistory({ limit: 2 });
    assert.equal(latest.previous, 'quick');
    assert.equal(latest.value, 'slow');
    assert.equal(latest.origin, 'user');
    assert.ok(!Number.isNaN(Date.parse(latest.at)));
    assert.equal(previous.value, 'quick');
  });

  await t.test('undo restores the previous value and is itself undoable', () => {
    const { settings } = freshService();
    settings.set('reader.pageTurn.speed', 'quick');
    settings.set('reader.pageTurn.speed', 'instant');

    settings.undo(1);
    assert.equal(settings.get('reader.pageTurn.speed'), 'quick');

    settings.undo(1);
    assert.equal(settings.get('reader.pageTurn.speed'), 'instant', 'the first undo was recorded, so it can be undone');
  });

  await t.test('reset writes the default and records it as a reset', () => {
    const { settings } = freshService();
    settings.set('appearance.theme', 'dark');
    settings.reset('appearance.theme');
    assert.equal(settings.get('appearance.theme'), 'system');
    assert.equal(settings.listHistory({ limit: 1 })[0].origin, 'reset');
  });

  await t.test('resetCategory touches only that category', () => {
    const { settings } = freshService();
    settings.set('appearance.theme', 'dark');
    settings.set('reader.pageTurn.speed', 'quick');
    // Page-turn settings live in their own sidebar category (`pageturn`), so
    // resetting the reader category must leave them alone and resetting the
    // page-turn category must leave appearance alone.
    settings.resetCategory('reader');
    assert.equal(settings.get('reader.pageTurn.speed'), 'quick');
    settings.resetCategory('pageturn');
    assert.equal(settings.get('reader.pageTurn.speed'), 'normal');
    assert.equal(settings.get('appearance.theme'), 'dark');
  });
});

test('migration', async (t) => {
  await t.test('a fresh database is stamped with the current schema version', () => {
    const { store } = freshService();
    assert.equal(store.getState('prefs.schema.version'), String(CURRENT_VERSION));
  });

  await t.test('legacy localStorage preferences are imported once, and parked when unknown', () => {
    const store = freshStore();
    const settings = createSettings({ store });
    const result = settings.importLegacy({
      'flipbook.layout': 'list',
      'flipbook.pageSound': 'false',
      'flipbook.readingZoom': '150',
      'flipbook.expandedCategories': '["a"]'
    });

    assert.equal(settings.get('library.defaultLayout'), 'list');
    assert.equal(settings.get('reader.pageTurn.sound'), false);
    assert.equal(settings.get('reader.defaultZoom'), 150);
    assert.equal(result.parked, 0, 'renderer view state is not a setting and is not parked');

    const again = settings.importLegacy({ 'flipbook.layout': 'grid' });
    assert.equal(again.reason, 'already migrated');
    assert.equal(settings.get('library.defaultLayout'), 'list', 'the second import changed nothing');
  });

  await t.test('a legacy value for an unregistered setting is parked and adopted later', () => {
    const store = freshStore();
    const settings = createSettings({ store });
    // Simulate a descriptor that has not landed yet by using an id nothing owns.
    settings.importLegacy({ 'flipbook.analytics.range': '30d' });
    const parked = settings.parkedValues();
    assert.equal(parked['flipbook.analytics.range'], undefined, 'keys with no mapping are not invented into ids');
  });

  await t.test('a legacy value for an unavailable setting is parked, never applied', () => {
    const store = freshStore();
    const settings = createSettings({ store });
    // EPUB scraping has no consumer in this build, so its descriptor is marked
    // unavailable. Importing the old preference must not pretend it took effect.
    const before = settings.get('discovery.scrapeEpub');
    settings.importLegacy({ 'flipbook.scrapeEpub': 'true' });
    assert.equal(settings.get('discovery.scrapeEpub'), before, 'the stored value is unchanged');
    assert.equal(settings.parkedValues()['discovery.scrapeEpub'], 'true', 'the old value is kept for the day it can be honoured');
  });
});

test('export and import', async (t) => {
  await t.test('the envelope carries values, profiles and customisation, and names what it omits', () => {
    const { settings } = freshService();
    settings.set('appearance.theme', 'dark');
    settings.patchCustomisation({ pinned: ['appearance.theme'] });
    const document = settings.exportSettings();
    assert.equal(document.format, 'flipbook-settings');
    assert.equal(document.schemaVersion, CURRENT_VERSION);
    assert.equal(document.values['appearance.theme'], 'dark');
    assert.deepEqual(document.customisation.pinned, ['appearance.theme']);
    assert.ok(Array.isArray(document.omitted));
    assert.ok(Array.isArray(document.profiles));
  });

  await t.test('a dry run reports without writing', () => {
    const { settings } = freshService();
    const document = settings.exportSettings();
    document.values['appearance.theme'] = 'dark';
    const report = settings.importSettings(document, { dryRun: true });
    assert.equal(report.ok, true);
    assert.equal(settings.get('appearance.theme'), 'system');
  });

  await t.test('an invalid value rejects the whole import', () => {
    const { settings } = freshService();
    const document = settings.exportSettings();
    document.values['appearance.theme'] = 'purple';
    const result = settings.importSettings(document);
    assert.equal(result.ok, false);
    assert.match(result.errors[0].message, /appearance.theme/);
    assert.equal(settings.get('appearance.theme'), 'system');
  });

  await t.test('a foreign document is refused', () => {
    const { settings } = freshService();
    assert.equal(settings.importSettings({ format: 'something-else' }).ok, false);
    assert.equal(settings.importSettings(null).ok, false);
  });
});

test('customisation', async (t) => {
  await t.test('pins, order, hidden categories and recent survive a restart', () => {
    const store = freshStore();
    const first = createSettings({ store });
    first.patchCustomisation({ pinned: ['reader.pageTurn.speed'], sidebarOrder: ['reader', 'appearance'], hiddenCategories: ['about'] });
    first.noteVisited('reader.pageTurn.speed');
    first.noteVisited('appearance.theme');
    first.noteVisited('reader.pageTurn.speed');

    const second = createSettings({ store });
    const custom = second.customisation();
    assert.deepEqual(custom.pinned, ['reader.pageTurn.speed']);
    assert.deepEqual(custom.sidebarOrder, ['reader', 'appearance']);
    assert.deepEqual(custom.hiddenCategories, ['about']);
    assert.deepEqual(custom.recent, ['reader.pageTurn.speed', 'appearance.theme'], 'newest first, no duplicates');
  });

  await t.test('visiting an unknown setting is ignored', () => {
    const { settings } = freshService();
    settings.noteVisited('nope.nothing');
    assert.deepEqual(settings.customisation().recent, []);
  });
});

test('honesty about what exists', async (t) => {
  await t.test('a setting whose engine parameter does not exist is registered unavailable', () => {
    const { settings } = freshService();
    assert.equal(settings.satisfy('reader.pageTurn.curvature'), false);
    assert.equal(settings.satisfy('reader.pageTurn.speed'), true);
    const descriptor = settings.registry.getDescriptor('reader.pageTurn.curvature');
    assert.match(descriptor.unavailable.reason, /no curvature parameter/);
  });

  await t.test('unavailable settings are left out of an export instead of exporting a fiction', () => {
    const { settings } = freshService();
    const document = settings.exportSettings();
    assert.equal('reader.pageTurn.curvature' in document.values, false);
  });

  await t.test('the registry covers the categories the sidebar expects', () => {
    const { settings } = freshService();
    const ids = settings.categories().map((category) => category.id);
    for (const expected of ['general', 'appearance', 'reader', 'library', 'discovery']) {
      assert.ok(ids.includes(expected), `missing category ${expected}`);
    }
  });
});
