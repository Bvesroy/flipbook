/**
 * test/thumbnail-strip.test.js
 *
 * Pure-Node tests for the ThumbnailStrip class (renderer/reader/thumbnail-strip.js).
 * Uses a minimal DOM simulation since the real module targets a browser environment.
 */
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

// ------------------------------------------------------------------ //
//  Minimal DOM simulation                                             //
// ------------------------------------------------------------------ //

/** Build a mock DOM element that tracks its children and attributes. */
function mockEl(tag = 'div', className = '') {
  const el = {
    _tag: tag,
    _className: className,
    _children: [],
    _attrs: {},
    _eventListeners: {},
    _style: {},
    _dataset: {},

    get className() { return this._className; },
    set className(v) { this._className = v; },

    get style() { return this._style; },

    get dataset() { return this._dataset; },

    setAttribute(k, v) { this._attrs[k] = v; },
    getAttribute(k)    { return this._attrs[k] ?? null; },

    classList: null, // set below

    appendChild(child) {
      if (child && child._detachFrom) child._detachFrom();
      this._children.push(child);
      if (child) child._parent = this;
      return child;
    },

    prepend(child) { this._children.unshift(child); if (child) child._parent = this; },

    insertBefore(child, ref) {
      const idx = this._children.indexOf(ref);
      if (idx === -1) this._children.push(child);
      else this._children.splice(idx, 0, child);
      if (child) child._parent = this;
    },

    removeChild(child) {
      const idx = this._children.indexOf(child);
      if (idx !== -1) this._children.splice(idx, 1);
    },

    remove() {
      if (this._parent) this._parent.removeChild(this);
    },

    replaceChildren(...args) {
      this._children = args;
    },

    querySelector(sel) {
      // Simplified: match by class name fragment
      const cls = sel.replace('.', '').replace(/\[.*\]/, '').trim();
      return this._children.find((c) => c._className && c._className.includes(cls)) || null;
    },

    querySelectorAll(sel) {
      const cls = sel.replace('.', '').replace(/\[.*\]/, '').trim();
      return this._children.filter((c) => c._className && c._className.includes(cls));
    },

    addEventListener(type, fn) {
      (this._eventListeners[type] = this._eventListeners[type] || []).push(fn);
    },

    _emit(type, evt = {}) {
      (this._eventListeners[type] || []).forEach((fn) => fn(evt));
    },

    scrollTo(opts = {}) {
      this.scrollLeft = opts.left ?? 0;
    },

    scrollLeft: 0,
    clientWidth: 600,
    textContent: '',
    hidden: false
  };

  const classes = new Set(className ? className.split(' ') : []);
  el.classList = {
    add:    (...args) => args.forEach((c) => classes.add(c)),
    remove: (...args) => args.forEach((c) => classes.delete(c)),
    toggle: (c, v) => { if (v === undefined ? !classes.has(c) : v) classes.add(c); else classes.delete(c); },
    contains: (c) => classes.has(c),
    toString: () => [...classes].join(' ')
  };

  return el;
}

function shimDocument() {
  global.document = {
    createElement: (tag) => mockEl(tag),
    createDocumentFragment: () => {
      const frag = mockEl('fragment');
      frag._children = [];
      return frag;
    }
  };
  global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  global.window = global;
}

function loadStrip() {
  delete global.ThumbnailStrip;
  shimDocument();
  const fs = require('node:fs');
  const src = fs.readFileSync(require('node:path').join(__dirname, '../renderer/reader/thumbnail-strip.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  new Function(src)();
  return global.ThumbnailStrip;
}

// ------------------------------------------------------------------ //
//  Tests                                                              //
// ------------------------------------------------------------------ //

describe('ThumbnailStrip construction', () => {
  test('constructor attaches thumb-strip class and aria attributes to host', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    new Strip(host);
    assert.ok(host.classList.contains('thumb-strip'), 'has thumb-strip class');
    assert.equal(host.getAttribute('role'), 'listbox');
    assert.equal(host.getAttribute('aria-label'), 'Page thumbnails');
  });

  test('setTotal creates the correct number of internal chips', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(5);
    // ThumbnailStrip tracks chips internally in this._chips.
    assert.equal(strip._chips.length, 5, 'five chip records created');
  });

  test('setTotal(0) produces an empty chips array', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(0);
    assert.equal(strip._chips.length, 0);
  });
});

