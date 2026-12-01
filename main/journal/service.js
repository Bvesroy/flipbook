/* ============================================================================
   Journal service.

   The store owns files; the service owns the reader-facing projection. One job:
   turn a journal into the two things the renderer's document pipeline already
   understands —

     { book, journal }   where `book` has the same shape `books:open` returns

   so DocumentRegistry, TabManager and DocumentPane need no journal-specific
   branch beyond asking for the document by its `journal:` book id.
   ========================================================================== */

'use strict';

const path = require('node:path');

const schema = require('./schema');
const { createJournalStore } = require('./store');
const { createJournalAssets } = require('./assets');
const { createJournalHistory } = require('./history');
const { createJournalAiAssistant } = require('./ai-assistant');
const { createJournalKnowledgeGraph } = require('./knowledge-graph');
const { createJournalResearch } = require('./research');
const { createJournalDaily } = require('./daily');

function createJournalService({
  userData,
  store = null,
  assets = null,
  history = null,
  db = null,
  aiService = null,
  getAiService = null,
  log = () => {}
} = {}) {
  if (!userData) throw new Error('createJournalService needs a userData directory');
  const dir = path.join(userData, 'journals');
  const journals = store || createJournalStore({ dir });
  const assetStore = assets || createJournalAssets({ dir: path.join(dir, 'assets') });
  const historyStore = history || createJournalHistory({ dir: path.join(dir, 'history') });

  let currentDb = db;
  let currentAiService = aiService;
  let currentProviders = aiService && aiService.providers ? aiService.providers : null;
  let aiAssistant = null;
  let knowledgeGraph = null;
  let research = null;
  const daily = createJournalDaily({ journalStore: journals, logger: log });

  function resolveAiService() {
    if (currentAiService) return currentAiService;
    return typeof getAiService === 'function' ? getAiService() : null;
  }

  function buildIntegrations() {
    const resolvedAi = resolveAiService();
    const resolvedProviders = (resolvedAi && resolvedAi.providers) || currentProviders || null;
    aiAssistant = createJournalAiAssistant({
      store: journals,
      aiService: resolvedAi,
      providers: resolvedProviders,
      logger: log
    });
    knowledgeGraph = createJournalKnowledgeGraph({
      journalStore: journals,
      db: currentDb,
      logger: log
    });
    research = createJournalResearch({
      journalStore: journals,
      db: currentDb,
      logger: log
    });
  }

  function attachIntegrations({ db: nextDb, aiService: nextAiService, providers: nextProviders } = {}) {
    if (nextDb !== undefined) currentDb = nextDb;
    if (nextAiService !== undefined) {
      currentAiService = nextAiService;
      if (nextAiService && nextAiService.providers) {
        currentProviders = nextAiService.providers;
      }
    }
    if (nextProviders !== undefined) currentProviders = nextProviders;
    buildIntegrations();
  }

  function getAiAssistant() {
    if (!currentAiService && typeof getAiService === 'function') {
      const lazyAi = getAiService();
      if (lazyAi) {
        currentAiService = lazyAi;
        currentProviders = lazyAi.providers || currentProviders;
        aiAssistant = createJournalAiAssistant({
          store: journals,
          aiService: currentAiService,
          providers: currentProviders,
          logger: log
        });
      }
    }
    return aiAssistant;
  }

  buildIntegrations();

  function open(journalId) {
    const journal = journals.get(journalId);
    if (!journal) return null;
    // Opening is a write (it stamps the document and its index entry), so the
    // handle is built from what was actually stored, not from the pre-open copy.
    journals.markOpened(journal.id, journal.lastPage);
    const opened = journals.get(journal.id) || journal;
    return { book: schema.toBookRecord(opened), journal: opened };
  }

  function openByBookId(bookId) {
    const id = schema.journalIdFromBookId(bookId) || String(bookId || '');
    return open(id);
  }

  function create(patch = {}) {
    const journal = journals.create(patch);
    return { book: schema.toBookRecord(journal), journal };
  }

  /**
   * A starter journal so the feature is not an empty screen. It is a real
   * document with handwriting, a title page, ruled paper and a table of
   * contents, which also makes it the fixture the UI tests open.
   */
  function createWelcomeJournal() {
    const stroke = (points, extra = {}) => ({ points, tool: 'pen', color: '#2a3b5c', width: 2.2, ...extra });
    const wave = [];
    for (let i = 0; i <= 40; i += 1) {
      const t = i / 40;
      wave.push([0.18 + t * 0.62, 0.62 + Math.sin(t * Math.PI * 3) * 0.05]);
    }
    return journals.create({
      title: 'Welcome to Journals',
      subtitle: 'A notebook that reads like a book',
      author: 'Flipbook',
      format: { preset: 'a5' },
      paper: { type: 'ruled', ink: '#23201c', accent: '#8a6a3f', ruleSpacing: 28, margin: 56 },
      trophies: false,
      toc: [
        { page: 1, title: 'Cover', level: 1 },
        { page: 2, title: 'What a journal is', level: 1 },
        { page: 4, title: 'Reading it', level: 1 }
      ],
      pages: [
        {
          background: 'kraft',
          origin: 'hand',
          decorations: { header: '', pageNumbers: false, margin: false },
          text: [
            { style: 'title', text: 'Welcome to Journals', y: 0.3, align: 'center' },
            { style: 'subtitle', text: 'A notebook that reads like a book', y: 0.38, align: 'center' }
          ],
          strokes: [stroke(wave, { color: '#8a6a3f', width: 3 })]
        },
        {
          background: 'ruled',
          text: [
            { style: 'heading', text: 'What a journal is' },
            {
              style: 'body',
              text: 'A journal is a document type, not a second application. It opens in a tab, turns its pages with the same engine a PDF uses, and remembers where you stopped reading.'
            },
            {
              style: 'body',
              text: 'Pages can be ruled, dotted, gridded, aged or plain. Ink strokes stay sharp at every zoom because they are stored as points, not pixels.'
            }
          ],
          strokes: [
            stroke(
              [
                [0.16, 0.72],
                [0.46, 0.71],
                [0.62, 0.755],
                [0.78, 0.7]
              ],
              { tool: 'brush', width: 4, color: '#b4462f', opacity: 0.85 }
            )
          ]
        },
        {
          background: 'dotted',
          text: [
            { style: 'heading', text: 'A page of ideas' },
            { style: 'list', text: '· draft the argument\n· collect the evidence\n· write the sentence' }
          ]
        },
        {
          background: 'grid',
          text: [
            { style: 'heading', text: 'Reading it' },
            {
              style: 'body',
              text: 'Turn pages with the arrows, the keyboard, a swipe or a click on the page edge. Double-page mode shows a spread; continuous mode scrolls; the grid shows every page.'
            }
          ],
          stickers: [{ kind: 'stamp', x: 0.72, y: 0.22, size: 0.16, rotation: -12, text: 'READ' }]
        }
      ]
    });
  }

  /** Seed once: a first launch shows a journal instead of an empty list. */
  /** A starter journal, so the feature is never an empty shelf. Returns the
   *  journal a reader can actually open: the newcomer when there was nothing to
   *  read, otherwise the most recently touched one, so a caller can treat the
   *  answer as "the journal to show" rather than "the journal I just made". */
  function ensureWelcomeJournal() {
    const existing = journals.list({ limit: 1 });
    if (existing.length) {
      const current = journals.get(existing[0].id);
      if (current) return { book: schema.toBookRecord(current), journal: current };
    }
    try {
      const created = createWelcomeJournal();
      return { book: schema.toBookRecord(created), journal: created };
    } catch (err) {
      log('could not create the welcome journal: ' + err.message);
      return null;
    }
  }

  function duplicate(id, patch = {}) {
    const journal = journals.duplicate(id, patch);
    return { book: schema.toBookRecord(journal), journal };
  }

  function remove(id) {
    const ok = journals.remove(id);
    if (ok) {
      assetStore.deleteJournalAssets(id);
      historyStore.deleteJournalHistory(id);
    }
    return ok;
  }

  function saveSnapshot(journalId, docOrLabel, maybeLabel) {
    let doc = docOrLabel;
    let label = maybeLabel;
    if (!doc || typeof doc !== 'object') {
      label = typeof docOrLabel === 'string' ? docOrLabel : maybeLabel;
      doc = journals.get(journalId);
      if (!doc) throw new Error('journal not found');
    }
    return historyStore.saveSnapshot(journalId, doc, label || '');
  }

  function restoreSnapshot(journalId, snapshotId) {
    const snapDoc = historyStore.getSnapshot(journalId, snapshotId);
    if (!snapDoc) throw new Error('snapshot not found');
    return journals.put({ ...snapDoc, id: String(journalId) });
  }

  return {
    dir,
    store: journals,
    assets: assetStore,
    history: historyStore,
    list: (options) => journals.list(options),
    listCollections: () => journals.listCollections(),
    setCollection: (id, collection) => journals.setCollection(id, collection),
    get: (id) => journals.get(id),
    open,
    openByBookId,
    create,
    update: (id, patch) => journals.update(id, patch),
    updatePage: (id, page, patch) => journals.updatePage(id, page, patch),
    reorderPages: (id, fromIndex, toIndex) => journals.reorderPages(id, fromIndex, toIndex),
    duplicatePage: (id, pageNumber) => journals.duplicatePage(id, pageNumber),
    insertPage: (id, afterPage, pageData) => journals.insertPage(id, afterPage, pageData),
    deletePage: (id, pageNumber) => journals.deletePage(id, pageNumber),
    duplicate,
    remove,
    rename: (id, title) => journals.update(id, { title }),
    markOpened: (id, page) => journals.markOpened(id, page),
    addRecentPage: (id, page) => journals.addRecentPage(id, page),
    setBookmark: (id, page, label) => journals.setBookmark(id, page, label),
    removeBookmark: (id, page) => journals.removeBookmark(id, page),
    toggleBookmark: (id, page, label) => journals.toggleBookmark(id, page, label),
    saveAsset: (journalId, payload) => assetStore.saveAsset(journalId, payload),
    resolveAssetPath: (journalId, assetId) => assetStore.resolveAssetPath(journalId, assetId),
    listAssets: (journalId) => assetStore.listAssets(journalId),
    deleteAsset: (journalId, assetId) => assetStore.deleteAsset(journalId, assetId),
    listSnapshots: (journalId) => historyStore.listSnapshots(journalId),
    saveSnapshot,
    restoreSnapshot,
    search: (id, query, options) => journals.search(id, query, options),
    toc: (id) => journals.toc(id),
    stats: () => journals.stats(),
    createWelcomeJournal,
    ensureWelcomeJournal,
    attachIntegrations,

    // Phase 2 — AI assistant
    aiTransform: (options) => getAiAssistant().transform(options),
    aiSummarizeChapter: (options) => getAiAssistant().summarizeChapter(options),
    aiExtract: (options) => getAiAssistant().extract(options),
    aiAsk: (options) => getAiAssistant().ask(options),
    semanticSearch: (options) => getAiAssistant().semanticSearch(options),
    autoTag: (options) => getAiAssistant().autoTag(options),
    detectDuplicates: (options) => getAiAssistant().detectDuplicates(options),
    generateMindMap: (options) => getAiAssistant().generateMindMap(options),

    // Phase 2 — Knowledge graph
    buildGraph: (options) => knowledgeGraph.buildGraph(options),
    getBacklinks: (options) => knowledgeGraph.getBacklinks(options),
    getRelated: (options) => knowledgeGraph.getRelated(options),
    getTimeline: (options) => knowledgeGraph.getTimeline(options),
    getSmartCollections: () => knowledgeGraph.getSmartCollections(),
    linkSource: (options) => knowledgeGraph.linkSource(options),

    // Phase 2 — Research & citations
    addReference: (options) => research.addReference(options),
    removeReference: (options) => research.removeReference(options),
    formatCitation: (options) => research.formatCitation(options),
    generateBibliography: (options) => research.generateBibliography(options),
    linkPdfPassage: (options) => research.linkPdfPassage(options),
    listLibrarySources: (options) => research.listLibrarySources(options),

    // Phase 2 — Daily journal, tasks, goals, habits
    getDailyEntry: (options) => daily.getDailyEntry(options),
    getCalendar: (options) => daily.getCalendar(options),
    addTask: (options) => daily.addTask(options),
    toggleTask: (options) => daily.toggleTask(options),
    addGoal: (options) => daily.addGoal(options),
    updateGoal: (options) => daily.updateGoal(options),
    trackHabit: (options) => daily.trackHabit(options),
    searchHistory: (options) => daily.searchHistory(options)
  };
}

module.exports = { createJournalService, schema };
