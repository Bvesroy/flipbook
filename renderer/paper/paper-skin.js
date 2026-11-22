/* ============================================================================
   Paper skin.

   One object owns the reader's paper state. It exists because "which paper is
   this page wearing" has four possible answers — a page override, the document's
   paper, the reader's default, the built-in default — and a reader that paints
   pages has to answer it for a canvas it created a moment ago, for a page the
   reader flipped to, and for a page another window just repainted.

   So the resolution order lives in one place (main/paper/service.js), this file
   only asks for it and writes the answer onto the DOM. Three rules:

     - the DOM gets custom properties, never inline paint. The stylesheet decides
       how the layers stack; this module decides which numbers they get;
     - a page override is fetched lazily, when a page element appears, and cached
       for the life of the document. A 900-page book must not make 900 calls;
     - a preview is temporary and cannot leak. Anything applied with
       `preview()` is undone by `endPreview()` from the state saved at the start.
   ========================================================================== */
(() => {
  'use strict';

  const Core = window.PaperCore;

  const state = {
    reader: null,
    ownerKind: 'global',
    ownerId: '',
    bookId: null,
    journalId: null,
    page: null,
    appearance: null,
    /** page -> appearance, only for pages that have an override */
    overrides: new Map(),
    overrideFetched: new Set(),
    pending: new Set(),
    preview: null,
    saved: null,
    seq: 0,
    observers: new Set(),
    ready: false
  };

  let observer = null;
  let rafPending = false;
  let unsubscribe = null;
  let unsubscribeLibrary = null;

  function el() {
    return state.reader || document.getElementById('reader');
  }

  function emit() {
    for (const fn of state.observers) {
      try {
        fn(state.appearance);
      } catch (_) {
        /* a listener must not break the paint */
      }
    }
  }

  /** The element whose paper a page sits on: the page itself, or the reader. */
  function targets() {
    const root = el();
    if (!root) return [];
    const pages = root.querySelectorAll('.page');
    return pages.length ? Array.from(pages) : [root];
  }

  function paintRoot(appearance) {
    const root = el();
    if (!root) return;
    Core.applyVars(root, appearance && appearance.css ? appearance.css : null);
    root.dataset.paperSkin = appearance ? 'on' : 'off';
    if (appearance && appearance.base) root.style.setProperty('--fb-paper-base', appearance.base);
    if (appearance && appearance.ink) root.style.setProperty('--fb-paper-ink', appearance.ink);
    const paper = appearance && appearance.paper;
    if (paper && paper.textureUrl) {
      root.dataset.paperTexture = 'on';
      root.style.setProperty('--fb-texture-image', `url("${String(paper.textureUrl).replace(/"/g, '%22')}")`);
      root.style.setProperty('--fb-texture-blend', 'multiply');
    } else {
      delete root.dataset.paperTexture;
      root.style.removeProperty('--fb-texture-image');
      root.style.removeProperty('--fb-texture-blend');
    }
    const edge = appearance && appearance.style ? appearance.style.edge : null;
    if (edge) root.dataset.paperEdge = edge;
    else delete root.dataset.paperEdge;
  }

  /**
   * Per-page overrides are applied to the page element, which inherits the
   * document's variables and replaces the ones that differ. That keeps a single
   * stylesheet layer for both cases.
   */
  function paintPage(pageEl) {
    const page = Number(pageEl.dataset && pageEl.dataset.page);
    if (!Number.isFinite(page)) return;
    const override = state.overrides.get(page);
    if (override && override.css) {
      Core.applyVars(pageEl, override.css);
      pageEl.dataset.paperPage = override.ref || '';
      pageEl.dataset.paperScope = override.scope || 'page';
      if (override.base) pageEl.style.setProperty('--fb-paper-base', override.base);
      if (override.ink) pageEl.style.setProperty('--fb-paper-ink', override.ink);
      const paper = override.paper;
      if (paper && paper.textureUrl) {
        pageEl.style.setProperty('--fb-texture-image', `url("${String(paper.textureUrl).replace(/"/g, '%22')}")`);
        pageEl.style.setProperty('--fb-texture-blend', 'multiply');
      }
    } else {
      Core.clearVars(pageEl);
      delete pageEl.dataset.paperPage;
      delete pageEl.dataset.paperScope;
    }
  }

  function sync() {
    paintRoot(state.appearance);
    for (const node of targets()) {
      if (node.classList && node.classList.contains('page')) paintPage(node);
    }
    emit();
  }

  function scheduleSync() {
    if (rafPending) return;
    rafPending = true;
    const run = () => {
      rafPending = false;
      try {
        sync();
        warm();
      } catch (_) {
        /* a torn-down reader has no pages to paint */
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  // ------------------------------------------------------------ page overrides

  async function loadPageOverride(page) {
    if (state.overrideFetched.has(page) || state.pending.has(page)) return;
    if (state.ownerKind === 'global') return;
    state.pending.add(page);
    try {
      const result = await window.flipbook.paper.appearance({
        bookId: state.bookId,
        journalId: state.journalId,
        page
      });
      if (result && result.ok && result.value) {
        state.overrideFetched.add(page);
        if (result.value.scope === 'page') state.overrides.set(page, result.value);
        else state.overrides.delete(page);
      }
    } catch (_) {
      /* an unreachable main process leaves the document paper in place */
    } finally {
      state.pending.delete(page);
      scheduleSync();
    }
  }

  /**
   * Ask for the overrides of the pages that actually exist in the DOM. Called
   * when pages are created (a new document, a re-render after zoom) and when the
   * reader flips to a page it has not painted yet.
   */
  function warm() {
    const root = el();
    if (!root || state.ownerKind === 'global') return;
    for (const node of root.querySelectorAll('.page')) {
      const page = Number(node.dataset && node.dataset.page);
      if (!Number.isFinite(page)) continue;
      if (state.overrideFetched.has(page)) continue;
      void loadPageOverride(page);
    }
  }

  // ------------------------------------------------------------------ public

  /** Bind to the reader element and start following page creation. */
  function attach(readerEl) {
    const root = readerEl || document.getElementById('reader');
    if (!root) return false;
    if (state.reader === root && state.ready) return true;
    state.reader = root;
    state.ready = true;

    if (observer) observer.disconnect();
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => scheduleSync());
      observer.observe(root, { childList: true, subtree: true });
    }

    if (!unsubscribe && window.flipbook && window.flipbook.paper && window.flipbook.paper.onChanged) {
      unsubscribe = window.flipbook.paper.onChanged((payload) => {
        const appearance = payload && payload.appearance;
        if (!appearance) return;
        const mine = appearance.ownerKind === state.ownerKind && String(appearance.ownerId) === String(state.ownerId);
        const global = appearance.ownerKind === 'global' && state.ownerKind === 'global';
        if (!mine && !global) {
          // Another document changed. Only a page-scoped change can affect us,
          // and only by invalidating the cache for that page.
          if (appearance.scope === 'page' && Number.isFinite(Number(appearance.page))) {
            state.overrides.delete(Number(appearance.page));
            state.overrideFetched.delete(Number(appearance.page));
          }
          return;
        }
        if (appearance.scope === 'page' && Number.isFinite(Number(appearance.page))) {
          state.overrides.set(Number(appearance.page), appearance);
          state.overrideFetched.add(Number(appearance.page));
          scheduleSync();
          return;
        }
        state.appearance = appearance;
        state.overrides.clear();
        state.overrideFetched.clear();
        scheduleSync();
        warm();
      });
    }

    if (!unsubscribeLibrary && window.flipbook && window.flipbook.paper && window.flipbook.paper.onLibraryChanged) {
      unsubscribeLibrary = window.flipbook.paper.onLibraryChanged(() => {
        // A deleted texture invalidates whatever pointed at it; re-resolving is
        // what turns a deleted paper into the owner's own paper.
        refresh();
      });
    }

    state.seq += 1;
    scheduleSync();
    return true;
  }

  /** Point the skin at a document and fetch its appearance. */
  async function open({ bookId = null, journalId = null, page = null } = {}) {
    const seq = ++state.seq;
    state.bookId = bookId == null ? null : bookId;
    state.journalId = journalId == null ? null : String(journalId);
    state.ownerKind = state.journalId ? 'journal' : state.bookId != null ? 'book' : 'global';
    state.ownerId = state.journalId || (state.bookId == null ? '' : String(state.bookId));
    state.page = page;
    state.overrides.clear();
    state.overrideFetched.clear();
    try {
      const result = await window.flipbook.paper.appearance({
        bookId: state.bookId,
        journalId: state.journalId,
        page
      });
      if (seq !== state.seq) return state.appearance; // a newer open won
      if (result && result.ok && result.value) {
        state.appearance = result.value;
        if (result.value.scope === 'page' && page != null) {
          state.overrides.set(Number(page), result.value);
          state.overrideFetched.add(Number(page));
        }
        scheduleSync();
        warm();
      }
    } catch (_) {
      /* leave the previous paper in place rather than flashing white */
    }
    return state.appearance;
  }

  /** Repaint after a delete, an import or an external change. */
  async function refresh() {
    if (state.ownerKind === 'global' && state.bookId == null && state.journalId == null) {
      return open({});
    }
    return open({ bookId: state.bookId, journalId: state.journalId, page: state.page });
  }

  /**
   * Apply an appearance the caller already has (the result of `apply`), without
   * another round trip. Used by the panel so the page repaints in the same frame
   * as the click.
   */
  function show(appearance) {
    if (!appearance) return;
    state.appearance = appearance;
    if (appearance.ownerKind) {
      state.ownerKind = appearance.ownerKind;
      state.ownerId = appearance.ownerId == null ? '' : String(appearance.ownerId);
    }
    if (appearance.scope === 'page' && Number.isFinite(Number(appearance.page))) {
      state.overrides.set(Number(appearance.page), appearance);
      state.overrideFetched.add(Number(appearance.page));
    }
    scheduleSync();
  }

  /** Temporary paint for a slider drag. Reversible with `endPreview()`. */
  function preview(appearance) {
    if (!appearance) return;
    if (!state.saved) {
      state.saved = {
        appearance: state.appearance,
        overrides: new Map(state.overrides)
      };
    }
    state.preview = appearance;
    state.appearance = appearance;
    scheduleSync();
  }

  function endPreview() {
    if (!state.saved) return state.appearance;
    state.appearance = state.saved.appearance;
    state.overrides = state.saved.overrides;
    state.saved = null;
    state.preview = null;
    scheduleSync();
    return state.appearance;
  }

  function current() {
    return state.appearance;
  }

  function subscribe(fn) {
    state.observers.add(fn);
    if (state.appearance) {
      try {
        fn(state.appearance);
      } catch (_) {
        /* ignore */
      }
    }
    return () => state.observers.delete(fn);
  }

  /** The owner the reader is currently in, for the panel's scope buttons. */
  function context() {
    return {
      bookId: state.bookId,
      journalId: state.journalId,
      ownerKind: state.ownerKind,
      ownerId: state.ownerId,
      page: state.page
    };
  }

  /**
   * A document handle, as the reader holds it, says what kind of paper it wears.
   * This is the one place that mapping is written down.
   */
  function handleOf(book) {
    if (!book) return {};
    const id = book.id == null ? null : book.id;
    const journalIdValue = book.journalId || (book.kind === 'journal' && typeof id === 'string' ? id : null);
    if (journalIdValue) return { journalId: String(journalIdValue) };
    const numeric = Number(id);
    return Number.isFinite(numeric) ? { bookId: numeric } : { bookId: id == null ? null : String(id) };
  }

  const API = {
    attach,
    open,
    refresh,
    show,
    preview,
    endPreview,
    current,
    context,
    subscribe,
    handleOf,
    sync: scheduleSync,
    _state: state
  };

  if (typeof window !== 'undefined') window.PaperSkin = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
