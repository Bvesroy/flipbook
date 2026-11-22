/* ============================================================================
   Discovery: the IPC surface.

   The same envelope every other bridge in this app uses, for the same reason: a
   pane that has to distinguish "the network is down" from "the renderer crashed"
   otherwise ends up guessing from a rejected promise.

   Inputs are bounded here, not in the service, because this is the trust
   boundary. A URL from the renderer is only ever an address to display, never a
   file to write; a download is named by card identity, never by path; a search
   query is a string, a page is a small integer, and a concurrency value is inside
   the queue's own range before it reaches the queue.
   ========================================================================== */

const { SOURCES, SORT_OPTIONS } = require('./constants');
const MAX_QUERY = 200;

function failure(err, code = 'error') {
  return {
    ok: false,
    code: (err && err.code) || code,
    error: err && err.message ? err.message : 'The discovery request failed.'
  };
}

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      return value && value.ok === false ? value : { ok: true, value };
    } catch (err) {
      return failure(err);
    }
  };
}

function text(value, max = MAX_QUERY) {
  return String(value == null ? '' : value).slice(0, max);
}

/** A filter value is a string or nothing: an object would stringify to
 *  "[object Object]" and reach the mirror as a literal. */
function filterText(value, max = 20) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function int(value, lo, hi, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function rect(value) {
  const source = value && typeof value === 'object' ? value : {};
  const pick = (key, max) => {
    const n = Number(source[key]);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(max, Math.round(n)));
  };
  return { x: pick('x', 20000), y: pick('y', 20000), width: pick('width', 20000), height: pick('height', 20000) };
}

function searchParams(params = {}) {
  const source = params && typeof params === 'object' ? params : {};
  const filters = source.filters && typeof source.filters === 'object'
    ? {
        format: filterText(source.filters.format, 20),
        language: filterText(source.filters.language, 20),
        yearFrom: source.filters.yearFrom ? int(source.filters.yearFrom, 1000, 2200, null) : null,
        yearTo: source.filters.yearTo ? int(source.filters.yearTo, 1000, 2200, null) : null,
        withCover: source.filters.withCover === true,
        author: filterText(source.filters.author, 100),
        domain: filterText(source.filters.domain || source.filters.subject, 100),
        subject: filterText(source.filters.domain || source.filters.subject, 100),
        repository: filterText(source.filters.repository || source.filters.source, 50),
        source: filterText(source.filters.repository || source.filters.source, 50),
        openAccess: source.filters.openAccess === true || source.filters.openAccessOnly === true,
        openAccessOnly: source.filters.openAccess === true || source.filters.openAccessOnly === true,
        hasPdf: source.filters.hasPdf === true || source.filters.pdfOnly === true,
        pdfOnly: source.filters.hasPdf === true || source.filters.pdfOnly === true,
        publicationType: filterText(source.filters.publicationType || source.filters.type || source.filters.docType, 50),
        type: filterText(source.filters.publicationType || source.filters.type || source.filters.docType, 50),
        docType: filterText(source.filters.publicationType || source.filters.type || source.filters.docType, 50),
        peerReviewed: source.filters.peerReviewed === true || source.filters.peerReviewedOnly === true,
        peerReviewedOnly: source.filters.peerReviewed === true || source.filters.peerReviewedOnly === true,
        journal: filterText(source.filters.journal || source.filters.venue, 100),
        venue: filterText(source.filters.journal || source.filters.venue, 100),
        conference: typeof source.filters.conference === 'string' ? filterText(source.filters.conference, 100) : (source.filters.conference === true ? true : null),
        license: filterText(source.filters.license, 50)
      }
    : {};
  return {
    query: text(source.query),
    sources: Array.isArray(source.sources)
      ? source.sources.filter((s) => SOURCES.includes(s))
      : undefined,
    limit: int(source.limit, 1, 50, 20),
    page: int(source.page, 1, 60, 1),
    filters,
    sort: SORT_OPTIONS.includes(source.sort) ? source.sort : 'relevance',
    force: source.force === true,
    searchId: source.searchId ? text(source.searchId, 80) : null
  };
}

