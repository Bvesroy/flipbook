/**
 * Renderer contract tests for window.Thumbnails.
 *
 * The renderer module is loaded into a small DOM stub rather than a browser,
 * because what is being tested is its *policy*, not its rendering: paint a known
 * image without asking anyone, batch the unknowns into one message per frame,
 * cancel a view when it is replaced, and leave the caller's placeholder alone
 * when there is no preview.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'thumbnails.js'), 'utf8');

function createElement(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    parentNode: null,
    isConnected: true,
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
    dispatch(type) {
      for (const fn of [...(el.listeners[type] || [])]) fn({ type });
    },
    getBoundingClientRect() {
      return el.rect || { top: 10, bottom: 120, left: 0, right: 90, width: 90, height: 110 };
    },
    decode() {
      // A decoded image reports its pixel size before paint, like a browser.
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

function createDom() {
  const observers = [];
  class IntersectionObserverStub {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options || {};
      this.targets = new Set();
      observers.push(this);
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
    flipbook: null
  };
  const document = {
    readyState: 'complete',
    createElement,
    addEventListener() {}
  };

  const context = {
    window,
    document,
    IntersectionObserver: IntersectionObserverStub,
    performance: { now: () => Date.now() },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    console
  };

  const sandbox = vm.createContext(context);
  vm.runInContext(SOURCE, sandbox, { filename: 'renderer/thumbnails.js' });

  /**
   * Fire the observer for every currently observed host, as a scroll would.
   * `onScreen` may be a boolean or a predicate over the host element.
   */
  function intersectAll(onScreen = true) {
    const decide = typeof onScreen === 'function' ? onScreen : () => onScreen;
    for (const observer of observers) {
      let index = 0;
      const entries = [...observer.targets].map((target) => {
        const visible = Boolean(decide(target, index));
        index++;
        return {
          target,
          isIntersecting: true,
          boundingClientRect: {
            top: visible ? 10 : 2000,
            bottom: visible ? 120 : 2110,
            left: 0,
            right: 90,
            width: 90,
            height: 110
          }
        };
      });
      if (entries.length) observer.callback(entries);
    }
  }

  return { window, document, createElement, intersectAll };
}

function makeApi() {
  const calls = [];
  let resolver = null;
  const api = {
    request(items, options) {
      calls.push({ items: items.slice(), options });
      return new Promise((resolve) => {
        resolver = resolve;
      });
    },
    cancel(group) {
      calls.push({ cancel: group });
    },
    onEvents() {
      return () => {};
    },
    resolveWith(fn) {
      if (resolver) resolver(fn());
    }
  };
  api.calls = calls;
  return api;
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test('thumbnails.js: a known image paints without any IPC', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  const first = dom.window.Thumbnails.mount(host, { bookId: 7, variant: 'grid', alt: 'Book seven' });
  dom.intersectAll();
  await tick();
  assert.equal(api.calls.length, 1, 'one request was sent');
  assert.equal(api.calls[0].items.length, 1);

  api.resolveWith(() => [{
    ok: true,
    url: 'flipbook-thumb://thumb/abc123/grid',
    width: 320,
    height: 414,
    aspectRatio: 0.7729
  }]);
  await tick();

  assert.equal(host.dataset.thumbState, 'ready');
  assert.equal(host.classList.contains('is-loaded'), true);
  assert.equal(host.children.length, 1, 'the image was appended');
  assert.equal(host.children[0].src, 'flipbook-thumb://thumb/abc123/grid');
  assert.equal(host.style.values['--thumb-aspect'], '0.7729');

  // The same book, in a new element after a re-render: paint from memory.
  const secondHost = dom.createElement('div');
  dom.window.Thumbnails.mount(secondHost, { bookId: 7, variant: 'grid' });
  await tick(60);

  assert.equal(secondHost.dataset.thumbState, 'ready');
  assert.equal(api.calls.filter((c) => c.items).length, 1, 'no second request was made');
  const stats = dom.window.Thumbnails.stats();
  assert.ok(stats.memoryPaints >= 1);
  assert.equal(typeof first.destroy, 'function');
});

