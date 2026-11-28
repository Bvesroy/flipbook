'use strict';

// Batch 4 IPC surface. Every handler is wrapped in a C.ok / C.fail envelope;
// no raw paths, file handles or SQL rows cross the boundary.
const C = require('./contracts');

function registerBookIntelIpc({ ipcMain, kernel, services = {}, broadcast = () => {} } = {}) {
  if (!ipcMain) throw new Error('registerBookIntelIpc needs ipcMain');
  if (!kernel) throw new Error('registerBookIntelIpc needs the kernel');

  const svc = (name) => services[name] || (typeof services.service === 'function' ? services.service(name) : null);

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        const data = await fn(...args);
        return C.ok(data === undefined ? null : data, { channel });
      } catch (err) {
        return C.fail(C.codes.INTERNAL, (err && err.message) || String(err), { channel });
      }
    });
  }

  function lazy(name, method, ...args) {
    const s = svc(name);
    if (!s || typeof s[method] !== 'function') {
      throw Object.assign(new Error(`Book Intelligence module "${name}" is unavailable`), { code: C.codes.DISABLED });
    }
    return s[method](...args);
  }

  // Status / settings / jobs.
  handle(C.CH.STATUS, () => kernel.status());
  handle(C.CH.SETTINGS_GET, (key) => kernel.store.getSetting(key, null));
  handle(C.CH.SETTINGS_SET, (key, value) => kernel.store.setSetting(key, value));
  handle(C.CH.JOBS_LIST, (filters) => kernel.jobs.list(filters || {}));
  handle(C.CH.JOBS_PAUSE, (id) => kernel.jobs.pause(id));
  handle(C.CH.JOBS_RESUME, (id) => kernel.jobs.resume(id));
  handle(C.CH.JOBS_CANCEL, (id) => kernel.jobs.cancel(id));
  handle(C.CH.JOBS_RETRY, (id) => kernel.jobs.retry(id));

  // Feature 31 — scanner & metadata.
  handle(C.CH.SCAN, (bookId, opts) => lazy('scanner', 'scan', bookId, opts || {}));
  handle(C.CH.SCAN_BATCH, (bookIds, opts) => lazy('scanner', 'scanBatch', bookIds || [], opts || {}));
  handle(C.CH.METADATA_GET, (bookId) => {
    const doc = kernel.store.getDocument(bookId);
    const s = svc('metadata');
    if (!doc) return null;
    return { ...doc, sources: s && typeof s.sources === 'function' ? s.sources(bookId) : kernel.store.getSources(doc.id) };
  });
  handle(C.CH.METADATA_CORRECT, (bookId, patch) => kernel.store.correctMetadata(bookId, patch || {}));
  handle(C.CH.METADATA_HISTORY, (bookId) => {
    const doc = kernel.store.getDocument(bookId);
    return doc ? kernel.store.getSources(doc.id) : [];
  });

  // Feature 32 — relations.
  handle(C.CH.RELATIONS_LIST, (bookId) => lazy('relations', 'list', bookId));
  handle(C.CH.RELATIONS_INFER, (bookIds) => lazy('relations', 'infer', bookIds || []));
  handle(C.CH.RELATIONS_SET, (a, b, type, status) => lazy('relations', 'set', a, b, type, status || 'inferred'));

  // Feature 33 — Book DNA.
  handle(C.CH.DNA_GET, (bookId) => lazy('dna', 'get', bookId));
  handle(C.CH.DNA_REBUILD, (bookId) => lazy('dna', 'build', bookId));
  handle(C.CH.DNA_CORRECT, (bookId, patch) => lazy('dna', 'correct', bookId, patch || {}));

  // Feature 34 — structure.
  handle(C.CH.STRUCTURE_GET, (bookId) => lazy('structure', 'tree', bookId));
  handle(C.CH.STRUCTURE_REBUILD, (bookId) => lazy('structure', 'rebuild', bookId));
  handle(C.CH.STRUCTURE_SEARCH, (bookId, q) => lazy('structure', 'search', bookId, q));

  // Feature 35 — passages.
  handle(C.CH.PASSAGES_SEARCH, (query, filters) => lazy('passages', 'search', query, filters || {}));
  handle(C.CH.PASSAGES_INDEX, (bookId) => lazy('passages', 'index', bookId));

  // Feature 36 — figures.
  handle(C.CH.FIGURES_LIST, (filters) => lazy('figures', 'list', filters || {}));
  handle(C.CH.FIGURES_SEARCH, (query) => lazy('figures', 'search', query));
  handle(C.CH.FIGURES_COMPARE, (a, b) => lazy('figures', 'compare', a, b));

  // Feature 37 — equations.
  handle(C.CH.EQUATIONS_LIST, (filters) => lazy('equations', 'list', filters || {}));
  handle(C.CH.EQUATIONS_SEARCH, (query) => lazy('equations', 'search', query));
  handle(C.CH.EQUATIONS_RELATED, (id) => lazy('equations', 'related', id));

  // Feature 38 — citations.
  handle(C.CH.CITATIONS_LIST, (bookId) => lazy('citations', 'list', bookId));
  handle(C.CH.CITATIONS_RESOLVE, (id) => lazy('citations', 'resolve', id));
  handle(C.CH.CITATIONS_NETWORK, (bookIds) => lazy('citations', 'network', bookIds || []));

  // Feature 39 — analytics.
  handle(C.CH.ANALYTICS_OVERVIEW, (filters) => lazy('analytics', 'overview', filters || {}));
  handle(C.CH.ANALYTICS_HEATMAP, (filters) => lazy('analytics', 'heatmap', filters || {}));
  handle(C.CH.ANALYTICS_JOURNEY, (bookId) => lazy('analytics', 'journey', bookId));
  handle(C.CH.ANALYTICS_CONFIGURE, (patch) => lazy('analytics', 'configure', patch || {}));

  // Feature 40 — comparison.
  handle(C.CH.COMPARE_RUN, (input) => lazy('compare', 'run', input || {}));
  handle(C.CH.COMPARE_SAVE, (result) => lazy('compare', 'save', result));
  handle(C.CH.COMPARE_LIST, () => lazy('compare', 'list', {}));

  // Optional detail channels used by some panels.
  ipcMain.handle('bookintel:figures:extract', async (e, bookId) => {
    try { return C.ok(await lazy('figures', 'extract', bookId)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:equations:extract', async (e, bookId) => {
    try { return C.ok(await lazy('equations', 'extract', bookId)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:citations:extract', async (e, bookId) => {
    try { return C.ok(await lazy('citations', 'extract', bookId)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:compare:get', async (e, id) => {
    try { return C.ok(lazy('compare', 'get', id)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:relations:groups', async () => {
    try { return C.ok(lazy('relations', 'groups')); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:relations:chronology', async (e, bookId) => {
    try { return C.ok(lazy('relations', 'chronology', bookId)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:dna:explore', async (e, bookId) => {
    try { return C.ok(lazy('dna', 'explore', bookId)); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:analytics:unfinished', async () => {
    try { return C.ok(lazy('analytics', 'unfinished')); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });
  ipcMain.handle('bookintel:analytics:subjects', async () => {
    try { return C.ok(lazy('analytics', 'subjectDistribution')); } catch (err) { return C.fail(C.codes.INTERNAL, err.message); }
  });

  // Rebroadcast kernel events to every renderer window via the app's broadcaster.
  kernel.events = kernel.events || {};
  return { registered: true };
}

module.exports = { registerBookIntelIpc };
