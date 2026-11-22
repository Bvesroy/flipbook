/* ============================================================================
   Knowledge Evolution: the IPC surface.

   Thin adapters over `main/knowledge/service.js` with the same discipline as the
   other bridges in this app:

     - nothing is thrown across the bridge. A failure is `{ ok: false, ... }`, so
       the renderer never has to catch a rejected promise from a service that
       decided to throw;
     - the renderer cannot hand back a graph or a cluster and have it stored. It
       passes identifiers; the service re-resolves from its own data;
     - opening a link is constrained to public http(s), because a landing URL
       arrives from a third-party catalogue and is not an instruction.

   Channel naming is `knowledge:<verb>`. The `graph:*`, `discovery:*`,
   `research:*`, `librarian:*`, `cloud:*`, `reading:*` and `intelligence:*`
   namespaces belong to other sections; registering a second handler on any of
   them throws inside Electron, so this feature owns its own namespace.
   ========================================================================== */

const CHANNELS = {
  status: 'knowledge:status',
  map: 'knowledge:map',
  node: 'knowledge:node',
  search: 'knowledge:search',
  refresh: 'knowledge:refresh',
  timeline: 'knowledge:timeline',
  timelinePoint: 'knowledge:timeline:point',
  timelineDelta: 'knowledge:timeline:delta',
  snapshots: 'knowledge:snapshots',
  clusters: 'knowledge:clusters',
  clusterInspect: 'knowledge:cluster:inspect',
  clusterEdit: 'knowledge:cluster:edit',
  gaps: 'knowledge:gaps',
  pathway: 'knowledge:pathway',
  pathwayList: 'knowledge:pathway:list',
  pathwayGet: 'knowledge:pathway:get',
  pathwayRemove: 'knowledge:pathway:remove',
  identity: 'knowledge:identity',
  identityEdit: 'knowledge:identity:edit',
  identityClear: 'knowledge:identity:clear',
  identityReset: 'knowledge:identity:reset',
  discover: 'knowledge:discover',
  evolution: 'knowledge:evolution',
  openExternal: 'knowledge:open-external'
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
        error: err && err.message ? err.message : 'The knowledge request failed.',
        code: (err && err.code) || 'error'
      };
    }
  };
}

/**
 * Reject anything that is not a public http(s) URL.
 *
 * A recommendation's landing or PDF URL arrives from a third-party API. Handing
 * it straight to `shell.openExternal` would let any source decide what opens.
 */
function assertExternalUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch (_) {
    throw Object.assign(new Error('That is not a link.'), { code: 'invalid' });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw Object.assign(new Error('Only http and https links can be opened.'), { code: 'invalid' });
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    throw Object.assign(new Error('That link points at this machine.'), { code: 'invalid' });
  }
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw Object.assign(new Error('That link points at a private network.'), { code: 'invalid' });
  }
  return parsed.toString();
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service - createKnowledgeService()
 * @param {object} [options.shell]
 * @param {Function} [options.log]
 */
function registerKnowledgeIpc(options = {}) {
  const ipcMain = options.ipcMain;
  const service = options.service;
  const shell = options.shell || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  if (!ipcMain || !service) throw new Error('registerKnowledgeIpc needs ipcMain and a service');

  const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));

  handle(CHANNELS.status, () => service.status());
  handle(CHANNELS.map, (params) => service.map(params || {}));
  handle(CHANNELS.node, (params) => service.node(params && params.id));
  handle(CHANNELS.search, (params) => service.searchNodes(params && params.query, params && params.limit));
  handle(CHANNELS.refresh, (params) => service.refresh(params || {}));

  handle(CHANNELS.timeline, (params) => service.timeline(params || {}));
  handle(CHANNELS.timelinePoint, (params) => service.timelinePoint(params || {}));
  handle(CHANNELS.timelineDelta, (params) => service.timelineDelta(params || {}));
  handle(CHANNELS.snapshots, (params) => service.snapshots(params || {}));

  handle(CHANNELS.clusters, (params) => service.clusters(params || {}));
  handle(CHANNELS.clusterInspect, (params) => service.clusterInspect(params || {}));
  handle(CHANNELS.clusterEdit, (params) => service.clusterEdit(params || {}));

  handle(CHANNELS.gaps, (params) => service.gaps(params || {}));

  handle(CHANNELS.pathway, (params) => service.pathway(params || {}));
  handle(CHANNELS.pathwayList, (params) => service.pathways(params || {}));
  handle(CHANNELS.pathwayGet, (params) => service.pathwayGet(params || {}));
  handle(CHANNELS.pathwayRemove, (params) => service.pathwayRemove(params || {}));

  handle(CHANNELS.identity, () => service.identity());
  handle(CHANNELS.identityEdit, (params) => service.identityEdit(params || {}));
  handle(CHANNELS.identityClear, (params) => service.identityClear(params || {}));
  handle(CHANNELS.identityReset, () => service.identityReset());

  handle(CHANNELS.discover, (params) => service.discover(params || {}));
  handle(CHANNELS.evolution, (params) => service.evolution(params || {}));

  handle(CHANNELS.openExternal, async (raw) => {
    const url = assertExternalUrl(raw);
    if (!shell || typeof shell.openExternal !== 'function') {
      return { ok: false, reason: 'unavailable', message: 'This build cannot open a browser.' };
    }
    await shell.openExternal(url);
    log(`opened ${url}`);
    return { ok: true, url };
  });

  return { channels: CHANNELS };
}

module.exports = { registerKnowledgeIpc, CHANNELS, guard, assertExternalUrl };
