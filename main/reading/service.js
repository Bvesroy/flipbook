/* ============================================================================
   Reading intelligence: process wiring.

   Creates the store, closes sessions a previous run left open, prunes the raw
   event log to its retention window, and closes every open session when the
   machine suspends, locks or the app quits. The tracker in the renderer is the
   source of activity; this module is what makes sure a session cannot outlive
   the process that was reading it.
   ========================================================================== */

'use strict';

const { createReadingStore } = require('./store');

const DEFAULT_EVENT_RETENTION_DAYS = 180;

function createReadingService({
  db,
  booksDir = null,
  loadHighlights = null,
  loadAnnotations = null,
  now = () => new Date(),
  broadcast = null,
  app = null,
  powerMonitor = null
} = {}) {
  const store = createReadingStore({ db, booksDir, loadHighlights, loadAnnotations, now });

  // A session that was open when the last run stopped is ended at its last
  // heartbeat. No time is invented for the gap between the crash and this boot.
  let recovery = { closed: 0, sessions: [] };
  try {
    recovery = store.recoverStaleSessions();
  } catch (err) {
    console.error('[reading] could not recover open sessions:', err.message);
  }

  try {
    store.pruneEvents({ days: store.getSettings().eventRetentionDays || DEFAULT_EVENT_RETENTION_DAYS });
  } catch (err) {
    console.error('[reading] could not prune events:', err.message);
  }

  function closeOpenSessions(reason) {
    let result = { closed: 0 };
    try {
      result = store.closeAllSessions({ reason });
      if (result.closed && broadcast) broadcast('reading:changed', { reason, sessions: result.closed });
    } catch (err) {
      console.error(`[reading] could not close sessions on ${reason}:`, err.message);
    }
    return result;
  }

  if (powerMonitor && typeof powerMonitor.on === 'function') {
    powerMonitor.on('suspend', () => closeOpenSessions('suspend'));
    powerMonitor.on('lock-screen', () => closeOpenSessions('lock-screen'));
    powerMonitor.on('shutdown', () => closeOpenSessions('shutdown'));
  }

  if (app && typeof app.on === 'function') {
    app.on('before-quit', () => closeOpenSessions('quit'));
  }

  // A long-running window still honours retention: the raw log is pruned on a
  // timer, not only at the next launch. Timers must not keep the process alive.
  let pruneTimer = 0;
  if (typeof setInterval === 'function') {
    pruneTimer = setInterval(() => {
      try {
        store.pruneEvents({ days: store.getSettings().eventRetentionDays || DEFAULT_EVENT_RETENTION_DAYS });
      } catch (err) {
        console.error('[reading] periodic prune failed:', err.message);
      }
    }, 6 * 60 * 60 * 1000);
    if (pruneTimer && typeof pruneTimer.unref === 'function') pruneTimer.unref();
  }

  return {
    store,
    recovery,
    closeOpenSessions,
    dispose() {
      if (pruneTimer) clearInterval(pruneTimer);
      pruneTimer = 0;
    },
    get settings() {
      return store.getSettings();
    }
  };
}

module.exports = { createReadingService, DEFAULT_EVENT_RETENTION_DAYS };
