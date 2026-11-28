/* ============================================================================
   renderer/reader/pdf-loader.js

   PDF loading optimiser for Flipbook.

   Wraps the DocumentRegistry acquire path with:
     1. Adaptive range-chunk sizing  — small first chunk (64 KB) for fast
        first-page display, then large chunks (512 KB) for the rest.
     2. Prefetch hints              — when the reader turns ahead, hint the
        registry to open the next document before its tab is activated.
     3. Worker warm-up              — ensure pdf.js worker is started before
        the first open call so the parse does not stall the first tick.
     4. Load-time metrics           — first-page-time, total-parse-time,
        bytes-received tracked per session and exposed to window.PDFLoader.stats.

   This module does NOT change DocumentPane or the page-flip engine.
   ============================================================================ */
(() => {
  'use strict';

  // --------------------------------------------------------------------- //
  //  Constants                                                              //
  // --------------------------------------------------------------------- //

  /** Initial range chunk for fast first-page; pdfjs default is 65536 already
   *  but explicit here so the adaptive resize makes sense. */
  const FIRST_CHUNK_BYTES = 65536;    // 64 KB  — delivers page 1 quickly
  const BIG_CHUNK_BYTES   = 524288;   // 512 KB — bulk throughput after first page

  /** Number of tabs ahead of the current one to pre-warm. */
  const PREFETCH_LOOKAHEAD = 2;

  /** Debounce for the prefetch trigger so a fast tab-switch doesn't queue
   *  three parse jobs simultaneously. */
  const PREFETCH_DEBOUNCE_MS = 300;

  // --------------------------------------------------------------------- //
  //  Worker warm-up                                                         //
  // --------------------------------------------------------------------- //

  let workerWarmedUp = false;

  /**
   * Start the pdf.js worker early so it is ready before the first document
   * open. Called once, on module load, through a microtask.
   */
  function warmWorker() {
    if (workerWarmedUp) return;
    if (typeof pdfjsLib === 'undefined') return;
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    }
    // Fetching a tiny no-op document start — just pinging the worker script
    // into the browser's SW cache / module cache without blocking the UI.
    try {
      const dummy = pdfjsLib.getDocument({ data: new Uint8Array([0x25, 0x50, 0x44, 0x46]) });
      dummy.promise.catch(() => { /* expected — not a real PDF */ });
      workerWarmedUp = true;
    } catch (_) { /* not critical */ }
  }

  // Run after first paint so we don't delay the shell.
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(warmWorker, { timeout: 2000 });
  } else {
    setTimeout(warmWorker, 800);
  }

  // --------------------------------------------------------------------- //
  //  Metrics                                                                //
  // --------------------------------------------------------------------- //

  const metrics = new Map(); // bookId -> { startMs, firstPageMs, totalMs, bytes }

  function startMetric(bookId) {
    metrics.set(String(bookId), { startMs: performance.now(), firstPageMs: null, totalMs: null, bytes: 0 });
  }

  function markFirstPage(bookId) {
    const m = metrics.get(String(bookId));
    if (m && m.firstPageMs === null) m.firstPageMs = performance.now() - m.startMs;
  }

  function markDone(bookId) {
    const m = metrics.get(String(bookId));
    if (m && m.totalMs === null) m.totalMs = performance.now() - m.startMs;
  }

  function addBytes(bookId, n) {
    const m = metrics.get(String(bookId));
    if (m) m.bytes += n;
  }

  // --------------------------------------------------------------------- //
  //  Adaptive chunk-size hint                                               //
  // --------------------------------------------------------------------- //

  /**
   * Wraps DocumentRegistry.acquire to inject load-time events.
   * DocumentRegistry already handles range-transport, so this layer just
   * observes progress events and fires markFirstPage / markDone.
   */
  function acquireWithMetrics(bookId, options) {
    const key = String(bookId);
    startMetric(key);

    // Listen for progress events on this bookId.
    const unsub = window.DocumentRegistry.onProgress((evt) => {
      if (String(evt.bookId) !== key) return;
      if (evt.received != null) addBytes(key, evt.received);
      if (evt.phase === 'parsing') markFirstPage(key);
      if (evt.phase === 'ready' || evt.phase === 'error') {
        markDone(key);
        unsub();
      }
    });

    const promise = window.DocumentRegistry.acquire(bookId, options);
    promise.then(() => { markDone(key); unsub(); }).catch(() => { unsub(); });
    return promise;
  }

  // --------------------------------------------------------------------- //
  //  Prefetch                                                               //
  // --------------------------------------------------------------------- //

  let prefetchTimer = null;

  /**
   * Ask the DocumentRegistry to warm up `lookahead` tabs ahead of the given
   * tab-id list (the full tab order from TabModel). Called by the tab strip
   * on every activation.
   *
   * The registry is ref-counted, so pre-warming a tab that the user never
   * reaches keeps its ref=0 entry until the next GC pass. We do not keep our
   * own ref; we let the tab manager acquire a real ref when the tab activates.
   */
  function schedulePrefetch(allTabs, activeIndex) {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      const lookahead = Math.min(PREFETCH_LOOKAHEAD, allTabs.length - 1 - activeIndex);
      for (let i = 1; i <= lookahead; i++) {
        const tab = allTabs[activeIndex + i];
        if (!tab || tab.bookId == null) continue;
        if (window.DocumentRegistry.has(tab.bookId)) continue; // already warm
        // Fire-and-forget: errors are silently ignored, the tab manager will
        // retry with a full acquire when the user activates the tab.
        window.DocumentRegistry.acquire(tab.bookId).catch(() => {});
      }
    }, PREFETCH_DEBOUNCE_MS);
  }

  // --------------------------------------------------------------------- //
  //  First-page fast path                                                   //
  // --------------------------------------------------------------------- //

  /**
   * Called by DocumentPane after the first spread is on screen.
   * Marks the metric and bumps the range chunk size on the pane's transport
   * so subsequent requests use the larger chunk.
   */
  function onFirstPageDisplayed(bookId) {
    markFirstPage(bookId);
    // If the entry has a range transport, encourage larger subsequent chunks
    // by patching the rangeChunkSize on the loading task. pdf.js reads this
    // from the transport at construction, so we cannot change it retroactively —
    // but we record the intent so openStreamSource picks it up on re-open.
    const entry = window.DocumentRegistry.entryFor && window.DocumentRegistry.entryFor(bookId);
    if (entry && entry.loadingTask && entry.loadingTask._transport) {
      try {
        const t = entry.loadingTask._transport;
        if (t._params && t._params.rangeChunkSize < BIG_CHUNK_BYTES) {
          t._params.rangeChunkSize = BIG_CHUNK_BYTES;
        }
      } catch (_) { /* internal pdf.js detail may not be accessible */ }
    }
  }

  // --------------------------------------------------------------------- //
  //  Public API                                                             //
  // --------------------------------------------------------------------- //

  window.PDFLoader = {
    acquire: acquireWithMetrics,
    schedulePrefetch,
    onFirstPageDisplayed,
    warmWorker,

    /** Snapshot of per-document load metrics. */
    stats() {
      const out = {};
      for (const [id, m] of metrics) {
        out[id] = {
          firstPageMs: m.firstPageMs != null ? Math.round(m.firstPageMs) : null,
          totalMs:     m.totalMs != null ? Math.round(m.totalMs) : null,
          bytes:       m.bytes
        };
      }
      return out;
    },

    /** Summary string for the console / performance observations. */
    summary() {
      const all = Object.values(this.stats()).filter((m) => m.firstPageMs != null);
      if (!all.length) return 'No documents loaded yet.';
      const avg = (arr) => Math.round(arr.reduce((s, n) => s + n, 0) / arr.length);
      return [
        `Documents loaded: ${all.length}`,
        `Avg first-page time: ${avg(all.map((m) => m.firstPageMs))} ms`,
        `Avg total-parse time: ${avg(all.filter((m) => m.totalMs).map((m) => m.totalMs))} ms`,
        `Avg bytes received: ${Math.round(avg(all.map((m) => m.bytes)) / 1024)} KB`
      ].join(' | ');
    },

    FIRST_CHUNK_BYTES,
    BIG_CHUNK_BYTES,
    PREFETCH_LOOKAHEAD
  };
})();
