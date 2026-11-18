/**
 * First-page thumbnail rendering.
 *
 * One document open, one page render, every size the UI needs. That order is
 * the whole design: opening a PDF is the expensive part, so a grid card, a list
 * row and an inspector preview all come out of the same pass instead of three
 * separate ones.
 *
 * Sizes come from the page's own viewport, so a landscape spread, a tall
 * poster and a square booklet each keep their true shape.
 */

const fs = require('node:fs');

const {
  pdfjsLib,
  loadCanvas,
  documentParameters,
  classifyError,
  LocalFileRangeTransport,
  RemoteRangeTransport
} = require('./transport');
const { VARIANTS, variantSpec, widestVariant } = require('./keys');

const MAX_SCALE = 2.0;
const MAX_PIXELS = 1_600_000; // ~1600x1000 of drawable surface, per render
const DEFAULT_TIMEOUT_MS = 12000;

let encoderProbe = null;

/** Which image containers this canvas build can actually encode. */
function encoderSupport() {
  if (encoderProbe) return encoderProbe;
  const canvas = loadCanvas();
  if (!canvas) {
    encoderProbe = { jpeg: false, png: false };
    return encoderProbe;
  }
  const probe = canvas.createCanvas(2, 2);
  const ctx = probe.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 2, 2);
  const canEncode = (kind) => {
    try {
      const buf = probe.toBuffer(kind);
      return Buffer.isBuffer(buf) && buf.length > 0;
    } catch (_) {
      return false;
    }
  };
  encoderProbe = { jpeg: canEncode('image/jpeg'), png: canEncode('image/png') };
  return encoderProbe;
}

function encode(canvasEl, { quality = 84, prefer = 'jpeg' } = {}) {
  const support = encoderSupport();
  const jpegOpts = { quality: Math.max(0.4, Math.min(1, quality / 100)), progressive: false };
  if (prefer === 'jpeg' && support.jpeg) {
    const buf = canvasEl.toBuffer('image/jpeg', jpegOpts);
    if (buf && buf.length) return { buffer: buf, ext: 'jpg', contentType: 'image/jpeg' };
  }
  if (support.png) {
    const buf = canvasEl.toBuffer('image/png');
    if (buf && buf.length) return { buffer: buf, ext: 'png', contentType: 'image/png' };
  }
  return null;
}

/** Fit the source page into a variant box without ever upscaling past it. */
function fitBox(origWidth, origHeight, spec) {
  const aspect = origWidth / origHeight;
  let width = Math.min(spec.width, origWidth * MAX_SCALE);
  let height = width / aspect;
  if (height > spec.maxHeight) {
    height = spec.maxHeight;
    width = height * aspect;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height))
  };
}

/** Render the widest variant at a scale that keeps the whole page inside budget. */
function renderGeometry(origWidth, origHeight, widestSpec) {
  const aspect = origWidth / origHeight;
  let width = Math.min(widestSpec.width, origWidth * MAX_SCALE);
  let height = width / aspect;
  if (height > widestSpec.maxHeight) {
    height = widestSpec.maxHeight;
    width = height * aspect;
  }
  const pixels = width * height;
  if (pixels > MAX_PIXELS) {
    const shrink = Math.sqrt(MAX_PIXELS / pixels);
    width *= shrink;
    height *= shrink;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height))
  };
}

function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Build the pdf.js source descriptor for a local file, plus a closer.
 *
 * @returns {{source: object, close: () => void, kind: string}}
 */
function localSource(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    throw err;
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
  if (stat.size === 0) {
    const err = new Error('Empty PDF file');
    err.name = 'InvalidPDFException';
    throw err;
  }
  const transport = new LocalFileRangeTransport(filePath, stat.size);
  return {
    kind: 'local',
    stat,
    source: { range: transport, length: stat.size, disableRange: false, disableStream: false },
    close: () => transport.close(),
    bytesRead: () => transport.bytesRead
  };
}

/**
 * Build the pdf.js source descriptor for a cloud document.
 * Accepts an object with `getBytes(start, end)` and `length`.
 */
function remoteSource(remoteDoc, fileName = 'cloud.pdf') {
  if (!remoteDoc) throw new Error('No remote document');
  // A live streamed document carries its own length; a descriptor-only opener
  // may not, so fall back to the descriptor's size rather than handing pdf.js
  // an unknown length (which it reports as a damaged file).
  const length = remoteDoc.length != null
    ? remoteDoc.length
    : (remoteDoc.descriptor && remoteDoc.descriptor.length != null ? remoteDoc.descriptor.length : undefined);
  const transport = new RemoteRangeTransport(remoteDoc, length, fileName);
  return {
    kind: 'remote',
    source: { range: transport, length, disableRange: false, disableStream: false },
    close: () => transport.close(),
    bytesRead: () => transport.bytesRead
  };
}

/**
 * Render page 1 of a document into every requested variant.
 *
 * @param {{kind: 'local', path: string} |
 *          {kind: 'remote', doc: object, fileName?: string}} target
 * @param {object} [options]
 * @returns {Promise<{
 *   variants: Record<string, {buffer: Buffer, width: number, height: number, ext: string}>,
 *   aspectRatio: number, origWidth: number, origHeight: number, pageCount: number|null,
 *   renderedWidth: number, renderedHeight: number, timings: object
 * }>}
 */
