/**
 * PDF transports and pdf.js plumbing for thumbnail rendering.
 *
 * The point of these transports is that rendering page 1 of a 400 MB book must
 * not read 400 MB. pdf.js asks for byte ranges; a local file answers from a
 * file descriptor and a cloud document answers from its own range fetcher, so
 * only the xref, the page tree and the first page's content stream are ever
 * touched.
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * The DOM globals pdf.js reads off `globalThis` while it draws.
 *
 * A tiling pattern is the one that matters here: `TilingPattern.getPattern()`
 * builds a `DOMMatrix` to place the tile, and a shading clipped to a bounding
 * box builds a `Path2D` to clip with. Both throw when the global is missing, and
 * the page is then reported as unrenderable — no cover, just a placeholder.
 *
 * pdf.js does install these itself, but only from inside its own Node canvas
 * factory, the module it evaluates when no `canvasFactory` is passed. We always
 * pass ours (see `createCanvasFactory` below), so that module never loads and
 * the globals never appear. Installing them here, from the same canvas build the
 * page is drawn into, is the same rule that makes raster XObjects work: one
 * canvas module on both sides of the call.
 *
 * Tiling patterns are not exotic: a watermark, a dotted rule, a boxed answer
 * table, or a scanned exam paper's repeated header all compile to one. Without
 * this, whole shelves of documents (exam papers especially) had no thumbnail.
 */
const RENDER_GLOBALS = ['DOMMatrix', 'DOMPoint', 'ImageData', 'CanvasRenderingContext2D'];

function installRenderGlobals(canvasModule = null) {
  let canvas = canvasModule;
  if (!canvas) {
    try {
      canvas = require('canvas');
    } catch (_) {
      return { dom: false, path: false, canvas: false };
    }
  }
  for (const name of RENDER_GLOBALS) {
    if (typeof globalThis[name] === 'undefined' && canvas[name]) {
      globalThis[name] = canvas[name];
    }
  }
  let pathReady = typeof globalThis.Path2D !== 'undefined';
  if (!pathReady) {
    try {
      const { polyfillPath2D } = require('path2d-polyfill');
      polyfillPath2D(globalThis);
      pathReady = typeof globalThis.Path2D !== 'undefined';
    } catch (_) {
      pathReady = false;
    }
  }
  return {
    canvas: true,
    dom: typeof globalThis.DOMMatrix !== 'undefined',
    path: pathReady
  };
}

installRenderGlobals();

const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const CMAP_DIR = path.join(pdfjsDir, 'cmaps') + path.sep;
const STANDARD_FONTS_DIR = path.join(pdfjsDir, 'standard_fonts') + path.sep;

function loadCanvas() {
  try {
    return require('canvas');
  } catch (_) {
    return null;
  }
}

/**
 * A pdf.js canvas factory that hands pdf.js canvases from *our* canvas module.
 *
 * pdf.js ships its own nested copy of node-canvas. Without this factory, image
 * XObjects are decoded into that copy and then drawn into a context backed by
 * ours, which node-canvas rejects ("Image or Canvas expected"). Every PDF whose
 * first page contains a raster image — scans, slides, exported reports — fails
 * to render for that reason alone. Passing the factory makes both sides agree.
 */
function createCanvasFactory() {
  const canvas = loadCanvas();
  if (!canvas) return null;
  return {
    create(width, height) {
      if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
      const c = canvas.createCanvas(Math.ceil(width), Math.ceil(height));
      return { canvas: c, context: c.getContext('2d') };
    },
    reset(entry, width, height) {
      if (!entry || !entry.canvas) throw new Error('Canvas is not specified');
      entry.canvas.width = Math.ceil(width);
      entry.canvas.height = Math.ceil(height);
    },
    destroy(entry) {
      if (!entry || !entry.canvas) return;
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
  };
}

/** Local file, read by byte range through one file descriptor. */
class LocalFileRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  constructor(filePath, length) {
    super(length, null, false, path.basename(filePath));
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, 'r');
    this.closed = false;
    this.bytesRead = 0;
  }

  requestDataRange(begin, end) {
    setImmediate(() => {
      if (this.closed || this.fd === null) return;
      try {
        const len = Math.max(0, end - begin);
        const buf = Buffer.alloc(len);
        const bytesRead = fs.readSync(this.fd, buf, 0, len, begin);
        this.bytesRead += bytesRead;
        this.onDataRange(begin, new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
      } catch (_) {
        this.onDataRange(begin, new Uint8Array(0));
      }
    });
  }

  close() {
    this.closed = true;
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch (_) {}
      this.fd = null;
    }
  }
}

