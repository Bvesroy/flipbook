/* ============================================================================
   Deep Research: the IPC surface.

   Nine channels, all thin adapters over one orchestrator, following the same
   discipline as the discovery bridge:

     - nothing is thrown across the bridge; a failure is `{ ok: false, error,
       code }`, so the panel never catches a rejected promise;
     - the renderer names a session and an agent, never a paper. It cannot hand
       back a result and have it stored, so a payload the renderer invented can
       never enter a collection;
     - ids are validated before they reach the orchestrator, because a channel
       that accepts anything is an injection surface even when it is local;
     - the event stream is a broadcast from the main process (`agents:event`),
       not a poll. The dashboard is driven by real state changes.

   Channel naming is `agents:*`. The `research:*` namespace belongs to the arXiv
   portal and `discovery:*` to this feature's Phase 1; three features, three
   namespaces, no handler registered twice.
   ========================================================================== */

const CHANNELS = {
  status: 'agents:status',
  start: 'agents:start',
  session: 'agents:session',
  sessions: 'agents:sessions',
  inspect: 'agents:inspect',
  pause: 'agents:pause',
  resume: 'agents:resume',
  cancel: 'agents:cancel',
  cancelAgent: 'agents:cancel-agent',
  retryAgent: 'agents:retry-agent',
  remove: 'agents:remove'
};

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') return value;
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : 'The research agent request failed.',
        code: (err && err.code) || 'error'
      };
    }
  };
}

function readBookId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function readSessionId(value) {
  const id = String(value == null ? '' : value).trim();
  if (!/^[a-z0-9][a-z0-9-]{2,80}$/i.test(id)) return null;
  return id;
}

function readAgentId(value) {
  const id = String(value == null ? '' : value).trim();
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/i.test(id)) return null;
  return id;
}

/** Only these options travel from the renderer; everything else is server-side. */
function readOptions(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of ['concurrency', 'llmConcurrency', 'dynamicAgents', 'maxPapers', 'maxRounds', 'timeBudgetMs', 'minRelevance', 'tokenBudget']) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      const num = Number(value[key]);
      if (Number.isFinite(num)) out[key] = num;
    }
  }
  return out;
}

/**
 * @param {object} options
 * @param {object} options.ipcMain - Electron's ipcMain
 * @param {object} options.orchestrator
 * @param {Function} [options.log]
 */
function registerAgentIpc({ ipcMain, orchestrator, log = () => {} }) {
  if (!ipcMain || !orchestrator) throw new TypeError('registerAgentIpc needs ipcMain and an orchestrator');

  const handle = (channel, fn) => {
    ipcMain.handle(channel, guard(async (...args) => {
      try {
        return await fn(...args);
      } catch (err) {
        log(`${channel} failed: ${err && err.message}`);
        throw err;
      }
    }));
  };

  handle(CHANNELS.status, () => orchestrator.status());

  handle(CHANNELS.start, (payload) => {
    const bookId = readBookId(payload && payload.bookId);
    if (!bookId) return { ok: false, error: 'Open a document first.', code: 'invalid-book' };
    return orchestrator.start({ bookId, options: readOptions(payload && payload.options) });
  });

  handle(CHANNELS.session, (sessionId) => {
    const id = readSessionId(sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    return orchestrator.session(id);
  });

  handle(CHANNELS.sessions, (payload) => orchestrator.list(Number(payload && payload.limit) || 20));

  handle(CHANNELS.inspect, (payload = {}) => {
    const id = readSessionId(payload.sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    const agentId = payload.agentId ? readAgentId(payload.agentId) : null;
    return orchestrator.inspect(id, {
      agentId,
      limit: Number(payload.limit) || 60
    });
  });

  handle(CHANNELS.pause, (sessionId) => {
    const id = readSessionId(sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    return orchestrator.pause(id);
  });

  handle(CHANNELS.resume, (sessionId) => {
    const id = readSessionId(sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    return orchestrator.resumeRun(id);
  });

  handle(CHANNELS.cancel, (sessionId) => {
    const id = readSessionId(sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    return orchestrator.cancel(id);
  });

  handle(CHANNELS.cancelAgent, (payload = {}) => {
    const sessionId = readSessionId(payload.sessionId);
    const agentId = readAgentId(payload.agentId);
    if (!sessionId) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    if (!agentId) return { ok: false, error: 'Invalid agent id.', code: 'invalid-agent' };
    return orchestrator.cancelAgent(sessionId, agentId);
  });

  handle(CHANNELS.retryAgent, (payload = {}) => {
    const sessionId = readSessionId(payload.sessionId);
    const agentId = readAgentId(payload.agentId);
    if (!sessionId) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    if (!agentId) return { ok: false, error: 'Invalid agent id.', code: 'invalid-agent' };
    return orchestrator.retryAgent(sessionId, agentId);
  });

  handle(CHANNELS.remove, (sessionId) => {
    const id = readSessionId(sessionId);
    if (!id) return { ok: false, error: 'Invalid session id.', code: 'invalid-session' };
    return orchestrator.remove(id);
  });

  log('deep research agents registered');
  return { channels: CHANNELS };
}

module.exports = { registerAgentIpc, CHANNELS, guard, readOptions };
