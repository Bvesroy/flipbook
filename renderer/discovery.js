/* ============================================================================
   Research Discovery: the interface.

   Five surfaces inside the existing Research section (Discover, Explore,
   Reading Queue, Research Topics, Recent), plus the compact Related Research
   panel that lives in the reader.

   Design rules taken from the rest of this app, not invented here:

     - the relevance number is never shown alone. A score is always followed by
       the reason that produced it, and the disclosure string ("Flipbook's
       estimated relevance scores, not scientific measurements") is rendered from
       the payload rather than hard-coded, so it cannot drift from the engine;
     - a citation is drawn differently from a similarity. The chip says "cites
       this paper" or "shares N references"; it never says "related" for a fact
       and never implies a citation that the graph does not contain;
     - every source that contributed is named. When a source failed, that is
       shown too, because a sparse list and a broken source look identical
       otherwise;
     - nothing here blocks reading. The reader panel asks for cached results
       first and repaints when the background run lands.
   ========================================================================== */

(() => {
  const api = window.flipbook && window.flipbook.discovery;
  if (!api) return;

  // ------------------------------------------------------------------ state --

  const state = {
    ready: false,
    status: null,
    surface: 'discover',
    // Per-surface payloads, kept so switching tabs does not refetch.
    discover: null,
    explore: null,
    queue: null,
    topics: null,
    recent: null,
    loading: {},
    error: null,
    bookId: null,
    panel: { bookId: null, payload: null, loading: false, error: null, expanded: false }
  };

  const DISCLOSURE_FALLBACK = "Flipbook's estimated relevance scores, not scientific measurements.";

  // ------------------------------------------------------------- primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    const span = el('span', `discovery-icon ${className}`.trim());
    span.dataset.icon = name;
    if (window.Icons && typeof window.Icons.render === 'function') window.Icons.render(span, name);
    return span;
  }

  function content() {
    return document.getElementById('content');
  }

  function formatYear(year) {
    const value = Number(year);
    return Number.isFinite(value) && value > 1000 ? String(value) : '';
  }

  function authorLine(authors, limit = 3) {
    const list = (authors || []).filter(Boolean);
    if (!list.length) return '';
    if (list.length <= limit) return list.join(', ');
    return `${list.slice(0, limit).join(', ')} +${list.length - limit}`;
  }

  /** A citation is a fact; say so in the words used to describe it. */
  function relationshipLabel(signals) {
    const kind = signals && signals.relation && signals.relation.kind;
    if (kind === 'cites-anchor') return 'Cites this paper';
    if (kind === 'anchor-cites') return 'Cited by this paper';
    const shared = signals && signals.citation && signals.citation.sharedRefs;
    if (shared > 0) return `Shares ${shared} reference${shared === 1 ? '' : 's'}`;
    return null;
  }

  function sourceChips(paper) {
    const wrap = el('span', 'disc-sources');
    const sources = Array.isArray(paper.sources) ? paper.sources : [];
    const names = sources.map((source) => (typeof source === 'string' ? source : source.id)).filter(Boolean);
    if (!names.length) return null;
    for (const name of names.slice(0, 3)) wrap.appendChild(el('span', 'disc-source', labelForSource(name)));
    if (paper.sourceCount > names.length) wrap.appendChild(el('span', 'disc-source disc-source--more', `+${paper.sourceCount - names.length}`));
    return wrap;
  }

  let sourceLabels = new Map();
  function labelForSource(id) {
    const known = sourceLabels.get(String(id));
    if (known) return known;
    return String(id || 'source').replace(/-/g, ' ');
  }

  function relativeTime(iso) {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const minutes = Math.round((Date.now() - then) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(then).toLocaleDateString();
  }

  // ------------------------------------------------- Z-Library acquisition --

  // Z-Library records carry a downloadable handle (`paper.zlib`). Everything
  // that decides whether a file may be written — the account, the path, the
  // integrity check — lives in main/zlib/service.js; this is only the button
  // that asks for it and the progress it reports back.
  const acquisitions = new Map(); // id -> { promise, buttons, startedAt }
  let acquisitionProgressBound = false;

  function bindAcquisitionProgress() {
    if (acquisitionProgressBound) return;
    const zlib = window.flipbook && window.flipbook.zlib;
    if (!zlib || typeof zlib.onProgress !== 'function') return;
    acquisitionProgressBound = true;
    zlib.onProgress((payload) => {
      const entry = acquisitions.get(String(payload && payload.id));
      if (!entry) return;
      const percent = Number.isFinite(payload.percent) ? payload.percent : null;
      const text = payload.phase === 'done' ? 'Opening…'
        : payload.phase === 'failed' ? 'Try again'
          : percent !== null ? `Downloading ${percent}%` : 'Downloading…';
      for (const button of entry.buttons) button.textContent = text;
    });
  }

  function formatSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = value;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${size >= 10 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
  }

  /** True when this record can actually be fetched, not just cited. */
  function hasAcquisition(paper) {
    return Boolean(paper && paper.zlib && paper.zlib.id && paper.zlib.hash);
  }

  async function openBookById(bookId) {
    if (bookId == null) return;
    const book = await call(() => window.flipbook.openBook(bookId));
    if (book && window.Library && window.Library.openBook) window.Library.openBook(book);
  }

  /**
   * Fetch one record's file, and open it when the reader asked to read it.
   *
   * A missing account is not a silent failure: the button sends the reader to
   * the Z-Library settings pane, where the credential lives. That is the only
   * place a password is typed, and the main process is the only thing that ever
   * sees it again.
   */
  async function acquireZlib(paper, { open = false, button = null } = {}) {
    const zlib = window.flipbook && window.flipbook.zlib;
    if (!zlib || !hasAcquisition(paper)) return;
    const id = String(paper.zlib.id);
    const running = acquisitions.get(id);
    if (running) {
      if (button) running.buttons.add(button);
      return running.promise;
    }

    const status = await call(() => zlib.status(), {});
    if (status && status.ok !== false && status.configured === false) {
      if (window.Toast) window.Toast.show('Add your Z-Library account in Settings → Z-Library to download this book');
      if (window.Settings && window.Settings.open) window.Settings.open('zlib');
      return;
    }

    bindAcquisitionProgress();
    const entry = { promise: null, buttons: new Set(button ? [button] : []), startedAt: Date.now() };
    acquisitions.set(id, entry);
    if (button) button.textContent = 'Downloading…';
    if (window.Toast) window.Toast.show(`Downloading “${String(paper.title || 'book').slice(0, 60)}”`);

    entry.promise = (async () => {
      const result = await call(() => zlib.download({
        id: paper.zlib.id,
        hash: paper.zlib.hash,
        title: paper.title || null,
        record: {
          title: paper.title || null,
          authors: paper.authors || [],
          year: paper.year || null,
          publisher: paper.publisher || null,
          description: paper.abstract || null,
          pages: null,
          sizeBytes: paper.zlib.sizeBytes || null,
          extension: paper.zlib.extension || null
        }
      }), {});
      acquisitions.delete(id);
      for (const el of entry.buttons) {
        el.disabled = false;
        el.textContent = 'Download';
      }
      if (!result || result.ok === false) {
        const message = (result && result.error) || 'That book could not be downloaded.';
        if (window.Toast) window.Toast.show(message, { kind: 'error' });
        if ((result && result.code) === 'auth' && window.Settings) window.Settings.open('zlib');
        return null;
      }
      if (result.bookId) {
        if (window.Toast) {
          window.Toast.show(result.reused ? 'Already in your library' : `Added to your library · ${formatSize(result.bytes)}`);
        }
        if (open) await openBookById(result.bookId);
      } else if (window.Toast) {
        window.Toast.show('Downloaded, but Flipbook cannot open this format here');
      }
      return result;
    })();

    return entry.promise;
  }

  /**
   * The buttons a Z-Library record gets.
   *
   * "Read" and "Download" both go through the account in settings. "Read
   * online" is the mirror's own browser reader and is offered whenever the
   * catalogue supplied the link: it opens in the reader's browser session, so
   * it works without Flipbook holding a credential at all.
   */
  function acquisitionActions(paper, host) {
    if (!hasAcquisition(paper)) return;
    const zlib = window.flipbook && window.flipbook.zlib;
    if (!zlib) return;
    const read = el('button', 'btn btn--quiet btn--sm', 'Read');
    read.title = 'Download and open this book in Flipbook';
    read.addEventListener('click', () => { void acquireZlib(paper, { open: true, button: read }); });
    host.appendChild(read);
    const save = el('button', 'btn btn--quiet btn--sm', 'Download');
    save.title = 'Add this book to your library';
    save.addEventListener('click', () => { void acquireZlib(paper, { open: false, button: save }); });
    host.appendChild(save);

    if (paper.zlib.readOnlineUrl) {
      const online = el('button', 'btn btn--quiet btn--sm', 'Read online');
      online.title = 'Open this book in the Z-Library reader in your browser';
      online.addEventListener('click', () => { void call(() => zlib.openExternal(paper.zlib.readOnlineUrl)); });
      host.appendChild(online);
    }
  }

  // ------------------------------------------------------------- api helpers --

  async function call(fn, fallback = null) {
    try {
      const value = await fn();
      if (value && value.ok === false) return { ok: false, error: value.error || 'Request failed', code: value.code, ...fallback };
      return value;
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Request failed', ...fallback };
    }
  }

  async function ensureStatus(force = false) {
    if (state.status && !force) return state.status;
    const value = await call(() => api.status(), { sources: [] });
    if (value && value.ok !== false) {
      state.status = value;
      sourceLabels = new Map((value.sources || []).map((source) => [source.id, source.label]));
    }
    return state.status;
  }

  // --------------------------------------------------------------- surfaces --

  function surfaceShell(title, subtitle) {
    const wrap = el('div', 'disc-surface');
    const head = el('header', 'disc-head');
    const titles = el('div', 'disc-head__titles');
    titles.appendChild(el('h1', 'disc-title', title));
    if (subtitle) titles.appendChild(el('p', 'disc-subtitle', subtitle));
    head.appendChild(titles);
    wrap.appendChild(head);
    return { wrap, head, titles };
  }

  function loadingBlock(label = 'Working…') {
    const wrap = el('div', 'disc-loading');
    wrap.appendChild(el('span', 'disc-spinner'));
    wrap.appendChild(el('span', null, label));
    return wrap;
  }

  function emptyBlock(title, detail, action) {
    const wrap = el('div', 'disc-empty');
    wrap.appendChild(el('div', 'disc-empty__title', title));
    if (detail) wrap.appendChild(el('p', 'disc-empty__detail', detail));
    if (action) {
      const button = el('button', 'btn btn--sm', action.label);
      button.addEventListener('click', action.onClick);
      wrap.appendChild(button);
    }
    return wrap;
  }

  function errorBlock(message, retry) {
    const wrap = el('div', 'disc-error');
    wrap.appendChild(el('div', 'disc-error__title', 'That did not work'));
    wrap.appendChild(el('p', 'disc-error__detail', message));
    if (retry) {
      const button = el('button', 'btn btn--sm', 'Try again');
      button.addEventListener('click', retry);
      wrap.appendChild(button);
    }
    return wrap;
  }

  /** One paper card, shared by every surface so a result looks the same everywhere. */
  function paperCard(paper, opts = {}) {
    const card = el('article', 'disc-card');
    card.dataset.key = paper.canonicalKey || '';

    const head = el('div', 'disc-card__head');
    const score = paper.relevance ? paper.relevance.percent : null;
    if (Number.isFinite(score)) {
      const badge = el('span', 'disc-score');
      badge.appendChild(el('span', 'disc-score__value', `${score}%`));
      badge.title = opts.disclosure || DISCLOSURE_FALLBACK;
      head.appendChild(badge);
    }
    const titles = el('div', 'disc-card__titles');
    const title = el('h3', 'disc-card__title', paper.title || 'Untitled');
    titles.appendChild(title);
    const meta = [];
    if (paper.year) meta.push(formatYear(paper.year));
    const authors = authorLine(paper.authors, 3);
    if (authors) meta.push(authors);
    if (paper.venue) meta.push(paper.venue);
    if (meta.length) titles.appendChild(el('p', 'disc-card__meta', meta.join(' · ')));
    head.appendChild(titles);
    card.appendChild(head);

    // Reason bullets. Only the strongest three, because a wall of justification
    // is as unreadable as none.
    const reasons = (paper.relevance && paper.relevance.reasons) || [];
    if (reasons.length) {
      const list = el('ul', 'disc-reasons');
      for (const reason of reasons.slice(0, 3)) {
        const item = el('li', 'disc-reason');
        item.textContent = reason.text;
        list.appendChild(item);
      }
      card.appendChild(list);
    }

    if (paper.abstract && opts.showAbstract) {
      card.appendChild(el('p', 'disc-card__abstract', String(paper.abstract).slice(0, 420)));
    }

    const foot = el('div', 'disc-card__foot');
    const relation = relationshipLabel(paper.relevance && paper.relevance.signals);
    if (relation) foot.appendChild(el('span', 'disc-tag disc-tag--fact', relation));
    if (paper.isOpenAccess) foot.appendChild(el('span', 'disc-tag disc-tag--open', 'Open access'));
    const domains = (paper.domains || []).slice(0, 2)
      .map((domain) => (typeof domain === 'string' ? domain : domain.label || domain.id))
      .filter(Boolean);
    for (const domain of domains) foot.appendChild(el('span', 'disc-tag', domain));
    const chips = sourceChips(paper);
    if (chips) foot.appendChild(chips);
    card.appendChild(foot);

    const actions = el('div', 'disc-card__actions');
    const save = el('button', 'btn btn--quiet btn--sm', 'Save for later');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const result = await call(() => api.queue.add({ paper }));
      save.disabled = false;
      if (result && result.ok) {
        save.textContent = result.existing ? 'Already saved' : 'Saved';
        save.classList.add('is-done');
        if (window.Toast) window.Toast.show(result.existing ? 'Already in your reading queue' : 'Added to your reading queue');
      } else {
        save.textContent = 'Could not save';
      }
    });
    actions.appendChild(save);

    // A record a source can hand over gets the two buttons that matter, before
    // the generic "open source" link: the file is the point.
    acquisitionActions(paper, actions);

    if (paper.doi || paper.arxivId || paper.landingUrl) {
      const link = el('button', 'btn btn--quiet btn--sm', 'Open source');
      link.addEventListener('click', () => {
        const url = paper.landingUrl
          || (paper.doi ? `https://doi.org/${paper.doi}` : null)
          || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : null);
        if (url) void api.openExternal(url);
      });
      actions.appendChild(link);
    }

    const dismiss = el('button', 'btn btn--quiet btn--sm disc-dismiss', 'Not relevant');
    dismiss.title = 'Hide this paper from future runs';
    dismiss.addEventListener('click', async () => {
      const result = await call(() => api.dismiss(paper.canonicalKey));
      if (result && result.ok) {
        card.classList.add('is-removed');
        setTimeout(() => card.remove(), 180);
      }
    });
    actions.appendChild(dismiss);
    card.appendChild(actions);

    return card;
  }

  // -------------------------------------------------------------- Discover --

  async function paintDiscover(host) {
    const { wrap, head } = surfaceShell(
      'Discover',
      'Work related to the document you have open, and why it surfaced.'
    );
    const actions = el('div', 'disc-head__actions');
    const rerun = el('button', 'btn btn--sm', 'Refresh');
    rerun.addEventListener('click', () => loadDiscover(true));
    actions.appendChild(rerun);
    head.appendChild(actions);
    host.appendChild(wrap);

    const body = el('div', 'disc-body');
    wrap.appendChild(body);

    if (!state.bookId) {
      body.appendChild(emptyBlock(
        'No document open',
        'Open a paper from your library and Flipbook will look for related, foundational and citing work in the background.'
      ));
      return;
    }

    if (state.loading.discover && !state.discover) {
      body.appendChild(loadingBlock('Looking for related research…'));
      return;
    }

    if (state.error) {
      body.appendChild(errorBlock(state.error, () => loadDiscover(true)));
      return;
    }

    const payload = state.discover;
    if (!payload) {
      body.appendChild(loadingBlock('Preparing…'));
      return;
    }

    if (!payload.ok) {
      body.appendChild(emptyBlock(
        payload.reason === 'no-metadata' ? 'This document has no searchable metadata' : 'No results',
        payload.message || 'Flipbook could not resolve enough metadata for this document to search with.',
        { label: 'Try again', onClick: () => loadDiscover(true) }
      ));
      return;
    }

    // Anchor summary + disclosure, in that order, above every list.
    const anchorBar = el('div', 'disc-anchor');
    anchorBar.appendChild(el('span', 'disc-anchor__label', 'Related to'));
    const anchorTitle = el('span', 'disc-anchor__title', (payload.anchor && payload.anchor.title) || 'this document');
    anchorBar.appendChild(anchorTitle);
    if (payload.stats) {
      const bits = [];
      if (payload.stats.unique) bits.push(`${payload.stats.unique} unique papers`);
      if (payload.stats.sources) bits.push(`${payload.stats.sources} sources answered`);
      if (payload.elapsedMs) bits.push(`${(payload.elapsedMs / 1000).toFixed(1)}s`);
      anchorBar.appendChild(el('span', 'disc-anchor__stats', bits.join(' · ')));
    }
    body.appendChild(anchorBar);

    const disclosure = el('p', 'disc-disclosure', payload.disclosure || DISCLOSURE_FALLBACK);
    body.appendChild(disclosure);

    if (payload.cached) {
      const note = el('p', 'disc-cached', payload.stale ? 'Showing saved results while refreshing.' : 'Showing saved results.');
      body.appendChild(note);
    }

    const categories = payload.categories || [];
    if (!categories.length) {
      body.appendChild(emptyBlock(
        'Nothing related surfaced yet',
        'The sources answered but nothing passed the relevance floor. This usually means the document has little metadata to match on.'
      ));
    }

    for (const category of categories) {
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', category.label));
      groupHead.appendChild(el('span', 'disc-group__count', category.count === category.shown
        ? `${category.count}`
        : `${category.shown} of ${category.count}`));
      if (category.hint) groupHead.appendChild(el('p', 'disc-group__hint', category.hint));
      section.appendChild(groupHead);

      const list = el('div', 'disc-list');
      for (const paper of category.items || []) {
        list.appendChild(paperCard(paper, { disclosure: payload.disclosure }));
      }
      section.appendChild(list);
      body.appendChild(section);
    }

    // Failed sources are reported, never hidden: an empty column caused by a
    // rate-limited API must not read as "nothing has been written on this".
    const failed = failedSourcesOf(payload);
    if (failed.length) {
      const note = el('details', 'disc-sources-note');
      note.appendChild(el('summary', null, `${failed.length} source${failed.length === 1 ? '' : 's'} could not be reached`));
      const list = el('ul', 'disc-sources-note__list');
      for (const entry of failed) {
        list.appendChild(el('li', null, `${labelForSource(entry.source)} — ${reasonText(entry.reason)}`));
      }
      note.appendChild(list);
      body.appendChild(note);
    }
  }

  /**
   * Which sources could not answer this run, from the per-step result table.
   *
   * The engine reports every source it asked, including the ones that answered
   * with nothing; only the failures are worth surfacing, and they are collected
   * across steps so one blocked API is listed once.
   */
  function failedSourcesOf(payload) {
    const seen = new Map();
    const steps = (payload.stats && payload.stats.sourceResults) || [];
    for (const step of steps) {
      for (const result of step.results || []) {
        if (result.ok) continue;
        if (result.skipped) continue;
        if (!seen.has(result.source)) seen.set(result.source, result.reason || 'failed');
      }
    }
    if (!seen.size) {
      for (const entry of (payload.stats && payload.stats.failed) || []) {
        seen.set(entry.source, entry.reason || 'failed');
      }
    }
    return [...seen.entries()].map(([source, reason]) => ({ source, reason }));
  }

  function reasonText(reason) {
    const map = {
      blocked: 'rate limited right now',
      network: 'did not respond in time',
      timeout: 'did not respond in time',
      auth: 'needs an API key',
      invalid: 'returned something unusable',
      unsupported: 'cannot answer that question',
      'no-key': 'needs an API key'
    };
    return map[reason] || String(reason || 'failed');
  }

  // --------------------------------------------------------------- Explore --

  async function paintExplore(host) {
    const { wrap, head } = surfaceShell('Explore', 'Search every configured academic source at once, or walk the citation graph.');

    const form = el('form', 'disc-search');
    const input = el('input', 'disc-search__input');
    input.type = 'search';
    input.placeholder = 'Topic, title, author or DOI…';
    input.value = (state.explore && state.explore.query) || '';
    form.appendChild(input);
    const submit = el('button', 'btn btn--sm', 'Search');
    submit.type = 'submit';
    form.appendChild(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      runExplore(input.value);
    });
    head.appendChild(form);
    host.appendChild(wrap);

    const body = el('div', 'disc-body');
    wrap.appendChild(body);

    if (state.loading.explore) {
      body.appendChild(loadingBlock('Searching…'));
    } else if (state.explore && state.explore.items) {
      const payload = state.explore;
      const bar = el('div', 'disc-anchor');
      bar.appendChild(el('span', 'disc-anchor__label', 'Results'));
      bar.appendChild(el('span', 'disc-anchor__title', `${payload.items.length} for “${payload.query}”`));
      if (payload.stats) bar.appendChild(el('span', 'disc-anchor__stats', `${(payload.stats.ms / 1000).toFixed(1)}s`));
      body.appendChild(bar);

      const sources = el('div', 'disc-source-strip');
      for (const result of payload.sources || []) {
        const chip = el('span', `disc-source-chip${result.ok ? '' : ' is-failed'}${result.skipped ? ' is-skipped' : ''}`);
        chip.textContent = `${result.label || result.source} ${result.ok ? (result.skipped ? '—' : result.count) : '—'}`;
        chip.title = result.ok ? `${result.count} results in ${result.ms}ms` : reasonText(result.reason);
        sources.appendChild(chip);
      }
      body.appendChild(sources);

      if (!payload.items.length) {
        body.appendChild(emptyBlock('No results', 'No configured source returned a match for that query. Try fewer or broader words.'));
      }

      const list = el('div', 'disc-list');
      for (const paper of payload.items.slice(0, 60)) list.appendChild(paperCard(paper, { showAbstract: true }));
      body.appendChild(list);
    } else if (!state.loading.explore) {
      body.appendChild(emptyBlock('Search across sources', 'arXiv, Crossref, PubMed, Europe PMC, OpenAlex, Semantic Scholar, OpenCitations, DOAJ, Zenodo, HAL, OSF and more — from one field.'));

      // Graph entry points are always available, even with no query.
      const graphSection = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', 'Bridges in what you have read'));
      groupHead.appendChild(el('p', 'disc-group__hint', 'Papers that connect otherwise separate groups in your collected work.'));
      graphSection.appendChild(groupHead);
      const bridges = el('div', 'disc-list');
      bridges.appendChild(loadingBlock('Reading the graph…'));
      graphSection.appendChild(bridges);
      body.appendChild(graphSection);

      void call(() => api.graph.bridges()).then((result) => {
        bridges.replaceChildren();
        const items = (result && result.items) || [];
        if (!items.length) {
          bridges.appendChild(emptyBlock('No bridges yet', 'Save a few papers to your queue and Flipbook will look for work that sits between them.'));
          return;
        }
        for (const bridge of items.slice(0, 8)) {
          const row = el('div', 'disc-bridge');
          row.appendChild(el('span', 'disc-bridge__title', bridge.title || bridge.canonicalKey));
          row.appendChild(el('span', 'disc-bridge__note', bridge.explanation));
          bridges.appendChild(row);
        }
      });
    }
  }

  // ----------------------------------------------------------------- Queue --

  async function paintQueue(host) {
    const { wrap, head } = surfaceShell('Reading Queue', 'Papers you saved, with the reason each one surfaced.');
    const actions = el('div', 'disc-head__actions');
    const next = el('button', 'btn btn--sm', 'What should I read next?');
    next.addEventListener('click', async () => {
      const result = await call(() => api.queue.next());
      const pick = result && result.next;
      if (!pick) {
        if (window.Toast) window.Toast.show('Nothing queued yet');
        return;
      }
      const label = (pick.snapshot && pick.snapshot.title) || pick.canonicalKey;
      if (window.Toast) window.Toast.show(`Next up: ${label}`);
    });
    actions.appendChild(next);
    head.appendChild(actions);
    host.appendChild(wrap);

    const body = el('div', 'disc-body');
    wrap.appendChild(body);

    if (state.loading.queue && !state.queue) {
      body.appendChild(loadingBlock('Loading your queue…'));
      return;
    }

    const items = (state.queue && state.queue.items) || [];
    if (!items.length) {
      body.appendChild(emptyBlock('Your queue is empty', 'Use “Save for later” on any recommendation and it will appear here.'));
      return;
    }

    const groups = new Map();
    for (const entry of items) {
      if (!groups.has(entry.status)) groups.set(entry.status, []);
      groups.get(entry.status).push(entry);
    }

    // The status ids are the ones the queue service validates against; a
    // mismatch here would silently fail every status change.
    const ORDER = [
      ['reading', 'Currently reading'],
      ['to-read', 'To read'],
      ['important', 'Important'],
      ['revisit', 'Revisit later'],
      ['completed', 'Completed']
    ];

    for (const [status, title] of ORDER) {
      const entries = groups.get(status);
      if (!entries || !entries.length) continue;
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', title));
      groupHead.appendChild(el('span', 'disc-group__count', String(entries.length)));
      section.appendChild(groupHead);

      const list = el('div', 'disc-list');
      for (const entry of entries) list.appendChild(queueCard(entry));
      section.appendChild(list);
      body.appendChild(section);
    }
  }

  function queueCard(entry) {
    const snap = entry.snapshot || {};
    const paper = {
      canonicalKey: entry.canonicalKey,
      title: snap.title || entry.canonicalKey,
      authors: snap.authors || [],
      year: snap.year,
      venue: snap.venue,
      doi: snap.doi,
      arxivId: snap.arxivId,
      isOpenAccess: snap.isOpenAccess,
      abstract: snap.abstract,
      relevance: snap.relevancePercent !== null && snap.relevancePercent !== undefined
        ? { percent: snap.relevancePercent, reasons: snap.reasons || [], signals: {} }
        : null
    };
    const card = paperCard(paper, { showAbstract: true });

    const noteRow = el('div', 'disc-queue__note');
    const noteInput = el('input', 'disc-queue__input');
    noteInput.type = 'text';
    noteInput.placeholder = 'Add a note…';
    noteInput.value = entry.note || '';
    const commit = async () => {
      await call(() => api.queue.update({ canonicalKey: entry.canonicalKey, changes: { note: noteInput.value } }));
    };
    noteInput.addEventListener('blur', commit);
    noteInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); noteInput.blur(); }
    });
    noteRow.appendChild(noteInput);

    const select = el('select', 'disc-select');
    for (const [value, label] of [
      ['to-read', 'To read'],
      ['reading', 'Currently reading'],
      ['important', 'Important'],
      ['revisit', 'Revisit later'],
      ['completed', 'Completed']
    ]) {
      const option = el('option', null, label);
      option.value = value;
      if (entry.status === value) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', async () => {
      await call(() => api.queue.update({ canonicalKey: entry.canonicalKey, changes: { status: select.value } }));
      void loadQueue(true);
    });
    noteRow.appendChild(select);

    const remove = el('button', 'btn btn--quiet btn--sm', 'Remove');
    remove.addEventListener('click', async () => {
      await call(() => api.queue.remove(entry.canonicalKey));
      card.remove();
    });
    noteRow.appendChild(remove);
    card.appendChild(noteRow);
    return card;
  }

  // ---------------------------------------------------------------- Topics --

  async function paintTopics(host) {
    const { wrap, head } = surfaceShell('Research Topics', 'What Flipbook has learned you work on, and what it suggests next.');
    const actions = el('div', 'disc-head__actions');
    const recompute = el('button', 'btn btn--sm', 'Recompute');
    recompute.addEventListener('click', () => loadTopics(true));
    actions.appendChild(recompute);
    head.appendChild(actions);
    host.appendChild(wrap);

    const body = el('div', 'disc-body');
    wrap.appendChild(body);

    if (state.loading.topics && !state.topics) {
      body.appendChild(loadingBlock('Reading your library…'));
      return;
    }

    const payload = state.topics;
    if (!payload) {
      body.appendChild(loadingBlock('Preparing…'));
      return;
    }

    if (payload.empty) {
      body.appendChild(emptyBlock('No profile yet', 'Add papers to your library or queue and the topic profile will build itself from what you actually read.'));
      return;
    }

    const suggestion = payload.suggestion;
    if (suggestion && suggestion.grounded) {
      const box = el('div', 'disc-suggest');
      box.appendChild(el('span', 'disc-suggest__label', 'Suggested next topic'));
      box.appendChild(el('span', 'disc-suggest__value', suggestion.topic));
      box.appendChild(el('span', 'disc-suggest__reason', `Based on ${suggestion.reason}.`));
      body.appendChild(box);
    }

    const domains = payload.domains || [];
    if (domains.length) {
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', 'Domains'));
      groupHead.appendChild(el('p', 'disc-group__hint', `Derived from ${payload.sample} papers in your library and queue.`));
      section.appendChild(groupHead);

      const bars = el('div', 'disc-bars');
      for (const domain of domains) {
        const row = el('div', 'disc-bar');
        row.appendChild(el('span', 'disc-bar__label', domain.label || domain.id));
        const track = el('span', 'disc-bar__track');
        const fill = el('span', 'disc-bar__fill');
        fill.style.width = `${Math.round((domain.share || 0) * 100)}%`;
        track.appendChild(fill);
        row.appendChild(track);
        row.appendChild(el('span', 'disc-bar__value', `${Math.round((domain.share || 0) * 100)}%`));
        bars.appendChild(row);
      }
      section.appendChild(bars);
      body.appendChild(section);
    }

    if ((payload.authors || []).length) {
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', 'Recurring authors'));
      section.appendChild(groupHead);
      const chips = el('div', 'disc-chips');
      for (const author of payload.authors.slice(0, 10)) {
        const chip = el('button', 'disc-chip', `${author.name} · ${author.count}`);
        chip.addEventListener('click', () => {
          state.surface = 'explore';
          switchSurface('explore');
          runExplore(author.name);
        });
        chips.appendChild(chip);
      }
      section.appendChild(chips);
      body.appendChild(section);
    }

    if ((payload.venues || []).length) {
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', 'Venues'));
      section.appendChild(groupHead);
      const chips = el('div', 'disc-chips');
      for (const venue of payload.venues.slice(0, 8)) {
        const chip = el('button', 'disc-chip', `${venue.title} · ${venue.count}`);
        chip.addEventListener('click', () => { switchSurface('explore'); runExplore(venue.title); });
        chips.appendChild(chip);
      }
      section.appendChild(chips);
      body.appendChild(section);
    }
  }

  // ---------------------------------------------------------------- Recent --

  async function paintRecent(host) {
    const { wrap, head } = surfaceShell('Recent Discoveries', 'Everything Flipbook has found across your sessions.');
    host.appendChild(wrap);

    const body = el('div', 'disc-body');
    wrap.appendChild(body);

    if (state.loading.recent && !state.recent) {
      body.appendChild(loadingBlock('Loading…'));
      return;
    }

    const payload = state.recent;
    if (!payload) {
      body.appendChild(loadingBlock('Preparing…'));
      return;
    }

    if (payload.stats) {
      const stats = el('div', 'disc-stats');
      const catalogue = (state.status && state.status.catalogue) || {};
      const queueStats = (state.status && state.status.queue) || {};
      const unread = ((state.notifications && state.notifications.items) || []).length;
      for (const [label, value] of [
        ['Papers', payload.stats.papers || catalogue.papers],
        ['Edges', payload.stats.edges || catalogue.edges],
        ['Queued', queueStats.total],
        ['New notices', unread]
      ]) {
        const cell = el('div', 'disc-stat');
        cell.appendChild(el('span', 'disc-stat__value', String(value || 0)));
        cell.appendChild(el('span', 'disc-stat__label', label));
        stats.appendChild(cell);
      }
      body.appendChild(stats);
    }

    const notices = (state.notifications && state.notifications.items) || [];
    if (notices.length) {
      const section = el('section', 'disc-group');
      const groupHead = el('div', 'disc-group__head');
      groupHead.appendChild(el('h2', 'disc-group__title', 'New since you last looked'));
      section.appendChild(groupHead);
      const list = el('div', 'disc-list');
      for (const notice of notices.slice(0, 10)) {
        const row = el('div', 'disc-notice');
        row.appendChild(el('span', 'disc-notice__title', notice.title || notice.canonicalKey));
        if (notice.reason) row.appendChild(el('span', 'disc-notice__reason', notice.reason));
        row.appendChild(el('span', 'disc-notice__time', relativeTime(notice.createdAt)));
        list.appendChild(row);
      }
      section.appendChild(list);
      body.appendChild(section);
    }

    const items = payload.items || [];
    if (!items.length) {
      body.appendChild(emptyBlock('Nothing discovered yet', 'Open a paper and discovery will start collecting related work in the background.'));
      return;
    }

    const section = el('section', 'disc-group');
    const groupHead = el('div', 'disc-group__head');
    groupHead.appendChild(el('h2', 'disc-group__title', 'Catalogue'));
    section.appendChild(groupHead);
    const list = el('div', 'disc-list');
    for (const paper of items) {
      list.appendChild(paperCard({
        ...paper,
        relevance: paper.relevance || null
      }, { showAbstract: false }));
    }
    section.appendChild(list);
    body.appendChild(section);
  }

  // ------------------------------------------------------------ data loading --

  async function loadDiscover(force = false) {
    if (!state.bookId) return;
    if (state.loading.discover && !force) return;
    state.loading.discover = true;
    state.error = null;
    paintCurrent();
    const result = await call(() => api.run({ bookId: state.bookId, force }));
    state.loading.discover = false;
    if (result && result.ok === false && result.reason !== 'no-metadata') {
      // A timeout is not an error the reader can act on; the panel says so softly.
      state.error = result.message || 'Discovery could not complete.';
    }
    state.discover = result;
    paintCurrent();
    if (state.panel.bookId != null && result && result.ok) {
      state.panel.payload = toPanelPayload(result);
      const tab = window.__flipbookPanel ? window.__flipbookPanel.current() : null;
      if (tab === 'related') renderRelated();
    }
  }

  async function loadQueue(force = false) {
    if (state.loading.queue && !force) return;
    state.loading.queue = true;
    paintCurrent();
    const result = await call(() => api.queue.list({}));
    state.loading.queue = false;
    state.queue = result || { items: [] };
    paintCurrent();
  }

  async function loadTopics(force = false) {
    state.loading.topics = true;
    paintCurrent();
    const recomputed = force ? await call(() => api.profile.recompute()) : null;
    const interests = await call(() => api.profile.interests());
    state.loading.topics = false;

    const standing = interests && interests.ok !== false ? interests : {};
    const fresh = recomputed && recomputed.ok !== false ? recomputed : null;

    let domains = [];
    if (fresh && Array.isArray(fresh.domains)) {
      domains = fresh.domains;
    } else {
      // Interests carry a weight but no share; the bars need a share to mean
      // anything, so it is computed from the weights actually recorded.
      const rows = standing.interests || [];
      const total = rows.reduce((sum, entry) => sum + (entry.weight || 0), 0) || 1;
      domains = rows.map((entry) => ({
        id: entry.domain,
        label: entry.label || entry.domain,
        weight: entry.weight,
        share: (entry.weight || 0) / total,
        manual: entry.manual
      }));
    }

    state.topics = {
      domains: domains.slice(0, 8),
      authors: (fresh && fresh.authors) || [],
      venues: (fresh && fresh.venues) || [],
      sample: (fresh && fresh.sample) || 0,
      suggestion: standing.suggestion || null,
      empty: !domains.length
    };
    paintCurrent();
  }

  async function loadRecent(force = false) {
    if (state.loading.recent && !force) return;
    state.loading.recent = true;
    paintCurrent();
    const [recent, notifications] = await Promise.all([
      call(() => api.recent({ limit: 40 })),
      call(() => api.notifications.list({ status: 'new' }))
    ]);
    state.loading.recent = false;
    state.recent = recent || { items: [], stats: null };
    state.notifications = notifications || { items: [] };
    if (notifications && notifications.ok) {
      // Seeing the tab counts as having seen them; the badge clears only for the
      // notices actually rendered, never for ones that arrived afterwards.
      void call(() => api.notifications.markAll('new'));
    }
    paintCurrent();
    void window.Discovery.syncBadges();
  }

  async function runExplore(query) {
    const value = String(query || '').trim();
    if (!value) return;
    state.surface = 'explore';
    switchSurface('explore');
    state.loading.explore = true;
    paintCurrent();
    const result = await call(() => api.search({ query: value }));
    state.loading.explore = false;
    state.explore = result || { items: [], sources: [], query: value, stats: { ms: 0 } };
    state.explore.query = value;
    paintCurrent();
  }

  // ------------------------------------------------------------- panel (reader) --

  function toPanelPayload(full) {
    if (!full || !full.ok) return full;
    // `related` already returns a ranked flat list; `run` returns categories.
    // Both are accepted so the panel and the Discover tab share one shape.
    if (Array.isArray(full.items) && !full.categories) {
      return {
        ok: true,
        anchor: full.anchor,
        items: full.items.slice(0, state.panel.expanded ? 24 : 8),
        counts: full.counts || [],
        disclosure: full.disclosure || DISCLOSURE_FALLBACK,
        stats: full.stats,
        cached: full.cached,
        stale: full.stale
      };
    }
    const flat = [];
    for (const category of full.categories || []) {
      for (const item of category.items || []) {
        flat.push({ ...item, categoryLabel: category.label, category: category.id });
      }
    }
    flat.sort((a, b) => (b.relevance ? b.relevance.score : 0) - (a.relevance ? a.relevance.score : 0));
    return {
      ok: true,
      anchor: full.anchor,
      items: flat.slice(0, state.panel.expanded ? 24 : 8),
      counts: (full.categories || []).map((category) => ({ id: category.id, label: category.label, count: category.count })),
      disclosure: full.disclosure || DISCLOSURE_FALLBACK,
      stats: full.stats,
      cached: full.cached,
      stale: full.stale
    };
  }

  /**
   * Paints the Related tab inside the reader drawer. The drawer chrome belongs to
   * viewer.js; this function owns everything inside it.
   */
  function renderRelated(host) {
    const root = host || document.getElementById('readerRelated');
    if (!root) return;
    root.replaceChildren();

    const panel = state.panel;

    if (panel.loading && !panel.payload) {
      root.appendChild(loadingBlock('Looking for related research…'));
      return;
    }
    if (panel.error) {
      root.appendChild(errorBlock(panel.error, () => openRelated(panel.bookId, true)));
      return;
    }

    const payload = panel.payload;
    if (!payload) {
      if (panel.bookId != null) {
        // The drawer can be opened straight onto this tab (the toolbar button
        // does), so the first paint is also what starts the request.
        root.appendChild(loadingBlock('Looking for related research…'));
        void openRelated(panel.bookId);
        return;
      }
      root.appendChild(el('p', 'rdisc__note', 'Open a paper to see related research.'));
      return;
    }
    if (!payload.ok) {
      root.appendChild(el('p', 'rdisc__note',
        payload.reason === 'no-metadata'
          ? 'This document has no metadata to search with yet.'
          : (payload.message || 'Related research is unavailable right now.')));
      return;
    }

    if (!payload.items) payload.items = [];

    if (payload.counts && payload.counts.length) {
      const counts = el('div', 'rdisc__counts');
      for (const category of payload.counts.slice(0, 4)) {
        const chip = el('button', 'rdisc__chip', `${category.label} ${category.count}`);
        chip.addEventListener('click', () => openDiscover());
        counts.appendChild(chip);
      }
      root.appendChild(counts);
    }

    const list = el('div', 'rdisc__list');
    for (const paper of payload.items || []) list.appendChild(panelRow(paper));
    root.appendChild(list);

    if (payload.cached) root.appendChild(el('p', 'rdisc__note', 'Saved results. Refreshing in the background.'));

    const foot = el('div', 'rdisc__foot');
    foot.appendChild(el('span', 'rdisc__disclosure', payload.disclosure || DISCLOSURE_FALLBACK));

    const more = el('button', 'btn btn--quiet btn--sm', panel.expanded ? 'Show less' : 'Show more');
    more.addEventListener('click', () => {
      state.panel.expanded = !state.panel.expanded;
      state.panel.payload = toPanelPayload(state.panel.full || state.panel.payload);
      renderRelated(root);
    });
    foot.appendChild(more);

    const all = el('button', 'btn btn--quiet btn--sm', 'Open Discover');
    all.addEventListener('click', openDiscover);
    foot.appendChild(all);
    root.appendChild(foot);
  }

  function openDiscover() {
    if (window.Store && window.Store.openResearch) window.Store.openResearch('discover');
    state.surface = 'discover';
    switchSurface('discover');
  }

  function panelRow(paper) {
    const row = el('article', 'rdisc__row');
    const head = el('div', 'rdisc__row-head');
    if (paper.relevance) head.appendChild(el('span', 'rdisc__score', `${paper.relevance.percent}%`));
    const titles = el('div', 'rdisc__row-titles');
    titles.appendChild(el('h4', 'rdisc__row-title', paper.title || paper.canonicalKey));
    const meta = [];
    if (paper.year) meta.push(formatYear(paper.year));
    const authors = authorLine(paper.authors, 2);
    if (authors) meta.push(authors);
    if (paper.categoryLabel) meta.push(paper.categoryLabel);
    if (meta.length) titles.appendChild(el('p', 'rdisc__row-meta', meta.join(' · ')));
    head.appendChild(titles);
    row.appendChild(head);

    const reason = paper.relevance && paper.relevance.reasons && paper.relevance.reasons[0];
    if (reason) row.appendChild(el('p', 'rdisc__row-reason', reason.text));

    const actions = el('div', 'rdisc__row-actions');
    const save = el('button', 'btn btn--quiet btn--sm', 'Save');
    save.addEventListener('click', async () => {
      save.disabled = true;
      const result = await call(() => api.queue.add({ paper }));
      save.disabled = false;
      save.textContent = result && result.ok ? 'Saved' : 'Could not save';
    });
    actions.appendChild(save);
    acquisitionActions(paper, actions);
    if (paper.doi || paper.arxivId) {
      const open = el('button', 'btn btn--quiet btn--sm', 'Source');
      open.addEventListener('click', () => {
        const url = paper.landingUrl
          || (paper.doi ? `https://doi.org/${paper.doi}` : null)
          || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : null);
        if (url) void api.openExternal(url);
      });
      actions.appendChild(open);
    }
    row.appendChild(actions);
    return row;
  }

  /** Loads (or refreshes) the Related tab and opens the drawer on it. */
  async function openRelated(bookId, force = false) {
    const panel = state.panel;
    panel.bookId = bookId != null ? bookId : panel.bookId;
    panel.loading = true;
    panel.error = null;
    state.bookId = panel.bookId;
    if (window.__flipbookPanel) window.__flipbookPanel.open('related');
    renderRelated();

    if (panel.bookId == null) {
      panel.loading = false;
      renderRelated();
      return;
    }

    const result = await call(() => api.related({ bookId: panel.bookId, force, limit: 24 }));
    panel.loading = false;
    if (result && result.ok === false) panel.error = result.message || 'Related research is unavailable right now.';
    else {
      panel.full = result;
      panel.payload = toPanelPayload(result);
    }
    renderRelated();
  }

  // ---------------------------------------------------------------- framing --

  const SURFACES = {
    discover: paintDiscover,
    explore: paintExplore,
    queue: paintQueue,
    topics: paintTopics,
    recent: paintRecent
  };

  function handles(surface) {
    return Object.prototype.hasOwnProperty.call(SURFACES, surface);
  }

  function paintCurrent() {
    const host = content();
    if (!host || !handles(state.surface)) return false;
    const fragment = document.createDocumentFragment();
    try {
      SURFACES[state.surface](fragment);
    } catch (err) {
      fragment.appendChild(errorBlock(err && err.message ? err.message : 'Render failed', () => paintCurrent()));
    }
    host.replaceChildren(fragment);
    host.classList.remove('is-entering');
    void host.offsetWidth;
    host.classList.add('is-entering');
    return true;
  }

  /** Called by research.js when the section is asked for a discovery surface. */
  function paint(host, surface) {
    if (surface && handles(surface)) state.surface = surface;
    if (!handles(state.surface)) state.surface = 'discover';
    const fragment = document.createDocumentFragment();
    SURFACES[state.surface](fragment);
    host.replaceChildren(fragment);
    return true;
  }

  function switchSurface(surface) {
    if (!handles(surface)) return;
    state.surface = surface;
    if (window.Store && window.Store.openResearch) window.Store.openResearch(surface);
    paintCurrent();
    void loadForSurface(surface);
  }

  function loadForSurface(surface) {
    switch (surface) {
      case 'discover': return state.discover ? null : loadDiscover(false);
      case 'explore': return null;
      case 'queue': return loadQueue(true);
      case 'topics': return loadTopics(false);
      case 'recent': return loadRecent(true);
      default: return null;
    }
  }

  // ------------------------------------------------------------------ boot --

  function wireReader() {
    // The reader's Related tab is chrome owned by viewer.js; here we only follow
    // which book is open. Wrapping openBook keeps the integration to one line and
    // cannot break the reader if discovery is unreachable.
    const reader = window.Reader;
    if (reader && typeof reader.openBook === 'function' && !reader.__discoveryWrapped) {
      const original = reader.openBook.bind(reader);
      reader.openBook = (bookId) => {
        const result = original(bookId);
        Promise.resolve(result).then((ok) => {
          if (ok === false) return;
          state.bookId = bookId;
          state.discover = null;
          state.panel.bookId = bookId;
          state.panel.payload = null;
          state.panel.expanded = false;
          // Ask main to schedule the background run. Reading is never blocked on
          // it: the promise is deliberately not awaited.
          void call(() => api.onDocumentOpen({ bookId }));
          const tab = window.__flipbookPanel ? window.__flipbookPanel.current() : null;
          if (tab === 'related') void openRelated(bookId);
        }).catch(() => {});
        return result;
      };
      reader.__discoveryWrapped = true;
    }
  }

  // ---------------------------------------------- subscribe to background runs --

  if (typeof api.onDiscoveryStart === 'function') {
    api.onDiscoveryStart((payload) => {
      if (!payload) return;
      if (payload.bookId != null && payload.bookId === state.bookId) state.loading.discover = true;
    });
  }
  if (typeof api.onDiscoveryDone === 'function') {
    api.onDiscoveryDone((payload) => {
      if (!payload) return;
      if (payload.bookId != null && payload.bookId !== state.bookId) return;
      state.loading.discover = false;
      if (state.surface === 'discover' && window.Store && window.Store.state && window.Store.state.view === 'discovery') {
        void loadDiscover(false);
      }
      if (state.panel.bookId != null && payload.bookId === state.panel.bookId) {
        const tab = window.__flipbookPanel ? window.__flipbookPanel.current() : null;
        if (tab === 'related' && document.getElementById('readerPanel')?.classList.contains('is-open')) {
          void openRelated(state.panel.bookId);
        }
      }
    });
  }

  // ------------------------------------------------------------- public API --

  window.Discovery = {
    handles,
    surfaces: () => Object.keys(SURFACES),
    paint,
    /** Entry point used by research.js / app.js when the sidebar selects a discovery surface. */
    activate: (surface) => {
      const target = handles(surface) ? surface : 'discover';
      state.surface = target;
      paintCurrent();
      return loadForSurface(target);
    },
    loadFor: (surface) => loadForSurface(handles(surface) ? surface : 'discover'),
    renderRelated,
    openRelated,
    /** Called when a document opens outside the wrapped openBook path. */
    onBookOpen: (bookId) => {
      state.bookId = bookId;
      state.panel.bookId = bookId;
      state.discover = null;
      state.panel.payload = null;
      return call(() => api.onDocumentOpen({ bookId }));
    },
    /** Forces a fresh run for the current document and repaints. */
    refresh: () => loadDiscover(true),
    state,
    async status(force = false) {
      return ensureStatus(force);
    },
    /** Reads the sidebar counters (queue size, unread notices). */
    async syncBadges() {
      const status = await ensureStatus(true);
      if (!status) return null;
      const queueBadge = document.getElementById('countDiscoveryQueue');
      if (queueBadge) {
        const queued = status.queue && status.queue.total;
        queueBadge.textContent = queued > 0 ? String(queued) : '';
      }
      const newBadge = document.getElementById('countDiscoveryNew');
      if (newBadge) {
        const unread = (status.notifications && status.notifications.unread) || 0;
        newBadge.textContent = unread > 0 ? String(unread) : '';
      }
      return status;
    }
  };

  void window.Discovery.syncBadges();
  wireReader();
  state.ready = true;
})();