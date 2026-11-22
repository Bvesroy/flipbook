/* ============================================================================
   test/nav-system.test.js — Pure-Node tests for AGENT 2 navigation system.

   Tests all pure-JS logic from renderer/nav/:
     • NavRouter: register, go, sections, history delegation
     • ShortcutRegistry: parse, stringify, matches, register, setShortcut
     • NavHistory: labelForState
     • NavPalette: register, search, score
     • NavTheme: set/get/active/resolved
     • NavFavorites: pin/unpin/isPinned/list
     • ContextMenu: build (item shape only, no DOM)

   None of these tests require Electron or a renderer; they run with:
     node --test test/nav-system.test.js
   ============================================================================ */
'use strict';

const { test, describe, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

/* ------------------------------------------------------------------
   Minimal browser-environment stubs so each module can be require()d
   ------------------------------------------------------------------ */

// Provide a minimal localStorage stub
global.localStorage = (() => {
  let store = {};
  return {
    getItem:    (k) => store[k] !== undefined ? store[k] : null,
    setItem:    (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    clear:      () => { store = {}; }
  };
})();

// Provide window so modules that check typeof window still work
global.window = { Store: null };

// Suppress console.warn from NavRouter for unknown sections in tests
const origWarn = console.warn;
function silenceWarnings() { console.warn = () => {}; }
function restoreWarnings() { console.warn = origWarn; }

/* ------------------------------------------------------------------
   Load modules
   Each is an IIFE that sets global.window.X — we call require() and
   then destructure from global.window after.
   ------------------------------------------------------------------ */

// Router
require('../renderer/nav/router.js');
const NavRouter = global.window.NavRouter;

// ShortcutRegistry
// ShortcutRegistry calls document.addEventListener at init() — stub it.
global.document = {
  addEventListener:    () => {},
  removeEventListener: () => {},
  getElementById:      () => null,
  documentElement:     { setAttribute: () => {}, removeAttribute: () => {}, style: { setProperty: () => {} } }
};
global.window.matchMedia = () => ({ matches: false, addEventListener: () => {} });

require('../renderer/nav/shortcut-registry.js');
const ShortcutRegistry = global.window.ShortcutRegistry;

// History (labelForState only — no DOM needed)
require('../renderer/nav/history.js');
const NavHistory = global.window.NavHistory;

// Command Palette
require('../renderer/nav/command-palette.js');
const NavPalette = global.window.NavPalette;

// Theme
require('../renderer/nav/theme.js');
const NavTheme = global.window.NavTheme;

// Favorites
require('../renderer/nav/favorites.js');
const NavFavorites = global.window.NavFavorites;

/* ============================================================
   1. NavRouter
   ============================================================ */

describe('NavRouter — section registry', () => {
  test('DEFAULT_SECTIONS are all registered', () => {
    const ids = NavRouter.sections().map((s) => s.id);
    const expected = ['home', 'all', 'reading', 'favorites', 'archives',
      'journal', 'analytics', 'reader', 'discovery', 'research', 'graph',
      'chemistry', 'settings'];
    for (const id of expected) {
      assert.ok(ids.includes(id), `missing section: ${id}`);
    }
  });

  test('register() adds a new section', () => {
    NavRouter.register({ id: 'test-section', label: 'Test', view: 'test', icon: 'book' });
    const s = NavRouter.get('test-section');
    assert.ok(s, 'section should exist');
    assert.equal(s.label, 'Test');
    NavRouter.unregister('test-section');
  });

  test('register() merges into existing descriptor', () => {
    NavRouter.register({ id: 'journal', label: 'Journals Updated', view: 'journal' });
    const s = NavRouter.get('journal');
    assert.equal(s.label, 'Journals Updated');
    // Restore
    NavRouter.register({ id: 'journal', label: 'Journal', icon: 'note', view: 'journal', group: 'library', pinnable: true });
  });

  test('register() throws when id missing', () => {
    assert.throws(() => NavRouter.register({ view: 'x' }), /id and view are required/);
  });

  test('register() throws when view missing', () => {
    assert.throws(() => NavRouter.register({ id: 'x' }), /id and view are required/);
  });

  test('unregister() removes a section and fires change listener', () => {
    let fired = false;
    const unsub = NavRouter.onSectionsChange(() => { fired = true; });
    NavRouter.register({ id: 'tmp', label: 'Tmp', view: 'tmp' });
    fired = false;
    NavRouter.unregister('tmp');
    assert.ok(fired, 'change listener should fire');
    assert.equal(NavRouter.get('tmp'), null);
    unsub();
  });

  test('sections() returns all registered sections', () => {
    const all = NavRouter.sections();
    assert.ok(Array.isArray(all));
    assert.ok(all.length >= 13);
  });

  test('get() returns null for unknown id', () => {
    assert.equal(NavRouter.get('no-such-section'), null);
  });

  test('go() returns false for unknown section', () => {
    silenceWarnings();
    const result = NavRouter.go('no-such-section');
    restoreWarnings();
    assert.equal(result, false);
  });

  test('go() calls activate hook if present', () => {
    let activated = false;
    NavRouter.register({
      id:       'hook-test',
      label:    'Hook Test',
      view:     'hook-test',
      activate: () => { activated = true; }
    });
    // Need a minimal Store stub
    const prevStore = global.window.Store;
    global.window.Store = { navigate: () => {}, state: {} };
    NavRouter.go('hook-test');
    global.window.Store = prevStore;
    assert.ok(activated, 'activate hook should be called');
    NavRouter.unregister('hook-test');
  });

  test('go() returns true for a valid section', () => {
    const prevStore = global.window.Store;
    global.window.Store = { navigate: () => {}, state: {} };
    const result = NavRouter.go('journal');
    global.window.Store = prevStore;
    assert.equal(result, true);
  });

  test('go() calls Settings.open() for settings section', () => {
    let opened = false;
    const prevSettings = global.window.Settings;
    global.window.Settings = { open: () => { opened = true; } };
    NavRouter.go('settings');
    global.window.Settings = prevSettings;
    assert.ok(opened, 'Settings.open should be called');
  });

  test('go() calls Reader.show() for reader section', () => {
    let shown = false;
    const prevReader = global.window.Reader;
    global.window.Reader = { show: () => { shown = true; } };
    NavRouter.go('reader');
    global.window.Reader = prevReader;
    assert.ok(shown, 'Reader.show should be called');
  });

  test('placeholder section renders without crashing', () => {
    // chemistry is placeholder; go() calls _showPlaceholder which is a no-op
    // in Node (no document.getElementById); just ensure it returns true.
    const prevStore = global.window.Store;
    global.window.Store = { navigate: () => {}, state: {} };
    const result = NavRouter.go('chemistry');
    global.window.Store = prevStore;
    assert.equal(result, true);
  });

  test('onSectionsChange fires on register', () => {
    let count = 0;
    const unsub = NavRouter.onSectionsChange(() => { count++; });
    NavRouter.register({ id: 'tmp2', label: 'Tmp2', view: 'tmp2' });
    NavRouter.unregister('tmp2');
    assert.ok(count >= 1, 'listener should fire at least once');
    unsub();
  });

  test('back()/forward() delegate to window.Store', () => {
    let backed = false, forwarded = false;
    const prevStore = global.window.Store;
    global.window.Store = {
      goBack:    () => { backed    = true; return true; },
      goForward: () => { forwarded = true; return true; },
      canGoBack: () => true,
      canGoForward: () => false
    };
    assert.equal(NavRouter.back(), true);
    assert.ok(backed);
    assert.equal(NavRouter.forward(), true);
    assert.ok(forwarded);
    assert.equal(NavRouter.canBack(), true);
    assert.equal(NavRouter.canForward(), false);
    global.window.Store = prevStore;
  });
});

/* ============================================================
   2. ShortcutRegistry
   ============================================================ */

describe('ShortcutRegistry — parsing and matching', () => {
  test('parse() handles Meta+K', () => {
    const d = ShortcutRegistry.parse('Meta+K');
    assert.equal(d.meta, true);
    assert.equal(d.shift, false);
    assert.equal(d.alt, false);
    assert.equal(d.ctrl, false);
    assert.equal(d.key, 'k');
  });

  test('parse() handles Meta+Shift+P', () => {
    const d = ShortcutRegistry.parse('Meta+Shift+P');
    assert.equal(d.meta, true);
    assert.equal(d.shift, true);
    assert.equal(d.key, 'p');
  });

  test('parse() handles Control+Alt+Z', () => {
    const d = ShortcutRegistry.parse('Control+Alt+Z');
    assert.equal(d.ctrl, true);
    assert.equal(d.alt, true);
    assert.equal(d.key, 'z');
  });

  test('parse() returns null for empty string', () => {
    assert.equal(ShortcutRegistry.parse(''), null);
    assert.equal(ShortcutRegistry.parse(null), null);
  });

  test('parse() returns null when key part missing', () => {
    // "Meta+" — just a modifier with no key
    // The key would be '' which is falsy, so parse returns null
    assert.equal(ShortcutRegistry.parse('Meta+'), null);
  });

  test('stringify() round-trips Meta+Shift+K', () => {
    const d = ShortcutRegistry.parse('Meta+Shift+K');
    const s = ShortcutRegistry.stringify(d);
    assert.ok(s.includes('Meta'), 'should contain Meta');
    assert.ok(s.includes('Shift'), 'should contain Shift');
    assert.ok(s.toLowerCase().includes('k'), 'should contain K');
  });

  test('stringify() returns empty string for null', () => {
    assert.equal(ShortcutRegistry.stringify(null), '');
  });

  test('matches() returns true for matching event', () => {
    const d = ShortcutRegistry.parse('Meta+K');
    const fakeEvent = { metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, key: 'k', code: 'keyK' };
    assert.equal(ShortcutRegistry.matches(fakeEvent, d), true);
  });

  test('matches() returns false when modifier differs', () => {
    const d = ShortcutRegistry.parse('Meta+K');
    const fakeEvent = { metaKey: false, shiftKey: false, altKey: false, ctrlKey: false, key: 'k', code: 'keyK' };
    assert.equal(ShortcutRegistry.matches(fakeEvent, d), false);
  });

  test('matches() returns false for null descriptor', () => {
    assert.equal(ShortcutRegistry.matches({}, null), false);
  });
});

describe('ShortcutRegistry — register and customise', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('register() adds an entry to the list', () => {
    ShortcutRegistry.register('test.action', {
      label:    'Test Action',
      group:    'Testing',
      shortcut: 'Meta+T',
      handler:  () => {}
    });
    const entry = ShortcutRegistry.list().find((e) => e.id === 'test.action');
    assert.ok(entry, 'entry should exist');
    assert.equal(entry.label, 'Test Action');
    assert.equal(entry.shortcut, 'Meta+T');
  });

  test('register() throws when id missing', () => {
    assert.throws(() => ShortcutRegistry.register(null, {}), /id required/);
  });

  test('setShortcut() updates the entry', () => {
    ShortcutRegistry.register('test.action2', {
      label:    'Test 2',
      shortcut: 'Meta+Y'
    });
    ShortcutRegistry.setShortcut('test.action2', 'Meta+Shift+Y');
    const entry = ShortcutRegistry.list().find((e) => e.id === 'test.action2');
    assert.equal(entry.shortcut, 'Meta+Shift+Y');
  });

  test('setShortcut() returns false for unknown id', () => {
    assert.equal(ShortcutRegistry.setShortcut('no.such.id', 'Meta+Z'), false);
  });

  test('resetShortcut() restores default for builtin', () => {
    // Ensure nav.commandPalette is registered (init() may not have run in Node env)
    ShortcutRegistry.register('nav.commandPalette', {
      label:    'Command Palette',
      group:    'Navigation',
      shortcut: 'Meta+K',
      builtin:  true
    });
    ShortcutRegistry.setShortcut('nav.commandPalette', 'Meta+Alt+K');
    ShortcutRegistry.resetShortcut('nav.commandPalette');
    const entry = ShortcutRegistry.list().find((e) => e.id === 'nav.commandPalette');
    assert.ok(entry, 'entry should exist');
    assert.equal(entry.shortcut, 'Meta+K');
  });

  test('list() returns all registered entries', () => {
    const all = ShortcutRegistry.list();
    assert.ok(Array.isArray(all));
    assert.ok(all.length > 0);
  });

  test('BUILTIN_DEFAULTS contains nav.commandPalette', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.commandPalette'], 'Meta+K');
  });

  test('BUILTIN_DEFAULTS contains nav.universalSearch', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.universalSearch'], 'Meta+Shift+F');
  });

  test('onShortcutsChange fires on register', () => {
    let fired = false;
    const unsub = ShortcutRegistry.onShortcutsChange(() => { fired = true; });
    ShortcutRegistry.register('test.fire', { label: 'F', shortcut: 'Meta+Q', handler: () => {} });
    assert.ok(fired);
    unsub();
  });
});

