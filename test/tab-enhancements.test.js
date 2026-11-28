/**
 * test/tab-enhancements.test.js
 *
 * Pure-Node tests for the TabEnhancements module
 * (renderer/reader/tab-enhancements.js).
 */
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

// ------------------------------------------------------------------ //
//  DOM simulation                                                     //
// ------------------------------------------------------------------ //

function mockEl(tag = 'div', className = '') {
  const classes = new Set(className ? className.split(' ') : []);
  const listeners = {};
  const el = {
    _tag: tag, _className: className, _children: [], _attrs: {}, _style: {},
    _dataset: {}, _parent: null, hidden: false, tabIndex: -1, textContent: '',
    id: '',
    get style()   { return this._style; },
    get dataset() { return this._dataset; },
    getAttribute: (k) => el._attrs[k] ?? null,
    setAttribute: (k, v) => { el._attrs[k] = v; },
    appendChild:  (c) => { el._children.push(c); if (c) c._parent = el; return c; },
    prepend:      (c) => { el._children.unshift(c); if (c) c._parent = el; },
    insertBefore: (c, ref) => {
      const i = el._children.indexOf(ref);
      if (i === -1) el._children.push(c); else el._children.splice(i, 0, c);
      if (c) c._parent = el;
    },
    removeChild:  (c) => { const i = el._children.indexOf(c); if (i !== -1) el._children.splice(i, 1); },
    remove:       ()  => { if (el._parent) el._parent.removeChild(el); },
    replaceChildren: (...args) => { el._children = args; },
    contains:    (c) => el._children.includes(c) || el === c,
    querySelector:   (sel) => null,
    querySelectorAll:(sel) => [],
    closest:         (sel) => null,
    focus:           () => {},
    blur:            () => {},
    addEventListener:  (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener: () => {},
    _emit: (type, evt = {}) => { (listeners[type] || []).forEach((fn) => fn(evt)); },
    classList: { add: (...a) => a.forEach((c) => classes.add(c)), remove: (...a) => a.forEach((c) => classes.delete(c)), toggle: (c, v) => { (v === undefined ? !classes.has(c) : v) ? classes.add(c) : classes.delete(c); }, contains: (c) => classes.has(c) },
    innerHTML: '',
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 32, right: 200, bottom: 32 })
  };
  return el;
}

function shimDocument(elements = {}) {
  const registry = new Map(Object.entries(elements));
  const domListeners = {};
  const bodyEl = {
    prepend: () => {},
    appendChild: () => {},
    parentNode: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    _children: []
  };
  global.document = {
    createElement: (tag) => mockEl(tag),
    getElementById: (id) => registry.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => { (domListeners[t] = domListeners[t] || []).push(fn); },
    removeEventListener: () => {},
    readyState: 'complete',
    title: 'Flipbook',
    body: bodyEl,
    _domListeners: domListeners,
    _emit: (type, evt = {}) => { (domListeners[type] || []).forEach((fn) => fn(evt)); }
  };
  global.window = Object.assign(global.window || {}, {
    innerWidth: 1440,
    innerHeight: 900
  });
  global.window = global;
  global.localStorage = {
    _data: {},
    getItem: function(k) { return this._data[k] !== undefined ? this._data[k] : null; },
    setItem: function(k, v) { this._data[k] = v; }
  };
}

function loadEnhancements() {
  delete global.TabEnhancements;
  shimDocument();
  const fs = require('node:fs');
  const src = fs.readFileSync(
    require('node:path').join(__dirname, '../renderer/reader/tab-enhancements.js'),
    'utf8'
  );
  // eslint-disable-next-line no-new-func
  new Function(src)();
  return global.TabEnhancements;
}

// ------------------------------------------------------------------ //
//  Tests                                                              //
// ------------------------------------------------------------------ //

describe('TabEnhancements module load', () => {
  test('module exports expected API', () => {
    const enh = loadEnhancements();
    assert.ok(typeof enh === 'object', 'exports an object');
    assert.ok(typeof enh.syncWindowTitle          === 'function', 'syncWindowTitle');
    assert.ok(typeof enh.maybeShowRestoreBanner   === 'function', 'maybeShowRestoreBanner');
    assert.ok(typeof enh.wireScroller             === 'function', 'wireScroller');
    assert.ok(typeof enh.buildContextMenu         === 'function', 'buildContextMenu');
    assert.ok(typeof enh.removeContextMenu        === 'function', 'removeContextMenu');
  });
});

describe('syncWindowTitle', () => {
  test('single tab shows base title only', () => {
    const enh = loadEnhancements();
    global.document.title = '';
    enh.syncWindowTitle(1);
    assert.equal(global.document.title, 'Flipbook');
  });

  test('multiple tabs includes count', () => {
    const enh = loadEnhancements();
    global.document.title = '';
    enh.syncWindowTitle(5);
    assert.ok(global.document.title.includes('5'), 'includes count');
    assert.ok(global.document.title.includes('Flipbook'), 'includes brand');
  });

  test('zero tabs shows base title', () => {
    const enh = loadEnhancements();
    enh.syncWindowTitle(0);
    assert.equal(global.document.title, 'Flipbook');
  });
});

describe('maybeShowRestoreBanner', () => {
  test('does nothing when session was closed cleanly', () => {
    const enh = loadEnhancements();
    const appended = [];
    global.document.body.appendChild = (el) => appended.push(el);
    enh.maybeShowRestoreBanner({ closedCleanly: true });
    assert.equal(appended.length, 0, 'no banner added for clean session');
  });

  test('does nothing for null session', () => {
    const enh = loadEnhancements();
    assert.doesNotThrow(() => enh.maybeShowRestoreBanner(null));
    assert.doesNotThrow(() => enh.maybeShowRestoreBanner(undefined));
  });
});

describe('buildContextMenu', () => {
  test('does not throw when TabManager is absent', () => {
    const enh = loadEnhancements();
    delete global.TabManager;
    global.document.body.appendChild = () => {};
    assert.doesNotThrow(() => {
      enh.buildContextMenu({ id: 't1', bookId: '1', title: 'Test', color: null, pinned: false }, 100, 100);
    });
  });

  test('removeContextMenu does not throw when no menu is present', () => {
    const enh = loadEnhancements();
    assert.doesNotThrow(() => enh.removeContextMenu());
  });
});

describe('drag-and-drop wiring', () => {
  test('wireScroller does not throw when scroller is absent', () => {
    const enh = loadEnhancements();
    assert.doesNotThrow(() => enh.wireScroller());
  });

  test('wireScroller is idempotent (calling twice is safe)', () => {
    const enh = loadEnhancements();
    const scroller = mockEl('div', 'tab-scroller');
    scroller.id = 'tabScroller';
    // Inject into getElementById
    const origGet = global.document.getElementById;
    global.document.getElementById = (id) => id === 'tabScroller' ? scroller : null;
    assert.doesNotThrow(() => {
      enh.wireScroller();
      enh.wireScroller(); // second call should be a no-op
    });
    global.document.getElementById = origGet;
  });
});
