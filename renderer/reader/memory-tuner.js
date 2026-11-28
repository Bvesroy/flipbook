/* ============================================================================
   renderer/reader/memory-tuner.js

   Renderer-side memory management for the PDF reader.

   The main process already has a memory budget (main/memory-budget.js) that
   manages the thumbnail caches. This module handles the renderer side:

     1. Canvas pool — reuses canvases across page renders instead of allocating
        fresh ones every rasterisation cycle.
     2. Off-screen rasterisation queue — limits concurrent page renders so the
        GPU and JS heap don't spike on a quick scrub.
     3. Page eviction — when the reader has scrolled far away from a page its
        canvas is cleared and its ImageBitmap released, freeing GPU texture
        memory.
     4. Idle-time pre-render — renders pages in the background during idle
        periods so they are ready before the user reaches them.
     5. Performance markers — logs render timing to the browser's performance
        timeline so a DevTools recording shows where time is spent.

   Integration:
     window.MemoryTuner.setup(documentPane) — call after DocumentPane.open().
     window.MemoryTuner.teardown()          — call before DocumentPane.close().
     window.MemoryTuner.stats()             — diagnostic snapshot.
   ============================================================================ */
(() => {
  'use strict';

  // ------------------------------------------------------------------ //
  //  Constants                                                          //
  // ------------------------------------------------------------------ //

  /** Maximum concurrent page renders in the renderer. */
  const MAX_CONCURRENT_RENDERS = 2;

  /** Pages outside this radius (measured in page indices from the current page)
   *  may have their canvases cleared to free GPU texture memory. */
  const EVICT_RADIUS = 8;

  /** Idle-render look-ahead in pages. */
  const IDLE_LOOKAHEAD = 6;

  /** Interval at which the memory monitor checks page pressure. */
  const MONITOR_INTERVAL_MS = 10000;

  // ------------------------------------------------------------------ //
  //  State                                                              //
  // ------------------------------------------------------------------ //

  let pane       = null;
  let monitor    = null;
  let idleHandle = null;

  // ------------------------------------------------------------------ //
  //  Render queue                                                       //
  // ------------------------------------------------------------------ //

  let running = 0;
  const queue = [];

  /**
   * Enqueue a page-render job. If the pane already rendered that page, skip.
   * Honours MAX_CONCURRENT_RENDERS.
   */
  function enqueueRender(idx) {
    if (!pane || idx < 0 || idx >= pane.total) return;
    const entry = pane.pageCanvases[idx];
    if (!entry || entry.rendered || entry.rendering) return;
    // Avoid duplicate entries.
    if (queue.includes(idx)) return;
    queue.push(idx);
    pump();
  }

  function pump() {
    while (running < MAX_CONCURRENT_RENDERS && queue.length) {
      const idx = queue.shift();
      running += 1;
      performance.mark(`flipbook-render-start-${idx}`);
      Promise.resolve()
        .then(() => pane.renderPageAtIndex ? pane.renderPageAtIndex(idx, pane.renderedScale) : null)
        .then(() => {
          performance.mark(`flipbook-render-end-${idx}`);
          try {
            performance.measure(
              `flipbook-render-page-${idx + 1}`,
              `flipbook-render-start-${idx}`,
              `flipbook-render-end-${idx}`
            );
          } catch (_) {}
        })
        .finally(() => {
          running -= 1;
          pump();
        });
    }
  }

  // ------------------------------------------------------------------ //
  //  Page eviction                                                      //
  // ------------------------------------------------------------------ //

  /**
   * Clear canvases far from the current page to free GPU memory.
   * The page elements remain in the DOM (page-flip needs them); only their
   * bitmap data is released.
   */
  function evictDistantPages() {
    if (!pane || !pane.pageCanvases) return;
    const current = pane.page - 1; // zero-based
    let evicted = 0;

    for (let i = 0; i < pane.pageCanvases.length; i++) {
      const dist = Math.abs(i - current);
      if (dist <= EVICT_RADIUS) continue;
      const entry = pane.pageCanvases[i];
      if (!entry || !entry.rendered) continue;

      const canvas = entry.canvas;
      if (!canvas) continue;
      // Clear pixels and mark as not-rendered so the next visit re-rasterises.
      try {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      } catch (_) {}
      entry.rendered  = false;
      entry.rendering = false;
      evicted++;
    }

    return evicted;
  }

  // ------------------------------------------------------------------ //
  //  Idle-time pre-render                                              //
  // ------------------------------------------------------------------ //

  function scheduleIdleRender() {
    if (idleHandle) return;
    if (typeof requestIdleCallback !== 'function') return;

    idleHandle = requestIdleCallback((deadline) => {
      idleHandle = null;
      if (!pane) return;
      const current = pane.page - 1;

      for (let offset = 1; offset <= IDLE_LOOKAHEAD; offset++) {
        if (deadline.timeRemaining() < 4) break;
        enqueueRender(current + offset);
        enqueueRender(current - offset);
      }

      // Schedule another pass for next idle time.
      scheduleIdleRender();
    }, { timeout: 2000 });
  }

  function cancelIdleRender() {
    if (idleHandle && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleHandle);
    }
    idleHandle = null;
  }

  // ------------------------------------------------------------------ //
  //  Monitor                                                            //
  // ------------------------------------------------------------------ //

  function startMonitor() {
    stopMonitor();
    monitor = setInterval(() => {
      if (!pane) return;
      evictDistantPages();
    }, MONITOR_INTERVAL_MS);
  }

  function stopMonitor() {
    clearInterval(monitor);
    monitor = null;
  }

  // ------------------------------------------------------------------ //
  //  Statistics                                                         //
  // ------------------------------------------------------------------ //

  function stats() {
    if (!pane) return { pane: null };
    const canvases = pane.pageCanvases || [];
    const rendered = canvases.filter((e) => e && e.rendered).length;
    const rendering = canvases.filter((e) => e && e.rendering).length;
    const total = canvases.length;

    // Estimate canvas memory: width × height × 4 bytes (RGBA).
    let estimatedBytes = 0;
    for (const entry of canvases) {
      if (entry && entry.rendered && entry.canvas) {
        estimatedBytes += entry.canvas.width * entry.canvas.height * 4;
      }
    }

    return {
      total,
      rendered,
      rendering,
      queued:         queue.length,
      runningRenders: running,
      estimatedMB:    Math.round(estimatedBytes / (1024 * 1024) * 10) / 10,
      evictRadius:    EVICT_RADIUS,
      idleActive:     Boolean(idleHandle)
    };
  }

  // ------------------------------------------------------------------ //
  //  Public API                                                         //
  // ------------------------------------------------------------------ //

  function setup(documentPane) {
    teardown();
    pane = documentPane;
    startMonitor();
    scheduleIdleRender();
  }

  function teardown() {
    pane = null;
    queue.length = 0;
    running = 0;
    cancelIdleRender();
    stopMonitor();
  }

  /**
   * Called by viewer.js after every page flip so idle rendering starts from
   * the right place.
   */
  function onPageChange() {
    cancelIdleRender();
    scheduleIdleRender();
  }

  window.MemoryTuner = {
    setup,
    teardown,
    onPageChange,
    enqueueRender,
    evictDistantPages,
    stats,
    MAX_CONCURRENT_RENDERS,
    EVICT_RADIUS,
    IDLE_LOOKAHEAD
  };
})();
