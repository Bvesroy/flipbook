/**
 * The thumbnail engine: one entry point for every preview the UI shows.
 *
 * Resolution order for a request is always the same, cheapest first:
 *
 *   L1 memory  ->  L2 disk (local)  /  L3 cloud (validated)  ->  render
 *
 * A request that is already satisfied never touches the filesystem, a request
 * satisfied on disk never opens a PDF, and a request that needs rendering is
 * ordered against everything else on screen by the priority scheduler.
 *
 * Document identity and version are what make the caches correct as well as
 * fast: the key changes when the bytes change, so a renamed file keeps its
 * thumbnail and an edited one loses it. See keys.js.
 */

const fs = require('node:fs');
const path = require('node:path');

const { MemoryThumbnailCache } = require('./memory-cache');
const { DiskThumbnailCache } = require('./disk-cache');
const { CloudThumbnailCache } = require('./cloud-cache');
const { createThumbnailScheduler, TIERS, CancelledError } = require('./scheduler');
const { LatencyRecorder } = require('./stats');
const {
  VARIANTS,
  VARIANT_ORDER,
  variantSpec,
  widestVariant,
  fileVersion,
  remoteVersion,
  localIdentity,
  remoteIdentity,
  docKey,
  variantKey
} = require('./keys');
const { renderFirstPage } = require('./render');

const PROTOCOL_SCHEME = 'flipbook-thumb';
const DEFAULT_VARIANTS = ['grid', 'list'];

function isRemoteBook(book) {
  return !!book && (book.origin === 'remote' || book.source === 'remote');
}