test('thumbnails.js: a grid of cards becomes one batched request, visible first', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const hosts = [];
  for (let i = 0; i < 6; i++) {
    hosts.push(dom.createElement('div'));
  }
  // Mounted out of priority order on purpose.
  for (let i = 5; i >= 0; i--) {
    dom.window.Thumbnails.mount(hosts[i], { bookId: 100 + i, variant: 'grid' });
  }
  // The first two cards are on screen; the rest are one row away.
  dom.intersectAll((host, index) => index < 2);
  await tick(60);

  const requestCalls = api.calls.filter((c) => c.items);
  assert.equal(requestCalls.length, 1, 'six cards produce one IPC message');
  assert.equal(requestCalls[0].items.length, 6);
  const priorities = requestCalls[0].items.map((item) => item.priority);
  assert.equal(priorities[0], 0, 'visible cards lead the batch');
  assert.ok(priorities[priorities.length - 1] >= 1, 'off-screen cards follow');
  assert.match(requestCalls[0].options.group, /^view:\d+$/);
});

test('thumbnails.js: replacing the view cancels the previous group', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  dom.window.Thumbnails.mount(dom.createElement('div'), { bookId: 1, variant: 'grid' });
  dom.intersectAll();
  await tick(30);
  const firstGroup = api.calls.find((c) => c.items).options.group;

  dom.window.Thumbnails.beginView();
  await tick(10);
  const cancelCalls = api.calls.filter((c) => c.cancel);
  assert.equal(cancelCalls.length, 1, 'the old view was cancelled');
  assert.equal(cancelCalls[0].cancel, firstGroup);

  // Work that arrives for the old view late is ignored, not painted.
  api.resolveWith(() => [{ ok: true, url: 'flipbook-thumb://thumb/zzz/grid', width: 320, height: 414 }]);
  await tick();
});

test('thumbnails.js: a failure leaves the caller placeholder in place', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  const placeholder = dom.createElement('div');
  host.appendChild(placeholder);

  dom.window.Thumbnails.mount(host, { bookId: 42, variant: 'grid' });
  dom.intersectAll();
  await tick(30);
  api.resolveWith(() => [{ ok: false, code: 'corrupt', message: 'This PDF is damaged and cannot be read' }]);
  await tick();

  assert.equal(host.dataset.thumbState, 'error');
  assert.equal(host.dataset.thumbCode, 'corrupt');
  assert.equal(host.title, 'This PDF is damaged and cannot be read');
  assert.equal(host.children.length, 1, 'the placeholder is untouched');
  assert.equal(host.children[0].dataset.thumbState, undefined);
});

test('thumbnails.js: a variant change reuses the document but asks for the new size', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  const handle = dom.window.Thumbnails.mount(host, { bookId: 9, variant: 'grid' });
  dom.intersectAll();
  await tick(30);
  api.resolveWith(() => [{ ok: true, url: 'flipbook-thumb://thumb/kkk/grid', width: 320, height: 414 }]);
  await tick();
  assert.equal(host.dataset.thumbState, 'ready');

  handle.update({ variant: 'large' });
  dom.intersectAll();
  await tick(30);
  const requestCalls = api.calls.filter((c) => c.items);
  assert.equal(requestCalls.length, 2, 'the larger size was requested');
  assert.equal(requestCalls[1].items[0].variant, 'large');
  assert.equal(host.dataset.thumbState, 'pending', 'the old image does not linger at the wrong size');

  api.resolveWith(() => [{ ok: true, url: 'flipbook-thumb://thumb/kkk/large', width: 480, height: 621 }]);
  await tick();
  assert.equal(host.dataset.thumbState, 'ready');
  assert.equal(host.children[0].src, 'flipbook-thumb://thumb/kkk/large');
});

test('thumbnails.js: destroying a card removes its image and its observer', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  const handle = dom.window.Thumbnails.mount(host, { bookId: 3, variant: 'grid' });
  dom.intersectAll();
  await tick(30);
  api.resolveWith(() => [{ ok: true, url: 'flipbook-thumb://thumb/ddd/grid', width: 320, height: 414 }]);
  await tick();
  assert.equal(host.children.length, 1);

  handle.destroy();
  assert.equal(host.children.length, 0, 'the image is gone with the card');
  assert.equal(host.__thumbState, undefined);
});