function askParams(params = {}) {
  const source = params && typeof params === 'object' ? params : {};
  const context = source.context && typeof source.context === 'object' ? source.context : {};
  return {
    question: text(source.question, 4000),
    mode: ['summarise', 'queries', 'explain', 'compare'].includes(source.mode) ? source.mode : 'summarise',
    context: {
      query: context.query ? text(context.query, 200) : '',
      pane: context.pane ? text(context.pane, 20) : '',
      items: Array.isArray(context.items) ? context.items.slice(0, 12) : [],
      page: context.page && typeof context.page === 'object'
        ? { url: text(context.page.url, 2048), title: text(context.page.title, 300), text: text(context.page.text, 8000) }
        : null
    },
    conversation: Array.isArray(source.conversation)
      ? source.conversation.slice(-6).map((turn) => ({
          role: turn && turn.role === 'assistant' ? 'assistant' : 'user',
          content: text(turn && turn.content, 2000)
        }))
      : []
  };
}

function selectionItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 100).map((item) => {
    const source = item && typeof item === 'object' ? item : {};
    return {
      id: source.id ? text(source.id, 120) : null,
      kind: source.kind === 'book' ? 'book' : 'paper',
      title: text(source.title, 600),
      md5: source.md5 ? text(source.md5, 32) : null,
      raw: source.raw && typeof source.raw === 'object' ? source.raw : null
    };
  });
}

const CHANNELS = {
  overview: 'discoveryHub:overview',
  search: 'discoveryHub:search',
  papers: 'discoveryHub:papers',
  books: 'discoveryHub:books',
  read: 'discoveryHub:read',
  ask: 'discoveryHub:assistant:ask',
  askCancel: 'discoveryHub:assistant:cancel',
  assistantStatus: 'discoveryHub:assistant:status',
  download: 'discoveryHub:download',
  downloads: 'discoveryHub:downloads',
  downloadCancel: 'discoveryHub:download:cancel',
  downloadCancelAll: 'discoveryHub:download:cancelAll',
  downloadRetry: 'discoveryHub:download:retry',
  downloadClear: 'discoveryHub:download:clear',
  downloadPause: 'discoveryHub:download:pause',
  downloadResume: 'discoveryHub:download:resume',
  downloadConcurrency: 'discoveryHub:download:concurrency',
  browseNavigate: 'discoveryHub:browse:navigate',
  browseBounds: 'discoveryHub:browse:bounds',
  browseShow: 'discoveryHub:browse:show',
  browseHide: 'discoveryHub:browse:hide',
  browseBack: 'discoveryHub:browse:back',
  browseForward: 'discoveryHub:browse:forward',
  browseReload: 'discoveryHub:browse:reload',
  browseStop: 'discoveryHub:browse:stop',
  browseCapture: 'discoveryHub:browse:capture',
  browseClose: 'discoveryHub:browse:close',
  browseState: 'discoveryHub:browse:state',
  settings: 'discoveryHub:settings:update',
  searchCancel: 'discoveryHub:search:cancel',
  searchSuggestions: 'discoveryHub:search:suggestions',
  searchHistory: 'discoveryHub:search:history',
  searchHistoryClear: 'discoveryHub:search:history:clear',
  searchHistoryDelete: 'discoveryHub:search:history:delete',
  searchSaved: 'discoveryHub:search:saved',
  searchSavedSave: 'discoveryHub:search:saved:save',
  searchSavedDelete: 'discoveryHub:search:saved:delete'
};

