/* ============================================================================
   Reading intelligence store.

   SQLite-backed model for reading sessions, page activity, document progress,
   annotations observed while reading, goals and milestones.

   The write path is incremental: every heartbeat updates the session row, the
   page aggregate, the document aggregate and the day aggregate in one
   transaction. Nothing recomputes history from the event log, and no dashboard
   query walks raw events, so a library with years of activity still answers
   "how long did I read today?" with one indexed read.

   The read path is deliberately narrow. Features 06 and 07 are told to call
   this API rather than query `reading_*` tables, so there is exactly one
   definition of active time, pages read and a streak in the product.

   Nothing here touches Electron, the network or the DOM. File access is limited
   to the existing highlight/annotation sidecars, and only to join their text
   onto activity that is already recorded; no text is copied into reading_*.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

const { ensureReadingSchema, ANALYTICS_AUTHORITY } = require('./schema');
const M = require('./model');

const ANNOTATION_KINDS = Object.freeze(['highlight', 'note', 'annotation', 'bookmark']);

function newSessionId() {
  return `rs_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

function asIso(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function roundMs(value) {
  return Math.max(0, Math.round(Number(value) || 0));
}

function createReadingStore({
  db,
  booksDir = null,
  loadHighlights = null,
  loadAnnotations = null,
  now = () => new Date()
} = {}) {
  if (!db) throw new Error('createReadingStore needs a database');
  ensureReadingSchema(db);

  const statements = new Map();
  function stmt(sql) {
    const hit = statements.get(sql);
    if (hit) return hit;
    const prepared = db.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }

  function tx(fn) {
    return db.transaction(fn)();
  }

  // ------------------------------------------------------------------ books --

  function bookRow(bookId) {
    return stmt('SELECT id, title, author, page_count, subject, category, genre, format, source, origin, last_page FROM books WHERE id = ?')
      .get(Number(bookId)) || null;
  }

  function requireBook(bookId) {
    const book = bookRow(bookId);
    if (!book) throw new Error(`Book not found: ${bookId}`);
    return book;
  }

  function pageCountFor(bookId, fallback = 0) {
    if (Number(fallback) > 0) return Math.floor(Number(fallback));
    const book = bookRow(bookId);
    return book && Number(book.page_count) > 0 ? Math.floor(Number(book.page_count)) : 0;
  }

  // --------------------------------------------------------------- settings --

  function getSettings() {
    const row = stmt('SELECT value_json FROM reading_settings WHERE key = ?').get('settings');
    const stored = parseJson(row && row.value_json, {}) || {};
    return M.normalizeSettings(stored, M.DEFAULT_SETTINGS);
  }

  function updateSettings(patch = {}) {
    const next = M.normalizeSettings(patch, getSettings());
    stmt(`INSERT INTO reading_settings (key, value_json, updated_at) VALUES ('settings', ?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(JSON.stringify(next), asIso(now()));
    if (patch && patch.eventRetentionDays != null) pruneEvents({ days: next.eventRetentionDays });
    return next;
  }

  // ------------------------------------------------------------- documents --

  /**
   * The durable reading state for a book, created on first use.
   *
   * A library that predates this module gets its progress reconstructed from
   * what already exists (`reading_history` and `books.last_page`). That
   * reconstruction is labelled `source='history'` and records no duration: a
   * position is a fact, but a reading time derived from a position would be an
   * invention.
   */
  function ensureDocument(bookId, at = asIso(now())) {
    const id = Number(bookId);
    const existing = stmt('SELECT * FROM reading_document_stats WHERE book_id = ?').get(id);
    if (existing) return existing;
    const book = requireBook(id);
    const latest = stmt('SELECT page, recorded_at FROM reading_history WHERE book_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1').get(id);
    const page = latest && latest.page ? Number(latest.page) : (book.last_page ? Number(book.last_page) : null);
    const total = Number(book.page_count) || 0;
    const completed = total > 1 && page != null && page >= total;
    let status = 'unread';
    if (completed) status = 'completed';
    else if (page != null && page > 1) status = 'in_progress';
    else if (page != null && latest) status = 'started';
    stmt(`INSERT INTO reading_document_stats
            (book_id, status, progress_percent, progress_page, first_read_at, last_read_at,
             completed_at, manually_set, source, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
          ON CONFLICT(book_id) DO NOTHING`)
      .run(
        id,
        status,
        M.progressPercent(page, total),
        page,
        latest ? latest.recorded_at : null,
        latest ? latest.recorded_at : (book.last_page ? at : null),
        completed ? (latest ? latest.recorded_at : at) : null,
        latest ? 'history' : 'recorded',
        at
      );
    return stmt('SELECT * FROM reading_document_stats WHERE book_id = ?').get(id);
  }

  function mapDocument(row, book) {
    if (!row) return null;
    const total = book ? Number(book.page_count) || 0 : 0;
    const progressPage = row.progress_page == null ? null : Number(row.progress_page);
    return {
      bookId: Number(row.book_id),
      title: book ? book.title : null,
      author: book ? book.author : null,
      subject: book ? book.subject || book.category || book.genre || null : null,
      pageCount: total,
      status: row.status,
      progressPercent: Number(row.progress_percent) || 0,
      progressPage,
      progressLabel: total > 0 ? `${progressPage || 1} / ${total}` : progressPage ? `p. ${progressPage}` : 'not started',
      totalActiveMs: Number(row.total_active_ms) || 0,
      idleMs: Number(row.idle_ms) || 0,
      sessionCount: Number(row.session_count) || 0,
      pagesVisited: Number(row.pages_visited) || 0,
      pageTurns: Number(row.page_turns) || 0,
      firstReadAt: row.first_read_at || null,
      lastReadAt: row.last_read_at || null,
      completedAt: row.completed_at || null,
      archivedAt: row.archived_at || null,
      manuallySet: Boolean(row.manually_set),
      source: row.source || 'recorded'
    };
  }

  /**
   * Decide the status after real activity. A deliberate pause or archive yields
   * to actual reading; a completed document is not demoted by a revisit. The
   * completion check is page-based and independent of status.
   */
  function activityStatus(doc, { page, pageCount, activeMs = 0 }) {
    let current = doc.status;
    let manual = Boolean(doc.manually_set);
    if ((current === 'archived' || current === 'paused') && activeMs > 0) {
      current = 'in_progress';
      manual = false;
    }
    return {
      status: M.deriveStatus({ current, page, pageCount, activeMs, manual }),
      manual
    };
  }

  function touchDocument(bookId, {
    at,
    page = null,
    pageCount = 0,
    activeMs = 0,
    idleMs = 0,
    sessionDelta = 0,
    pageVisitDelta = 0,
    pageTurnDelta = 0,
    completed = false
  }) {
    const doc = ensureDocument(bookId, at);
    const total = pageCount || (bookRow(bookId) || {}).page_count || 0;
    const currentPage = page == null ? (doc.progress_page == null ? null : Number(doc.progress_page)) : M.normalizePage(page, total);
    const reachedEnd = completed || (Number(total) > 1 && currentPage != null && Number(currentPage) >= Number(total));
    const decision = activityStatus(doc, { page: currentPage, pageCount: total, activeMs });
    const status = reachedEnd ? 'completed' : decision.status;
    const percent = reachedEnd || status === 'completed' ? 1 : M.progressPercent(currentPage, total);
    const completedAt = status === 'completed' ? (doc.completed_at || at) : null;
    stmt(`UPDATE reading_document_stats SET
            status = ?,
            progress_percent = ?,
            progress_page = ?,
            total_active_ms = total_active_ms + ?,
            idle_ms = idle_ms + ?,
            session_count = session_count + ?,
            pages_visited = pages_visited + ?,
            page_turns = page_turns + ?,
            first_read_at = COALESCE(first_read_at, ?),
            last_read_at = ?,
            completed_at = COALESCE(?, completed_at),
            archived_at = CASE WHEN ? = 'archived' THEN COALESCE(archived_at, ?) ELSE NULL END,
            manually_set = ?,
            updated_at = ?
          WHERE book_id = ?`)
      .run(
        status,
        percent,
        currentPage,
        roundMs(activeMs),
        roundMs(idleMs),
        Math.trunc(Number(sessionDelta) || 0),
        Math.trunc(Number(pageVisitDelta) || 0),
        Math.trunc(Number(pageTurnDelta) || 0),
        at,
        at,
        completedAt,
        status,
        at,
        decision.manual ? 1 : 0,
        at,
        Number(bookId)
      );
    return stmt('SELECT * FROM reading_document_stats WHERE book_id = ?').get(bookId);
  }

  // -------------------------------------------------------------- day stats --

  function bumpDay(bookId, day, { at, activeMs = 0, idleMs = 0, sessionDelta = 0, pageVisitDelta = 0, pageTurnDelta = 0 }) {
    stmt(`INSERT INTO reading_day_stats
            (day, book_id, active_ms, idle_ms, sessions, pages_visited, page_turns, first_at, last_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(day, book_id) DO UPDATE SET
            active_ms = active_ms + excluded.active_ms,
            idle_ms = idle_ms + excluded.idle_ms,
            sessions = sessions + excluded.sessions,
            pages_visited = pages_visited + excluded.pages_visited,
            page_turns = page_turns + excluded.page_turns,
            first_at = COALESCE(first_at, excluded.first_at),
            last_at = excluded.last_at`)
      .run(
        day,
        Number(bookId),
        roundMs(activeMs),
        roundMs(idleMs),
        Math.trunc(Number(sessionDelta) || 0),
        Math.trunc(Number(pageVisitDelta) || 0),
        Math.trunc(Number(pageTurnDelta) || 0),
        at,
        at
      );
  }

  // ------------------------------------------------------------ event log --

  function addEvent({ sessionId = null, bookId, kind, page = null, at, activeMs = null, value = null, meta = null }) {
    stmt('INSERT INTO reading_events (session_id, book_id, kind, page, at, active_ms, value, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(sessionId, Number(bookId), kind, page == null ? null : Number(page), at, activeMs == null ? null : roundMs(activeMs), value, meta ? JSON.stringify(meta) : null);
  }

  function pruneEvents({ days } = {}) {
    const retention = Math.max(7, Number(days) || getSettings().eventRetentionDays);
    // Event age is measured against the store's clock so retention is testable
    // and so a clock correction does not silently delete a year of history.
    const cutoff = new Date(Date.parse(asIso(now())) - retention * M.DAY_MS).toISOString();
    return stmt('DELETE FROM reading_events WHERE at < ?').run(cutoff).changes;
  }

  // --------------------------------------------------------------- sessions --

  function sessionRow(sessionId) {
    return stmt('SELECT * FROM reading_sessions WHERE id = ?').get(String(sessionId)) || null;
  }

  function mapSession(row, book = null) {
    if (!row) return null;
    return {
      id: row.id,
      bookId: Number(row.book_id),
      title: book ? book.title : null,
      author: book ? book.author : null,
      tabId: row.tab_id || null,
      pane: row.pane == null ? null : Number(row.pane),
      workspaceId: row.workspace_id || null,
      startedAt: row.started_at,
      endedAt: row.ended_at || null,
      activeMs: Number(row.active_ms) || 0,
      idleMs: Number(row.idle_ms) || 0,
      startPage: row.start_page == null ? null : Number(row.start_page),
      endPage: row.end_page == null ? null : Number(row.end_page),
      pageCount: Number(row.page_count) || 0,
      pagesVisited: Number(row.pages_visited) || 0,
      pageTurns: Number(row.page_turns) || 0,
      progressStart: Number(row.progress_start) || 0,
      progressEnd: Number(row.progress_end) || 0,
      completed: Boolean(row.completed),
      day: row.day,
      state: row.state,
      closeReason: row.close_reason || null
    };
  }

  /** The current page's slice of a session, created on first visit. */
  function enterPage(session, page, at, { initial = false } = {}) {
    const target = M.normalizePage(page, session.page_count);
    const previous = stmt('SELECT * FROM reading_session_pages WHERE session_id = ? AND page = ?').get(session.id, target);
    const isNewInSession = !previous;
    const seenBefore = Boolean(stmt('SELECT 1 FROM reading_page_stats WHERE book_id = ? AND page = ?').get(session.book_id, target));
    stmt(`INSERT INTO reading_session_pages
            (session_id, book_id, page, dwell_ms, annotation_ms, visits, first_seq, first_at, last_at)
          VALUES (?, ?, ?, 0, 0, 1, (SELECT COUNT(*) FROM reading_session_pages WHERE session_id = ?), ?, ?)
          ON CONFLICT(session_id, page) DO UPDATE SET
            visits = visits + 1,
            last_at = excluded.last_at`)
      .run(session.id, session.book_id, target, session.id, at, at);
    stmt(`INSERT INTO reading_page_stats
            (book_id, page, active_ms, annotation_ms, annotation_views, visits, first_visited_at, last_visited_at, max_dwell_ms)
          VALUES (?, ?, 0, 0, 0, 1, ?, ?, 0)
          ON CONFLICT(book_id, page) DO UPDATE SET
            visits = visits + 1,
            last_visited_at = excluded.last_visited_at`)
      .run(session.book_id, target, at, at);
    const turns = initial ? 0 : 1;
    stmt(`UPDATE reading_sessions SET
            end_page = ?,
            pages_visited = (SELECT COUNT(*) FROM reading_session_pages WHERE session_id = ?),
            page_turns = page_turns + ?
          WHERE id = ?`)
      .run(target, session.id, turns, session.id);
    if (!seenBefore) {
      stmt('UPDATE reading_document_stats SET pages_visited = pages_visited + 1 WHERE book_id = ?').run(session.book_id);
    }
    if (!initial) {
      stmt('UPDATE reading_document_stats SET page_turns = page_turns + 1 WHERE book_id = ?').run(session.book_id);
    }
    if (isNewInSession) bumpDay(session.book_id, M.dayKey(at), { at, pageVisitDelta: 1, pageTurnDelta: initial ? 0 : 1 });
    addEvent({
      sessionId: session.id,
      bookId: session.book_id,
      kind: 'page-enter',
      page: target,
      at,
      meta: initial ? { initial: true } : null
    });
  }

  /**
   * Attribute active milliseconds to the page that was on screen. The same
   * milliseconds are written to the session page row, the lifetime page row,
   * the document and the day rollup in the caller's transaction.
   */
  function addPageTime(session, page, activeMs, at) {
    const ms = roundMs(activeMs);
    if (!ms || page == null) return;
    const target = M.normalizePage(page, session.page_count);
    stmt(`UPDATE reading_session_pages SET dwell_ms = dwell_ms + ?, last_at = ? WHERE session_id = ? AND page = ?`)
      .run(ms, at, session.id, target);
    const dwellRow = stmt('SELECT dwell_ms FROM reading_session_pages WHERE session_id = ? AND page = ?').get(session.id, target);
    const dwell = dwellRow ? Number(dwellRow.dwell_ms) || 0 : ms;
    stmt(`UPDATE reading_page_stats SET
            active_ms = active_ms + ?,
            last_visited_at = ?,
            max_dwell_ms = MAX(max_dwell_ms, ?)
          WHERE book_id = ? AND page = ?`)
      .run(ms, at, dwell, session.book_id, target);
  }

  function startSession({
    bookId,
    tabId = null,
    pane = null,
    page = 1,
    pageCount = 0,
    workspaceId = null,
    at = null
  } = {}) {
    return tx(() => {
      const book = requireBook(bookId);
      const timestamp = asIso(at || now());
      const total = pageCountFor(bookId, pageCount);
      const target = M.normalizePage(page, total);
      // The same pane showing the same document keeps its session: a tab switch
      // or a repaint is not a new reading session.
      const live = stmt(`SELECT * FROM reading_sessions
                         WHERE state = 'active' AND book_id = ? AND IFNULL(tab_id, '') = IFNULL(?, '') AND IFNULL(pane, -1) = IFNULL(?, -1)
                         ORDER BY started_at DESC LIMIT 1`).get(Number(bookId), tabId, pane);
      if (live) {
        // The renderer lost its map (reload, crash) while the main process still
        // had the session. Resume it, but start a fresh beat interval: the gap
        // between the last beat and this restart is not provably reading.
        stmt('UPDATE reading_sessions SET last_beat_at = ?, last_beat_active = 0 WHERE id = ?').run(timestamp, live.id);
        return { session: mapSession(sessionRow(live.id), book), resumed: true, document: mapDocument(ensureDocument(bookId, timestamp), book) };
      }
      if (tabId != null) {
        const stale = stmt(`SELECT id FROM reading_sessions WHERE state = 'active' AND IFNULL(tab_id, '') = IFNULL(?, '') AND IFNULL(pane, -1) = IFNULL(?, -1)`)
          .all(tabId, pane);
        for (const row of stale) endSessionInternal({ sessionId: row.id, reason: 'pane-switched', at: timestamp });
      }
      const id = newSessionId();
      stmt(`INSERT INTO reading_sessions
              (id, book_id, tab_id, pane, workspace_id, started_at, last_active_at, last_beat_at, last_beat_active,
               start_page, end_page, page_count, progress_start, progress_end, day, state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'active')`)
        .run(
          id,
          Number(bookId),
          tabId,
          pane == null ? null : Number(pane),
          workspaceId,
          timestamp,
          timestamp,
          timestamp,
          target,
          target,
          total,
          M.progressPercent(target, total),
          M.progressPercent(target, total),
          M.dayKey(timestamp)
        );
      const session = sessionRow(id);
      // The document row must exist before the first page is entered, or the
      // initial page would be counted against a row that is created afterwards.
      ensureDocument(bookId, timestamp);
      enterPage(session, target, timestamp, { initial: true });
      bumpDay(bookId, session.day, { at: timestamp, sessionDelta: 1 });
      const doc = touchDocument(bookId, { at: timestamp, page: target, pageCount: total });
      addEvent({ sessionId: id, bookId, kind: 'session-start', page: target, at: timestamp, value: M.progressPercent(target, total) });
      return { session: mapSession(sessionRow(id), book), resumed: false, document: mapDocument(doc, book) };
    });
  }

  function beat({ sessionId, active = true, page = null, at = null, meta = null } = {}) {
    return tx(() => {
      const session = sessionRow(sessionId);
      if (!session) return { ignored: true, reason: 'unknown-session' };
      if (session.state !== 'active') return { ignored: true, reason: 'closed', session: mapSession(session) };
      const settings = getSettings();
      const timestamp = asIso(at || now());
      const reference = session.last_beat_at || session.last_active_at || session.started_at;
      const rawGap = Date.parse(timestamp) - Date.parse(reference);
      const split = M.classifyGap({
        gapMs: rawGap,
        active: Boolean(active),
        idleThresholdMs: settings.idleThresholdMs
      });
      const previousPage = session.end_page == null ? Number(session.start_page) || 1 : Number(session.end_page);
      if (split.activeMs > 0) addPageTime(session, previousPage, split.activeMs, timestamp);
      if (page != null && M.normalizePage(page, session.page_count) !== previousPage) {
        enterPage(session, page, timestamp);
      }
      const currentPage = page == null ? previousPage : M.normalizePage(page, session.page_count);
      const total = pageCountFor(session.book_id, session.page_count);
      stmt(`UPDATE reading_sessions SET
              active_ms = active_ms + ?,
              idle_ms = idle_ms + ?,
              last_active_at = CASE WHEN ? > 0 THEN ? ELSE last_active_at END,
              last_beat_at = ?,
              last_beat_active = ?,
              end_page = ?,
              progress_end = ?
            WHERE id = ?`)
        .run(
          roundMs(split.activeMs),
          roundMs(split.idleMs),
          roundMs(split.activeMs),
          timestamp,
          timestamp,
          active ? 1 : 0,
          currentPage,
          M.progressPercent(currentPage, total),
          session.id
        );
      bumpDay(session.book_id, M.dayKey(timestamp), {
        at: timestamp,
        activeMs: split.activeMs,
        idleMs: split.idleMs
      });
      const doc = touchDocument(session.book_id, {
        at: timestamp,
        page: currentPage,
        pageCount: total,
        activeMs: split.activeMs,
        idleMs: split.idleMs
      });
      const latest = sessionRow(session.id);
      return {
        ignored: false,
        session: mapSession(latest, bookRow(session.book_id)),
        document: mapDocument(doc, bookRow(session.book_id)),
        activeMs: Number(latest.active_ms) || 0,
        idleMs: Number(latest.idle_ms) || 0,
        page: currentPage,
        gapMs: split.gapMs
      };
    });
  }

  function endSessionInternal({ sessionId, reason = 'closed', page = null, at = null, creditTail = false }) {
    const session = sessionRow(sessionId);
    if (!session || session.state !== 'active') return null;
    const settings = getSettings();
    const timestamp = asIso(at || now());
    if (creditTail && session.last_beat_at) {
      const gap = Date.parse(timestamp) - Date.parse(session.last_beat_at);
      const split = M.classifyGap({ gapMs: gap, active: Boolean(session.last_beat_active), idleThresholdMs: settings.idleThresholdMs });
      const tailPage = session.end_page == null ? session.start_page : session.end_page;
      if (split.activeMs > 0) addPageTime(session, tailPage, split.activeMs, timestamp);
      stmt('UPDATE reading_sessions SET active_ms = active_ms + ?, idle_ms = idle_ms + ? WHERE id = ?')
        .run(roundMs(split.activeMs), roundMs(split.idleMs), session.id);
      bumpDay(session.book_id, M.dayKey(timestamp), { at: timestamp, activeMs: split.activeMs, idleMs: split.idleMs });
    }
    const latest = sessionRow(session.id);
    const total = pageCountFor(latest.book_id, latest.page_count);
    const finalPage = page == null ? (latest.end_page == null ? latest.start_page : latest.end_page) : M.normalizePage(page, total);
    const completed = Number(total) > 1 && Number(finalPage) >= Number(total);
    const duration = Number(latest.active_ms) || 0;
    const progress = M.progressPercent(finalPage, total);
    stmt(`UPDATE reading_sessions SET
            ended_at = ?,
            state = 'closed',
            close_reason = ?,
            end_page = ?,
            completed = ?,
            progress_end = ?
          WHERE id = ?`)
      .run(timestamp, String(reason || 'closed'), finalPage, completed ? 1 : 0, progress, latest.id);
    const doc = touchDocument(latest.book_id, {
      at: timestamp,
      page: finalPage,
      pageCount: total,
      sessionDelta: 1,
      completed: completed || undefined
    });
    addEvent({
      sessionId: latest.id,
      bookId: latest.book_id,
      kind: 'session-end',
      page: finalPage,
      at: timestamp,
      activeMs: duration,
      value: progress,
      meta: { reason: String(reason || 'closed'), completed }
    });
    const book = bookRow(latest.book_id);
    const summary = mapSession(sessionRow(latest.id), book);
    summary.document = mapDocument(doc, book);
    return summary;
  }

  function endSession({ sessionId, reason = 'closed', page = null, at = null, creditTail = true } = {}) {
    return tx(() => {
      const summary = endSessionInternal({ sessionId, reason, page, at, creditTail });
      if (summary) checkMilestones({ at: asIso(at || now()) });
      return summary;
    });
  }

  /**
   * Close sessions left open by a crash or a quit that could not finish its
   * IPC call. No extra time is credited: the session ends at its last recorded
   * heartbeat, which is the last moment the main process can prove the reader
   * was there.
   */
  function recoverStaleSessions({ at = null } = {}) {
    const rows = stmt("SELECT * FROM reading_sessions WHERE state = 'active' ORDER BY started_at").all();
    const closed = [];
    for (const row of rows) {
      const endAt = row.last_beat_at || row.last_active_at || row.started_at;
      const summary = endSession({
        sessionId: row.id,
        reason: 'recovered',
        page: row.end_page || row.start_page,
        at: at && Date.parse(at) < Date.parse(endAt) ? endAt : (endAt || at),
        creditTail: false
      });
      if (summary) closed.push(summary);
    }
    return { closed: closed.length, sessions: closed };
  }

  /** Explicit page change outside the heartbeat, so a flip is recorded at once. */
  function visitPage({ sessionId, page, at = null } = {}) {
    // A flip is evidence of presence, so it is a beat at the new page: the same
    // idle split, page dwell, document and day updates happen as at a heartbeat.
    // Crediting the gap to the page just left is important; a page change used
    // to drop it entirely.
    return beat({ sessionId, page, active: true, at });
  }

  /** Close every open session. Used on suspend, lock and quit. */
  function closeAllSessions({ reason = 'app-inactive', at = null } = {}) {
    const rows = stmt("SELECT id FROM reading_sessions WHERE state = 'active'").all();
    let closed = 0;
    for (const row of rows) {
      const summary = endSession({ sessionId: row.id, reason, at, creditTail: true });
      if (summary) closed += 1;
    }
    return { closed };
  }

  // ------------------------------------------------------------ annotations --

  function observeAnnotations(bookId, kind, items = [], at = null) {
    const timestamp = asIso(at || now());
    const type = ANNOTATION_KINDS.includes(kind) ? kind : 'annotation';
    let observed = 0;
    tx(() => {
      requireBook(bookId);
      for (const item of Array.isArray(items) ? items : []) {
        if (!item) continue;
        const page = Number(item.page || (Array.isArray(item.segments) && item.segments[0] && item.segments[0].page) || 0);
        const sourceId = String(item.id || '').trim();
        if (!sourceId || page < 1) continue;
        const meta = JSON.stringify({
          type: item.type || null,
          style: item.style || null,
          color: item.color || null
        });
        stmt(`INSERT INTO reading_annotations (book_id, page, kind, source_id, meta_json, created_at, last_seen_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(book_id, kind, source_id) DO UPDATE SET
                last_seen_at = excluded.last_seen_at,
                page = excluded.page`)
          .run(Number(bookId), page, type, sourceId, meta, asIso(item.createdAt || item.created_at || timestamp), timestamp);
        observed += 1;
      }
    });
    return observed;
  }

  /**
   * Record that an annotation was looked at (enter) and, later, for how long
   * (leave). Revisit counts increment only on an explicit enter, never when a
   * save rewrites the same sidecar.
   */
  function recordAnnotation({
    sessionId = null,
    bookId = null,
    page = null,
    kind = 'highlight',
    sourceId = null,
    phase = 'enter',
    ms = 0,
    meta = null,
    at = null
  } = {}) {
    return tx(() => {
      const timestamp = asIso(at || now());
      const session = sessionId ? sessionRow(sessionId) : null;
      const id = Number(bookId || (session && session.book_id) || 0);
      if (!id) return { ignored: true, reason: 'no-book' };
      const book = requireBook(id);
      const target = M.normalizePage(page || (session && session.end_page) || 1, book.page_count);
      const type = ANNOTATION_KINDS.includes(kind) ? kind : 'annotation';
      if (phase === 'enter' || phase === 'observe') {
        const revisit = phase === 'enter' ? 1 : 0;
        stmt(`INSERT INTO reading_annotations (book_id, page, kind, source_id, meta_json, created_at, last_seen_at, revisit_count)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(book_id, kind, source_id) DO UPDATE SET
                last_seen_at = excluded.last_seen_at,
                revisit_count = revisit_count + ?`)
          .run(
            id,
            target,
            type,
            String(sourceId || `ad-hoc:${target}`),
            meta ? JSON.stringify(meta) : null,
            timestamp,
            timestamp,
            revisit,
            revisit
          );
        stmt(`INSERT INTO reading_page_stats (book_id, page, annotation_views, first_visited_at, last_visited_at)
              VALUES (?, ?, 1, ?, ?)
              ON CONFLICT(book_id, page) DO UPDATE SET
                annotation_views = annotation_views + 1,
                last_visited_at = excluded.last_visited_at`)
          .run(id, target, timestamp, timestamp);
        addEvent({
          sessionId: session ? session.id : null,
          bookId: id,
          kind: 'annotation',
          page: target,
          at: timestamp,
          meta: { phase, annotationKind: type, sourceId: sourceId ? String(sourceId) : null }
        });
        return { ignored: false, page: target, phase };
      }
      const spend = Math.min(roundMs(ms), 15 * M.MINUTE_MS);
      if (spend > 0) {
        stmt('UPDATE reading_page_stats SET annotation_ms = annotation_ms + ? WHERE book_id = ? AND page = ?')
          .run(spend, id, target);
        if (session) {
          stmt(`UPDATE reading_session_pages SET annotation_ms = annotation_ms + ? WHERE session_id = ? AND page = ?`)
            .run(spend, session.id, target);
        }
        addEvent({
          sessionId: session ? session.id : null,
          bookId: id,
          kind: 'annotation-engaged',
          page: target,
          at: timestamp,
          activeMs: spend,
          meta: { annotationKind: type, sourceId: sourceId ? String(sourceId) : null }
        });
      }
      return { ignored: false, page: target, phase, annotationMs: spend };
    });
  }

  // --------------------------------------------------------------- progress --

  function setProgress({ bookId, page = null, percent = null, status = null, at = null } = {}) {
    return tx(() => {
      const book = requireBook(bookId);
      const timestamp = asIso(at || now());
      const doc = ensureDocument(bookId, timestamp);
      const total = Number(book.page_count) || 0;
      const allowed = status && M.STATUSES.includes(status) ? status : null;
      let targetPage = page == null ? (percent == null ? doc.progress_page : M.progressPage(percent, total)) : M.normalizePage(page, total);
      if (targetPage == null) targetPage = 1;
      // Adjusting progress by hand is an explicit act, so it produces an active
      // state: the last page means completed, anything else means in progress.
      // Only an explicit `status` can ask for unread, paused or archived.
      let targetStatus = allowed || (Number(total) > 1 && targetPage >= Number(total) ? 'completed' : 'in_progress');
      if (targetStatus === 'completed' && page == null && percent == null && Number(total) > 0) targetPage = Number(total);
      let targetPercent = percent == null ? M.progressPercent(targetPage, total) : Math.max(0, Math.min(1, Number(percent) || 0));
      if (targetStatus === 'completed') targetPercent = 1;
      if (targetStatus === 'unread') {
        targetPage = 1;
        targetPercent = 0;
      }
      stmt(`UPDATE reading_document_stats SET
              status = ?,
              progress_percent = ?,
              progress_page = ?,
              manually_set = 1,
              source = 'manual',
              completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END,
              archived_at = CASE WHEN ? = 'archived' THEN ? ELSE NULL END,
              updated_at = ?
            WHERE book_id = ?`)
        .run(targetStatus, targetPercent, targetPage, targetStatus, timestamp, targetStatus, timestamp, timestamp, Number(bookId));
      addEvent({ bookId, kind: 'progress', page: targetPage, at: timestamp, value: targetPercent, meta: { status: targetStatus, manual: true } });
      if (targetStatus === 'completed') checkMilestones({ at: timestamp });
      return mapDocument(stmt('SELECT * FROM reading_document_stats WHERE book_id = ?').get(bookId), book);
    });
  }

  function documentState(bookId) {
    const book = requireBook(bookId);
    const doc = ensureDocument(bookId);
    const today = M.dayKey(now());
    const dayRow = stmt('SELECT active_ms FROM reading_day_stats WHERE day = ? AND book_id = ?').get(today, Number(bookId));
    const session = stmt("SELECT end_page FROM reading_sessions WHERE book_id = ? AND state = 'active' ORDER BY started_at DESC LIMIT 1").get(Number(bookId))
      || stmt('SELECT end_page FROM reading_sessions WHERE book_id = ? ORDER BY started_at DESC LIMIT 1').get(Number(bookId));
    const mapped = mapDocument(doc, book);
    mapped.todayActiveMs = dayRow ? Number(dayRow.active_ms) || 0 : 0;
    mapped.currentPage = session && session.end_page ? Number(session.end_page) : (doc.progress_page || 1);
    mapped.resumedAt = session && session.end_page ? doc.last_read_at : null;
    return mapped;
  }

  // ------------------------------------------------------------------ reads --

  /** Every tracked document, for the library list and the progress controls. */
  function listDocuments({ status = null, statuses = null, limit = 200, order = 'recent' } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const allowed = (statuses || (status ? [status] : [])).filter((s) => M.STATUSES.includes(s));
    const where = allowed.length ? `WHERE ds.status IN (${allowed.map(() => '?').join(', ')})` : '';
    const sort = order === 'progress'
      ? 'ds.progress_percent DESC, ds.last_read_at DESC'
      : order === 'time'
        ? 'ds.total_active_ms DESC'
        : 'ds.last_read_at DESC';
    const rows = stmt(`SELECT ds.*, b.title, b.author, b.page_count, b.subject, b.category, b.genre
                       FROM reading_document_stats ds
                       JOIN books b ON b.id = ds.book_id
                       ${where}
                       ORDER BY ${sort} LIMIT ?`).all(...allowed, cap);
    return rows.map((row) => mapDocument(row, row));
  }

  function listSessions({ bookId = null, from = null, to = null, limit = 100, includeActive = true } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || 100, 2000));
    const where = [];
    const params = [];
    if (bookId != null) {
      where.push('s.book_id = ?');
      params.push(Number(bookId));
    }
    if (from) {
      where.push('s.started_at >= ?');
      params.push(asIso(from));
    }
    if (to) {
      where.push('s.started_at <= ?');
      params.push(asIso(to));
    }
    if (!includeActive) where.push("s.state != 'active'");
    const rows = stmt(`SELECT s.*, b.title, b.author FROM reading_sessions s
                       JOIN books b ON b.id = s.book_id
                       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                       ORDER BY s.started_at DESC LIMIT ?`)
      .all(...params, cap);
    return rows.map((row) => mapSession(row, { title: row.title, author: row.author }));
  }

  function dailyActivity({ days = 90, from = null, to = null } = {}) {
    const today = M.dayKey(now());
    const span = Math.max(1, Math.min(Number(days) || 90, 3650));
    const requestedFrom = from ? M.dayKey(from) : M.addDays(today, -(span - 1));
    const toDay = to ? M.dayKey(to) : today;
    // A date range far in the past still returns a bounded series; filling ten
    // years of zero rows would stall the dashboard for no information.
    const fromDay = M.daysBetween(requestedFrom, toDay) > 3650 ? M.addDays(toDay, -3650) : requestedFrom;
    const rows = stmt(`SELECT day,
                              SUM(active_ms) AS active_ms,
                              SUM(idle_ms) AS idle_ms,
                              SUM(sessions) AS sessions,
                              SUM(pages_visited) AS pages_visited,
                              SUM(page_turns) AS page_turns,
                              COUNT(DISTINCT book_id) AS documents
                       FROM reading_day_stats
                       WHERE day >= ? AND day <= ?
                       GROUP BY day ORDER BY day`).all(fromDay, toDay);
    const byDay = new Map(rows.map((row) => [row.day, row]));
    const series = [];
    for (let day = fromDay; M.daysBetween(day, toDay) >= 0; day = M.addDays(day, 1)) {
      const row = byDay.get(day);
      series.push({
        day,
        activeMs: row ? Number(row.active_ms) || 0 : 0,
        idleMs: row ? Number(row.idle_ms) || 0 : 0,
        sessions: row ? Number(row.sessions) || 0 : 0,
        pagesRead: row ? Number(row.pages_visited) || 0 : 0,
        pageTurns: row ? Number(row.page_turns) || 0 : 0,
        documents: row ? Number(row.documents) || 0 : 0
      });
    }
    return series;
  }

  function timeline({ from = null, to = null, limit = 200 } = {}) {
    const cap = Math.max(1, Math.min(Number(limit) || 200, 2000));
    const params = [];
    const where = [];
    if (from) {
      where.push('d.day >= ?');
      params.push(M.dayKey(from));
    }
    if (to) {
      where.push('d.day <= ?');
      params.push(M.dayKey(to));
    }
    const rows = stmt(`SELECT d.*, b.title, b.author, b.page_count,
                              ds.status, ds.progress_percent, ds.progress_page, ds.completed_at
                       FROM reading_day_stats d
                       JOIN books b ON b.id = d.book_id
                       LEFT JOIN reading_document_stats ds ON ds.book_id = d.book_id
                       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                       ORDER BY d.day DESC, d.active_ms DESC LIMIT ?`).all(...params, cap);
    const days = [];
    const index = new Map();
    for (const row of rows) {
      let bucket = index.get(row.day);
      if (!bucket) {
        bucket = { day: row.day, activeMs: 0, idleMs: 0, sessions: 0, entries: [] };
        index.set(row.day, bucket);
        days.push(bucket);
      }
      const entry = {
        bookId: Number(row.book_id),
        title: row.title,
        author: row.author,
        page: row.progress_page || null,
        pageCount: Number(row.page_count) || 0,
        activeMs: Number(row.active_ms) || 0,
        idleMs: Number(row.idle_ms) || 0,
        sessions: Number(row.sessions) || 0,
        pagesVisited: Number(row.pages_visited) || 0,
        pageTurns: Number(row.page_turns) || 0,
        lastAt: row.last_at,
        status: row.status || 'unread',
        progressPercent: Number(row.progress_percent) || 0,
        completedAt: row.completed_at || null
      };
      bucket.activeMs += entry.activeMs;
      bucket.idleMs += entry.idleMs;
      bucket.sessions += entry.sessions;
      bucket.entries.push(entry);
    }
    return days;
  }

  function totalsForRange({ from = null, to = null, subject = null, bookId = null } = {}) {
    const where = [];
    const params = [];
    if (from) {
      where.push('s.started_at >= ?');
      params.push(asIso(from));
    }
    if (to) {
      where.push('s.started_at <= ?');
      params.push(asIso(to));
    }
    if (bookId != null) {
      where.push('s.book_id = ?');
      params.push(Number(bookId));
    }
    if (subject) {
      where.push("IFNULL(NULLIF(b.subject, ''), IFNULL(NULLIF(b.category, ''), IFNULL(NULLIF(b.genre, ''), 'Unfiled'))) = ?");
      params.push(subject);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const base = stmt(`SELECT IFNULL(SUM(s.active_ms), 0) AS active_ms,
                              IFNULL(SUM(s.idle_ms), 0) AS idle_ms,
                              COUNT(*) AS sessions,
                              IFNULL(SUM(s.page_turns), 0) AS page_turns,
                              COUNT(DISTINCT s.book_id) AS documents
                       FROM reading_sessions s
                       JOIN books b ON b.id = s.book_id
                       ${clause}`).get(...params);
    const pages = stmt(`SELECT COUNT(*) AS pages_read,
                               IFNULL(SUM(sp.visits), 0) AS page_visits
                        FROM reading_session_pages sp
                        JOIN reading_sessions s ON s.id = sp.session_id
                        JOIN books b ON b.id = s.book_id
                        ${clause}`).get(...params);
    // Active days are counted from the day rollup, not from sessions, so a
    // session that crossed midnight contributes to both days it was read on.
    const dayWhere = [];
    const dayParams = [];
    if (from) {
      dayWhere.push('d.first_at >= ?');
      dayParams.push(asIso(from));
    }
    if (to) {
      dayWhere.push('d.first_at <= ?');
      dayParams.push(asIso(to));
    }
    if (bookId != null) {
      dayWhere.push('d.book_id = ?');
      dayParams.push(Number(bookId));
    }
    if (subject) {
      dayWhere.push("IFNULL(NULLIF(b.subject, ''), IFNULL(NULLIF(b.category, ''), IFNULL(NULLIF(b.genre, ''), 'Unfiled'))) = ?");
      dayParams.push(subject);
    }
    const activeDays = stmt(`SELECT COUNT(*) AS days FROM (
                               SELECT d.day FROM reading_day_stats d
                               JOIN books b ON b.id = d.book_id
                               ${dayWhere.length ? `WHERE ${dayWhere.join(' AND ')}` : ''}
                               GROUP BY d.day
                               HAVING SUM(d.active_ms) > 0
                             )`).get(...dayParams);
    return {
      activeMs: Number(base.active_ms) || 0,
      idleMs: Number(base.idle_ms) || 0,
      sessions: Number(base.sessions) || 0,
      pageTurns: Number(base.page_turns) || 0,
      documents: Number(base.documents) || 0,
      pagesRead: Number(pages.pages_read) || 0,
      pageVisits: Number(pages.page_visits) || 0,
      activeDays: Number(activeDays.days) || 0
    };
  }

  function lifetimeTotals() {
    const base = stmt(`SELECT IFNULL(SUM(active_ms), 0) AS active_ms,
                              IFNULL(SUM(idle_ms), 0) AS idle_ms,
                              COUNT(*) AS sessions,
                              IFNULL(SUM(page_turns), 0) AS page_turns
                       FROM reading_sessions`).get();
    const pages = stmt('SELECT COUNT(*) AS pages_read, IFNULL(SUM(visits), 0) AS page_visits FROM reading_session_pages').get();
    const docs = stmt(`SELECT
                         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
                         SUM(CASE WHEN status IN ('started', 'in_progress', 'paused') THEN 1 ELSE 0 END) AS in_progress,
                         SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived,
                         COUNT(*) AS tracked
                       FROM reading_document_stats`).get();
    return {
      activeMs: Number(base.active_ms) || 0,
      idleMs: Number(base.idle_ms) || 0,
      sessions: Number(base.sessions) || 0,
      pageTurns: Number(base.page_turns) || 0,
      pagesRead: Number(pages.pages_read) || 0,
      pageVisits: Number(pages.page_visits) || 0,
      documents: Number(docs.tracked) || 0,
      completedDocuments: Number(docs.completed) || 0,
      inProgressDocuments: Number(docs.in_progress) || 0,
      archivedDocuments: Number(docs.archived) || 0,
      totalHours: M.hours(base.active_ms)
    };
  }

  function streakForRange(daily, settings) {
    const minActive = settings.streakMode === 'daily-goal'
      ? Math.max(0, settings.dailyGoalMinutes * M.MINUTE_MS)
      : settings.minActiveMsPerDay;
    return M.computeStreak({ days: daily, today: M.dayKey(now()), minActiveMs: minActive });
  }

  function weeklySeries(daily) {
    const buckets = new Map();
    for (const row of daily) {
      const key = M.isoWeekKey(M.parseDayKey(row.day));
      if (!key) continue;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { week: key, from: row.day, to: row.day, activeMs: 0, idleMs: 0, sessions: 0, pagesRead: 0, documents: 0 };
        buckets.set(key, bucket);
      }
      bucket.from = bucket.from < row.day ? bucket.from : row.day;
      bucket.to = bucket.to > row.day ? bucket.to : row.day;
      bucket.activeMs += row.activeMs;
      bucket.idleMs += row.idleMs;
      bucket.sessions += row.sessions;
      bucket.pagesRead += row.pagesRead;
      bucket.documents = Math.max(bucket.documents, row.documents);
    }
    return [...buckets.values()].sort((a, b) => (a.week < b.week ? -1 : 1));
  }

  function listGoals({ activeOnly = false } = {}) {
    const rows = stmt(`SELECT * FROM reading_goals ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY active DESC, created_at DESC`).all();
    return rows.map((row) => ({
      id: Number(row.id),
      scope: row.scope,
      subject: row.subject || null,
      bookId: row.book_id == null ? null : Number(row.book_id),
      metric: row.metric,
      period: row.period,
      target: Number(row.target) || 0,
      startsOn: row.starts_on,
      active: Boolean(row.active),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  function saveGoal(input = {}) {
    const existing = input.id != null
      ? stmt('SELECT starts_on FROM reading_goals WHERE id = ?').get(Number(input.id))
      : null;
    const goal = M.sanitizeGoal({
      ...input,
      startsOn: input.startsOn || (existing && existing.starts_on) || M.dayKey(now())
    });
    if (goal.scope === 'book' && goal.bookId == null) throw new Error('a document goal needs a book id');
    if (goal.scope === 'subject' && !goal.subject) throw new Error('a subject goal needs a subject');
    return tx(() => {
      if (goal.scope === 'book') requireBook(goal.bookId);
      const timestamp = asIso(now());
      if (input.id != null) {
        stmt(`UPDATE reading_goals SET scope = ?, subject = ?, book_id = ?, metric = ?, period = ?, target = ?, starts_on = ?, active = ?, updated_at = ? WHERE id = ?`)
          .run(goal.scope, goal.subject, goal.bookId, goal.metric, goal.period, goal.target, goal.startsOn, goal.active, timestamp, Number(input.id));
        return listGoals().find((row) => row.id === Number(input.id)) || null;
      }
      const info = stmt(`INSERT INTO reading_goals (scope, subject, book_id, metric, period, target, starts_on, active, created_at, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(goal.scope, goal.subject, goal.bookId, goal.metric, goal.period, goal.target, goal.startsOn, goal.active, timestamp, timestamp);
      return listGoals().find((row) => row.id === Number(info.lastInsertRowid)) || null;
    });
  }

  function deleteGoal(id) {
    return stmt('DELETE FROM reading_goals WHERE id = ?').run(Number(id)).changes > 0;
  }

  function goalWithProgress(goal, atDate = now()) {
    const range = M.goalPeriodRange(goal.period, atDate);
    const totals = totalsForRange({
      from: range.from,
      to: range.to,
      subject: goal.scope === 'subject' ? goal.subject : null,
      bookId: goal.scope === 'book' ? goal.bookId : null
    });
    return { ...M.goalProgress(goal, totals), periodFrom: range.fromDay, periodTo: range.toDay, totals };
  }

  function listMilestones({ limit = 100 } = {}) {
    return stmt('SELECT kind, threshold, achieved_at, meta_json FROM reading_milestones ORDER BY achieved_at DESC, id DESC LIMIT ?')
      .all(Math.max(1, Math.min(Number(limit) || 100, 1000)))
      .map((row) => ({
        kind: row.kind,
        threshold: Number(row.threshold) || 0,
        achievedAt: row.achieved_at,
        meta: parseJson(row.meta_json, null)
      }));
  }

  function checkMilestones({ at = null } = {}) {
    const timestamp = asIso(at || now());
    const totals = lifetimeTotals();
    const allDays = stmt('SELECT day, SUM(active_ms) AS active_ms FROM reading_day_stats GROUP BY day ORDER BY day').all()
      .map((row) => ({ day: row.day, activeMs: Number(row.active_ms) || 0 }));
    const settings = getSettings();
    const streak = M.computeStreak({
      days: allDays,
      today: M.dayKey(timestamp),
      minActiveMs: settings.streakMode === 'daily-goal' ? settings.dailyGoalMinutes * M.MINUTE_MS : settings.minActiveMsPerDay
    });
    const achieved = new Set(stmt('SELECT kind, threshold FROM reading_milestones').all().map((row) => `${row.kind}:${row.threshold}`));
    const reached = M.milestonesCrossed({ ...totals, longestStreak: streak.longest }, achieved);
    const created = [];
    for (const item of reached) {
      const info = stmt('INSERT OR IGNORE INTO reading_milestones (kind, threshold, achieved_at, meta_json) VALUES (?, ?, ?, ?)')
        .run(item.kind, item.threshold, timestamp, JSON.stringify({ value: totals.totalHours || null }));
      if (info.changes > 0) created.push({ ...item, achievedAt: timestamp });
    }
    return created;
  }

  function pageReport(bookId, { sessionId = null, limit = 5000 } = {}) {
    const book = requireBook(bookId);
    const pages = stmt('SELECT * FROM reading_page_stats WHERE book_id = ? ORDER BY page LIMIT ?')
      .all(Number(bookId), Math.max(1, Math.min(Number(limit) || 5000, 20000)))
      .map((row) => ({
        page: Number(row.page),
        activeMs: Number(row.active_ms) || 0,
        annotationMs: Number(row.annotation_ms) || 0,
        annotationViews: Number(row.annotation_views) || 0,
        visits: Number(row.visits) || 0,
        revisited: Number(row.visits) > 1,
        firstVisitedAt: row.first_visited_at,
        lastVisitedAt: row.last_visited_at,
        maxDwellMs: Number(row.max_dwell_ms) || 0
      }));
    const session = sessionId
      ? sessionRow(sessionId)
      : stmt('SELECT * FROM reading_sessions WHERE book_id = ? ORDER BY started_at DESC LIMIT 1').get(Number(bookId));
    let sequence = [];
    let skipped = [];
    if (session) {
      sequence = stmt('SELECT page, visits, first_seq, dwell_ms, annotation_ms FROM reading_session_pages WHERE session_id = ? ORDER BY first_seq, first_at')
        .all(session.id)
        .map((row) => ({
          page: Number(row.page),
          visits: Number(row.visits) || 0,
          order: Number(row.first_seq) || 0,
          dwellMs: Number(row.dwell_ms) || 0,
          annotationMs: Number(row.annotation_ms) || 0
        }));
      skipped = M.skippedPages(sequence.map((row) => row.page));
    }
    const annotationPages = stmt('SELECT page, COUNT(*) AS count, SUM(revisit_count) AS revisits FROM reading_annotations WHERE book_id = ? GROUP BY page ORDER BY page')
      .all(Number(bookId))
      .map((row) => ({ page: Number(row.page), count: Number(row.count) || 0, revisits: Number(row.revisits) || 0 }));
    return {
      bookId: Number(bookId),
      title: book.title,
      pageCount: Number(book.page_count) || 0,
      pages,
      sessionId: session ? session.id : null,
      sequence,
      skipped,
      annotationPages
    };
  }

  // -------------------------------------------------------------- highlight --

  function highlightFiles() {
    if (!booksDir) return { highlights: [], annotations: [] };
    let entries = [];
    try {
      entries = fs.readdirSync(booksDir);
    } catch (_) {
      return { highlights: [], annotations: [] };
    }
    const highlights = [];
    const annotations = [];
    for (const name of entries) {
      const highlight = /^(\d+)\.highlights\.json$/.exec(name);
      if (highlight) highlights.push(Number(highlight[1]));
      const annotation = /^(\d+)\.annotations\.json$/.exec(name);
      if (annotation) annotations.push(Number(annotation[1]));
    }
    return { highlights, annotations };
  }

  function annotationPage(item) {
    const direct = Number(item && item.page);
    if (Number.isFinite(direct) && direct >= 1) return direct;
    const segments = item && Array.isArray(item.segments) ? item.segments : [];
    const first = segments.find((seg) => seg && Number(seg.page) >= 1);
    return first ? Number(first.page) : null;
  }

  /**
   * All highlights and notes across the library, newest first.
   *
   * The content is read from the existing sidecars at query time. It is not
   * copied into `reading_annotations`, so editing or deleting a highlight in
   * the reader is immediately reflected here and there is no second copy to
   * fall out of date.
   */
  function listHighlights({ bookId = null, query = '', kind = null, limit = 500, since = null } = {}) {
    if (!booksDir) return { items: [], total: 0, sources: { highlights: 0, notes: 0 } };
    const needle = String(query || '').trim().toLowerCase();
    const files = highlightFiles();
    const highlightIds = new Set(files.highlights);
    const annotationIds = new Set(files.annotations);
    const ids = bookId != null ? [Number(bookId)] : [...new Set([...highlightIds, ...annotationIds])];
    const items = [];
    const titleCache = new Map();
    const titleFor = (id) => {
      if (titleCache.has(id)) return titleCache.get(id);
      const row = bookRow(id);
      titleCache.set(id, row ? row.title : null);
      return titleCache.get(id);
    };
    const allowed = kind == null ? null : String(kind);
    for (const id of ids) {
      if (!bookRow(id)) continue;
      if (highlightIds.has(id) && loadHighlights && (!allowed || allowed === 'highlight')) {
        let list = [];
        try {
          list = loadHighlights(id, booksDir) || [];
        } catch (_) {
          list = [];
        }
        for (const h of list) {
          const page = annotationPage(h);
          if (!page) continue;
          const text = String(h.text || (h.segments && h.segments[0] && h.segments[0].text) || '');
          const createdAt = h.createdAt || h.created_at || h.updatedAt || null;
          if (since && createdAt && Date.parse(createdAt) < Date.parse(since)) continue;
          if (needle && !`${text} ${titleFor(id) || ''}`.toLowerCase().includes(needle)) continue;
          items.push({
            id: String(h.id || `${id}:${page}:${items.length}`),
            bookId: id,
            title: titleFor(id),
            page,
            kind: 'highlight',
            text,
            color: h.color || null,
            style: h.style || null,
            createdAt,
            updatedAt: h.updatedAt || createdAt
          });
        }
      }
      if (annotationIds.has(id) && loadAnnotations && (!allowed || allowed === 'note' || allowed === 'annotation')) {
        let list = [];
        try {
          list = loadAnnotations(id, booksDir) || [];
        } catch (_) {
          list = [];
        }
        const records = Array.isArray(list) ? list : (list && Array.isArray(list.annotations) ? list.annotations : []);
        for (const a of records) {
          const page = annotationPage(a);
          if (!page) continue;
          const isNote = a.type === 'sticky' || a.type === 'handwriting';
          const type = isNote ? 'note' : 'annotation';
          if (allowed && allowed !== type) continue;
          const text = String(a.text || (a.data && a.data.text) || a.content || '');
          if (!text) continue;
          const createdAt = a.createdAt || a.created_at || a.updatedAt || null;
          if (since && createdAt && Date.parse(createdAt) < Date.parse(since)) continue;
          if (needle && !`${text} ${titleFor(id) || ''}`.toLowerCase().includes(needle)) continue;
          items.push({
            id: String(a.id || `${id}:${page}:${items.length}`),
            bookId: id,
            title: titleFor(id),
            page,
            kind: type,
            text,
            color: a.color || null,
            style: a.type || null,
            createdAt,
            updatedAt: a.updatedAt || createdAt
          });
        }
      }
    }
    items.sort((a, b) => {
      const at = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bt = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bt - at;
    });
    const cap = Math.max(1, Math.min(Number(limit) || 500, 5000));
    return {
      items: items.slice(0, cap),
      total: items.length,
      sources: {
        highlights: items.filter((item) => item.kind === 'highlight').length,
        notes: items.filter((item) => item.kind !== 'highlight').length
      }
    };
  }

  // ---------------------------------------------------------------- stats ----

  function stats({ period = 'month', from = null, to = null, now: at = null } = {}) {
    const atDate = at ? new Date(at) : now();
    const range = from || to
      ? { from: from ? asIso(from) : new Date(0).toISOString(), to: to ? asIso(to) : atDate.toISOString(), fromDay: M.dayKey(from || 0), toDay: M.dayKey(to || atDate) }
      : M.periodRange(period, atDate);
    const settings = getSettings();
    const totals = totalsForRange({ from: range.from, to: range.to });
    const isAll = period === 'all' && !from && !to;
    // "All time" totals are lifetime, but the daily series still needs a
    // bounded window: a chart of 20 years of empty days is not a chart.
    const firstActivity = stmt("SELECT MIN(day) AS day FROM reading_day_stats WHERE active_ms > 0").get();
    const firstDay = firstActivity && firstActivity.day ? firstActivity.day : M.dayKey(atDate);
    const chartFromDay = isAll ? M.addDays(M.dayKey(atDate), -364) : range.fromDay;
    const dailyFromDay = isAll && firstDay > chartFromDay ? firstDay : chartFromDay;
    const spanDays = isAll ? Math.max(1, M.daysBetween(firstDay, M.dayKey(atDate)) + 1) : M.rangeDayCount(range.fromDay, range.toDay);
    const activeDays = totals.activeDays;
    const daily = dailyActivity({ from: dailyFromDay, to: range.toDay });
    const allDays = stmt('SELECT day, SUM(active_ms) AS active_ms FROM reading_day_stats GROUP BY day ORDER BY day')
      .all()
      .map((row) => ({ day: row.day, activeMs: Number(row.active_ms) || 0 }));
    const streak = streakForRange(allDays, settings);
    const lifetime = lifetimeTotals();
    const mostRead = stmt(`SELECT s.book_id, b.title, b.author, b.subject, b.category, b.genre,
                                  SUM(s.active_ms) AS active_ms, COUNT(*) AS sessions,
                                  MAX(s.ended_at) AS last_at,
                                  ds.status, ds.progress_percent, ds.progress_page, b.page_count
                           FROM reading_sessions s
                           JOIN books b ON b.id = s.book_id
                           LEFT JOIN reading_document_stats ds ON ds.book_id = s.book_id
                           WHERE s.started_at >= ? AND s.started_at <= ?
                           GROUP BY s.book_id
                           ORDER BY active_ms DESC LIMIT 10`).all(range.from, range.to)
      .map((row) => ({
        bookId: Number(row.book_id),
        title: row.title,
        author: row.author,
        subject: row.subject || row.category || row.genre || null,
        activeMs: Number(row.active_ms) || 0,
        sessions: Number(row.sessions) || 0,
        lastReadAt: row.last_at,
        status: row.status || 'unread',
        progressPercent: Number(row.progress_percent) || 0,
        progressPage: row.progress_page == null ? null : Number(row.progress_page),
        pageCount: Number(row.page_count) || 0
      }));
    const mostRevisited = stmt(`SELECT ps.book_id, b.title, ps.page, ps.visits, ps.active_ms, ps.annotation_ms
                                FROM reading_page_stats ps
                                JOIN books b ON b.id = ps.book_id
                                WHERE ps.visits > 1
                                ORDER BY ps.visits DESC, ps.active_ms DESC LIMIT 20`).all()
      .map((row) => ({
        bookId: Number(row.book_id),
        title: row.title,
        page: Number(row.page),
        visits: Number(row.visits) || 0,
        activeMs: Number(row.active_ms) || 0,
        annotationMs: Number(row.annotation_ms) || 0
      }));
    const bySubject = stmt(`SELECT IFNULL(NULLIF(b.subject, ''), IFNULL(NULLIF(b.category, ''), IFNULL(NULLIF(b.genre, ''), 'Unfiled'))) AS subject,
                                   SUM(s.active_ms) AS active_ms,
                                   COUNT(DISTINCT s.book_id) AS documents,
                                   COUNT(*) AS sessions
                            FROM reading_sessions s
                            JOIN books b ON b.id = s.book_id
                            WHERE s.started_at >= ? AND s.started_at <= ?
                            GROUP BY subject ORDER BY active_ms DESC`).all(range.from, range.to)
      .map((row) => ({
        subject: row.subject,
        activeMs: Number(row.active_ms) || 0,
        documents: Number(row.documents) || 0,
        sessions: Number(row.sessions) || 0
      }));
    const abandonedBefore = new Date(atDate.getTime() - settings.abandonedAfterDays * M.DAY_MS).toISOString();
    const abandoned = stmt(`SELECT ds.book_id, b.title, b.author, ds.status, ds.progress_percent, ds.progress_page,
                                   b.page_count, ds.last_read_at, ds.total_active_ms
                            FROM reading_document_stats ds
                            JOIN books b ON b.id = ds.book_id
                            WHERE ds.status IN ('started', 'in_progress', 'paused')
                              AND IFNULL(ds.last_read_at, ds.first_read_at) <= ?
                            ORDER BY ds.last_read_at DESC LIMIT 25`).all(abandonedBefore)
      .map((row) => ({
        bookId: Number(row.book_id),
        title: row.title,
        author: row.author,
        status: row.status,
        progressPercent: Number(row.progress_percent) || 0,
        progressPage: row.progress_page == null ? null : Number(row.progress_page),
        pageCount: Number(row.page_count) || 0,
        lastReadAt: row.last_read_at,
        totalActiveMs: Number(row.total_active_ms) || 0
      }));
    const completed = stmt(`SELECT ds.book_id, b.title, b.author, b.page_count, ds.completed_at, ds.total_active_ms
                            FROM reading_document_stats ds
                            JOIN books b ON b.id = ds.book_id
                            WHERE ds.status = 'completed'
                            ORDER BY ds.completed_at DESC LIMIT 50`).all()
      .map((row) => ({
        bookId: Number(row.book_id),
        title: row.title,
        author: row.author,
        pageCount: Number(row.page_count) || 0,
        completedAt: row.completed_at,
        totalActiveMs: Number(row.total_active_ms) || 0
      }));
    const goals = listGoals({ activeOnly: true }).map((goal) => goalWithProgress(goal, atDate));
    const today = daily.find((row) => row.day === M.dayKey(atDate)) || { activeMs: 0, pagesRead: 0, sessions: 0, documents: 0 };
    return {
      range: { period, from: range.from, to: range.to, fromDay: range.fromDay, toDay: range.toDay, days: spanDays, chartFromDay: dailyFromDay },
      authority: ANALYTICS_AUTHORITY,
      totals: {
        ...totals,
        hours: M.hours(totals.activeMs),
        idleHours: M.hours(totals.idleMs),
        activeDays,
        completionRate: lifetime.documents > 0 ? Math.round((lifetime.completedDocuments / lifetime.documents) * 10000) / 10000 : 0
      },
      averages: {
        sessionMs: totals.sessions > 0 ? Math.round(totals.activeMs / totals.sessions) : 0,
        pagesPerSession: totals.sessions > 0 ? Math.round((totals.pagesRead / totals.sessions) * 100) / 100 : 0,
        pagesPerHour: M.readingSpeed(totals.pagesRead, totals.activeMs),
        frequency: Math.round((activeDays / spanDays) * 10000) / 10000,
        sessionsPerWeek: Math.round((totals.sessions / (spanDays / 7)) * 100) / 100
      },
      today: { ...today, day: M.dayKey(atDate), softCapMinutes: settings.dailySoftCapMinutes },
      daily,
      weekly: weeklySeries(daily),
      mostRead,
      mostRevisited,
      bySubject,
      abandoned,
      completed,
      streak: { ...streak, definition: settings.streakMode, dailyGoalMinutes: settings.dailyGoalMinutes },
      milestones: listMilestones({ limit: 50 }),
      goals,
      lifetime: {
        ...lifetime,
        activeDays: allDays.filter((row) => row.activeMs > 0).length
      },
      settings
    };
  }

  return {
    // settings
    getSettings,
    updateSettings,
    // sessions
    startSession,
    beat,
    endSession,
    recoverStaleSessions,
    visitPage,
    closeAllSessions,
    // pages / progress
    documentState,
    ensureDocument,
    listDocuments,
    setProgress,
    pageReport,
    // annotations
    observeAnnotations,
    recordAnnotation,
    listHighlights,
    // reads
    listSessions,
    dailyActivity,
    timeline,
    totalsForRange,
    lifetimeTotals,
    stats,
    // goals and milestones
    listGoals,
    saveGoal,
    deleteGoal,
    goalWithProgress,
    listMilestones,
    checkMilestones,
    // maintenance
    pruneEvents,
    // introspection for tests and diagnostics
    _session: sessionRow
  };
}

module.exports = { createReadingStore };