/** Cloud document, read through the streaming pipeline's own byte fetcher. */
class RemoteRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  constructor(remoteDoc, length, fileName) {
    super(length, null, false, fileName || 'cloud.pdf');
    this.remoteDoc = remoteDoc;
    this.closed = false;
    this.bytesRead = 0;
  }

  requestDataRange(begin, end) {
    setImmediate(async () => {
      if (this.closed || this.remoteDoc.closed) return;
      try {
        let chunk;
        if (typeof this.remoteDoc.getBytes === 'function') {
          chunk = await this.remoteDoc.getBytes(begin, end);
        } else if (typeof this.remoteDoc.readRange === 'function') {
          chunk = await this.remoteDoc.readRange(begin, end);
        } else {
          chunk = new Uint8Array(0);
        }
        this.bytesRead += chunk.length || 0;
        this.onDataRange(begin, chunk);
      } catch (_) {
        this.onDataRange(begin, new Uint8Array(0));
      }
    });
  }

  close() {
    this.closed = true;
  }
}

/**
 * pdf.js loading parameters tuned for thumbnails.
 *
 * `disableFontFace` and `useSystemFonts:false` matter more than they look: a
 * thumbnail needs glyph outlines, not installed fonts, and skipping font
 * matching took document open from ~63 ms to ~5 ms on a text-heavy page in the
 * benchmark corpus. Annotations are skipped for the same reason — a link border
 * is invisible at 320 px.
 */
function documentParameters({ canvasFactory } = {}) {
  const params = {
    cMapUrl: CMAP_DIR,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONTS_DIR,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0
  };
  const factory = canvasFactory || createCanvasFactory();
  if (factory) params.canvasFactory = factory;
  return params;
}

/** Turn a thrown pdf.js / fs / fetch error into something the UI can act on. */
function classifyError(err, { remote = false, timeoutMs = 0 } = {}) {
  const message = err && err.message ? err.message : String(err || 'unknown error');
  const name = err && err.name ? err.name : '';
  const code = err && err.code ? err.code : '';

  if (timeoutMs && /timed out after/.test(message)) {
    return { code: 'timeout', message: `Rendering took longer than ${Math.round(timeoutMs / 1000)}s`, detail: message };
  }
  if (name === 'PasswordException' || /password/i.test(message)) {
    return { code: 'encrypted', message: 'This PDF is password protected', detail: message };
  }
  if (name === 'InvalidPDFException' || /Invalid PDF structure|InvalidPDF/i.test(message)) {
    return { code: 'corrupt', message: 'This PDF is damaged and cannot be read', detail: message };
  }
  if (name === 'MissingPDFException' || code === 'ENOENT' || /ENOENT|does not exist|cannot find the (file|document)/i.test(message)) {
    return { code: 'missing', message: 'The file is no longer where Flipbook expects it', detail: message };
  }
  if (code === 'EACCES' || code === 'EPERM' || /permission denied/i.test(message)) {
    return { code: 'denied', message: 'Flipbook is not allowed to read this file', detail: message };
  }
  if (!remote && /Image or Canvas expected/i.test(message)) {
    return { code: 'render', message: 'This page could not be drawn', detail: message };
  }
  if (remote && (/fetch failed|ENOTFOUND|ETIMEDOUT|ECONNRESET|network|HTTP \d+/i.test(message))) {
    return { code: 'network', message: 'The cloud copy could not be reached', detail: message };
  }
  if (/Invalid canvas size/i.test(message)) {
    return { code: 'geometry', message: 'This PDF reports an unusable page size', detail: message };
  }
  return { code: remote ? 'cloud' : 'render', message: 'A preview could not be made for this file', detail: message };
}

module.exports = {
  pdfjsLib,
  CMAP_DIR,
  STANDARD_FONTS_DIR,
  loadCanvas,
  installRenderGlobals,
  createCanvasFactory,
  documentParameters,
  classifyError,
  LocalFileRangeTransport,
  RemoteRangeTransport
};
