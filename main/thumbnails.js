/**
 * Compatibility surface for thumbnails.
 *
 * The implementation now lives in `main/thumb/` — first-page rendering, the
 * three cache layers and the priority scheduler. This file keeps the original
 * `createThumbnailManager` contract alive so older call sites keep working,
 * but it holds no caching logic of its own: every call is answered by the
 * engine, so there is exactly one cache in the process, not two.
 */

const fs = require('node:fs');
const path = require('node:path');

const { createThumbnailEngine, PROTOCOL_SCHEME, PRIORITIES } = require('./thumb/engine');
const { renderFirstPage } = require('./thumb/render');
const { LocalFileRangeTransport, RemoteRangeTransport } = require('./thumb/transport');
const { TARGET_WIDTH, MAX_HEIGHT, MAX_SCALE } = {
  TARGET_WIDTH: 480,
  MAX_HEIGHT: 680,
  MAX_SCALE: 2.0
};

/**
 * Legacy adapter: the engine, dressed in the shape `ipc.js` already speaks.
 *
 * @param {object} opts
 * @param {string} opts.userData
 * @param {object} opts.store
 * @param {Function} [opts.openRemote]
 * @param {Function} [opts.getOpenDoc]
 * @param {object} [opts.scheduler] shared process scheduler (main/scheduler.js)
 * @param {object} [opts.memory]    shared memory budget (main/memory-budget.js)
 * @param {object} [opts.metrics]   shared perf registry (main/perf.js)
 */
function createThumbnailManager({ userData, store = null, openRemote = null, getOpenDoc = null, cache = {}, scheduler = null, memory = null, metrics = null } = {}) {
  const engine = createThumbnailEngine({ userData, store, openRemote, getOpenDoc, cache, scheduler, memory, metrics });
  const thumbnailsDir = path.join(userData, 'thumbnails');

  function shape(res) {
    if (!res || res.ok === false) {
      return {
        ok: false,
        code: (res && res.code) || 'render',
        error: (res && res.message) || 'No thumbnail',
        message: (res && res.message) || 'No thumbnail',
        placeholder: true
      };
    }
    return {
      ok: true,
      path: res.path,
      url: res.url,
      width: res.width,
      height: res.height,
      aspectRatio: res.aspectRatio,
      pageCount: res.pageCount,
      cached: res.source === 'memory' || res.source === 'disk' || res.source === 'cloud',
      source: res.source,
      ms: res.ms
    };
  }

  function variantFor(width) {
    if (width == null) return 'grid';
    if (width <= 160) return 'list';
    if (width <= 360) return 'grid';
    return 'large';
  }

  return {
    engine,
    protocolScheme: PROTOCOL_SCHEME,

    getThumbnailsDir() {
      return thumbnailsDir;
    },

    /** First-page thumbnail for a library book. */
    async getThumbnailForBook(bookId, opts = {}) {
      if (!store) throw new Error('Store required for getThumbnailForBook');
      const book = store.getBook(bookId);
      if (!book) throw new Error(`Book not found: ${bookId}`);
      if (opts.force) engine.invalidate(bookId);
      const res = await engine.request(
        { bookId, variant: variantFor(opts.width) },
        { tier: opts.tier == null ? PRIORITIES.VISIBLE : opts.tier, group: opts.group || 'legacy' }
      );
      return shape(res);
    },

    /** First-page thumbnail for a file that is not a library row. */
    async getThumbnailForFile(filePath, opts = {}) {
      if (!filePath || typeof filePath !== 'string') throw new Error('File path required');
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) throw new Error(`File does not exist: ${filePath}`);
      if (opts.force) engine.invalidate(resolved);
      const res = await engine.request(
        { filePath: resolved, variant: variantFor(opts.width) },
        { tier: opts.tier == null ? PRIORITIES.VISIBLE : opts.tier, group: opts.group || 'legacy' }
      );
      return shape(res);
    },

    /** First-page thumbnail for a cloud PDF. */
    async getThumbnailForRemoteFile({ url, remoteId } = {}, opts = {}) {
      if (!url && !remoteId) throw new Error('Remote URL or ID required');
      const effectiveUrl = url || `https://drive.google.com/uc?export=download&id=${remoteId}&confirm=t`;
      const res = await engine.request(
        { url: effectiveUrl, remoteId, variant: variantFor(opts.width) },
        { tier: opts.tier == null ? PRIORITIES.NEAR_VIEWPORT : opts.tier, group: opts.group || 'legacy' }
      );
      return shape(res);
    },

    invalidate(target) {
      return engine.invalidate(target);
    },

    /**
     * Cached-URL lookup with no work queued: lets the library payload carry the
     * cover URL so a card paints in the same frame it is created.
     */
    peek(item, opts = {}) {
      return engine.peek(item, opts);
    },

    peekMany(items, opts = {}) {
      return engine.peekMany(items, opts);
    },

    /**
     * Background reconciliation. Prefers the engine's scheduler-aware warmup,
     * which skips cloud documents and yields to on-screen work.
     */
    async reconcileLibraryThumbnails({ onUpdate, includeRemote = false } = {}) {
      if (!store) return { visited: 0, rendered: 0, skipped: 0 };
      const result = await engine.warmup({
        includeRemote,
        onReady: (bookId, res) => {
          if (typeof onUpdate === 'function') onUpdate(bookId, shape(res));
        }
      });
      return result;
    },

    stats() {
      return engine.stats();
    },

    prune() {
      return engine.prune();
    },

    close() {
      engine.close();
    },

    // Legacy low-level helpers, kept for external callers and tests.
    renderThumbnailForLocalFile,
    renderPage1Thumbnail,
    renderThumbnailForRemote,
    LocalFileRangeTransport,
    RemoteRangeTransport
  };
}

