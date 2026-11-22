/* ============================================================================
   Library Explorer — renderer contract.

   Every view module in `renderer/explorer/views/` is written against this file
   and nothing else. A view gets a host element and a context, draws inside the
   host, and calls the context's `api` when the user acts. It does not call IPC,
   does not read `window.Store` directly, and does not know which section it is
   in beyond what the context says.

   The reason is testability: six views times three sections times a dozen
   actions is a lot of surface, and the only way to keep them agreeing about
   what a "move" or a "selected document" means is to make them agree on one
   object. `shell.js` builds that object; this file states its shape.
   ========================================================================== */
(() => {
  const SCOPES = [
    { id: 'offline', label: 'Offline', icon: 'download', hint: 'Documents stored on this Mac' },
    { id: 'cloud', label: 'Cloud', icon: 'cloud', hint: 'Documents in connected storage' },
    { id: 'all', label: 'All Files', icon: 'books', hint: 'Everything, from every source' }
  ];

  const VIEW_MODES = [
    { id: 'grid', label: 'Grid', icon: 'grid', shortcut: '1' },
    { id: 'list', label: 'List', icon: 'list', shortcut: '2' },
    { id: 'folders', label: 'Folders', icon: 'folder', shortcut: '3' },
    { id: 'categories', label: 'Categories', icon: 'tree', shortcut: '4' },
    { id: 'graph', label: 'Graph', icon: 'share', shortcut: '5' },
    { id: 'timeline', label: 'Timeline', icon: 'history', shortcut: '6' },
    { id: 'insights', label: 'Insights', icon: 'chart', shortcut: '7' }
  ];

  const SORT_KEYS = [
    { id: 'title', label: 'Name' },
    { id: 'author', label: 'Author' },
    { id: 'size', label: 'Size' },
    { id: 'added', label: 'Date Added' },
    { id: 'modified', label: 'Date Modified' },
    { id: 'opened', label: 'Last Read' },
    { id: 'published', label: 'Year' },
    { id: 'pages', label: 'Pages' },
    { id: 'progress', label: 'Progress' },
    { id: 'type', label: 'File Type' }
  ];

  const READING_STATES = ['unread', 'started', 'in-progress', 'completed', 'paused', 'archived'];
  const READING_LABELS = {
    unread: 'Unread',
    started: 'Started',
    'in-progress': 'In Progress',
    completed: 'Completed',
    paused: 'Paused',
    archived: 'Archived'
  };

  const SYNC_LABELS = {
    local: 'On this Mac',
    synced: 'Synced',
    pending: 'Pending',
    conflict: 'Conflict',
    'remote-only': 'Cloud only',
    error: 'Unavailable'
  };

  const DOC_TYPES = ['paper', 'book', 'note', 'document'];
  const DOC_TYPE_LABELS = { paper: 'Paper', book: 'Book', note: 'Note', document: 'Document' };

  /** Class names the shell owns. A section module may rely on them. */
  const CLASSES = {
    section: 'explorer__section',
    body: 'explorer__body',
    strip: 'explorer-strip',
    scroll: 'explorer-scroll',
    grid: 'explorer-grid',
    list: 'explorer-list',
    empty: 'explorer-empty',
    card: 'explorer-card',
    row: 'explorer-row',
    selected: 'is-selected',
    focused: 'is-focused',
    footer: 'explorer__footer'
  };

  const PROVIDER_LABELS = {
    'google-drive': 'Google Drive',
    dropbox: 'Dropbox',
    onedrive: 'OneDrive',
    icloud: 'iCloud Drive',
    arxiv: 'arXiv',
    web: 'Web'
  };

  /** Is this row available to read right now? */
  function isReadable(doc) {
    return doc && doc.syncState !== 'error';
  }

  /** Human label for where a document's bytes are. */
  function sourceLabel(doc) {
    if (!doc) return '';
    if (doc.scope === 'cloud') return PROVIDER_LABELS[doc.remoteProvider] || 'Cloud';
    if (doc.origin === 'linked') return 'Linked file';
    return 'On this Mac';
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = n;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[unit]}`;
  }

  /** "3 pages" / "312 pages" — plural without a dependency. */
  function plural(n, word) {
    const count = Number(n) || 0;
    return `${count} ${word}${count === 1 ? '' : 's'}`;
  }

  /** Relative day label used by the timeline and the "recently added" strips. */
  function relativeDay(value, now = new Date()) {
    if (!value) return '';
    const then = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(then.getTime())) return '';
    const days = Math.floor((now - then) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return `${days} days ago`;
    if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
    if (days < 365) return `${Math.floor(days / 30)} months ago`;
    return `${Math.floor(days / 365)} years ago`;
  }

  /** A progress bar element. Shared so every view draws progress identically. */
  function progressBar(value, { compact = false } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'explorer-progress' + (compact ? ' explorer-progress--compact' : '');
    const fill = document.createElement('span');
    fill.className = 'explorer-progress__fill';
    const pct = Math.max(0, Math.min(1, Number(value) || 0));
    fill.style.width = `${Math.round(pct * 100)}%`;
    wrap.appendChild(fill);
    wrap.setAttribute('role', 'progressbar');
    wrap.setAttribute('aria-valuemin', '0');
    wrap.setAttribute('aria-valuemax', '100');
    wrap.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
    return wrap;
  }

  /** A tiny labelled chip. Views use it for type, state and tags. */
  function chip(label, { className = '', title = null, icon = null } = {}) {
    const el = document.createElement('span');
    el.className = 'explorer-chip' + (className ? ` ${className}` : '');
    if (icon && window.Icons) el.appendChild(window.Icons.icon(icon, { size: 10 }));
    const text = document.createElement('span');
    text.textContent = label;
    el.appendChild(text);
    if (title) el.title = title;
    return el;
  }

  /** Consistent empty state, so no view invents its own wording. */
  function emptyState({ icon = 'books', title, body, action = null }) {
    const wrap = document.createElement('div');
    wrap.className = CLASSES.empty;
    if (window.Icons) {
      const mark = document.createElement('div');
      mark.className = 'explorer-empty__mark';
      mark.appendChild(window.Icons.icon(icon, { size: 22 }));
      wrap.appendChild(mark);
    }
    const h = document.createElement('h3');
    h.className = 'explorer-empty__title';
    h.textContent = title;
    wrap.appendChild(h);
    if (body) {
      const p = document.createElement('p');
      p.className = 'explorer-empty__body';
      p.textContent = body;
      wrap.appendChild(p);
    }
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--primary btn--sm';
      btn.textContent = action.label;
      btn.addEventListener('click', action.onClick);
      wrap.appendChild(btn);
    }
    return wrap;
  }

  /**
   * The thumbnail element for a document.
   *
   * Delegates to the library's cover element when it is available: one thumbnail
   * pipeline, one cache, one placeholder plate. The Explorer must look like the
   * rest of Flipbook, and re-implementing the cover would guarantee it drifts.
   */
  function coverFor(doc) {
    if (window.Library && typeof window.Library.coverEl === 'function') {
      try {
        return window.Library.coverEl(doc, { lazy: true });
      } catch (_) {
        /* fall through to the plain plate below */
      }
    }
    const wrap = document.createElement('div');
    wrap.className = 'book__cover';
    const plate = document.createElement('div');
    plate.className = 'book__plate';
    plate.textContent = String(doc.title || '').slice(0, 2);
    wrap.appendChild(plate);
    return wrap;
  }

  /**
   * Build a document card.
   *
   * Shared by the grid view and by any section that needs a card (smart
   * collections, All Files). `onActivate` opens, `onSelect` chooses. The caller
   * passes the selection state in, rather than the card reading a global, so a
   * card renders the same in a test.
   */
  function documentCard(doc, opts = {}) {
    const { selected = false, onActivate = null, onSelect = null, onMenu = null, draggable = true } = opts;
    const card = document.createElement('article');
    card.className = CLASSES.card + (selected ? ' ' + CLASSES.selected : '');
    card.dataset.id = String(doc.id);
    card.dataset.docUid = doc.docUid || '';
    card.tabIndex = 0;
    card.draggable = Boolean(draggable);
    card.setAttribute('role', 'option');
    card.setAttribute('aria-selected', String(Boolean(selected)));
    card.title = doc.title || '';

    card.appendChild(coverFor(doc));

    const body = document.createElement('div');
    body.className = 'explorer-card__body';

    const title = document.createElement('div');
    title.className = 'explorer-card__title';
    title.textContent = doc.title || 'Untitled';
    body.appendChild(title);

    if (doc.author) {
      const author = document.createElement('div');
      author.className = 'explorer-card__author';
      author.textContent = doc.author;
      body.appendChild(author);
    }

    const meta = document.createElement('div');
    meta.className = 'explorer-card__meta';
    meta.appendChild(chip(DOC_TYPE_LABELS[doc.docType] || 'Document', { className: 'explorer-chip--type' }));
    if (doc.year) meta.appendChild(chip(String(doc.year), { className: 'explorer-chip--quiet' }));
    if (doc.scope === 'cloud') meta.appendChild(chip(sourceLabel(doc), { className: 'explorer-chip--source', icon: 'cloud' }));
    if (doc.syncState === 'error') meta.appendChild(chip('Unavailable', { className: 'explorer-chip--danger', icon: 'info' }));
    body.appendChild(meta);

    if (doc.progress > 0) body.appendChild(progressBar(doc.progress));

    card.appendChild(body);

    card.addEventListener('click', (event) => {
      if (onSelect) onSelect(doc, event);
    });
    card.addEventListener('dblclick', () => {
      if (onActivate) onActivate(doc);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && onActivate) {
        event.preventDefault();
        onActivate(doc);
      }
      if (event.key === ' ' && onSelect) {
        event.preventDefault();
        onSelect(doc, { ...event, shiftKey: false, metaKey: true, additive: true });
      }
    });
    if (onMenu) {
      card.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        onMenu(doc, event);
      });
    }
    return card;
  }

  /**
   * Build a document row for the list view.
   *
   * `columns` is the ordered list of column ids the caller wants drawn, so the
   * list view can respect the user's column choices without a second renderer.
   * Column ids: title, author, type, size, pages, year, added, opened, progress,
   * source, tags.
   */
  function documentRow(doc, opts = {}) {
    const { selected = false, columns = [], onActivate = null, onSelect = null, onMenu = null } = opts;
    const row = document.createElement('div');
    row.className = CLASSES.row + (selected ? ' ' + CLASSES.selected : '');
    row.dataset.id = String(doc.id);
    row.dataset.docUid = doc.docUid || '';
    row.tabIndex = 0;
    row.draggable = true;
    row.setAttribute('role', 'row');
    row.setAttribute('aria-selected', String(Boolean(selected)));

    const cells = {
      title: () => {
        const cell = document.createElement('div');
        cell.className = 'explorer-row__cell explorer-row__cell--title';
        const thumb = document.createElement('div');
        thumb.className = 'explorer-row__thumb';
        thumb.appendChild(coverFor(doc));
        cell.appendChild(thumb);
        const text = document.createElement('div');
        text.className = 'explorer-row__titletext';
        const name = document.createElement('span');
        name.className = 'explorer-row__name';
        name.textContent = doc.title || 'Untitled';
        text.appendChild(name);
        if (doc.subcategory || doc.category) {
          const path = document.createElement('span');
          path.className = 'explorer-row__path';
          path.textContent = [doc.category, doc.subcategory].filter(Boolean).join(' › ');
          text.appendChild(path);
        }
        cell.appendChild(text);
        return cell;
      },
      author: () => textCell(doc.author || '—', 'author'),
      type: () => textCell(DOC_TYPE_LABELS[doc.docType] || '—', 'type'),
      size: () => textCell(formatBytes(doc.sizeBytes), 'size'),
      pages: () => textCell(doc.pageCount ? String(doc.pageCount) : '—', 'pages'),
      year: () => textCell(doc.year ? String(doc.year) : '—', 'year'),
      added: () => textCell(doc.addedAt ? relativeDay(doc.addedAt) : '—', 'added'),
      opened: () => textCell(doc.openedAt ? relativeDay(doc.openedAt) : 'Never', 'opened'),
      progress: () => {
        const cell = document.createElement('div');
        cell.className = 'explorer-row__cell explorer-row__cell--progress';
        cell.appendChild(progressBar(doc.progress, { compact: true }));
        const label = document.createElement('span');
        label.className = 'explorer-row__progresslabel';
        label.textContent = `${Math.round(doc.progress * 100)}%`;
        cell.appendChild(label);
        return cell;
      },
      source: () => textCell(sourceLabel(doc), 'source'),
      tags: () => {
        const cell = document.createElement('div');
        cell.className = 'explorer-row__cell explorer-row__cell--tags';
        for (const tag of (doc.tags || []).slice(0, 3)) cell.appendChild(chip(tag, { className: 'explorer-chip--tag' }));
        return cell;
      }
    };

    for (const id of columns) {
      const make = cells[id];
      row.appendChild(make ? make() : textCell('', id));
    }

    row.addEventListener('click', (event) => {
      if (onSelect) onSelect(doc, event);
    });
    row.addEventListener('dblclick', () => {
      if (onActivate) onActivate(doc);
    });
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && onActivate) {
        event.preventDefault();
        onActivate(doc);
      }
    });
    if (onMenu) {
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        onMenu(doc, event);
      });
    }
    return row;
  }

  function textCell(text, kind) {
    const cell = document.createElement('div');
    cell.className = `explorer-row__cell explorer-row__cell--${kind}`;
    cell.textContent = text;
    return cell;
  }

  window.ExplorerContract = {
    SCOPES,
    VIEW_MODES,
    SORT_KEYS,
    READING_STATES,
    READING_LABELS,
    SYNC_LABELS,
    DOC_TYPES,
    DOC_TYPE_LABELS,
    CLASSES,
    PROVIDER_LABELS,
    isReadable,
    sourceLabel,
    formatBytes,
    plural,
    relativeDay,
    progressBar,
    chip,
    emptyState,
    coverFor,
    documentCard,
    documentRow
  };

  // The registry every view module attaches to. Declared here so a view file can
  // be loaded (and unit-tested) before `shell.js`.
  window.ExplorerViews = window.ExplorerViews || {};
})();
