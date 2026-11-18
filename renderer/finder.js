/* ============================================================================
   PDF Finder — the batch surface.

   Layout, left to right:

     selection   the books that could plausibly have an open PDF, each with a
                 checkbox and the state of its file;
     controls    mode (Fast / Ultra Fast / Full), the batch commands, and the
                 running totals;
     results     one row per item of the current batch: what happened, through
                 which provider, how many bytes, and — when it failed — the one
                 sentence that says why.

   Rules this pane holds to:

     - it shows what the main process reported and nothing it invented. There is
       no percentage for a download whose size the server never stated: the row
       shows bytes received and says "size unknown";
     - a failure is never a colour with no words. Every reason maps to a sentence
       the reader can act on, and the four auth failures are grouped behind one
       "Retry after signing in" button;
     - selecting is per book and bulk, but a batch is always an explicit list of
       ids sent to the main process — the pane never decides what to fetch.
   ========================================================================== */
(() => {
  const { $, formatBytes, toast, plural } = window.FB;
  const Store = window.Store;

  const state = {
    books: [],
    selected: new Set(),
    mode: 'fast',
    batch: null,
    settings: null,
    history: [],
    busy: false,
    expanded: new Set(),
    detailFor: null,
    findResult: null,
    unsubscribe: null
  };

  const MODES = [
    { id: 'fast', label: 'Fast', help: 'Open-access sources first, moderate concurrency.' },
    { id: 'ultra', label: 'Ultra Fast', help: 'Skips identifier recovery and pushes concurrency higher.' },
    { id: 'full', label: 'Thorough', help: 'Every enabled source, including the browser fallback, one item at a time.' }
  ];

  const REASON_TONE = {
    ok: 'ok',
    nopdf: 'neutral',
    'no-identifiers': 'neutral',
    unsupported: 'neutral',
    duplicate: 'neutral',
    exists: 'neutral',
    'not-registered': 'neutral',
    auth: 'warn',
    captcha: 'warn',
    cloudflare: 'warn',
    blocked: 'warn',
    timeout: 'warn',
    network: 'warn',
    invalid: 'error',
    disk: 'error',
    cancelled: 'neutral'
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, { className = 'btn btn--sm', icon = null, onClick, title, disabled = false } = {}) {
    const b = el('button', className);
    b.type = 'button';
    if (icon && window.Icons) b.appendChild(window.Icons.icon(icon, { size: 14 }));
    if (label) b.appendChild(el('span', null, label));
    if (title) b.title = title;
    b.disabled = disabled;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function finderApi() {
    return window.flipbook && window.flipbook.finder ? window.flipbook.finder : null;
  }

  // ------------------------------- message map ------------------------------

  function reasonText(reason) {
    const labels = (state.settings && state.settings.reasons) || {};
    return labels[reason] || 'No open PDF found';
  }

  function itemStatusLabel(item) {
    if (!item) return '';
    if (item.state === 'ok') return item.provider ? `Saved via ${item.sourceLabel || item.provider}` : 'Saved';
    if (item.state === 'running') return 'Looking for the PDF…';
    if (item.state === 'queued') return 'Waiting';
    if (item.state === 'cancelled') return 'Cancelled';
    return reasonText(item.reason);
  }

  // ------------------------------- data -------------------------------------

  async function load() {
    const api = finderApi();
    if (!api) return;
    Store.set({ books: [] });
    try {
      const [books, settings, history, status] = await Promise.all([
        window.flipbook.libraryAll({ sort: 'title', order: 'asc' }),
        api.describeSettings(),
        api.history(),
        api.batchStatus()
      ]);
      state.settings = settings && settings.ok === false ? null : settings;
      if (state.settings && state.settings.settings) {
        state.mode = state.settings.settings.ultraFast ? 'ultra' : state.settings.settings.fastMode ? 'fast' : 'full';
      }
      state.books = Array.isArray(books) ? books : [];
      state.history = history && history.history ? history.history : [];
      const running = status && status.batch ? status.batch : null;
      state.batch = running && running.state !== 'idle' ? running : null;
      if (window.Library && window.Library.loadFileStates) {
        await window.Library.loadFileStates(state.books);
      }
      // Keep the selection inside the loaded set.
      const known = new Set(state.books.map((b) => b.id));
      for (const id of [...state.selected]) if (!known.has(id)) state.selected.delete(id);
    } catch (err) {
      toast(`The PDF finder could not load: ${err.message}`, { kind: 'error' });
    }
    subscribe();
  }

  function subscribe() {
    const api = finderApi();
    if (!api || state.unsubscribe) return;
    const offProgress = api.onProgress((payload) => {
      if (!payload || payload.scope !== 'finder') return;
      if (payload.kind === 'batch') {
        state.batch = {
          ...(state.batch || {}),
          state: payload.state,
          totals: payload.totals,
          items: payload.items
        };
        paintBatch();
        paintControls();
      } else if (payload.kind === 'item' && state.batch) {
        const item = (state.batch.items || []).find((entry) => entry.bookId === payload.bookId);
        if (item) {
          item.received = payload.received;
          item.total = payload.total;
          paintBatch();
        }
      }
    });
    const offChanged = api.onChanged((payload) => {
      if (payload && payload.reason === 'registered') {
        // A new book exists now; refresh the list so it can be selected again.
        loadBookList();
      }
    });
    state.unsubscribe = () => {
      offProgress();
      offChanged();
      state.unsubscribe = null;
    };
  }

  async function loadBookList() {
    try {
      const books = await window.flipbook.libraryAll({ sort: 'title', order: 'asc' });
      state.books = Array.isArray(books) ? books : [];
      if (window.Library && window.Library.loadFileStates) await window.Library.loadFileStates(state.books);
      paintList();
      paintControls();
    } catch (_) { /* the list keeps its last good state */ }
  }

  function stateOf(book) {
    if (!window.Library || !window.Library.stateOf) return 'local';
    return window.Library.stateOf(book);
  }

  /** Books that do not already have bytes on this Mac. */
  function needsFile(book) {
    const value = stateOf(book);
    return value !== 'local' && value !== 'offline';
  }

  // ------------------------------- painting ---------------------------------

  function checkbox(checked, onChange) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'finder__check';
    input.checked = checked;
    input.addEventListener('change', (event) => {
      event.stopPropagation();
      onChange(input.checked);
    });
    input.addEventListener('click', (event) => event.stopPropagation());
    return input;
  }

  function paintList() {
    const host = $('finderList');
    if (!host) return;
    host.replaceChildren();

    if (!state.books.length) {
      host.appendChild(el('p', 'finder__empty', 'Your library is empty. Import or save a paper first, then come back to fetch its PDF.'));
      return;
    }

    const rowFor = (book) => {
      const row = el('div', 'finder__row');
      const fileState = stateOf(book);
      const unresolved = fileState !== 'local' && fileState !== 'offline';
      if (unresolved) row.classList.add('finder__row--missing');
      if (state.selected.has(book.id)) row.classList.add('is-selected');

      row.appendChild(checkbox(state.selected.has(book.id), (checked) => {
        if (checked) state.selected.add(book.id);
        else state.selected.delete(book.id);
        row.classList.toggle('is-selected', checked);
        paintControls();
      }));

      const main = el('div', 'finder__rowmain');
      main.appendChild(el('div', 'finder__rowtitle', book.title || 'Untitled'));

      const meta = el('div', 'finder__rowmeta');
      const bits = [];
      if (book.author) bits.push(book.author);
      if (book.published_at) bits.push(String(book.published_at).slice(0, 4));
      bits.push(fileState === 'local' ? 'On this Mac' : fileState === 'offline' ? 'Offline copy' : 'No file yet');
      meta.appendChild(el('span', null, bits.join(' · ')));
      main.appendChild(meta);
      main.addEventListener('click', () => {
        const isSelected = state.selected.has(book.id);
        if (isSelected) state.selected.delete(book.id);
        else state.selected.add(book.id);
        row.classList.toggle('is-selected', !isSelected);
        const box = row.querySelector('.finder__check');
        if (box) box.checked = !isSelected;
        paintControls();
      });
      row.appendChild(main);

      const actions = el('div', 'finder__rowactions');
      actions.appendChild(button('Find', {
        className: 'btn btn--sm btn--ghost',
        title: 'Locate an open PDF without downloading it',
        onClick: async (event) => {
          event.stopPropagation();
          await runFind(book);
        }
      }));
      actions.appendChild(button(unresolved ? 'Download' : 'Redownload', {
        className: 'btn btn--sm',
        title: 'Find, download and add to your library',
        onClick: async (event) => {
          event.stopPropagation();
          await runDownload(book);
        }
      }));
      if (!unresolved) {
        actions.appendChild(button('Open', {
          className: 'btn btn--sm btn--ghost',
          onClick: (event) => {
            event.stopPropagation();
            window.Library.openBook(book);
          }
        }));
        actions.appendChild(button('', { className: 'iconbtn iconbtn--xs', icon: 'folder', title: 'Show the file in Finder', onClick: (event) => { event.stopPropagation(); reveal(book.id); } }));
      }
      row.appendChild(actions);
      return row;
    };

    for (const book of state.books) host.appendChild(rowFor(book));
  }

  function paintControls() {
    const host = $('finderControls');
    if (!host) return;
    host.replaceChildren();

    const modeGroup = el('div', 'finder__modes');
    for (const mode of MODES) {
      const b = button(mode.label, {
        className: `segbtn${state.mode === mode.id ? ' is-active' : ''}`,
        title: mode.help,
        onClick: () => {
          state.mode = mode.id;
          paintControls();
        }
      });
      b.setAttribute('aria-pressed', String(state.mode === mode.id));
      modeGroup.appendChild(b);
    }
    host.appendChild(modeGroup);

    const selectedCount = state.selected.size;
    host.appendChild(el('div', 'finder__count', selectedCount ? `${plural(selectedCount, 'book')} selected` : 'Nothing selected'));

    const actions = el('div', 'finder__actions');

    actions.appendChild(button('Select unresolved', {
      className: 'btn btn--sm btn--ghost',
      title: 'Select every book without a file on this Mac',
      onClick: () => {
        state.selected = new Set(state.books.filter(needsFile).map((b) => b.id));
        paintList();
        paintControls();
      }
    }));

    actions.appendChild(button('Clear', {
      className: 'btn btn--sm btn--ghost',
      onClick: () => {
        state.selected.clear();
        paintList();
        paintControls();
      }
    }));

    const batchState = state.batch ? state.batch.state : 'idle';
    const running = batchState === 'running' || batchState === 'paused';

    actions.appendChild(button('Batch download', {
      className: 'btn btn--sm btn--primary',
      disabled: !selectedCount || running || state.busy,
      title: 'Find and download every selected book',
      onClick: () => startBatch()
    }));

    if (running) {
      actions.appendChild(button(batchState === 'paused' ? 'Resume' : 'Pause', {
        className: 'btn btn--sm',
        onClick: () => togglePause(batchState === 'paused')
      }));
      actions.appendChild(button('Cancel', {
        className: 'btn btn--sm btn--danger',
        onClick: () => cancelBatch()
      }));
    } else if (state.batch && state.batch.totals) {
      const failed = (state.batch.totals.failed || 0) + (state.batch.totals.cancelled || 0);
      const authFailed = (state.batch.items || []).filter((item) => ['auth', 'captcha', 'cloudflare', 'blocked'].includes(item.reason)).length;
      if (failed) {
        actions.appendChild(button(`Retry failed (${failed})`, {
          className: 'btn btn--sm',
          onClick: () => retry('failed')
        }));
      }
      if (authFailed) {
        actions.appendChild(button(`Retry after signing in (${authFailed})`, {
          className: 'btn btn--sm',
          title: 'Open the publisher in your browser, sign in there, then retry these items',
          onClick: () => retry('auth')
        }));
      }
    }

    host.appendChild(actions);

    if (state.settings && state.settings.credentials && state.settings.credentials.unpaywallEmail && !state.settings.credentials.unpaywallEmail.has) {
      const hint = el('p', 'finder__hint', 'Add an email for Unpaywall in Settings › PDF Finder to widen open-access coverage.');
      host.appendChild(hint);
    }
  }

  function paintTotals() {
    const host = $('finderTotals');
    if (!host) return;
    host.replaceChildren();
    const totals = state.batch && state.batch.totals ? state.batch.totals : null;
    if (!totals) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const bits = [
      ['Total', totals.total || 0],
      ['Saved', totals.ok || 0],
      ['Failed', totals.failed || 0],
      ['Skipped', totals.skipped || 0]
    ];
    if (totals.cancelled) bits.push(['Cancelled', totals.cancelled]);
    if (totals.running) bits.push(['Running', totals.running]);
    if (totals.queued) bits.push(['Waiting', totals.queued]);
    for (const [label, value] of bits) {
      const chip = el('div', 'finder__stat');
      chip.appendChild(el('span', 'finder__statvalue', String(value)));
      chip.appendChild(el('span', 'finder__statlabel', label));
      host.appendChild(chip);
    }
    if (totals.bytes) {
      const chip = el('div', 'finder__stat');
      chip.appendChild(el('span', 'finder__statvalue', formatBytes(totals.bytes)));
      chip.appendChild(el('span', 'finder__statlabel', 'Written'));
      host.appendChild(chip);
    }
  }

  function paintBatch() {
    paintTotals();
    const host = $('finderResults');
    if (!host) return;
    host.replaceChildren();

    if (!state.batch || !state.batch.items || !state.batch.items.length) {
      host.appendChild(el('p', 'finder__empty', 'No batch has run yet. Select books, then Batch Download. Each item will report where its PDF came from, or exactly why it could not be fetched.'));
      return;
    }

    const head = el('div', 'finder__resultshead');
    const stateLabel = state.batch.state === 'running'
      ? 'Running'
      : state.batch.state === 'paused'
        ? 'Paused'
        : state.batch.state === 'cancelled'
          ? 'Cancelled'
          : 'Finished';
    head.appendChild(el('span', 'finder__resultstitle', `Batch · ${stateLabel}`));
    if (state.batch.id) head.appendChild(el('span', 'finder__resultsmeta', state.batch.id));
    host.appendChild(head);

    for (const item of state.batch.items) {
      const row = el('div', `finder__result finder__result--${REASON_TONE[item.reason] || (item.state === 'ok' ? 'ok' : 'neutral')}`);
      const top = el('div', 'finder__resulttop');
      top.appendChild(el('span', 'finder__resulttitle', item.title || `Book ${item.bookId}`));
      top.appendChild(el('span', `finder__badge finder__badge--${item.state === 'ok' ? 'ok' : item.state === 'failed' ? 'error' : 'neutral'}`, item.state === 'ok' ? 'Saved' : item.state === 'failed' ? 'Failed' : item.state === 'skipped' ? 'Skipped' : item.state === 'cancelled' ? 'Cancelled' : item.state === 'running' ? 'Working' : 'Waiting'));
      if (item.bookId) {
        const open = button('', {
          className: 'iconbtn iconbtn--xs',
          icon: 'chevron',
          title: 'Show what was tried',
          onClick: () => toggleDetail(item.bookId)
        });
        top.appendChild(open);
      }
      row.appendChild(top);

      row.appendChild(el('div', 'finder__resultmsg', itemStatusLabel(item)));

      const meta = el('div', 'finder__resultmeta');
      if (item.state === 'ok') {
        if (item.bytes) meta.appendChild(el('span', null, formatBytes(item.bytes)));
        if (item.sourceLabel || item.provider) meta.appendChild(el('span', null, item.sourceLabel || item.provider));
        if (item.method) meta.appendChild(el('span', null, item.method));
        if (item.path) meta.appendChild(el('span', 'finder__path', item.path));
      } else if (item.state === 'running' || item.state === 'queued') {
        if (item.received) meta.appendChild(el('span', null, `${formatBytes(item.received)} received`));
        if (item.total) meta.appendChild(el('span', null, `of ${formatBytes(item.total)}`));
        else if (item.received) meta.appendChild(el('span', null, 'size unknown'));
      } else {
        const hints = (item.attemptLog || []).slice(-2).map((attempt) => `${attempt.label || attempt.sourceId}${attempt.reason ? `: ${reasonText(attempt.reason)}` : ''}`);
        if (hints.length) meta.appendChild(el('span', null, hints.join(' · ')));
      }
      if (meta.childNodes.length) row.appendChild(meta);

      if (state.detailFor === item.bookId && state.findResult && state.findResult.bookId === item.bookId) {
        row.appendChild(attemptTable(state.findResult));
      }
      host.appendChild(row);
    }
  }

  function attemptTable(result) {
    const wrap = el('div', 'finder__attempts');
    if (!result || !result.attempts || !result.attempts.length) {
      wrap.appendChild(el('p', 'finder__empty', result && result.message ? result.message : 'No candidate source was tried.'));
      return wrap;
    }
    for (const attempt of result.attempts) {
      const line = el('div', 'finder__attempt');
      line.appendChild(el('span', 'finder__attemptsource', attempt.label || attempt.sourceId || 'source'));
      line.appendChild(el('span', 'finder__attemptoutcome', attempt.outcome === 'resolved' ? 'Found' : attempt.outcome === 'skipped' ? 'Skipped' : attempt.reason ? reasonText(attempt.reason) : 'Tried'));
      if (attempt.host) line.appendChild(el('span', 'finder__attempthost', attempt.host));
      if (attempt.url) line.appendChild(el('span', 'finder__attempturl', attempt.url));
      wrap.appendChild(line);
    }
    return wrap;
  }

  function toggleDetail(bookId) {
    state.detailFor = state.detailFor === bookId ? null : bookId;
    if (state.detailFor != null) {
      const item = (state.batch.items || []).find((entry) => entry.bookId === bookId);
      if (item) {
        state.findResult = { bookId, attempts: item.attemptLog || [], message: item.message };
      }
    }
    paintBatch();
  }

  function paintHistory() {
    const host = $('finderHistory');
    if (!host) return;
    host.replaceChildren();
    if (!state.history.length) {
      host.appendChild(el('p', 'finder__empty', 'Finished batches are kept here, with what each one wrote.'));
      return;
    }
    for (const entry of state.history.slice(0, 12)) {
      const row = el('div', 'finder__historyrow');
      const when = new Date(entry.finishedAt || entry.startedAt || Date.now());
      row.appendChild(el('span', 'finder__historydate', when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })));
      const totals = entry.totals || {};
      row.appendChild(el('span', 'finder__historysum', `${totals.ok || 0} saved · ${totals.failed || 0} failed · ${totals.skipped || 0} skipped${totals.bytes ? ` · ${formatBytes(totals.bytes)}` : ''}`));
      row.appendChild(el('span', 'finder__historymode', entry.mode || ''));
      host.appendChild(row);
    }
    const clear = button('Clear history', {
      className: 'btn btn--sm btn--ghost',
      onClick: async () => {
        const api = finderApi();
        if (!api) return;
        await api.clearHistory();
        state.history = [];
        paintHistory();
      }
    });
    host.appendChild(clear);
  }

  function paint() {
    const content = $('content');
    if (!content) return;
    content.replaceChildren();

    const wrap = el('div', 'finder');

    const layout = el('div', 'finder__layout');

    const left = el('section', 'finder__pane finder__pane--list');
    left.appendChild(el('h2', 'finder__heading', 'Fetch open PDFs'));
    left.appendChild(el('p', 'finder__lede', 'Pick the books whose PDF you do not have yet. The finder looks them up in open-access indexes, checks that the file really is a PDF, then saves it into your library.'));
    const controls = el('div', 'finder__controls');
    controls.id = 'finderControls';
    left.appendChild(controls);
    const list = el('div', 'finder__list');
    list.id = 'finderList';
    left.appendChild(list);
    layout.appendChild(left);

    const right = el('section', 'finder__pane finder__pane--results');
    const totals = el('div', 'finder__totals');
    totals.id = 'finderTotals';
    totals.hidden = true;
    right.appendChild(totals);
    const results = el('div', 'finder__results');
    results.id = 'finderResults';
    right.appendChild(results);
    const historyTitle = el('h3', 'finder__subheading', 'Earlier batches');
    right.appendChild(historyTitle);
    const history = el('div', 'finder__history');
    history.id = 'finderHistory';
    right.appendChild(history);
    layout.appendChild(right);

    wrap.appendChild(layout);
    content.appendChild(wrap);

    paintList();
    paintControls();
    paintBatch();
    paintHistory();
  }

  // -------------------------------- actions --------------------------------

  async function runFind(book) {
    const api = finderApi();
    if (!api) return;
    toast(`Looking for an open PDF of “${book.title}”…`);
    try {
      const result = await api.find(book.id);
      if (!result || result.ok === false) {
        toast(`No PDF found: ${reasonText(result && result.reason)}`, { kind: 'error' });
        return;
      }
      if (!result.ok) {
        state.findResult = { bookId: book.id, attempts: result.attempts, message: result.message };
        toast(result.message || `No PDF found: ${reasonText(result.reason)}`, { kind: 'error' });
        return;
      }
      const label = result.result ? (result.result.label || result.result.sourceId) : 'an open-access source';
      toast(`Found a PDF via ${label} — press Download to save it.`);
    } catch (err) {
      toast(err.message || 'The lookup failed', { kind: 'error' });
    }
  }

  async function runDownload(book) {
    const api = finderApi();
    if (!api) return;
    state.busy = true;
    paintControls();
    try {
      const result = await api.download(book.id);
      if (result && result.ok) {
        toast(result.message || `Saved “${book.title}”`);
      } else if (result && result.ok === false && result.error) {
        toast(result.error, { kind: 'error' });
      } else {
        toast(`No PDF saved: ${reasonText(result && result.reason)}`, { kind: 'error' });
      }
    } catch (err) {
      toast(err.message || 'The download failed', { kind: 'error' });
    } finally {
      state.busy = false;
      paintControls();
      loadBookList();
    }
  }

  async function startBatch() {
    const api = finderApi();
    if (!api || !state.selected.size) return;
    state.busy = true;
    paintControls();
    try {
      const summary = await api.startBatch([...state.selected], { mode: state.mode });
      if (summary && summary.ok === false) {
        toast(summary.error || 'The batch could not start', { kind: 'error' });
      } else if (summary && summary.items) {
        state.batch = summary;
        paintBatch();
        paintControls();
      }
      state.history = (await api.history()).history || [];
      paintHistory();
    } catch (err) {
      toast(err.message || 'The batch could not start', { kind: 'error' });
    } finally {
      state.busy = false;
      paintControls();
      loadBookList();
    }
  }

  async function togglePause(paused) {
    const api = finderApi();
    if (!api) return;
    const result = paused ? await api.resumeBatch() : await api.pauseBatch();
    if (result && result.batch) {
      state.batch = result.batch;
      paintBatch();
      paintControls();
    }
  }

  async function cancelBatch() {
    const api = finderApi();
    if (!api) return;
    const result = await api.cancelBatch();
    if (result && result.batch) {
      state.batch = result.batch;
      paintBatch();
      paintControls();
    }
  }

  async function retry(kind) {
    const api = finderApi();
    if (!api) return;
    state.busy = true;
    paintControls();
    try {
      const result = kind === 'auth' ? await api.retryAfterAuth({ mode: state.mode }) : await api.retryFailed({ mode: state.mode });
      if (result && result.items) {
        state.batch = result;
        paintBatch();
      }
      if (result && result.ok === false) toast(result.error || 'Nothing could be retried', { kind: 'error' });
      state.history = (await api.history()).history || [];
      paintHistory();
    } catch (err) {
      toast(err.message || 'Nothing could be retried', { kind: 'error' });
    } finally {
      state.busy = false;
      paintControls();
    }
  }

  async function reveal(bookId) {
    const api = finderApi();
    if (!api) return;
    const result = await api.reveal(bookId);
    if (result && result.ok === false) toast(result.error || 'There is no downloaded file for this book', { kind: 'error' });
  }

  function activate() {
    load().then(() => paint());
  }

  window.FinderView = { paint, load, activate, state };
})();