/**
 * Legacy shape: render page 1 of a pdf.js source object into a PNG buffer.
 * New code should call `renderFirstPage` from `main/thumb/render`.
 */
async function renderPage1Thumbnail(docSource, { targetWidth = TARGET_WIDTH, maxHeight = MAX_HEIGHT } = {}) {
  if (docSource && docSource.range) {
    // Wrap the caller's pdf.js source in a temporary document render.
    const { pdfjsLib, documentParameters } = require('./thumb/transport');
    const canvas = require('canvas');
    const loadingTask = pdfjsLib.getDocument({ ...docSource, ...documentParameters() });
    const pdf = await loadingTask.promise;
    try {
      const page = await pdf.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(targetWidth / base.width, maxHeight / base.height, MAX_SCALE);
      const vp = page.getViewport({ scale });
      const c = canvas.createCanvas(Math.max(1, Math.round(vp.width)), Math.max(1, Math.round(vp.height)));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp, annotationMode: 0 }).promise;
      return {
        pngBuf: c.toBuffer('image/png'),
        width: c.width,
        height: c.height,
        aspectRatio: base.width / base.height,
        origWidth: base.width,
        origHeight: base.height,
        pageCount: pdf.numPages
      };
    } finally {
      try {
        await pdf.destroy();
      } catch (_) {}
    }
  }
  throw new Error('renderPage1Thumbnail needs a pdf.js source object');
}

/** Legacy shape: render a local file to a single buffer. */
async function renderThumbnailForLocalFile(filePath, opts = {}) {
  const result = await renderFirstPage({ kind: 'local', path: filePath }, { variants: ['large'] });
  const image = result.variants.large;
  return {
    pngBuf: image.buffer,
    buffer: image.buffer,
    ext: image.ext,
    width: image.width,
    height: image.height,
    aspectRatio: result.aspectRatio,
    origWidth: result.origWidth,
    origHeight: result.origHeight,
    pageCount: result.pageCount,
    targetWidth: opts.targetWidth || TARGET_WIDTH,
    maxHeight: opts.maxHeight || MAX_HEIGHT
  };
}

/** Legacy shape: render a cloud file to a single buffer. */
async function renderThumbnailForRemote(url, { openRemoteFn } = {}) {
  const opener = openRemoteFn || require('./stream').openRemote;
  const opened = await opener(url);
  const doc = opened && opened.doc ? opened.doc : opened;
  try {
    const result = await renderFirstPage({ kind: 'remote', doc });
    const image = result.variants.grid;
    return {
      pngBuf: image.buffer,
      buffer: image.buffer,
      ext: image.ext,
      width: image.width,
      height: image.height,
      aspectRatio: result.aspectRatio,
      pageCount: result.pageCount
    };
  } finally {
    try {
      if (doc && typeof doc.close === 'function') doc.close();
    } catch (_) {}
  }
}

module.exports = {
  createThumbnailManager,
  renderPage1Thumbnail,
  renderThumbnailForLocalFile,
  renderThumbnailForRemote,
  LocalFileRangeTransport,
  RemoteRangeTransport,
  TARGET_WIDTH,
  MAX_HEIGHT,
  MAX_SCALE
};
