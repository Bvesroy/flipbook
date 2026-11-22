/* ============================================================================
   Research Ingest — the renderer.

   Two panels, one pipeline:

     Research Pipeline   what the run is doing, per document, with the reason
                         for every state and the settings that produced it;
     Reading Queue       the five-stage order, the reader's own progress, the
                         notes, and the grounded cross-paper answers.

   The rules this file follows, because they are the ones that make the feature
   trustworthy rather than merely busy:

     * it computes nothing. Every count, stage and percentage comes from the
       main process; an empty collection says so in a sentence instead of
       showing a spinner over invented numbers;
     * status is a word plus a dot, never colour alone, and a failure always
       carries the reason the engine recorded;
     * "Import" is a deliberate action when manual review is on. The button
       names what it will do, and the panel says which mode is active;
     * a cross-paper answer shows the paper and the page for every citation, or
       it says the collection could not answer;
     * opening a paper goes through the library, not around it, so the reader
       keeps one reading position per document.
   ========================================================================== */
(() => {
  'use strict';

  const PIPELINE_PANEL = 'researchPipeline';
  const QUEUE_PANEL = 'readingQueue';

  const state = {
    active: null,
    status: null,
    settings: null,
    settingsOpen: false,
    answer: null,
    compare: null,
    busy: false,
    error: null,
    host: null,
    ctx: null,
    stageFilter: 'all',
    unsubscribe: null,
    lastEventAt: 0
  };

  function api() {
    return (window.flipbook && window.flipbook.ingest) || null;
  }

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function button(label, onClick, options = {}) {
    const el = node('button', 'ingest-btn', label);
    el.type = 'button';
    if (options.variant) el.classList.add(`ingest-btn--${options.variant}`);
    if (options.title) el.title = options.title;
    if (options.disabled) el.disabled = true;
    if (onClick) el.addEventListener('click', onClick);
    return el;
  }

  function dot(status) {
    const el = node('span', 'ingest-dot');
    el.dataset.status = String(status || 'unknown');
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  function statusPill(status, label) {
    const pill = node('span', 'ingest-pill');
    pill.dataset.status = String(status || 'unknown');
    pill.appendChild(dot(status));
    pill.appendChild(node('span', 'ingest-pill__label', label || humanize(status)));
    return pill;
  }

  function humanize(value) {
    return String(value == null ? 'unknown' : value)
      .replace(/[-_]/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase());
  }

  function bytes(value) {
    const size = Number(value);
    if (!Number.isFinite(size) || size <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let unit = 0;
    let number = size;
    while (number >= 1024 && unit < units.length - 1) { number /= 1024; unit += 1; }
    return `${number >= 10 || unit === 0 ? Math.round(number) : number.toFixed(1)} ${units[unit]}`;
  }

  function relative(iso) {
    if (!iso) return '—';
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return '—';
    const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
    return new Date(then).toLocaleDateString();
  }

  function call(fn, fallback) {
    try {
      const value = fn();
      return value == null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  async function invoke(method, ...args) {
    const namespace = api();
    if (!namespace || typeof namespace[method] !== 'function') {
      return { ok: false, error: 'Research ingest is not available in this build.', code: 'unavailable' };
    }
    try {
      const value = await namespace[method](...args);
      return value == null ? { ok: true } : value;
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'The request failed.', code: (err && err.code) || 'error' };
    }
  }

  function activeBookId() {
    if (state.ctx && state.ctx.activeBookId != null) return Number(state.ctx.activeBookId);
    if (window.TabManager && typeof window.TabManager.activeBookId === 'function') {
      const id = window.TabManager.activeBookId();
      return id == null ? null : Number(id);
    }
    return null;
  }

  /**
   * The verified collection to import.
   *
   * Deep Research is the primary source. Discovery's cached panel payload is a
   * fallback, so a reader who ran discovery without the agent engine still has a
   * paper list. Neither is invented here: if both are empty, the panel says so.
   */
  async function collectionFor(bookId) {
    const agents = window.flipbook && window.flipbook.agents;
    if (agents && bookId != null) {
      const sessions = await call(() => agents.sessions({ bookId }), null);
      const list = sessions && Array.isArray(sessions.sessions) ? sessions.sessions : (Array.isArray(sessions) ? sessions : []);
      const finished = list
        .filter((entry) => Number(entry.bookId) === Number(bookId) && entry.status === 'done')
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
      if (finished && finished.id) {
        const full = await call(() => agents.session(finished.id), null);
        const papers = full && full.results && Array.isArray(full.results.papers) ? full.results.papers : [];
        if (papers.length) return { source: 'deep-research', sessionId: finished.id, papers, gaps: (full.results.gaps || []) };
      }
    }
    const discovery = window.flipbook && window.flipbook.discovery;
    if (discovery && bookId != null) {
      const panel = await call(() => discovery.panel({ bookId }), null);
      const payload = panel && panel.panel ? panel.panel : panel;
      const papers = payload && Array.isArray(payload.papers) ? payload.papers : [];
      if (papers.length) return { source: 'discovery', sessionId: payload.sessionId || null, papers, gaps: [] };
    }
    return null;
  }

  // -------------------------------------------------------------- rendering --

  function renderPipeline() {
    const host = state.host;
    if (!host) return;
    host.textContent = '';
    const root = node('div', 'ingest');
    root.appendChild(header());
    if (state.error) {
      const box = node('div', 'ingest-note ingest-note--error', state.error);
      root.appendChild(box);
    }
    const session = state.active;
    if (!session) {
      root.appendChild(emptyState());
      root.appendChild(settingsSection());
      host.appendChild(root);
      return;
    }

    root.appendChild(sessionSummary(session));
    if (session.status === 'review') root.appendChild(reviewBlock(session));
    root.appendChild(stagesBlock(session));
    root.appendChild(documentsBlock(session));
    root.appendChild(exportBlock(session));
    root.appendChild(settingsSection());
    host.appendChild(root);
  }

  function header() {
    const bar = node('div', 'ingest-head');
    const titles = node('div', 'ingest-head__text');
    titles.appendChild(node('h2', 'ingest-title', 'Research Pipeline'));
    titles.appendChild(node('p', 'ingest-sub', 'Locate legitimate full text, verify it, import it, and order it for reading.'));
    bar.appendChild(titles);

    const actions = node('div', 'ingest-head__actions');
    if (state.active && ['retrieving', 'locating', 'importing', 'ordering'].includes(state.active.status)) {
      actions.appendChild(button('Pause', () => act(() => invoke('pause', state.active.id))));
      actions.appendChild(button('Cancel', () => act(() => invoke('cancel', state.active.id)), { variant: 'quiet' }));
    } else if (state.active && state.active.status === 'paused') {
      actions.appendChild(button('Resume', () => act(() => invoke('resume', state.active.id))));
    }
    actions.appendChild(button('Refresh', () => void refresh(), { variant: 'quiet' }));
    bar.appendChild(actions);
    return bar;
  }

  function emptyState() {
    const box = node('div', 'ingest-empty');
    box.appendChild(node('p', 'ingest-empty__lead', 'No research collection has been built yet.'));
    const bookId = activeBookId();
    box.appendChild(node('p', 'ingest-empty__body', bookId == null
      ? 'Open a paper first. The pipeline starts from the document you are reading.'
      : 'Run Deep Research on this paper, then build the collection here: Flipbook will locate open copies, verify them, import the ones it can read, and write a staged reading order.'));

    const row = node('div', 'ingest-row');
    const find = button('Find documents and review', () => void start(false), { disabled: bookId == null || state.busy });
    row.appendChild(find);
    row.appendChild(button('Import without review', () => void start(true), {
      disabled: bookId == null || state.busy,
      variant: 'quiet',
      title: 'Use the settings below and import every accessible paper without stopping for approval.'
    }));
    box.appendChild(row);
    box.appendChild(node('p', 'ingest-empty__hint', state.status && state.status.settings && state.status.settings.autoImport
      ? 'Automatic import is currently on in Settings.'
      : 'Manual review is on: you will see the list before anything is downloaded.'));
    return box;
  }

  function sessionSummary(session) {
    const card = node('div', 'ingest-card');
    const top = node('div', 'ingest-card__top');
    const left = node('div', 'ingest-card__text');
    left.appendChild(node('h3', 'ingest-card__title', session.title || 'Research collection'));
    const meta = node('div', 'ingest-card__meta');
    meta.appendChild(statusPill(session.status, humanize(session.status)));
    if (session.stage) meta.appendChild(node('span', 'ingest-meta', session.stage.label));
    if (session.collection && session.collection.name) meta.appendChild(node('span', 'ingest-meta', `Collection: ${session.collection.name}`));
    meta.appendChild(node('span', 'ingest-meta', `Updated ${relative(session.updatedAt)}`));
    left.appendChild(meta);
    top.appendChild(left);
    card.appendChild(top);

    const counts = session.counters || {};
    const grid = node('div', 'ingest-counts');
    const cells = [
      ['Papers', counts.documents || 0, 'documents'],
      ['Imported', counts.imported || 0, 'imported'],
      ['Metadata only', counts.metadataOnly || 0, 'metadata-only'],
      ['Failed', counts.failed || 0, 'failed'],
      ['Reading', (session.queue && session.queue.progress && session.queue.progress.reading) || 0, 'reading'],
      ['Completed', (session.queue && session.queue.progress && session.queue.progress.completed) || 0, 'completed']
    ];
    for (const [label, value, tone] of cells) {
      const cell = node('div', 'ingest-count');
      cell.dataset.tone = tone;
      cell.appendChild(node('span', 'ingest-count__value', String(value)));
      cell.appendChild(node('span', 'ingest-count__label', label));
      grid.appendChild(cell);
    }
    card.appendChild(grid);

    if (session.order && session.order.disclosure) {
      card.appendChild(node('p', 'ingest-disclosure', session.order.disclosure));
    }
    return card;
  }

  function reviewBlock(session) {
    const box = node('div', 'ingest-note ingest-note--review');
    const accessible = (session.documents || []).filter((document) => (document.candidates || []).some((candidate) => (
      (candidate.kind === 'pdf' || candidate.kind === 'html') && candidate.tier >= 40
    )));
    box.appendChild(node('p', 'ingest-note__lead', `Locating finished: ${accessible.length} of ${(session.documents || []).length} papers have a legitimate full-text candidate.`));
    box.appendChild(node('p', 'ingest-note__body', 'Nothing has been downloaded or imported yet. Approve to retrieve the accessible ones; the rest will be added as metadata with their source links.'));
    const row = node('div', 'ingest-row');
    row.appendChild(button('Approve and import', () => act(async () => {
      const collection = await collectionFor(session.bookId);
      return invoke('start', {
        sessionId: session.id,
        bookId: session.bookId,
        approve: true,
        papers: collection ? collection.papers : []
      });
    }), { variant: 'primary' }));
    row.appendChild(button('Cancel session', () => act(() => invoke('cancel', session.id)), { variant: 'quiet' }));
    box.appendChild(row);
    return box;
  }

  function stagesBlock(session) {
    const wrap = node('div', 'ingest-stages');
    const stageOrder = ['plan', 'review', 'retrieve', 'import', 'order', 'ready'];
    const current = stageOrder.indexOf(session.stage ? session.stage.id : '');
    stageOrder.forEach((id, index) => {
      const step = node('div', 'ingest-stage');
      step.dataset.state = index < current ? 'done' : index === current ? 'active' : 'todo';
      step.appendChild(dot(step.dataset.state === 'done' ? 'imported' : step.dataset.state === 'active' ? 'reading' : 'pending'));
      step.appendChild(node('span', 'ingest-stage__label', humanize({
        plan: 'Locate',
        review: 'Review',
        retrieve: 'Retrieve',
        import: 'Import',
        order: 'Order',
        ready: 'Ready'
      }[id])));
      if (id === 'ready' && session.status === 'ready') step.dataset.state = 'done';
      wrap.appendChild(step);
    });
    return wrap;
  }

  function documentsBlock(session) {
    const documents = Array.isArray(session.documents) ? session.documents : [];
    const holder = node('section', 'ingest-section');
    const head = node('div', 'ingest-section__head');
    head.appendChild(node('h3', 'ingest-section__title', `Documents (${documents.length})`));
    const filter = node('select', 'ingest-select');
    filter.setAttribute('aria-label', 'Filter documents by state');
    for (const value of ['all', 'imported', 'metadata-only', 'duplicate', 'failed', 'pending']) {
      const option = node('option', null, humanize(value === 'all' ? 'All states' : value));
      option.value = value;
      if (state.stageFilter === value) option.selected = true;
      filter.appendChild(option);
    }
    filter.addEventListener('change', () => {
      state.stageFilter = filter.value;
      renderPipeline();
    });
    head.appendChild(filter);
    holder.appendChild(head);

    const shown = documents.filter((document) => state.stageFilter === 'all' || document.status === state.stageFilter);
    if (!shown.length) {
      holder.appendChild(node('p', 'ingest-muted', documents.length
        ? 'No document is in that state.'
        : 'No documents were planned for this session yet.'));
      return holder;
    }

    const table = node('div', 'ingest-table');
    const headRow = node('div', 'ingest-table__row ingest-table__row--head');
    for (const label of ['Paper', 'State', 'Source', 'Size', 'Actions']) {
      headRow.appendChild(node('span', 'ingest-table__cell', label));
    }
    table.appendChild(headRow);

    for (const document of shown) {
      table.appendChild(documentRow(document));
    }
    holder.appendChild(table);
    return holder;
  }

  function documentRow(document) {
    const row = node('div', 'ingest-table__row');
    row.dataset.status = document.status;

    const title = node('div', 'ingest-table__cell ingest-table__cell--title');
    const line = node('div', 'ingest-doc__title');
    line.appendChild(node('span', null, document.title || 'Untitled record'));
    if (document.year) line.appendChild(node('span', 'ingest-doc__year', String(document.year)));
    title.appendChild(line);
    const sub = node('div', 'ingest-doc__sub');
    if (document.stage) sub.appendChild(node('span', 'ingest-chip', humanize(document.stage)));
    if (document.verification && document.verification.status) {
      sub.appendChild(node('span', 'ingest-chip', `Verified: ${document.verification.status}`));
    }
    if (document.doi) sub.appendChild(node('span', 'ingest-chip ingest-chip--mono', document.doi));
    if (!sub.childNodes.length) sub.appendChild(node('span', 'ingest-chip', 'No identifier recorded'));
    title.appendChild(sub);
    if (document.rejectReason) {
      title.appendChild(node('p', 'ingest-doc__reason', document.rejectText || document.rejectReason));
    }
    row.appendChild(title);

    const statusCell = node('div', 'ingest-table__cell');
    statusCell.appendChild(statusPill(document.status, humanize(document.status)));
    if (document.attempts > 1) statusCell.appendChild(node('span', 'ingest-doc__attempts', `${document.attempts} attempts`));
    row.appendChild(statusCell);

    const source = node('div', 'ingest-table__cell ingest-table__cell--source');
    source.appendChild(node('span', null, document.sourceLabel || document.source || 'Not resolved'));
    if (document.sourceUrl) {
      const link = node('a', 'ingest-link', 'Source');
      link.href = '#';
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const openExternal = window.flipbook && (window.flipbook.openExternal
          || (window.flipbook.discovery && window.flipbook.discovery.openExternal));
        if (typeof openExternal === 'function') openExternal(document.sourceUrl);
      });
      source.appendChild(link);
    }
    row.appendChild(source);

    const size = node('div', 'ingest-table__cell ingest-table__cell--size');
    size.appendChild(node('span', null, bytes(document.bytes)));
    if (document.pageCount) size.appendChild(node('span', 'ingest-doc__pages', `${document.pageCount} pp`));
    row.appendChild(size);

    const actions = node('div', 'ingest-table__cell ingest-table__cell--actions');
    if (document.bookId) {
      actions.appendChild(button('Open', () => void openBook(document.bookId), { variant: 'quiet' }));
    }
    if (document.filePath) {
      actions.appendChild(button('Reveal', () => act(() => invoke('reveal', document.sessionId, document.id)), { variant: 'quiet' }));
    }
    if (['failed', 'pending', 'skipped'].includes(document.status)) {
      actions.appendChild(button('Retry', () => act(() => invoke('retry', document.sessionId, [document.id])), { variant: 'quiet' }));
    }
    row.appendChild(actions);
    return row;
  }

  function exportBlock(session) {
    const holder = node('section', 'ingest-section');
    holder.appendChild(node('h3', 'ingest-section__title', 'Export this collection'));
    const row = node('div', 'ingest-row ingest-row--wrap');
    for (const [format, label] of [
      ['manifest', 'Manifest (JSON)'],
      ['bibtex', 'BibTeX'],
      ['ris', 'RIS'],
      ['csv', 'CSV'],
      ['markdown', 'Markdown report'],
      ['roadmap', 'Reading roadmap']
    ]) {
      row.appendChild(button(label, () => act(async () => {
        const result = await invoke('exportSave', session.id, format);
        if (result && result.canceled) return { ok: true };
        return result;
      }), { variant: 'quiet' }));
    }
    holder.appendChild(row);
    holder.appendChild(node('p', 'ingest-muted', 'Exports carry DOI, source URLs, authors, page counts and SHA-256 for every paper, and list the papers that could not be retrieved with their reasons.'));
    return holder;
  }

  function settingsSection() {
    const holder = node('section', 'ingest-section ingest-settings');
    const head = node('div', 'ingest-section__head');
    head.appendChild(node('h3', 'ingest-section__title', 'Settings'));
    const toggle = button(state.settingsOpen ? 'Hide' : 'Show', () => {
      state.settingsOpen = !state.settingsOpen;
      renderPipeline();
    }, { variant: 'quiet' });
    head.appendChild(toggle);
    holder.appendChild(head);

    const settings = state.settings;
    if (!settings) {
      holder.appendChild(node('p', 'ingest-muted', 'Settings are loading.'));
      return holder;
    }
    const summary = node('p', 'ingest-muted', `${settings.importMode === 'auto' ? 'Automatic import' : 'Manual review'} · up to ${settings.maxImport} papers · ${settings.maxConcurrentDownloads} parallel downloads · ${settings.openAccessOnly ? 'open access only' : 'prefers open access'} · ${bytes(settings.storageLimitBytes)} storage budget`);
    holder.appendChild(summary);
    if (!state.settingsOpen) return holder;

    const grid = node('div', 'ingest-settings__grid');
    const numberField = (key, label, hint, min, max) => {
      const field = node('label', 'ingest-field');
      field.appendChild(node('span', 'ingest-field__label', label));
      const input = node('input', 'ingest-input');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.value = String(settings[key]);
      input.dataset.key = key;
      field.appendChild(input);
      if (hint) field.appendChild(node('span', 'ingest-field__hint', hint));
      return field;
    };
    const checkField = (key, label, hint) => {
      const field = node('label', 'ingest-field ingest-field--check');
      const input = node('input');
      input.type = 'checkbox';
      input.checked = Boolean(settings[key]);
      input.dataset.key = key;
      field.appendChild(input);
      const text = node('span', 'ingest-field__col');
      text.appendChild(node('span', 'ingest-field__label', label));
      if (hint) text.appendChild(node('span', 'ingest-field__hint', hint));
      field.appendChild(text);
      return field;
    };

    grid.appendChild(numberField('maxImport', 'Papers to import', 'Ceiling for one session', 1, 80));
    grid.appendChild(numberField('maxConcurrentDownloads', 'Parallel downloads', 'Default 3, maximum 6', 1, 6));
    grid.appendChild(numberField('storageLimitBytes', 'Storage budget (bytes)', 'Importing stops before this', 64 * 1024 * 1024, 20 * 1024 * 1024 * 1024));
    grid.appendChild(checkField('openAccessOnly', 'Open access only', 'Never import a copy without an open licence'));
    grid.appendChild(checkField('autoImport', 'Import without review', 'Skip the approval step for future runs'));
    grid.appendChild(checkField('autoReadingOrder', 'Write a reading order', 'Five stages with a rationale per paper'));
    grid.appendChild(checkField('dedupe', 'Detect duplicates', 'Reuse a library row instead of a second copy'));

    const depthField = node('label', 'ingest-field');
    depthField.appendChild(node('span', 'ingest-field__label', 'Research depth'));
    const select = node('select', 'ingest-select');
    select.dataset.key = 'researchDepth';
    for (const [id, label] of [['quick', 'Quick'], ['standard', 'Standard'], ['deep', 'Deep']]) {
      const option = node('option', null, label);
      option.value = id;
      if (settings.researchDepth === id) option.selected = true;
      select.appendChild(option);
    }
    depthField.appendChild(select);
    grid.appendChild(depthField);
    holder.appendChild(grid);

    const row = node('div', 'ingest-row');
    row.appendChild(button('Save settings', () => act(saveSettings), { variant: 'primary' }));
    row.appendChild(button('Reset to defaults', () => act(async () => {
      const result = await invoke('settingsUpdate', { ...defaultSettings() });
      if (result && result.ok) {
        state.settings = result.settings;
        renderPipeline();
      }
      return result;
    }), { variant: 'quiet' }));
    holder.appendChild(row);
    return holder;
  }

  function defaultSettings() {
    return {
      maxImport: 25,
      maxConcurrentDownloads: 3,
      openAccessOnly: true,
      autoImport: false,
      autoReadingOrder: true,
      dedupe: true,
      researchDepth: 'standard'
    };
  }

  async function saveSettings() {
    const host = state.host;
    if (!host) return { ok: false };
    const patch = {};
    host.querySelectorAll('[data-key]').forEach((input) => {
      const key = input.dataset.key;
      if (input.type === 'checkbox') patch[key] = input.checked;
      else if (input.type === 'number') patch[key] = Number(input.value);
      else patch[key] = input.value;
    });
    const result = await invoke('settingsUpdate', patch);
    if (result && result.ok) {
      state.settings = result.settings;
      renderPipeline();
    } else if (result && result.error) {
      state.error = result.error;
      renderPipeline();
    }
    return result;
  }

  // ------------------------------------------------------------- the queue --

  function renderQueue() {
    const host = state.host;
    if (!host) return;
    host.textContent = '';
    const root = node('div', 'ingest ingest--queue');
    const head = node('div', 'ingest-head');
    const titles = node('div', 'ingest-head__text');
    titles.appendChild(node('h2', 'ingest-title', 'Research Reading Queue'));
    titles.appendChild(node('p', 'ingest-sub', 'Your order, your progress. Nothing here is marked read on your behalf.'));
    head.appendChild(titles);
    const actions = node('div', 'ingest-head__actions');
    if (state.active) {
      actions.appendChild(button('Continue reading', () => void continueReading(), { variant: 'primary' }));
    }
    actions.appendChild(button('Refresh', () => void refresh(), { variant: 'quiet' }));
    head.appendChild(actions);
    root.appendChild(head);

    if (state.error) root.appendChild(node('div', 'ingest-note ingest-note--error', state.error));

    const session = state.active;
    if (!session || !session.queue || !session.queue.items.length) {
      const box = node('div', 'ingest-empty');
      box.appendChild(node('p', 'ingest-empty__lead', 'No reading queue yet.'));
      box.appendChild(node('p', 'ingest-empty__body', 'Build a research collection in the Research Pipeline panel and Flipbook will order it into five stages for you.'));
      root.appendChild(box);
      host.appendChild(root);
      return;
    }

    root.appendChild(progressBlock(session.queue));
    root.appendChild(queueStages(session.queue));
    root.appendChild(intelligenceBlock(session));
    host.appendChild(root);
  }

  function progressBlock(queue) {
    const progress = queue.progress || { total: 0, completed: 0, reading: 0, unread: 0, skipped: 0 };
    const card = node('div', 'ingest-card');
    const bar = node('div', 'ingest-progress');
    const fill = node('div', 'ingest-progress__fill');
    const percent = progress.total ? Math.round((progress.completed / progress.total) * 100) : 0;
    fill.style.width = `${percent}%`;
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(percent));
    bar.setAttribute('aria-label', 'Papers completed');
    bar.appendChild(fill);
    card.appendChild(bar);
    const line = node('div', 'ingest-row ingest-row--spread');
    line.appendChild(node('span', 'ingest-muted', `${progress.completed} of ${progress.total} read · ${progress.reading} in progress · ${progress.unread} unread`));
    if (queue.next) line.appendChild(node('span', 'ingest-muted', `Next: ${queue.next.title}`));
    card.appendChild(line);
    return card;
  }

  function queueStages(queue) {
    const holder = node('div', 'ingest-queue');
    for (const stage of queue.stages || []) {
      const section = node('section', 'ingest-section ingest-stage-block');
      const head = node('div', 'ingest-section__head');
      head.appendChild(node('h3', 'ingest-section__title', `Stage ${stage.order} — ${stage.label}`));
      head.appendChild(node('span', 'ingest-chip', `${stage.count} paper${stage.count === 1 ? '' : 's'}`));
      section.appendChild(head);
      section.appendChild(node('p', 'ingest-muted', stage.hint));
      for (const item of stage.items) {
        section.appendChild(queueRow(item));
      }
      holder.appendChild(section);
    }
    return holder;
  }

  function queueRow(item) {
    const row = node('div', 'ingest-qrow');
    row.dataset.status = item.status;

    const main = node('div', 'ingest-qrow__main');
    const title = node('div', 'ingest-qrow__title', item.title || 'Untitled record');
    main.appendChild(title);
    const meta = node('div', 'ingest-qrow__meta');
    meta.appendChild(statusPill(item.status, humanize(item.status)));
    if (item.year) meta.appendChild(node('span', 'ingest-meta', String(item.year)));
    if (item.pageCount) meta.appendChild(node('span', 'ingest-meta', `${item.pageCount} pp`));
    if (!item.bookId) meta.appendChild(node('span', 'ingest-meta', 'No full text'));
    main.appendChild(meta);

    if (item.rationale && item.rationale.why) {
      main.appendChild(node('p', 'ingest-qrow__why', item.rationale.why));
    }
    row.appendChild(main);

    const actions = node('div', 'ingest-qrow__actions');
    const statuses = [
      ['reading', 'Reading'],
      ['completed', 'Done'],
      ['skipped', 'Skip'],
      ['unread', 'Unread']
    ];
    for (const [status, label] of statuses) {
      if (item.status === status) continue;
      actions.appendChild(button(label, () => act(async () => {
        const result = await invoke('queueUpdate', item.id, { status });
        if (result && result.ok) await refresh();
        return result;
      }), { variant: 'quiet' }));
    }
    actions.appendChild(button('Notes', () => {
      const field = node('textarea', 'ingest-note-input');
      field.value = item.note || '';
      field.rows = 3;
      field.placeholder = 'What you want to remember about this paper';
      const save = button('Save note', () => act(async () => {
        const result = await invoke('queueNote', item.id, field.value);
        if (result && result.ok) await refresh();
        return result;
      }), { variant: 'quiet' });
      const wrap = node('div', 'ingest-note-editor');
      wrap.appendChild(field);
      wrap.appendChild(save);
      main.appendChild(wrap);
      field.focus();
    }, { variant: 'quiet' }));
    if (item.bookId) {
      actions.appendChild(button('Open', () => void openBook(item.bookId, item), { variant: 'quiet' }));
    }
    row.appendChild(actions);
    return row;
  }

  function intelligenceBlock(session) {
    const holder = node('section', 'ingest-section');
    holder.appendChild(node('h3', 'ingest-section__title', 'Across this collection'));
    const info = session.intelligence || {};
    if (!info.available) {
      holder.appendChild(node('p', 'ingest-muted', 'Configure Flipbook AI to ask questions across these papers. The comparison below is built from metadata and needs no model.'));
    }

    const chips = node('div', 'ingest-row ingest-row--wrap');
    for (const question of info.questions || []) {
      chips.appendChild(button(question.question, () => void ask(question.question), { variant: 'quiet' }));
    }
    holder.appendChild(chips);

    const form = node('div', 'ingest-ask');
    const input = node('input', 'ingest-input ingest-input--ask');
    input.type = 'text';
    input.placeholder = 'Ask across the papers in this collection';
    const send = button('Ask', () => void ask(input.value), { variant: 'primary', disabled: state.busy });
    form.appendChild(input);
    form.appendChild(send);
    holder.appendChild(form);

    if (state.busy) holder.appendChild(node('p', 'ingest-muted', 'Searching the collection…'));

    if (state.answer) {
      const answer = node('div', 'ingest-answer');
      if (!state.answer.ok) {
        answer.appendChild(node('p', 'ingest-answer__error', state.answer.error || 'The collection could not answer that.'));
      } else {
        answer.appendChild(node('p', 'ingest-answer__text', (state.answer.answer && state.answer.answer.text) || ''));
        const citations = Array.isArray(state.answer.citations) ? state.answer.citations : [];
        if (citations.length) {
          const list = node('ul', 'ingest-citations');
          for (const citation of citations) {
            const li = node('li', 'ingest-citation');
            li.appendChild(node('span', 'ingest-citation__title', citation.documentTitle || `Document ${citation.bookId}`));
            if (citation.page) li.appendChild(node('span', 'ingest-citation__page', `p. ${citation.page}`));
            if (citation.quote) li.appendChild(node('q', 'ingest-citation__quote', citation.quote));
            if (citation.bookId) {
              li.appendChild(button('Open', () => void openBook(citation.bookId), { variant: 'quiet' }));
            }
            list.appendChild(li);
          }
          answer.appendChild(list);
        } else {
          answer.appendChild(node('p', 'ingest-muted', 'No passage in these documents answered that question, so there is nothing to cite.'));
        }
        if (state.answer.disclosure) answer.appendChild(node('p', 'ingest-disclosure', state.answer.disclosure));
      }
      holder.appendChild(answer);
    }

    const compare = state.compare || (session.intelligence && session.intelligence.compare);
    if (compare && compare.ok && compare.rows && compare.rows.length) {
      holder.appendChild(compareTable(compare));
    }
    return holder;
  }

  function compareTable(compare) {
    const wrap = node('div', 'ingest-compare');
    wrap.appendChild(node('h4', 'ingest-section__subtitle', 'Methodology and metadata comparison'));
    const table = node('div', 'ingest-table ingest-table--compare');
    const head = node('div', 'ingest-table__row ingest-table__row--head');
    for (const label of ['Paper', 'Year', 'Method', 'Stage', 'Full text']) {
      head.appendChild(node('span', 'ingest-table__cell', label));
    }
    table.appendChild(head);
    for (const row of compare.rows) {
      const line = node('div', 'ingest-table__row');
      line.appendChild(node('div', 'ingest-table__cell ingest-table__cell--title', row.title));
      line.appendChild(node('div', 'ingest-table__cell', row.year ? String(row.year) : '—'));
      line.appendChild(node('div', 'ingest-table__cell', row.method || 'Not stated'));
      line.appendChild(node('div', 'ingest-table__cell', row.stageLabel || '—'));
      line.appendChild(node('div', 'ingest-table__cell', row.fullText ? 'yes' : 'no'));
      table.appendChild(line);
    }
    wrap.appendChild(table);
    if (compare.disclosure) wrap.appendChild(node('p', 'ingest-disclosure', compare.disclosure));
    return wrap;
  }

  // --------------------------------------------------------------- actions --

  async function act(fn) {
    if (state.busy) return;
    state.busy = true;
    state.error = null;
    try {
      const result = await fn();
      if (result && result.ok === false && result.error) state.error = result.error;
    } catch (err) {
      state.error = (err && err.message) || 'The request failed.';
    } finally {
      state.busy = false;
      await refresh();
    }
  }

  async function start(approve) {
    const bookId = activeBookId();
    if (bookId == null) {
      state.error = 'Open a paper first.';
      renderPipeline();
      return;
    }
    state.busy = true;
    renderPipeline();
    const collection = await collectionFor(bookId);
    if (!collection) {
      state.busy = false;
      state.error = 'No verified collection was found for this paper. Run Deep Research or Discovery first — this pipeline imports verified records, it does not invent them.';
      renderPipeline();
      return;
    }
    const result = await invoke('start', {
      bookId,
      approve: Boolean(approve),
      papers: collection.papers
    });
    state.busy = false;
    if (result && result.ok === false && result.error) state.error = result.error;
    await refresh();
  }

  async function ask(question) {
    const text = String(question || '').trim();
    if (!state.active || !text) return;
    state.busy = true;
    state.answer = null;
    renderQueue();
    const result = await invoke('ask', state.active.id, text);
    state.busy = false;
    state.answer = result;
    if (result && result.ok === false && result.fallback && result.fallback.compare) {
      state.compare = result.fallback.compare;
    }
    renderQueue();
  }

  async function continueReading() {
    if (!state.active) return;
    const result = await invoke('queueContinue', state.active.id);
    if (!result || result.ok === false) {
      state.error = result && result.error ? result.error : 'There is nothing left to read in this collection.';
      renderQueue();
      return;
    }
    if (result.item && result.item.status !== 'reading') {
      await invoke('queueUpdate', result.item.id, { status: 'reading' });
    }
    await openBook(result.bookId || (result.item && result.item.bookId), result.item);
  }

  async function openBook(bookId, item = null) {
    if (bookId == null) return;
    const open = async () => {
      if (item && item.id) {
        // Mirror the reader's own position into the queue; the reader is still
        // the authority, this only makes the queue's progress bar honest.
        const record = await call(() => window.flipbook.openBook(bookId), null);
        if (record && record.last_page) await invoke('queueUpdate', item.id, { lastPage: record.last_page });
        if (window.Library && window.Library.openBook && record) {
          window.Library.openBook(record);
          return;
        }
      }
      if (window.Library && window.Library.openBook) {
        const record = await call(() => window.flipbook.openBook(bookId), null);
        if (record) window.Library.openBook(record);
      }
    };
    await open();
  }

  // ---------------------------------------------------------------- refresh --

  async function refresh() {
    const bookId = activeBookId();
    const status = await invoke('status');
    state.status = status && status.ok !== false ? status : null;
    if (status && status.settings) state.settings = status.settings;
    if (!state.settings) {
      const loaded = await invoke('settingsGet');
      if (loaded && loaded.settings) state.settings = loaded.settings;
    }

    const sessions = (status && Array.isArray(status.sessions)) ? status.sessions : [];
    const candidate = sessions.find((entry) => bookId != null && Number(entry.bookId) === Number(bookId))
      || sessions.find((entry) => entry.status === 'review')
      || sessions[0]
      || null;
    if (candidate) {
      const view = await invoke('session', candidate.id);
      state.active = view && view.ok !== false ? view : null;
    } else {
      state.active = null;
    }
    if (state.active) {
      const compare = await invoke('compare', state.active.id);
      if (compare && compare.ok) state.compare = compare;
    }
    if (state.host && state.host.closest('.ingest--queue')) renderQueue();
    else renderPipeline();
  }

  function subscribe() {
    if (state.unsubscribe) return;
    const namespace = api();
    if (!namespace || typeof namespace.onEvent !== 'function') return;
    state.unsubscribe = namespace.onEvent((event) => {
      if (!event || !event.kind) return;
      // Events arrive in bursts; one refresh per 250 ms is enough to stay live
      // without repainting the whole panel for every document tick.
      const now = Date.now();
      if (now - state.lastEventAt < 250) return;
      state.lastEventAt = now;
      void refresh();
    });
  }

  // ------------------------------------------------------------- lifecycle --

  function register() {
    if (!window.Spaces || typeof window.Spaces.registerPanel !== 'function') return;
    window.Spaces.registerPanel(PIPELINE_PANEL, {
      title: 'Research Pipeline',
      icon: 'sparkles',
      order: 6,
      mount: (host, ctx) => mountPipeline(host, ctx)
    });
    window.Spaces.registerPanel(QUEUE_PANEL, {
      title: 'Reading Queue',
      icon: 'books',
      order: 7,
      mount: (host, ctx) => mountQueue(host, ctx)
    });
  }

  function mountPipeline(host, ctx) {
    state.host = host;
    state.ctx = ctx || state.ctx;
    subscribe();
    renderPipeline();
    void refresh();
    return {
      refresh: () => void refresh(),
      destroy: () => { state.host = null; }
    };
  }

  function mountQueue(host, ctx) {
    state.host = host;
    state.ctx = ctx || state.ctx;
    subscribe();
    renderQueue();
    void refresh();
    return {
      refresh: () => void refresh(),
      destroy: () => { state.host = null; }
    };
  }

  function open(panel = PIPELINE_PANEL) {
    if (!window.Spaces) return;
    if (window.Spaces._panels && !window.Spaces._panels.has(panel)) register();
    try { window.Spaces.open(panel); } catch (_) { /* host not mounted yet */ }
  }

  function init() {
    register();
    subscribe();
    document.addEventListener('flipbook:book-opened', () => void refresh());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.ResearchPipeline = {
    open,
    openQueue: () => open(QUEUE_PANEL),
    start,
    refresh: () => void refresh(),
    state,
    _internals: { collectionFor, activeBookId, renderPipeline, renderQueue }
  };
})();
