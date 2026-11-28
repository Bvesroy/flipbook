const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'thumbnails.js'), 'utf8');

function createElement(tag = 'div', rect = { top: 10, bottom: 120, left: 0, right: 90, width: 90, height: 110 }) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    parentNode: null,
    isConnected: true,
    rect,
    style: {
      values: {},
      setProperty(name, value) {
        this.values[name] = value;
      }
    },
    dataset: {},
    attributes: {},
    classes: new Set(),
    listeners: {},
    src: '',
    complete: false,
    naturalWidth: 0,
    classList: {
      add: (c) => el.classes.add(c),
      remove: (c) => el.classes.delete(c),
      contains: (c) => el.classes.has(c)
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const siblings = el.parentNode.children;
      const index = siblings.indexOf(el);
      if (index >= 0) siblings.splice(index, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      (el.listeners[type] = el.listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = el.listeners[type] || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    getBoundingClientRect() {
      return el.rect;
    },
    decode() {
      el.complete = true;
      el.naturalWidth = 320;
      return Promise.resolve();
    }
  };
  if (tag === 'img') {
    el.setAttribute = (name, value) => {
      el.attributes[name] = value;
    };
  }
  return el;
}

function createDom({ requests }) {
  // IntersectionObserver that intentionally does NOT fire on observe(),
  // simulating initial mount before any scroll event occurs.
  class PassiveIntersectionObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options || {};
      this.targets = new Set();
    }
    observe(el) {
      this.targets.add(el);
    }
    unobserve(el) {
      this.targets.delete(el);
    }
    disconnect() {
      this.targets.clear();
    }
  }

  const listeners = {};
  const rafCallbacks = [];
  const window = {
    innerHeight: 900,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners[type] || [];
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    flipbook: {
      thumbnails: {
        request: async (items, opts) => {
          requests.push({ items, opts });
          return items.map((item) => ({
            ok: true,
            url: `flipbook-thumb://book/${item.bookId || 'unknown'}.png`,
            width: 220,
            height: 300,
            aspectRatio: 220 / 300
          }));
        },
        cancel: () => {},
        onEvents: () => {},
        onItems: () => {}
      }
    }
  };

  const document = {
    readyState: 'complete',
    createElement: (tag) => createElement(tag),
    addEventListener() {}
  };

  const context = {
    window,
    document,
    IntersectionObserver: PassiveIntersectionObserver,
    performance: { now: () => Date.now() },
    requestAnimationFrame: (fn) => {
      const id = setTimeout(() => fn(Date.now()), 0);
      rafCallbacks.push(id);
      return id;
    },
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    console
  };

  const sandbox = vm.createContext(context);
  vm.runInContext(SOURCE, sandbox, { filename: 'renderer/thumbnails.js' });
  return { window, document, rafCallbacks };
}

test('auto-requests thumbnails on mount() without requiring a manual scroll event', async () => {
  const requests = [];
  const { window } = createDom({ requests });

  const host = createElement('div');
  window.Thumbnails.mount(host, { bookId: 101, width: 220 });

  // Wait for requestAnimationFrame + 16ms batch flush without firing scroll or IntersectionObserver
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(requests.length, 1, 'should auto-request thumbnail batch after mount without scroll');
  assert.equal(requests[0].items.length, 1);
  assert.equal(requests[0].items[0].bookId, 101);
  assert.equal(host.dataset.thumbState, 'ready');
  assert.ok(host.classList.contains('is-loaded'));
});

test('destroyed mount does not auto-request thumbnails', async () => {
  const requests = [];
  const { window } = createDom({ requests });

  const host = createElement('div');
  const handle = window.Thumbnails.mount(host, { bookId: 202, width: 220 });
  handle.destroy();

  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(requests.length, 0, 'destroyed thumbnail mount must not send IPC request');
});
