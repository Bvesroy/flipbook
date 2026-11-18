/* ============================================================================
   The `annas-cover://` protocol.

   Cover images come from a third-party image host that nobody in this app
   controls. Serving them straight into the renderer would put that host on the
   renderer's network surface and would leak the reader's IP and reading
   interests to it on every card. Instead:

     - the main process fetches each cover once, validates the bytes are really
       an image, and writes it under the library's `previews/` directory;
     - the renderer asks for `annas-cover://cover/<md5>` and gets bytes from
       disk;
     - the URL carries the hash, so the bytes behind a URL never change and
       Chromium can keep the decoded bitmap.

   A missing cover is a 404 the <img> onerror already handles — never an error
   page, and never a fetch the renderer makes itself.
   ========================================================================== */

const SCHEME = 'annas-cover';

/** The URL a cover is addressed by. Kept in one place so both sides agree. */
function coverUrlFor(md5, { variant = 'preview' } = {}) {
  const hash = String(md5 || '').toLowerCase();
  const suffix = variant === 'thumb' ? '/thumb' : '';
  return `${SCHEME}://cover/${hash}${suffix}`;
}

/** Parse `annas-cover://cover/<md5>[/thumb]`. Returns null for anything else. */
function parseCoverUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:`) return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  const md5 = String(segments[0] || '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(md5)) return null;
  const variant = segments[1] === 'thumb' ? 'thumb' : 'preview';
  return { md5, variant };
}

/** Must run before `app.whenReady()`. */
function registerAnnasCoverScheme(protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') return false;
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
 * Attach the handler. Must run after `app.whenReady()`.
 * Returns a disposer, or null when the protocol is unavailable (an older
 * Electron, or a headless test process).
 */
function attachAnnasCoverProtocol(service, protocolModule) {
  const { protocol } = protocolModule || require('electron');
  if (!protocol || typeof protocol.handle !== 'function') return null;
  if (!service || typeof service.serveCover !== 'function') return null;

  protocol.handle(SCHEME, async (request) => {
    const parsed = parseCoverUrl(request.url);
    if (!parsed) return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    let found = null;
    try {
      found = await service.serveCover(parsed.md5, { variant: parsed.variant });
    } catch (_) {
      found = null;
    }
    if (!found || !found.buffer) {
      // A miss is normal: no cover, or one still being fetched.
      return new Response('not ready', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    return new Response(found.buffer, {
      status: 200,
      headers: {
        'content-type': found.contentType || 'image/jpeg',
        'content-length': String(found.buffer.length),
        // The hash is in the URL and a cover never changes under a hash.
        'cache-control': 'public, max-age=604800',
        'x-cover-source': 'disk'
      }
    });
  });

  return () => {
    try {
      protocol.unhandle(SCHEME);
    } catch (_) {}
  };
}

module.exports = { SCHEME, coverUrlFor, parseCoverUrl, registerAnnasCoverScheme, attachAnnasCoverProtocol };
