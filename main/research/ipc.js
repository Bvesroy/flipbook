/* ============================================================================
   Research Discovery: the IPC surface.

   Every handler is a thin adapter over `main/research/service.js`, with the same
   discipline the other sections' bridges use:

     - nothing is thrown across the bridge. A failure is
       `{ ok: false, error, code }`, so the renderer never has to catch a
       rejected promise from a service that decided to throw;
     - the renderer cannot hand back a discovery result and have it stored. It
       passes a canonical key or a book id; the service re-resolves from its own
       data, so a payload the renderer invented can never become a catalogue row;
     - opening a link is constrained to http(s) on a real host, because a source
       URL is third-party data and not an instruction;
     - long operations are explicit about it: `discover:run` may take a while and
       reports progress on `research:discovery-*`, while `related` returns a
       cached payload instantly.

   Channel naming is `discovery:<verb>` throughout. The `research:*` namespace is
   already owned by the arXiv portal that shipped earlier (it has `research:search`,
   `research:status`, `research:paper`, and eighteen more), and registering a
   second handler on any of those channels throws inside Electron. Discovery is a
   different feature with different data, so it gets its own namespace rather than
   overloading one that a working screen depends on.
   ========================================================================== */

const CHANNELS = {
  status: 'discovery:status',
  settingsGet: 'discovery:settings:get',
  settingsUpdate: 'discovery:settings:update',
  sources: 'discovery:sources',
  sourceKey: 'discovery:sources:set-key',
  sourcesTestConnection: 'discovery:sources:test-connection',
  sourcesReset: 'discovery:sources:reset',
  sourcesSetEnabled: 'discovery:sources:set-enabled',
  sourcesRateLimits: 'discovery:sources:rate-limits',
  discover: 'discovery:discover',
  panel: 'discovery:panel',
  panelRun: 'discovery:panel:run',
  panelCancel: 'discovery:panel:cancel',
  profile: 'discovery:profile',
  insights: 'discovery:insights',
  importPaper: 'discovery:import',
  related: 'discovery:related',
  documentOpen: 'discovery:on-open',
  search: 'discovery:search',
  recent: 'discovery:recent',
  gaps: 'discovery:gaps',
  graphAround: 'discovery:graph:around',
  graphPaths: 'discovery:graph:paths',
  graphBridges: 'discovery:graph:bridges',
  graphClusters: 'discovery:graph:clusters',
  queueAdd: 'discovery:queue:add',
  queueList: 'discovery:queue:list',
  queueUpdate: 'discovery:queue:update',
  queueRemove: 'discovery:queue:remove',
  queueNext: 'discovery:queue:next',
  profileRecompute: 'discovery:profile:recompute',
  profileInterests: 'discovery:profile:interests',
  notificationsList: 'discovery:notifications:list',
  notificationsMark: 'discovery:notifications:mark',
  notificationsMarkAll: 'discovery:notifications:mark-all',
  notificationsClear: 'discovery:notifications:clear',
  analystAsk: 'discovery:analyst:ask',
  analystCompare: 'discovery:analyst:compare',
  analystAction: 'discovery:analyst:action',
  activityClear: 'discovery:activity:clear',
  activityList: 'discovery:activity:list',
  activityDelete: 'discovery:activity:delete',
  paperGet: 'discovery:paper:get',
  paperSources: 'discovery:paper:sources',
  dismiss: 'discovery:dismiss',
  openExternal: 'discovery:open-external'
};

/** Wrap a handler so a throw becomes `{ ok: false }` with a code. */
function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') return value;
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : 'The research request failed.',
        code: (err && err.code) || 'error'
      };
    }
  };
}

/**
 * Reject anything that is not a public http(s) URL.
 *
 * A PDF or landing URL arrives from a third-party API. Handing it straight to
 * `shell.openExternal` would let any source decide what opens on the desktop.
 */
function assertExternalUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch (err) {
    throw Object.assign(new Error('That is not a link.'), { code: 'invalid' });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw Object.assign(new Error('Only http and https links can be opened.'), { code: 'invalid' });
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    throw Object.assign(new Error('That link points at this machine.'), { code: 'invalid' });
  }
  // Block obvious private ranges; a source should never be able to make the app
  // open an address on the local network.
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw Object.assign(new Error('That link points at a private network.'), { code: 'invalid' });
  }
  return parsed.toString();
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service  - createResearchService()
 * @param {object} [options.shell]
 * @param {Function} [options.log]
 */
function registerResearchIpc(options = {}) {
  const ipcMain = options.ipcMain;
  const service = options.service;
  const shell = options.shell || null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  const handle = (channel, fn) => {
    ipcMain.handle(channel, guard(fn));
  };

  // ------------------------------------------------------------- status ----

  handle(CHANNELS.status, () => service.status());
  handle(CHANNELS.settingsGet, () => service.settings.get());
  handle(CHANNELS.settingsUpdate, (changes) => service.settings.update(changes || {}));
  handle(CHANNELS.sources, () => service.sources.capabilities());
  handle(CHANNELS.sourceKey, async (payload) => {
    const { sourceId, key } = payload || {};
    if (!sourceId) return { ok: false, error: 'Which source?', code: 'invalid' };
    return service.sources.setKey(sourceId, key);
  });
  handle(CHANNELS.sourcesTestConnection, async (payload) => {
    const { sourceId } = payload || {};
    if (!sourceId) return { ok: false, error: 'Which source?', code: 'invalid' };
    return service.sources.testConnection(sourceId);
  });
  handle(CHANNELS.sourcesReset, async (payload) => {
    const { sourceId } = payload || {};
    if (!sourceId) return { ok: false, error: 'Which source?', code: 'invalid' };
    return service.sources.reset(sourceId);
  });
  handle(CHANNELS.sourcesSetEnabled, async (payload) => {
    const { sourceId, enabled } = payload || {};
    if (!sourceId) return { ok: false, error: 'Which source?', code: 'invalid' };
    return service.sources.setEnabled(sourceId, Boolean(enabled));
  });
  handle(CHANNELS.sourcesRateLimits, () => service.sources.rateLimits());

  // ---------------------------------------------------------- discovery ----

  handle(CHANNELS.discover, (params) => service.discover(params || {}));
  handle(CHANNELS.panel, (params) => service.panel(params || {}));
  handle(CHANNELS.panelRun, (params) => service.runPanel(params || {}));
  handle(CHANNELS.panelCancel, (params) => service.cancel(params || {}));
  handle(CHANNELS.profile, (params) => {
    const payload = params || {};
    return service.profile.forBook(payload.bookId, { force: Boolean(payload.force) });
  });
  handle(CHANNELS.insights, (params) => service.insights(params || {}));
  handle(CHANNELS.importPaper, (params) => service.importPaper(params || {}));
  handle(CHANNELS.related, (params) => service.related(params || {}));
  handle(CHANNELS.documentOpen, (params) => service.onDocumentOpen(params || {}));
  handle(CHANNELS.search, (params) => service.search(params || {}));
  handle(CHANNELS.recent, (params) => service.recent((params && params.limit) || 40));
  handle(CHANNELS.gaps, (params) => service.gaps(params || {}));
  handle(CHANNELS.dismiss, (params) => {
    if (!params || !params.canonicalKey) return { ok: false, error: 'No paper given.', code: 'invalid' };
    return params.undo ? service.undismiss(params.canonicalKey) : service.dismiss(params.canonicalKey);
  });

  // -------------------------------------------------------------- graph ----

  handle(CHANNELS.graphAround, (params) => {
    const payload = params || {};
    if (!payload.canonicalKey) return { ok: false, error: 'Open a paper first.', code: 'invalid' };
    return { ok: true, ...service.graph.around(payload.canonicalKey, payload) };
  });
  handle(CHANNELS.graphPaths, (params) => {
    const payload = params || {};
    if (!payload.from || !payload.to) return { ok: false, error: 'Two papers are needed for a path.', code: 'invalid' };
    return { ok: true, ...service.graph.paths(payload.from, payload.to, payload) };
  });
  handle(CHANNELS.graphBridges, (params) => ({ ok: true, items: service.graph.bridges(params || {}) }));
  handle(CHANNELS.graphClusters, (params) => ({ ok: true, items: service.graph.clusters(params || {}) }));

  // -------------------------------------------------------------- queue ----

  handle(CHANNELS.queueAdd, (params) => service.queue.add(params || {}));
  handle(CHANNELS.queueList, (params) => {
    const payload = params || {};
    return { ok: true, items: service.queue.list(payload.status || null, payload.limit || 200) };
  });
  handle(CHANNELS.queueUpdate, (params) => {
    const payload = params || {};
    if (!payload.canonicalKey) return { ok: false, error: 'No paper given.', code: 'invalid' };
    return service.queue.update(payload.canonicalKey, payload.changes || payload);
  });
  handle(CHANNELS.queueRemove, (params) => {
    if (!params || !params.canonicalKey) return { ok: false, error: 'No paper given.', code: 'invalid' };
    return service.queue.remove(params.canonicalKey);
  });
  handle(CHANNELS.queueNext, () => ({ ok: true, ...service.queue.nextUp() }));

  // ------------------------------------------------------------ profile ----

  handle(CHANNELS.profileRecompute, () => ({ ok: true, ...service.profile.recompute() }));
  handle(CHANNELS.profileInterests, () => ({
    ok: true,
    interests: service.profile.interests(),
    suggestion: service.profile.suggestion()
  }));

  // ------------------------------------------------------ notifications ----

  handle(CHANNELS.notificationsList, (params) => {
    const payload = params || {};
    return { ok: true, items: service.notifications.list(payload.status || null, payload.limit || 100) };
  });
  handle(CHANNELS.notificationsMark, (params) => {
    const payload = params || {};
    if (payload.all) return service.notifications.markAll(payload.status || 'seen');
    if (!payload.id) return { ok: false, error: 'No notification given.', code: 'invalid' };
    return service.notifications.mark(payload.id, payload.status || 'seen');
  });
  handle(CHANNELS.notificationsMarkAll, (params) => service.notifications.markAll((params && params.status) || 'seen'));
  handle(CHANNELS.notificationsClear, () => service.notifications.clear());

  // ------------------------------------------------------------ analyst ----

  handle(CHANNELS.analystAsk, (params) => service.analyst.ask(params || {}));
  handle(CHANNELS.analystCompare, (params) => service.analyst.compare(params || {}));
  handle(CHANNELS.analystAction, (params) => service.analyst.action(params || {}));

  // ----------------------------------------------------------- activity ----

  handle(CHANNELS.activityClear, () => service.activity.clear());
  handle(CHANNELS.activityList, (params) => ({ ok: true, items: service.activity.list(params && params.limit) }));
  handle(CHANNELS.activityDelete, (params) => service.activity.delete(params && params.id));

  // -------------------------------------------------------------- paper ----

  handle(CHANNELS.paperGet, (params) => {
    const key = params && params.canonicalKey;
    if (!key) return { ok: false, error: 'No paper given.', code: 'invalid' };
    const paper = service.paper.get(key);
    if (!paper) return { ok: false, error: 'That paper is not in the catalogue yet.', code: 'not-found' };
    return { ok: true, paper, sources: service.paper.sources(key) };
  });

  handle(CHANNELS.openExternal, async (params) => {
    const url = assertExternalUrl(params && params.url);
    if (!shell || typeof shell.openExternal !== 'function') {
      return { ok: false, error: 'Links cannot be opened in this session.', code: 'unavailable' };
    }
    await shell.openExternal(url);
    return { ok: true, url };
  });

  log('research IPC registered');
  return { channels: CHANNELS };
}

module.exports = { registerResearchIpc, CHANNELS, assertExternalUrl, guard };