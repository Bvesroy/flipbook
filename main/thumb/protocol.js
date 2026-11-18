/**
 * The `flipbook-thumb://` protocol.
 *
 * Why a custom protocol instead of `file://` paths into the cache:
 *
 *   1. A stable URL per (document revision, size) is what lets Chromium keep
 *      the *decoded* bitmap in memory. Re-mounting the same URL when the user
 *      switches grid to list is then a cache lookup, not a disk read plus
 *      decode. A file path would work for that too — until the file name has to
 *      change, and then the browser re-decodes everything.
 *   2. The bytes come from the engine's L1 cache when they are hot, so a hit
 *      does not touch the filesystem at all.
 *   3. The response can say `immutable`, which is true: the URL contains the
 *      document revision, so a changed document is a different URL.
 *
 * The scheme is registered before `app.whenReady()` and handled after it. See
 * main.js for both calls.
 */

const { PROTOCOL_SCHEME } = require('./engine');

const SCHEME = PROTOCOL_SCHEME;

/** Must run before `app.whenReady()`. */
function registerThumbnailScheme(protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (typeof protocol.registerSchemesAsPrivileged !== 'function') return false;
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: false
      }
    }
  ]);
  return true;
}

/**
 * Parse `flipbook-thumb://thumb/<key>/<variant>`.
 * With `standard: true` the host is the first path segment, so `thumb` is the
 * host and the key is the first path component.
 */
function parseThumbnailUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:`) return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  const key = segments[0];
  const variant = (segments[1] || 'grid').replace(/\.(jpe?g|png|webp)$/i, '');
  if (!key || !/^[0-9a-f]{8,64}$/i.test(key)) return null;
  return { key, variant: variant || 'grid' };
}

/**
 * Parse `flipbook-thumb://legacy/<bookId>`.
 * A cover written by the pre-engine cache, served so a document whose live
 * preview is unavailable still shows something real.
 */
function parseLegacyUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:`) return null;
  if (parsed.hostname !== 'legacy' && parsed.host !== 'legacy') return null;
  const id = parsed.pathname.split('/').filter(Boolean)[0];
  if (!id || !/^\d+$/.test(id)) return null;
  return { bookId: Number(id) };
}

/**
 * Attach the handler. Must run after `app.whenReady()`.
 * Returns a function that removes the handler, or null when the protocol is
 * unavailable (older Electron, or a headless test process).
 */
function attachThumbnailProtocol(engine, protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (!protocol || typeof protocol.handle !== 'function') return null;
  if (!engine || typeof engine.serve !== 'function') return null;

  protocol.handle(SCHEME, async (request) => {
    const legacy = parseLegacyUrl(request.url);
    if (legacy) {
      const found = typeof engine.serveLegacy === 'function' ? engine.serveLegacy(legacy.bookId) : null;
      if (!found) return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
      return new Response(found.buffer, {
        status: 200,
        headers: {
          'content-type': found.contentType || 'image/png',
          'content-length': String(found.buffer.length),
          // The file is replaced, not edited, so a short cache is the honest
          // answer: the next view should pick up a freshly rendered preview.
          'cache-control': 'public, max-age=300',
          'x-thumb-source': 'legacy'
        }
      });
    }

    const parsed = parseThumbnailUrl(request.url);
    if (!parsed) {
      return new Response('not found', { status: 404 });
    }
    const found = engine.serve(parsed.key, parsed.variant);
    if (!found) {
      // A miss is normal while a thumbnail is still being generated.
      return new Response('not ready', {
        status: 404,
        headers: { 'cache-control': 'no-store' }
      });
    }
    return new Response(found.buffer, {
      status: 200,
      headers: {
        'content-type': found.contentType || 'image/jpeg',
        'content-length': String(found.buffer.length),
        // The URL carries the document revision, so the bytes never change
        // under a given URL.
        'cache-control': 'public, max-age=31536000, immutable',
        'x-thumb-source': found.source || 'disk'
      }
    });
  });

  return () => {
    try {
      protocol.unhandle(SCHEME);
    } catch (_) {}
  };
}

module.exports = { SCHEME, registerThumbnailScheme, attachThumbnailProtocol, parseThumbnailUrl, parseLegacyUrl };