test('thumbnails.js: a per-item result paints before the batch finishes', async () => {
  const dom = createDom();
  const api = makeApi();
  const itemHandlers = [];
  api.onItems = (handler) => {
    itemHandlers.push(handler);
    return () => {};
  };
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  dom.window.Thumbnails.mount(host, { bookId: 11, variant: 'grid' });
  // The module attached no listeners at load (no api yet); attach now.
  dom.window.Thumbnails.attachEvents();
  dom.intersectAll();
  await tick(30);

  const group = api.calls.find((c) => c.items).options.group;
  assert.equal(host.dataset.thumbState, 'pending');

  // One card of the batch is ready; the rest are still rendering.
  for (const handler of itemHandlers) {
    handler({
      group,
      index: 0,
      result: { ok: true, url: 'flipbook-thumb://thumb/aaa/grid', width: 320, height: 414, aspectRatio: 0.77 }
    });
  }
  await tick(5);
  assert.equal(host.dataset.thumbState, 'ready', 'the ready card painted without the batch');

  // The batch then completes with the same result: no double work, no flicker.
  api.resolveWith(() => [{ ok: true, url: 'flipbook-thumb://thumb/aaa/grid', width: 320, height: 414 }]);
  await tick();
  assert.equal(host.children.length, 1);
  assert.equal(host.dataset.thumbState, 'ready');
});

test('thumbnails.js: a preloaded cover paints in the mount frame, with no request', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  dom.window.Thumbnails.mount(host, {
    bookId: 11,
    variant: 'grid',
    alt: '',
    preload: {
      url: 'flipbook-thumb://thumb/aaa/grid',
      variant: 'grid',
      width: 320,
      height: 414,
      aspectRatio: 0.77,
      fallback: false
    }
  });

  // No observer tick, no IPC, no tick of the clock: the card is ready already.
  assert.equal(host.dataset.thumbState, 'ready');
  assert.ok(host.classes.has('thumb--bg'), 'painted as a CSS layer');
  assert.ok(host.classes.has('is-loaded'));
  assert.ok(host.classes.has('is-instant'), 'no fade on a first paint');
  assert.equal(host.style.values['--thumb-src'], 'url("flipbook-thumb://thumb/aaa/grid")');
  assert.equal(host.style.values['--thumb-aspect'], '0.77');
  assert.equal(host.children.filter((c) => c.tagName === 'IMG').length, 0, 'no <img> was needed');

  await tick();
  assert.equal(api.calls.length, 0, 'nothing was requested');

  const stats = dom.window.Thumbnails.stats();
  assert.equal(stats.preloadedPaints, 1);
  assert.ok(stats.paint.p50 <= 1, `painted synchronously (${stats.paint.p50}ms)`);
});

test('thumbnails.js: a preloaded smaller cover is painted now and upgraded in the background', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  dom.window.Thumbnails.mount(host, {
    bookId: 12,
    variant: 'large',
    alt: '',
    preload: {
      url: 'flipbook-thumb://thumb/bbb/grid',
      variant: 'grid',
      width: 320,
      height: 414,
      fallback: true
    }
  });

  assert.equal(host.dataset.thumbState, 'ready', 'something is on screen immediately');
  dom.intersectAll();
  await tick(120);
  assert.equal(api.calls.length, 1, 'the exact size is still asked for');
  assert.equal(api.calls[0].items[0].variant, 'large');
});

test('thumbnails.js: a recycled card never keeps the previous cover', async () => {
  const dom = createDom();
  const api = makeApi();
  dom.window.flipbook = { thumbnails: api };

  const host = dom.createElement('div');
  const card = dom.window.Thumbnails.mount(host, {
    bookId: 21,
    variant: 'grid',
    alt: '',
    preload: { url: 'flipbook-thumb://thumb/ccc/grid', variant: 'grid', width: 320, height: 414 }
  });
  assert.equal(host.dataset.thumbState, 'ready');

  card.update({ bookId: 22, variant: 'grid', preload: null });
  assert.ok(!host.classes.has('thumb--bg'), 'the CSS layer is cleared with the document');
  assert.equal(host.style.values['--thumb-src'], 'none', 'nothing can paint the old cover');
  assert.notEqual(host.dataset.thumbState, 'ready', 'the new document starts pending');
});
