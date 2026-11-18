/* ============================================================================
   PDF Finder: the JS-rendered landing page.

   A handful of publishers build the PDF link in JavaScript, so the HTML this
   app can fetch never contains it. Electron already ships a browser, and using
   it is the one thing ZotFetch's Gecko hidden browser does that this port needs
   to keep.

   The browser here is deliberately deaf and dumb:

     - an in-memory session (`finder-no-persist` without a `persist:` prefix),
       so nothing survives the run and no reader cookie is shared with it;
     - no node integration, context isolation, sandbox on;
     - every navigation that is not to the same allowlisted publisher host is
       cancelled, and every popup is denied;
     - one page load, one `outerHTML` read, then the window is destroyed.

   It does not solve a CAPTCHA, type a password, or click anything. If the page
   is a challenge it comes back as `captcha` like any other route.
   ========================================================================== */

const { extractPdfUrl, detectChallenge } = require('./html');
const { probePdf } = require('./direct');
const { hostMatches } = require('../security');

const DEFAULT_TIMEOUT_MS = 20000;

/** True when this process is Electron's main process (not a plain Node test). */
function isBrowserAvailable() {
  // `ELECTRON_RUN_AS_NODE=1` runs Electron's binary as plain Node: the version
  // field is set, `process.type` is undefined, and `require('electron')` returns
  // a path string rather than the API. Only the real main process can create a
  // BrowserWindow, and only `process.type === 'browser'` means that.
  if (!process.versions || !process.versions.electron) return false;
  if (process.type !== 'browser') return false;
  try {
    const electron = require('electron');
    return Boolean(electron && typeof electron.BrowserWindow === 'function');
  } catch {
    return false;
  }
}

/**
 * Load one page in a throwaway BrowserWindow and return its rendered HTML.
 *
 * @param {string} url
 * @param {object} options
 * @param {string[]} options.allowedHosts - host suffixes this load may touch
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ok: true, html: string, url: string} | {ok: false, reason: string}>}
 */
async function loadRenderedHtml(url, options = {}) {
  if (!isBrowserAvailable()) return { ok: false, reason: 'unsupported' };
  const { BrowserWindow, session } = require('electron');
  const allowedHosts = options.allowedHosts || [];
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;

  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (_) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!hostMatches(host, allowedHosts)) return { ok: false, reason: 'unsupported' };

  // A non-persistent partition keeps cookies, cache and storage in memory only.
  let partition = null;
  try {
    partition = session.fromPartition('finder-no-persist');
  } catch (_) {
    return { ok: false, reason: 'unsupported' };
  }

  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      session: partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      images: false,
      backgroundThrottling: false
    }
  });

  const destroy = () => {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch (_) { /* already gone */ }
  };

  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, target) => {
      try {
        const targetHost = new URL(target).hostname.toLowerCase();
        if (!hostMatches(targetHost, allowedHosts)) event.preventDefault();
      } catch (_) {
        event.preventDefault();
      }
    });

    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      const finish = (result) => {
        clearTimeout(timer);
        resolve(result);
      };
      win.webContents.once('did-finish-load', () => finish({ ok: true }));
      win.webContents.once('did-fail-load', (_event, code, description) => {
        clearTimeout(timer);
        if (code === -3) resolve({ ok: true }); // aborted subframe, page is fine
        else reject(new Error(description || `load failed (${code})`));
      });
      const onAbort = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('Cancelled'), { name: 'AbortError', cancelled: true }));
      };
      if (options.signal) {
        if (options.signal.aborted) return onAbort();
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    try {
      await win.loadURL(url);
      await loaded;
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, reason: 'cancelled' };
      return { ok: false, reason: /timeout/i.test(String(err && err.message)) ? 'timeout' : 'network' };
    }

    const finalUrl = win.webContents.getURL() || url;
    let html = '';
    try {
      html = await win.webContents.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""', true);
    } catch (_) {
      return { ok: false, reason: 'network' };
    }
    if (!html) return { ok: false, reason: 'nopdf' };
    return { ok: true, html: String(html), url: finalUrl };
  } finally {
    destroy();
  }
}

/**
 * A resolver that only runs when the static fetch produced no link. It is last
 * in the chain by construction (see resolvers/index.js).
 */
function createBrowserResolver(options = {}) {
  const allowedHosts = options.allowedHosts || [];
  const enabled = options.enabled !== false;

  return {
    id: 'browser',
    canResolve(candidate) {
      if (!enabled || !isBrowserAvailable()) return false;
      if (candidate.kind !== 'landing-page') return false;
      try {
        return hostMatches(new URL(candidate.url).hostname.toLowerCase(), allowedHosts);
      } catch (_) {
        return false;
      }
    },
    async resolve(candidate, ctx) {
      const loaded = await loadRenderedHtml(candidate.url, {
        allowedHosts,
        timeoutMs: Math.min(ctx.settings.requestTimeoutMs * 2, DEFAULT_TIMEOUT_MS),
        signal: ctx.signal
      });
      if (!loaded.ok) return { ok: false, reason: loaded.reason };

      const challenge = detectChallenge(loaded.html);
      if (challenge) return { ok: false, reason: challenge };

      const extraction = extractPdfUrl(loaded.html, loaded.url);
      if (!extraction.url) return { ok: false, reason: 'nopdf' };

      const probe = await probePdf(extraction.url, {
        http: ctx.http,
        signal: ctx.signal,
        settings: ctx.settings,
        allowPrivateHost: ctx.allowPrivateHost,
        headers: { ...(candidate.headers || {}), referer: loaded.url }
      });
      if (!probe.ok) return { ok: false, reason: probe.reason };

      return {
        ok: true,
        finalPdfUrl: probe.finalUrl,
        method: 'browser',
        contentType: probe.contentType,
        sourceId: candidate.sourceId,
        label: candidate.label,
        pageUrl: loaded.url
      };
    }
  };
}

module.exports = { createBrowserResolver, loadRenderedHtml, isBrowserAvailable, DEFAULT_TIMEOUT_MS };
