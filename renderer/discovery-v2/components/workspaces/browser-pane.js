/* ============================================================================
   Discovery v2 — Sandboxed Web Browser workspace pane.

   Embeds Flipbook's hardened Chromium WebContentsView via
   bridges.discoveryHub.browse. Tracks #fdeBrowseSlot geometry with
   ResizeObserver only while visible and connected, hides cleanly on workspace
   switch or destroy, and exposes Read Page (role="dialog"), Ask Assistant,
   and Open in System Browser tools.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createBrowserPane = api.createBrowserPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeHttpUrl(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : '';
  }

  /**
   * Create the Sandboxed Web Browser workspace pane.
   * @param {object} opts
   */
  function createBrowserPane(opts) {
    const options = opts || {};
    const stateStore = options.state || null;
    const actions = options.actions || {};
    const bridges = options.bridges || actions.bridges || {};

    let destroyed = false;
    let workspaceActive = true;
    let resizeObserver = null;
    let windowResizeHandler = null;
    let unsubBrowse = null;
    let activeDialog = null;
    let activeDialogKeyHandler = null;
    let showingView = false;

    const local = {
      address: '',
      browseState: {
        open: false,
        visible: false,
        url: '',
        title: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null
      },
      capturedPage: null,
      notice: ''
    };

    const el = make('section', 'fde-ws fde-browser');
    el.setAttribute('aria-label', 'Sandboxed Web Browser');

    // Header
    const head = make('header', 'fde-ws__head');
    const headText = make('div', 'fde-ws__head-text');
    headText.appendChild(make('h2', 'fde-ws__title', 'Sandboxed Web Browser'));
    headText.appendChild(make('p', 'fde-ws__sub', 'Isolated Chromium session with no library access. Open links, read extracted text, or send pages to the Assistant.'));
    head.appendChild(headText);
    el.appendChild(head);

    // Navigation & address bar
    const bar = make('form', 'fde-browser__bar');
    bar.setAttribute('role', 'search');
    bar.setAttribute('aria-label', 'Browser navigation');

    const backBtn = make('button', 'fde-browser__nav-btn', 'Back');
    backBtn.type = 'button';
    backBtn.setAttribute('aria-label', 'Back');

    const fwdBtn = make('button', 'fde-browser__nav-btn', 'Forward');
    fwdBtn.type = 'button';
    fwdBtn.setAttribute('aria-label', 'Forward');

    const reloadBtn = make('button', 'fde-browser__nav-btn', 'Reload');
    reloadBtn.type = 'button';
    reloadBtn.setAttribute('aria-label', 'Reload');

    const addressInput = make('input', 'fde-search__input fde-browser__address');
    addressInput.type = 'text';
    addressInput.placeholder = 'Enter https:// address or search query…';
    addressInput.setAttribute('aria-label', 'Browser address');

    const goBtn = make('button', 'fde-search__submit fde-browser__go', 'Go');
    goBtn.type = 'submit';

    bar.appendChild(backBtn);
    bar.appendChild(fwdBtn);
    bar.appendChild(reloadBtn);
    bar.appendChild(addressInput);
    bar.appendChild(goBtn);
    el.appendChild(bar);

    // Status bar
    const statusBar = make('div', 'fde-browser__status', 'Nothing open yet. Enter a URL or click any link in Discovery.');
    statusBar.setAttribute('role', 'status');
    statusBar.setAttribute('aria-live', 'polite');
    el.appendChild(statusBar);

    // Host slot for Electron WebContentsView
    const slot = make('div', 'fde-browse-slot');
    slot.id = 'fdeBrowseSlot';
    slot.setAttribute('aria-label', 'Embedded browser viewport');
    const slotPlaceholder = make('p', 'fde-browse-slot__empty', 'The embedded web page renders inside this viewport when navigated.');
    slot.appendChild(slotPlaceholder);
    el.appendChild(slot);

    // Tools footer
    const tools = make('div', 'fde-browser__tools');
    const readPageBtn = make('button', 'fde-card__action fde-card__action--primary', 'Read Page');
    readPageBtn.type = 'button';

    const askBtn = make('button', 'fde-card__action', 'Ask Assistant');
    askBtn.type = 'button';

    const sysBtn = make('button', 'fde-card__action', 'Open in System Browser');
    sysBtn.type = 'button';

    const captureMeta = make('span', 'fde-browser__capture-meta', '');
    tools.appendChild(readPageBtn);
    tools.appendChild(askBtn);
    tools.appendChild(sysBtn);
    tools.appendChild(captureMeta);
    el.appendChild(tools);

    function hubBridge() {
      return bridges.discoveryHub || (typeof window !== 'undefined' && window.flipbook && window.flipbook.discoveryHub) || null;
    }

    function browseBridge() {
      const hub = hubBridge();
      return (hub && hub.browse) || null;
    }

    function isSlotVisibleAndConnected() {
      if (destroyed || !workspaceActive) return false;
      if (!el.isConnected || !slot.isConnected) return false;
      if (el.hidden || el.style.display === 'none') return false;
      const rect = slot.getBoundingClientRect ? slot.getBoundingClientRect() : null;
      if (!rect || rect.width < 8 || rect.height < 8) return false;
      return true;
    }

    function syncBoundsAndShow() {
      const browse = browseBridge();
      if (!browse) return;
      if (!isSlotVisibleAndConnected()) {
        if (showingView && typeof browse.hide === 'function') {
          showingView = false;
          void Promise.resolve(browse.hide()).catch(() => {});
        }
        return;
      }
      const rect = slot.getBoundingClientRect();
      const payload = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };
      if (typeof browse.bounds === 'function') {
        void Promise.resolve(browse.bounds(payload))
          .then(() => {
            if (!destroyed && isSlotVisibleAndConnected() && typeof browse.show === 'function') {
              showingView = true;
              return browse.show();
            }
            return null;
          })
          .catch(() => {});
      } else if (typeof browse.show === 'function') {
        showingView = true;
        void Promise.resolve(browse.show()).catch(() => {});
      }
    }

    function hideBrowserView() {
      const browse = browseBridge();
      showingView = false;
      if (browse && typeof browse.hide === 'function') {
        void Promise.resolve(browse.hide()).catch(() => {});
      }
    }

    function closeReaderDialog() {
      if (activeDialogKeyHandler && typeof document !== 'undefined') {
        document.removeEventListener('keydown', activeDialogKeyHandler, true);
        activeDialogKeyHandler = null;
      }
      if (activeDialog && activeDialog.parentNode) {
        activeDialog.parentNode.removeChild(activeDialog);
      }
      activeDialog = null;
      // Restore native BrowserView overlay after modal closes if still visible
      if (!destroyed && workspaceActive) syncBoundsAndShow();
    }

    function openReaderDialog(page) {
      if (typeof document === 'undefined' || !document.body) return;
      closeReaderDialog();
      // Hide native WebContentsView while HTML modal is open so it doesn't occlude the dialog
      hideBrowserView();

      const overlay = make('div', 'fde-modal-backdrop');
      const dialog = make('div', 'fde-modal');
      dialog.id = 'fdeReaderDialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', 'Page reader');

      const dHead = make('header', 'fde-modal__head');
      dHead.appendChild(make('h3', 'fde-modal__title', page.title || page.url || 'Captured page'));
      const closeBtn = make('button', 'fde-card__action', 'Close');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Close');
      closeBtn.addEventListener('click', closeReaderDialog);
      dHead.appendChild(closeBtn);
      dialog.appendChild(dHead);

      if (page.url) {
        dialog.appendChild(make('p', 'fde-modal__meta', page.url));
      }

      const dBody = make('div', 'fde-modal__body');
      dBody.appendChild(make('pre', 'fde-modal__text', page.text || 'No readable text was found on that page.'));
      dialog.appendChild(dBody);

      const dFoot = make('footer', 'fde-modal__foot');
      const copyBtn = make('button', 'fde-card__action', 'Copy Text');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          void navigator.clipboard.writeText(page.text || '').then(() => {
            local.notice = 'Page text copied to clipboard.';
            render();
          }).catch(() => {});
        }
      });
      dFoot.appendChild(copyBtn);

      const modalAskBtn = make('button', 'fde-card__action fde-card__action--primary', 'Ask Assistant');
      modalAskBtn.type = 'button';
      modalAskBtn.addEventListener('click', () => {
        closeReaderDialog();
        sendToAssistant(page);
      });
      dFoot.appendChild(modalAskBtn);
      dialog.appendChild(dFoot);

      overlay.appendChild(dialog);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeReaderDialog();
      });

      activeDialogKeyHandler = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          closeReaderDialog();
        }
      };
      document.addEventListener('keydown', activeDialogKeyHandler, true);
      document.body.appendChild(overlay);
      activeDialog = overlay;
      if (typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });
    }

    function sendToAssistant(page) {
      if (!page) return;
      if (stateStore && typeof stateStore.set === 'function') {
        stateStore.set({ browserContext: page });
      }
      if (typeof actions.askAssistant === 'function') {
        actions.askAssistant(page);
      } else if (typeof actions.emit === 'function') {
        actions.emit('askAssistant', page);
      }
    }

    function applyBrowseState(next) {
      if (!next || typeof next !== 'object') return;
      local.browseState = Object.assign({}, local.browseState, next);
      if (next.url && typeof document !== 'undefined' && document.activeElement !== addressInput) {
        local.address = next.url;
        addressInput.value = next.url;
      }
      render();
    }

    async function navigateTo(target) {
      if (destroyed) return;
      const addr = String(target !== undefined ? target : addressInput.value).trim();
      if (!addr) return;
      local.address = addr;
      addressInput.value = addr;
      local.notice = '';
      local.browseState.error = null;
      local.browseState.loading = true;
      render();

      const browse = browseBridge();
      if (!browse || typeof browse.navigate !== 'function') {
        local.browseState.loading = false;
        local.browseState.error = 'Sandboxed browser bridge is unavailable in this build.';
        render();
        return;
      }

      let res = null;
      try {
        res = await browse.navigate(addr);
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Navigation failed.' };
      }

      if (destroyed) return;
      local.browseState.loading = false;
      if (res && res.ok === false) {
        local.browseState.error = res.error || 'That page could not be opened.';
      } else {
        const next = (res && res.state) || (res && res.value && res.value.state) || null;
        if (next) applyBrowseState(next);
      }
      render();
      syncBoundsAndShow();
    }

    async function captureCurrentPage() {
      const browse = browseBridge();
      if (!browse || typeof browse.capture !== 'function') {
        local.notice = 'Page capture is unavailable.';
        render();
        return null;
      }
      let res = null;
      try {
        res = await browse.capture();
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Could not read this page.' };
      }
      if (destroyed) return null;
      if (!res || res.ok === false) {
        local.notice = (res && res.error) || 'No page is open to read.';
        render();
        return null;
      }
      const val = res.value || res.data || res;
      const page = {
        url: val.url || local.browseState.url || local.address || '',
        title: val.title || local.browseState.title || 'Web Page',
        text: val.text || '',
        chars: val.chars || (val.text ? val.text.length : 0)
      };
      local.capturedPage = page;
      if (stateStore && typeof stateStore.set === 'function') {
        stateStore.set({ browserContext: page });
      }
      render();
      return page;
    }

    function render() {
      if (destroyed) return;
      const st = local.browseState;
      const hasUrl = Boolean(safeHttpUrl(st.url));

      backBtn.disabled = !st.canGoBack;
      fwdBtn.disabled = !st.canGoForward;
      reloadBtn.textContent = st.loading ? 'Stop' : 'Reload';
      reloadBtn.setAttribute('aria-label', st.loading ? 'Stop loading' : 'Reload');
      sysBtn.disabled = !hasUrl && !safeHttpUrl(local.address);

      if (typeof document !== 'undefined' && document.activeElement !== addressInput && addressInput.value !== local.address) {
        addressInput.value = local.address;
      }

      if (st.error) {
        statusBar.textContent = st.error;
        statusBar.className = 'fde-browser__status is-error';
      } else if (st.loading) {
        statusBar.textContent = 'Loading ' + (local.address || st.url || '') + '…';
        statusBar.className = 'fde-browser__status';
      } else if (local.notice) {
        statusBar.textContent = local.notice;
        statusBar.className = 'fde-browser__status';
      } else if (st.title || st.url) {
        statusBar.textContent = st.title ? (st.title + ' — ' + (st.url || '')) : st.url;
        statusBar.className = 'fde-browser__status';
      } else {
        statusBar.textContent = 'Nothing open yet. Enter a URL or click any link in Discovery.';
        statusBar.className = 'fde-browser__status';
      }

      slotPlaceholder.hidden = Boolean(st.open || st.url);

      if (local.capturedPage) {
        captureMeta.textContent = 'Captured: ' + (local.capturedPage.title || local.capturedPage.url)
          + ' (' + Number(local.capturedPage.chars || 0).toLocaleString('en-US') + ' chars)';
      } else {
        captureMeta.textContent = '';
      }
    }

    // Event bindings
    bar.addEventListener('submit', (e) => {
      e.preventDefault();
      void navigateTo();
    });
    addressInput.addEventListener('input', () => { local.address = addressInput.value; });
    backBtn.addEventListener('click', () => {
      const browse = browseBridge();
      if (browse && typeof browse.back === 'function') void browse.back();
    });
    fwdBtn.addEventListener('click', () => {
      const browse = browseBridge();
      if (browse && typeof browse.forward === 'function') void browse.forward();
    });
    reloadBtn.addEventListener('click', () => {
      const browse = browseBridge();
      if (!browse) return;
      if (local.browseState.loading && typeof browse.stop === 'function') {
        void browse.stop();
      } else if (typeof browse.reload === 'function') {
        void browse.reload();
      }
    });
    readPageBtn.addEventListener('click', async () => {
      const page = await captureCurrentPage();
      if (page && !destroyed) openReaderDialog(page);
    });
    askBtn.addEventListener('click', async () => {
      const captured = await captureCurrentPage();
      const page = captured || local.capturedPage || (local.browseState.url ? {
        url: local.browseState.url,
        title: local.browseState.title || local.browseState.url,
        text: ''
      } : null);
      if (page) sendToAssistant(page);
    });
    sysBtn.addEventListener('click', () => {
      const url = safeHttpUrl(local.browseState.url) || safeHttpUrl(local.address);
      if (!url) return;
      if (typeof actions.openExternal === 'function') {
        void actions.openExternal(url);
      } else if (bridges.shell && typeof bridges.shell.openExternal === 'function') {
        void bridges.shell.openExternal(url);
      }
    });

    // Observe slot geometry
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        if (!destroyed && workspaceActive) syncBoundsAndShow();
      });
      resizeObserver.observe(slot);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      windowResizeHandler = () => {
        if (!destroyed && workspaceActive) syncBoundsAndShow();
      };
      window.addEventListener('resize', windowResizeHandler);
    }

    // Subscribe to browse events & hydrate initial state
    const hub = hubBridge();
    if (hub && typeof hub.onBrowse === 'function') {
      unsubBrowse = hub.onBrowse((payload) => {
        if (!destroyed) applyBrowseState(payload);
      });
    }
    const initBrowse = browseBridge();
    if (initBrowse && typeof initBrowse.state === 'function') {
      void Promise.resolve(initBrowse.state()).then((res) => {
        if (destroyed) return;
        const st = res && res.ok !== false ? (res.value || res.data || res) : null;
        if (st && typeof st === 'object') applyBrowseState(st);
      }).catch(() => {});
    }

    function setVisible(visible) {
      workspaceActive = Boolean(visible);
      if (workspaceActive) {
        syncBoundsAndShow();
      } else {
        closeReaderDialog();
        hideBrowserView();
      }
    }

    function update(view) {
      if (destroyed) return;
      const snapshot = view || (stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {}) || {};
      if (snapshot.workspace !== undefined) {
        const nextActive = snapshot.workspace === 'browser';
        if (nextActive !== workspaceActive) {
          setVisible(nextActive);
        } else if (nextActive) {
          syncBoundsAndShow();
        }
      }
      render();
    }

    render();

    return {
      el,
      update,
      navigate: (url) => navigateTo(url),
      setVisible,
      hide: () => setVisible(false),
      destroy() {
        destroyed = true;
        workspaceActive = false;
        closeReaderDialog();
        hideBrowserView();
        if (resizeObserver) {
          resizeObserver.disconnect();
          resizeObserver = null;
        }
        if (windowResizeHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('resize', windowResizeHandler);
          windowResizeHandler = null;
        }
        if (typeof unsubBrowse === 'function') {
          try { unsubBrowse(); } catch (_) { /* ignore */ }
          unsubBrowse = null;
        }
      }
    };
  }

  return { createBrowserPane };
});
