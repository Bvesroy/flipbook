/* ============================================================================
   Paper library: the panel.

   This is where a reader chooses a paper, so it is built as part of Flipbook
   rather than as a browser window pointing at a texture site: same sheet, same
   tabs, same buttons, same keyboard, and the paper it applies lands on the page
   behind it in the same frame.

   Five tabs, one at a time:

     Library    the twenty-four built-in papers, by family, with a real preview
     Mine       imported and downloaded textures, favourites, upload, delete
     Online     the five sources, searchable and filterable, licence on the card
     Customise  the twelve style fields, live on the page while you drag
     Sync       the folder that carries textures between machines

   The panel never decides anything about licensing or paths — it shows what the
   service returned and sends references back.
   ========================================================================== */
(() => {
  'use strict';

  const api = () => (window.flipbook && window.flipbook.paper) || null;

  // ------------------------------------------------------------- primitives

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function icon(name, size = 14) {
    const holder = el('span', 'btn__icon');
    if (window.Icons && typeof window.Icons.icon === 'function') {
      try {
        holder.appendChild(window.Icons.icon(name, { size }));
      } catch (_) {
        holder.textContent = '·';
      }
    }
    return holder;
  }

  function button(label, { className = 'btn btn--ghost btn--sm', iconName = null, onClick = null, title = null } = {}) {
    const btn = el('button', className);
    btn.type = 'button';
    if (iconName) btn.appendChild(icon(iconName));
    if (label) btn.appendChild(el('span', null, label));
    if (title) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  function iconButton(name, title, onClick, className = 'iconbtn iconbtn--xs') {
    const btn = el('button', className);
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.appendChild(icon(name, 13));
    btn.addEventListener('click', onClick);
    return btn;
  }

  function notify(message, kind) {
    if (typeof window.toast === 'function') window.toast(message, kind ? { kind } : undefined);
  }

  function confirmAction(message, confirmLabel = 'Delete') {
    if (window.FB && typeof window.FB.confirm === 'function') {
      return window.FB.confirm({ title: 'Are you sure?', message, confirmLabel });
    }
    return Promise.resolve(window.confirm(message));
  }

  /** Unwrap a bridge answer, throwing the service's message on failure. */
  function unwrap(result, fallback) {
    if (!result) throw new Error(fallback || 'The paper library did not answer.');
    if (result.ok === false) throw new Error(result.error || fallback || 'The paper library refused that.');
    return result.value;
  }

  async function call(method, ...args) {
    const bridge = api();
    if (!bridge || typeof bridge[method] !== 'function') throw new Error('The paper library is not available in this window.');
    return unwrap(await bridge[method](...args));
  }

  // ------------------------------------------------------------------ state

  const state = {
    open: false,
    tab: 'library',
    overview: null,
    selection: null, // { ref, name, kind, style }
    scope: 'journal',
    target: { bookId: null, journalId: null, page: null },
    category: 'all',
    query: '',
    mineFavorite: false,
    mineKind: null,
    dirtyStyle: null,
    loading: false,
    error: null,
    tabs: new Map()
  };

  let dom = null;
  const TABS = [
    { id: 'library', label: 'Library' },
    { id: 'mine', label: 'Mine' },
    { id: 'online', label: 'Online' },
    { id: 'customise', label: 'Customise' },
    { id: 'sync', label: 'Sync' }
  ];

  // ------------------------------------------------------------------ build

  function build() {
    if (dom) return dom;
    const scrim = el('div', 'sheet-scrim paper-scrim');
    scrim.hidden = true;
    scrim.setAttribute('data-paper-overlay', '');

    const sheet = el('div', 'sheet paper-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'paperTitle');

    // head
    const head = el('header', 'sheet__head paper-head');
    const headText = el('div', 'paper-head__text');
    headText.appendChild(el('h2', 'sheet__title', 'Paper'));
    headText.appendChild(el('p', 'paper-subtitle', 'Choose the sheet a book is printed on, then tint it, grain it and edge it.'));
    head.appendChild(headText);

    const headActions = el('div', 'paper-head__actions');
    const scopeWrap = el('div', 'paper-scope');
    scopeWrap.setAttribute('role', 'group');
    scopeWrap.setAttribute('aria-label', 'Where to apply the paper');
    const scopeButtons = new Map();
    for (const [id, label] of [['page', 'This page'], ['journal', 'This book'], ['global', 'All books']]) {
      const btn = el('button', 'paper-scope__btn', label);
      btn.type = 'button';
      btn.dataset.scope = id;
      btn.addEventListener('click', () => setScope(id));
      scopeWrap.appendChild(btn);
      scopeButtons.set(id, btn);
    }
    headActions.appendChild(scopeWrap);
    const applyBtn = button('Apply', { className: 'btn btn--primary btn--sm', iconName: 'check', onClick: () => applySelected() });
    headActions.appendChild(applyBtn);
    const closeBtn = iconButton('xmark', 'Close paper library', () => close());
    headActions.appendChild(closeBtn);
    head.appendChild(headActions);
    sheet.appendChild(head);

    // tabs
    const tabs = el('div', 'sheet__tabs paper-tabs');
    tabs.setAttribute('role', 'tablist');
    const tabButtons = new Map();
    for (const tab of TABS) {
      const btn = el('button', 'sheet__tab', tab.label);
      btn.type = 'button';
      btn.dataset.tab = tab.id;
      btn.setAttribute('role', 'tab');
      btn.addEventListener('click', () => switchTab(tab.id));
      tabs.appendChild(btn);
      tabButtons.set(tab.id, btn);
    }
    sheet.appendChild(tabs);

    const body = el('div', 'sheet__body paper-body');
    body.setAttribute('role', 'tabpanel');
    sheet.appendChild(body);

    const foot = el('footer', 'paper-foot');
    const status = el('div', 'paper-foot__status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    foot.appendChild(status);
    const current = el('div', 'paper-foot__current');
    foot.appendChild(current);
    sheet.appendChild(foot);

    scrim.appendChild(sheet);
    document.body.appendChild(scrim);

    dom = { scrim, sheet, body, tabs, tabButtons, scopeButtons, applyBtn, status, current, head };
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) close();
    });
    document.addEventListener('keydown', (event) => {
      if (!state.open) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    });
    return dom;
  }

  // ------------------------------------------------------------- appearance

  function setScope(scope, options = {}) {
    if (!['page', 'journal', 'global'].includes(scope)) return;
    state.scope = scope;
    if (dom) {
      for (const [id, btn] of dom.scopeButtons) {
        const active = id === scope;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      // "This page" is an offer, not a promise: without an open page it is not
      // something the reader can act on.
      const pageBtn = dom.scopeButtons.get('page');
      if (pageBtn) {
        const usable = state.target.page != null;
        pageBtn.disabled = !usable;
        pageBtn.title = usable ? `Apply to page ${state.target.page}` : 'Open a book to apply a paper to one page';
      }
    }
    if (options.repaint !== false) paintSelection();
  }

  function scopeOfTarget() {
    if (state.scope === 'global') return { scope: 'global' };
    if (state.scope === 'page') return { scope: 'page', page: state.target.page };
    return { scope: 'journal' };
  }

  function targetIds() {
    return {
      bookId: state.target.bookId == null ? null : state.target.bookId,
      journalId: state.target.journalId == null ? null : state.target.journalId
    };
  }

  // ---------------------------------------------------------------- actions

  async function applySelected(patch = null) {
    if (!state.selection) {
      notify('Pick a paper first.', 'warn');
      return;
    }
    const target = scopeOfTarget();
    if (target.scope === 'page' && target.page == null) {
      notify('Open a page to apply paper to that page.', 'warn');
      return;
    }
    setStatus('Applying…');
    try {
      const appearance = await call('apply', {
        ...targetIds(),
        page: target.scope === 'page' ? target.page : null,
        ref: state.selection.ref,
        scope: target.scope,
        style: patch || state.dirtyStyle
      });
      state.dirtyStyle = null;
      if (window.PaperSkin) window.PaperSkin.show(appearance);
      setStatus(`Applied ${state.selection.name} to ${scopeLabel()}.`);
      notify(`${state.selection.name} applied to ${scopeLabel()}.`);
      paintSelection();
      if (state.tab === 'customise') renderTab();
    } catch (err) {
      setStatus(err.message, 'error');
      notify(err.message, 'error');
    }
  }

  function scopeLabel() {
    if (state.scope === 'page') return `page ${state.target.page}`;
    if (state.scope === 'global') return 'all books';
    return 'this book';
  }

  async function customize(patch) {
    if (!state.selection) return;
    const target = scopeOfTarget();
    try {
      const appearance = await call('customize', {
        ...targetIds(),
        page: target.scope === 'page' ? target.page : null,
        scope: target.scope,
        style: patch
      });
      if (window.PaperSkin) window.PaperSkin.show(appearance);
      state.selection.style = appearance.style;
      return appearance;
    } catch (err) {
      notify(err.message, 'error');
      return null;
    }
  }

  async function clearCurrent() {
    const ok = await confirmAction('Remove the paper override and go back to the paper underneath?', 'Remove');
    if (!ok) return;
    const target = scopeOfTarget();
    try {
      const appearance = await call('clear', {
        ...targetIds(),
        page: target.scope === 'page' ? target.page : null,
        scope: target.scope
      });
      if (window.PaperSkin) window.PaperSkin.show(appearance);
      setStatus('Override removed.');
      paintSelection();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function select(record) {
    state.selection = record;
    state.dirtyStyle = null;
    markSelection();
    paintSelection();
    if (state.tab === 'customise') renderTab();
  }

  function markSelection() {
    if (!dom) return;
    for (const node of dom.body.querySelectorAll('[data-ref]')) {
      const active = state.selection && node.dataset.ref === state.selection.ref;
      node.classList.toggle('is-selected', Boolean(active));
      if (active) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    }
  }

  function setStatus(message, kind) {
    if (!dom) return;
    dom.status.textContent = message || '';
    dom.status.dataset.kind = kind || '';
  }

  /** The footer says what the page currently wears, not what is selected. */
  function paintSelection() {
    if (!dom) return;
    const current = window.PaperSkin ? window.PaperSkin.current() : null;
    dom.current.replaceChildren();
    if (current && current.paper) {
      dom.current.appendChild(el('span', 'paper-foot__label', 'Wearing'));
      dom.current.appendChild(el('span', 'paper-foot__name', current.paper.name));
      if (current.missing) dom.current.appendChild(el('span', 'paper-foot__warn', 'paper missing'));
      const detail = window.PaperCore ? window.PaperCore.summarize(current.style) : '';
      if (detail) dom.current.appendChild(el('span', 'paper-foot__detail', detail));
    }
    if (dom.applyBtn) {
      dom.applyBtn.disabled = !state.selection;
      if (state.selection) dom.applyBtn.lastChild.textContent = `Apply ${state.selection.name}`;
      else dom.applyBtn.lastChild.textContent = 'Apply';
    }
  }

  // ------------------------------------------------------------------ cards

  const previewObserver = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const node = entry.target;
          previewObserver.unobserve(node);
          const run = node.__paperPreview;
          if (typeof run === 'function') run();
        }
      }, { rootMargin: '240px' })
    : null;

  function lazy(node, fn) {
    if (!previewObserver) {
      fn();
      return;
    }
    node.__paperPreview = fn;
    previewObserver.observe(node);
  }

  /** A built-in paper card: a painted swatch, the name, its family. */
  function builtinCard(paper) {
    const card = el('button', 'paper-card');
    card.type = 'button';
    card.dataset.ref = paper.id;
    card.title = paper.blurb || paper.name;

    const swatch = el('span', 'paper-swatch paper-card__swatch');
    swatch.dataset.paperSkin = 'on';
    if (paper.base) swatch.style.setProperty('--fb-paper-base', paper.base);
    if (paper.ink) swatch.style.setProperty('--fb-paper-ink', paper.ink);

    if (paper.css) {
      if (window.PaperCore) window.PaperCore.applyVars(swatch, paper.css);
      const ink = el('span', 'paper-swatch__ink', 'The quick brown fox');
      swatch.appendChild(ink);
    }
    card.appendChild(swatch);

    const meta = el('span', 'paper-card__meta');
    meta.appendChild(el('span', 'paper-card__name', paper.name));
    meta.appendChild(el('span', 'paper-card__kind', paper.category));
    card.appendChild(meta);

    card.addEventListener('click', () => {
      select({
        ref: paper.id,
        name: paper.name,
        kind: 'builtin',
        category: paper.category,
        style: paper.style,
        css: paper.css,
        base: paper.base,
        ink: paper.ink,
        paper
      });
      setStatus(`${paper.name} — ${paper.blurb || ''}`.trim());
    });
    return card;
  }

  /** A texture card: lazy image, favourite toggle, and a delete that asks. */
  function textureCard(texture, options = {}) {
    const card = el('div', 'paper-card paper-card--texture');
    card.dataset.ref = texture.ref;

    const swatch = el('button', 'paper-swatch paper-swatch--texture paper-card__swatch');
    swatch.type = 'button';
    swatch.style.backgroundImage = '';
    const img = el('img', 'paper-card__img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = 160;
    img.height = 120;
    lazy(img, () => {
      img.src = texture.thumbUrl || texture.textureUrl;
      img.addEventListener('load', () => swatch.classList.add('is-loaded'), { once: true });
      img.addEventListener('error', () => swatch.classList.add('is-missing'), { once: true });
    });
    swatch.appendChild(img);
    swatch.addEventListener('click', () => {
      select({
        ref: texture.ref,
        name: texture.name,
        kind: 'texture',
        category: texture.category,
        attribution: texture.attribution,
        license: texture.license,
        licenseUrl: texture.licenseUrl,
        textureUrl: texture.textureUrl,
        thumbUrl: texture.thumbUrl,
        paper: { textureUrl: texture.textureUrl }
      });
      setStatus(texture.attribution || texture.name);
    });

    const badge = el('span', 'paper-card__license', texture.license || 'unknown');
    swatch.appendChild(badge);

    const fav = iconButton(texture.isFavorite ? 'star' : 'star', texture.isFavorite ? 'Remove from favourites' : 'Add to favourites', async (event) => {
      event.stopPropagation();
      try {
        const updated = await call('favorite', texture.id, !texture.isFavorite);
        texture.isFavorite = updated.isFavorite;
        fav.classList.toggle('is-active', Boolean(updated.isFavorite));
        notify(updated.isFavorite ? 'Favourited.' : 'Removed from favourites.');
        if (state.mineFavorite) renderTab();
      } catch (err) {
        notify(err.message, 'error');
      }
    }, 'iconbtn iconbtn--xs paper-card__fav');
    fav.classList.toggle('is-active', Boolean(texture.isFavorite));
    swatch.appendChild(fav);

    card.appendChild(swatch);

    const meta = el('span', 'paper-card__meta');
    meta.appendChild(el('span', 'paper-card__name', texture.name));
    const sub = el('span', 'paper-card__kind', [texture.category, texture.source, formatBytes(texture.bytes)].filter(Boolean).join(' · '));
    meta.appendChild(sub);
    card.appendChild(meta);

    if (options.actions !== false) {
      const actions = el('div', 'paper-card__actions');
      if (texture.attribution) {
        const credit = button('Credit', {
          className: 'btn btn--quiet btn--xs',
          onClick: () => copyText(texture.attribution)
        });
        credit.title = texture.attribution;
        actions.appendChild(credit);
      }
      if (texture.previewUrl) {
        actions.appendChild(button('Source', {
          className: 'btn btn--quiet btn--xs',
          onClick: () => openExternal(texture.previewUrl)
        }));
      }
      actions.appendChild(button('Reveal', {
        className: 'btn btn--quiet btn--xs',
        onClick: async () => {
          try {
            await call('reveal', texture.id);
          } catch (err) {
            notify(err.message, 'error');
          }
        }
      }));
      actions.appendChild(button('Delete', {
        className: 'btn btn--quiet btn--xs paper-danger',
        onClick: async () => {
          const ok = await confirmAction(
            `Delete "${texture.name}" from your paper library? Books already wearing it will fall back to their own paper.`,
            'Delete paper'
          );
          if (!ok) return;
          try {
            await call('remove', texture.id);
            if (state.selection && state.selection.ref === texture.ref) state.selection = null;
            notify('Paper deleted.');
            renderTab();
            if (window.PaperSkin) window.PaperSkin.refresh();
          } catch (err) {
            notify(err.message, 'error');
          }
        }
      }));
      card.appendChild(actions);
    }

    return card;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      notify('Attribution copied.');
    } catch (_) {
      notify(text);
    }
  }

  function openExternal(url) {
    if (!url) return;
    const bridge = api();
    if (bridge && typeof bridge.openLicense === 'function' && /^https:\/\//i.test(url)) {
      bridge.openLicense(url).catch(() => {});
    }
  }

  // ------------------------------------------------------------------ views

  function categoryChips() {
    const wrap = el('div', 'paper-chips');
    const cats = [{ id: 'all', label: 'All' }].concat((state.overview && state.overview.categories) || []);
    for (const category of cats) {
      const chip = el('button', 'paper-chip', category.label || category.id);
      chip.type = 'button';
      chip.dataset.category = category.id;
      chip.classList.toggle('is-active', state.category === category.id);
      if (typeof category.count === 'number' && category.id !== 'all') chip.appendChild(el('span', 'paper-chip__count', category.count));
      chip.addEventListener('click', () => {
        state.category = category.id;
        renderTab();
      });
      wrap.appendChild(chip);
    }
    return wrap;
  }

  function searchField(placeholder, value, onInput) {
    const wrap = el('label', 'paper-search');
    wrap.appendChild(icon('search', 13));
    const input = el('input', 'paper-search__input');
    input.type = 'search';
    input.placeholder = placeholder;
    input.value = value || '';
    input.setAttribute('aria-label', placeholder);
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => onInput(input.value.trim()), 180);
    });
    wrap.appendChild(input);
    return wrap;
  }

  function renderLibrary(container) {
    const papers = (state.overview && state.overview.papers) || [];
    const query = state.query.toLowerCase();
    const filtered = papers.filter((paper) => {
      if (state.category !== 'all' && paper.category !== state.category) return false;
      if (!query) return true;
      return `${paper.name} ${paper.blurb || ''} ${(paper.tags || []).join(' ')}`.toLowerCase().includes(query);
    });

    const tools = el('div', 'paper-tools');
    tools.appendChild(categoryChips());
    tools.appendChild(searchField('Search built-in papers', state.query, (value) => {
      state.query = value;
      renderTab();
    }));
    container.appendChild(tools);

    const grid = el('div', 'paper-grid');
    for (const paper of filtered) grid.appendChild(builtinCard(paper));
    if (!filtered.length) grid.appendChild(emptyState('No built-in paper matches that search.', 'Try "ledger", "cream" or "blue".'));
    container.appendChild(grid);
    markSelection();
  }

  function renderMine(container) {
    const textures = (state.overview && state.overview.textures) || [];
    const filtered = textures.filter((texture) => {
      if (state.mineFavorite && !texture.isFavorite) return false;
      if (state.mineKind && texture.kind !== state.mineKind) return false;
      if (!state.query) return true;
      return `${texture.name} ${texture.source} ${texture.category || ''} ${(texture.tags || []).join(' ')}`.toLowerCase().includes(state.query.toLowerCase());
    });

    const tools = el('div', 'paper-tools');
    const left = el('div', 'paper-chips');
    for (const [id, label] of [['all', 'All'], ['favourites', 'Favourites'], ['downloaded', 'Downloaded'], ['uploaded', 'Uploaded']]) {
      const chip = el('button', 'paper-chip', label);
      chip.type = 'button';
      const active = id === 'all' || (id === 'favourites' && state.mineFavorite) || id === state.mineKind;
      chip.classList.toggle('is-active', active && (id !== 'all' || (!state.mineFavorite && !state.mineKind)));
      chip.addEventListener('click', () => {
        state.mineFavorite = id === 'favourites';
        state.mineKind = id === 'downloaded' || id === 'uploaded' ? id : null;
        renderTab();
      });
      left.appendChild(chip);
    }
    tools.appendChild(left);
    const right = el('div', 'paper-tools__right');
    right.appendChild(searchField('Search your textures', state.query, (value) => {
      state.query = value;
      renderTab();
    }));
    right.appendChild(button('Add files…', { className: 'btn btn--primary btn--sm', iconName: 'plus', onClick: () => uploadFiles() }));
    tools.appendChild(right);
    container.appendChild(tools);

    if (!filtered.length) {
      const empty = el('div', 'paper-empty');
      empty.appendChild(el('h3', null, textures.length ? 'Nothing matches that filter' : 'Your library is empty'));
      empty.appendChild(el('p', null, textures.length
        ? 'Clear the search or the filter to see every texture.'
        : 'Upload a scan of your own paper, or add one from the online sources.'));
      const actions = el('div', 'paper-empty__actions');
      actions.appendChild(button('Add files…', { className: 'btn btn--primary btn--sm', iconName: 'plus', onClick: () => uploadFiles() }));
      actions.appendChild(button('Browse sources', { className: 'btn btn--ghost btn--sm', onClick: () => switchTab('online') }));
      empty.appendChild(actions);
      container.appendChild(empty);
      return;
    }

    const grid = el('div', 'paper-grid');
    for (const texture of filtered) grid.appendChild(textureCard(texture));
    container.appendChild(grid);

    const drop = el('div', 'paper-drop');
    drop.appendChild(el('span', null, 'Drop images here to add them: PNG, JPEG, WebP, GIF, BMP, TIFF or AVIF.'));
    container.appendChild(drop);
    attachDrop(drop);
    markSelection();
  }

  function emptyState(title, hint) {
    const empty = el('div', 'paper-empty');
    empty.appendChild(el('h3', null, title));
    if (hint) empty.appendChild(el('p', null, hint));
    return empty;
  }

  // ---------------------------------------------------------------- uploads

  async function uploadFiles() {
    try {
      const result = await call('import');
      reportImport(result);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  async function importPaths(paths) {
    if (!paths || !paths.length) return;
    try {
      const result = await call('importPaths', paths);
      reportImport(result);
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function reportImport(result) {
    if (!result) return;
    if (result.canceled) return;
    const bits = [];
    if (result.imported) bits.push(`${result.imported} added`);
    if (result.duplicates) bits.push(`${result.duplicates} already in the library`);
    if (result.failed) bits.push(`${result.failed} could not be read`);
    notify(bits.length ? bits.join(', ') : 'Nothing to import.', result.failed ? 'warn' : undefined);
    const failures = (result.results || []).filter((row) => !row.ok);
    if (failures.length) setStatus(failures.map((row) => `${row.path.split('/').pop()}: ${row.error}`).join(' · '), 'error');
    else setStatus(bits.join(', '));
    refreshOverview().then(() => renderTab());
  }

  function attachDrop(node) {
    const stop = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    node.addEventListener('dragover', (event) => {
      stop(event);
      node.classList.add('is-over');
    });
    node.addEventListener('dragleave', () => node.classList.remove('is-over'));
    node.addEventListener('drop', (event) => {
      stop(event);
      node.classList.remove('is-over');
      const files = event.dataTransfer && event.dataTransfer.files;
      const paths = [];
      if (files) {
        for (const file of Array.from(files)) {
          // Electron exposes the real path on a dropped File; that path is the
          // only thing the main process needs, and it is the user's own gesture.
          if (file.path) paths.push(file.path);
        }
      }
      if (!paths.length) {
        notify('Drop a file from your computer, not from a web page.', 'warn');
        return;
      }
      void importPaths(paths);
    });
  }

  // -------------------------------------------------------------- rendering

  function registerTab(id, render) {
    state.tabs.set(id, render);
  }

  function switchTab(id) {
    if (!state.tabs.has(id)) return;
    state.tab = id;
    if (dom) {
      for (const [key, btn] of dom.tabButtons) {
        const active = key === id;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      }
    }
    renderTab();
  }

  function renderTab() {
    if (!dom) return;
    const container = el('div', 'paper-view');
    dom.body.replaceChildren(container);
    const render = state.tabs.get(state.tab);
    if (!render) {
      container.appendChild(emptyState('This tab is not available.', 'Close the panel and reopen it.'));
      return;
    }
    try {
      render(container);
    } catch (err) {
      container.appendChild(emptyState('That tab could not be drawn.', err.message));
    }
    paintSelection();
  }

  async function refreshOverview() {
    try {
      state.overview = await call('overview');
      return state.overview;
    } catch (err) {
      notify(err.message, 'error');
      return null;
    }
  }

  // -------------------------------------------------------------------- open

  async function open(options = {}) {
    const shell = build();
    shell.scrim.hidden = false;
    state.open = true;
    document.body.classList.add('is-paper-open');

    const context = window.PaperSkin ? window.PaperSkin.context() : { bookId: null, journalId: null, page: null };
    state.target = {
      bookId: options.bookId !== undefined ? options.bookId : context.bookId,
      journalId: options.journalId !== undefined ? options.journalId : context.journalId,
      page: options.page !== undefined ? options.page : context.page
    };
    const current = window.PaperSkin ? window.PaperSkin.current() : null;
    setScope(options.scope || (current && current.scope === 'page' ? 'page' : 'journal'), { repaint: false });

    if (!state.overview) {
      dom.body.appendChild(el('div', 'paper-loading', 'Loading papers…'));
    }
    await refreshOverview();
    if (state.selection && state.overview) {
      const stillThere = (state.overview.papers || []).find((paper) => paper.id === state.selection.ref)
        || (state.overview.textures || []).find((texture) => texture.ref === state.selection.ref);
      if (!stillThere) state.selection = null;
    }
    switchTab(state.tab);
    const input = dom.body.querySelector('.paper-search__input');
    if (input) input.focus({ preventScroll: true });
    return true;
  }

  function close() {
    if (!dom) return;
    dom.scrim.hidden = true;
    state.open = false;
    document.body.classList.remove('is-paper-open');
    if (window.PaperCore) {
      // A preview that was never applied must not survive the panel.
      for (const node of dom.body.querySelectorAll('.paper-swatch')) window.PaperCore.clearVars(node);
    }
    if (window.PaperSkin) window.PaperSkin.endPreview();
  }

  // ------------------------------------------------------------------ public

  const UI = {
    el,
    icon,
    button,
    iconButton,
    notify,
    confirmAction,
    call,
    unwrap,
    state,
    registerTab,
    switchTab,
    renderTab,
    refreshOverview,
    renderLibrary,
    renderMine,
    textureCard,
    builtinCard,
    emptyState,
    select,
    setScope,
    applySelected,
    customize,
    clearCurrent,
    openExternal,
    copyText,
    formatBytes,
    importPaths,
    uploadFiles,
    setStatus,
    paintSelection,
    lazy,
    markSelection,
    searchField,
    open,
    close
  };

  window.PaperUI = UI;

  state.tabs.set('library', renderLibrary);
  state.tabs.set('mine', renderMine);

  // The panel is a document-level feature: a button in the sidebar and one in
  // the reader's display popover both open it, and the shortcut works anywhere.
  function bind() {
    const nav = document.getElementById('paperLibraryOpen');
    if (nav) {
      const host = nav.querySelector('[data-icon]');
      if (host && window.Icons && typeof window.Icons.render === 'function' && !host.childElementCount) {
        try {
          window.Icons.render(host, 'layers');
        } catch (_) {
          /* the label still reads */
        }
      }
      nav.addEventListener('click', () => open());
    }
    const readerBtn = document.getElementById('readerPaperBtn');
    if (readerBtn) readerBtn.addEventListener('click', () => open());
    document.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        if (state.open) close();
        else open();
      }
    });
    if (api() && typeof api().onLibraryChanged === 'function') {
      api().onLibraryChanged(() => {
        if (!state.overview) return;
        refreshOverview().then(() => {
          if (state.open) renderTab();
        });
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  window.PaperLibrary = { open, close, refresh: refreshOverview };
})();
