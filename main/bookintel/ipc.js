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

  // Gemini Book Intelligence IPC surface.
  function getGemini() {
    return kernel.gemini || svc('gemini') || require('./gemini');
  }

  function loadBookSummary(bookId) {
    const id = Number(bookId);
    const doc = kernel.store && typeof kernel.store.getDocument === 'function'
      ? kernel.store.getDocument(id)
      : null;
    let bookRow = null;
    try {
      if (kernel.store && kernel.store.db) {
        const hasBooks = kernel.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='books'").get();
        if (hasBooks) {
          bookRow = kernel.store.db.prepare('SELECT id, title, author, subject, year, page_count, path FROM books WHERE id = ?').get(id) || null;
        }
      }
    } catch (_) { /* optional */ }
    const dnaSvc = svc('dna');
    let dna = null;
    try { dna = dnaSvc && typeof dnaSvc.get === 'function' ? dnaSvc.get(id) : null; } catch (_) {}
    const meta = (doc && doc.metadata) || {};
    const interpreted = (dna && dna.interpreted) || {};
    return {
      id,
      bookId: id,
      title: meta.title || (bookRow && bookRow.title) || `Book #${id}`,
      author: meta.author || meta.authors || (bookRow && bookRow.author) || undefined,
      year: meta.year || (bookRow && bookRow.year) || undefined,
      subject: meta.subject || (bookRow && bookRow.subject) || undefined,
      docType: (doc && doc.doc_type) || meta.docType || undefined,
      pageCount: meta.pageCount || (bookRow && bookRow.page_count) || undefined,
      summary: interpreted.summary || meta.abstract || undefined,
      themes: Array.isArray(interpreted.themes) ? interpreted.themes : undefined,
      _filePath: (bookRow && bookRow.path) || null,
      _documentId: doc ? doc.id : id
    };
  }

  async function loadTextSample(bookId, maxChars = 24000) {
    const book = loadBookSummary(bookId);
    let sample = '';
    try {
      if (kernel.store && kernel.store.db) {
        const rows = kernel.store.db.prepare(
          'SELECT page, text FROM bi_passages WHERE document_id = ? ORDER BY page ASC, id ASC LIMIT 40'
        ).all(book._documentId);
        if (rows && rows.length) {
          sample = rows.map((r) => (r.page != null ? `[p.${r.page}] ${r.text}` : r.text)).join('\n\n');
        }
      }
    } catch (_) { /* fallback to file */ }
    if (!sample && book._filePath && kernel.text && typeof kernel.text.pages === 'function') {
      try {
        const pages = await kernel.text.pages(book._filePath, { from: 1, to: 15 });
        if (Array.isArray(pages) && pages.length) {
          sample = pages.map((p) => `[p.${p.page}] ${p.text || ''}`).join('\n\n');
        }
      } catch (_) { /* ignore */ }
    }
    return sample.length > maxChars ? sample.slice(0, maxChars) : sample;
  }

  async function searchPassagesForAsk(question, { bookId = null, bookIds = null } = {}) {
    const qSvc = svc('queries');
    const pSvc = svc('passages');
    const filters = { limit: 12 };
    if (bookId != null && Number.isFinite(Number(bookId))) filters.bookId = Number(bookId);
    try {
      if (qSvc && typeof qSvc.search === 'function') {
        const res = qSvc.search(question, filters);
        const list = Array.isArray(res && res.results) ? res.results : (Array.isArray(res) ? res : []);
        if (list.length) return list;
      }
    } catch (_) { /* fallback */ }
    try {
      if (pSvc && typeof pSvc.search === 'function') {
        const res = await pSvc.search(question, filters);
        const list = Array.isArray(res && res.results) ? res.results : (Array.isArray(res) ? res : []);
        if (list.length) return list;
      }
    } catch (_) { /* fallback */ }
    try {
      if (kernel.store && kernel.store.db) {
        if (filters.bookId != null) {
          const doc = kernel.store.getDocument(filters.bookId);
          const docId = doc ? doc.id : filters.bookId;
          return kernel.store.db.prepare(
            'SELECT page, text FROM bi_passages WHERE document_id = ? ORDER BY id ASC LIMIT 12'
          ).all(docId);
        }
        const ids = Array.isArray(bookIds) ? bookIds.map(Number).filter(Number.isFinite) : [];
        if (ids.length) {
          return kernel.store.db.prepare(
            `SELECT page, text FROM bi_passages WHERE document_id IN (${ids.map(() => '?').join(',')}) LIMIT 12`
          ).all(...ids);
        }
        return kernel.store.db.prepare('SELECT page, text FROM bi_passages ORDER BY id DESC LIMIT 12').all();
      }
    } catch (_) { /* ignore */ }
    return [];
  }

  handle('bookintel:gemini-status', () => getGemini().getGeminiStatus());

  handle('bookintel:gemini-profile', async (bookId, opts = {}) => {
    const id = Number(bookId);
    const cacheKey = C.stableId('gemini:profile', id);
    if (!(opts && opts.force) && kernel.store && typeof kernel.store.readCache === 'function') {
      const cached = kernel.store.readCache(cacheKey);
      if (cached && cached.ok) return { ...cached, cached: true };
    }
    const book = loadBookSummary(id);
    const sample = await loadTextSample(id);
    const res = await getGemini().profileBook(book, sample);
    if (res && res.ok && kernel.store && typeof kernel.store.touchCache === 'function') {
      kernel.store.touchCache(cacheKey, res, 7 * 24 * 3600 * 1000);
    }
    return res;
  });

  handle('bookintel:gemini-ask', async (input = {}) => {
    const req = input && typeof input === 'object' ? input : {};
    const question = String(req.question || req.query || '').trim();
    const bookId = req.bookId != null ? Number(req.bookId) : null;
    const book = bookId ? loadBookSummary(bookId) : { title: 'Library Collection' };
    let passages = Array.isArray(req.passages) && req.passages.length ? req.passages : null;
    if (!passages) {
      passages = await searchPassagesForAsk(question, { bookId, bookIds: req.bookIds });
    }
    return getGemini().askBook(book, question, passages);
  });

  handle('bookintel:gemini-explain', async (input = {}) => {
    const req = input && typeof input === 'object' ? input : {};
    const type = String(req.type || '').toLowerCase();
    const bookId = req.bookId != null ? Number(req.bookId) : null;
    const bookTitle = req.bookTitle || (bookId ? loadBookSummary(bookId).title : '');
    if (type === 'equation' || type === 'figure' || req.equation || req.figure) {
      const item = req.item || req.equation || req.figure || { type, content: req.text || '' };
      return getGemini().explainEquationOrFigure(item, bookTitle);
    }
    const passage = req.text || req.passage || req.item || '';
    return getGemini().explainPassage(passage, bookTitle, req.mode || 'clear');
  });

  handle('bookintel:gemini-synthesize', async (input = {}) => {
    const req = input && typeof input === 'object' ? input : {};
    const ids = Array.isArray(req.bookIds) ? req.bookIds.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
    const topic = String(req.topic || '').trim();
    const cacheKey = C.stableId('gemini:synthesize', ids.slice().sort((a, b) => a - b).join(','), topic);
    if (!req.force && ids.length && kernel.store && typeof kernel.store.readCache === 'function') {
      const cached = kernel.store.readCache(cacheKey);
      if (cached && cached.ok) return { ...cached, cached: true };
    }
    const books = Array.isArray(req.books) && req.books.length ? req.books : ids.map((id) => loadBookSummary(id));
    const res = await getGemini().synthesizeBooks(books, topic);
    if (res && res.ok && ids.length && kernel.store && typeof kernel.store.touchCache === 'function') {
      kernel.store.touchCache(cacheKey, res, 7 * 24 * 3600 * 1000);
    }
    return res;
  });

  handle('bookintel:gemini-study-cards', async (bookId, opts = {}) => {
    const id = Number(bookId);
    const cacheKey = C.stableId('gemini:study-cards', id);
    if (!(opts && opts.force) && kernel.store && typeof kernel.store.readCache === 'function') {
      const cached = kernel.store.readCache(cacheKey);
      if (cached && cached.ok) return { ...cached, cached: true };
    }
    const book = loadBookSummary(id);
    const sample = await loadTextSample(id);
    const res = await getGemini().generateStudyCards(book, sample);
    if (res && res.ok && kernel.store && typeof kernel.store.touchCache === 'function') {
      kernel.store.touchCache(cacheKey, res, 7 * 24 * 3600 * 1000);
    }
    return res;
  });

  handle('bookintel:gemini-compare', async (input = {}) => {
    const req = input && typeof input === 'object' ? input : {};
    const a = req.a != null ? req.a : (req.bookA != null ? req.bookA : req.documentA);
    const b = req.b != null ? req.b : (req.bookB != null ? req.bookB : req.documentB);
    const mode = String(req.mode || 'books');
    const cacheKey = C.stableId('gemini:compare', String(a || ''), String(b || ''), mode, String(req.nodeA || ''), String(req.nodeB || ''));
    if (!req.force && kernel.store && typeof kernel.store.readCache === 'function') {
      const cached = kernel.store.readCache(cacheKey);
      if (cached && cached.ok) return { ...cached, cached: true };
    }
    let comparison = null;
    const compareSvc = svc('compare');
    if (compareSvc && typeof compareSvc.run === 'function') {
      try { comparison = await compareSvc.run(req); } catch (_) { comparison = null; }
    }
    const bookA = loadBookSummary(a);
    const bookB = loadBookSummary(b);
    const topic = req.topic || `Deep comparison (${mode}) of these two works: similarities, differences, assumptions, methodologies, and conclusions.`;
    const gemRes = await getGemini().synthesizeBooks([bookA, bookB], topic);
    if (!gemRes || !gemRes.ok) {
      return { ...(gemRes || { ok: false, error: 'Gemini unavailable' }), comparison };
    }
    const out = {
      ok: true,
      comparison,
      gemini: {
        synthesis: gemRes.synthesis,
        commonThemes: gemRes.commonThemes,
        contrasts: gemRes.contrasts,
        connections: gemRes.connections,
        readingOrder: gemRes.readingOrder
      },
      model: gemRes.model,
      usage: gemRes.usage
    };
    if (kernel.store && typeof kernel.store.touchCache === 'function') {
      kernel.store.touchCache(cacheKey, out, 7 * 24 * 3600 * 1000);
    }
    return out;
  });

  return { registered: true };
}

module.exports = { registerBookIntelIpc };
