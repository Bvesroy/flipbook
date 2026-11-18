/* ============================================================================
   Anna's Archive: book discovery and acquisition.

   One section under Research with four surfaces: search, a record's detail
   panel, saved books, and download history, plus a settings surface that owns
   the account key. Every value on screen came from the main process, which is
   also the only place that talks to the mirror and the only place that can read
   the Keychain.

   Two rules shape this file:

     - the renderer never holds, logs or requests the account secret key. It can
       ask the main process whether one is saved, set a new one, prove it, or
       delete it. That is the whole vocabulary.
     - nothing untrusted is ever parsed as markup. Titles, author names and
       descriptions arrive as text and are set with textContent, never with
       innerHTML. A cover arrives as a `data:` URL the main process already
       validated as an image, because the CSP forbids the renderer from fetching
       a mirror-controlled URL itself.
   ========================================================================== */
(() => {
  const { $, formatBytes, formatDate, plural, toast, confirm: confirmDialog } = window.FB;
  const content = $('content');
  const api = () => window.flipbook.annas;

  // ------------------------------------------------------------------ state --

  const view = {
    loading: false,
    error: null,
    errorCode: null,
    data: null,          // payload for the current surface
    query: '',
    page: 1,
    limit: 20,
    sort: 'relevance',
    filters: { format: '', language: '', yearFrom: '', yearTo: '', minDownloads: '', withCover: false, order: 'desc' },
    detail: null,
    // The fast-download selection for the record on screen: the contract's
    // `path_index` (collection) and `domain_index` (server).
    detailChoice: { pathIndex: null, domainIndex: null },
    saved: { records: [], counts: null, kind: null, query: '' },
    downloads: { items: [], total: 0, state: null },
    history: [],
    settings: null,
    key: null,
    progress: new Map(),  // md5 -> { phase, received, total, percent, message }
    covers: new Map(),    // md5 -> data URL
    busy: new Set(),      // md5s with a request in flight (save / detail)
    seq: 0
  };

  function beginLoad() {
    view.seq += 1;
    return view.seq;
  }
  const isCurrent = (seq) => seq === view.seq;

  function currentView() {
    const s = window.Store.state;
    return s.view === 'research' ? s.researchView || 'annas' : 'annas';
  }

  // ------------------------------------------------------------- primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function icon(name) {
    const holder = el('span', 'btn__icon');
    if (window.Icons) holder.appendChild(window.Icons.icon(name, { size: 13 }));
    return holder;
  }

  function button(label, { className = 'btn btn--ghost btn--sm', iconName = null, onClick = null, title = null } = {}) {
    const btn = el('button', className);
    btn.type = 'button';
    if (title) btn.title = title;
    if (iconName) btn.appendChild(icon(iconName));
    if (label) btn.appendChild(el('span', null, label));
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  function header({ title, subtitle = null, actions = [] }) {
    const head = el('div', 'research-head');
    const left = el('div');
    left.appendChild(el('h1', 'research-head__title', title));
    if (subtitle) left.appendChild(el('p', 'research-head__subtitle', subtitle));
    head.appendChild(left);
    if (actions.length) {
      const right = el('div', 'research-head__actions');
      for (const action of actions) right.appendChild(action);
      head.appendChild(right);
    }
    return head;
  }

  function emptyState({ title, body = null, action = null }) {
    const wrap = el('div', 'an-empty');
    wrap.appendChild(el('div', 'an-empty__title', title));
    if (body) wrap.appendChild(el('p', 'an-empty__body', body));
    if (action) wrap.appendChild(action);
    return wrap;
  }

  function errorState(message, retry, code = null) {
    const wrap = el('div', 'an-error');
    wrap.appendChild(el('div', 'an-error__title', code === 'auth' ? 'Anna’s Archive needs your account key' : 'That request failed'));
    wrap.appendChild(el('p', 'an-error__body', message));
    const actions = el('div', 'an-error__actions');
    if (code === 'auth') {
      actions.appendChild(button('Add your key', {
        className: 'btn btn--primary btn--sm',
        onClick: () => window.Annas.open('annas-settings')
      }));
    }
    if (retry) actions.appendChild(button('Try again', { onClick: retry }));
    if (actions.childElementCount) wrap.appendChild(actions);
    return wrap;
  }

  function busyish(node) {
    node.classList.add('is-busy');
    return node;
  }

  function attribution() {
    return el('p', 'research-attribution',
      'Records are indexed by Anna’s Archive, a third-party service Flipbook is not affiliated with. ' +
      'Flipbook asks the mirror for what your own account is entitled to and does not attempt to work around ' +
      'any access control.');
  }

  // --------------------------------------------------------------- formatting --

  function downloadsLabel(n) {
    if (n == null) return null;
    if (n < 1000) return `${n}`;
    if (n < 1000000) return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
    return `${(n / 1000000).toFixed(1)}M`;
  }

  function statusOf(record) {
    if (!record) return { label: 'Unknown', className: 'an-badge' };
    if (record.inLibrary) return { label: 'In library', className: 'an-badge an-badge--library' };
    if (record.saved) return { label: 'Saved', className: 'an-badge an-badge--saved' };
    if (record.format && record.availability === 'readable') return { label: 'Readable', className: 'an-badge an-badge--readable' };
    if (record.format) return { label: 'Download only', className: 'an-badge an-badge--limited' };
    return { label: 'Format unknown', className: 'an-badge an-badge--limited' };
  }

  // ------------------------------------------------------------------ covers --

  /**
   * Ask the main process for cover bytes for the cards currently on screen.
   * One request per batch, and only for records that actually have a cover URL.
   */
  async function loadCovers(records) {
    const wanted = (records || []).filter((r) => r && r.md5 && r.coverUrl && !view.covers.has(r.md5));
    if (!wanted.length) return;
    const unique = [];
    const seen = new Set();
    for (const record of wanted) {
      if (seen.has(record.md5)) continue;
      seen.add(record.md5);
      unique.push({ md5: record.md5, coverUrl: record.coverUrl });
      if (unique.length >= 24) break;
    }
    try {
      const result = await api().covers(unique);
      if (!result || !result.ok) return;
      for (const cover of result.covers || []) {
        if (cover.coverData) view.covers.set(cover.md5, cover.coverData);
      }
      applyCovers();
    } catch (_) {
      /* a cover that cannot be fetched is a placeholder, not an error */
    }
  }

  /** Replace a card's placeholder with the real cover, once its bytes arrive. */
  function applyCovers() {
    for (const node of content.querySelectorAll('[data-cover-for]')) {
      const md5 = node.dataset.coverFor;
      const data = view.covers.get(md5);
      if (!data || node.tagName === 'IMG') continue;
      const img = el('img', 'an-cover__img');
      img.src = data;
      img.alt = '';
      img.decoding = 'async';
      node.replaceChildren(img);
      node.classList.add('has-cover');
    }
  }

  function coverSlot(record, className = 'an-cover') {
    const slot = el('div', className);
    slot.dataset.coverFor = record.md5;
    const data = view.covers.get(record.md5);
    if (data) {
      const img = el('img', 'an-cover__img');
      img.src = data;
      img.alt = '';
      img.decoding = 'async';
      slot.appendChild(img);
      slot.classList.add('has-cover');
    } else {
      slot.appendChild(el('span', 'an-cover__placeholder', (record.format || 'book').toUpperCase().slice(0, 4)));
      if (!record.coverUrl) slot.classList.add('is-missing');
    }
    return slot;
  }

  // ---------------------------------------------------------------- progress --

  function progressFor(md5) {
    return view.progress.get(md5) || null;
  }

  /** A live progress row. Updated in place, so a chunk does not repaint a list. */
  function progressRow(md5) {
    const wrap = el('div', 'an-progress');
    wrap.dataset.progressFor = md5;
    const bar = el('div', 'an-progress__bar');
    const fill = el('div', 'an-progress__fill');
    bar.appendChild(fill);
    const label = el('div', 'an-progress__label');
    const cancel = button('Cancel', { className: 'btn btn--ghost btn--xs', onClick: () => cancelDownload(md5) });
    wrap.append(bar, label, cancel);
    paintProgress(wrap);
    return wrap;
  }

  function paintProgress(node) {
    const md5 = node.dataset.progressFor;
    const state = progressFor(md5);
    if (!state) {
      node.classList.add('is-idle');
      return;
    }
    node.classList.remove('is-idle');
    const fill = node.querySelector('.an-progress__fill');
    const label = node.querySelector('.an-progress__label');
    const cancel = node.querySelector('button');
    if (state.phase === 'error') {
      node.classList.add('is-error');
      if (label) label.textContent = state.message || 'Download failed';
      if (fill) fill.style.width = '0%';
      if (cancel) cancel.hidden = true;
      return;
    }
    if (state.phase === 'cancelled') {
      node.classList.add('is-error');
      if (label) label.textContent = 'Cancelled';
      if (fill) fill.style.width = '0%';
      if (cancel) cancel.hidden = true;
      return;
    }
    const pct = state.percent == null ? null : Math.max(0, Math.min(100, state.percent));
    if (fill) fill.style.width = `${pct == null ? 12 : pct}%`;
    if (label) {
      if (state.phase === 'start') label.textContent = 'Resolving the file…';
      else if (state.phase === 'retry') label.textContent = `Retrying (${state.attempt || 1})…`;
      else if (state.phase === 'download') {
        label.textContent = pct == null
          ? `${formatBytes(state.received)} downloaded`
          : `${formatBytes(state.received)} of ${formatBytes(state.total || 0)} · ${pct}%`;
      } else if (state.phase === 'done') label.textContent = 'Finished';
      else label.textContent = state.phase;
    }
    if (cancel) cancel.hidden = state.phase === 'done';
  }

  function paintAllProgress() {
    for (const node of content.querySelectorAll('[data-progress-for]')) paintProgress(node);
  }

  async function cancelDownload(md5) {
    try {
      const result = await api().cancelDownload(md5);
      if (result && result.ok && result.cancelled) toast('Cancelling…');
    } catch (_) {
      /* the download may already have finished */
    }
  }

  // ----------------------------------------------------------------- actions --

  function recordForDownload(record) {
    return {
      md5: record.md5,
      title: record.title,
      author: record.author,
      format: record.format,
      coverUrl: record.coverUrl,
      sourceUrl: record.sourceUrl,
      downloads: record.downloads,
      sizeBytes: record.sizeBytes,
      year: record.year,
      language: record.language,
      contentType: record.contentType,
      publisher: record.publisher || null,
      isbn: record.isbn || null
    };
  }

  async function startDownload(record) {
    if (view.busy.has(record.md5)) return;
    view.busy.add(record.md5);
    view.progress.set(record.md5, { phase: 'start', received: 0, total: record.sizeBytes || null, percent: null });
    paintAllProgress();
    try {
      const chosen = choiceFor(record.md5);
      const result = await api().download({
        md5: record.md5,
        record: recordForDownload(record),
        pathIndex: chosen.pathIndex == null ? null : chosen.pathIndex,
        domainIndex: chosen.domainIndex == null ? null : chosen.domainIndex
      });
      if (!result || !result.ok) {
        view.progress.set(record.md5, { phase: 'error', message: (result && result.error) || 'The download failed.' });
        // An auth failure is not a card-level accident: it means no key is saved
        // or the saved one was rejected, so it is reported once, loudly.
        if (result && result.code === 'auth') toast('Add your Anna’s Archive key in Settings.');
        else toast((result && result.error) || 'The download failed.');
      } else if (result.cancelled) {
        view.progress.set(record.md5, { phase: 'cancelled' });
      } else {
        const phase = result.downloaded ? 'done' : 'done';
        view.progress.set(record.md5, { phase, received: result.bytes || 0, total: result.bytes || 0, percent: 100 });
        toast(result.reused ? 'That book is already in your library.' : `Added “${record.title}” to your library.`);
      }
    } catch (err) {
      view.progress.set(record.md5, { phase: 'error', message: err.message });
      toast(err.message);
    } finally {
      view.busy.delete(record.md5);
      paintAllProgress();
      // The card's own state (saved / in library) changed, so the list is
      // refetched rather than patched by hand.
      refreshAfterChange(record.md5);
    }
  }

  async function saveReference(record) {
    if (view.busy.has(record.md5)) return;
    view.busy.add(record.md5);
    try {
      const result = await api().save(recordForDownload(record), { mode: 'reference' });
      if (!result || !result.ok) {
        toast((result && result.error) || 'That book could not be saved.');
        return;
      }
      toast('Saved for later.');
      refreshAfterChange(record.md5);
    } catch (err) {
      toast(err.message);
    } finally {
      view.busy.delete(record.md5);
    }
  }

  async function unsave(target, { deleteFile = false } = {}) {
    try {
      const result = await api().unsave(target, { deleteFile });
      if (!result || !result.ok) {
        toast((result && result.error) || 'That book could not be removed.');
        return;
      }
      toast(deleteFile ? 'Removed from the library.' : 'Removed from saved books.');
      const active = currentView();
      if (active === 'annas-saved') loadSaved();
      else if (active === 'annas-downloads') loadDownloads();
      else if (active === 'annas-book' && view.detail) openDetail(view.detail.md5, { force: true });
    } catch (err) {
      toast(err.message);
    }
  }

  /** After a save or download, bring the surface back in step with the store. */
  function refreshAfterChange(md5) {
    const active = currentView();
    if (active === 'annas') {
      // Patch the visible card in place instead of re-running the search: a
      // re-run would spend another request on the mirror for no new information.
      if (view.data && view.data.results) {
        for (const record of view.data.results) {
          if (record.md5 !== md5) continue;
          record.saved = true;
          record.inLibrary = record.inLibrary || !record.savedKind;
        }
      }
      paint();
    } else if (active === 'annas-saved') {
      loadSaved();
    } else if (active === 'annas-downloads') {
      loadDownloads();
    } else if (active === 'annas-book' && view.detail && view.detail.md5 === md5) {
      openDetail(md5, { force: true });
    }
  }

  async function openExternal(url) {
    try {
      const result = await api().openExternal(url);
      if (!result || !result.ok) toast((result && result.error) || 'That link cannot be opened.');
    } catch (err) {
      toast(err.message);
    }
  }

  // ------------------------------------------------------------ search cards --

  function metaLine(record) {
    const line = el('div', 'an-card__meta');
    if (record.format) line.appendChild(el('span', 'an-badge an-badge--format', record.format.toUpperCase()));
    if (record.sizeLabel) line.appendChild(el('span', 'an-card__meta-item', record.sizeLabel));
    else if (record.sizeBytes) line.appendChild(el('span', 'an-card__meta-item', formatBytes(record.sizeBytes)));
    if (record.year) line.appendChild(el('span', 'an-card__meta-item', String(record.year)));
    if (record.language) line.appendChild(el('span', 'an-card__meta-item', String(record.language).toUpperCase()));
    const downloads = downloadsLabel(record.downloads);
    if (downloads) line.appendChild(el('span', 'an-card__meta-item', `${downloads} downloads`));
    return line;
  }

  function recordCard(record) {
    const card = el('article', 'an-card');
    card.dataset.md5 = record.md5;

    const open = () => openDetail(record.md5, { record });

    const coverButton = el('button', 'an-card__coverbtn');
    coverButton.type = 'button';
    coverButton.title = record.title ? `Details for ${record.title}` : 'Details';
    coverButton.appendChild(coverSlot(record));
    coverButton.addEventListener('click', open);
    card.appendChild(coverButton);

    const body = el('div', 'an-card__body');

    const title = el('button', 'an-card__title', record.title || 'Untitled record');
    title.type = 'button';
    title.addEventListener('click', open);
    body.appendChild(title);

    if (record.author) body.appendChild(el('div', 'an-card__author', record.author));
    body.appendChild(metaLine(record));

    const status = statusOf(record);
    const top = el('div', 'an-card__status');
    top.appendChild(el('span', status.className, status.label));
    body.appendChild(top);

    const actions = el('div', 'an-card__actions');
    actions.appendChild(button('Details', { onClick: open }));

    if (record.availability === 'readable') {
      actions.appendChild(button(record.inLibrary ? 'Add to library' : 'Download', {
        className: 'btn btn--primary btn--sm',
        iconName: 'download',
        onClick: () => startDownload(record)
      }));
    } else if (record.format) {
      actions.appendChild(button('Download', {
        className: 'btn btn--ghost btn--sm',
        iconName: 'download',
        title: 'Flipbook cannot open this format, but the file can still be saved',
        onClick: () => startDownload(record)
      }));
    }

    if (!record.saved) {
      actions.appendChild(button('Save', { iconName: 'bookmark', onClick: () => saveReference(record) }));
    }
    body.appendChild(actions);

    if (view.progress.has(record.md5)) body.appendChild(progressRow(record.md5));
    card.appendChild(body);
    return card;
  }

  // ------------------------------------------------------------ search panel --

  function selectControl(options, value, onChange) {
    const select = el('select', 'research-select');
    for (const [id, label] of options) {
      const option = el('option', null, label);
      option.value = id;
      if (id === value) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => onChange(select.value));
    return select;
  }

  function filterBar() {
    const bar = el('div', 'research-filters an-filters');

    const field = (label, control) => {
      const wrap = el('label', 'research-field');
      wrap.appendChild(el('span', 'research-field__label', label));
      wrap.appendChild(control);
      return wrap;
    };

    bar.appendChild(field('Format', selectControl([
      ['', 'Any format'], ['pdf', 'PDF'], ['epub', 'EPUB'], ['mobi', 'MOBI'],
      ['azw3', 'AZW3'], ['djvu', 'DJVU'], ['fb2', 'FB2'], ['cbz', 'CBZ'], ['txt', 'TXT']
    ], view.filters.format, (value) => {
      view.filters.format = value;
      runSearch({ page: 1 });
    })));

    bar.appendChild(field('Sort', selectControl([
      ['relevance', 'Relevance'], ['downloads', 'Most downloaded'], ['year', 'Newest'],
      ['title', 'Title'], ['author', 'Author'], ['size', 'Largest file']
    ], view.sort, (value) => {
      view.sort = value;
      runSearch({ page: 1 });
    })));

    const yearWrap = el('label', 'research-field research-field--years');
    yearWrap.appendChild(el('span', 'research-field__label', 'Year'));
    const from = el('input', 'research-input research-input--year');
    from.type = 'number';
    from.min = '1000';
    from.max = String(new Date().getFullYear() + 1);
    from.placeholder = 'from';
    from.value = view.filters.yearFrom || '';
    from.addEventListener('change', () => {
      view.filters.yearFrom = from.value;
      runSearch({ page: 1 });
    });
    const to = el('input', 'research-input research-input--year');
    to.type = 'number';
    to.min = '1000';
    to.max = String(new Date().getFullYear() + 1);
    to.placeholder = 'to';
    to.value = view.filters.yearTo || '';
    to.addEventListener('change', () => {
      view.filters.yearTo = to.value;
      runSearch({ page: 1 });
    });
    yearWrap.append(from, el('span', 'research-field__dash', '–'), to);
    bar.appendChild(yearWrap);

    const coverLab = el('label', 'an-check');
    const coverInput = el('input');
    coverInput.type = 'checkbox';
    coverInput.checked = !!view.filters.withCover;
    coverInput.addEventListener('change', () => {
      view.filters.withCover = coverInput.checked;
      runSearch({ page: 1 });
    });
    coverLab.append(coverInput, el('span', null, 'Has cover'));
    bar.appendChild(coverLab);

    bar.appendChild(button('Reset', {
      onClick: () => {
        view.filters = { format: '', language: '', yearFrom: '', yearTo: '', minDownloads: '', withCover: false, order: 'desc' };
        view.sort = 'relevance';
        runSearch({ page: 1 });
      }
    }));

    return bar;
  }

  function searchSurface(host) {
    const settings = view.settings || {};
    const subtitle = settings.mirrorHost
      ? `Records indexed by Anna’s Archive · mirror ${settings.mirrorHost} · downloads ${settings.downloadsEnabled === false ? 'off' : 'on'}`
      : 'Search the records indexed by Anna’s Archive.';

    host.appendChild(header({
      title: 'Anna’s Archive',
      subtitle,
      actions: [
        button('Saved', { iconName: 'bookmark', onClick: () => window.Annas.open('annas-saved') }),
        button('History', { iconName: 'history', onClick: () => window.Annas.open('annas-downloads') }),
        button('Settings', { iconName: 'gear', onClick: () => window.Annas.open('annas-settings') })
      ]
    }));

    if (view.key && view.key.configured === false) {
      const notice = el('div', 'an-notice');
      notice.appendChild(el('strong', null, 'No account secret key is saved. '));
      notice.appendChild(el('span', null,
        'Anna’s Archive answers anonymous requests with a bot challenge, so a key is required. It is kept in the macOS Keychain and never leaves the main process.'));
      notice.appendChild(button('Add your key', {
        className: 'btn btn--primary btn--sm',
        onClick: () => window.Annas.open('annas-settings')
      }));
      host.appendChild(notice);
    }

    const form = el('form', 'an-searchbar');
    const input = el('input', 'research-input research-input--hero');
    input.type = 'search';
    input.placeholder = 'Title, author, ISBN, or MD5';
    input.value = view.query;
    input.setAttribute('aria-label', 'Search Anna’s Archive');
    const submit = button('Search', { className: 'btn btn--primary', iconName: 'search' });
    submit.type = 'submit';
    form.append(input, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      view.query = input.value.trim();
      runSearch({ page: 1 });
    });
    host.appendChild(form);

    host.appendChild(filterBar());
    // Provenance is stated before any result exists, not after: where the
    // records come from is part of the surface, not a footnote to a hit list.
    host.appendChild(attribution());

    if (view.history && view.history.length) {
      const chips = el('div', 'research-chips');
      for (const item of view.history.slice(0, 8)) {
        const chip = el('button', 'research-chip');
        chip.type = 'button';
        chip.appendChild(el('span', null, item.query));
        chip.addEventListener('click', () => {
          view.query = item.query;
          runSearch({ page: 1 });
        });
        chips.appendChild(chip);
      }
      host.appendChild(chips);
    }

    if (view.loading && !view.data) {
      host.appendChild(skeletons());
      return;
    }
    if (view.error) {
      host.appendChild(errorState(view.error, () => runSearch({ page: view.page }), view.errorCode));
      return;
    }

    const data = view.data;
    if (!data || data.kind !== 'search') {
      host.appendChild(emptyState({
        title: 'Search Anna’s Archive',
        body: 'Results come from the mirror’s own search page. Open a record to read what the mirror says about the book before downloading anything.'
      }));
      return;
    }

    const meta = el('div', 'an-results__meta');
    const onPage = data.results ? data.results.length : 0;
    const returned = data.count == null ? onPage : data.count;
    const shown = data.filtered == null ? returned : data.filtered;
    const parts = [`${shown} of ${plural(returned, 'result')} on page ${data.page}`];
    if (data.total != null) parts.push(`${plural(data.total, 'match', 'matches')} at the mirror`);
    if (data.filtered != null && data.filtered !== returned) parts.push('filters applied to this page');
    meta.appendChild(el('span', null, `${parts.join(' · ')} for “${data.query}”`));
    if (data.cached) meta.appendChild(el('span', 'an-results__cached', 'cached'));
    host.appendChild(meta);

    if (!data.results || !data.results.length) {
      host.appendChild(emptyState({
        title: 'No records matched',
        body: data.count
          ? 'The mirror returned records, but none survived the filters on this page. Widen the year range or clear the format filter.'
          : 'The mirror returned nothing for that search. Try a shorter query, an author name, or an ISBN.'
      }));
      return;
    }

    const grid = el('div', 'an-grid');
    for (const record of data.results) grid.appendChild(recordCard(record));
    host.appendChild(grid);

    const pager = el('div', 'an-pager');
    const prev = button('Previous', { onClick: () => runSearch({ page: Math.max(1, data.page - 1) }) });
    const next = button('Next', { onClick: () => runSearch({ page: data.page + 1 }) });
    prev.disabled = data.page <= 1;
    next.disabled = !data.hasMore;
    pager.append(prev, el('span', 'an-pager__label', `Page ${data.page}`), next);
    host.appendChild(pager);

    void loadCovers(data.results);
  }

  function skeletons() {
    const grid = el('div', 'an-grid');
    for (let i = 0; i < 8; i += 1) {
      const card = el('div', 'an-card an-card--skeleton');
      card.appendChild(el('div', 'an-cover an-skeleton'));
      const body = el('div', 'an-card__body');
      body.appendChild(el('div', 'an-skeleton an-skeleton--line'));
      body.appendChild(el('div', 'an-skeleton an-skeleton--line an-skeleton--short'));
      card.appendChild(body);
      grid.appendChild(card);
    }
    return grid;
  }

  // --------------------------------------------------- download selection --

  /** The selection that applies to a record, or an empty one. */
  function choiceFor(md5) {
    if (!view.detail || view.detail.md5 !== md5) return {};
    return view.detailChoice || {};
  }

  /**
   * The server and collection pickers.
   *
   * `account_fast_download_info` is where the mirror names the servers
   * (`domain_index`) and collections (`path_index`) this account may use. When
   * it named more than one of either, the record page offers the choice; when
   * it named none, nothing is drawn rather than an empty control.
   */
  function choiceControls(record) {
    const info = (record && record.fastDownload) || null;
    if (!info) return null;
    const servers = Array.isArray(info.servers) ? info.servers : [];
    const paths = Array.isArray(info.paths) ? info.paths : [];
    if (servers.length < 2 && paths.length < 2) return null;

    const wrap = el('div', 'an-detail__choice');

    const makeSelect = (label, options, key, valueKey, defaultLabel) => {
      const row = el('div', 'an-detail__choicerow');
      row.appendChild(el('label', 'an-detail__label', label));
      const select = el('select', 'an-detail__select');
      select.id = `annas-choice-${key}`;
      const none = el('option', null, defaultLabel);
      none.value = '';
      select.appendChild(none);
      for (const option of options) {
        const item = el('option', null, option.label || `${defaultLabel} ${option[valueKey]}`);
        item.value = String(option[valueKey]);
        select.appendChild(item);
      }
      const current = view.detailChoice ? view.detailChoice[key] : null;
      select.value = current == null ? '' : String(current);
      select.addEventListener('change', () => {
        const raw = select.value;
        view.detailChoice = {
          ...(view.detailChoice || { pathIndex: null, domainIndex: null }),
          [key]: raw === '' ? null : Number(raw)
        };
      });
      row.appendChild(select);
      return row;
    };

    if (servers.length > 1) wrap.appendChild(makeSelect('Server', servers, 'domainIndex', 'domainIndex', 'Mirror default'));
    if (paths.length > 1) wrap.appendChild(makeSelect('Collection', paths, 'pathIndex', 'pathIndex', 'Mirror default'));
    return wrap;
  }

  // ------------------------------------------------------------ detail panel --

  function detailRow(label, value, { mono = false, link = null } = {}) {
    if (value == null || value === '') return null;
    const row = el('div', 'an-detail__row');
    row.appendChild(el('div', 'an-detail__label', label));
    const cell = el('div', mono ? 'an-detail__value an-detail__value--mono' : 'an-detail__value');
    if (link) {
      const a = el('button', 'an-link', link.label);
      a.type = 'button';
      a.addEventListener('click', link.onClick);
      cell.appendChild(a);
    } else {
      cell.textContent = String(value);
    }
    row.appendChild(cell);
    return row;
  }

  function detailSurface(host) {
    const record = view.detail;
    const back = button('Back', { iconName: 'chevron-left', onClick: () => window.Annas.back() });
    host.appendChild(header({ title: record && record.title ? record.title : 'Record', actions: [back] }));

    if (view.loading && !record) {
      const wrap = el('div', 'an-detail');
      wrap.appendChild(el('div', 'an-cover an-cover--detail an-skeleton'));
      wrap.appendChild(el('div', 'an-detail__fields an-skeleton'));
      host.appendChild(wrap);
      return;
    }
    if (view.error) {
      host.appendChild(errorState(view.error, () => openDetail(view.detailMd5, { force: true }), view.errorCode));
      return;
    }
    if (!record) {
      host.appendChild(emptyState({ title: 'No record selected', body: 'Open a search result to see what the mirror says about it.' }));
      return;
    }

    const wrap = el('div', 'an-detail');
    wrap.appendChild(coverSlot({ md5: record.md5, coverUrl: record.coverUrl, format: record.format }, 'an-cover an-cover--detail'));

    const fields = el('div', 'an-detail__fields');
    fields.appendChild(el('h2', 'an-detail__title', record.title || 'Untitled record'));
    if (record.authors && record.authors.length) {
      fields.appendChild(el('p', 'an-detail__authors', record.authors.join(', ')));
    } else if (record.author) {
      fields.appendChild(el('p', 'an-detail__authors', record.author));
    }

    const rows = [
      detailRow('Publisher', record.publisher),
      detailRow('Year', record.year),
      detailRow('ISBN', record.isbn, { mono: true }),
      detailRow('Language', record.language),
      detailRow('Pages', record.pages),
      detailRow('Format', (record.formats && record.formats.length ? record.formats.join(', ') : record.format || '').toUpperCase() || null),
      detailRow('File size', record.sizeLabel || (record.sizeBytes ? formatBytes(record.sizeBytes) : null)),
      detailRow('MD5', record.md5, { mono: true }),
      detailRow('Mirror', record.mirror),
      detailRow('Record page', null, { link: { label: 'Open on the mirror', onClick: () => openExternal(record.sourceUrl) } })
    ].filter(Boolean);
    for (const row of rows) fields.appendChild(row);

    if (record.description) {
      const desc = el('div', 'an-detail__description');
      desc.appendChild(el('h3', 'an-detail__subhead', 'About this record'));
      desc.appendChild(el('p', null, record.description));
      fields.appendChild(desc);
    }
    if (record.parsed === false) {
      fields.appendChild(el('p', 'an-hint',
        'The mirror did not return a detail page this app could read. Everything above comes from the search result and any saved metadata.'));
    }

    const choice = choiceControls(record);
    if (choice) fields.appendChild(choice);
    if (record.fastDownload && record.fastDownload.available === false && record.fastDownload.message) {
      fields.appendChild(el('p', 'an-hint', record.fastDownload.message));
    }

    const actions = el('div', 'an-detail__actions');
    actions.appendChild(button('Download to library', {
      className: 'btn btn--primary',
      iconName: 'download',
      title: 'Saves the file under your library folder and adds it as a book',
      onClick: () => startDownload(record)
    }));
    actions.appendChild(button(record.saved ? 'Saved' : 'Save reference', {
      iconName: 'bookmark',
      onClick: () => (record.saved ? unsave(record.bookId || record.md5, { deleteFile: false }) : saveReference(record))
    }));
    if (record.bookId) {
      actions.appendChild(button('Open in library', {
        iconName: 'books',
        onClick: () => openBook(record.bookId)
      }));
    }
    fields.appendChild(actions);

    if (view.progress.has(record.md5)) fields.appendChild(progressRow(record.md5));

    const last = record.latestDownload;
    if (last) {
      const log = el('div', 'an-detail__log');
      log.appendChild(el('h3', 'an-detail__subhead', 'Last attempt'));
      const bits = [last.state];
      if (last.bytes) bits.push(formatBytes(last.bytes));
      if (last.finishedAt) bits.push(formatDate(last.finishedAt));
      log.appendChild(el('p', null, bits.join(' · ')));
      if (last.error) log.appendChild(el('p', 'an-error__body', last.error));
      fields.appendChild(log);
    }

    wrap.appendChild(fields);
    host.appendChild(wrap);

    if (record.coverUrl && !view.covers.has(record.md5) && !record.coverData) void loadCovers([record]);
  }

  // ------------------------------------------------------------ saved surface --

  function savedCard(entry) {
    const card = el('article', 'an-saved');
    card.dataset.md5 = entry.md5;
    card.appendChild(coverSlot({ md5: entry.md5, coverUrl: entry.coverUrl, format: entry.format }, 'an-cover an-cover--saved'));

    const body = el('div', 'an-saved__body');
    const title = el('button', 'an-card__title', entry.title || 'Untitled record');
    title.type = 'button';
    title.addEventListener('click', () => openDetail(entry.md5, { record: entry }));
    body.appendChild(title);
    if (entry.author) body.appendChild(el('div', 'an-card__author', entry.author));

    const line = el('div', 'an-card__meta');
    if (entry.format) line.appendChild(el('span', 'an-badge an-badge--format', String(entry.format).toUpperCase()));
    if (entry.year) line.appendChild(el('span', 'an-card__meta-item', String(entry.year)));
    line.appendChild(el('span', entry.book ? 'an-badge an-badge--library' : 'an-badge an-badge--saved',
      entry.book ? 'In library' : 'Reference only'));
    if (entry.createdAt) line.appendChild(el('span', 'an-card__meta-item', formatDate(entry.createdAt)));
    body.appendChild(line);

    const actions = el('div', 'an-card__actions');
    if (entry.book) {
      actions.appendChild(button('Open', { iconName: 'books', onClick: () => openBook(entry.book.id) }));
    } else {
      actions.appendChild(button('Download', {
        className: 'btn btn--primary btn--sm',
        iconName: 'download',
        onClick: () => startDownload(entry)
      }));
    }
    actions.appendChild(button('Remove', {
      onClick: () => {
        if (currentView() === 'annas-saved') loadSaved();
        unsave(entry.book ? entry.book.id : entry.md5, { deleteFile: false });
      }
    }));
    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function savedSurface(host) {
    host.appendChild(header({
      title: 'Saved books',
      subtitle: 'Everything you kept from Anna’s Archive. A reference-only save is a want-list entry: it gets no library row until a file is downloaded.',
      actions: [
        button('Search', { iconName: 'search', onClick: () => window.Annas.open('annas') }),
        button('Settings', { iconName: 'gear', onClick: () => window.Annas.open('annas-settings') })
      ]
    }));

    if (view.loading && !view.saved.records.length) {
      host.appendChild(skeletons());
      return;
    }
    if (view.error) {
      host.appendChild(errorState(view.error, () => loadSaved(), view.errorCode));
      return;
    }

    const tabs = el('div', 'research-chips');
    const counts = view.saved.counts || {};
    for (const [id, label, count] of [
      ['', 'All', counts.all],
      ['download', 'In library', counts.downloads],
      ['reference', 'References', counts.references]
    ]) {
      const chip = el('button', `research-chip${(view.saved.kind || '') === id ? ' is-active' : ''}`);
      chip.type = 'button';
      chip.appendChild(el('span', null, label));
      if (count != null) chip.appendChild(el('span', 'research-chip__count', String(count)));
      chip.addEventListener('click', () => {
        view.saved.kind = id || null;
        loadSaved();
      });
      tabs.appendChild(chip);
    }
    host.appendChild(tabs);

    if (!view.saved.records.length) {
      host.appendChild(emptyState({
        title: view.saved.kind ? 'Nothing in this list' : 'Nothing saved yet',
        body: view.saved.kind
          ? 'Try the All tab, or save a record from a search result.'
          : 'Save a search result to keep it here, or download one to add it to your library.',
        action: button('Search Anna’s Archive', {
          className: 'btn btn--primary btn--sm',
          onClick: () => window.Annas.open('annas')
        })
      }));
      return;
    }

    const grid = el('div', 'an-saved-grid');
    for (const entry of view.saved.records) grid.appendChild(savedCard(entry));
    host.appendChild(grid);
    void loadCovers(view.saved.records);
  }

  // -------------------------------------------------------- downloads surface --

  function downloadRow(item) {
    const row = el('div', 'research-hrow an-dlrow');
    const main = el('div', 'research-hrow__main');
    const title = el('button', 'research-hrow__title', item.title || item.md5);
    title.type = 'button';
    title.addEventListener('click', () => openDetail(item.md5));
    main.appendChild(title);

    const bits = [];
    if (item.format) bits.push(String(item.format).toUpperCase());
    if (item.bytes) bits.push(formatBytes(item.bytes));
    if (item.mirror) bits.push(item.mirror);
    bits.push(item.state);
    if (item.finishedAt) bits.push(formatDate(item.finishedAt));
    main.appendChild(el('div', 'research-hrow__meta', bits.join(' · ')));
    if (item.error) main.appendChild(el('div', 'an-error__body', item.error));
    row.appendChild(main);

    const actions = el('div', 'an-dlrow__actions');
    if (item.bookId) {
      actions.appendChild(button('Open', { iconName: 'books', onClick: () => openBook(item.bookId) }));
    }
    if (item.state === 'failed' || item.state === 'cancelled') {
      actions.appendChild(button('Retry', {
        iconName: 'refresh',
        onClick: () => startDownload({ md5: item.md5, title: item.title, format: item.format })
      }));
    }
    if (item.exists) {
      actions.appendChild(button('Remove file', {
        onClick: () => {
          if (currentView() === 'annas-downloads') loadDownloads();
          unsave(item.bookId || item.md5, { deleteFile: true });
        }
      }));
    }
    row.appendChild(actions);

    if (view.progress.has(item.md5)) row.appendChild(progressRow(item.md5));
    return row;
  }

  function downloadsSurface(host) {
    host.appendChild(header({
      title: 'Acquisition history',
      subtitle: 'Every file Flipbook asked the mirror for, whether it finished, and where it went.',
      actions: [
        button('Open folder', { iconName: 'folder', onClick: () => revealLibrary() }),
        button('Search', { iconName: 'search', onClick: () => window.Annas.open('annas') })
      ]
    }));

    if (view.loading && !view.downloads.items.length) {
      host.appendChild(skeletons());
      return;
    }
    if (view.error) {
      host.appendChild(errorState(view.error, () => loadDownloads(), view.errorCode));
      return;
    }

    const active = [...view.progress.entries()].filter(([, state]) => !['done', 'error', 'cancelled'].includes(state.phase));
    if (active.length) {
      const section = el('div', 'research-section');
      section.appendChild(el('h2', 'research-section__title', 'In progress'));
      for (const [md5, state] of active) {
        const wrap = el('div', 'research-hrow an-dlrow');
        const main = el('div', 'research-hrow__main');
        main.appendChild(el('div', 'research-hrow__title', state.title || md5));
        main.appendChild(progressRow(md5));
        wrap.appendChild(main);
        section.appendChild(wrap);
      }
      host.appendChild(section);
    }

    if (!view.downloads.items.length) {
      host.appendChild(emptyState({
        title: 'No downloads yet',
        body: 'Anything you download from a search result or a saved book is recorded here with its size, its state and the mirror it came from.'
      }));
      return;
    }

    const list = el('div', 'research-history');
    for (const item of view.downloads.items) list.appendChild(downloadRow(item));
    host.appendChild(list);
    host.appendChild(el('p', 'research-attribution', `${plural(view.downloads.total, 'download')} recorded.`));
  }

  async function revealLibrary() {
    try {
      const result = await api().revealLibrary();
      if (!result || !result.ok) toast((result && result.error) || 'The folder could not be opened.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function openBook(bookId) {
    if (!bookId) return;
    try {
      const book = await window.flipbook.openBook(bookId);
      if (book && window.Library && window.Library.openBook) window.Library.openBook(book);
      else toast('That book is no longer in the library.');
    } catch (err) {
      toast(err.message);
    }
  }

  // --------------------------------------------------------- settings surface --

  function settingRow(label, control) {
    const row = el('div', 'an-settingrow');
    row.appendChild(el('div', 'an-settingrow__label', label));
    row.appendChild(control);
    return row;
  }

  function settingsSurface(host) {
    host.appendChild(header({
      title: 'Anna’s Archive settings',
      subtitle: 'Your account secret key lives in the macOS Keychain. Flipbook never writes it to its database, never logs it, and never sends it to this page.',
      actions: [button('Back to search', { iconName: 'search', onClick: () => window.Annas.open('annas') })]
    }));

    const key = view.key || {};
    const settings = view.settings || {};

    // ---- key ----
    const keySection = el('div', 'research-section');
    keySection.appendChild(el('h2', 'research-section__title', 'Account secret key'));

    const status = el('div', 'an-statusline');
    status.appendChild(el('span', key.configured ? 'an-badge an-badge--readable' : 'an-badge an-badge--limited',
      key.configured ? 'Saved' : 'Not saved'));
    if (key.configured) {
      status.appendChild(el('span', 'an-statusline__item', `stored in ${key.storage || 'the Keychain'}`));
      if (key.hint) status.appendChild(el('span', 'an-statusline__item', `key ${key.hint}`));
    }
    keySection.appendChild(status);
    if (key.warning) keySection.appendChild(el('p', 'an-hint', key.warning));

    const form = el('form', 'an-keyform');
    const input = el('input', 'research-input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = key.configured ? 'Replace with a new key' : 'Paste your account secret key';
    input.setAttribute('aria-label', 'Anna’s Archive account secret key');
    form.appendChild(input);

    const verifyToggle = el('label', 'an-check');
    const verifyBox = el('input');
    verifyBox.type = 'checkbox';
    verifyBox.checked = true;
    verifyToggle.append(verifyBox, el('span', null, 'Check the key with the mirror before saving'));
    form.appendChild(verifyToggle);

    const saveBtn = button('Save key', { className: 'btn btn--primary btn--sm' });
    saveBtn.type = 'submit';
    form.appendChild(saveBtn);

    const clearInput = () => {
      input.value = '';
      input.setAttribute('value', '');
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        toast('Paste your account secret key first.');
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = verifyBox.checked ? 'Checking with the mirror…' : 'Saving…';
      try {
        // The value goes straight to the main process and is never kept here:
        // not in this module's state, not in the URL, not read back on failure.
        const result = await api().setKey(value, { verify: verifyBox.checked });
        clearInput();
        if (!result || !result.ok) {
          toast((result && result.message) || 'That key was not saved.');
        } else if (result.verified && result.verified.ok === false) {
          toast(result.message || 'Saved, but the mirror rejected this key.');
        } else {
          toast(result.verified && result.verified.ok ? 'Key saved and accepted by the mirror.' : 'Key saved.');
        }
        if (result && result.key) view.key = result.key;
        paint();
      } catch (err) {
        clearInput();
        toast(err.message);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save key';
      }
    });
    keySection.appendChild(form);

    const keyActions = el('div', 'an-detail__actions');
    keyActions.appendChild(button('Test saved key', {
      iconName: 'check',
      onClick: async () => {
        try {
          const result = await api().verifyKey();
          if (result && result.ok) toast('The mirror accepted your key.');
          else toast((result && result.message) || 'The mirror did not accept that key.');
          await loadSettings();
          paint();
        } catch (err) {
          toast(err.message);
        }
      }
    }));
    if (key.configured) {
      keyActions.appendChild(button('Remove key', {
        iconName: 'trash',
        onClick: async () => {
          const ok = await confirmDialog(
            'Remove the account key?',
            'Search and downloads stop working until you add it again. Nothing else in your library changes.',
            { confirm: 'Remove key', danger: true }
          );
          if (!ok) return;
          try {
            const result = await api().removeKey();
            view.key = (result && result.key) || { configured: false };
            toast(result && result.removed ? 'Key removed from the Keychain.' : 'No key was stored.');
            paint();
          } catch (err) {
            toast(err.message);
          }
        }
      }));
    }
    keySection.appendChild(keyActions);
    keySection.appendChild(el('p', 'an-hint',
      'The key is your own Anna’s Archive account secret. Flipbook sends it only to the mirror you selected, only from the main process, ' +
      'and only to authenticate the requests you make yourself. It is never written to the database, a log file or browser storage.'));
    host.appendChild(keySection);

    // ---- mirror ----
    const mirrorSection = el('div', 'research-section');
    mirrorSection.appendChild(el('h2', 'research-section__title', 'Mirror'));
    const mirrors = view.mirrors || [];
    if (mirrors.length) {
      mirrorSection.appendChild(settingRow('Mirror', selectControl(
        mirrors.map((m) => [m.tld, m.label]),
        settings.tld,
        async (value) => {
          try {
            const result = await api().settings({ tld: value });
            if (result && result.ok) {
              view.settings = result.settings;
              toast(`Mirror set to ${result.settings.mirrorHost}.`);
              paint();
            } else {
              toast((result && result.error) || 'That mirror could not be set.');
            }
          } catch (err) {
            toast(err.message);
          }
        }
      )));
      mirrorSection.appendChild(el('p', 'an-hint',
        'Your key is sent to whichever mirror you pick, so only the mirrors Flipbook ships with are offered. ' +
        'A retired Anna’s Archive domain can be re-registered by somebody else, which is why the list is fixed rather than free-form.'));
    } else {
      mirrorSection.appendChild(el('p', 'an-hint', 'The mirror list could not be read from the main process.'));
    }
    host.appendChild(mirrorSection);

    // ---- storage ----
    const storeSection = el('div', 'research-section');
    storeSection.appendChild(el('h2', 'research-section__title', 'Storage'));

    const dirRow = el('div', 'an-settingrow');
    dirRow.appendChild(el('div', 'an-settingrow__label', 'Library folder'));
    dirRow.appendChild(el('code', 'an-path', settings.libraryDir || ''));
    storeSection.appendChild(dirRow);

    const dirActions = el('div', 'an-detail__actions');
    dirActions.appendChild(button('Change…', {
      iconName: 'folder',
      onClick: async () => {
        try {
          const result = await api().chooseLibraryDir();
          if (result && result.ok && !result.canceled) {
            view.settings = result.settings;
            toast('Library folder changed.');
            paint();
          }
        } catch (err) {
          toast(err.message);
        }
      }
    }));
    dirActions.appendChild(button('Reveal in Finder', { onClick: () => revealLibrary() }));
    storeSection.appendChild(dirActions);
    storeSection.appendChild(el('p', 'an-hint',
      'Downloaded originals, cached cover previews and generated thumbnails all live under this folder, outside the app bundle, ' +
      'so a backup of it keeps the books and their associations together.'));

    storeSection.appendChild(settingRow('Results per page', selectControl(
      [['10', '10'], ['20', '20'], ['30', '30'], ['50', '50']],
      String(settings.pageSize || 20),
      async (value) => {
        try {
          const result = await api().settings({ pageSize: Number(value) });
          if (result && result.ok) {
            view.settings = result.settings;
            view.limit = result.settings.pageSize;
            paint();
          }
        } catch (err) {
          toast(err.message);
        }
      }
    )));

    const downloadsRow = el('div', 'an-settingrow');
    downloadsRow.appendChild(el('div', 'an-settingrow__label', 'Downloads'));
    const toggle = el('button', `switch${settings.downloadsEnabled === false ? '' : ' is-on'}`);
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', String(settings.downloadsEnabled !== false));
    toggle.addEventListener('click', async () => {
      const next = !(view.settings && view.settings.downloadsEnabled !== false);
      try {
        const result = await api().settings({ downloadsEnabled: next });
        if (result && result.ok) {
          view.settings = result.settings;
          paint();
        }
      } catch (err) {
        toast(err.message);
      }
    });
    downloadsRow.appendChild(toggle);
    storeSection.appendChild(downloadsRow);
    storeSection.appendChild(el('p', 'an-hint',
      'Switching downloads off leaves search and saving intact. Nothing already in your library is touched.'));

    const cacheRow = el('div', 'an-detail__actions');
    cacheRow.appendChild(button('Clear cached searches and covers', {
      onClick: async () => {
        try {
          const result = await api().clearCache();
          if (result && result.ok) {
            view.covers.clear();
            toast('Cache cleared.');
          } else {
            toast('The cache could not be cleared.');
          }
        } catch (err) {
          toast(err.message);
        }
      }
    }));
    if (view.history && view.history.length) {
      cacheRow.appendChild(button('Clear search history', {
        onClick: async () => {
          try {
            const result = await api().clearHistory();
            if (result && result.ok) {
              view.history = [];
              toast('Search history cleared.');
              paint();
            }
          } catch (err) {
            toast(err.message);
          }
        }
      }));
    }
    storeSection.appendChild(cacheRow);
    host.appendChild(storeSection);

    host.appendChild(el('p', 'an-hint',
      'Flipbook does not solve or work around CAPTCHAs, account limits or paywalls, and it only fetches what your own account is already ' +
      'entitled to fetch. Whether a particular file may be obtained is a legal question about that file, which this app cannot answer for you.'));
  }

  // ------------------------------------------------------------------ loading --

  async function runSearch({ page = 1 } = {}) {
    if (!view.query) {
      view.data = null;
      paint();
      return;
    }
    const seq = beginLoad();
    view.loading = true;
    view.error = null;
    view.errorCode = null;
    view.page = page;
    if (page === 1) view.data = null;
    paint();
    try {
      const result = await api().search({
        query: view.query,
        page,
        limit: view.limit,
        sort: view.sort,
        filters: view.filters
      });
      if (!isCurrent(seq)) return;
      if (!result || !result.ok) {
        view.error = (result && result.error) || 'The search failed.';
        view.errorCode = (result && result.code) || null;
        view.data = null;
      } else {
        view.data = { ...result, kind: 'search' };
        view.page = result.page || page;
        loadHistory();
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.error = err.message;
      view.data = null;
    } finally {
      if (isCurrent(seq)) {
        view.loading = false;
        paint();
      }
    }
  }

  async function openDetail(md5, { force = false, record = null } = {}) {
    if (!md5) return;
    view.detailMd5 = md5;
    view.detailChoice = { pathIndex: null, domainIndex: null };
    const seq = beginLoad();
    view.loading = true;
    view.error = null;
    view.errorCode = null;
    if (record) {
      // Paint what the search result already knows, then fill in the rest: an
      // empty panel that fills later is worse than a partial panel that fills.
      view.detail = {
        ...record,
        authors: record.authors || (record.author ? [record.author] : []),
        parsed: record.parsed !== false
      };
    }
    if (currentView() !== 'annas-book') window.Store.openResearch('annas-book', { id: md5 });
    paint();
    try {
      const result = await api().detail({ md5, force });
      if (!isCurrent(seq)) return;
      if (!result || !result.ok) {
        view.error = (result && result.error) || 'That record could not be loaded.';
        view.errorCode = (result && result.code) || null;
      } else {
        const merged = { ...view.detail, ...result };
        if (!result.coverData && view.detail && view.detail.coverData) merged.coverData = view.detail.coverData;
        view.detail = merged;
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.error = err.message;
    } finally {
      if (isCurrent(seq)) {
        view.loading = false;
        paint();
      }
    }
  }

  async function loadSaved() {
    const seq = beginLoad();
    view.loading = true;
    view.error = null;
    paint();
    try {
      const result = await api().saved({ kind: view.saved.kind, query: view.saved.query, limit: 200 });
      if (!isCurrent(seq)) return;
      if (!result || !result.ok) {
        view.error = (result && result.error) || 'Saved books could not be loaded.';
        view.errorCode = (result && result.code) || null;
      } else {
        view.saved = {
          records: result.records || [],
          counts: result.counts || null,
          kind: view.saved.kind,
          query: view.saved.query
        };
        paintBadges();
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.error = err.message;
    } finally {
      if (isCurrent(seq)) {
        view.loading = false;
        paint();
      }
    }
  }

  async function loadDownloads() {
    const seq = beginLoad();
    view.loading = true;
    view.error = null;
    paint();
    try {
      const result = await api().downloads({ limit: 100 });
      if (!isCurrent(seq)) return;
      if (!result || !result.ok) {
        view.error = (result && result.error) || 'The download history could not be loaded.';
        view.errorCode = (result && result.code) || null;
      } else {
        view.downloads = { items: result.items || [], total: result.total || 0 };
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      view.error = err.message;
    } finally {
      if (isCurrent(seq)) {
        view.loading = false;
        paint();
      }
    }
  }

  async function loadHistory() {
    try {
      const result = await api().history();
      if (result && result.ok) view.history = result.items || [];
    } catch (_) {
      /* history is a convenience, never a requirement */
    }
  }

  async function loadSettings() {
    try {
      const [statusResult, settingsResult] = await Promise.all([api().status(), api().settings()]);
      if (statusResult && statusResult.ok) {
        view.key = statusResult.key || { configured: false };
        view.mirrors = statusResult.mirrors || [];
      }
      if (settingsResult && settingsResult.ok) {
        view.settings = settingsResult.settings;
        if (settingsResult.settings && settingsResult.settings.pageSize) view.limit = settingsResult.settings.pageSize;
      }
    } catch (_) {
      /* the surfaces fall back to their defaults */
    }
  }

  async function loadOverview() {
    try {
      const result = await api().overview();
      if (result && result.ok) {
        view.settings = result.settings || view.settings;
        view.history = result.history || [];
        view.overview = result;
        if (result.key) view.key = result.key;
        if (result.mirrors) view.mirrors = result.mirrors;
        if (result.settings && result.settings.pageSize) view.limit = result.settings.pageSize;
        paintBadges();
      }
    } catch (_) {
      /* ignore: the search surface still works without the overview */
    }
  }

  /**
   * The sidebar badges for this section. They are painted here rather than in
   * app.js because the counts are the section's own, and only it knows when
   * they went stale.
   */
  function paintBadges() {
    const counts = window.Annas ? window.Annas.counts() : {};
    const saved = $('countAnnasSaved');
    const downloads = $('countAnnasDownloads');
    if (saved) saved.textContent = counts.saved ? String(counts.saved) : '';
    if (downloads) downloads.textContent = counts.downloads ? String(counts.downloads) : '';
  }

  // -------------------------------------------------------------------- paint --

  function paint() {
    if (!content) return;
    const subview = currentView();
    const host = document.createDocumentFragment();
    try {
      switch (subview) {
        case 'annas-saved':
          savedSurface(host);
          break;
        case 'annas-downloads':
          downloadsSurface(host);
          break;
        case 'annas-book':
          detailSurface(host);
          break;
        case 'annas-settings':
          settingsSurface(host);
          break;
        case 'annas':
        default:
          searchSurface(host);
          break;
      }
    } catch (err) {
      host.appendChild(errorState(err.message, () => paint()));
    }
    content.replaceChildren(host);
    content.classList.remove('is-entering');
    applyCovers();
    paintAllProgress();
  }

  function loadFor(subview) {
    switch (subview) {
      case 'annas-saved':
        return loadSaved();
      case 'annas-downloads':
        return loadDownloads();
      case 'annas-settings':
        return Promise.all([loadSettings(), loadHistory()]).then(() => paint());
      case 'annas-book':
        return view.detailMd5 ? openDetail(view.detailMd5, { force: true }) : loadOverview().then(() => paint());
      case 'annas':
      default:
        return loadOverview().then(() => {
          const id = window.Store.state.researchId;
          if (id && /^[a-f0-9]{32}$/i.test(String(id))) return openDetail(id);
          paint();
          return null;
        });
    }
  }

  // --------------------------------------------------------------- public API --

  const ANNAs_SURFACES = ['annas', 'annas-book', 'annas-saved', 'annas-downloads', 'annas-settings'];

  window.Annas = {
    paint,
    surfaces: ANNAs_SURFACES,
    /** Move within the section, then load the surface it names. */
    open: (sub, opts = {}) => {
      window.Store.openResearch(sub, opts);
      paint();
      return loadFor(sub);
    },
    /** Load and paint whatever surface the store already points at. */
    activate: (sub = null) => {
      const surface = typeof sub === 'string' && ANNAs_SURFACES.includes(sub) ? sub : currentView();
      paint();
      return loadFor(surface);
    },
    openDetail,
    back: () => {
      window.Store.openResearch('annas');
      paint();
      return loadFor('annas');
    },
    /** Counts for the sidebar, once the section has seen the store. */
    counts: () => {
      const counts = (view.overview && view.overview.savedCounts) || (view.saved && view.saved.counts) || {};
      return { saved: counts.all || 0, downloads: counts.downloads || 0 };
    },
    loadFor,
    state: view
  };

  // ---------------------------------------------------------------- startup --

  // The badges describe saved records and downloads, not the library, so they
  // are read once at startup rather than waiting for the section to be opened.
  setTimeout(() => { void loadOverview(); }, 1200);

  // ---------------------------------------------------------------- listeners --

  // Progress arrives per chunk, so it patches the rows on screen in place
  // instead of repainting a list under the reader's cursor.
  if (window.flipbook && window.flipbook.annas) {
    window.flipbook.annas.onProgress((payload) => {
      if (!payload || !payload.md5) return;
      const previous = view.progress.get(payload.md5) || {};
      view.progress.set(payload.md5, { ...previous, ...payload });
      paintAllProgress();
      if (payload.phase === 'done' || payload.phase === 'error' || payload.phase === 'cancelled') {
        if (currentView() === 'annas-downloads') loadDownloads();
      }
    });

    window.flipbook.annas.onChanged(() => {
      // A saved row or a library row changed, either here or in another surface.
      // Refresh the counters rather than repainting the world.
      void loadOverview();
      if (!view.settings) loadSettings();
    });
  }
})();
