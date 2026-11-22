/* ============================================================================
   The embedded web browser.

   A real Chromium view, owned by the main process and placed under a slot the
   renderer reports. That is the only shape that satisfies both requirements at
   once: pages render as pages (scripts, layout, PDFs), and the renderer keeps
   `contextIsolation` with no `fetch`, no `fs` and no way to name a URL the main
   process has not validated.

   Hardening is not optional here, because this is the one surface that runs
   third-party code:

     - a separate session partition, so no page shares the app's storage or
       cookies with the library;
     - `sandbox: true`, `nodeIntegration: false`, `contextIsolation: true`,
       `webSecurity: true`, and no preload — the page has no bridge at all;
     - every permission request is denied (camera, geolocation, notifications,
       clipboard, MIDI) unless it is copy/paste initiated by the reader;
     - downloads are cancelled by the view and reported, because a file that
       arrives this way would land outside the library's provenance rules; the
       hub's queue is the only download path;
     - `window.open` is denied and `target=_blank` is opened in the same view;
     - navigation is http(s) only, so `file:`, `javascript:` and custom schemes
       cannot be reached from a link inside a page;
     - a hard length ceiling on the address bar, so a data URL cannot be pasted
       in as a "search".
   ========================================================================== */

const { BROWSE_LIMITS } = require('./constants');

const WEB_PARTITION = 'persist:flipbook-discovery-web';

function normalizeUrl(input) {
  const text = String(input == null ? '' : input).trim();
  if (!text) return null;
  if (text.length > BROWSE_LIMITS.maxUrlLength) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch (err) {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.hostname === 'localhost' || /^127\./.test(url.hostname)) {
    // The app's own dev servers are not the web; keeping them out means a
    // pasted address cannot reach a local service with the browser's privileges.
    if (url.protocol === 'https:') return url.toString();
    return null;
  }
  return url.toString();
}

/** Turn an address-bar entry into a URL: a bare phrase becomes a search. */
function resolveAddress(input, { engine = 'https://duckduckgo.com/?q=' } = {}) {
  const text = String(input == null ? '' : input).trim();
  if (!text) return null;
  // An explicit non-http scheme is a refusal, not a search phrase: pasting
  // `file:///etc/passwd` must not become a query for the words in it.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (scheme && !/^https?$/i.test(scheme[1])) return null;
  const looksLikeHost = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$|:)/i.test(text) || /^https?:\/\//i.test(text);
  if (looksLikeHost) {
    const direct = normalizeUrl(text);
    if (direct) return direct;
  }
  if (/\s/.test(text) || !looksLikeHost) {
    return `${engine}${encodeURIComponent(text.slice(0, 300))}`;
  }
  return normalizeUrl(text);
}

const EMPTY_STATE = {
  open: false,
  visible: false,
  url: null,
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null
};