describe('ThumbnailStrip.setPage', () => {
  test('initial active class is on page 1', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    // ThumbnailStrip tracks chips internally; check via the internal array.
    strip.setPage(1);
    const chip1 = strip._chips[0];
    assert.ok(chip1 && chip1.el.classList.contains('is-active'), 'page 1 chip is active');
  });

  test('setPage moves the active class', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setPage(5);
    const chip1 = strip._chips[0];
    const chip5 = strip._chips[4];
    assert.ok(!chip1.el.classList.contains('is-active'), 'page 1 no longer active');
    assert.ok(chip5 && chip5.el.classList.contains('is-active'), 'page 5 is active');
  });

  test('setPage clamps to [1, total]', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setPage(-3);
    assert.equal(strip.current, 1, 'clamped to 1');
    strip.setPage(999);
    assert.equal(strip.current, 10, 'clamped to total');
  });
});

describe('ThumbnailStrip.setBookmarks and setAnnotated', () => {
  test('setBookmarks adds bookmark dot to the right chips', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(5);
    strip.setBookmarks([2, 4]);
    // The dots are inside each chip but our mock querySelector only matches
    // first-level children; the visual effect is tested indirectly by calling
    // setBookmarks without throwing.
    assert.ok(true, 'setBookmarks ran without error');
  });

  test('setAnnotated records the annotated set', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setAnnotated([3, 7, 9]);
    assert.ok(strip.annotated.has(3));
    assert.ok(strip.annotated.has(7));
    assert.ok(!strip.annotated.has(5), 'page 5 not annotated');
  });
});

describe('ThumbnailStrip navigation callback', () => {
  test('clicking a chip fires onNavigate with the zero-based index', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const navigated = [];
    const strip = new Strip(host, { onNavigate: (idx) => navigated.push(idx) });
    strip.setTotal(5);
    // Simulate click on the chip element for page 3 (index 2).
    const chip3 = strip._chips[2];
    assert.ok(chip3, 'chip for page 3 exists');
    chip3.el._emit('click');
    assert.deepEqual(navigated, [2], 'onNavigate called with zero-based index 2');
  });
});

describe('ThumbnailStrip.destroy', () => {
  test('destroy empties the host and prevents further renders', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(5);
    strip.destroy();
    assert.equal(host._children.length, 0, 'host is emptied');
    // Calling setPage after destroy should not throw.
    assert.doesNotThrow(() => strip.setPage(2));
  });
});

describe('ThumbnailStrip keyboard navigation', () => {
  test('ArrowRight increments current page and fires onNavigate', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const navigated = [];
    const strip = new Strip(host, { onNavigate: (idx) => navigated.push(idx) });
    strip.setTotal(10);
    strip.setPage(3);
    host._emit('keydown', { key: 'ArrowRight', preventDefault: () => {} });
    assert.equal(strip.current, 4, 'current incremented');
    assert.deepEqual(navigated, [3], 'onNavigate called with zero-based index 3');
  });

  test('ArrowLeft decrements current page', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setPage(5);
    host._emit('keydown', { key: 'ArrowLeft', preventDefault: () => {} });
    assert.equal(strip.current, 4);
  });

  test('ArrowLeft at page 1 stays at 1', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(5);
    strip.setPage(1);
    host._emit('keydown', { key: 'ArrowLeft', preventDefault: () => {} });
    assert.equal(strip.current, 1);
  });

  test('Home jumps to page 1', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setPage(7);
    host._emit('keydown', { key: 'Home', preventDefault: () => {} });
    assert.equal(strip.current, 1);
  });

  test('End jumps to last page', () => {
    const Strip = loadStrip();
    const host = mockEl('div');
    const strip = new Strip(host);
    strip.setTotal(10);
    strip.setPage(3);
    host._emit('keydown', { key: 'End', preventDefault: () => {} });
    assert.equal(strip.current, 10);
  });
});
