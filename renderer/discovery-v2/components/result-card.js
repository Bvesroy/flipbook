/* ============================================================================
   Discovery v2 — result card.

   Pure presentation of one UnifiedDocument (contract section 1). All text goes
   through textContent; nothing is interpolated into HTML. Availability is
   reported from the document, never inferred or fabricated.
   Supports opts.variant: 'card' (default editorial card) | 'compact' (dense row).
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createResultCard = api.createResultCard;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  let serial = 0;

  const AVAILABILITY = {
    open_access: 'Open access',
    preview: 'Preview',
    licensed: 'Licensed',
    restricted: 'Restricted',
    unknown: 'External'
  };

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function actionFrom(target, rootEl) {
    let node = target;
    while (node && node !== rootEl) {
      if (node.getAttribute && node.getAttribute('data-fde-action')) return { el: node, name: node.getAttribute('data-fde-action') };
      node = node.parentNode;
    }
    return null;
  }

  function sourceCategoryOf(doc) {
    const src = String((doc && doc.source) || '').toLowerCase();
    const cat = String((doc && doc.sourceCategory) || '').toLowerCase();
    if (src === 'library' || src === 'local' || src === 'flipbook' || cat === 'library' || cat === 'local') return 'library';
    if (src === 'wikipedia' || src === 'wikisource' || src === 'wikinews' || cat === 'encyclopedia' || cat === 'reference' || cat === 'wiki') return 'wiki';
    if (src.includes('annas') || src.includes('openlib') || src === 'gutenberg' || src === 'openlibrary' || src === 'libgen' || src === 'zlib' || cat === 'books') return 'books';
    if (src === 'arxiv' || src === 'arxiv-papers' || src === 'pubmed' || src === 'semanticscholar' || src === 'semantic-scholar' || src === 'openalex' || src === 'crossref' || src === 'europepmc' || src === 'doaj' || cat === 'scientific' || cat === 'academic') return 'academic';
    return 'web';
  }

  function formatAuthors(authors, maxCount) {
    if (!Array.isArray(authors) || !authors.length) return { text: '', full: '' };
    const list = authors.map((a) => (a && a.name) || (typeof a === 'string' ? a : '')).filter(Boolean);
    if (!list.length) return { text: '', full: '' };
    const full = list.join(', ');
    if (maxCount && list.length > maxCount) {
      return { text: list.slice(0, maxCount).join(', ') + ' +' + (list.length - maxCount) + ' more', full };
    }
    return { text: full, full };
  }

  function formatsOf(doc) {
    return Array.isArray(doc && doc.fileFormats) ? doc.fileFormats.filter(Boolean).map((f) => String(f).toUpperCase()) : [];
  }

  function availabilityKeyOf(doc) {
    if (!doc) return 'unknown';
    if (doc.openAccess === true || doc.availability === 'open_access') return 'open_access';
    if (doc.availability && AVAILABILITY[doc.availability]) return doc.availability;
    return 'unknown';
  }

  function availabilityOf(doc) {
    return AVAILABILITY[availabilityKeyOf(doc)] || AVAILABILITY.unknown;
  }

  function canDownload(doc) {
    return Boolean(doc && doc.downloadUrl && (doc.openAccess === true || doc.availability === 'open_access'));
  }

  function canPreview(doc) {
    return Boolean(doc && (doc.previewUrl || (doc.availability === 'preview' && doc.url)));
  }

  function identifierOf(doc) {
    if (!doc) return null;
    const ids = doc.identifiers || {};
    if (doc.doi || ids.doi) return 'DOI: ' + (doc.doi || ids.doi);
    if (ids.arxiv || doc.arxivId) return 'arXiv: ' + (ids.arxiv || doc.arxivId);
    if (ids.pmid) return 'PMID: ' + ids.pmid;
    if (ids.md5) return 'MD5: ' + String(ids.md5).slice(0, 10);
    if (doc.isbn || ids.isbn) return 'ISBN: ' + (doc.isbn || ids.isbn);
    return null;
  }

  function urlOf(doc) {
    return (doc && (doc.url || doc.sourceUrl || doc.previewUrl)) || null;
  }

  function buildCover(doc, title, category) {
    const wrap = make('div', 'fde-card__cover fde-card__cover--' + category);
    const url = doc && doc.thumbnailUrl;
    const monogram = (title || '?').trim().charAt(0).toUpperCase() || '?';
    if (url && typeof url === 'string' && /^(https?:|data:image\/)/i.test(url)) {
      const img = make('img', 'fde-card__cover-img');
      img.setAttribute('src', url);
      img.setAttribute('alt', 'Cover for ' + title);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('referrerpolicy', 'no-referrer');
      const fallback = make('span', 'fde-card__cover-letter', monogram);
      img.addEventListener('error', () => {
        if (img.parentNode === wrap) wrap.removeChild(img);
        if (!wrap.firstChild) wrap.appendChild(fallback);
      });
      wrap.appendChild(img);
    } else {
      wrap.appendChild(make('span', 'fde-card__cover-letter', monogram));
      const plateTag = make('span', 'fde-card__cover-kind', (doc && (doc.kind || doc.source)) || 'doc');
      wrap.appendChild(plateTag);
    }
    return wrap;
  }

  function makeActionBtn(actionId, label, variantClass) {
    const button = make('button', 'fde-card__action' + (variantClass ? ' ' + variantClass : ''), label);
    button.setAttribute('type', 'button');
    button.setAttribute('data-fde-action', actionId);
    return button;
  }

  /**
   * @param {object} opts
   * @param {object} opts.doc             UnifiedDocument
   * @param {string} [opts.variant]       'card' | 'compact'
   * @param {object} [opts.actions]       event sink / actions object
   */
  function createResultCard(opts) {
    const options = opts || {};
    let current = options.doc || options.document || {};
    let variant = options.variant === 'compact' ? 'compact' : 'card';
    const actions = options.actions || {};
    const uid = 'fde-card-title-' + (++serial);
    const abstractId = 'fde-card-abstract-' + serial;
    let saved = false;
    let abstractExpanded = false;

    const el = make('article', variant === 'compact' ? 'fde-card fde-card--compact' : 'fde-card');
    el.setAttribute('aria-labelledby', uid);
    const content = make('div', 'fde-card__content');
    el.appendChild(content);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }

    function renderCompact(doc, category, title) {
      el.className = 'fde-card fde-card--compact';
      const row = make('div', 'fde-card__compact-row');

      const sourceBadge = make('span', 'fde-card__source fde-card__source--' + category, doc.sourceName || doc.source || 'Source');
      row.appendChild(sourceBadge);

      const main = make('div', 'fde-card__compact-main');
      const heading = make('h3', 'fde-card__title fde-card__title--compact');
      const titleButton = make('button', 'fde-card__title-btn', title);
      titleButton.setAttribute('id', uid);
      titleButton.setAttribute('type', 'button');
      titleButton.setAttribute('data-fde-action', 'selectResult');
      heading.appendChild(titleButton);
      main.appendChild(heading);

      const authors = formatAuthors(doc.authors, 3);
      if (authors.text) {
        const authEl = make('span', 'fde-card__authors fde-card__authors--inline', authors.text);
        authEl.setAttribute('title', authors.full);
        main.appendChild(authEl);
      }
      row.appendChild(main);

      const stats = make('div', 'fde-card__compact-stats');
      if (doc.year != null) stats.appendChild(make('span', 'fde-card__year', String(doc.year)));
      if (Number.isFinite(doc.citationCount)) {
        stats.appendChild(make('span', 'fde-card__citations', String(doc.citationCount) + ' cit.'));
      }
      const availKey = availabilityKeyOf(doc);
      if (availKey !== 'unknown') {
        const badge = make('span', 'fde-card__badge fde-card__badge--' + availKey, availabilityOf(doc));
        stats.appendChild(badge);
      }
      row.appendChild(stats);

      const bar = make('div', 'fde-card__actions fde-card__actions--compact');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Result actions');
      const openUrl = urlOf(doc);
      if (openUrl) bar.appendChild(makeActionBtn('openInBrowser', 'Browser', 'fde-card__action--primary'));
      else if (canPreview(doc)) bar.appendChild(makeActionBtn('preview', 'Preview', 'fde-card__action--primary'));
      if (canDownload(doc)) bar.appendChild(makeActionBtn('download', 'Download', ''));
      else if (doc.source !== 'library') bar.appendChild(makeActionBtn('import', 'Import', ''));
      const saveBtn = makeActionBtn('bookmark', saved ? 'Saved' : 'Save', saved ? 'is-saved' : '');
      saveBtn.setAttribute('aria-pressed', String(saved));
      bar.appendChild(saveBtn);
      bar.appendChild(makeActionBtn('askAssistant', 'Ask AI', ''));
      bar.appendChild(makeActionBtn('exploreConnections', 'Graph', ''));
      row.appendChild(bar);

      content.appendChild(row);
    }

    function renderCard(doc, category, title) {
      el.className = 'fde-card';
      const body = make('div', 'fde-card__body');
      content.appendChild(buildCover(doc, title, category));
      content.appendChild(body);

      const eyebrow = make('div', 'fde-card__eyebrow');
      const sourceBadge = make('span', 'fde-card__source fde-card__source--' + category, doc.sourceName || doc.source || 'Unknown source');
      eyebrow.appendChild(sourceBadge);
      eyebrow.appendChild(make('span', 'fde-card__kind', doc.kind || 'document'));
      if (doc.year != null) eyebrow.appendChild(make('span', 'fde-card__year', String(doc.year)));
      const availKey = availabilityKeyOf(doc);
      if (availKey !== 'unknown') {
        const badge = make('span', 'fde-card__badge fde-card__badge--' + availKey, availabilityOf(doc));
        badge.setAttribute('role', 'status');
        badge.setAttribute('aria-label', 'Availability: ' + availabilityOf(doc));
        eyebrow.appendChild(badge);
      }
      body.appendChild(eyebrow);

      const heading = make('h3', 'fde-card__title');
      const titleButton = make('button', 'fde-card__title-btn', title);
      titleButton.setAttribute('id', uid);
      titleButton.setAttribute('type', 'button');
      titleButton.setAttribute('data-fde-action', 'selectResult');
      heading.appendChild(titleButton);
      body.appendChild(heading);

      if (doc.subtitle) body.appendChild(make('p', 'fde-card__subtitle', doc.subtitle));

      const authors = formatAuthors(doc.authors, 4);
      if (authors.text) {
        const authorsEl = make('p', 'fde-card__authors', authors.text);
        if (authors.full !== authors.text) authorsEl.setAttribute('title', authors.full);
        body.appendChild(authorsEl);
      }

      const abstractText = doc.abstract || doc.description || '';
      if (abstractText) {
        const abstract = make('p', abstractExpanded ? 'fde-card__abstract is-expanded' : 'fde-card__abstract', abstractText);
        abstract.setAttribute('id', abstractId);
        body.appendChild(abstract);
        if (abstractText.length > 180) {
          const more = make('button', 'fde-card__more', abstractExpanded ? 'Show less' : 'Expand abstract');
          more.setAttribute('type', 'button');
          more.setAttribute('data-fde-action', 'toggleAbstract');
          more.setAttribute('aria-expanded', String(abstractExpanded));
          more.setAttribute('aria-controls', abstractId);
          body.appendChild(more);
        }
      }

      const rawKeywords = Array.isArray(doc.keywords) && doc.keywords.length ? doc.keywords : (Array.isArray(doc.subjects) ? doc.subjects : []);
      const keywords = rawKeywords.filter(Boolean);
      if (keywords.length) {
        const list = make('ul', 'fde-card__keywords');
        list.setAttribute('aria-label', 'Topics');
        keywords.slice(0, 5).forEach((word) => list.appendChild(make('li', 'fde-card__chip', word)));
        if (keywords.length > 5) list.appendChild(make('li', 'fde-card__chip fde-card__chip--more', '+' + (keywords.length - 5)));
        body.appendChild(list);
      }

      const metaItems = [];
      if (Number.isFinite(doc.citationCount)) metaItems.push(String(doc.citationCount) + ' citations');
      const fmts = formatsOf(doc);
      if (fmts.length) metaItems.push(fmts.join(' · '));
      const ident = identifierOf(doc);
      if (ident) metaItems.push(ident);
      if (doc.license) metaItems.push(String(doc.license));

      if (metaItems.length) {
        const meta = make('div', 'fde-card__meta');
        metaItems.forEach((item) => meta.appendChild(make('span', 'fde-card__meta-item', item)));
        body.appendChild(meta);
      }

      const bar = make('div', 'fde-card__actions');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Result actions');

      const openUrl = urlOf(doc);
      if (canPreview(doc)) {
        bar.appendChild(makeActionBtn('preview', 'Preview', openUrl ? '' : 'fde-card__action--primary'));
      }
      if (openUrl) {
        bar.appendChild(makeActionBtn('openInBrowser', 'Open in Browser', 'fde-card__action--primary'));
      }
      if (doc.url || doc.sourceUrl) {
        bar.appendChild(makeActionBtn('readOnline', 'External', ''));
      }
      if (canDownload(doc)) {
        bar.appendChild(makeActionBtn('download', 'Download', ''));
      }
      if (doc.source !== 'library') {
        bar.appendChild(makeActionBtn('import', 'Import', ''));
      }
      const saveBtn = makeActionBtn('bookmark', saved ? 'Saved' : 'Save', saved ? 'is-saved' : '');
      saveBtn.setAttribute('aria-pressed', String(saved));
      bar.appendChild(saveBtn);
      bar.appendChild(makeActionBtn('askAssistant', 'Ask AI', ''));
      bar.appendChild(makeActionBtn('exploreConnections', 'Graph', ''));
      bar.appendChild(makeActionBtn('findSimilar', 'Similar', ''));

      body.appendChild(bar);
    }

    function render() {
      const doc = current || {};
      const title = doc.title || 'Untitled result';
      const category = sourceCategoryOf(doc);
      clear(content);
      el.setAttribute('data-fde-id', String(doc.id || doc.fingerprint || ''));
      el.setAttribute('data-fde-category', category);
      el.setAttribute('data-fde-variant', variant);

      if (variant === 'compact') renderCompact(doc, category, title);
      else renderCard(doc, category, title);
    }

    function dispatchAction(name, hitEl) {
      const doc = current || {};
      if (name === 'toggleAbstract') {
        abstractExpanded = !abstractExpanded;
        const abstract = el.querySelector ? el.querySelector('.fde-card__abstract') : null;
        if (abstract) {
          hitEl.setAttribute('aria-expanded', String(abstractExpanded));
          hitEl.textContent = abstractExpanded ? 'Show less' : 'Expand abstract';
          abstract.className = abstractExpanded ? 'fde-card__abstract is-expanded' : 'fde-card__abstract';
        } else {
          render();
        }
        return;
      }

      if (name === 'selectResult') {
        if (typeof actions.selectResult === 'function') actions.selectResult(doc.id || doc.fingerprint || doc.title || null, doc);
        emit('selectResult', doc);
        return;
      }
      if (name === 'openInBrowser') {
        const targetUrl = urlOf(doc);
        if (typeof actions.openInBrowser === 'function' && targetUrl) actions.openInBrowser(targetUrl);
        emit('openInBrowser', doc);
        return;
      }
      if (name === 'readOnline') {
        if (typeof actions.readOnline === 'function') actions.readOnline(doc);
        emit('readOnline', doc);
        return;
      }
      if (name === 'preview') {
        if (typeof actions.preview === 'function') actions.preview(doc);
        emit('preview', doc);
        return;
      }
      if (name === 'import') {
        if (typeof actions.importDocument === 'function') actions.importDocument(doc);
        emit('import', doc);
        return;
      }
      if (name === 'download') {
        if (typeof actions.enqueueDownload === 'function') actions.enqueueDownload(doc);
        else if (typeof actions.download === 'function') actions.download(doc);
        emit('download', doc);
        return;
      }
      if (name === 'bookmark') {
        saved = !saved;
        hitEl.setAttribute('aria-pressed', String(saved));
        hitEl.textContent = saved ? 'Saved' : 'Save';
        hitEl.className = 'fde-card__action' + (saved ? ' is-saved' : '');
        if (typeof actions.bookmark === 'function') actions.bookmark(doc);
        emit('bookmark', doc);
        return;
      }
      if (name === 'askAssistant') {
        if (typeof actions.askAssistant === 'function') actions.askAssistant(doc);
        emit('askAssistant', doc);
        return;
      }
      if (name === 'exploreConnections' || name === 'findSimilar') {
        if (typeof actions.emit === 'function') emit(name, doc);
        else if (typeof actions[name] === 'function') actions[name](doc);
        return;
      }
      emit(name, doc);
    }

    function onClick(event) {
      const hit = actionFrom(event.target || null, el);
      if (!hit) return;
      const disabled = hit.el.disabled === true || (hit.el.getAttribute && hit.el.getAttribute('disabled') !== null);
      if (disabled && hit.name !== 'toggleAbstract') return;
      dispatchAction(hit.name, hit.el);
    }

    el.addEventListener('click', onClick);
    render();

    return {
      el,
      get document() { return current; },
      update(next) {
        if (next && typeof next === 'object' && (next.doc || next.document || next.variant)) {
          if (next.variant === 'compact' || next.variant === 'card') variant = next.variant;
          current = next.doc || next.document || current;
        } else {
          current = next || {};
        }
        render();
      },
      destroy() {
        el.removeEventListener('click', onClick);
        clear(content);
      }
    };
  }

  return { createResultCard, AVAILABILITY, canDownload, sourceCategoryOf };
});