/* ============================================================
   3. NavHistory.labelForState
   ============================================================ */

describe('NavHistory — labelForState', () => {
  const { labelForState } = NavHistory;

  test('home view', () => {
    assert.equal(labelForState({ view: 'home' }), 'Home');
  });

  test('all view', () => {
    assert.equal(labelForState({ view: 'all' }), 'All Books');
  });

  test('research sub-view', () => {
    assert.equal(labelForState({ view: 'research', researchView: 'search' }), 'Search');
  });

  test('research defaults to Discover', () => {
    assert.equal(labelForState({ view: 'research', researchView: 'discover' }), 'Discover');
  });

  test('discovery sub-view', () => {
    assert.equal(labelForState({ view: 'discovery', discoveryView: 'browse' }), 'Web Browser');
  });

  test('tag view includes #', () => {
    assert.equal(labelForState({ view: 'tag', tagName: 'physics' }), '#physics');
  });

  test('unknown view returns view name', () => {
    assert.equal(labelForState({ view: 'custom-xyz' }), 'custom-xyz');
  });

  test('returns empty string for null', () => {
    assert.equal(labelForState(null), '');
  });
});

/* ============================================================
   4. NavPalette — register and search
   ============================================================ */

describe('NavPalette — command registry and fuzzy search', () => {
  before(() => {
    // Register a few known commands for search tests
    NavPalette.register('test.alpha', {
      label:    'Alpha Action',
      group:    'Test',
      keywords: ['alpha', 'one'],
      run:      () => {}
    });
    NavPalette.register('test.beta', {
      label:    'Beta Action',
      group:    'Test',
      keywords: ['beta', 'two'],
      run:      () => {}
    });
    NavPalette.register('test.gamma', {
      label:    'Gamma Thing',
      group:    'Test',
      keywords: ['gamma', 'three', 'thing'],
      run:      () => {}
    });
  });

  test('register() throws when run() missing', () => {
    assert.throws(() => NavPalette.register('x', { label: 'X' }), /run\(\) is required/);
  });

  test('register() throws when id missing', () => {
    assert.throws(() => NavPalette.register(null, { run: () => {} }), /id required/);
  });

  test('search() returns results for exact prefix', () => {
    const results = NavPalette.search('Alpha');
    const ids = results.map((r) => r.id);
    assert.ok(ids.includes('test.alpha'), 'should find test.alpha');
  });

  test('search() returns all results for empty query', () => {
    const results = NavPalette.search('');
    assert.ok(results.length > 0, 'should return all commands');
  });

  test('search() returns empty for no-match query', () => {
    const results = NavPalette.search('zzz-no-match-xyz');
    assert.equal(results.length, 0);
  });

  test('search() finds by keyword', () => {
    const results = NavPalette.search('two');
    const ids = results.map((r) => r.id);
    assert.ok(ids.includes('test.beta'), 'should find test.beta via keyword');
  });

  test('search() ranks prefix match higher than substring', () => {
    // 'Alpha' starts with 'A', 'Gamma' also but 'Alpha' prefix is longer match
    const results = NavPalette.search('Alph');
    assert.equal(results[0].id, 'test.alpha', 'exact prefix should rank first');
  });

  test('unregister() removes a command', () => {
    NavPalette.register('test.tmp', { label: 'Tmp', run: () => {} });
    NavPalette.unregister('test.tmp');
    const results = NavPalette.search('Tmp');
    assert.ok(!results.find((r) => r.id === 'test.tmp'), 'should not find after unregister');
  });

  test('isOpen() is false before open()', () => {
    assert.equal(NavPalette.isOpen(), false);
  });
});

