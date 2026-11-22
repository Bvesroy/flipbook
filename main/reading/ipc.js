/* ============================================================================
   Reading intelligence IPC.

   One namespace, `reading:*`, and one read API for every other feature. The
   handlers are thin on purpose: the store owns the rules, so a dashboard, the
   reader and a future export all get identical numbers.

   Mutations return the value they produced instead of an { ok } envelope, which
   matches the rest of Flipbook's IPC surface. A bad argument throws and the
   renderer receives a rejected promise; nothing is silently answered with zero.
   ========================================================================== */

'use strict';

const PERIODS = new Set(['day', 'week', 'month', 'year', 'all']);

function asBookId(value) {
  const id = Number(value);
  if (!Number.isFinite(id) || id <= 0) throw new Error('a valid book id is required');
  return Math.trunc(id);
}

function asLimit(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.trunc(n), 5000);
}

function registerReadingIpc({ ipcMain, reading, broadcast = null } = {}) {
  if (!ipcMain) throw new Error('registerReadingIpc needs an ipcMain');
  if (!reading) throw new Error('registerReadingIpc needs a reading store');

  const notify = (event, payload) => {
    if (typeof broadcast === 'function') {
      try {
        broadcast(event, payload);
      } catch (_) {
        /* a closed window must not fail a write */
      }
    }
  };

  // ------------------------------------------------------------- sessions --

  ipcMain.handle('reading:startSession', (_e, payload = {}) => {
    const result = reading.startSession(payload || {});
    notify('reading:changed', { bookId: result.session ? result.session.bookId : null, reason: 'session-start' });
    return result;
  });

  ipcMain.handle('reading:beat', (_e, payload = {}) => reading.beat(payload || {}));

  ipcMain.handle('reading:page', (_e, payload = {}) => reading.visitPage(payload || {}));

  ipcMain.handle('reading:endSession', (_e, payload = {}) => {
    const result = reading.endSession(payload || {});
    notify('reading:changed', { bookId: result ? result.bookId : null, reason: 'session-end' });
    return result;
  });

  ipcMain.handle('reading:closeAll', (_e, reason) => reading.closeAllSessions({ reason: String(reason || 'manual') }));

  ipcMain.handle('reading:recover', () => reading.recoverStaleSessions());

  // ---------------------------------------------------------- annotations --

  ipcMain.handle('reading:annotation', (_e, payload = {}) => reading.recordAnnotation(payload || {}));

  ipcMain.handle('reading:syncAnnotations', (_e, payload = {}) => ({
    observed: reading.observeAnnotations(asBookId(payload.bookId), payload.kind, payload.items || [], payload.at || null)
  }));

  // ------------------------------------------------------------- progress --

  ipcMain.handle('reading:summary', (_e, bookId) => reading.documentState(asBookId(bookId)));

  ipcMain.handle('reading:document:state', (_e, bookId) => reading.documentState(asBookId(bookId)));

  ipcMain.handle('reading:documents', (_e, opts = {}) => reading.listDocuments({
    status: opts.status || null,
    statuses: Array.isArray(opts.statuses) ? opts.statuses : null,
    limit: asLimit(opts.limit, 200),
    order: opts.order || 'recent'
  }));

  ipcMain.handle('reading:setProgress', (_e, payload = {}) => {
    const result = reading.setProgress({ ...payload, bookId: asBookId(payload.bookId) });
    notify('reading:changed', { bookId: result.bookId, reason: 'progress' });
    return result;
  });

  // ---------------------------------------------------------------- reads --

  ipcMain.handle('reading:sessions', (_e, opts = {}) => reading.listSessions({
    bookId: opts.bookId == null ? null : asBookId(opts.bookId),
    from: opts.from || null,
    to: opts.to || null,
    limit: asLimit(opts.limit, 100),
    includeActive: opts.includeActive !== false
  }));

  ipcMain.handle('reading:daily', (_e, opts = {}) => reading.dailyActivity({
    days: asLimit(opts.days, 90),
    from: opts.from || null,
    to: opts.to || null
  }));

  ipcMain.handle('reading:timeline', (_e, opts = {}) => reading.timeline({
    from: opts.from || null,
    to: opts.to || null,
    limit: asLimit(opts.limit, 200)
  }));

  ipcMain.handle('reading:stats', (_e, opts = {}) => {
    const period = PERIODS.has(opts.period) ? opts.period : 'month';
    const now = opts.now && !Number.isNaN(Date.parse(opts.now)) ? opts.now : null;
    return reading.stats({ period, from: opts.from || null, to: opts.to || null, now });
  });

  ipcMain.handle('reading:pages', (_e, bookId, opts = {}) => reading.pageReport(asBookId(bookId), {
    sessionId: opts.sessionId || null,
    limit: asLimit(opts.limit, 5000)
  }));

  ipcMain.handle('reading:highlights', (_e, opts = {}) => reading.listHighlights({
    bookId: opts.bookId == null ? null : asBookId(opts.bookId),
    query: String(opts.query || ''),
    kind: opts.kind || null,
    since: opts.since || null,
    limit: asLimit(opts.limit, 500)
  }));

  // ------------------------------------------------------- goals & badges --

  ipcMain.handle('reading:goals', () => reading.listGoals());

  ipcMain.handle('reading:goals:list', () => reading.listGoals().map((goal) => reading.goalWithProgress(goal)));

  ipcMain.handle('reading:goals:save', (_e, payload = {}) => {
    const goal = reading.saveGoal(payload || {});
    notify('reading:changed', { reason: 'goal' });
    return goal;
  });

  ipcMain.handle('reading:goals:delete', (_e, id) => {
    const removed = reading.deleteGoal(Number(id));
    if (removed) notify('reading:changed', { reason: 'goal' });
    return removed;
  });

  ipcMain.handle('reading:milestones', (_e, opts = {}) => reading.listMilestones({ limit: asLimit(opts.limit, 100) }));

  ipcMain.handle('reading:milestones:check', () => reading.checkMilestones());

  // -------------------------------------------------------------- settings --

  ipcMain.handle('reading:settings:get', () => reading.getSettings());

  ipcMain.handle('reading:settings:update', (_e, patch = {}) => {
    const settings = reading.updateSettings(patch || {});
    // Lowering retention applies now, not at the next launch.
    try {
      reading.pruneEvents({ days: settings.eventRetentionDays });
    } catch (_) {
      /* pruning is housekeeping; a settings save must still succeed */
    }
    notify('reading:settings', settings);
    notify('reading:changed', { reason: 'settings' });
    return settings;
  });

  ipcMain.handle('reading:prune', (_e, opts = {}) => ({ removed: reading.pruneEvents({ days: opts.days }) }));

  // Introspection used by the acceptance harness and diagnostics panel.
  ipcMain.handle('reading:diagnostics', (_e, bookId) => {
    if (bookId != null) return { document: reading.documentState(asBookId(bookId)), pages: reading.pageReport(asBookId(bookId), { limit: 200 }) };
    return {
      settings: reading.getSettings(),
      lifetime: reading.lifetimeTotals(),
      sessions: reading.listSessions({ limit: 20 })
    };
  });

  return { channels: true };
}

module.exports = { registerReadingIpc, PERIODS };
