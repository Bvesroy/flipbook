// test/offline-renderer.test.js
// Covers the renderer's offline view model without a browser: which state a
// book is in, which menu items that state offers, and the labels the user sees.
//
// The module is loaded into a minimal fake window/document so the real file is
// exercised, not a copy of its logic. The Electron UI test
// (test/offline-ui.test.js) covers the wired-up path on a machine with a GUI.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'offline.js'), 'utf8');

/** Minimal element good enough for the progress bar builder. */
function makeElement(tag = 'div') {
  return {
    tagName: tag,
    className: '',
    textContent: '',
    children: [],
    dataset: {},
    style: {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    querySelector() {
      return null;
    }
  };
}

/**
 * Load renderer/offline.js into a sandbox with a stub window, and hand back the
 * exposed `window.Offline` plus the captured IPC subscriptions.
 */
function loadOfflineModule() {
  const subscriptions = { progress: null, changed: null };
  const toasts = [];

  const documentStub = {
    createElement: makeElement,
    querySelectorAll: () => []
  };

  const windowStub = {
    FB: {
      toast: (msg, opts) => toasts.push({ msg, kind: opts && opts.kind }),
      formatBytes: (n) => `${Math.round(n / 1024)} KB`,
      confirm: async () => true
    },
    Store: { state: { books: [] }, selectedBook: () => null },
    Library: { render() {}, refresh: async () => {} },
    Inspector: { render() {} },
    flipbook: {
      offline: {
        download: async () => ({ offline_state: 'complete', title: 'Cloud' }),
        cancel: async () => true,
        remove: async () => ({ freed: 4096 }),
        status: async () => ({ state: 'none', error: null })
      },
      onStorageProgress: (fn) => {
        subscriptions.progress = fn;
      },
      onStorageChanged: (fn) => {
        subscriptions.changed = fn;
      }
    }
  };

  const sandbox = { window: windowStub, document: documentStub, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return { Offline: windowStub.Offline, subscriptions, toasts, windowStub };
}

const cloudBook = (over = {}) => ({
  id: 1,
  title: 'Cloud Book',
  source: 'remote',
  origin: 'remote',
  offline_state: 'none',
  ...over
});

// ------------------------------ state mapping ------------------------------

test('a local book has no offline state at all', () => {
  const { Offline } = loadOfflineModule();
  assert.equal(Offline.isRemote({ id: 1, origin: 'local' }), false);
  assert.equal(Offline.stateOf({ id: 1, origin: 'local' }), 'local');
  assert.deepEqual(Offline.menuItemsFor({ id: 1, origin: 'local' }), []);
});

test('the four cloud states each map to their own label', () => {
  const { Offline } = loadOfflineModule();
  assert.equal(Offline.stateOf(cloudBook()), 'online');
  assert.equal(Offline.stateOf(cloudBook({ offline_state: 'downloading' })), 'downloading');
  assert.equal(Offline.stateOf(cloudBook({ offline_state: 'complete' })), 'offline');
  assert.equal(Offline.stateOf(cloudBook({ offline_state: 'none', offline_error: 'No network connection.' })), 'failed');

  assert.equal(Offline.labelFor('online'), 'Online only');
  assert.equal(Offline.labelFor('downloading'), 'Downloading');
  assert.equal(Offline.labelFor('offline'), 'Available offline');
  assert.equal(Offline.labelFor('failed'), 'Download failed');
});

// ------------------------------ menu items --------------------------------

test('an online-only book offers Make Available Offline and nothing else', () => {
  const { Offline } = loadOfflineModule();
  const items = Offline.menuItemsFor(cloudBook());
  assert.deepEqual(items.map((i) => i.label), ['Make Available Offline']);
  assert.equal(typeof items[0].run, 'function');
});

test('a downloading book offers Cancel Download', () => {
  const { Offline } = loadOfflineModule();
  const items = Offline.menuItemsFor(cloudBook({ offline_state: 'downloading' }));
  assert.deepEqual(items.map((i) => i.label), ['Cancel Download', 'Downloading…']);
  assert.equal(typeof items[0].run, 'function');
});

test('an offline book offers Remove Offline Copy', () => {
  const { Offline } = loadOfflineModule();
  const items = Offline.menuItemsFor(cloudBook({ offline_state: 'complete' }));
  assert.deepEqual(items.map((i) => i.label), ['Available offline', 'Remove Offline Copy']);
  assert.equal(typeof items[1].run, 'function');
});

test('a failed book offers Try Again and surfaces the reason', () => {
  const { Offline } = loadOfflineModule();
  const items = Offline.menuItemsFor(
    cloudBook({ offline_state: 'none', offline_error: 'The connection dropped.' })
  );
  const labels = items.map((i) => i.label);
  assert.deepEqual(labels, ['Download failed', 'Try Again']);
  assert.equal(items[0].note, 'The connection dropped.');
});

// ------------------------------ progress ----------------------------------

test('progress with no byte total shows Starting, not a fake percentage', () => {
  const { Offline, subscriptions } = loadOfflineModule();
  subscriptions.progress({ bookId: 1, received: 0, total: null, phase: 'download' });
  assert.equal(Offline.percentOf(1), null);
});

test('progress reports a percentage once the total is known', () => {
  const { Offline, subscriptions } = loadOfflineModule();
  subscriptions.progress({ bookId: 1, received: 512, total: 1024, phase: 'download' });
  assert.equal(Offline.percentOf(1), 50);
});

test('completion clears the live progress', () => {
  const { Offline, subscriptions } = loadOfflineModule();
  subscriptions.progress({ bookId: 1, received: 512, total: 1024, phase: 'download' });
  assert.equal(Offline.percentOf(1), 50);
  subscriptions.progress({ bookId: 1, received: 1024, total: 1024, phase: 'commit' });
  assert.equal(Offline.percentOf(1), null);
});

test('a percentage is clamped to 0..100 even if the host overshoots', () => {
  const { Offline, subscriptions } = loadOfflineModule();
  subscriptions.progress({ bookId: 1, received: 2048, total: 1024, phase: 'download' });
  assert.equal(Offline.percentOf(1), 100);
});

// ------------------------------ actions -----------------------------------

test('making an already-offline book available does nothing and says so', async () => {
  const { Offline, toasts } = loadOfflineModule();
  await Offline.makeAvailable(cloudBook({ offline_state: 'complete' }));
  assert.equal(toasts[0].msg, 'Already available offline');
});

test('making a local book available is refused with an explanation', async () => {
  const { Offline, toasts } = loadOfflineModule();
  await Offline.makeAvailable({ id: 2, origin: 'local', title: 'Local' });
  assert.match(toasts[0].msg, /already stored on this Mac/i);
});

test('a finished download reports its title as available offline', async () => {
  const { Offline, toasts, windowStub } = loadOfflineModule();
  windowStub.flipbook.offline.download = async () => ({
    offline_state: 'complete',
    title: 'Cloud Book'
  });
  await Offline.makeAvailable(cloudBook());
  assert.match(toasts[toasts.length - 1].msg, /available offline/i);
});

test('a failed download surfaces as an error toast', async () => {
  const { Offline, toasts, windowStub } = loadOfflineModule();
  windowStub.flipbook.offline.download = async () => ({
    offline_state: 'none',
    offline_error: 'Not enough disk space: 10 MB free.'
  });
  await Offline.makeAvailable(cloudBook());
  const last = toasts[toasts.length - 1];
  assert.equal(last.kind, 'error');
  assert.match(last.msg, /disk space/i);
});

test('a cancelled download says so once', async () => {
  const { Offline, toasts } = loadOfflineModule();
  await Offline.cancel(cloudBook({ offline_state: 'downloading' }));
  assert.ok(toasts.some((t) => /cancelled/i.test(t.msg)));
});

test('removing the copy reports the bytes freed', async () => {
  const { Offline, toasts, windowStub } = loadOfflineModule();
  windowStub.flipbook.offline.remove = async () => ({ freed: 4096 });
  await Offline.removeCopy(cloudBook({ offline_state: 'complete' }));
  assert.match(toasts[toasts.length - 1].msg, /freed/i);
});