/* ============================================================
   5. NavTheme
   ============================================================ */

describe('NavTheme — theme management', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('set() persists preference', () => {
    NavTheme.set('dark');
    assert.equal(NavTheme.get(), 'dark');
  });

  test('set() persists "light"', () => {
    NavTheme.set('light');
    assert.equal(NavTheme.get(), 'light');
  });

  test('set() defaults invalid values to auto', () => {
    NavTheme.set('banana');
    assert.equal(NavTheme.get(), 'auto');
  });

  test('active() returns "dark" when set to dark', () => {
    NavTheme.set('dark');
    assert.equal(NavTheme.active(), 'dark');
  });

  test('active() returns "light" when set to light', () => {
    NavTheme.set('light');
    assert.equal(NavTheme.active(), 'light');
  });

  test('active() follows OS when set to auto (mocked to light)', () => {
    // matchMedia stub returns matches:false (light OS)
    NavTheme.set('auto');
    assert.equal(NavTheme.active(), 'light');
  });

  test('toggle() switches dark → light', () => {
    NavTheme.set('dark');
    NavTheme.toggle();
    assert.equal(NavTheme.active(), 'light');
  });

  test('toggle() switches light → dark', () => {
    NavTheme.set('light');
    NavTheme.toggle();
    assert.equal(NavTheme.active(), 'dark');
  });

  test('onChange() fires when theme changes', () => {
    let fired = false;
    const unsub = NavTheme.onChange(() => { fired = true; });
    NavTheme.set('dark');
    assert.ok(fired, 'onChange should fire');
    unsub();
  });

  test('onChange() receives actual and preference args', () => {
    let actualArg, prefArg;
    const unsub = NavTheme.onChange((actual, pref) => { actualArg = actual; prefArg = pref; });
    NavTheme.set('dark');
    assert.equal(actualArg, 'dark');
    assert.equal(prefArg, 'dark');
    unsub();
  });
});

