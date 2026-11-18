/* ============================================================================
   Publications: the Quelle lookup surface.

   One place to resolve a DOI / arXiv id / ISBN / title / link / local PDF into
   bibliographic metadata, see which open sources answered, add it to the
   library, fetch an open-access PDF and export a citation.

   Everything shown here came back from the main process. This file never builds
   a metadata value, never guesses a missing field and never invents a source:
   a field the sources did not send is rendered as "not provided" or "not
   checked", which are different facts and are labelled as such.

   The token model: resolving returns a `token` naming a record the main process
   already holds. Follow-up actions pass that token, so the metadata this file
   displays can never be edited into something the database stores.
   ========================================================================== */
(() => {
  const { $, toast } = window.FB;
  const content = $('content');
  const api = () => (window.flipbook && window.flipbook.publications) || null;

  const HINT_OPTIONS = [
    ['any', 'Any publication'],
    ['article', 'Article or paper'],
    ['book', 'Book']
  ];

  const state = {
    status: null,          // runtime probe + settings
    statusError: null,
    loading: false,
    progress: null,        // { phase, message }
    error: null,           // { message, code }
    query: '',
    hint: 'any',
    record: null,
    token: null,
    queryInfo: null,
    availability: null,
    hits: null,
    searchQuery: '',
    citation: null,
    savedBookId: null,
    settingsOpen: false,
    seq: 0
  };

  let progressBound = false;

  // ------------------------------------------------------------- primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(label, { className = 'btn btn--ghost btn--sm', icon = null, onClick = null, title = null, disabled = false } = {}) {
    const btn = el('button', className);
    btn.type = 'button';
    if (title) btn.title = title;
    if (icon && window.Icons) {
      const holder = el('span', 'btn__icon');
      holder.appendChild(window.Icons.icon(icon, { size: 13 }));
      btn.appendChild(holder);
    }
    const text = el('span', null, label);
    btn.appendChild(text);
    if (onClick) btn.addEventListener('click', onClick);
    if (disabled) btn.disabled = true;
    return btn;
  }

  function fact(key, value, { mono = false, missing = null } = {}) {
    const wrap = el('div', 'pub-fact');
    wrap.appendChild(el('div', 'pub-fact__key', key));
    const val = el('div', 'pub-fact__val' + (mono ? ' pub-fact__val--mono' : ''));
    if (value) {
      val.textContent = value;
    } else {
      // The two absences are different and are never collapsed into one:
      // "not provided" is evidence, "not checked" is a gap.
      val.textContent = missing || 'Not provided by the sources';
      val.classList.add('pub-fact__val--missing');
    }
    wrap.appendChild(val);
    return wrap;
  }

  async function copyText(value, label) {
    const text = String(value == null ? '' : value);
    if (!text) {
      toast('Nothing to copy.');
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copied`);
      return true;
    } catch (err) {
      toast('Could not reach the clipboard.', { kind: 'error' });
      return false;
    }
  }

  function fieldState(record, field) {
    const map = (record && record.fieldStatus) || {};
    return map[field] || null;
  }

  function missingLabel(record, field) {
    return fieldState(record, field) === 'unchecked'
      ? 'Not checked for this record type'
      : 'Not provided by the sources';
  }

  const PHASE_LABELS = {
    start: 'Asking the open sources…',
    cache: 'Using a cached resolution',
    queued: 'Waiting for an earlier lookup to finish',
    search: 'Searching the open sources…',
    done: 'Resolved',
    stale: 'Showing a cached record: the sources could not be reached',
    'pdf-found': 'A copy is available',
    'pdf-missing': 'No open-access copy',
    'pdf-attached': 'PDF added to the library',
    setup: 'Preparing the Quelle runtime',
    venv: 'Creating an isolated environment',
    install: 'Installing Quelle',
    verify: 'Verifying the runtime',
    error: 'Something went wrong'
  };

  // ----------------------------------------------------------------- events --

  function subscribe() {
    if (progressBound || !api()) return;
    progressBound = true;
    api().onProgress((payload) => {
      if (!payload) return;
      state.progress = {
        phase: payload.phase || 'start',
        message: payload.message || PHASE_LABELS[payload.phase] || '',
        percent: payload.percent == null ? null : payload.percent
      };
      paintProgress();
    });
    api().onChanged(() => {
      // A book's publication metadata changed elsewhere (inspector action);
      // the lookup pane's own card does not depend on it, so nothing is redrawn
      // here on purpose.
    });
  }

  // ----------------------------------------------------------------- status --

  async function loadStatus({ force = false } = {}) {
    if (!api()) {
      state.statusError = 'The publication bridge is unavailable in this window.';
      return null;
    }
    try {
      const res = await api().status({ force });
      if (!res || res.ok !== true) {
        state.statusError = (res && res.error) || 'Could not read the Quelle runtime status.';
        state.status = null;
        return null;
      }
      state.status = res;
      state.statusError = null;
      return res;
    } catch (err) {
      state.statusError = err.message;
      state.status = null;
      return null;
    }
  }

  // --------------------------------------------------------------- resolving --

  function beginLoad() {
    state.seq += 1;
    return state.seq;
  }

  const isCurrent = (seq) => seq === state.seq;

  async function resolve(query, { force = false, downloadPdf = false } = {}) {
    const text = String(query || '').trim();
    if (!text) {
      state.error = { message: 'Enter a DOI, arXiv id, ISBN, title, link or PDF path.', code: 'empty' };
      paint();
      return;
    }
    if (!api()) {
      state.error = { message: 'The publication bridge is unavailable.', code: 'missing' };
      paint();
      return;
    }
    const seq = beginLoad();
    state.loading = true;
    state.error = null;
    state.query = text;
    state.progress = { phase: 'start', message: PHASE_LABELS.start };
    state.citation = null;
    paint();
    try {
      const res = await api().resolve({
        query: text,
        force,
        downloadPdf,
        kind: state.hint === 'any' ? null : state.hint
      });
      if (!isCurrent(seq)) return;
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The lookup failed.', code: (res && res.code) || 'error' };
        state.record = null;
        state.token = null;
        return;
      }
      state.record = res.record;
      state.token = res.token || null;
      state.queryInfo = res.query || null;
      state.availability = res.record ? describeLocal(res.record) : null;
      state.savedBookId = null;
      state.hits = null;
      if (res.stale) {
        state.progress = { phase: 'stale', message: PHASE_LABELS.stale };
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      state.error = { message: err.message, code: 'error' };
      state.record = null;
      state.token = null;
    } finally {
      if (isCurrent(seq)) {
        state.loading = false;
        paint();
      }
    }
  }

  /** The record's own account of a copy, without asking anything new. */
  function describeLocal(record) {
    if (!record) return null;
    if (record.localPdfPath) {
      return { state: 'available', available: true, message: 'Quelle downloaded an open-access PDF.', localPath: record.localPdfPath };
    }
    if (record.pdfUrl) {
      return { state: 'available', available: true, message: 'An open-access location was published by a source.', url: record.pdfUrl };
    }
    if (record.isOpenAccess === false) {
      return { state: 'unavailable', available: false, message: 'No open-access copy exists; Quelle does not fetch in-copyright copies.' };
    }
    if (record.isOpenAccess === true) {
      return { state: 'unavailable', available: false, message: 'Marked open access, but no source published a PDF location.' };
    }
    return { state: 'unchecked', available: false, message: 'This record carries no open-access information.' };
  }

  async function search(query) {
    const text = String(query || '').trim();
    if (!text) {
      state.error = { message: 'Enter a title to search for.', code: 'empty' };
      paint();
      return;
    }
    const seq = beginLoad();
    state.loading = true;
    state.error = null;
    state.searchQuery = text;
    state.progress = { phase: 'search', message: PHASE_LABELS.search };
    paint();
    try {
      const res = await api().search({ query: text, limit: 10, kind: state.hint === 'any' ? null : state.hint });
      if (!isCurrent(seq)) return;
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The search failed.', code: (res && res.code) || 'error' };
        state.hits = null;
        return;
      }
      state.hits = res.hits || [];
      if (!state.hits.length) {
        state.error = { message: 'No source returned a candidate for that title.', code: 'not-found' };
      }
    } catch (err) {
      if (!isCurrent(seq)) return;
      state.error = { message: err.message, code: 'error' };
      state.hits = null;
    } finally {
      if (isCurrent(seq)) {
        state.loading = false;
        paint();
      }
    }
  }

  async function findPdf() {
    if (!state.query) return;
    if (!api()) return;
    const seq = beginLoad();
    state.loading = true;
    state.error = null;
    state.progress = { phase: 'start', message: 'Looking for an open-access PDF…' };
    paint();
    try {
      const res = await api().findPdf({ query: state.query, kind: state.hint === 'any' ? null : state.hint });
      if (!isCurrent(seq)) return;
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The PDF lookup failed.', code: (res && res.code) || 'error' };
        return;
      }
      if (res.record) {
        state.record = res.record;
        state.token = res.token || state.token;
      }
      state.availability = res.availability || describeLocal(res.record);
      if (res.stale) state.progress = { phase: 'stale', message: PHASE_LABELS.stale };
    } catch (err) {
      if (!isCurrent(seq)) return;
      state.error = { message: err.message, code: 'error' };
    } finally {
      if (isCurrent(seq)) {
        state.loading = false;
        paint();
      }
    }
  }

  async function saveRecord({ downloadPdf = false } = {}) {
    if (!state.token) return;
    state.loading = true;
    state.error = null;
    paint();
    try {
      const res = await api().save({ token: state.token, downloadPdf });
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'Could not add that publication.', code: (res && res.code) || 'error' };
        return;
      }
      state.savedBookId = res.book ? res.book.id : null;
      if (res.alreadyInLibrary) toast('That publication is already in your library.');
      else toast('Added to your library.');
      if (res.book && window.Library) window.Library.refresh && window.Library.refresh();
      paint();
    } catch (err) {
      state.error = { message: err.message, code: 'error' };
    } finally {
      state.loading = false;
      paint();
    }
  }

  async function attachPdf() {
    if (!state.savedBookId || !state.token) return;
    state.loading = true;
    state.error = null;
    paint();
    try {
      const res = await api().attachPdf({ bookId: state.savedBookId, token: state.token });
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The PDF could not be added.', code: (res && res.code) || 'error' };
        return;
      }
      toast('PDF added to the library.');
    } catch (err) {
      state.error = { message: err.message, code: 'error' };
    } finally {
      state.loading = false;
      paint();
    }
  }

  async function showCitation(format) {
    if (!state.record && !state.savedBookId) return;
    state.loading = true;
    paint();
    try {
      const res = await api().citation({
        token: state.token,
        bookId: state.savedBookId,
        format
      });
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The citation could not be produced.', code: (res && res.code) || 'error' };
        return;
      }
      state.citation = {
        format: res.format,
        text: res.format === 'bibtex' ? String(res.payload) : JSON.stringify(res.payload, null, 2),
        source: res.source || null,
        key: res.key || null,
        error: res.error || null
      };
    } catch (err) {
      state.error = { message: err.message, code: 'error' };
    } finally {
      state.loading = false;
      paint();
    }
  }

  async function openInLibrary() {
    if (!state.savedBookId) return;
    try {
      const book = await window.flipbook.openBook(state.savedBookId);
      if (book && window.Library && window.Library.openBook) window.Library.openBook(book);
    } catch (err) {
      toast('Could not open that book: ' + err.message, { kind: 'error' });
    }
  }

  async function openSource(url) {
    if (!url) return;
    const res = await api().openExternal(url);
    if (!res || res.ok !== true) toast((res && res.error) || 'That link cannot be opened.', { kind: 'error' });
  }

  // ------------------------------------------------------------------ paint --

  function paintProgress() {
    const host = document.getElementById('pubProgress');
    if (!host) return;
    host.replaceChildren();
    const progress = state.progress;
    if (!progress || (!state.loading && progress.phase === 'done')) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    if (state.loading) host.appendChild(el('div', 'pub-progress__spinner'));
    const label = el('span', null, progress.message || PHASE_LABELS[progress.phase] || '');
    host.appendChild(label);
    if (progress.percent != null) host.appendChild(el('span', 'pub-fact__key', `${progress.percent}%`));
  }

  function statusChip() {
    const status = state.status;
    if (state.statusError) {
      return el('span', 'pub-status pub-status--error', 'Runtime unknown');
    }
    if (!status) return el('span', 'pub-status', 'Checking runtime…');
    if (!status.available) {
      const chip = el('span', 'pub-status pub-status--missing');
      chip.appendChild(el('span', 'pub-status__dot'));
      chip.appendChild(el('span', null, 'Quelle not found'));
      return chip;
    }
    const chip = el('span', 'pub-status pub-status--ready');
    chip.appendChild(el('span', 'pub-status__dot'));
    const source = status.runtime ? status.runtime.source : 'unknown';
    chip.appendChild(el('span', null, `Quelle ${status.runtime.version} · ${source}`));
    chip.title = status.runtime ? status.runtime.command : '';
    return chip;
  }

  function head() {
    const wrap = el('div', 'pub-head');
    const left = el('div');
    left.appendChild(el('h1', 'pub-head__title', 'Publication lookup'));
    left.appendChild(el(
      'p',
      'pub-head__subtitle',
      'Resolve a book or paper from open sources, add it to the library, keep an open-access copy and export a citation.'
    ));
    const actions = el('div', 'pub-head__actions');
    actions.appendChild(statusChip());
    if (state.status && !state.status.available) {
      actions.appendChild(button('Set up Quelle', {
        className: 'btn btn--primary btn--sm',
        icon: 'download',
        onClick: () => setupRuntime()
      }));
    }
    actions.appendChild(button('Refresh status', {
      icon: 'refresh',
      onClick: async () => {
        await loadStatus({ force: true });
        paint();
      }
    }));
    wrap.appendChild(left);
    wrap.appendChild(actions);
    return wrap;
  }

  async function setupRuntime() {
    state.loading = true;
    state.error = null;
    paint();
    try {
      const res = await api().setup();
      if (!res || res.ok !== true) {
        state.error = { message: (res && res.error) || 'The runtime could not be prepared.', code: (res && res.code) || 'error' };
      } else {
        state.status = res.status || state.status;
        toast(`Quelle ${res.version} is ready.`);
      }
    } catch (err) {
      state.error = { message: err.message, code: 'error' };
    } finally {
      state.loading = false;
      paint();
    }
  }

  function form() {
    const wrap = el('div', 'pub-form');

    const row = el('div', 'pub-form__row');
    const input = el('input', 'input pub-form__input');
    input.type = 'text';
    input.id = 'pubQuery';
    input.placeholder = 'DOI, arXiv id, ISBN, title, link, or a local PDF path';
    input.value = state.query || '';
    input.setAttribute('aria-label', 'Publication identifier or title');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        resolve(input.value);
      }
    });

    const kind = el('select', 'select');
    kind.setAttribute('aria-label', 'Publication kind');
    for (const [value, label] of HINT_OPTIONS) {
      const option = el('option', null, label);
      option.value = value;
      if (state.hint === value) option.selected = true;
      kind.appendChild(option);
    }
    kind.addEventListener('change', () => { state.hint = kind.value; });

    row.appendChild(input);
    row.appendChild(kind);
    row.appendChild(button('Resolve', {
      className: 'btn btn--primary btn--sm',
      icon: 'search',
      onClick: () => resolve(input.value)
    }));
    row.appendChild(button('Search titles', {
      icon: 'flask',
      onClick: () => search(input.value)
    }));

    const hint = el('div', 'pub-form__hint');
    hint.appendChild(document.createTextNode('Try '));
    for (const sample of ['10.1109/83.902291', '1706.03762', '9782070407132']) {
      const code = el('code', null, sample);
      const link = el('a', null);
      link.href = '#';
      link.appendChild(code);
      link.addEventListener('click', (event) => {
        event.preventDefault();
        input.value = sample;
        resolve(sample);
      });
      hint.appendChild(link);
      hint.appendChild(document.createTextNode(' · '));
    }
    hint.appendChild(document.createTextNode('or a title such as “Attention is all you need”.'));
    wrap.appendChild(row);
    wrap.appendChild(hint);
    return wrap;
  }

  function progressLine() {
    const line = el('div', 'pub-progress');
    line.id = 'pubProgress';
    line.hidden = true;
    return line;
  }

  function errorBlock() {
    if (!state.error) return null;
    const box = el('div', 'pub-error');
    box.setAttribute('role', 'alert');
    const icon = el('span');
    if (window.Icons) icon.appendChild(window.Icons.icon('info', { size: 14 }));
    const body = el('div');
    body.appendChild(el('div', null, state.error.message));
    if (state.error.code) body.appendChild(el('span', 'pub-error__code', state.error.code));
    box.appendChild(icon);
    box.appendChild(body);
    return box;
  }

  function recordCard(record, token) {
    const card = el('div', 'pub-record');
    card.setAttribute('aria-label', 'Resolved publication');

    const top = el('div', 'pub-record__head');
    const identity = el('div');
    identity.appendChild(el('h2', 'pub-record__title', record.title));
    if (record.authorLine) {
      identity.appendChild(el('p', 'pub-record__authors', record.authorLine));
    } else {
      const p = el('p', 'pub-record__authors pub-fact__val--missing', missingLabel(record, 'authors'));
      identity.appendChild(p);
    }
    top.appendChild(identity);

    const keyline = el('div', 'pub-keyline');
    if (record.citekey) keyline.appendChild(el('span', 'pub-citekey', record.citekey));
    if (record.kind) keyline.appendChild(el('span', 'pub-chain', record.kind));
    if (record.stale) keyline.appendChild(el('span', 'pub-chain', 'cached'));
    top.appendChild(keyline);
    card.appendChild(top);

    const facts = el('div', 'pub-record__facts');
    facts.appendChild(fact('Year', record.year ? String(record.year) : null, { missing: missingLabel(record, 'year') }));
    facts.appendChild(fact('Venue', record.venue, { missing: missingLabel(record, 'venue') }));
    facts.appendChild(fact('Publisher', record.publisher, { missing: missingLabel(record, 'publisher') }));
    facts.appendChild(fact('DOI', record.doi, { mono: true, missing: missingLabel(record, 'doi') }));
    const isbn = record.isbn13 || record.isbn10;
    facts.appendChild(fact('ISBN', isbn, { mono: true, missing: missingLabel(record, 'isbn_13') }));
    facts.appendChild(fact('arXiv', record.arxivId, { mono: true, missing: missingLabel(record, 'arxiv_id') }));
    const volume = [record.journalVolume, record.journalIssue, record.pageRange].filter(Boolean).join(' · ');
    if (volume) facts.appendChild(fact('Volume / pages', volume));
    if (record.citationCount != null) facts.appendChild(fact('Cited by', record.citationCount.toLocaleString()));
    if (record.isOpenAccess != null) facts.appendChild(fact('Open access', record.isOpenAccess ? 'Yes' : 'No'));
    if (record.pageCount) facts.appendChild(fact('Pages', String(record.pageCount)));
    card.appendChild(facts);

    if (record.abstract) {
      const wrap = el('div');
      const p = el('p', 'pub-abstract pub-abstract--clamped', record.abstract);
      p.id = 'pubAbstract';
      const toggle = button('Show full abstract', {
        icon: null,
        onClick: () => {
          const clamped = p.classList.toggle('pub-abstract--clamped');
          toggle.querySelector('span').textContent = clamped ? 'Show full abstract' : 'Show less';
        }
      });
      wrap.appendChild(p);
      wrap.appendChild(toggle);
      card.appendChild(wrap);
    } else {
      card.appendChild(el('p', 'pub-sources__note', `Abstract — ${missingLabel(record, 'abstract')}.`));
    }

    const sources = el('div', 'pub-sources');
    const list = el('div', 'pub-sources__list');
    for (const source of record.chain || []) list.appendChild(el('span', 'pub-chain', source));
    if (!list.childNodes.length) list.appendChild(el('span', 'pub-chain', 'no source reported'));
    sources.appendChild(list);
    if (record.provenance && record.provenance.note) {
      sources.appendChild(el('div', 'pub-sources__note', record.provenance.note));
    }
    card.appendChild(sources);

    const availability = state.availability || describeLocal(record);
    if (availability) {
      const note = el('div', 'pub-warn');
      note.appendChild(el('span', null, availability.message));
      card.appendChild(note);
    }

    const actions = el('div', 'pub-actions');
    const canAdd = Boolean(availability && availability.available);
    if (state.savedBookId) {
      actions.appendChild(button('Open in library', { className: 'btn btn--primary btn--sm', icon: 'books', onClick: openInLibrary }));
      // The book exists but has no copy of its own yet: adopting the file the
      // discovery step already downloaded is a local move, not a new request.
      if (availability && availability.localPath) {
        actions.appendChild(button('Add PDF to Flipbook', { icon: 'download', onClick: attachPdf }));
      }
    } else if (canAdd) {
      actions.appendChild(button('Add to Library', {
        className: 'btn btn--primary btn--sm',
        icon: 'plus',
        onClick: () => saveRecord()
      }));
      if (availability.localPath) {
        actions.appendChild(button('Add with PDF', { icon: 'download', onClick: () => saveRecord({ downloadPdf: true }) }));
      }
    }
    if (!availability || !availability.available) {
      actions.appendChild(button('Find open-access PDF', { icon: 'link', onClick: findPdf }));
    }
    actions.appendChild(button('Copy citation', { icon: 'copy', onClick: () => showCitation('bibtex') }));
    actions.appendChild(button('Export CSL-JSON', { icon: 'copy', onClick: () => showCitation('csl-json') }));
    if (record.doi) actions.appendChild(button('Copy DOI', { icon: 'copy', onClick: () => copyText(record.doi, 'DOI') }));
    if (isbn) actions.appendChild(button('Copy ISBN', { icon: 'copy', onClick: () => copyText(isbn, 'ISBN') }));
    if (record.sourceUrl || record.pdfUrl) {
      actions.appendChild(button('Open source', { icon: 'link', onClick: () => openSource(record.sourceUrl || record.pdfUrl) }));
    }
    card.appendChild(actions);

    if (record.localPdfPath) {
      card.appendChild(el('div', 'pub-sources__note', `Downloaded to ${record.localPdfPath}`));
    }
    void token;
    return card;
  }

  function hitsList() {
    if (!state.hits) return null;
    const wrap = el('div');
    wrap.appendChild(el('div', 'pub-head__subtitle', `${state.hits.length} candidate${state.hits.length === 1 ? '' : 's'} for “${state.searchQuery}”`));
    const list = el('div', 'pub-hits');
    list.style.marginTop = 'var(--space-3)';
    for (const hit of state.hits) {
      const row = el('div', 'pub-hit');
      const main = el('div', 'pub-hit__main');
      main.appendChild(el('div', 'pub-hit__title', hit.title));
      const meta = [hit.authorLine, hit.year ? String(hit.year) : null, hit.type, (hit.sources || []).join(', ')]
        .filter(Boolean)
        .join(' · ');
      main.appendChild(el('div', 'pub-hit__meta', meta || 'No further metadata'));
      if (hit.id) main.appendChild(el('div', 'pub-hit__meta', hit.id));
      row.appendChild(main);
      const actions = el('div', 'pub-hit__actions');
      actions.appendChild(button('Resolve', {
        icon: 'search',
        onClick: () => {
          const identifier = (hit.ids && (hit.ids.doi || hit.ids.isbn_13 || hit.ids.arxiv_id)) || hit.id || hit.title;
          resolve(String(identifier).replace(/^(doi|isbn|arxiv):/i, ''));
        }
      }));
      row.appendChild(actions);
      list.appendChild(row);
    }
    wrap.appendChild(list);
    return wrap;
  }

  function citationBlock() {
    if (!state.citation) return null;
    const wrap = el('div', 'pub-citation');
    const label = el('div', 'pub-fact__key', state.citation.format === 'bibtex' ? 'BibTeX' : 'CSL-JSON');
    wrap.appendChild(label);
    const out = el('textarea', 'pub-citation__out');
    out.readOnly = true;
    out.value = state.citation.text;
    out.setAttribute('aria-label', state.citation.format === 'bibtex' ? 'BibTeX entry' : 'CSL-JSON item');
    wrap.appendChild(out);
    const row = el('div', 'pub-actions');
    row.appendChild(button('Copy', { icon: 'copy', onClick: () => copyText(state.citation.text, state.citation.format === 'bibtex' ? 'BibTeX' : 'CSL-JSON') }));
    if (state.citation.source) {
      const label2 = state.citation.source === 'local'
        ? 'Rendered locally from stored metadata'
        : (state.citation.source === 'stored' ? 'Stored CSL-JSON' : 'Rendered by Quelle');
      row.appendChild(el('span', 'pub-sources__note', label2));
    }
    wrap.appendChild(row);
    if (state.citation.error) {
      wrap.appendChild(el('div', 'pub-sources__note', `Quelle could not be reached (${state.citation.error.code}); this item was rendered from stored fields.`));
    }
    return wrap;
  }

  function settingsPanel() {
    const details = el('details', 'pub-settings');
    details.open = state.settingsOpen;
    details.addEventListener('toggle', () => { state.settingsOpen = details.open; });
    details.appendChild(el('summary', null, 'Runtime and settings'));

    const body = el('div', 'pub-settings__body');
    const status = state.status;

    if (status) {
      const facts = el('div', 'pub-record__facts');
      facts.appendChild(fact('Runtime', status.runtime ? `${status.runtime.version} (${status.runtime.source})` : 'Not found', { mono: true }));
      facts.appendChild(fact('Command', status.runtime ? status.runtime.command : null, { mono: true, missing: 'No usable Quelle CLI' }));
      facts.appendChild(fact('Resolved books', String(status.resolvedCount || 0)));
      body.appendChild(facts);

      if (!status.runtime && status.attempts && status.attempts.length) {
        const list = el('ul', 'pub-attempts');
        for (const attempt of status.attempts) {
          list.appendChild(el('li', null, `${attempt.command}${attempt.argsPrefix.length ? ' ' + attempt.argsPrefix.join(' ') : ''} — ${attempt.ok ? 'ok' : attempt.reason || 'failed'}`));
        }
        body.appendChild(list);
      }
      if (status.note) body.appendChild(el('div', 'pub-sources__note', status.note));
    } else if (state.statusError) {
      body.appendChild(el('div', 'pub-sources__note', state.statusError));
    }

    const settings = (status && status.settings) || {};

    const emailField = el('label', 'pub-field');
    emailField.appendChild(el('span', 'pub-field__label', 'Contact email for Crossref / OpenAlex'));
    const email = el('input', 'input');
    email.type = 'email';
    email.value = settings.contactEmail || '';
    email.placeholder = 'you@example.com';
    emailField.appendChild(email);
    emailField.appendChild(el('span', 'pub-field__help', 'Goes into Quelle’s User-Agent so the sources can identify the client. Nothing is sent to this address.'));
    body.appendChild(emailField);

    const exeField = el('label', 'pub-field');
    exeField.appendChild(el('span', 'pub-field__label', 'Quelle executable (optional)'));
    const exe = el('input', 'input');
    exe.type = 'text';
    exe.value = settings.executablePath || '';
    exe.placeholder = '/opt/homebrew/bin/quelle';
    exeField.appendChild(exe);
    exeField.appendChild(el('span', 'pub-field__help', 'Absolute path. Leave empty to use the app-managed runtime or a discovered install.'));
    body.appendChild(exeField);

    const dl = el('div', 'pub-field');
    dl.appendChild(el('span', 'pub-field__label', 'Download folder'));
    const dlRow = el('div', 'pub-form__row');
    dlRow.appendChild(el('span', 'pub-sources__note', settings.downloadDir || ''));
    dlRow.appendChild(button('Choose…', {
      onClick: async () => {
        const res = await api().chooseDownloadDir();
        if (res && res.ok === true && !res.canceled) {
          state.status = { ...state.status, settings: res.settings };
          paint();
        }
      }
    }));
    dl.appendChild(dlRow);
    body.appendChild(dl);

    const row = el('div', 'pub-actions');
    row.appendChild(button('Save settings', {
      className: 'btn btn--primary btn--sm',
      onClick: async () => {
        const res = await api().settings({
          contactEmail: email.value.trim() || null,
          executablePath: exe.value.trim() || null
        });
        if (res && res.ok === true) {
          state.status = res.status;
          toast('Publication settings saved.');
          paint();
        } else {
          toast((res && res.error) || 'Could not save those settings.', { kind: 'error' });
        }
      }
    }));
    if (state.status && !state.status.available) {
      row.appendChild(button('Set up Quelle', { icon: 'download', onClick: setupRuntime }));
    }
    body.appendChild(row);
    details.appendChild(body);
    return details;
  }

  function emptyHint() {
    const box = el('div', 'pub-warn');
    box.appendChild(el(
      'span',
      null,
      'Metadata comes from open sources only. A value the sources do not publish is shown as “not provided”, never filled in.'
    ));
    return box;
  }

  function paint() {
    if (!content) return;
    const frag = document.createDocumentFragment();
    frag.appendChild(head());
    frag.appendChild(form());
    frag.appendChild(progressLine());

    const error = errorBlock();
    if (error) frag.appendChild(error);
    if (state.record) frag.appendChild(recordCard(state.record, state.token));
    if (state.hits) frag.appendChild(hitsList());
    const citation = citationBlock();
    if (citation) frag.appendChild(citation);
    if (!state.record && !state.hits) frag.appendChild(emptyHint());
    frag.appendChild(settingsPanel());

    content.replaceChildren(frag);
    paintProgress();
    const input = document.getElementById('pubQuery');
    if (input && document.activeElement !== input && state.focusInput) input.focus();
  }

  // --------------------------------------------------------------- inspector --

  /**
   * The inspector's publication section.
   *
   * It loads its own state so the rest of the panel paints immediately; the
   * row it returns is a live container that fills in when the database answers.
   */
  function inspectorSection(book) {
    if (!book || !window.flipbook || !window.flipbook.publications) return null;
    const sec = el('div', 'inspector__section pub-isec');
    const label = el('div', 'inspector__label', 'Publication');
    sec.appendChild(label);
    const body = el('div', 'pub-isec');
    sec.appendChild(body);

    const paintState = (state) => {
      body.replaceChildren();
      if (!state || !state.checked) {
        body.appendChild(el('div', 'pub-isec__note', 'Not resolved yet. Metadata can be looked up from open sources.'));
        const actions = el('div', 'pub-isec__actions');
        actions.appendChild(button('Find publication information', {
          icon: 'search',
          onClick: () => open({ bookId: book.id })
        }));
        body.appendChild(actions);
        return;
      }
      const meta = state.meta || {};
      const facts = el('div', 'pub-isec__facts');
      const add = (key, value, mono) => {
        if (!value) return;
        const row = el('div');
        row.appendChild(el('span', 'pub-fact__key', key + ' '));
        row.appendChild(el('span', 'pub-fact__val' + (mono ? ' pub-fact__val--mono' : ''), value));
        facts.appendChild(row);
      };
      add('Year', meta.year ? String(meta.year) : null);
      add('Venue', meta.venue);
      add('Publisher', meta.publisher);
      add('DOI', meta.doi, true);
      add('ISBN', meta.isbn13 || meta.isbn10, true);
      add('arXiv', meta.arxivId, true);
      if (meta.citationCount != null) add('Cited by', meta.citationCount.toLocaleString());
      if (meta.citekey) add('CiteKey', meta.citekey, true);
      if (!facts.childNodes.length) {
        facts.appendChild(el('div', 'pub-isec__note', 'Only a title was returned by the sources.'));
      }
      body.appendChild(facts);

      if (meta.chain && meta.chain.length) {
        const list = el('div', 'pub-sources__list');
        for (const source of meta.chain) list.appendChild(el('span', 'pub-chain', source));
        body.appendChild(list);
      }

      if (state.conflicts && state.conflicts.length) {
        const warn = el('div', 'pub-warn');
        const inner = el('div');
        inner.appendChild(el('div', null, 'The library and the sources disagree:'));
        const ul = el('ul', 'pub-warn__list');
        for (const conflict of state.conflicts) {
          ul.appendChild(el('li', null, `${conflict.label}: “${conflict.existing}” in your library, “${conflict.incoming}” from the sources`));
        }
        inner.appendChild(ul);
        warn.appendChild(inner);
        body.appendChild(warn);
      }

      const availability = state.availability;
      if (availability && availability.message) {
        body.appendChild(el('div', 'pub-isec__note', availability.message));
      }

      const actions = el('div', 'pub-isec__actions');
      actions.appendChild(button('Refresh metadata', {
        icon: 'refresh',
        onClick: () => enrich(book.id, { force: true })
      }));
      if (!state.downloaded) {
        actions.appendChild(button('Find PDF', {
          icon: 'download',
          onClick: () => downloadPdf(book.id)
        }));
      }
      actions.appendChild(button('Copy citation', {
        icon: 'copy',
        onClick: async () => {
          const res = await api().citation({ bookId: book.id, format: 'bibtex' });
          if (res && res.ok === true) copyText(res.payload, 'BibTeX');
          else toast((res && res.error) || 'No citation available.', { kind: 'error' });
        }
      }));
      body.appendChild(actions);

      if (meta.provenance && meta.provenance.note) {
        body.appendChild(el('div', 'pub-isec__note', meta.provenance.note));
      }
    };

    async function enrich(bookId, { force = false } = {}) {
      body.appendChild(el('div', 'pub-isec__note', 'Asking the open sources…'));
      const res = await api().enrich({ bookId, force });
      if (!res || res.ok !== true) {
        toast((res && res.error) || 'The metadata lookup failed.', { kind: 'error' });
        return;
      }
      if (res.conflicts && res.conflicts.length) {
        toast('Metadata added, but your library and the sources disagree on some fields.');
      } else {
        toast('Metadata updated.');
      }
      load();
      if (window.Library && window.Store && window.Store.state.view !== 'publication') {
        window.Library.render();
      }
    }

    async function downloadPdf(bookId) {
      body.appendChild(el('div', 'pub-isec__note', 'Looking for an open-access PDF…'));
      const res = await api().download({ bookId });
      if (!res || res.ok !== true) {
        toast((res && res.error) || 'The PDF lookup failed.', { kind: 'error' });
        load();
        return;
      }
      if (res.downloaded) toast('PDF added to the library.');
      else toast((res.availability && res.availability.message) || 'No open-access copy was found.');
      load();
    }

    async function load() {
      try {
        const res = await api().bookState(book.id);
        if (!res || res.ok !== true) {
          body.replaceChildren(el('div', 'pub-isec__note', (res && res.error) || 'Publication state is unavailable.'));
          return;
        }
        paintState(res);
      } catch (err) {
        body.replaceChildren(el('div', 'pub-isec__note', err.message));
      }
    }

    load();
    return sec;
  }

  // -------------------------------------------------------------- lifecycle --

  function readQueryFromHash() {
    // The inspector opens this pane with a query already in hand; it is passed
    // through the store, not the DOM, so a book title containing markup is data.
    const seed = state.seedQuery;
    state.seedQuery = null;
    return seed || '';
  }

  window.Publications = {
    paint,
    /** Called by the sidebar/router once the view is already 'publication'. */
    activate: () => {
      subscribe();
      readQueryFromHash();
      if (!state.status) {
        loadStatus().then(() => paint());
      } else {
        paint();
      }
      if (state.seedResolve) {
        const query = state.seedResolve;
        state.seedResolve = null;
        resolve(query);
      }
    },
    /**
     * Open the pane for a specific book, optionally resolving its own title
     * immediately. Used by the inspector and by the sidebar.
     */
    open: ({ bookId = null, query = null, resolveNow = false } = {}) => {
      subscribe();
      if (query) {
        state.query = query;
        if (resolveNow) state.seedResolve = query;
      }
      if (bookId != null) state.savedBookId = Number(bookId);
      state.hits = null;
      state.citation = null;
      window.Store.navigate('publication');
      paint();
      loadStatus().then(() => paint());
      if (resolveNow && query) resolve(query);
    },
    inspectorSection,
    state
  };
})();
