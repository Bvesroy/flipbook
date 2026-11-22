/* ============================================================================
   Reading tracker (renderer).

   This module is the only thing that tells the main process "someone is reading
   here". It owns no analytics and no storage: it observes the live reader,
   decides whether the person is actually present, and reports heartbeats.

   What counts as present:

     * the reader is open and the window is focused;
     * the document is visible (not minimised, not on another desktop);
     * real input happened within the configured idle threshold.

   Anything else is reported as inactive, which the main process records as
   idle time. That is why leaving a book open overnight, opening a cloud
   document that is still downloading, or switching to another app cannot
   inflate reading time.

   Sessions are per tab. Split view has two visible panes but only the focused
   pane is being read; when focus moves, the old pane is closed out as inactive
   before the new one starts reporting, so the switch is not credited to both.
   ========================================================================== */
(() => {
  'use strict';

  const MIN_TICK_MS = 1000;
  const INPUT_THROTTLE_MS = 250;
  const DEFAULT_HEARTBEAT_MS = 10000;
  const DEFAULT_IDLE_MS = 120000;

  const state = {
    ready: false,
    settings: { heartbeatMs: DEFAULT_HEARTBEAT_MS, idleThresholdMs: DEFAULT_IDLE_MS },
    sessions: new Map(), // tabId -> { sessionId, bookId, pane, page, pageCount, lastBeatAt, started }
    activeKey: null,
    idle: true,
    // Presence is not assumed: a restored reader with no input is not reading.
    lastInputAt: 0,
    tickTimer: 0,
    annotation: null,
    reconciling: false,
    presenceOverride: null,
    disposed: false
  };

  function api() {
    return (window.flipbook && window.flipbook.reading) || null;
  }

  function readerOpen() {
    try {
      return Boolean(window.Reader && window.Reader.isOpen && window.Reader.isOpen());
    } catch (_) {
      return false;
    }
  }

  /** A pane can be open while a remote document is still downloading. Reading
      starts when a page has actually painted, not when the tab appeared. */
  function pageVisible() {
    try {
      const reader = document.getElementById('reader');
      if (!reader || reader.hidden) return false;
      return Boolean(reader.querySelector('.page, .epub-page'));
    } catch (_) {
      return false;
    }
  }

  function focusIndex() {
    const reader = document.getElementById('reader');
    const value = reader && reader.dataset ? Number(reader.dataset.focus) : 0;
    return Number.isFinite(value) ? value : 0;
  }

  function paneTabIds() {
    try {
      const stats = window.TabManager && window.TabManager.stats ? window.TabManager.stats() : null;
      return Array.isArray(stats && stats.panes) ? stats.panes : [];
    } catch (_) {
      return [];
    }
  }

  function workspace() {
    try {
      return (window.TabManager && window.TabManager.workspace) || null;
    } catch (_) {
      return null;
    }
  }

  function tabById(id) {
    const ws = workspace();
    if (!ws || !Array.isArray(ws.tabs)) return null;
    return ws.tabs.find((tab) => String(tab.id) === String(id)) || null;
  }

  /** Does this tab still exist in any workspace? Tab switches must not end a
      session, but closing a tab must. */
  function tabExistsAnywhere(tabId) {
    const spaces = window.TabManager && window.TabManager.spacesState;
    if (spaces && Array.isArray(spaces.workspaces)) {
      return spaces.workspaces.some((space) => {
        const tabs = space && space.tabState && space.tabState.tabs;
        return Array.isArray(tabs) && tabs.some((tab) => String(tab.id) === String(tabId));
      });
    }
    return Boolean(tabById(tabId));
  }

  function currentPage(pane, tab) {
    try {
      const captured = window.Reader && window.Reader.capturePaneState ? window.Reader.capturePaneState(pane) : null;
      if (captured && Number(captured.page) >= 1) return Number(captured.page);
    } catch (_) {
      /* the pane may be between mounts */
    }
    const view = tab && tab.view ? tab.view : null;
    return view && Number(view.page) >= 1 ? Number(view.page) : 1;
  }

  /** A sheet, drawer or assistant covering the page is not reading it. */
  function readingSurfaceCovered() {
    const body = document.body;
    if (!body || !body.classList) return false;
    for (const name of ['sp-overlay-open', 'sp-drawer-open', 'ai-open', 'kb-open', 'ws-open', 'modal-open']) {
      if (body.classList.contains(name)) return true;
    }
    const dialogs = document.querySelectorAll('[role="dialog"]:not([hidden])');
    for (const dialog of dialogs) {
      if (!dialog.classList || !dialog.classList.contains('sp-overlay')) {
        const box = dialog.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) return true;
      }
    }
    return false;
  }

  function isPresent() {
    // A sheet over the page is not reading even in a harness that pins focus.
    if (readingSurfaceCovered()) return false;
    // A cloud document still downloading has no page to read yet.
    if (!pageVisible()) return false;
    if (state.presenceOverride != null) return Boolean(state.presenceOverride);
    if (document.visibilityState !== 'visible') return false;
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
    return Date.now() - state.lastInputAt < state.settings.idleThresholdMs;
  }

  function markInput() {
    state.lastInputAt = Date.now();
    if (state.idle) state.idle = false;
  }

  // ------------------------------------------------------------- sessions --

  async function startSession(tab, pane, page) {
    const reading = api();
    if (!reading) return null;
    const key = String(tab.id);
    const existing = state.sessions.get(key);
    if (existing && existing.bookId === Number(tab.bookId)) return existing;
    if (existing) await endSession(key, 'document-changed');
    if (tab.bookId == null) return null;
    try {
      const result = await reading.startSession({
        bookId: Number(tab.bookId),
        tabId: key,
        pane,
        page,
        at: new Date().toISOString()
      });
      if (!result || !result.session) return null;
      const entry = {
        key,
        sessionId: result.session.id,
        bookId: Number(tab.bookId),
        pane,
        page: Number(result.session.endPage) || page,
        pageCount: Number(result.session.pageCount) || 0,
        lastBeatAt: Date.now(),
        started: true
      };
      state.sessions.set(key, entry);
      return entry;
    } catch (_) {
      return null;
    }
  }

  async function endSession(key, reason) {
    const entry = state.sessions.get(key);
    if (!entry) return null;
    state.sessions.delete(key);
    if (state.activeKey === key) state.activeKey = null;
    const reading = api();
    if (!reading) return null;
    try {
      return await reading.endSession({
        sessionId: entry.sessionId,
        reason: reason || 'closed',
        page: entry.page,
        at: new Date().toISOString()
      });
    } catch (_) {
      return null;
    }
  }

  async function endAll(reason) {
    for (const key of [...state.sessions.keys()]) await endSession(key, reason);
    state.activeKey = null;
  }

  function sendBeat(entry, active, page) {
    const reading = api();
    if (!reading || !entry) return;
    entry.lastBeatAt = Date.now();
    if (page != null && Number(page) >= 1) entry.page = Number(page);
    reading
      .beat({ sessionId: entry.sessionId, active: Boolean(active), page: entry.page, at: new Date().toISOString() })
      .then((result) => {
        // The main process can close a session without the renderer asking (a
        // suspend, a lock, another window's quit). Dropping the dead entry lets
        // the next tick start a fresh session instead of beating into a void.
        if (result && result.ignored && (result.reason === 'closed' || result.reason === 'unknown-session')) {
          if (state.sessions.get(entry.key) === entry) state.sessions.delete(entry.key);
          if (state.activeKey === entry.key) state.activeKey = null;
        }
      })
      .catch(() => {});
  }

  /** Report the active pane as idle before focus moves away from it. */
  function deactivateActive(reason) {
    if (!state.activeKey) return;
    const entry = state.sessions.get(state.activeKey);
    if (entry) sendBeat(entry, false);
    state.activeKey = null;
  }

  // ----------------------------------------------------------- annotation --

  function flushAnnotation(at = Date.now()) {
    const active = state.annotation;
    if (!active) return;
    state.annotation = null;
    const reading = api();
    if (!reading) return;
    const ms = Math.max(0, Math.min(at - active.at, 15 * 60 * 1000));
    reading
      .annotation({
        bookId: active.bookId,
        page: active.page,
        kind: active.kind,
        sourceId: active.sourceId,
        sessionId: active.sessionId,
        phase: 'leave',
        ms,
        at: new Date().toISOString()
      })
      .catch(() => {});
  }

  function noteAnnotation(element) {
    if (!element || !readerOpen()) return;
    const highlight = element.closest && element.closest('[data-highlight]');
    const note = element.closest && element.closest('.sn[data-note-id]');
    const target = highlight || note;
    if (!target) return;
    const sourceId = (highlight && highlight.dataset.highlight) || (note && note.dataset.noteId);
    if (!sourceId) return;
    const kind = highlight ? 'highlight' : 'note';
    const key = `${kind}:${sourceId}`;
    if (state.annotation && state.annotation.key === key) return;
    flushAnnotation();
    const pane = focusIndex();
    const tabId = paneTabIds()[pane];
    const entry = tabId != null ? state.sessions.get(String(tabId)) : null;
    const page = entry ? entry.page : 1;
    const bookId = entry ? entry.bookId : null;
    if (!bookId) return;
    state.annotation = {
      key,
      sourceId,
      kind,
      bookId,
      page,
      sessionId: entry.sessionId,
      at: Date.now()
    };
    const reading = api();
    if (reading) {
      reading
        .annotation({
          bookId,
          page,
          kind,
          sourceId,
          sessionId: entry.sessionId,
          phase: 'enter',
          at: new Date().toISOString()
        })
        .catch(() => {});
    }
  }

  // ----------------------------------------------------------------- tick --

  async function reconcile() {
    const reading = api();
    if (!reading) return;
    if (state.disposed) return;

    if (!readerOpen()) {
      if (state.sessions.size) await endAll('reader-closed');
      flushAnnotation();
      return;
    }

    const panes = paneTabIds();
    const focused = focusIndex();
    const present = isPresent();
    state.idle = !present;
    const liveTabs = new Map();
    panes.forEach((tabId, pane) => {
      if (tabId == null) return;
      const tab = tabById(tabId);
      if (!tab || tab.bookId == null) return;
      liveTabs.set(String(tabId), { tab, pane });
    });

    // A tab that no longer exists in any workspace had its session closed.
    for (const key of [...state.sessions.keys()]) {
      if (!tabExistsAnywhere(key)) await endSession(key, 'tab-closed');
    }

    // A tab that now shows a different document starts a new session.
    for (const [key, entry] of [...state.sessions.entries()]) {
      const live = liveTabs.get(key);
      if (live && Number(live.tab.bookId) !== Number(entry.bookId)) await endSession(key, 'document-changed');
    }

    if (!present) {
      if (state.activeKey) deactivateActive();
      return;
    }

    // The focused pane's tab is the one being read. Other visible panes are
    // deliberately not credited: a human reads one page at a time.
    const activeTabId = panes[focused] != null ? String(panes[focused]) : null;
    const activeTab = activeTabId ? tabById(activeTabId) : null;
    if (!activeTab || activeTab.bookId == null) {
      if (state.activeKey) deactivateActive();
      return;
    }

    let entry = state.sessions.get(activeTabId);
    if (!entry) entry = await startSession(activeTab, focused, currentPage(focused, activeTab));
    if (!entry) return;

    // Focus changed: close the previous pane's interval as idle before this one
    // begins reporting, and close the gap on this one too. Without this, two
    // minutes of reading the other pane could be credited to this one.
    if (state.activeKey !== activeTabId) {
      if (state.activeKey) {
        const previous = state.sessions.get(state.activeKey);
        if (previous) sendBeat(previous, false);
      }
      if (entry.lastBeatAt && Date.now() - entry.lastBeatAt > 1000) sendBeat(entry, false);
      state.activeKey = activeTabId;
    }

    const page = currentPage(focused, activeTab);
    const elapsed = Date.now() - entry.lastBeatAt;
    if (page !== entry.page || elapsed >= state.settings.heartbeatMs) {
      sendBeat(entry, true, page);
    }
  }

  function tick() {
    if (!state.ready || state.reconciling) return;
    state.reconciling = true;
    reconcile()
      .catch(() => {})
      .finally(() => {
        state.reconciling = false;
      });
  }

  // -------------------------------------------------------------- wiring --

  function applySettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    state.settings = {
      heartbeatMs: Math.max(5000, Math.min(60000, Number(settings.heartbeatMs) || DEFAULT_HEARTBEAT_MS)),
      idleThresholdMs: Math.max(15000, Math.min(15 * 60 * 1000, Number(settings.idleThresholdMs) || DEFAULT_IDLE_MS))
    };
  }

  function attach() {
    if (state.ready) return;
    state.ready = true;

    const reading = api();
    if (reading && reading.settings && reading.settings.get) {
      reading.settings
        .get()
        .then((settings) => applySettings(settings))
        .catch(() => {});
    }
    if (reading && reading.onSettings) {
      reading.onSettings((settings) => applySettings(settings));
    }
    // Real input, not mouse position: a pointer that rests over the page is
    // not reading, but a pointer that moves is.
    let lastInputMark = 0;
    const onInput = () => {
      const now = Date.now();
      if (now - lastInputMark < INPUT_THROTTLE_MS) return;
      lastInputMark = now;
      markInput();
    };
    for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
      document.addEventListener(type, onInput, { capture: true, passive: true });
    }
    document.addEventListener('scroll', onInput, { capture: true, passive: true });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushAnnotation();
        if (state.activeKey) deactivateActive();
      } else {
        markInput();
      }
      tick();
    });
    window.addEventListener('blur', () => {
      flushAnnotation();
      if (state.activeKey) deactivateActive();
      tick();
    });
    window.addEventListener('focus', () => {
      markInput();
      tick();
    });
    window.addEventListener('pagehide', () => {
      flushAnnotation(Date.now());
      const readingApi = api();
      // Best effort: the main process also closes sessions on quit. closeAll
      // makes the tail explicit rather than relying on recovery alone.
      if (readingApi && readingApi.closeAll) readingApi.closeAll('pagehide').catch(() => {});
    });

    // Passive engagement: hovering a highlight or a sticky note is the signal
    // that the reader is examining an annotation. Nothing is read from it.
    document.addEventListener(
      'pointerover',
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        noteAnnotation(target);
      },
      true
    );
    document.addEventListener(
      'pointerout',
      (event) => {
        const active = state.annotation;
        if (!active) return;
        const related = event.relatedTarget;
        if (related instanceof Element) {
          const sameHighlight = active.kind === 'highlight' ? related.closest('[data-highlight]') : null;
          const sameNote = active.kind === 'note' ? related.closest('.sn[data-note-id]') : null;
          if (sameHighlight || sameNote) return;
        }
        flushAnnotation();
      },
      true
    );

    state.tickTimer = window.setInterval(tick, MIN_TICK_MS);
    tick();
  }

  function boot() {
    if (state.disposed) return;
    if (!window.flipbook || !window.flipbook.reading) return;
    attach();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.ReadingTracker = {
    tick,
    applySettings,
    start: attach,
    stop() {
      state.disposed = true;
      if (state.tickTimer) window.clearInterval(state.tickTimer);
      state.tickTimer = 0;
    },
    get state() {
      return {
        ready: state.ready,
        idle: state.idle,
        activeKey: state.activeKey,
        sessions: [...state.sessions.entries()].map(([key, entry]) => ({ key, ...entry })),
        lastInputAt: state.lastInputAt,
        settings: { ...state.settings }
      };
    },
    /** Test hook: report an annotation without a real pointer. */
    annotation(sourceId, kind = 'highlight', page = null) {
      const reading = api();
      if (!reading || !state.activeKey) return null;
      const entry = state.sessions.get(state.activeKey);
      if (!entry) return null;
      return reading.annotation({
        bookId: entry.bookId,
        page: page || entry.page,
        kind,
        sourceId,
        sessionId: entry.sessionId,
        phase: 'enter'
      });
    },
    /** Test hook: make the tracker believe the user is idle right now. */
    _expireInput() {
      state.lastInputAt = Date.now() - state.settings.idleThresholdMs - 1000;
      state.idle = true;
    },
    /**
     * Test hook: override presence without a focused OS window. `null` returns
     * to the real visibility/focus/input rule; the harness and the acceptance
     * test use it so idle behaviour is testable without stealing focus.
     */
    _setPresent(value) {
      state.presenceOverride = value == null ? null : Boolean(value);
      if (value) markInput();
      tick();
    }
  };
})();