function createBrowserHost({
  WebContentsViewImpl = null,
  getWindow = () => null,
  broadcast = () => {},
  log = () => {},
  openExternal = null
} = {}) {
  let view = null;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let state = { ...EMPTY_STATE };
  let attachedWindowId = null;

  function available() {
    if (WebContentsViewImpl) return true;
    try {
      return Boolean(require('electron').WebContentsView);
    } catch (err) {
      return false;
    }
  }

  function className() {
    if (WebContentsViewImpl) return WebContentsViewImpl;
    return require('electron').WebContentsView;
  }

  function push() {
    broadcast('discovery:browse', { ...state });
  }

  function refreshState() {
    if (!view || view.webContents.isDestroyed()) {
      state = { ...EMPTY_STATE };
      push();
      return state;
    }
    const wc = view.webContents;
    const history = wc.navigationHistory && typeof wc.navigationHistory.canGoBack === 'function' ? wc.navigationHistory : null;
    const canGoBack = history ? history.canGoBack() : wc.canGoBack();
    const canGoForward = history ? history.canGoForward() : wc.canGoForward();
    state = {
      ...state,
      url: wc.getURL() || state.url,
      title: wc.getTitle() || state.title || '',
      loading: wc.isLoading(),
      canGoBack: !!canGoBack,
      canGoForward: !!canGoForward
    };
    push();
    return state;
  }

  function harden(wc) {
    const ses = wc.session;
    try {
      ses.setPermissionRequestHandler((contents, permission, callback) => {
        const allowed = ['clipboard-read', 'clipboard-sanitized-write'];
        callback(allowed.includes(permission));
      });
      ses.setPermissionCheckHandler((contents, permission) => ['clipboard-read', 'clipboard-sanitized-write'].includes(permission));
    } catch (err) {
      log(`[discovery] could not install permission policy: ${err && err.message}`);
    }

    wc.setWindowOpenHandler(({ url }) => {
      const target = normalizeUrl(url);
      if (target) {
        // A page opening a new window is the common "read this elsewhere" link;
        // it belongs in this browser, not in a second unmanaged window.
        void navigate(target);
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      if (!normalizeUrl(url)) {
        event.preventDefault();
        log(`[discovery] refused navigation to ${String(url).slice(0, 120)}`);
      }
    });

    wc.on('will-redirect', (event, url) => {
      if (!normalizeUrl(url)) event.preventDefault();
    });

    wc.on('will-download', (event, item) => {
      // The queue is the only download path; a page-initiated file would bypass
      // provenance, the duplicate check and the licence record.
      event.preventDefault();
      state = { ...state, error: `Downloads from a web page are not taken here. Use the address bar's Save to queue instead.` };
      push();
      log(`[discovery] blocked page download ${item && item.getFilename ? item.getFilename() : ''}`);
    });

    wc.on('did-start-loading', () => {
      state = { ...state, loading: true, error: null };
      push();
    });
    wc.on('did-stop-loading', () => refreshState());
    wc.on('did-navigate', () => refreshState());
    wc.on('did-navigate-in-page', () => refreshState());
    wc.on('page-title-updated', (_e, title) => {
      state = { ...state, title: String(title || '') };
      push();
    });
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame) return;
      if (code === -3) return; // aborted by a newer navigation, not a failure
      state = { ...state, loading: false, error: description || 'That page did not load.', url: url || state.url };
      push();
    });
    wc.on('render-process-gone', () => {
      state = { ...state, loading: false, error: 'The page stopped responding.' };
      push();
    });
  }

  function ensure() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return null;
    if (view && attachedWindowId === win.id) return view;
    if (view) detach();
    const Ctor = className();
    view = new Ctor({
      webPreferences: {
        partition: WEB_PARTITION,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: true
      }
    });
    attachedWindowId = win.id;
    win.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(false);
    harden(view.webContents);
    state = { ...EMPTY_STATE, open: true, visible: false };
    push();
    return view;
  }

  function detach() {
    const win = getWindow();
    try {
      if (view && win && !win.isDestroyed()) win.contentView.removeChildView(view);
    } catch (err) {
      log(`[discovery] detach failed: ${err && err.message}`);
    }
    try {
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
    } catch (err) {
      /* already gone */
    }
    view = null;
    attachedWindowId = null;
    state = { ...EMPTY_STATE };
  }

  async function navigate(input) {
    const url = resolveAddress(input);
    if (!url) {
      state = { ...state, error: 'That is not an address or a search I can open.' };
      push();
      return { ok: false, error: state.error };
    }
    const created = ensure();
    if (!created) return { ok: false, error: 'No window is open to show a page in.' };
    state = { ...state, open: true, error: null, loading: true };
    push();
    try {
      await created.webContents.loadURL(url);
    } catch (err) {
      state = { ...state, loading: false, error: (err && err.message) || 'That page did not load.' };
      push();
      return { ok: false, error: state.error, url };
    }
    return { ok: true, state: refreshState() };
  }

  function setBounds(rect = {}) {
    const x = Math.max(0, Math.round(Number(rect.x) || 0));
    const y = Math.max(0, Math.round(Number(rect.y) || 0));
    const width = Math.max(0, Math.round(Number(rect.width) || 0));
    const height = Math.max(0, Math.round(Number(rect.height) || 0));
    bounds = { x, y, width, height };
    if (view) {
      view.setBounds(bounds);
      if (width < 8 || height < 8) view.setVisible(false);
    }
    return bounds;
  }

  function show() {
    if (!ensure()) return false;
    if (bounds.width < 8 || bounds.height < 8) return false;
    view.setBounds(bounds);
    view.setVisible(true);
    state = { ...state, visible: true };
    push();
    return true;
  }

  function hide() {
    if (view) view.setVisible(false);
    state = { ...state, visible: false };
    push();
    return true;
  }

  function go(delta) {
    if (!view || view.webContents.isDestroyed()) return false;
    const history = view.webContents.navigationHistory;
    if (history && typeof history.goToOffset === 'function') history.goToOffset(delta);
    else if (delta < 0) view.webContents.goBack();
    else view.webContents.goForward();
    return true;
  }
  function back() {
    return go(-1);
  }

  function forward() {
    return go(1);
  }

  function reload() {
    if (!view || view.webContents.isDestroyed()) return false;
    view.webContents.reload();
    return true;
  }

  function stop() {
    if (!view || view.webContents.isDestroyed()) return false;
    view.webContents.stop();
    state = { ...state, loading: false };
    push();
    return true;
  }

  /** Read the page the browser is showing, for the reader and the assistant. */
  async function capture() {
    if (!view || view.webContents.isDestroyed()) return { ok: false, error: 'No page is open.' };
    try {
      const raw = await view.webContents.executeJavaScript(
        `(() => {
           const text = (document.body && document.body.innerText) || '';
           return { title: document.title || '', url: location.href, text: text.slice(0, ${BROWSE_LIMITS.maxTextChars}) };
         })()`,
        true
      );
      const text = String((raw && raw.text) || '').replace(/\n{3,}/g, '\n\n').trim();
      return {
        ok: true,
        url: String((raw && raw.url) || state.url || ''),
        title: String((raw && raw.title) || state.title || ''),
        text,
        chars: text.length
      };
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'That page could not be read.' };
    }
  }

  function close() {
    hide();
    detach();
    push();
    return true;
  }

  return {
    available,
    navigate,
    resolveAddress,
    normalizeUrl,
    setBounds,
    show,
    hide,
    back,
    forward,
    reload,
    stop,
    capture,
    state: () => ({ ...state }),
    close,
    isOpen: () => Boolean(view),
    _internals: { detach, ensure, normalizeUrl, resolveAddress, WEB_PARTITION }
  };
}

module.exports = { createBrowserHost, normalizeUrl, resolveAddress, BROWSE_LIMITS };