/* ============================================================
   6. NavFavorites
   ============================================================ */

describe('NavFavorites — pinned items', () => {
  beforeEach(() => {
    localStorage.clear();
    // Clear in-memory state by re-loading private list
    // The module exposes pin/unpin/isPinned/list; we test through those.
    const existing = NavFavorites.list();
    for (const item of existing) NavFavorites.unpin(item.id);
  });

  test('pin() adds an item', () => {
    NavFavorites.pin('section:journal', {
      type:    'section',
      label:   'Journals',
      icon:    'note',
      payload: { sectionId: 'journal' }
    });
    assert.ok(NavFavorites.isPinned('section:journal'));
  });

  test('isPinned() returns false for missing id', () => {
    assert.equal(NavFavorites.isPinned('no:such:pin'), false);
  });

  test('unpin() removes an item', () => {
    NavFavorites.pin('tmp:pin', { label: 'Tmp', icon: 'book', type: 'section', payload: {} });
    NavFavorites.unpin('tmp:pin');
    assert.equal(NavFavorites.isPinned('tmp:pin'), false);
  });

  test('list() returns pinned items', () => {
    NavFavorites.pin('p1', { label: 'P1', icon: 'book', type: 'custom', payload: {} });
    NavFavorites.pin('p2', { label: 'P2', icon: 'note', type: 'custom', payload: {} });
    const list = NavFavorites.list();
    assert.ok(list.some((i) => i.id === 'p1'));
    assert.ok(list.some((i) => i.id === 'p2'));
  });

  test('pin() is idempotent — does not duplicate', () => {
    NavFavorites.pin('dup', { label: 'Dup', icon: 'book', type: 'custom', payload: {} });
    NavFavorites.pin('dup', { label: 'Dup', icon: 'book', type: 'custom', payload: {} });
    const count = NavFavorites.list().filter((i) => i.id === 'dup').length;
    assert.equal(count, 1, 'should not duplicate');
  });

  test('list() returns items in insertion order', () => {
    NavFavorites.pin('ord1', { label: 'A', icon: 'book', type: 'custom', payload: {} });
    NavFavorites.pin('ord2', { label: 'B', icon: 'book', type: 'custom', payload: {} });
    const list = NavFavorites.list();
    const a = list.findIndex((i) => i.id === 'ord1');
    const b = list.findIndex((i) => i.id === 'ord2');
    assert.ok(a < b, 'insertion order should be preserved');
  });

  test('pinned items survive a re-load from localStorage', () => {
    NavFavorites.pin('persist-test', { label: 'P', icon: 'book', type: 'custom', payload: {} });
    // Simulate a re-load: clear in-memory list then trigger a fresh _load
    // The module doesn't expose _load directly, but we can check localStorage
    const raw = localStorage.getItem('flipbook.nav.pinned');
    assert.ok(raw, 'should persist to localStorage');
    const parsed = JSON.parse(raw);
    assert.ok(parsed.some((i) => i.id === 'persist-test'));
  });
});

