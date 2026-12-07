/* ============================================================================
   Discovery v2 — Wikipedia workspace pane.

   Searches Wikipedia via bridges.wikipedia (MediaWiki API in main), previews
   full article summaries with a parsed sections TOC, imports articles as local
   PDFs into the Flipbook library, and opens books in the reader or web browser.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createWikipediaPane = api.createWikipediaPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const LANGS = [
    { id: 'en', label: 'English (en)' },
    { id: 'de', label: 'Deutsch (de)' },
    { id: 'fr', label: 'Français (fr)' },
    { id: 'es', label: 'Español (es)' },
    { id: 'it', label: 'Italiano (it)' },
    { id: 'pt', label: 'Português (pt)' },
    { id: 'ja', label: '日本語 (ja)' },
    { id: 'zh', label: '中文 (zh)' },
    { id: 'ru', label: 'Русский (ru)' },
    { id: 'ar', label: 'العربية (ar)' }
  ];

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function safeHttpUrl(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : '';
  }

  function formatWords(count) {
    const n = Number(count);
    return Number.isFinite(n) && n > 0 ? n.toLocaleString('en-US') + ' words' : '';
  }

  /** Parse MediaWiki `== Section ==` markers from plain-text extract. */
  function parseArticleSections(text) {
    const raw = String(text || '');
    const lines = raw.split(/\r?\n/);
    const sections = [];
    const blocks = [];
    let currentParagraphs = [];

    function flushParagraphs() {
      if (!currentParagraphs.length) return;
      blocks.push({ type: 'text', text: currentParagraphs.join('\n') });
      currentParagraphs = [];
    }

    for (const line of lines) {
      const m = /^(={2,5})\s*(.+?)\s*\1\s*$/.exec(line.trim());
      if (m) {
        flushParagraphs();
        const level = m[1].length;
        const heading = m[2].trim();
        if (heading) {
          const id = 'wiki-sec-' + sections.length;
          sections.push({ id, level, title: heading });
          blocks.push({ type: 'heading', id, level, title: heading });
        }
      } else {
        currentParagraphs.push(line);
      }
    }
    flushParagraphs();
    return { sections, blocks };
  }

  /**
   * Create the Wikipedia research workspace pane.
   * @param {object} opts
   * @param {object} [opts.state]
   * @param {object} [opts.actions]
   * @param {object} [opts.bridges]
   */
  function createWikipediaPane(opts) {
    const options = opts || {};
    const stateStore = options.state || null;
    const actions = options.actions || {};
    const bridges = options.bridges || actions.bridges || {};

    let destroyed = false;
    let searchSeq = 0;
    let previewSeq = 0;
    let lastGlobalQuery = '';
    let lastAutoSearched = '';

    const local = {
      query: '',
      lang: 'en',
      loading: false,
      error: null,
      tookMs: 0,
      results: null,
      preview: null,
      importingTitle: null,
      imported: Object.create(null),
      statusNotice: ''
    };

    const el = make('section', 'fde-ws fde-wiki');
    el.setAttribute('aria-label', 'Wikipedia workspace');

    // Header
    const head = make('header', 'fde-ws__head');
    const headText = make('div', 'fde-ws__head-text');
    headText.appendChild(make('h2', 'fde-ws__title', 'Wikipedia'));
    headText.appendChild(make('p', 'fde-ws__sub', 'Search encyclopedia articles, inspect sections, open on the web, or import straight into your library as a PDF.'));
    head.appendChild(headText);
    const metaLabel = make('span', 'fde-ws__meta', '');
    head.appendChild(metaLabel);
    el.appendChild(head);

    // Search form
    const form = make('form', 'fde-ws__bar fde-wiki__bar');
    form.setAttribute('role', 'search');
    form.setAttribute('aria-label', 'Search Wikipedia');

    const input = make('input', 'fde-search__input fde-wiki__input');
    input.type = 'search';
    input.placeholder = 'Search any Wikipedia article…';
    input.setAttribute('aria-label', 'Wikipedia search query');

    const langSelect = make('select', 'fde-search__sources fde-wiki__lang');
    langSelect.setAttribute('aria-label', 'Wikipedia language');
    for (const lang of LANGS) {
      const opt = make('option', null, lang.label);
      opt.value = lang.id;
      langSelect.appendChild(opt);
    }

    const searchBtn = make('button', 'fde-search__submit', 'Search');
    searchBtn.type = 'submit';

    form.appendChild(input);
    form.appendChild(langSelect);
    form.appendChild(searchBtn);
    el.appendChild(form);

    // Live status / feedback bar
    const statusLine = make('div', 'fde-ws__status');
    statusLine.setAttribute('role', 'status');
    statusLine.setAttribute('aria-live', 'polite');
    el.appendChild(statusLine);

    // Two-column body: results + live article preview
    const layout = make('div', 'fde-wiki__layout');
    const resultsCol = make('div', 'fde-wiki__results');
    const previewCol = make('aside', 'fde-wiki__preview');
    previewCol.setAttribute('aria-label', 'Article preview');
    layout.appendChild(resultsCol);
    layout.appendChild(previewCol);
    el.appendChild(layout);

    function wikiBridge() {
      return bridges.wikipedia || (typeof window !== 'undefined' && window.flipbook && window.flipbook.wikipedia) || null;
    }

    function openInBrowser(url) {
      const safe = safeHttpUrl(url);
      if (!safe) return;
      if (typeof actions.openInBrowser === 'function') {
        actions.openInBrowser(safe);
      } else if (typeof actions.openExternal === 'function') {
        actions.openExternal(safe);
      }
    }

    function openInReader(bookId) {
      if (!bookId) return;
      if (typeof actions.openBook === 'function') {
        actions.openBook(bookId);
        return;
      }
      if (bridges.store && typeof bridges.store.openBook === 'function') {
        bridges.store.openBook(bookId);
      }
    }

    function syncQueryToGlobal(term) {
      if (typeof actions.setQueryText === 'function' && term !== lastGlobalQuery) {
        lastGlobalQuery = term;
        actions.setQueryText(term);
      }
    }

    async function runSearch(overrideTerm) {
      if (destroyed) return;
      const term = String(overrideTerm !== undefined ? overrideTerm : input.value).trim();
      local.query = term;
      input.value = term;

      if (term.length < 2) {
        local.error = 'Type at least two characters to search Wikipedia.';
        local.results = null;
        local.preview = null;
        render();
        return;
      }

      syncQueryToGlobal(term);

      const bridge = wikiBridge();
      if (!bridge || typeof bridge.search !== 'function') {
        local.error = 'Wikipedia search bridge is unavailable in this build.';
        render();
        return;
      }

      const token = ++searchSeq;
      local.loading = true;
      local.error = null;
      local.statusNotice = '';
      render();

      const started = Date.now();
      let res = null;
      try {
        res = await bridge.search({ query: term, limit: 15, lang: local.lang });
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Wikipedia could not be reached.' };
      }

      if (destroyed || token !== searchSeq) return;
      local.loading = false;
      local.tookMs = Date.now() - started;
      lastAutoSearched = term;

      if (!res || res.ok === false) {
        local.error = (res && res.error) || 'Wikipedia could not answer that query.';
        local.results = null;
      } else {
        local.results = Array.isArray(res.results) ? res.results : [];
        if (local.results.length && (!local.preview || local.preview.lang !== local.lang)) {
          // Keep existing preview if user already opened one, otherwise leave ready
        }
      }
      render();
    }

    async function openPreview(row) {
      if (destroyed || !row || !row.title) return;
      const bridge = wikiBridge();
      if (!bridge || typeof bridge.article !== 'function') {
        local.preview = { title: row.title, url: row.url, error: 'Article preview bridge is unavailable.' };
        render();
        return;
      }

      const token = ++previewSeq;
      local.preview = {
        title: row.title,
        url: row.url || '',
        thumbnail: row.thumbnail || null,
        wordcount: row.wordcount || null,
        lang: row.lang || local.lang,
        loading: true,
        error: null
      };
      render();

      let res = null;
      try {
        res = await bridge.article({ title: row.title, lang: row.lang || local.lang });
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Article could not be loaded.' };
      }

      if (destroyed || token !== previewSeq) return;
      if (!res || res.ok === false || !res.article) {
        local.preview = {
          title: row.title,
          url: row.url || '',
          lang: row.lang || local.lang,
          loading: false,
          error: (res && res.error) || 'That article could not be loaded.'
        };
      } else {
        local.preview = Object.assign({}, res.article, {
          thumbnail: row.thumbnail || null,
          wordcount: row.wordcount || null,
          loading: false,
          error: null
        });
      }
      render();
    }

    async function importArticle(row) {
      if (destroyed || !row || !row.title || local.importingTitle) return;
      const bridge = wikiBridge();
      if (!bridge || typeof bridge.importArticle !== 'function') {
        local.statusNotice = 'Wikipedia PDF import is unavailable in this build.';
        render();
        return;
      }

      local.importingTitle = row.title;
      local.statusNotice = 'Rendering “' + row.title + '” to PDF…';
      render();

      let res = null;
      try {
        res = await bridge.importArticle({ title: row.title, lang: row.lang || local.lang });
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Import did not finish.' };
      }

      if (destroyed) return;
      local.importingTitle = null;

      if (res && res.ok === true && res.book && res.book.id) {
        local.imported[row.title] = res.book.id;
        const pages = Number(res.book.pageCount || res.book.page_count);
        const pageStr = Number.isFinite(pages) && pages > 0 ? ' · ' + pages + ' pages' : '';
        local.statusNotice = res.created === false
          ? '“' + (res.book.title || row.title) + '” is already in your library.'
          : 'Imported “' + (res.book.title || row.title) + '” as PDF' + pageStr + '.';
      } else {
        local.statusNotice = (res && res.error) || 'Could not import that article.';
      }
      render();
    }

    function renderThumb(row) {
      const box = make('div', 'fde-wiki__thumb');
      const thumbUrl = safeHttpUrl(row.thumbnail);
      if (thumbUrl) {
        const img = make('img', 'fde-wiki__thumb-img');
        img.src = thumbUrl;
        img.alt = row.title || 'Wikipedia article image';
        img.loading = 'lazy';
        img.setAttribute('referrerpolicy', 'no-referrer');
        img.addEventListener('error', () => {
          if (img.parentNode === box) box.removeChild(img);
          if (!box.firstChild) {
            box.appendChild(make('span', 'fde-wiki__thumb-fallback', (row.title || 'W').charAt(0).toUpperCase()));
          }
        });
        box.appendChild(img);
      } else {
        box.appendChild(make('span', 'fde-wiki__thumb-fallback', (row.title || 'W').charAt(0).toUpperCase()));
      }
      return box;
    }

    function renderResultCard(row) {
      const card = make('article', 'fde-card fde-wiki__card');
      const isSelected = local.preview && local.preview.title === row.title;
      if (isSelected) card.classList.add('is-selected');

      const content = make('div', 'fde-card__content');
      content.appendChild(renderThumb(row));

      const body = make('div', 'fde-card__body');
      const eyebrow = make('div', 'fde-card__eyebrow');
      eyebrow.appendChild(make('span', 'fde-card__source', (row.lang || local.lang) + '.wikipedia.org'));
      const words = formatWords(row.wordcount);
      if (words) {
        eyebrow.appendChild(make('span', 'fde-card__sep', '·'));
        eyebrow.appendChild(make('span', null, words));
      }
      body.appendChild(eyebrow);

      const h3 = make('h3', 'fde-card__title');
      const titleBtn = make('button', 'fde-card__title-btn', row.title || 'Untitled article');
      titleBtn.type = 'button';
      titleBtn.addEventListener('click', () => void openPreview(row));
      h3.appendChild(titleBtn);
      body.appendChild(h3);

      if (row.extract) {
        body.appendChild(make('p', 'fde-card__abstract', row.extract));
      }

      if (Array.isArray(row.categories) && row.categories.length) {
        const chips = make('ul', 'fde-card__keywords');
        chips.setAttribute('aria-label', 'Categories');
        for (const cat of row.categories.slice(0, 4)) {
          chips.appendChild(make('li', 'fde-card__chip', cat));
        }
        body.appendChild(chips);
      }

      const actionsBar = make('div', 'fde-card__actions');
      const previewBtn = make('button', 'fde-card__action', isSelected ? 'Previewing' : 'Preview');
      previewBtn.type = 'button';
      previewBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      previewBtn.addEventListener('click', () => void openPreview(row));
      actionsBar.appendChild(previewBtn);

      const importedId = local.imported[row.title];
      if (importedId) {
        const readBtn = make('button', 'fde-card__action fde-card__action--primary', 'Open in Reader');
        readBtn.type = 'button';
        readBtn.addEventListener('click', () => openInReader(importedId));
        actionsBar.appendChild(readBtn);
      } else {
        const isImporting = local.importingTitle === row.title;
        const importBtn = make('button', 'fde-card__action fde-card__action--primary', isImporting ? 'Importing PDF…' : 'Import as PDF');
        importBtn.type = 'button';
        importBtn.disabled = Boolean(local.importingTitle);
        importBtn.addEventListener('click', () => void importArticle(row));
        actionsBar.appendChild(importBtn);
      }

      const url = safeHttpUrl(row.url);
      if (url) {
        const browserBtn = make('button', 'fde-card__action', 'Open in Web Browser');
        browserBtn.type = 'button';
        browserBtn.addEventListener('click', () => openInBrowser(url));
        actionsBar.appendChild(browserBtn);
      }

      body.appendChild(actionsBar);
      content.appendChild(body);
      card.appendChild(content);
      return card;
    }

    function renderPreview() {
      clear(previewCol);
      const pv = local.preview;
      if (!pv) {
        const empty = make('div', 'fde-wiki__preview-empty');
        empty.appendChild(make('h3', 'fde-wiki__preview-title', 'Article preview'));
        empty.appendChild(make('p', 'fde-ws__note', 'Select any Wikipedia result to read its summary, inspect its sections outline, open it in the Web Browser, or import the complete article as a PDF.'));
        previewCol.appendChild(empty);
        return;
      }

      if (pv.loading) {
        previewCol.appendChild(make('p', 'fde-ws__note', 'Loading “' + pv.title + '”…'));
        return;
      }

      if (pv.error) {
        previewCol.appendChild(make('h3', 'fde-wiki__preview-title', pv.title));
        previewCol.appendChild(make('p', 'fde-ws__error', pv.error));
        return;
      }

      const headBox = make('div', 'fde-wiki__preview-head');
      headBox.appendChild(make('span', 'fde-card__source', (pv.lang || local.lang) + '.wikipedia.org'));
      headBox.appendChild(make('h3', 'fde-wiki__preview-title', pv.title));

      const metaBits = [];
      if (pv.textLength) metaBits.push(Number(pv.textLength).toLocaleString('en-US') + ' characters');
      if (pv.wordcount) metaBits.push(formatWords(pv.wordcount));
      if (metaBits.length) headBox.appendChild(make('p', 'fde-wiki__preview-meta', metaBits.join(' · ')));

      const sourceUrl = safeHttpUrl(pv.url);
      if (sourceUrl) {
        const linkBtn = make('button', 'fde-wiki__source-link', sourceUrl);
        linkBtn.type = 'button';
        linkBtn.title = 'Open article in Web Browser';
        linkBtn.addEventListener('click', () => openInBrowser(sourceUrl));
        headBox.appendChild(linkBtn);
      }
      previewCol.appendChild(headBox);

      // Action bar inside preview
      const pvActions = make('div', 'fde-wiki__preview-actions');
      const importedId = local.imported[pv.title];
      if (importedId) {
        const readBtn = make('button', 'fde-search__submit', 'Open in Reader');
        readBtn.type = 'button';
        readBtn.addEventListener('click', () => openInReader(importedId));
        pvActions.appendChild(readBtn);
      } else {
        const isImporting = local.importingTitle === pv.title;
        const impBtn = make('button', 'fde-search__submit', isImporting ? 'Importing PDF…' : 'Import as PDF');
        impBtn.type = 'button';
        impBtn.disabled = Boolean(local.importingTitle);
        impBtn.addEventListener('click', () => void importArticle({ title: pv.title, lang: pv.lang || local.lang }));
        pvActions.appendChild(impBtn);
      }
      if (sourceUrl) {
        const webBtn = make('button', 'fde-card__action', 'Open in Web Browser');
        webBtn.type = 'button';
        webBtn.addEventListener('click', () => openInBrowser(sourceUrl));
        pvActions.appendChild(webBtn);
      }
      const closeBtn = make('button', 'fde-card__action', 'Close');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        local.preview = null;
        render();
      });
      pvActions.appendChild(closeBtn);
      previewCol.appendChild(pvActions);

      const parsed = parseArticleSections(pv.preview || '');
      const textWrap = make('div', 'fde-wiki__preview-body');

      // Sections TOC
      if (parsed.sections.length) {
        const toc = make('nav', 'fde-wiki__toc');
        toc.setAttribute('aria-label', 'Article sections');
        toc.appendChild(make('h4', 'fde-wiki__toc-title', 'Sections in preview'));
        const tocList = make('ul', 'fde-wiki__toc-list');
        for (const sec of parsed.sections) {
          const li = make('li', 'fde-wiki__toc-item fde-wiki__toc-item--l' + sec.level);
          const btn = make('button', 'fde-wiki__toc-link', sec.title);
          btn.type = 'button';
          btn.addEventListener('click', () => {
            const target = textWrap.querySelector('[data-wiki-sec="' + sec.id + '"]');
            if (target && typeof target.scrollIntoView === 'function') {
              target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          });
          li.appendChild(btn);
          tocList.appendChild(li);
        }
        toc.appendChild(tocList);
        previewCol.appendChild(toc);
      }

      // Summary / sections text
      for (const block of parsed.blocks) {
        if (block.type === 'heading') {
          const h = make('h4', 'fde-wiki__section-heading', block.title);
          h.setAttribute('data-wiki-sec', block.id);
          textWrap.appendChild(h);
        } else {
          const paras = block.text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
          for (const para of paras) {
            textWrap.appendChild(make('p', 'fde-wiki__paragraph', para));
          }
        }
      }
      if (pv.textLength && pv.preview && pv.preview.length < pv.textLength) {
        textWrap.appendChild(make('p', 'fde-ws__note', 'Preview shows the first ' + pv.preview.length.toLocaleString('en-US') + ' characters. “Import as PDF” renders the full ' + pv.textLength.toLocaleString('en-US') + '-character article.'));
      }
      previewCol.appendChild(textWrap);
    }

    function render() {
      if (destroyed) return;
      if (document.activeElement !== input && input.value !== local.query) {
        input.value = local.query;
      }
      if (langSelect.value !== local.lang) langSelect.value = local.lang;

      if (local.results) {
        metaLabel.textContent = local.results.length + ' article' + (local.results.length === 1 ? '' : 's')
          + (local.tookMs ? ' · ' + local.tookMs + ' ms' : '');
      } else {
        metaLabel.textContent = 'MediaWiki API';
      }

      statusLine.textContent = local.loading
        ? 'Searching Wikipedia…'
        : (local.statusNotice || '');
      statusLine.className = local.error ? 'fde-ws__status is-error' : 'fde-ws__status';

      clear(resultsCol);
      if (local.error) {
        resultsCol.appendChild(make('p', 'fde-ws__error', local.error));
      } else if (local.loading) {
        resultsCol.appendChild(make('p', 'fde-ws__note', 'Searching ' + local.lang + '.wikipedia.org…'));
      } else if (Array.isArray(local.results)) {
        if (!local.results.length) {
          resultsCol.appendChild(make('p', 'fde-ws__note', 'No Wikipedia articles matched “' + local.query + '”.'));
        } else {
          const list = make('div', 'fde-wiki__list');
          for (const row of local.results) list.appendChild(renderResultCard(row));
          resultsCol.appendChild(list);
        }
      } else {
        resultsCol.appendChild(make('p', 'fde-ws__note', 'Enter a topic above to search Wikipedia, preview sections, or import full articles as PDFs.'));
      }

      renderPreview();
    }

    input.addEventListener('input', () => {
      local.query = input.value;
    });
    langSelect.addEventListener('change', () => {
      local.lang = langSelect.value || 'en';
      if (local.query.trim().length >= 2) void runSearch(local.query);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void runSearch();
    });

    function update(view) {
      if (destroyed) return;
      const snapshot = view || (stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {}) || {};
      const globalText = snapshot.query && typeof snapshot.query.text === 'string' ? snapshot.query.text : '';
      if (globalText !== lastGlobalQuery) {
        lastGlobalQuery = globalText;
        local.query = globalText;
        if (document.activeElement !== input) input.value = globalText;
      }
      if (snapshot.workspace === 'wikipedia') {
        const trimmed = local.query.trim();
        if (trimmed.length >= 2 && trimmed !== lastAutoSearched && !local.loading) {
          void runSearch(trimmed);
          return;
        }
      }
      render();
    }

    update(stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {});

    return {
      el,
      update,
      search: (term) => runSearch(term),
      destroy() {
        destroyed = true;
        searchSeq += 1;
        previewSeq += 1;
      }
    };
  }

  return { createWikipediaPane, parseArticleSections };
});
