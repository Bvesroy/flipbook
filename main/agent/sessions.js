/**
 * main/agent/sessions.js
 *
 * Agent workspaces.
 *
 * A session is an identity plus a permission ceiling: which agent is talking,
 * what it is allowed to do, what it has already done, and how much of it. The
 * ceiling can only ever *narrow* the operator's global setting — a session that
 * asks for `full` while the app is in `read-only` gets `read-only`.
 *
 * Sessions are persisted so an operation log line written yesterday can still be
 * attributed to the agent that wrote it, and they carry a `revision` so two
 * concurrent clients updating the same session get a conflict instead of a race.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PROFILE_RANK = { 'read-only': 1, 'read-write': 2, full: 3 };

function newSessionId() {
  return `ags_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function narrow(globalMode, requested) {
  const g = PROFILE_RANK[globalMode] || 1;
  const r = PROFILE_RANK[requested] || g;
  const chosen = Math.min(g, r);
  return Object.keys(PROFILE_RANK).find((key) => PROFILE_RANK[key] === chosen) || 'read-only';
}

/**
 * @param {object} options
 * @param {string} options.dir        directory sessions.json lives in
 * @param {Function} options.mode     () => current global permission mode
 * @param {object} options.events     event bus
 */
function createSessionManager({ dir, mode = () => 'read-only', events = null, log = () => {}, persist = true } = {}) {
  const file = path.join(dir, 'sessions.json');
  const sessions = new Map();
  let loaded = false;

  function load() {
    if (loaded || !persist) return;
    loaded = true;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const session of Array.isArray(parsed.sessions) ? parsed.sessions : []) {
        if (session && session.sessionId) sessions.set(session.sessionId, revive(session));
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[agent] session file unreadable: ${err.message}`);
    }
  }

  function revive(raw) {
    return {
      sessionId: raw.sessionId,
      agentName: raw.agentName || 'unknown',
      agentVersion: raw.agentVersion || null,
      label: raw.label || null,
      profile: raw.profile || 'read-only',
      revision: Number(raw.revision) || 1,
      createdAt: raw.createdAt || new Date().toISOString(),
      lastSeenAt: raw.lastSeenAt || raw.createdAt || new Date().toISOString(),
      expiresAt: raw.expiresAt || null,
      limits: {
        maxOpsPerMinute: Number(raw.limits && raw.limits.maxOpsPerMinute) || 600,
        maxConcurrentTasks: Number(raw.limits && raw.limits.maxConcurrentTasks) || 8,
        maxRowsPerQuery: Number(raw.limits && raw.limits.maxRowsPerQuery) || 200
      },
      counters: { operations: Number(raw.counters && raw.counters.operations) || 0, window: [], errors: 0 },
      tokenHash: raw.tokenHash || null,
      revoked: Boolean(raw.revoked)
    };
  }

  function save() {
    if (!persist) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      const list = [...sessions.values()];
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      log(`[agent] could not persist sessions: ${err.message}`);
    }
  }

  /** Hash a session token so a stolen state file cannot be replayed. */
  function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  function create({ agentName = 'unknown', agentVersion = null, label = null, profile = null, limits = null, ttlMs = null } = {}) {
    load();
    const effectiveProfile = narrow(mode(), profile || mode());
    const token = crypto.randomBytes(24).toString('base64url');
    const session = {
      sessionId: newSessionId(),
      agentName: String(agentName).slice(0, 120),
      agentVersion: agentVersion ? String(agentVersion).slice(0, 40) : null,
      label: label ? String(label).slice(0, 200) : null,
      profile: effectiveProfile,
      revision: 1,
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      expiresAt: ttlMs ? new Date(Date.now() + ttlMs).toISOString() : null,
      limits: {
        maxOpsPerMinute: Number(limits && limits.maxOpsPerMinute) || 600,
        maxConcurrentTasks: Number(limits && limits.maxConcurrentTasks) || 8,
        maxRowsPerQuery: Number(limits && limits.maxRowsPerQuery) || 200
      },
      counters: { operations: 0, window: [], errors: 0 },
      tokenHash: hashToken(token),
      revoked: false
    };
    sessions.set(session.sessionId, session);
    save();
    if (events) events.emit('agent.session.created', { sessionId: session.sessionId, agentName: session.agentName }, { sessionId: session.sessionId, source: 'sessions' });
    // The plaintext token is returned once and never stored.
    return { session: describe(session), token };
  }

  /** Resolve a token to a session, or null. */
  function fromToken(token) {
    load();
    if (!token) return null;
    const hash = hashToken(token);
    for (const session of sessions.values()) {
      if (session.tokenHash === hash && !session.revoked) return describe(session);
    }
    return null;
  }

  function get(sessionId) {
    load();
    if (!sessionId) return null;
    const session = sessions.get(sessionId);
    return session ? describe(session, { includeToken: false }) : null;
  }

  function raw(sessionId) {
    load();
    return sessions.get(sessionId) || null;
  }

  function describe(session, { includeToken = false } = {}) {
    return {
      sessionId: session.sessionId,
      agentName: session.agentName,
      agentVersion: session.agentVersion,
      label: session.label,
      profile: session.profile,
      revision: session.revision,
      createdAt: session.createdAt,
      lastSeenAt: session.lastSeenAt,
      expiresAt: session.expiresAt,
      limits: session.limits,
      counters: { operations: session.counters.operations, errors: session.counters.errors },
      revoked: session.revoked,
      ...(includeToken ? { tokenHash: session.tokenHash } : {})
    };
  }

  /** Record a call against a session's rate limit; returns false when it is spent. */
  function admit(sessionId, { cost = 1 } = {}) {
    const session = raw(sessionId);
    if (!session) return { ok: true, anonymous: true };
    if (session.revoked) return { ok: false, reason: 'session-revoked' };
    if (session.expiresAt && Date.parse(session.expiresAt) < Date.now()) {
      return { ok: false, reason: 'session-expired' };
    }
    const now = Date.now();
    const window = session.counters.window.filter((ts) => now - ts < 60000);
    if (window.length + cost > session.limits.maxOpsPerMinute) {
      return { ok: false, reason: 'rate-limited', limit: session.limits.maxOpsPerMinute, used: window.length };
    }
    window.push(now);
    session.counters.window = window;
    session.counters.operations += cost;
    session.lastSeenAt = new Date().toISOString();
    return { ok: true };
  }

  function noteError(sessionId) {
    const session = raw(sessionId);
    if (!session) return;
    session.counters.errors += 1;
  }

  function touch(sessionId) {
    const session = raw(sessionId);
    if (!session) return null;
    session.lastSeenAt = new Date().toISOString();
    save();
    return describe(session);
  }

  /** Optimistic concurrency: a write is applied only over the revision it read. */
  function update(sessionId, patch = {}, { expectedRevision = null } = {}) {
    const session = raw(sessionId);
    if (!session) return { ok: false, reason: 'not-found' };
    if (expectedRevision != null && Number(expectedRevision) !== session.revision) {
      return { ok: false, reason: 'conflict', current: describe(session) };
    }
    if (patch.profile) session.profile = narrow(mode(), patch.profile);
    if (patch.label !== undefined) session.label = patch.label ? String(patch.label).slice(0, 200) : null;
    if (patch.agentName) session.agentName = String(patch.agentName).slice(0, 120);
    if (patch.limits && typeof patch.limits === 'object') {
      for (const key of ['maxOpsPerMinute', 'maxConcurrentTasks', 'maxRowsPerQuery']) {
        if (patch.limits[key] != null) session.limits[key] = Number(patch.limits[key]) || session.limits[key];
      }
    }
    session.revision += 1;
    save();
    if (events) events.emit('agent.session.updated', { sessionId, profile: session.profile }, { sessionId, source: 'sessions' });
    return { ok: true, session: describe(session) };
  }

  function revoke(sessionId) {
    const session = raw(sessionId);
    if (!session) return { ok: false, reason: 'not-found' };
    session.revoked = true;
    session.revision += 1;
    save();
    if (events) events.emit('agent.session.revoked', { sessionId }, { sessionId, source: 'sessions' });
    return { ok: true, session: describe(session) };
  }

  function list({ includeRevoked = true } = {}) {
    load();
    return [...sessions.values()]
      .filter((session) => (includeRevoked ? true : !session.revoked))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((session) => describe(session));
  }

  /** The permission mode a session may act under: the narrower of the two. */
  function effectiveProfile(sessionId) {
    const session = raw(sessionId);
    if (!session) return mode();
    if (session.revoked) return 'read-only';
    return narrow(mode(), session.profile);
  }

  function stats() {
    load();
    const all = [...sessions.values()];
    return {
      total: all.length,
      active: all.filter((session) => !session.revoked).length,
      revoked: all.filter((session) => session.revoked).length,
      globalMode: mode()
    };
  }

  return { create, get, fromToken, list, update, revoke, admit, noteError, touch, effectiveProfile, stats, raw, file, hashToken };
}

module.exports = { createSessionManager, PROFILE_RANK, narrow };