/* ============================================================
   7. Router section switcher integration
   ============================================================ */

describe('NavRouter — switcher group sections', () => {
  test('all switcher sections have icon, label, view', () => {
    const switcher = NavRouter.sections().filter((s) => s.group === 'switcher');
    assert.ok(switcher.length >= 5, 'should have at least 5 switcher sections');
    for (const s of switcher) {
      assert.ok(s.icon,  `${s.id} should have an icon`);
      assert.ok(s.label, `${s.id} should have a label`);
      assert.ok(s.view,  `${s.id} should have a view`);
    }
  });

  test('chemistry section is marked as placeholder', () => {
    const s = NavRouter.get('chemistry');
    assert.ok(s, 'chemistry section should exist');
    assert.equal(s.placeholder, true);
  });

  test('journal section is in library group', () => {
    const s = NavRouter.get('journal');
    assert.equal(s.group, 'library');
  });

  test('reader section has view _reader', () => {
    const s = NavRouter.get('reader');
    assert.equal(s.view, '_reader');
  });

  test('settings section has view _settings', () => {
    const s = NavRouter.get('settings');
    assert.equal(s.view, '_settings');
  });
});

/* ============================================================
   8. ShortcutRegistry — built-in nav defaults
   ============================================================ */

describe('ShortcutRegistry — built-in navigation shortcuts', () => {
  test('nav.commandPalette default is Meta+K', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.commandPalette'], 'Meta+K');
  });

  test('nav.universalSearch default is Meta+Shift+F', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.universalSearch'], 'Meta+Shift+F');
  });

  test('nav.sectionSwitcher default is Meta+Shift+S', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.sectionSwitcher'], 'Meta+Shift+S');
  });

  test('nav.back default is Meta+[', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.back'], 'Meta+[');
  });

  test('nav.forward default is Meta+]', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.forward'], 'Meta+]');
  });

  test('nav.go.home default is Meta+1', () => {
    assert.equal(ShortcutRegistry.BUILTIN_DEFAULTS['nav.go.home'], 'Meta+1');
  });
});

