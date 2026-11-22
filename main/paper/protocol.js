/**
 * The `flipbook-paper://` protocol.
 *
 * A texture is content-addressed: its file name is its hash, so the bytes behind
 * a URL never change. That is exactly the case where an hour-stale cache entry is
 * wrong and a year-long one is free — which is what keeps a 900-page book from
 * re-decoding the same paper 900 times.
 *
 * Three reasons it is a scheme rather than a `file://` path:
 *
 *   1. the renderer never sees a filesystem path, so no renderer string can
 *      become a file the app reads;
 *   2. the URL is `immutable`, so Chromium keeps the decoded bitmap;
 *   3. a missing file answers 404 instead of a broken-image glyph, and the panel
 *      can say "missing" instead of showing a blank card.
 *
 * The scheme is registered before `app.whenReady()` and handled after it — the
 * same split `flipbook-thumb://` uses, for the same reason: the protocol handler
 * needs the service, and the scheme must be privileged before any window loads.
 */

const SCHEME = 'flipbook-paper';
const PROTOCOL = `${SCHEME}://`;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.avif': 'image/avif'
};

function mimeFor(name) {
  const dot = String(name || '').toLowerCase().lastIndexOf('.');
  return dot === -1 ? 'application/octet-stream' : MIME_BY_EXT[String(name).toLowerCase().slice(dot)] || 'application/octet-stream';
}

/** Must run before `app.whenReady()`. */
function registerPaperScheme(protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (typeof protocol.registerSchemesAsPrivileged !== 'function') return false;
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false }
    }
  ]);
  return true;
}

/**
 * `flipbook-paper://texture/<hash16>` / `flipbook-paper://thumb/<hash16>`.
 * With `standard: true` the host is the first segment, so the variant is the
 * host and the hash is the first path component.
 */
function parsePaperUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:`) return null;
  const variant = parsed.hostname || parsed.host || '';
  if (variant !== 'texture' && variant !== 'thumb') return null;
  const hash = (parsed.pathname.split('/').filter(Boolean)[0] || '').replace(/\.(jpe?g|png|webp|gif|bmp|tiff?|avif)$/i, '');
  if (!/^[0-9a-f]{8,64}$/i.test(hash)) return null;
  return { variant, hash: hash.toLowerCase() };
}

function urlFor(texture, variant = 'texture') {
  if (!texture || !texture.sha256) return null;
  return `${PROTOCOL}${variant}/${String(texture.sha256).slice(0, 16)}`;
}

/**
 * Serve the protocol. The bytes are read from the file the row names, and the row
 * is looked up by hash: a URL cannot address a file that is not in the library.
 */
function attachPaperProtocol(service, protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (!protocol || typeof protocol.handle !== 'function') return null;
  if (!service || !service._internals) return null;
  const { repo, library } = service._internals;

  protocol.handle(SCHEME, async (request) => {
    const parsed = parsePaperUrl(request.url);
    if (!parsed) return new Response('not found', { status: 404 });
    const texture = repo.getByRef(`tex:${parsed.hash}`);
    if (!texture) {
      return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    const file = parsed.variant === 'thumb' && texture.thumbName
      ? library.fileFor(texture.id, 'thumb')
      : library.fileFor(texture.id, 'texture');
    if (!file) {
      return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    let bytes;
    try {
      bytes = require('node:fs').readFileSync(file.filePath);
    } catch (_) {
      return new Response('missing', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        'content-type': mimeFor(file.filePath),
        'content-length': String(bytes.length),
        'cache-control': 'public, max-age=31536000, immutable',
        'x-paper-variant': parsed.variant
      }
    });
  });

  return () => {
    try {
      protocol.unhandle(SCHEME);
    } catch (_) {
      /* already gone */
    }
  };
}

module.exports = {
  SCHEME,
  PROTOCOL,
  MIME_BY_EXT,
  mimeFor,
  registerPaperScheme,
  attachPaperProtocol,
  parsePaperUrl,
  urlFor
};
