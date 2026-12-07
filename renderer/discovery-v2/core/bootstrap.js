/* ============================================================================
   Discovery v2 — composition root.

   mount(host, bridges) builds the unified UI inside a host element and returns
   { destroy(), on(event, fn), setState(patch) }. Nothing happens at require
   time. All host capabilities (IPC, store, settings, telemetry) are injected;
   no existing renderer module is imported and no localStorage is used.

   The standard view is always mounted. Graph/hybrid views from the sibling
   session are attached with attachViews() / bridges.views when they exist;
   that keeps this module loadable while those files are still being written.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.bootstrap = api;
    root.FDE.mount = api.mount;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const createStateModule = (typeof module === 'object' && module.exports)
    ? require('./state.js')
    : (root.FDE && root.FDE.state) || {};
  const standardModule = (typeof module === 'object' && module.exports)
    ? require('../views/standard-view.js')
    : ((root.FDE && root.FDE.views) || {});

  const createState = createStateModule.createState;
  const createStandardView = standardModule.createStandardView;

  function createBus() {
    const listeners = new Map();
    return {
      on(type, fn) {
        if (typeof fn !== 'function') return () => {};
        let set = listeners.get(type);
        if (!set) { set = new Set(); listeners.set(type, set); }
        set.add(fn);
        return () => set.delete(fn);
      },
      off(type, fn) {
        const set = listeners.get(type);
        if (set && fn) set.delete(fn);
      },
      emit(type, payload) {
        const set = listeners.get(type);
        if (!set) return 0;
        let sent = 0;
        for (const fn of Array.from(set)) {
          try { fn(payload); sent += 1; } catch (_) { /* isolate listeners */ }
        }
        return sent;
      },
      clear() { listeners.clear(); }
    };
  }

  function unwrap(result) {
    if (!result || typeof result !== 'object') return result;
    if (!Object.prototype.hasOwnProperty.call(result, 'ok')) return result;
    if (result.ok === false) return result;
    return result.data !== undefined ? result.data : (result.value !== undefined ? result.value : result);
  }

  function errorMessage(value) {
    if (!value) return 'Discovery request failed.';
    if (typeof value === 'string') return value;
    if (value.message) return String(value.message);
    if (value.error) return errorMessage(value.error);
    return 'Discovery request failed.';
  }

  const VALID_WORKSPACES = new Set([
    'feed', 'graph', 'wikipedia', 'academic', 'engines', 'openlib', 'browser', 'assistant', 'downloads'
  ]);
  const VALID_LAYOUTS = new Set(['cards', 'compact', 'grouped']);
  const SOURCE_GROUP_MAP = {
    all: { scope: 'all', sources: [] },
    academic: {
      scope: 'external',
      sources: ['arxiv', 'arxiv-papers', 'pubmed', 'semanticscholar', 'semantic-scholar', 'openalex', 'crossref', 'europepmc', 'doaj', 'nasa-ntrs']
    },
    wikipedia: {
      scope: 'external',
      sources: ['wikipedia', 'wikisource', 'wikidata', 'wikimedia-commons']
    },
    books: {
      scope: 'external',
      sources: ['annas-openlib', 'gutenberg', 'openlibrary', 'googlebooks', 'hathitrust', 'annas-legal']
    },
    web: {
      scope: 'external',
      sources: ['searxng', 'wayback', 'wikinews', 'github']
    },
    library: { scope: 'library', sources: [] }
  };

  function docKey(doc) {
    if (!doc || typeof doc !== 'object') return null;
    return doc.fingerprint || doc.id || doc.doi || doc.url || doc.title || null;
  }

  function secondaryKeys(doc) {
    if (!doc || typeof doc !== 'object') return [];
    const keys = [];
    if (doc.doi) keys.push('doi:' + String(doc.doi).trim().toLowerCase());
    if (doc.identifiers && typeof doc.identifiers === 'object') {
      if (doc.identifiers.md5) keys.push('md5:' + String(doc.identifiers.md5).trim().toLowerCase());
      if (doc.identifiers.arxiv) keys.push('arxiv:' + String(doc.identifiers.arxiv).trim().toLowerCase());
      if (doc.identifiers.doi) keys.push('doi:' + String(doc.identifiers.doi).trim().toLowerCase());
    }
    if (doc.url) keys.push('url:' + String(doc.url).trim().toLowerCase());
    if (doc.title && String(doc.title).trim().length >= 10) {
      keys.push('title:' + String(doc.title).trim().toLowerCase());
    }
    return keys;
  }

  function mount(host, bridges) {
    if (!host || typeof host.appendChild !== 'function') {
      throw new TypeError('FDE.mount requires a host element');
    }
    if (typeof createState !== 'function' || typeof createStandardView !== 'function') {
      throw new TypeError('FDE.mount requires core/state.js and views/standard-view.js');
    }

    const injected = bridges || {};
    const state = createState({ settings: injected.settings, initial: injected.initialState || {} });
    const bus = createBus();
    const attachedViews = [];
    const doc = typeof document !== 'undefined' ? document : null;
    let terminal = false;
    let cancelled = false;
    let searchId = null;
    let fanOutDoneFor = null;
    let pendingFanOutQuery = null;

    function maybeRunFanOut() {
      if (!pendingFanOutQuery || !searchId || fanOutDoneFor === searchId || cancelled || state.destroyed) return [];
      fanOutDoneFor = searchId;
      return fanOutSearch(pendingFanOutQuery, searchId);
    }

    function report(event, fields) {
      const t = injected.telemetry || {};
      const sink = t.track || t.record || t.event || t.log;
      if (typeof sink === 'function') {
        try { sink.call(t, event, fields || {}); } catch (_) { /* telemetry never breaks UI */ }
      }
      bus.emit('telemetry', { event, fields: fields || {} });
    }

    /* The renderer bridge is a plain method object (window.flipbook.unifiedDiscovery),
       not an ipcRenderer.invoke facade. Map logical names to those methods and
       normalize the {ok,data,error,warnings} envelope from contract section 1. */
    function call(name, params) {
      const ipc = injected.ipc || {};
      let promise;
      try {
        if (typeof ipc[name] === 'function') {
          promise = ipc[name](params || {});
        } else if (typeof ipc.invoke === 'function') {
          const channels = ipc.channels || {};
          promise = ipc.invoke(channels[name] || name, params || {});
        } else {
          return Promise.resolve({ ok: false, error: { code: 'NO_IPC_BRIDGE', message: 'Discovery bridge unavailable.' } });
        }
      } catch (err) {
        return Promise.resolve({ ok: false, error: { code: 'IPC_ERROR', message: errorMessage(err) } });
      }
      return Promise.resolve(promise).then((res) => {
        if (!res || typeof res !== 'object' || !Object.prototype.hasOwnProperty.call(res, 'ok')) {
          return { ok: true, data: res, warnings: [] };
        }
        const warnings = Array.isArray(res.warnings) ? res.warnings.slice(0, 20) : [];
        if (warnings.length) {
          state.set({ warnings: (state.select((s) => s.warnings) || []).concat(warnings).slice(-20) });
        }
        return {
          ok: res.ok !== false,
          data: res.data !== undefined ? res.data : res.value,
          error: res.error || null,
          warnings
        };
      }, (err) => ({ ok: false, error: { code: 'IPC_ERROR', message: errorMessage(err) }, warnings: [] }));
    }

    /* Legacy alias kept for third-party callers; all internal actions use call(). */
    function invoke(channel, payload) {
      return call(channel, payload).then((result) => (result.ok ? result.data : result));
    }

    function appendDocuments(documents) {
      if (!Array.isArray(documents) || !documents.length) return;
      const before = state.select((s) => s.results) || [];
      const seen = new Set();
      const merged = [];
      for (const item of before.concat(documents)) {
        const key = docKey(item) || ('row:' + merged.length);
        const extra = secondaryKeys(item);
        if (seen.has(key) || extra.some((k) => seen.has(k))) continue;
        seen.add(key);
        for (const k of extra) seen.add(k);
        merged.push(item);
      }
      state.set({ results: merged });
    }

    function setProgress(source, entry) {
      if (!source || state.destroyed) return;
      state.update((s) => {
        const progress = Object.assign({}, s.progress);
        progress[source] = Object.assign({}, progress[source] || {}, entry || {});
        return { progress };
      });
    }

    function recordRecentSearch(text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      const needle = clean.toLowerCase();
      const prev = state.select((s) => s.recentSearches) || [];
      const filtered = prev.filter((entry) => {
        const val = typeof entry === 'string' ? entry : (entry && (entry.text || entry.query || entry.label)) || '';
        return val && val.trim().toLowerCase() !== needle;
      });
      state.set({ recentSearches: [clean].concat(filtered).slice(0, 20) });
    }

    function hideBrowserIfPresent() {
      try {
        const browse = injected.discoveryHub && injected.discoveryHub.browse;
        if (browse && typeof browse.hide === 'function') {
          return Promise.resolve(browse.hide()).catch(() => ({ ok: false }));
        }
      } catch (_) { /* best-effort */ }
      return Promise.resolve({ ok: true });
    }

    /** Consume one progressive search event (contract section 3). */
    function ingest(raw) {
      if (!raw || typeof raw !== 'object') return;
      let warnings = [];
      if (Object.prototype.hasOwnProperty.call(raw, 'ok')) {
        if (Array.isArray(raw.warnings)) warnings = raw.warnings.slice(0, 20);
        if (warnings.length) state.set({ warnings: (state.select((s) => s.warnings) || []).concat(warnings).slice(-20) });
        if (raw.ok === false) {
          const err = raw.error || { code: 'SEARCH_FAILED', message: errorMessage(raw.error) };
          terminal = true;
          state.set({ status: state.select((s) => s.results || []).length ? 'partial' : 'failed', error: err });
          bus.emit('error', err);
          return;
        }
        raw = raw.data;
        if (!raw || typeof raw !== 'object') return;
      }
      const event = raw;
      if (typeof event.type !== 'string') return;
      if (event.type !== 'error' && event.type !== 'status' && terminal
          && (event.type === 'results' || event.type === 'ranked' || event.type === 'done')) return;
      if (event.type === 'error') {
        terminal = true;
        const err = { code: 'SEARCH_FAILED', message: errorMessage(event.error || event.message) };
        state.set({ status: state.select((s) => s.results || []).length ? 'partial' : 'failed', error: err });
        bus.emit('error', err);
        bus.emit('event', event);
        return;
      }
      if (event.type === 'status' && (event.searchId || event.search_id)) {
        searchId = event.searchId || event.search_id;
        state.set({ searchId });
      }
      if (event.type === 'results') {
        appendDocuments(event.documents);
        state.update((s) => {
          const progress = Object.assign({}, s.progress);
          const current = progress[event.source] || {};
          progress[event.source] = Object.assign({}, current, {
            status: 'complete', count: (event.documents || []).length, error: null
          });
          return { progress };
        });
      } else if (event.type === 'status') {
        state.update((s) => {
          const progress = Object.assign({}, s.progress);
          progress[event.source] = {
            status: event.status, count: event.count == null ? (progress[event.source] || {}).count : event.count,
            ms: event.ms == null ? null : event.ms, error: event.error || null
          };
          return { progress, status: event.status === 'failed' ? 'partial' : s.status };
        });
      } else if (event.type === 'ranked') {
        const ranked = Array.isArray(event.documents) ? event.documents.slice() : [];
        const existing = state.select((s) => s.results) || [];
        const seen = new Set();
        const merged = [];
        for (const item of ranked.concat(existing)) {
          const key = docKey(item) || ('row:' + merged.length);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
        state.set({ results: merged });
      } else if (event.type === 'dedupe') {
        report('dedupe', { removed: event.removed });
      } else if (event.type === 'done') {
        state.set({
          status: event.partial ? 'partial' : 'complete',
          progress: Object.assign({}, state.select((s) => s.progress), {
            summary: { total: event.total, elapsedMs: event.elapsedMs, partial: Boolean(event.partial) }
          })
        });
        maybeRunFanOut();
      }
      bus.emit('event', event);
      report('search.' + event.type, { source: event.source, count: event.count });
    }

    function consume(result) {
      if (!result) return Promise.resolve();
      if (typeof result[Symbol.asyncIterator] === 'function' || typeof result[Symbol.iterator] === 'function') {
        const iterator = typeof result[Symbol.asyncIterator] === 'function'
          ? result[Symbol.asyncIterator]() : result[Symbol.iterator]();
        const step = () => iterator.next().then((next) => {
          if (next.done) return undefined;
          ingest(next.value);
          return step();
        });
        return Promise.resolve(step()).catch((err) => {
          state.set({ status: 'failed', error: { message: errorMessage(err) } });
        });
      }
      if (Array.isArray(result.events)) {
        result.events.forEach(ingest);
      } else if (result && typeof result.type === 'string') {
        ingest(result);
      }
      if (result && result.ok === false && result.error) {
        state.set({ status: 'failed', error: { message: errorMessage(result.error) } });
        bus.emit('error', result.error);
      }
      return Promise.resolve();
    }

    /** Merge graph-build/expand/filter payloads into state.graph by identity. */
    function applyGraph(payload) {
      if (!payload) return null;
      const incoming = Array.isArray(payload) ? { nodes: payload, edges: [] } : (payload.graph || payload);
      if (!incoming || !Array.isArray(incoming.nodes)) return null;
      const previous = state.select((s) => s.graph) || { nodes: [], edges: [] };
      const nodes = [];
      const byId = new Map();
      for (const node of previous.nodes.concat(incoming.nodes)) {
        const key = node && (node.id || node.key);
        if (!key || byId.has(key)) continue;
        byId.set(key, node);
        nodes.push(node);
      }
      const edges = [];
      const edgeIds = new Set();
      for (const edge of (previous.edges || []).concat(Array.isArray(incoming.edges) ? incoming.edges : [])) {
        const key = edge && (edge.id || (edge.source + '->' + edge.target));
        if (!key || edgeIds.has(key)) continue;
        edgeIds.add(key);
        edges.push(edge);
      }
      const graph = {
        nodes,
        edges,
        meta: Object.assign({}, previous.meta || {}, incoming.meta || {}),
        id: incoming.id || previous.id || searchId || 'adhoc'
      };
      state.set({ graph });
      bus.emit('graph', graph);
      return graph;
    }

    function normalizeWikipediaDocs(rows) {
      return rows.map((r, idx) => {
        const title = (r && r.title) || 'Wikipedia article';
        const pid = r && r.pageid != null ? String(r.pageid) : (title || String(idx));
        return {
          id: 'wiki:' + pid,
          fingerprint: 'wiki:' + pid,
          source: 'wikipedia',
          sourceName: 'Wikipedia',
          kind: 'article',
          title,
          abstract: (r && (r.extract || r.snippet || r.description)) || '',
          thumbnailUrl: (r && r.thumbnail) || null,
          url: (r && r.url) || null,
          previewUrl: (r && r.url) || null,
          openAccess: true,
          availability: 'open_access',
          fileFormats: ['html', 'pdf'],
          keywords: Array.isArray(r && r.categories) ? r.categories : [],
          language: (r && r.lang) || 'en',
          identifiers: {
            wikipediaPageId: r && r.pageid != null ? r.pageid : null,
            wikipediaTitle: title
          },
          raw: r
        };
      });
    }

    function normalizeAnnasDocs(rows) {
      return rows.map((r, idx) => {
        const md5 = (r && (r.md5 || r.id)) || '';
        const ext = (r && (r.extension || r.format)) || '';
        const authors = Array.isArray(r && r.authors) ? r.authors
          : (r && r.author ? String(r.author).split(/[,;]/).map((s) => s.trim()).filter(Boolean) : []);
        const url = (r && (r.url || r.sourceUrl)) || null;
        return {
          id: 'annas-openlib:' + (md5 || idx),
          fingerprint: md5 ? ('md5:' + md5) : undefined,
          source: 'annas-openlib',
          sourceName: "Anna's Archive / OpenlibExtended",
          kind: 'book',
          title: (r && r.title) || 'Untitled book',
          authors,
          abstract: (r && (r.description || r.abstract)) || '',
          year: (r && r.year) || null,
          language: (r && r.language) || null,
          thumbnailUrl: (r && (r.coverUrl || r.thumbnailUrl)) || null,
          fileFormats: ext ? [String(ext).toLowerCase()] : [],
          url,
          previewUrl: url,
          availability: 'preview',
          openAccess: false,
          identifiers: { md5: md5 || null },
          raw: r
        };
      });
    }

    function normalizeSearxngDocs(rows) {
      return rows.map((r, idx) => {
        const url = (r && (r.url || r.link || r.href)) || null;
        return {
          id: 'searxng:' + (url || (r && r.title) || idx),
          fingerprint: url ? ('url:' + url) : undefined,
          source: 'searxng',
          sourceName: 'SearXNG',
          kind: 'webpage',
          title: (r && r.title) || url || 'Web result',
          abstract: (r && (r.snippet || r.content || r.abstract || r.description)) || '',
          url,
          previewUrl: url,
          openAccess: true,
          availability: 'open_access',
          fileFormats: ['html'],
          raw: r
        };
      });
    }

    function normalizePapersDocs(rows) {
      return rows.map((r, idx) => {
        const arxivId = (r && (r.arxivId || (r.raw && r.raw.arxivId) || r.id)) || '';
        const url = (r && (r.landingUrl || r.url)) || null;
        const pdfUrl = (r && (r.pdfUrl || r.downloadUrl)) || null;
        return {
          id: 'arxiv-papers:' + (arxivId || idx),
          fingerprint: arxivId ? ('arxiv:' + arxivId) : undefined,
          source: 'arxiv-papers',
          sourceName: 'arXiv Papers',
          kind: 'paper',
          title: (r && r.title) || 'Untitled paper',
          authors: Array.isArray(r && r.authors) ? r.authors : [],
          abstract: (r && (r.abstract || r.summary)) || '',
          year: (r && r.year) || null,
          url,
          previewUrl: url,
          downloadUrl: pdfUrl,
          openAccess: Boolean(pdfUrl || (r && r.openAccess !== false)),
          availability: 'open_access',
          fileFormats: pdfUrl ? ['pdf'] : [],
          identifiers: arxivId ? { arxiv: String(arxivId) } : {},
          keywords: Array.isArray(r && r.categories) ? r.categories : [],
          raw: r
        };
      });
    }

    function fanOutSearch(nextQuery, activeSearchId) {
      const trimmedText = String((nextQuery && nextQuery.text) || '').trim();
      if (!trimmedText || nextQuery.scope === 'library') return [];

      const selectedSources = Array.isArray(nextQuery.sources) ? nextQuery.sources.filter(Boolean) : [];
      const sourceGroup = state.select((s) => s.sourceGroup) || 'all';
      const wants = (sourceId, groupOk) => (
        selectedSources.length > 0 ? selectedSources.indexOf(sourceId) !== -1 : groupOk(sourceGroup)
      );
      const isCurrent = () => !cancelled && !state.destroyed && searchId === activeSearchId;
      const tasks = [];

      const progress = state.select((s) => s.progress) || {};
      const alreadyDone = (id) => {
        const entry = progress[id];
        return Boolean(entry && (entry.status === 'complete' || Number(entry.count) > 0));
      };

      if (injected.wikipedia && typeof injected.wikipedia.search === 'function'
          && !alreadyDone('wikipedia')
          && trimmedText.length >= 2 && wants('wikipedia', (g) => g === 'all' || g === 'wikipedia')) {
        const t0 = Date.now();
        setProgress('wikipedia', { status: 'searching', count: 0, ms: null, error: null });
        tasks.push(
          Promise.resolve(injected.wikipedia.search({ query: trimmedText, limit: 8 })).then((res) => {
            if (!isCurrent()) return;
            const payload = unwrap(res);
            if (!res || res.ok === false) {
              setProgress('wikipedia', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
              return;
            }
            const rows = Array.isArray(payload && payload.results) ? payload.results
              : (Array.isArray(res && res.results) ? res.results : []);
            const documents = normalizeWikipediaDocs(rows);
            ingest({ type: 'results', source: 'wikipedia', documents });
            setProgress('wikipedia', { status: 'complete', count: documents.length, ms: Date.now() - t0, error: null });
          }).catch(() => {
            if (isCurrent()) setProgress('wikipedia', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
          })
        );
      }

      if (injected.annas && typeof injected.annas.search === 'function'
          && !alreadyDone('annas-openlib')
          && (wants('annas-openlib', (g) => g === 'all' || g === 'books') || selectedSources.indexOf('annas') !== -1)) {
        const t0 = Date.now();
        setProgress('annas-openlib', { status: 'searching', count: 0, ms: null, error: null });
        tasks.push(
          Promise.resolve(injected.annas.search({ query: trimmedText, page: 1, limit: 10 })).then((res) => {
            if (!isCurrent()) return;
            if (!res || res.ok === false) {
              setProgress('annas-openlib', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
              return;
            }
            const rows = Array.isArray(res.results) ? res.results
              : (Array.isArray(res.data && res.data.results) ? res.data.results : []);
            const documents = normalizeAnnasDocs(rows);
            ingest({ type: 'results', source: 'annas-openlib', documents });
            setProgress('annas-openlib', { status: 'complete', count: documents.length, ms: Date.now() - t0, error: null });
          }).catch(() => {
            if (isCurrent()) setProgress('annas-openlib', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
          })
        );
      }

      if (injected.ldr && typeof injected.ldr.search === 'function'
          && !alreadyDone('searxng')
          && trimmedText.length >= 2 && wants('searxng', (g) => g === 'all' || g === 'web')) {
        const t0 = Date.now();
        setProgress('searxng', { status: 'searching', count: 0, ms: null, error: null });
        tasks.push(
          Promise.resolve(injected.ldr.search({ engine: 'searxng', query: trimmedText, limit: 8 })).then((res) => {
            if (!isCurrent()) return;
            const payload = (res && (res.value || res.data)) || res;
            if (!res || res.ok === false || (payload && payload.degraded)) {
              setProgress('searxng', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
              return;
            }
            const rows = Array.isArray(payload && payload.results) ? payload.results : [];
            const documents = normalizeSearxngDocs(rows);
            ingest({ type: 'results', source: 'searxng', documents });
            setProgress('searxng', { status: 'complete', count: documents.length, ms: Date.now() - t0, error: null });
          }).catch(() => {
            if (isCurrent()) setProgress('searxng', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
          })
        );
      }

      if (injected.discoveryHub && typeof injected.discoveryHub.papers === 'function'
          && wants('arxiv-papers', (g) => g === 'all' || g === 'academic')) {
        const t0 = Date.now();
        setProgress('arxiv-papers', { status: 'searching', count: 0, ms: null, error: null });
        tasks.push(
          Promise.resolve(injected.discoveryHub.papers({ query: trimmedText, limit: 10, sources: ['arxiv'] })).then((res) => {
            if (!isCurrent()) return;
            const payload = (res && (res.value || res.data)) || res;
            if (!res || res.ok === false) {
              setProgress('arxiv-papers', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
              return;
            }
            const rows = (payload && (Array.isArray(payload.items) ? payload.items
              : (Array.isArray(payload.results) ? payload.results : []))) || [];
            const documents = normalizePapersDocs(rows);
            ingest({ type: 'results', source: 'arxiv-papers', documents });
            setProgress('arxiv-papers', { status: 'complete', count: documents.length, ms: Date.now() - t0, error: null });
          }).catch(() => {
            if (isCurrent()) setProgress('arxiv-papers', { status: 'unavailable', count: 0, ms: Date.now() - t0, error: null });
          })
        );
      }

      return tasks;
    }

    const actions = {
      bridges: injected,
      ipc: injected.ipc || null,
      emit(type, payload) {
        bus.emit(type, payload);
        report('ui.' + type, payload && typeof payload === 'object' ? { source: payload.source } : {});
      },
      ingest,
      search(query) {
        const nextQuery = Object.assign({}, state.select((s) => s.query) || {}, query || {});
        terminal = false;
        cancelled = false;
        searchId = 'q-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        const activeSearchId = searchId;
        fanOutDoneFor = null;
        pendingFanOutQuery = nextQuery;
        state.set({
          query: nextQuery, status: 'searching', error: null, searchId,
          results: [], progress: {}, graph: null
        });
        recordRecentSearch(nextQuery.text);
        report('search.start', { scope: nextQuery.scope, sourceCount: (nextQuery.sources || []).length });

        const hasIpc = Boolean(injected.ipc && (typeof injected.ipc.search === 'function' || typeof injected.ipc.invoke === 'function'));
        const immediateTasks = hasIpc ? [] : maybeRunFanOut();

        return call('search', Object.assign({}, nextQuery, { searchId })).then((result) => {
          if (!result.ok) {
            if (result.error && result.error.code === 'NO_IPC_BRIDGE') {
              const tasks = immediateTasks.length ? immediateTasks : maybeRunFanOut();
              if (tasks.length > 0) {
                return Promise.allSettled(tasks).then(() => {
                  if (!cancelled && !state.destroyed && searchId === activeSearchId) {
                    state.set({ status: 'complete' });
                  }
                  return { ok: true, data: { results: state.select((s) => s.results) || [] }, warnings: [] };
                });
              }
            }
            terminal = true;
            state.set({ status: 'failed', error: result.error || { code: 'SEARCH_FAILED', message: 'Search failed.' } });
            bus.emit('error', result.error);
          } else if (!result.data || !result.data.streaming) {
            consume(result.data);
            maybeRunFanOut();
          }
          return result;
        });
      },
      cancel() {
        const id = searchId || state.select((s) => s.searchId) || null;
        cancelled = true;
        return call('cancel', { searchId: id }).then((result) => {
          terminal = true;
          state.set({ status: 'cancelled' });
          bus.emit('cancel', result.ok ? result.data : result.error);
          return result;
        });
      },
      suggest(text) {
        const ipc = injected.ipc || {};
        if (typeof ipc.suggest === 'function') {
          return Promise.resolve(ipc.suggest(text)).then(unwrap).catch(() => []);
        }
        const history = state.select((s) => s.recentSearches) || [];
        const needle = String(text || '').toLowerCase();
        return Promise.resolve(history.filter((entry) => {
          const value = typeof entry === 'string' ? entry : (entry && entry.text) || '';
          return needle && value.toLowerCase().indexOf(needle) !== -1;
        }));
      },
      setQueryText(text) { return state.set({ query: Object.assign({}, state.select((s) => s.query), { text: String(text || '') }) }); },
      setScope(scope) { return state.set({ query: Object.assign({}, state.select((s) => s.query), { scope }) }); },
      setSort(sort) { return state.set({ query: Object.assign({}, state.select((s) => s.query), { sort }) }); },
      setSources(sources) { return state.set({ query: Object.assign({}, state.select((s) => s.query), { sources: sources.slice() }) }); },
      setFilters(filters) {
        const query = state.select((s) => s.query);
        return state.set({ query: Object.assign({}, query, { filters: Object.assign({}, query.filters, filters) }) });
      },
      setWorkspace(id) {
        const nextWorkspace = VALID_WORKSPACES.has(id) ? id : 'feed';
        const prev = state.select((s) => s.workspace) || 'feed';
        if (nextWorkspace !== 'browser') hideBrowserIfPresent();
        const nextState = state.set({ workspace: nextWorkspace });
        bus.emit('workspace', { workspace: nextWorkspace, previous: prev });
        report('ui.workspace', { workspace: nextWorkspace });
        return nextState;
      },
      setSourceGroup(groupId) {
        const group = Object.prototype.hasOwnProperty.call(SOURCE_GROUP_MAP, groupId) ? groupId : 'all';
        const mapping = SOURCE_GROUP_MAP[group];
        const query = state.select((s) => s.query) || {};
        const nextState = state.set({
          sourceGroup: group,
          query: Object.assign({}, query, {
            scope: mapping.scope,
            sources: mapping.sources.slice()
          })
        });
        bus.emit('sourceGroup', { sourceGroup: group });
        return nextState;
      },
      setLayout(layout) {
        const nextLayout = VALID_LAYOUTS.has(layout) ? layout : 'cards';
        const prefs = state.select((s) => s.preferences) || {};
        const nextState = state.set({
          preferences: Object.assign({}, prefs, { layout: nextLayout })
        });
        bus.emit('layout', { layout: nextLayout });
        return nextState;
      },
      openInBrowser(url) {
        actions.setWorkspace('browser');
        bus.emit('openInBrowser', { url: url || null });
        const browse = injected.discoveryHub && injected.discoveryHub.browse;
        if (browse && typeof browse.navigate === 'function') {
          return Promise.resolve(url ? browse.navigate(url) : browse.show && browse.show()).catch((err) => ({
            ok: false, error: { code: 'BROWSER_ERROR', message: errorMessage(err) }
          }));
        }
        return Promise.resolve({ ok: false, error: { code: 'NO_BROWSER_BRIDGE', message: 'Embedded browser unavailable.' } });
      },
      askAssistant(docOrPage) {
        const patch = { workspace: 'assistant' };
        if (docOrPage && typeof docOrPage === 'object') {
          const docId = docOrPage.id || docOrPage.docId || docOrPage.fingerprint;
          if (docId) {
            patch.selection = Object.assign({}, state.select((s) => s.selection) || {}, {
              resultId: String(docId),
              nodeId: String(docId)
            });
          }
          if (docOrPage.text != null || !docId || docOrPage.url || docOrPage.abstract || docOrPage.extract) {
            patch.browserContext = {
              title: docOrPage.title || '',
              url: docOrPage.url || docOrPage.previewUrl || docOrPage.landingUrl || '',
              text: docOrPage.text || docOrPage.abstract || docOrPage.extract || docOrPage.description || ''
            };
          }
        }
        hideBrowserIfPresent();
        state.set(patch);
        bus.emit('askAssistant', docOrPage || null);
        return state.get();
      },
      openBook(bookId) {
        const id = bookId && typeof bookId === 'object' ? (bookId.bookId || bookId.id) : bookId;
        if (!id) return Promise.resolve({ ok: false, error: { code: 'NO_BOOK_ID', message: 'Book id required.' } });
        bus.emit('openBook', { bookId: id });
        if (injected.store && typeof injected.store.openBook === 'function') {
          return Promise.resolve(injected.store.openBook(id));
        }
        if (injected.reader && typeof injected.reader.openBook === 'function') {
          return Promise.resolve(injected.reader.openBook(id));
        }
        if (injected.library && typeof injected.library.openBook === 'function') {
          return Promise.resolve(injected.library.openBook(id));
        }
        if (injected.store && typeof injected.store.navigate === 'function') {
          return Promise.resolve(injected.store.navigate('reader', { bookId: id }));
        }
        return Promise.resolve({ ok: false, error: { code: 'NO_BOOK_OPENER', message: 'Book reader unavailable.' } });
      },
      enqueueDownload(doc) {
        if (!doc || typeof doc !== 'object') {
          return Promise.resolve({ ok: false, error: { code: 'INVALID_DOCUMENT', message: 'No document provided.' } });
        }
        bus.emit('download', doc);
        if (injected.discoveryHub && typeof injected.discoveryHub.download === 'function') {
          const raw = Object.assign({}, doc.raw || {});
          if (!raw.pdfUrl && doc.downloadUrl) raw.pdfUrl = doc.downloadUrl;
          if (!raw.arxivId && doc.identifiers && doc.identifiers.arxiv) raw.arxivId = doc.identifiers.arxiv;
          if (!raw.doi && (doc.doi || (doc.identifiers && doc.identifiers.doi))) {
            raw.doi = doc.doi || doc.identifiers.doi;
          }
          const md5 = doc.md5 || (doc.identifiers && doc.identifiers.md5) || raw.md5 || null;
          if (md5 && !raw.md5) raw.md5 = md5;
          const item = Object.assign({}, doc, {
            kind: doc.kind === 'book' ? 'book' : 'paper',
            md5,
            raw
          });
          return Promise.resolve(injected.discoveryHub.download([item])).catch((err) => ({
            ok: false, error: { code: 'DOWNLOAD_FAILED', message: errorMessage(err) }
          }));
        }
        return actions.download(doc);
      },
      selectResult(id, document) {
        const selection = Object.assign({}, state.select((s) => s.selection), { resultId: id, nodeId: id || null });
        state.set({ selection });
        bus.emit('selection', { selection, document: document || null });
      },
      selectNode(id, node) {
        const selection = Object.assign({}, state.select((s) => s.selection), { nodeId: id, resultId: id || null });
        state.set({ selection });
        bus.emit('selection', { selection, node: node || null });
      },
      importDocument(document) {
        bus.emit('import', document);
        report('import.request', { source: document && document.source });
        const id = document && (document.id || document.docId);
        return call('import', {
          id: id != null ? String(id) : '',
          source: (document && document.source) || 'unknown',
          format: (document && document.format) || 'source_link',
          targetFolderId: (document && document.targetFolderId) || null,
          searchId
        }).then((res) => {
          if (!res.ok && res.error && res.error.code === 'not_found'
              && document && document.source === 'wikipedia'
              && injected.wikipedia && typeof injected.wikipedia.importArticle === 'function') {
            return Promise.resolve(injected.wikipedia.importArticle({
              title: document.title,
              lang: document.language || 'en'
            }));
          }
          return res;
        });
      },
      download(document) {
        if (!document || (!document.openAccess && document.availability !== 'open_access') || !document.downloadUrl) {
          const result = { ok: false, error: { code: 'DOWNLOAD_NOT_PERMITTED', message: 'No authorized download is available for this item.' } };
          bus.emit('download', { document, result });
          return Promise.resolve(result);
        }
        bus.emit('download', document);
        if (injected.ipc && (typeof injected.ipc['discovery:download'] === 'function' || typeof injected.ipc.invoke === 'function')) {
          return invoke('discovery:download', document);
        }
        if (injected.discoveryHub && typeof injected.discoveryHub.download === 'function') {
          return actions.enqueueDownload(document);
        }
        return invoke('discovery:download', document);
      },
      preview(document) { return actions.openExternal(document && (document.previewUrl || document.url)); },
      readOnline(document) { return actions.openExternal(document && (document.url || document.sourceUrl)); },
      openExternal(url) {
        if (!url) return Promise.resolve({ ok: false, error: { code: 'NO_URL' } });
        const target = injected.shell && typeof injected.shell.openExternal === 'function'
          ? injected.shell.openExternal
          : (injected.ipc && typeof injected.ipc.openExternal === 'function' ? injected.ipc.openExternal : null);
        bus.emit('openExternal', url);
        if (!target) return Promise.resolve({ ok: false, error: { code: 'NO_EXTERNAL_OPENER' } });
        try { return Promise.resolve(target(url)); } catch (err) {
          return Promise.resolve({ ok: false, error: { message: errorMessage(err) } });
        }
      },
      bookmark(document) { return actions.feedback('saved', document); },
      addToCollection(document) { return actions.feedback('saved', document); },
      addToReadingList(document) { return actions.feedback('saved', document); },
      exploreConnections(document) {
        bus.emit('exploreConnections', document);
        const documents = document ? [document] : [];
        const ids = documents.map((d) => String(d && (d.id || d.docId) || '')).filter(Boolean);
        return call('graphBuild', {
          searchId, documentIds: ids, documents,
          roots: documents.slice(0, 25).map((d) => ({ id: String(d.id || d.docId), kind: d.kind || 'book' })),
          maxNodes: 200, maxDepth: 2, includeCitations: true, evidenceRequired: true
        }).then((result) => {
          if (result.ok) applyGraph(result.data);
          return result;
        });
      },
      findSimilar(document) {
        bus.emit('findSimilar', document);
        return call('recommendations', {
          documentId: document && String(document.id || document.docId || ''),
          limit: 10, strategy: 'hybrid', excludeIds: []
        });
      },
      expandConcept(node) {
        bus.emit('expandConcept', node);
        return call('graphExpand', {
          graphId: (state.select((s) => s.graph) || {}).id || searchId || 'adhoc',
          graph: state.select((s) => s.graph) || { nodes: [], edges: [] },
          nodeId: node && String(node.id || node.key || node.label || ''),
          depth: 1, maxNodes: 50, hops: 1, relationTypes: []
        }).then((result) => {
          if (result.ok) applyGraph(result.data);
          return result;
        });
      },
      filterGraph(filters) {
        return call('graphFilter', {
          graphId: (state.select((s) => s.graph) || {}).id || searchId || 'adhoc',
          graph: state.select((s) => s.graph) || { nodes: [], edges: [] },
          filters: filters || {},
          maxNodes: 200
        }).then((result) => {
          if (result.ok) applyGraph(result.data);
          return result;
        });
      },
      feedback(signal, payload) {
        bus.emit('feedback', { signal, payload });
        const document = payload && payload.document ? payload.document : payload;
        const kind = ({ bookmark: 'saved', saved: 'saved', collection: 'saved', reading_list: 'saved',
          opened: 'opened', relevant: 'relevant', irrelevant: 'irrelevant', dismissed: 'dismissed' })[signal] || 'relevant';
        return call('feedback', {
          documentId: String(document && (document.id || document.docId) || ''),
          kind, searchId, source: document && document.source || null,
          score: signal === 'irrelevant' || signal === 'dismissed' ? -1 : 1,
          note: ''
        });
      },
      history() { return call('history', { action: 'list', limit: 20, offset: 0, query: '' }); },
      getSettings() { return call('settingsGet', { keys: [] }); },
      setSettings(patch) { return call('settingsSet', { patch: patch || {} }); }
    };

    /* Components emit bus events instead of calling actions directly. Wire the
       ones that must reach the main engine. The subscription is disposed in
       destroy() together with the state subscription. */
    const actionBindings = [
      bus.on('search', (payload) => { void actions.search(payload); }),
      bus.on('graph:filter', (payload) => { void actions.filterGraph(payload); }),
      bus.on('filterGraph', (payload) => { void actions.filterGraph(payload); }),
      bus.on('exploreConnections', (payload) => { void actions.exploreConnections(payload); }),
      bus.on('expandConcept', (payload) => { void actions.expandConcept(payload); }),
      bus.on('findSimilar', (payload) => { void actions.findSimilar(payload); })
    ];

    const rootEl = doc ? doc.createElement('div') : null;
    const standardView = createStandardView({ state, actions, bridges: injected });
    if (rootEl) {
      rootEl.className = 'fde-root fde-app';
      rootEl.setAttribute('data-fde-root', '');
      rootEl.appendChild(standardView.el);
      host.appendChild(rootEl);
    }

    function viewPatch(next) {
      return {
        results: next.results,
        status: next.status,
        error: next.error,
        warnings: next.warnings || [],
        progress: next.progress,
        sources: next.sources,
        query: next.query,
        workspace: next.workspace || 'feed',
        sourceGroup: next.sourceGroup || 'all',
        browserContext: next.browserContext || null,
        selection: next.selection,
        preferences: next.preferences,
        recentSearches: next.recentSearches,
        history: next.history,
        graph: next.graph
      };
    }

    const unsubscribeState = state.subscribe((next) => {
      const patch = viewPatch(next);
      if (standardView && typeof standardView.update === 'function') standardView.update(patch);
      for (const view of attachedViews) {
        if (typeof view.update === 'function') {
          try { view.update(patch.results, patch.graph); } catch (_) { /* keep other views alive */ }
        }
      }
    });

    /** Add prebuilt graph/hybrid views supplied by the sibling session. */
    function attachViews(views) {
      const list = Array.isArray(views) ? views : (views ? Object.keys(views).map((key) => views[key]) : []);
      for (const view of list) {
        if (!view || !view.el || attachedViews.indexOf(view) !== -1) continue;
        attachedViews.push(view);
        if (rootEl) rootEl.appendChild(view.el);
        if (typeof view.update === 'function') {
          try { view.update(state.select((s) => s.results), state.select((s) => s.graph)); } catch (_) { /* isolated */ }
        }
      }
      return attachedViews.slice();
    }

    if (injected.views) attachViews(injected.views);
    if (standardView && typeof standardView.update === 'function') standardView.update(viewPatch(state.get()));

    // Populate available sources lazily from the unified backend (best-effort).
    if (injected.ipc && (typeof injected.ipc.sources === 'function' || typeof injected.ipc.invoke === 'function')) {
      call('sources', {}).then((res) => {
        if (!state.destroyed && res.ok && Array.isArray(res.data) && !(state.select((s) => s.sources) || []).length) {
          state.set({ sources: res.data });
        }
      }).catch(() => {});
    }

    function destroy() {
      if (typeof unsubscribeState === 'function') unsubscribeState();
      for (const off of actionBindings) { try { off(); } catch (_) { /* isolated */ } }
      for (const view of attachedViews) {
        if (typeof view.destroy === 'function') { try { view.destroy(); } catch (_) { /* isolated */ } }
      }
      if (standardView && typeof standardView.destroy === 'function') standardView.destroy();
      bus.clear();
      const finished = state.destroy();
      if (rootEl && rootEl.parentNode === host) host.removeChild(rootEl);
      return finished;
    }

    return {
      destroy,
      on(type, fn) { return bus.on(type, fn); },
      off(type, fn) { bus.off(type, fn); },
      setState(patch) { return state.set(patch); },
      attachViews,
      ingest,
      actions,
      get state() { return state.get(); },
      get views() { return { standard: standardView, attached: attachedViews.slice() }; }
    };
  }

  return { mount, createBus };
});
