/* ============================================================================
   Discovery v2 — result card.

   Pure presentation of one UnifiedDocument (contract section 1). All text goes
   through textContent; nothing is interpolated into HTML. Availability is
   reported from the document, never inferred or fabricated: a download button
   is enabled only when a legal download URL exists.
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

  const ACTIONS = [
    { id: 'preview', label: 'Preview' },
    { id: 'readOnline', label: 'Read online' },
    { id: 'import', label: 'Import' },
    { id: 'download', label: 'Download' },
    { id: 'bookmark', label: 'Bookmark' },
    { id: 'addToCollection', label: 'Add to collection' },
    { id: 'addToReadingList', label: 'Add to reading list' },
    { id: 'exploreConnections', label: 'Explore connections' },
    { id: 'findSimilar', label: 'Find similar' }
  ];

  const AVAILABILITY = {
    open_access: 'Open access',
    preview: 'Preview available',
    licensed: 'Licensed access',
    restricted: 'Restricted access',
    unknown: 'Availability unknown'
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

  function names(authors) {
    if (!Array.isArray(authors) || !authors.length) return 'Authors not listed';
    return authors.map((a) => (a && a.name) || (typeof a === 'string' ? a : '')).filter(Boolean).join(', ') || 'Authors not listed';
  }

  function formatsOf(doc) {
    return Array.isArray(doc.fileFormats) ? doc.fileFormats.filter(Boolean) : [];
  }

  function availabilityOf(doc) {
    const key = doc.availability || 'unknown';
    return AVAILABILITY[key] || (doc.openAccess ? AVAILABILITY.open_access : AVAILABILITY.unknown);
  }

  function canDownload(doc) {
    return Boolean(doc && doc.downloadUrl && (doc.openAccess === true || doc.availability === 'open_access'));
  }

  function canPreview(doc) {
    return Boolean(doc && (doc.previewUrl || (doc.availability === 'preview' && doc.url)));
  }

  function buildCover(doc, title) {
    const wrap = make('div', 'fde-card__cover');
    const url = doc.thumbnailUrl;
    if (url && typeof url === 'string' && /^(https?:|data:image\/)/i.test(url)) {
      const img = make('img', 'fde-card__cover-img');
      img.setAttribute('src', url);
      img.setAttribute('alt', 'Cover for ' + title);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('referrerpolicy', 'no-referrer');
      const fallback = make('span', 'fde-card__cover-letter', (title || '?').trim().charAt(0).toUpperCase() || '?');
      img.addEventListener('error', () => {
        if (img.parentNode === wrap) wrap.removeChild(img);
        if (!wrap.firstChild) wrap.appendChild(fallback);
      });
      wrap.appendChild(img);
    } else {
      wrap.appendChild(make('span', 'fde-card__cover-letter', (title || '?').trim().charAt(0).toUpperCase() || '?'));
    }
    return wrap;
  }

  /**
   * @param {object} opts
   * @param {object} opts.doc             UnifiedDocument
   * @param {object} [opts.actions]       event sink; emits action id -> document
   */
  function createResultCard(opts) {
    const options = opts || {};
    let current = options.doc || options.document || {};
    const actions = options.actions || {};
    const uid = 'fde-card-title-' + (++serial);
    const abstractId = 'fde-card-abstract-' + serial;
    const el = make('article', 'fde-card');
    el.setAttribute('aria-labelledby', uid);
    const content = make('div', 'fde-card__content');
    el.appendChild(content);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }

    function render() {
      const doc = current || {};
      const title = doc.title || 'Untitled result';
      clear(content);
      el.setAttribute('data-fde-id', String(doc.id || doc.fingerprint || ''));

      const body = make('div', 'fde-card__body');
      content.appendChild(buildCover(doc, title));
      content.appendChild(body);

      const eyebrow = make('div', 'fde-card__eyebrow');
      eyebrow.appendChild(make('span', 'fde-card__source', doc.sourceName || doc.source || 'Unknown source'));
      eyebrow.appendChild(make('span', 'fde-card__sep', '·'));
      eyebrow.appendChild(make('span', 'fde-card__kind', doc.kind || 'document'));
      eyebrow.appendChild(make('span', 'fde-card__sep', '·'));
      eyebrow.appendChild(make('span', 'fde-card__year', doc.year == null ? 'Year unknown' : String(doc.year)));
      body.appendChild(eyebrow);

      const heading = make('h3', 'fde-card__title');
      const titleButton = make('button', 'fde-card__title-btn', title);
      titleButton.setAttribute('id', uid);
      titleButton.setAttribute('type', 'button');
      titleButton.setAttribute('data-fde-action', 'selectResult');
      heading.appendChild(titleButton);
      body.appendChild(heading);

      if (doc.subtitle) body.appendChild(make('p', 'fde-card__subtitle', doc.subtitle));
      body.appendChild(make('p', 'fde-card__authors', names(doc.authors)));

      const abstractText = doc.abstract || doc.description || 'No abstract available.';
      const abstract = make('p', 'fde-card__abstract', abstractText);
      abstract.setAttribute('id', abstractId);
      body.appendChild(abstract);
      if (abstractText.length > 320) {
        const more = make('button', 'fde-card__more', 'Show full abstract');
        more.setAttribute('type', 'button');
        more.setAttribute('data-fde-action', 'toggleAbstract');
        more.setAttribute('aria-expanded', 'false');
        more.setAttribute('aria-controls', abstractId);
        body.appendChild(more);
      }

      const keywords = Array.isArray(doc.keywords) ? doc.keywords.filter(Boolean) : [];
      if (keywords.length) {
        const list = make('ul', 'fde-card__keywords');
        list.setAttribute('aria-label', 'Keywords');
        keywords.slice(0, 8).forEach((word) => list.appendChild(make('li', 'fde-card__chip', word)));
        if (keywords.length > 8) list.appendChild(make('li', 'fde-card__chip', '+' + (keywords.length - 8)));
        body.appendChild(list);
      }

      const meta = make('div', 'fde-card__meta');
      const fmts = formatsOf(doc);
      meta.appendChild(make('span', 'fde-card__meta-item', fmts.length ? 'Formats: ' + fmts.join(', ') : 'Format not listed'));
      const citations = Number.isFinite(doc.citationCount) ? String(doc.citationCount) + ' citations' : 'Citations not reported';
      meta.appendChild(make('span', 'fde-card__meta-item', citations));
      meta.appendChild(make('span', 'fde-card__meta-item', availabilityOf(doc)));
      body.appendChild(meta);

      if (doc.openAccess === true || doc.availability === 'open_access') {
        const badge = make('span', 'fde-card__badge', 'Open access');
        badge.setAttribute('role', 'status');
        badge.setAttribute('aria-label', 'Availability: Open access');
        body.appendChild(badge);
      }

      const bar = make('div', 'fde-card__actions');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Result actions');
      for (const action of ACTIONS) {
        const button = make('button', 'fde-card__action', action.label);
        button.setAttribute('type', 'button');
        button.setAttribute('data-fde-action', action.id);
        let enabled = true;
        let reason = '';
        if (action.id === 'preview' && !canPreview(doc)) { enabled = false; reason = 'No preview URL reported.'; }
        if (action.id === 'readOnline' && !(doc.url || doc.sourceUrl)) { enabled = false; reason = 'No source link reported.'; }
        if (action.id === 'download' && !canDownload(doc)) { enabled = false; reason = 'No authorized download is available.'; }
        if (!enabled) {
          button.setAttribute('disabled', 'disabled');
          button.setAttribute('title', reason);
          button.setAttribute('aria-label', action.label + '. Unavailable: ' + reason);
        }
        bar.appendChild(button);
      }
      body.appendChild(bar);
    }

    function onClick(event) {
      const hit = actionFrom(event.target || null, el);
      if (!hit) return;
      const disabled = hit.el.disabled === true || (hit.el.getAttribute && hit.el.getAttribute('disabled') !== null);
      if (disabled && hit.name !== 'toggleAbstract') return;
      if (hit.name === 'toggleAbstract') {
        const abstract = el.querySelector ? el.querySelector('.fde-card__abstract') : null;
        if (abstract && abstract.parentNode) {
          const expanded = hit.el.getAttribute('aria-expanded') === 'true';
          hit.el.setAttribute('aria-expanded', String(!expanded));
          hit.el.textContent = expanded ? 'Show full abstract' : 'Show less';
          abstract.className = expanded ? 'fde-card__abstract' : 'fde-card__abstract is-expanded';
        }
        return;
      }
      emit(hit.name, current);
    }

    el.addEventListener('click', onClick);
    render();

    return {
      el,
      get document() { return current; },
      update(next) {
        current = (next && (next.doc || next.document)) || next || {};
        render();
      },
      destroy() {
        el.removeEventListener('click', onClick);
        clear(content);
      }
    };
  }

  return { createResultCard, AVAILABILITY, canDownload };
});