/* ============================================================
   9. NavHistory labels — full coverage of view types
   ============================================================ */

describe('NavHistory.labelForState — extended coverage', () => {
  const { labelForState } = NavHistory;

  test('reading view', () => { assert.equal(labelForState({ view: 'reading' }), 'Currently Reading'); });
  test('favorites view', () => { assert.equal(labelForState({ view: 'favorites' }), 'Favorites'); });
  test('analytics view', () => { assert.equal(labelForState({ view: 'analytics' }), 'Analytics'); });
  test('graph view', () => { assert.equal(labelForState({ view: 'graph' }), 'Knowledge Graph'); });
  test('chemistry view', () => { assert.equal(labelForState({ view: 'chemistry' }), 'Chemistry Explorer'); });
  test('finder view', () => { assert.equal(labelForState({ view: 'finder' }), 'PDF Finder'); });

  test('discovery search surface', () => {
    assert.equal(labelForState({ view: 'discovery', discoveryView: 'search' }), 'Search Everything');
  });
  test('discovery papers surface', () => {
    assert.equal(labelForState({ view: 'discovery', discoveryView: 'papers' }), 'arXiv Papers');
  });
  test('discovery books surface', () => {
    assert.equal(labelForState({ view: 'discovery', discoveryView: 'books' }), "Anna's Archive");
  });

  test('research saved surface', () => {
    assert.equal(labelForState({ view: 'research', researchView: 'saved' }), 'Saved Papers');
  });
  test('research history surface', () => {
    assert.equal(labelForState({ view: 'research', researchView: 'history' }), 'History');
  });
});
