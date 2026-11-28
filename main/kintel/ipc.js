/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: IPC handlers.

   Namespace is `kintel:` so it cannot collide with an existing handler (a
   second ipcMain.handle on the same channel throws). Every channel is listed
   literally below so the seam test can assert main/preload parity.
   ========================================================================== */

const { ipcMain } = require('electron');

const KINTEL_CHANNELS = [
  'kintel:status',
  'kintel:search:query',
  'kintel:search:interpret',
  'kintel:search:suggest',
  'kintel:search:explain',
  'kintel:search:history',
  'kintel:search:history:clear',
  'kintel:search:save',
  'kintel:search:saved',
  'kintel:search:saved:remove',
  'kintel:concepts:list',
  'kintel:concepts:get',
  'kintel:concepts:review',
  'kintel:extraction:status',
  'kintel:extraction:run',
  'kintel:connections:for',
  'kintel:connections:related',
  'kintel:connections:list',
  'kintel:connections:add',
  'kintel:connections:remove',
  'kintel:gaps:detect',
  'kintel:gaps:mastery',
  'kintel:serendipity:discover',
  'kintel:serendipity:feedback',
  'kintel:timeline:personal',
  'kintel:timeline:subject',
  'kintel:pathways:alternatives',
  'kintel:pathways:validate',
  'kintel:pathways:add',
  'kintel:recommendations:for',
  'kintel:jobs:enqueue',
  'kintel:jobs:run',
  'kintel:jobs:status',
  'kintel:jobs:cancel'
];

/** Guard so a corrupted payload becomes a labelled error, never a thrown IPC. */
async function wrapped(fn) {
  try {
    return await fn();
  } catch (err) {
    return { ok: false, reason: 'handler-error', error: String(err && err.message ? err.message : err) };
  }
}

function registerKintelIpc(getService) {
  const registered = new Set();

  // Keep the wrapper directly in the `ipcMain.handle` call: the repository's
  // integration audit resolves registered channels through this exact shape.
  const handlerFor = (channel, fn) => {
    if (registered.has(channel)) throw new Error(`duplicate kintel channel: ${channel}`);
    registered.add(channel);
    return (_event, ...args) => wrapped(() => {
      const service = getService();
      if (!service) return { ok: false, reason: 'service-unavailable' };
      return fn(service, ...args);
    });
  };
  const handle = (channel, fn) => ipcMain.handle(channel, handlerFor(channel, fn));

  handle('kintel:status', (s) => s.status());
  handle('kintel:search:query', (s, query, options) => s.search(query, options));
  handle('kintel:search:interpret', (s, query, options) => s.interpret(query, options));
  handle('kintel:search:suggest', (s, prefix, options) => s.suggest(prefix, options));
  handle('kintel:search:explain', (s, result) => s.explain(result));
  handle('kintel:search:history', (s, limit) => s.searchHistory(limit));
  handle('kintel:search:history:clear', (s) => s.clearSearchHistory());
  handle('kintel:search:save', (s, record) => s.saveSearch(record));
  handle('kintel:search:saved', (s) => s.savedSearches());
  handle('kintel:search:saved:remove', (s, id) => s.removeSavedSearch(id));

  handle('kintel:concepts:list', (s, options) => s.concepts.list(options));
  handle('kintel:concepts:get', (s, slug) => s.concepts.get(slug));
  handle('kintel:concepts:review', (s, slug, options) => s.reviewConcept(slug, options));
  handle('kintel:extraction:status', (s, bookId) => s.extractionStatus(bookId));
  handle('kintel:extraction:run', (s, request) => s.extract(request));
  handle('kintel:connections:for', (s, ref, options) => s.connected(ref, options));
  handle('kintel:connections:related', (s, ref, options) => s.findRelated(ref, options));
  handle('kintel:connections:list', (s, options) => s.listConnections(options));
  handle('kintel:connections:add', (s, record) => s.addConnection(record));
  handle('kintel:connections:remove', (s, id) => s.removeConnection(id));

  handle('kintel:gaps:detect', (s, target, options) => s.detectGaps(target, options));
  handle('kintel:gaps:mastery', (s, conceptId, state, evidence) => s.setMastery(conceptId, state, evidence));
  handle('kintel:serendipity:discover', (s, options) => s.discover(options));
  handle('kintel:serendipity:feedback', (s, record) => s.recordFeedback(record));
  handle('kintel:timeline:personal', (s, options) => s.personalTimeline(options));
  handle('kintel:timeline:subject', (s, subject, options) => s.subjectHistory(subject, options));
  handle('kintel:pathways:alternatives', (s, topic, options) => s.alternativePaths(topic, options));
  handle('kintel:pathways:validate', (s, options) => s.validateDependencies(options));
  handle('kintel:pathways:add', (s, record) => s.addDependency(record));
  handle('kintel:recommendations:for', (s, options) => s.recommend(options));
  handle('kintel:jobs:enqueue', (s, record) => s.jobs.enqueue(record));
  handle('kintel:jobs:run', (s, options) => s.jobs.runPending(options));
  handle('kintel:jobs:status', (s) => s.jobs.status());
  handle('kintel:jobs:cancel', (s, key) => s.jobs.cancel(key));

  return () => {
    for (const channel of registered) ipcMain.removeHandler(channel);
    registered.clear();
  };
}

module.exports = { registerKintelIpc, KINTEL_CHANNELS };