function registerDiscoveryIpc({ ipcMain, service, log = () => {} }) {
  if (!ipcMain || !service) throw new Error('registerDiscoveryIpc needs ipcMain and the service.');
  const handlers = {
    [CHANNELS.overview]: guard(() => service.overview()),
    [CHANNELS.search]: guard((params) => service.search(searchParams(params))),
    [CHANNELS.papers]: guard((params) => service.papers(searchParams(params))),
    [CHANNELS.books]: guard((params) => service.books(searchParams(params))),
    [CHANNELS.read]: guard((url) => service.read(text(url, 2048))),
    [CHANNELS.assistantStatus]: guard(() => service.assistant.status()),
    [CHANNELS.ask]: guard((params) => service.assistant.ask(askParams(params))),
    [CHANNELS.askCancel]: guard((id) => service.assistant.cancel(text(id, 80))),
    [CHANNELS.download]: guard((params) => {
      const source = params && typeof params === 'object' ? params : {};
      return service.download(selectionItems(source.items), { folderId: null });
    }),
    [CHANNELS.downloads]: guard(() => service.downloads()),
    [CHANNELS.downloadCancel]: guard((id) => service.cancelDownload(text(id, 80))),
    [CHANNELS.downloadCancelAll]: guard(() => service.cancelAllDownloads()),
    [CHANNELS.downloadRetry]: guard(() => service.retryFailedDownloads()),
    [CHANNELS.downloadClear]: guard(() => service.clearDownloads()),
    [CHANNELS.downloadPause]: guard(() => service.pauseDownloads()),
    [CHANNELS.downloadResume]: guard(() => service.resumeDownloads()),
    [CHANNELS.downloadConcurrency]: guard((n) => service.setConcurrency(int(n, 1, 8, 4))),
    [CHANNELS.browseNavigate]: guard((url) => service.browse.navigate(text(url, 2048))),
    [CHANNELS.browseBounds]: guard((value) => service.browse.setBounds(rect(value))),
    [CHANNELS.browseShow]: guard(() => service.browse.show()),
    [CHANNELS.browseHide]: guard(() => service.browse.hide()),
    [CHANNELS.browseBack]: guard(() => service.browse.back()),
    [CHANNELS.browseForward]: guard(() => service.browse.forward()),
    [CHANNELS.browseReload]: guard(() => service.browse.reload()),
    [CHANNELS.browseStop]: guard(() => service.browse.stop()),
    [CHANNELS.browseCapture]: guard(() => service.browse.capture()),
    [CHANNELS.browseClose]: guard(() => service.browse.close()),
    [CHANNELS.browseState]: guard(() => service.browse.state()),
    [CHANNELS.settings]: guard((patch) => service.updateSettings(patch && typeof patch === 'object' ? patch : {})),
    [CHANNELS.searchCancel]: guard((searchId) => (service.cancelSearch ? service.cancelSearch(text(searchId, 80)) : false)),
    [CHANNELS.searchSuggestions]: guard((query) => (service.suggestions ? service.suggestions(text(query, 200)) : [])),
    [CHANNELS.searchHistory]: guard(() => (service.searchHistory ? service.searchHistory() : [])),
    [CHANNELS.searchHistoryClear]: guard(() => (service.clearSearchHistory ? service.clearSearchHistory() : [])),
    [CHANNELS.searchHistoryDelete]: guard((id) => (service.deleteSearchHistory ? service.deleteSearchHistory(text(id, 80)) : [])),
    [CHANNELS.searchSaved]: guard(() => (service.savedSearches ? service.savedSearches() : [])),
    [CHANNELS.searchSavedSave]: guard((entry) => (service.saveSearch ? service.saveSearch(entry && typeof entry === 'object' ? entry : {}) : [])),
    [CHANNELS.searchSavedDelete]: guard((id) => (service.deleteSavedSearch ? service.deleteSavedSearch(text(id, 80)) : []))
  };

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, handler);
  }
  log(`discovery hub: registered ${Object.keys(handlers).length} channels`);
  return { channels: CHANNELS, dispose: () => {
    for (const channel of Object.keys(handlers)) {
      try {
        ipcMain.removeHandler(channel);
      } catch (err) {
        /* already gone */
      }
    }
  } };
}

module.exports = { CHANNELS, registerDiscoveryIpc, searchParams, askParams, selectionItems, guard, failure };