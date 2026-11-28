/**
 * The renderer half of the thumbnail engine.
 *
 * Three jobs, in this order of importance:
 *
 *   1. Never make the user wait for an image that is already known. Every
 *      resolved thumbnail is remembered by document identity + size, so a
 *      re-render (sorting, filtering, grid to list) paints from memory and
 *      never sends a request.
 *   2. Ask once, for what is on screen, in one message. Cards register here;
 *      this module batches their needs into a single IPC call per frame and
 *      cancels the previous view's work when the view is replaced.
 *   3. Degrade quietly. While an image is pending the host keeps whatever
 *      placeholder the caller put in it, and a failure leaves that placeholder
 *      in place with an explanation, never an empty hole.
 *
 * The module is deliberately ignorant of books, folders and search: it mounts
 * onto an element with a source description and reports state through data
 * attributes and CSS classes.
 */

(function () {
  const PROTOCOL = 'flipbook-thumb://';
  const IDLE_BATCH_MS = 16;
  const KNOWN_LIMIT = 6000;

  const PRIORITY = { visible: 0, near: 1, recent: 2, folder: 3, library: 4 };

  const counters = {
    mounts: 0,
    requests: 0,
    batchCalls: 0,
    memoryPaints: 0,
    preloaded: 0,
    preloadedPaints: 0,
    ready: 0,
    failed: 0,
    cancelled: 0,
    paintSamples: []
  };

  /** identity|variant -> { url, aspectRatio, width, height } */
  const known = new Map();
  /** identity -> Set(state) waiting for this document */
  const waitingByBook = new Map();
  const waitingByPath = new Map();
  /** group -> the states waiting on that batch, in request order */
  const batches = new Map();

  let viewEpoch = 0;
  let pending = [];
  let flushTimer = null;
  let observer = null;
  let eventsAttached = false;
  let lastScrollCheck = 0;
  let scrollScheduled = false;

  function fileUrl(p) {
    if (!p) return '';
    return 'file://' + p.split('/').map(encodeURIComponent).join('/');
  }

  function identityOf(opts) {
    if (opts.bookId != null) return `book:${opts.bookId}`;
    if (opts.filePath) return `file:${opts.filePath}`;
    if (opts.remoteId) return `remote:${opts.remoteId}`;
    if (opts.url) return `url:${opts.url}`;
    return null;
  }

  function knownKey(identity, variant) {
    return `${identity}|${variant}`;
  }

  function remember(identity, variant, value) {
    if (!identity) return;
    if (known.size > KNOWN_LIMIT) {
      // Drop the oldest quarter; a re-visit re-fetches from the memory cache
      // in the engine, which is still cheap.
      const drop = Math.floor(KNOWN_LIMIT / 4);
      let i = 0;
      for (const key of known.keys()) {
        known.delete(key);
        if (++i >= drop) break;
      }
    }
    known.set(knownKey(identity, variant), value);
  }

  function recall(identity, variant) {
    return identity ? known.get(knownKey(identity, variant)) || null : null;
  }

  // ------------------------------- observers -------------------------------

  function ensureObserver() {
    if (observer || typeof IntersectionObserver !== 'function') return observer;
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const state = entry.target.__thumbState;
          if (!state || state.destroyed) continue;
          if (!entry.isIntersecting) {
            state.onScreen = false;
            continue;
          }
          const rect = entry.boundingClientRect;
          const onScreen = rect.bottom > 0 && rect.top < (window.innerHeight || 0);
          state.onScreen = onScreen;
          state.priority = onScreen ? PRIORITY.visible : PRIORITY.near;
          ensureRequested(state);
        }
      },
      { root: null, rootMargin: '700px 0px', threshold: 0 }
    );
    return observer;
  }

  function scheduleInitialCheck(state) {
    if (state.rafId != null || state.initTimer != null) return;
    const check = () => {
      state.rafId = null;
      state.initTimer = null;
      if (state.destroyed || state.requested || (state.painted && !state.needsUpgrade) || !state.identity) return;
      const host = state.host;
      if (!host || !host.isConnected) return;
      const rect = typeof host.getBoundingClientRect === 'function' ? host.getBoundingClientRect() : null;
      const hasLayout = Boolean(rect && (rect.width > 0 || rect.height > 0));
      const inActiveView = !host.closest || !host.closest('[hidden], .is-hidden');
      if (!hasLayout && !inActiveView) return;
      if (rect && hasLayout) {
        const height = window.innerHeight || 0;
        const onScreen = rect.bottom > 0 && rect.top < height;
        state.onScreen = onScreen;
        if (onScreen && state.priority > PRIORITY.visible) {
          state.priority = PRIORITY.visible;
        } else if (state.priority > PRIORITY.near) {
          state.priority = PRIORITY.near;
        }
      }
      ensureRequested(state);
    };
    if (typeof requestAnimationFrame === 'function') {
      state.rafId = requestAnimationFrame(check);
    } else {
      state.initTimer = setTimeout(check, 0);
    }
  }

  function watch(state) {
    const io = ensureObserver();
    if (io) {
      io.observe(state.host);
      scheduleInitialCheck(state);
    } else {
      // No IntersectionObserver (very old runtime): treat everything as visible
      // once, which is the pre-existing behaviour rather than a broken one.
      state.onScreen = true;
      state.priority = PRIORITY.visible;
      ensureRequested(state);
    }
  }

  function unwatch(state) {
    if (state.rafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    if (state.initTimer != null) {
      clearTimeout(state.initTimer);
      state.initTimer = null;
    }
    if (observer) {
      try {
        observer.unobserve(state.host);
      } catch (_) {}
    }
  }

  // -------------------------------- batching -------------------------------

  function ensureRequested(state) {
    if (state.destroyed || state.requested || !state.identity) return;
    state.requested = true;
    pending.push(state);
    scheduleFlush();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, IDLE_BATCH_MS);
  }

  function flush() {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    const api = window.flipbook && window.flipbook.thumbnails;
    if (!api || typeof api.request !== 'function') {
      for (const state of batch) failState(state, 'Thumbnail service unavailable');
      return;
    }

    batch.sort((a, b) => a.priority - b.priority);

    const items = [];
    const live = [];
    for (const state of batch) {
      if (state.destroyed) {
        counters.cancelled++;
        continue;
      }
      // A stand-in cover is already on screen, but it is not what the card
      // asked for: it must not satisfy the batch, or the upgrade never happens.
      if (state.needsUpgrade) {
        // fall through and request the exact size
      } else if (state.paintFromKnown()) {
        continue;
      }
      items.push({
        bookId: state.opts.bookId != null ? state.opts.bookId : undefined,
        filePath: state.opts.filePath || undefined,
        url: state.opts.url || undefined,
        remoteId: state.opts.remoteId || undefined,
        variant: state.variant,
        priority: state.priority
      });
      live.push(state);
    }
    if (items.length === 0) return;

    counters.requests += items.length;
    counters.batchCalls++;

    const group = `view:${viewEpoch}`;
    batches.set(group, live);

    Promise.resolve(api.request(items, { group }))
      .then((results) => {
        const list = Array.isArray(results) ? results : [results];
        list.forEach((res, index) => {
          const state = live[index];
          if (!state || state.destroyed) return;
          if (!res || res.ok === false) {
            failState(state, (res && res.message) || 'No preview available', res && res.code);
            return;
          }
          applyResult(state, res);
        });
      })
      .catch((err) => {
        for (const state of live) {
          if (!state.destroyed) failState(state, err && err.message ? err.message : 'Preview failed');
        }
      })
      .finally(() => {
        if (batches.get(group) === live) batches.delete(group);
      });
  }

  function registerWaiting(state) {
    const map = state.opts.bookId != null ? waitingByBook : (state.opts.filePath ? waitingByPath : null);
    if (!map) return;
    const key = state.opts.bookId != null ? state.opts.bookId : state.opts.filePath;
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(state);
    state.waitKey = key;
    state.waitMap = map;
  }

  function unregisterWaiting(state) {
    if (!state.waitMap) return;
    const set = state.waitMap.get(state.waitKey);
    if (set) {
      set.delete(state);
      if (set.size === 0) state.waitMap.delete(state.waitKey);
    }
    state.waitMap = null;
    state.waitKey = null;
  }

  // ------------------------------ state machine ----------------------------

  function applyResult(state, res) {
    if (!res || !res.ok) {
      failState(state, (res && res.message) || 'No preview available', res && res.code);
      return;
    }
    const url = res.url && String(res.url).startsWith(PROTOCOL) ? res.url : fileUrl(res.path || res.url);
    if (state.img && state.img.src === url && state.painted) return;
    if (!url) {
      failState(state, 'No preview available');
      return;
    }
    remember(state.identity, state.variant, {
      url,
      aspectRatio: res.aspectRatio || null,
      width: res.width || null,
      height: res.height || null
    });
    // The size the card asked for is now in hand, so nothing is owed to it.
    state.needsUpgrade = false;
    counters.ready++;
    unregisterWaiting(state);
    showImage(state, url, res);
  }

  /**
   * Paint a cover the payload already resolved.
   *
   * The bytes are on disk and the URL is immutable, so this is a CSS layer, not
   * an <img>: the cover is on screen in the frame the card is laid out, without
   * waiting for a decode promise, an opacity transition, or an IPC round trip.
   * The <img> path stays for everything that has to be asked for.
   */
  function paintPreloaded(state, res) {
    const host = state.host;
    if (!host || state.destroyed) return false;
    if (res.aspectRatio) host.style.setProperty('--thumb-aspect', String(res.aspectRatio));
    host.style.setProperty('--thumb-src', `url("${res.url}")`);
    host.classList.add('thumb--bg');
    host.classList.add('is-instant');
    host.classList.add('is-loaded');
    host.dataset.thumbState = 'ready';
    state.painted = true;
    state.failed = false;
    counters.preloadedPaints++;
    const t = performance.now() - state.mountedAt;
    counters.paintSamples.push(t);
    if (counters.paintSamples.length > 400) counters.paintSamples.shift();
    return true;
  }

  function showImage(state, url, res) {
    const host = state.host;
    if (!host || state.destroyed) return;
    let img = state.img;
    if (!img) {
      img = document.createElement('img');
      img.alt = state.opts.alt || '';
      img.decoding = 'async';
      img.draggable = false;
      img.className = 'thumb__img';
      // These covers are already in the layout's critical path, so they ask for
      // the next free socket rather than queuing behind background work.
      img.fetchPriority = 'high';
      state.img = img;
    }
    if (res && res.aspectRatio) host.style.setProperty('--thumb-aspect', String(res.aspectRatio));
    // Reserve the box from the known geometry: the cover then fills a space that
    // was already the right size, so nothing reflows when it decodes.
    if (res && res.width && res.height && img && typeof img.setAttribute === 'function') {
      const already = typeof img.hasAttribute === 'function'
        ? img.hasAttribute('width')
        : Boolean(img.attributes && img.attributes.width);
      if (!already) {
        img.setAttribute('width', String(res.width));
        img.setAttribute('height', String(res.height));
      }
    }
    if (state.opts.maxWidth) img.style.maxWidth = state.opts.maxWidth;

    const paint = () => {
      if (state.destroyed) return;
      host.dataset.thumbState = 'ready';
      // A cover that was already on disk when the view was built must not fade
      // in: the fade exists to soften a plate giving way to a page, and on a
      // first paint it just spends 140 ms looking un-ready.
      if (res && (res.preload || res.fromCache || res.memory)) host.classList.add('is-instant');
      host.classList.add('is-loaded');
      state.painted = true;
      state.failed = false;
      if (img.parentNode !== host) host.appendChild(img);
      const t = performance.now() - state.mountedAt;
      counters.paintSamples.push(t);
      if (counters.paintSamples.length > 400) counters.paintSamples.shift();
    };

    img.addEventListener('error', () => {
      // The protocol returns 404 while a thumbnail is still generating; that is
      // a retry, not a failure. Anything else means the image is unusable.
      if (state.retried < 2 && state.opts.retryOnError !== false) {
        state.retried++;
        setTimeout(() => {
          if (!state.destroyed) img.src = `${url}?r=${state.retried}`;
        }, 400 * state.retried);
        return;
      }
      failState(state, 'The preview could not be displayed');
    }, { once: false });

    if (img.src !== url) {
      img.src = url;
    }
    if (typeof img.decode === 'function') {
      img.decode().then(paint).catch(() => {
        if (img.complete && img.naturalWidth > 0) paint();
      });
    } else if (img.complete && img.naturalWidth > 0) {
      paint();
    } else {
      img.addEventListener('load', paint, { once: true });
    }
  }

  function failState(state, message, code) {
    if (state.destroyed) return;
    counters.failed++;
    unregisterWaiting(state);
    state.host.dataset.thumbState = 'error';
    if (code) state.host.dataset.thumbCode = code;
    if (message) state.host.title = message;
    state.failed = true;
  }

  // -------------------------------- mounting -------------------------------

  function variantFor(width) {
    if (width == null) return 'grid';
    if (width <= 160) return 'list';
    if (width <= 360) return 'grid';
    return 'large';
  }

  /**
   * Mount a thumbnail into `host`.
   *
   * @param {HTMLElement} host element that should hold the image; its existing
   *   children are left alone and act as the placeholder.
   * @param {object} opts
   * @param {number} [opts.bookId]
   * @param {string} [opts.filePath]
   * @param {string} [opts.url]
   * @param {string} [opts.remoteId]
   * @param {'list'|'grid'|'large'} [opts.variant]
   * @param {number} [opts.width] chooses the variant when `variant` is absent
   * @param {string} [opts.alt]
   * @returns {{ update: Function, destroy: Function, state: object }}
   */
  function mount(host, opts = {}) {
    if (!host) return { update() {}, destroy() {} };
    const variant = opts.variant || variantFor(opts.width);
    const identity = identityOf(opts);
    counters.mounts++;

    const state = {
      host,
      opts,
      variant,
      identity,
      variant,
      img: null,
      destroyed: false,
      requested: false,
      needsUpgrade: false,
      onScreen: false,
      priority: PRIORITY.library,
      rafId: null,
      initTimer: null,
      mountedAt: performance.now(),
      retried: 0,
      failed: false,
      paintFromKnown: () => {
        // Read identity and variant from state, not the mount-time closure: a
        // card that changes size or document must look up the *new* key, or it
        // would paint the old image and never ask for the right one.
        const hit = recall(state.identity, state.variant);
        if (!hit) return false;
        if (hit.preload) counters.preloadedPaints++;
        else counters.memoryPaints++;
        showImage(state, hit.url, hit);
        return true;
      },
      update: null,
      destroy: null
    };

    host.classList.add('thumb');
    host.dataset.thumbState = 'pending';
    state.variant = variant;

    state.update = (next = {}) => {
      const nextVariant = next.variant || (next.width ? variantFor(next.width) : state.variant);
      Object.assign(state.opts, next);
      const nextIdentity = identityOf(state.opts);
      if (nextIdentity !== state.identity || nextVariant !== state.variant) {
        unregisterWaiting(state);
        const documentChanged = nextIdentity !== state.identity;
        state.identity = nextIdentity;
        state.variant = nextVariant;
        state.requested = false;
        if (state.img) {
          state.img.remove();
          state.img = null;
        }
        if (documentChanged) {
          // A recycled card must never keep the previous document's cover: the
          // CSS layer is keyed to one URL, so it is cleared with the document.
          host.classList.remove('thumb--bg');
          host.classList.remove('is-loaded');
          host.classList.remove('is-instant');
          host.style.setProperty('--thumb-src', 'none');
          state.painted = false;
        }
        host.dataset.thumbState = 'pending';
        host.classList.remove('is-loaded');
        state.painted = false;
      }
      if (!state.paintFromKnown()) ensureRequested(state);
    };

    state.destroy = () => {
      if (state.destroyed) return;
      state.destroyed = true;
      unregisterWaiting(state);
      unwatch(state);
      delete host.__thumbState;
      if (state.img && state.img.parentNode) state.img.remove();
    };

    host.__thumbState = state;

    // A cover the library payload already resolved for us is painted in this
    // frame, before the card is even in the document: the bytes are on disk and
    // the URL is immutable, so there is nothing to wait for and no round trip.
    const preload = opts.preload;
    if (preload && preload.url) {
      // Registered under the size this card wants, whatever size the payload
      // happened to have: the image is a valid cover either way, and a smaller
      // one is still better than an empty plate for the first frame.
      remember(state.identity, state.variant, {
        ...preload,
        preload: true,
        variant: preload.variant || state.variant
      });
      counters.preloaded++;
    }

    // A cover the payload already resolved is painted as a CSS layer, in this
    // frame. Everything else goes through the observer and the request path.
    if (preload && preload.url && paintPreloaded(state, preload)) {
      // A stand-in is on screen; the exact size is asked for when the card is
      // actually visible, exactly like any other unrequested card.
      if (preload.fallback) {
        state.needsUpgrade = true;
        registerWaiting(state);
        watch(state);
      }
    } else if (!state.paintFromKnown()) {
      registerWaiting(state);
      watch(state);
    } else if (preload && preload.fallback) {
      // Painted from a smaller variant: it is on screen, and the exact size is
      // now a background upgrade rather than something the user waits for.
      ensureRequested(state);
    }

    return { update: state.update, destroy: state.destroy, state };
  }

  /** Called by the caller when a whole view is replaced. */
  function beginView() {
    const previous = `view:${viewEpoch}`;
    viewEpoch++;
    pending = [];
    releaseGroup(previous);
    const pendingStates = pendingOrWaiting();
    for (const state of pendingStates) {
      state.requested = false;
      state.priority = PRIORITY.library;
    }
    return `view:${viewEpoch}`;
  }

  function releaseGroup(group) {
    const api = window.flipbook && window.flipbook.thumbnails;
    if (api && typeof api.cancel === 'function' && group) api.cancel(group);
  }

  /** Re-ask for anything still pending that the user has scrolled onto. */
  function refreshVisible() {
    if (scrollScheduled) return;
    scrollScheduled = true;
    requestAnimationFrame(() => {
      scrollScheduled = false;
      if (performance.now() - lastScrollCheck < 120) return;
      lastScrollCheck = performance.now();
      const height = window.innerHeight || 0;
      for (const state of pendingOrWaiting()) {
        if (state.destroyed || !state.host.isConnected) continue;
        const rect = state.host.getBoundingClientRect();
        const onScreen = rect.bottom > 0 && rect.top < height;
        if (!onScreen) continue;
        if (state.priority > PRIORITY.visible) state.priority = PRIORITY.visible;
        if (!state.requested) ensureRequested(state);
        else scheduleRefetch(state);
      }
    });
  }

  const refetchTimers = new WeakMap();
  function scheduleRefetch(state) {
    if (state.painted || state.host.dataset.thumbState === 'ready') return;
    const existing = refetchTimers.get(state);
    if (existing) return;
    const timer = setTimeout(() => {
      refetchTimers.delete(state);
      if (state.destroyed || state.failed) return;
      state.requested = false;
      ensureRequested(state);
    }, 150);
    refetchTimers.set(state, timer);
  }

  function pendingOrWaiting() {
    const out = new Set(pending);
    for (const set of waitingByBook.values()) for (const state of set) out.add(state);
    for (const set of waitingByPath.values()) for (const state of set) out.add(state);
    return out;
  }

  // -------------------------- engine announcements -------------------------

  function attachEvents() {
    if (eventsAttached) return;
    const api = window.flipbook && window.flipbook.thumbnails;
    if (!api || typeof api.onEvents !== 'function') return;
    eventsAttached = true;

    // Results arrive one message per thumbnail. Applying them here means a card
    // paints the instant its own render finishes, instead of at the moment the
    // slowest card in the batch finishes.
    if (typeof api.onItems === 'function') {
      api.onItems((payload) => {
        if (!payload || !payload.group) return;
        const live = batches.get(payload.group);
        if (!live) return;
        const state = live[payload.index];
        if (!state || state.destroyed || state.painted) return;
        const res = payload.result;
        if (!res) return;
        if (res.ok === false) {
          if (res.code === 'cancelled') return;
          failState(state, res.message || 'No preview available', res.code);
          return;
        }
        applyResult(state, res);
      });
    }

    api.onEvents((batch) => {
      for (const event of batch || []) {
        if (!event || event.type !== 'ready') continue;
        // A document finished rendering: whoever is still waiting for it can
        // now get it from the engine's memory cache with a cheap request.
        if (event.bookId != null) {
          const set = waitingByBook.get(event.bookId);
          if (set) for (const state of set) scheduleRefetch(state);
        }
      }
    });
  }

  function stats() {
    const paints = counters.paintSamples.slice().sort((a, b) => a - b);
    const at = (p) => (paints.length ? Math.round(paints[Math.min(paints.length - 1, Math.ceil((p / 100) * paints.length) - 1)]) : null);
    return {
      ...counters,
      known: known.size,
      waiting: pendingOrWaiting().size,
      paint: { n: paints.length, p50: at(50), p95: at(95), p99: at(99) }
    };
  }

  function reset() {
    known.clear();
    waitingByBook.clear();
    waitingByPath.clear();
    batches.clear();
    pending = [];
    counters.paintSamples = [];
  }

  window.Thumbnails = {
    mount,
    beginView,
    releaseGroup,
    refreshVisible,
    stats,
    reset,
    PRIORITY,
    attachEvents
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachEvents, { once: true });
  } else {
    attachEvents();
  }
  window.addEventListener('scroll', refreshVisible, { passive: true });
  window.addEventListener('resize', refreshVisible, { passive: true });
})();