async function renderFirstPage(target, options = {}) {
  const {
    variants = ['grid'],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxScale = MAX_SCALE,
    qualityBoost = 0
  } = options;

  const canvas = loadCanvas();
  if (!canvas) {
    const err = new Error('Canvas rendering engine is not available');
    err.code = 'no-canvas';
    throw err;
  }

  const requested = Array.from(new Set(variants.filter((v) => VARIANTS[v])));
  const effective = requested.length ? requested : ['grid'];
  const widestName = widestVariant(effective);
  const widest = variantSpec(widestName);

  const timings = { open: 0, page: 0, render: 0, encode: 0, total: 0 };
  const started = process.hrtime.bigint();
  const now = () => Number(process.hrtime.bigint() - started) / 1e6;

  let handle = null;
  let pdf = null;
  let combinedClose = null;

  try {
    if (target.kind === 'local') {
      handle = localSource(target.path);
    } else if (target.kind === 'remote') {
      handle = remoteSource(target.doc, target.fileName);
    } else if (target.kind === 'buffer') {
      handle = {
        kind: 'buffer',
        source: { data: new Uint8Array(target.data), disableRange: false, disableStream: false },
        close: () => {},
        bytesRead: () => 0
      };
    } else {
      throw new Error(`Unsupported thumbnail target: ${target.kind}`);
    }

    combinedClose = () => {
      try {
        handle.close();
      } catch (_) {}
    };

    const loadingTask = pdfjsLib.getDocument({
      ...handle.source,
      ...documentParameters()
    });

    const openT0 = now();
    pdf = await withTimeout(loadingTask.promise, timeoutMs, 'Opening the document');
    timings.open = now() - openT0;

    const pageT0 = now();
    const page = await withTimeout(pdf.getPage(1), timeoutMs, 'Reading page 1');
    timings.page = now() - pageT0;

    const base = page.getViewport({ scale: 1 });
    const origWidth = base.width > 0 ? base.width : 612;
    const origHeight = base.height > 0 ? base.height : 792;
    const aspectRatio = origWidth / origHeight;

    const geometry = renderGeometry(origWidth, origHeight, widest);

    const surface = canvas.createCanvas(geometry.width, geometry.height);
    const ctx = surface.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, geometry.width, geometry.height);

    const renderT0 = now();
    await withTimeout(
      page.render({
        canvasContext: ctx,
        viewport: page.getViewport({ scale: geometry.width / origWidth }),
        annotationMode: 0,
        background: 'rgba(255,255,255,1)'
      }).promise,
      timeoutMs,
      'Drawing page 1'
    );
    timings.render = now() - renderT0;

    const encodeT0 = now();
    const out = {};
    for (const name of effective) {
      const spec = variantSpec(name);
      const box = fitBox(origWidth, origHeight, spec);
      let sourceCanvas = surface;
      // Downscale through a scratch canvas only when the target is smaller.
      if (box.width !== geometry.width || box.height !== geometry.height) {
        const thumb = canvas.createCanvas(box.width, box.height);
        const tctx = thumb.getContext('2d');
        tctx.fillStyle = '#ffffff';
        tctx.fillRect(0, 0, box.width, box.height);
        tctx.imageSmoothingEnabled = true;
        tctx.imageSmoothingQuality = 'high';
        tctx.drawImage(surface, 0, 0, box.width, box.height);
        sourceCanvas = thumb;
      }
      const encoded = encode(sourceCanvas, { quality: spec.quality + qualityBoost });
      if (!encoded) continue;
      out[name] = {
        buffer: encoded.buffer,
        ext: encoded.ext,
        contentType: encoded.contentType,
        width: sourceCanvas.width,
        height: sourceCanvas.height
      };
      if (sourceCanvas !== surface) {
        sourceCanvas.width = 0;
        sourceCanvas.height = 0;
      }
    }
    timings.encode = now() - encodeT0;
    timings.total = now();

    if (Object.keys(out).length === 0) {
      throw new Error('No image could be encoded for this page');
    }

    const result = {
      variants: out,
      aspectRatio,
      origWidth,
      origHeight,
      pageCount: pdf.numPages || null,
      renderedWidth: geometry.width,
      renderedHeight: geometry.height,
      bytesRead: handle.bytesRead ? handle.bytesRead() : 0,
      timings
    };

    surface.width = 0;
    surface.height = 0;
    try {
      page.cleanup();
      pdf.cleanup();
    } catch (_) {}

    return result;
  } catch (err) {
    const classified = classifyError(err, {
      remote: target.kind === 'remote',
      timeoutMs: /timed out/.test(err.message || '') ? timeoutMs : 0
    });
    const wrapped = new Error(classified.message);
    wrapped.code = classified.code;
    wrapped.detail = classified.detail;
    wrapped.cause = err;
    throw wrapped;
  } finally {
    if (pdf) {
      try {
        await withTimeout(pdf.destroy(), 2000, 'Closing the document');
      } catch (_) {}
    }
    if (combinedClose) combinedClose();
  }
}

/**
 * Render a local file's first page into one legacy-shaped PNG, for callers
 * (and tests) that still expect the original single-image contract.
 */
async function renderThumbnailForLocalFile(filePath, { targetWidth = 480, maxHeight = 680 } = {}) {
  const result = await renderFirstPage({ kind: 'local', path: filePath }, {
    variants: ['large'],
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  const large = result.variants.large;
  if (!large) throw new Error('No thumbnail produced');
  return {
    pngBuf: large.buffer,
    buffer: large.buffer,
    ext: large.ext,
    width: large.width,
    height: large.height,
    aspectRatio: result.aspectRatio,
    origWidth: result.origWidth,
    origHeight: result.origHeight,
    pageCount: result.pageCount,
    targetWidth,
    maxHeight
  };
}

module.exports = {
  renderFirstPage,
  renderThumbnailForLocalFile,
  localSource,
  remoteSource,
  encoderSupport,
  fitBox,
  renderGeometry,
  withTimeout,
  MAX_SCALE,
  MAX_PIXELS,
  DEFAULT_TIMEOUT_MS
};