function usableFile(filePath) {
  if (!filePath) return null;
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat : null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.userData       application data directory
 * @param {object} [opts.store]        library store (optional in tests)
 * @param {Function} [opts.openRemote] injected remote opener (stream.openRemote)
 * @param {Function} [opts.getOpenDoc] return an already-open cloud document for a book
 * @param {object} [opts.cache]        cache tuning (memoryBytes, diskBytes, cloudTtlMs)
 * @param {object} [opts.scheduler]    shared process scheduler (main/scheduler.js)
 * @param {object} [opts.memory]       shared memory budget (main/memory-budget.js)
 * @param {object} [opts.metrics]      shared perf registry (main/perf.js)
 */
function createThumbnailEngine({
  userData,
  store = null,
  openRemote = null,
  getOpenDoc = null,
  cache = {},
  scheduler: sharedScheduler = null,
  memory: memoryBudget = null,
  metrics = null,
  remoteOpenTimeoutMs = 4000,
  remoteRenderTimeoutMs = 6000,
  cloudBackoffMs = 45000,
  now = () => Date.now()
} = {}) {
  if (!userData) throw new Error('Thumbnail engine needs a userData directory');

  const rootDir = path.join(userData, 'thumbnails');
  const localDir = path.join(rootDir, 'local');
  const cloudDir = path.join(rootDir, 'cloud');
  fs.mkdirSync(localDir, { recursive: true });
  fs.mkdirSync(cloudDir, { recursive: true });

  const recorder = new LatencyRecorder();
  const events = new Set();
  const trackedKeys = new Map(); // bookId -> Set(cacheKey)
  const cloudRenderBudget = { used: 0, max: cache.maxCloudRendersPerSession || 250 };
  // Set while a streamed document is open. A cloud preview costs a full Drive
  // round trip (measured 1.2-4.5 s each) on the same network the reader is
  // using, so previews stand down while the reader is up and resume afterwards.
  const streaming = { active: false, deferred: 0 };
  /** identity -> { until, code } ; a cloud source that just failed is not retried on every view. */
  const cloudFailures = new Map();

  const memory = new MemoryThumbnailCache({
    maxBytes: cache.memoryBytes || 48 * 1024 * 1024,
    metrics
  });
  // The process memory budget owns pressure handling for every cache; L1 signs
  // up so a thumbnail-heavy session sheds images before the process swaps.
  if (memoryBudget && typeof memoryBudget.registerCache === 'function') {
    try {
      memoryBudget.registerCache(memory);
    } catch (_) {}
  }
  const localDisk = new DiskThumbnailCache({
    dir: localDir,
    maxBytes: cache.diskBytes || 256 * 1024 * 1024,
    maxAgeMs: cache.maxAgeMs || 1000 * 60 * 60 * 24 * 180,
    onEvent
  });
  const cloudDisk = new DiskThumbnailCache({
    dir: cloudDir,
    maxBytes: cache.cloudDiskBytes || 96 * 1024 * 1024,
    maxAgeMs: cache.maxAgeMs || 1000 * 60 * 60 * 24 * 180,
    onEvent
  });
  const cloud = new CloudThumbnailCache({
    dir: cloudDir,
    disk: cloudDisk,
    ttlMs: cache.cloudTtlMs,
    now,
    onEvent
  });

  const scheduler = createThumbnailScheduler({ shared: sharedScheduler, metrics, memory: memoryBudget, now });

  function withTimeout(promise, ms, message) {
    if (!ms || ms <= 0) return promise;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(message || `Timed out after ${Math.round(ms / 1000)}s`);
        err.code = 'timeout';
        reject(err);
      }, ms);
      // Deliberately not unref'd: while a cloud thumbnail is being waited on,
      // the process has real work outstanding and must not consider itself idle.
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  const counters = {
    requests: 0,
    memoryHits: 0,
    diskHits: 0,
    cloudHits: 0,
    cloudBackoffs: 0,
    renders: 0,
    renderFailures: 0,
    cloudSkips: 0,
    invalidations: 0,
    warmupRenders: 0
  };

  if (metrics && typeof metrics.record === 'function') {
    // Every tier the engine serves becomes a metric in the shared registry, so
    // thumbnails show up in the same P50/P95/P99 report as everything else.
    scheduler.onMetric((metric) => {
      try {
        metrics.record('thumb:scheduler', metric.totalMs);
      } catch (_) {}
    });
  }

  function emit(event) {
    for (const handler of events) {
      try {
        handler(event);
      } catch (_) {}
    }
  }

  function onEvent(diagnostic) {
    emit({ type: 'cache', ...diagnostic });
  }

  function on(handler) {
    events.add(handler);
    return () => events.delete(handler);
  }

  function rememberKey(bookId, key) {
    if (bookId == null) return;
    let set = trackedKeys.get(bookId);
    if (!set) {
      set = new Set();
      trackedKeys.set(bookId, set);
    }
    set.add(key);
  }

  /**
   * Work out where a document's bytes are right now, and which revision.
   *
   * The offline copy wins over the cloud link when one exists: it is local
   * bytes, it is faster, and it is the copy the user is actually reading.
   */
  function describeTarget(item) {
    const book = item.bookId != null && store ? store.getBook(item.bookId) : null;
    if (item.bookId != null && !book && !item.filePath) {
      return { error: { code: 'missing', message: 'That document is no longer in the library' } };
    }

    const offlinePath = book && book.offline_copy_path && book.offline_state === 'complete'
      ? book.offline_copy_path
      : (book && book.offline_copy_path ? book.offline_copy_path : null);
    const offlineStat = usableFile(offlinePath);

    if (offlineStat) {
      return {
        book,
        kind: 'local',
        path: offlinePath,
        stat: offlineStat,
        identity: ['offline', String(book.id)].join(':'),
        version: fileVersion(offlineStat),
        variantsSource: 'offline-copy'
      };
    }

    const localPath = item.filePath || (book && !isRemoteBook(book) ? book.path : null);
    const localStat = usableFile(localPath);
    if (localStat) {
      return {
        book,
        kind: 'local',
        path: localPath,
        stat: localStat,
        identity: localIdentity(localPath),
        version: fileVersion(localStat),
        variantsSource: 'file'
      };
    }

    const remoteUrl = item.url || (book ? (book.remote_url || (isRemoteBook(book) ? book.path : null)) : null);
    const remoteId = item.remoteId || (book ? book.remote_id : null);
    if (remoteUrl || remoteId) {
      const identity = remoteIdentity({ url: remoteUrl, remoteId, provider: book ? book.remote_provider : item.provider });
      const version = remoteVersion({
        etag: book && book.remote_etag,
        revision: book && book.offline_validator,
        length: null
      });
      return {
        book,
        kind: 'remote',
        url: remoteUrl,
        remoteId,
        identity,
        version,
        variantsSource: 'cloud'
      };
    }

    if (item.filePath) {
      return { book, error: { code: 'missing', message: 'The file is no longer where Flipbook expects it' } };
    }
    return { book, error: { code: 'missing', message: 'Flipbook has no source for this document' } };
  }

  function diskFor(target) {
    return target.kind === 'remote' ? cloudDisk : localDisk;
  }

  /** Read a variant out of L1, then out of the right L2. Never renders. */
  function readCached(key, variant, target) {
    const vKey = variantKey(key, variant);
    const hot = memory.get(vKey);
    if (hot) {
      counters.memoryHits++;
      return {
        ok: true,
        key,
        variant,
        buffer: hot.buffer,
        buf: hot.buffer,
        ext: hot.meta.ext,
        contentType: hot.meta.contentType,
        width: hot.meta.width,
        height: hot.meta.height,
        aspectRatio: hot.meta.aspectRatio || null,
        pageCount: hot.meta.pageCount || null,
        source: 'memory',
        path: hot.meta.path || null
      };
    }
    const disk = diskFor(target);
    const found = disk.read(key, variant);
    if (!found) return null;
    counters.diskHits++;
    memory.set(vKey, found.buffer, {
      ext: found.ext,
      contentType: found.contentType,
      width: found.meta.variant.width,
      height: found.meta.variant.height,
      aspectRatio: found.meta.aspectRatio,
      pageCount: found.meta.pageCount,
      path: disk.imagePath(key, variant, found.ext)
    });
    return {
      ok: true,
      key,
      variant,
      buffer: found.buffer,
      buf: found.buffer,
      ext: found.ext,
      contentType: found.contentType,
      width: found.meta.variant.width,
      height: found.meta.variant.height,
      aspectRatio: found.meta.aspectRatio || null,
      pageCount: found.meta.pageCount || null,
      source: target.kind === 'remote' ? 'cloud' : 'disk',
      path: disk.imagePath(key, variant, found.ext)
    };
  }

  function hasAllVariants(key, variants, target) {
    return variants.every((variant) => {
      if (memory.has(variantKey(key, variant))) return true;
      return diskFor(target).has(key, variant);
    });
  }

  function urlFor(key, variant) {
    return `${PROTOCOL_SCHEME}://thumb/${key}/${variant}`;
  }

  async function remoteDocument(target) {
    if (getOpenDoc && target.book) {
      const live = getOpenDoc(target.book.id);
      if (live && !live.closed) return { doc: live, owned: false, descriptor: live.descriptor || null };
    }
    if (!openRemote) {
      const err = new Error('Cloud previews are not available');
      err.code = 'no-remote';
      throw err;
    }
    if (!target.url) {
      const err = new Error('This cloud book has no link');
      err.code = 'missing';
      throw err;
    }
    const opened = await withTimeout(
      openRemote(target.url),
      remoteOpenTimeoutMs,
      'The cloud copy did not answer in time'
    );
    const doc = opened && opened.doc ? opened.doc : opened;
    return { doc, owned: true, descriptor: (opened && opened.descriptor) || doc.descriptor || null };
  }

  /**
   * Draw page 1 of a MEGA share file.
   *
   * MEGA decrypts on the client and offers no byte-range endpoint worth handing
   * to pdf.js, so the file comes down once into a scratch path and the first page
   * is drawn from there. Cover generation is the only caller: the upload is
   * bounded by one book and the scratch file is removed as soon as the variants
   * are on disk.
   */
  async function renderMegaFirstPage(target, variants) {
    const mega = require('../mega/shared-folder');
    const link = require('../mega/crypto').parseMegaLink(target.url);
    const fsMod = require('node:fs');
    const osMod = require('node:os');
    const pathMod = require('node:path');
    const scratch = pathMod.join(osMod.tmpdir(), `flipbook-mega-cover-${link.nodeHandle}-${Date.now()}.pdf`);
    try {
      await mega.downloadFile(target.url, link.nodeHandle, scratch, {
        expectedLength: target.book && target.book.size_bytes ? target.book.size_bytes : null
      });
      return await renderFirstPage({ kind: 'local', path: scratch }, { variants, timeoutMs: remoteRenderTimeoutMs });
    } finally {
      try {
        fsMod.unlinkSync(scratch);
      } catch (_) {}
    }
  }

  /**
   * Render a document into the requested variants, write them to disk, warm
   * L1, and persist the page count on the book row.
   */
  async function renderAndStore(target, key, variants) {
    const t0 = process.hrtime.bigint();
    let remoteHandle = null;
    let result;
    try {
      if (target.kind === 'local') {
        result = await renderFirstPage({ kind: 'local', path: target.path }, { variants });
      } else if (target.url && /^mega:\/\//i.test(target.url)) {
        result = await renderMegaFirstPage(target, variants);
      } else {
        remoteHandle = await remoteDocument(target);
        result = await renderFirstPage(
          { kind: 'remote', doc: remoteHandle.doc, fileName: target.book ? target.book.title : undefined },
          { variants, timeoutMs: remoteRenderTimeoutMs }
        );
      }

      const disk = diskFor(target);
      const stored = {};
      for (const [name, image] of Object.entries(result.variants)) {
        const meta = {
          source: target.kind === 'local' ? target.path : target.url,
          version: target.version,
          width: image.width,
          height: image.height,
          pageCount: result.pageCount,
          aspectRatio: result.aspectRatio,
          origWidth: result.origWidth,
          origHeight: result.origHeight,
          renderedAt: Date.now(),
          cloud: target.kind === 'remote'
            ? {
                etag: remoteHandle && remoteHandle.descriptor ? remoteHandle.descriptor.etag : null,
                length: remoteHandle && remoteHandle.descriptor ? remoteHandle.descriptor.length : null
              }
            : null
        };
        disk.write(key, name, image.buffer, meta);
        const vKey = variantKey(key, name);
        memory.set(vKey, image.buffer, {
          ext: image.ext,
          contentType: image.contentType,
          width: image.width,
          height: image.height,
          aspectRatio: result.aspectRatio,
          pageCount: result.pageCount,
          path: disk.imagePath(key, name, image.ext)
        });
        stored[name] = { ...image, path: disk.imagePath(key, name, image.ext) };
      }

      if (target.kind === 'remote') {
        const descriptor = remoteHandle && remoteHandle.descriptor;
        cloud.record(target.identity, {
          key,
          variantKeys: Object.keys(result.variants),
          etag: descriptor ? descriptor.etag : null,
          length: descriptor ? descriptor.length : null,
          revision: target.book ? target.book.offline_validator : null,
          url: target.url,
          pageCount: result.pageCount
        });
      }

      counters.renders++;
      recorder.record('render.total', Number(process.hrtime.bigint() - t0) / 1e6);
      recorder.record('render.open', result.timings.open);
      recorder.record('render.draw', result.timings.render);
      recorder.record('render.encode', result.timings.encode);

      if (target.book && store) {
        try {
          const patch = {};
          if (!target.book.cover_path && stored.grid) patch.coverPath = stored.grid.path;
          if (!target.book.page_count && result.pageCount) patch.pageCount = result.pageCount;
          if (Object.keys(patch).length) store.updateBook(target.book.id, patch);
        } catch (_) {}
      }

      return { result, stored };
    } finally {
      if (remoteHandle && remoteHandle.owned && remoteHandle.doc && typeof remoteHandle.doc.close === 'function') {
        try {
          remoteHandle.doc.close();
        } catch (_) {}
      }
    }
  }

  function failureFor(err, meta = {}) {
    counters.renderFailures++;
    const code = err && err.code ? err.code : 'render';
    const message = err && err.message ? err.message : 'A preview could not be made for this file';
    emit({ type: 'failed', code, message, ...meta });
    return {
      ok: false,
      code,
      message,
      placeholder: true,
      key: meta.key || null,
      variant: meta.variant || null,
      bookId: meta.bookId != null ? meta.bookId : null
    };
  }

  /**
   * Get one thumbnail. The returned promise resolves — never rejects — with
   * either an image or a classified failure, because a thumbnail is decoration
   * and must not take a view down with it.
   */
  async function request(item, options = {}) {
    const started = process.hrtime.bigint();
    const variant = VARIANTS[item.variant] ? item.variant : 'grid';
    const tier = Number.isFinite(options.tier) ? options.tier : (Number.isFinite(options.priority) ? options.priority : TIERS.VISIBLE);
    const group = options.group || null;
    const elapsed = () => Number(process.hrtime.bigint() - started) / 1e6;

    counters.requests++;
    const target = describeTarget(item);
    if (target.error) {
      return { ...target.error, ok: false, placeholder: true, bookId: item.bookId || null, variant };
    }

    // A cloud source with an ETag on the book row is already versioned; without
    // one, the cache decides via its own TTL whether a re-render is due.
    let key = docKey(target.identity, target.version);

    if (target.kind === 'remote') {
      const lookup = cloud.lookup(target.identity, {
        etag: target.book ? target.book.remote_etag : null,
        revision: target.book ? target.book.offline_validator : null
      });
      if (lookup.state === 'fresh' && lookup.key) {
        key = lookup.key;
        const cached = readCached(key, variant, target);
        if (cached) {
          counters.cloudHits++;
          recorder.record('total.cloud-cache', elapsed());
          recordMetric(metrics, cached.source === 'memory' ? 'thumb:memory-hit' : 'thumb:disk-hit', elapsed());
          return { ...cached, ok: true, url: urlFor(key, variant), bookId: item.bookId || null, ms: elapsed() };
        }
      }
      if (lookup.state === 'stale' && lookup.key) {
        memory.deletePrefix(lookup.key);
      }
    }

    rememberKey(item.bookId, key);

    const cached = readCached(key, variant, target);
    if (cached) {
      recorder.record(cached.source === 'memory' ? 'total.memory' : 'total.disk', elapsed());
      recordMetric(metrics, cached.source === 'memory' ? 'thumb:memory-hit' : 'thumb:disk-hit', elapsed());
      return { ...cached, ok: true, url: urlFor(key, variant), bookId: item.bookId || null, ms: elapsed() };
    }

    // Miss: render. Every request for the same document and revision joins the
    // same job, and a job always produces the whole family of variants so a
    // later grid/list switch costs nothing.
    const variants = Array.from(new Set([variant, 'grid', 'list'])).filter((v) => VARIANTS[v]);

    if (target.kind === 'remote') {
      const backoff = cloudFailures.get(target.identity);
      if (backoff && backoff.until > now()) {
        counters.cloudBackoffs++;
        return {
          ok: false,
          code: 'deferred',
          message: 'The cloud copy is unavailable right now; a placeholder is shown until it recovers',
          placeholder: true,
          bookId: item.bookId || null,
          variant
        };
      }
      if (streaming.active) {
        streaming.deferred++;
        counters.cloudSkips++;
        return {
          ok: false,
          code: 'deferred',
          message: 'Cloud preview is paused while a book is open',
          placeholder: true,
          bookId: item.bookId || null,
          variant
        };
      }
      if (cloudRenderBudget.used >= cloudRenderBudget.max && tier > TIERS.NEAR_VIEWPORT) {
        counters.cloudSkips++;
        return {
          ok: false,
          code: 'deferred',
          message: 'Cloud preview will be fetched when the document is opened',
          placeholder: true,
          bookId: item.bookId || null,
          variant
        };
      }
    }

    try {
      const value = await scheduler.submit({
        key: `render:${key}`,
        tier,
        group,
        remote: target.kind === 'remote',
        task: async () => {
          if (target.kind === 'remote') cloudRenderBudget.used++;
          return renderAndStore(target, key, variants);
        }
      });

      const image = value.stored[variant] || value.stored[widestVariant(variants)] || Object.values(value.stored)[0];
      if (!image) throw new Error('No image produced');
      const out = {
        ok: true,
        key,
        variant,
        buffer: image.buffer,
        buf: image.buffer,
        ext: image.ext,
        contentType: image.contentType,
        width: image.width,
        height: image.height,
        aspectRatio: value.result.aspectRatio,
        pageCount: value.result.pageCount,
        url: urlFor(key, variant),
        path: image.path,
        source: 'render',
        bookId: item.bookId != null ? item.bookId : null,
        ms: elapsed()
      };
      recorder.record('total.render', out.ms);
      recordMetric(metrics, 'thumb:render', out.ms);
      if (target.kind === 'remote') cloudFailures.delete(target.identity);
      emit({ type: 'ready', key, variant, bookId: out.bookId, source: 'render', ms: out.ms });
      return out;
    } catch (err) {
      if (err instanceof CancelledError || (err && (err.code === 'cancelled' || err.code === 'ABORT_ERR'))) {
        return {
          ok: false,
          code: 'cancelled',
          message: 'No longer needed',
          placeholder: true,
          bookId: item.bookId || null,
          variant
        };
      }
      if (target.kind === 'remote') {
        const code = err && err.code ? err.code : 'cloud';
        if (code !== 'missing' && code !== 'encrypted') {
          cloudFailures.set(target.identity, { until: now() + cloudBackoffMs, code });
        }
      }
      return failureFor(err, { key, variant, bookId: item.bookId });
    }
  }

  /**
   * Answer a card without queuing anything.
   *
   * This is what makes a view instant: the library payload can carry a URL for
   * every document whose preview is already on disk, so the renderer paints in
   * the same frame as the card instead of waiting for a request/response. It
   * only asks whether the bytes exist — it never reads them, renders, or
   * touches the network.
   *
   * When the exact size is missing but a smaller one exists, the smaller one is
   * returned with `fallback: true`. A slightly soft cover now beats a blank
   * plate for 15 ms, and the renderer still upgrades it to the right size.
   */
  function peek(item, opts = {}) {
    const target = describeTarget(item);
    if (target.error) return null;
    // The size may be on the item (a decorated library row) or in the options.
    const wanted = opts.variant || (item && item.variant) || 'grid';
    const name = VARIANTS[wanted] ? wanted : 'grid';

    if (target.kind === 'remote') {
      const lookup = cloud.lookup(target.identity, {
        etag: target.book ? target.book.remote_etag : null,
        revision: target.book ? target.book.offline_validator : null
      });
      if (lookup.state !== 'fresh' || !lookup.key) return null;
      const hit = peekVariant(lookup.key, name, target);
      return hit ? { ...hit, bookId: item.bookId != null ? item.bookId : null } : null;
    }

    const key = docKey(target.identity, target.version);
    const hit = peekVariant(key, name, target);
    return hit ? { ...hit, bookId: item.bookId != null ? item.bookId : null } : null;
  }

  function peekVariant(key, variant, target) {
    const disk = diskFor(target);
    // The requested size first, then the rest from widest to narrowest: a
    // stand-in should be as close to the asked-for size as the cache allows,
    // and slightly downscaled reads better than badly upscaled.
    const order = [variant].concat(
      Object.keys(VARIANTS)
        .filter((v) => v !== variant)
        .sort((a, b) => VARIANTS[b].width - VARIANTS[a].width)
    );
    for (const name of order) {
      if (name !== variant && !VARIANTS[name]) continue;
      if (!disk.has(key, name)) continue;
      const meta = disk.readMeta(key) || {};
      const sizes = meta.variants && meta.variants[name] ? meta.variants[name] : {};
      return {
        ok: true,
        key,
        variant: name,
        width: sizes.width || VARIANTS[name].width,
        height: sizes.height || null,
        aspectRatio: meta.aspectRatio || null,
        pageCount: meta.pageCount || null,
        source: target.kind === 'remote' ? 'cloud' : 'disk',
        fallback: name !== variant,
        url: urlFor(key, name)
      };
    }
    return null;
  }

  /**
   * Batch form of `peek`, used to decorate a library page in one call.
   * Returns a Map keyed by the caller's index so gaps stay cheap.
   */
  function peekMany(items, { variant = 'grid' } = {}) {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      let hit = null;
      try {
        hit = peek(items[i], { variant: items[i] && items[i].variant ? items[i].variant : variant });
      } catch (_) {
        hit = null;
      }
      out.push(hit);
    }
    return out;
  }

  /**
   * Batch entry point used by the renderer. Items are submitted in the order
   * given (already sorted by priority in the UI); a failure in one is that
   * item's failure, never the batch's.
   */
  async function requestMany(items, options = {}) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const group = options.group || null;
    const onResult = typeof options.onResult === 'function' ? options.onResult : null;
    return Promise.all(items.map((item, index) => request(item, {
      group,
      tier: Number.isFinite(item.tier) ? item.tier : (Number.isFinite(item.priority) ? item.priority : (options.tier != null ? options.tier : TIERS.VISIBLE))
    }).then((result) => {
      // Delivery is per item: the caller hears about each thumbnail the moment
      // it is ready, so one slow cloud document cannot delay the whole view.
      if (onResult) {
        try {
          onResult(result, index);
        } catch (_) {}
      }
      return result;
    })));
  }

  /** Serve bytes for the custom protocol. Memory first, then disk. */
  /**
   * Serve a cover written by the pre-engine cache.
   *
   * Older versions stored a page-1 image beside the book (`cover_path`). Those
   * files are still valid previews, and for a cloud document whose live fetch
   * times out they are the difference between a cover and an empty plate. They
   * are served, never written, and are always a stand-in: the engine still
   * renders the real size in the background.
   */
  function serveLegacy(bookId) {
    if (!store || bookId == null || typeof store.getBook !== 'function') return null;
    let book = null;
    try {
      book = store.getBook(bookId);
    } catch (_) {
      return null;
    }
    const file = book && book.cover_path;
    if (!file) return null;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size < 64 || stat.size > 8 * 1024 * 1024) return null;
      const buffer = fs.readFileSync(file);
      const head = buffer.subarray(0, 12);
      let contentType = null;
      if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) contentType = 'image/png';
      else if (head[0] === 0xff && head[1] === 0xd8) contentType = 'image/jpeg';
      else if (head.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') contentType = 'image/webp';
      if (!contentType) return null;
      return { buffer, contentType, source: 'legacy' };
    } catch (_) {
      return null;
    }
  }

  function serve(key, variant) {
    const name = VARIANTS[variant] ? variant : 'grid';
    const hot = memory.get(variantKey(key, name));
    if (hot) {
      return {
        buffer: hot.buffer,
        contentType: hot.meta.contentType || 'image/jpeg',
        source: 'memory'
      };
    }
    for (const disk of [localDisk, cloudDisk]) {
      const found = disk.read(key, name);
      if (found) {
        memory.set(variantKey(key, name), found.buffer, {
          ext: found.ext,
          contentType: found.contentType,
          width: found.meta.variant.width,
          height: found.meta.variant.height,
          aspectRatio: found.meta.aspectRatio,
          pageCount: found.meta.pageCount,
          path: disk.imagePath(key, name, found.ext)
        });
        return { buffer: found.buffer, contentType: found.contentType, source: 'disk' };
      }
    }
    return null;
  }

  /** Drop every cached revision of one book or one path. */
  function invalidate(target) {
    counters.invalidations++;
    const keys = new Set();
    if (typeof target === 'number' || (typeof target === 'string' && /^\d+$/.test(target))) {
      const id = Number(target);
      const set = trackedKeys.get(id);
      if (set) for (const key of set) keys.add(key);
      trackedKeys.delete(id);
      if (store) {
        const book = store.getBook(id);
        if (book && book.path) {
          const stat = usableFile(book.path);
          if (stat) keys.add(docKey(localIdentity(book.path), fileVersion(stat)));
        }
      }
    } else if (typeof target === 'string') {
      if (target.startsWith(PROTOCOL_SCHEME) || /^[0-9a-f]{20}$/.test(target)) {
        keys.add(target.replace(`${PROTOCOL_SCHEME}://thumb/`, '').split('/')[0]);
      } else {
        const stat = usableFile(target);
        keys.add(docKey(localIdentity(target), stat ? fileVersion(stat) : 'nostat'));
        const resolved = path.resolve(target);
        for (const [id, set] of trackedKeys) {
          if (store) {
            const book = store.getBook(id);
            if (book && book.path && path.resolve(book.path) === resolved) for (const key of set) keys.add(key);
          }
        }
      }
    }

    let removed = 0;
    for (const key of keys) {
      if (!key) continue;
      memory.deletePrefix(key);
      localDisk.removeKey(key);
      cloudDisk.removeKey(key);
      cloud.forgetKey(key);
      removed++;
    }

    // The pre-engine cache wrote `<id>.cover.png` beside the book. Leaving it
    // behind would let a stale image outlive its invalidation.
    const id = typeof target === 'number' || /^\d+$/.test(String(target)) ? Number(target) : null;
    if (id != null && store) {
      const book = store.getBook(id);
      if (book && book.cover_path && fs.existsSync(book.cover_path)) {
        try {
          fs.unlinkSync(book.cover_path);
        } catch (_) {}
        try {
          store.updateBook(id, { coverPath: null });
        } catch (_) {}
      }
    }
    return { invalidated: removed };
  }

  /**
   * Background sweep: make sure every book in the library has a thumbnail,
   * at the lowest priority and only when the queue is quiet.
   *
   * Cloud books are skipped by default. Fetching 400 remote PDFs because the
   * app started is exactly the behaviour this engine exists to remove.
   */
  async function warmup({ limit = Infinity, includeRemote = false, onReady = null, pauseMs = 35, signal = null } = {}) {
    if (!store) return { visited: 0, rendered: 0, skipped: 0 };
    const books = store.listAll ? store.listAll({}) : store.listBooks({});
    let visited = 0;
    let rendered = 0;
    let skipped = 0;

    for (const book of books) {
      if (visited >= limit) break;
      if (signal && signal.cancelled) break;
      visited++;
      const target = describeTarget({ bookId: book.id });
      if (target.error) {
        skipped++;
        continue;
      }
      if (target.kind === 'remote' && !includeRemote) {
        skipped++;
        continue;
      }
      const key = docKey(target.identity, target.version);
      if (hasAllVariants(key, DEFAULT_VARIANTS, target)) {
        skipped++;
        continue;
      }
      if (schedulerQueueDepth(scheduler) > 8) {
        // Let the user's own requests go first, always.
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      try {
        const res = await request({ bookId: book.id, variant: 'grid' }, { tier: TIERS.LIBRARY, group: 'warmup' });
        if (res && res.ok) {
          rendered++;
          counters.warmupRenders++;
          if (onReady) onReady(book.id, res);
        } else {
          skipped++;
        }
      } catch (_) {
        skipped++;
      }
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    return { visited, rendered, skipped };
  }

  function stats() {
    return {
      counters: {
        ...counters,
        cloudBudgetUsed: cloudRenderBudget.used,
        cloudBudgetMax: cloudRenderBudget.max,
        cloudDeferredWhileStreaming: streaming.deferred
      },
      memory: memory.stats(),
      disk: localDisk.stats(),
      cloudDisk: cloudDisk.stats(),
      cloud: cloud.stats(),
      cloudFailures: cloudFailures.size,
      scheduler: scheduler.stats(),
      latency: recorder.summaryAll()
    };
  }

  function prune() {
    const local = localDisk.prune();
    const remote = cloudDisk.prune();
    return { local, cloud: remote };
  }

  function close() {
    scheduler.cancelAll();
    cloud.flush();
    memory.clear();
  }

  return {
    on,
    peek,
    /** Cloud previews stand down while the reader holds the network. */
    setStreamingActive: (active) => {
      streaming.active = !!active;
      if (!active) streaming.deferred = 0;
    },
    isStreamingActive: () => streaming.active,
    peekMany,
    serveLegacy,
    request,
    requestMany,
    serve,
    urlFor,
    invalidate,
    warmup,
    stats,
    prune,
    close,
    scheduler,
    cancelGroup: (group, reason) => scheduler.cancelGroup(group, reason),
    cancel: (key) => scheduler.cancel(key),
    caches: { memory, localDisk, cloudDisk, cloud },
    protocolScheme: PROTOCOL_SCHEME,
    describeTarget
  };
}

function recordMetric(metrics, name, ms) {
  if (!metrics || typeof metrics.record !== 'function') return;
  try {
    metrics.record(name, ms);
  } catch (_) {}
}

function schedulerQueueDepth(scheduler) {
  if (!scheduler) return 0;
  if (typeof scheduler.queueDepth === 'number') return scheduler.queueDepth;
  const stats = scheduler.stats ? scheduler.stats() : null;
  return stats && typeof stats.queued === 'number' ? stats.queued : 0;
}

module.exports = {
  createThumbnailEngine,
  PROTOCOL_SCHEME,
  DEFAULT_VARIANTS,
  TIERS,
  PRIORITIES: TIERS,
  VARIANTS,
  VARIANT_ORDER
};
