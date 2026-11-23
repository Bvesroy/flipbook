/* ============================================================================
   Folder browsing: a registered folder, opened and read in place.

   The view renders whatever the main process actually found. It never fills in
   contents it did not receive, so an unreadable or missing folder looks
   unreadable rather than empty, and an empty folder says so plainly.

   Layout follows the same four modes as the library (grid, compact, list,
   detail), so a folder is not a second, separately-learned interface.
   ========================================================================== */
(() => {
  const { $, formatBytes, plural, toast, confirm: confirmDialog } = window.FB;

  const content = $('content');

  // ------------------------------ icons -----------------------------------

  /** A large folder glyph, used on folder cards and empty states. */
  function folderGlyph({ size = 34, className = '' } = {}) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 13');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(Math.round(size * 0.8125)));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.classList.add(...className.split(' ').filter(Boolean));
    svg.innerHTML =
      '<path d="M1 2.2a1 1 0 0 1 1-1h3.3l1.5 1.9h6.2a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V2.2Z"/>' +
      '<path d="M1 4.9h14" opacity=".55"/>';
    return svg;
  }

  /** A document glyph for non-book files so a folder shows its real contents. */
  function fileGlyph({ size = 30 } = {}) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.2');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path d="M3.4 1.8h6l3.2 3.2v9.2H3.4z"/><path d="M9.4 1.8v3.4h3.2"/>';
    return svg;
  }

  // --------------------------- design choices -----------------------------

  // Folder card colours are a stable function of the folder name, so the same
  // folder always looks the same and the grid reads as a real place rather than
  // a row of identical grey slabs.
  const TINTS = [
    'var(--tint-1, #c8b89a)',
    'var(--tint-2, #a8b8a0)',
    'var(--tint-3, #b8a8b8)',
    'var(--tint-4, #b0aec0)',
    'var(--tint-5, #c9a98f)'
  ];

  function tintFor(name) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return TINTS[h % TINTS.length];
  }

  // ------------------------------ folder card -----------------------------

  function folderCard(item, onClick) {
    const card = document.createElement('button');
    card.className = 'foldercard';
    card.type = 'button';
    card.setAttribute('aria-label', `Open folder ${item.name}`);

    const art = document.createElement('div');
    art.className = 'foldercard__art';
    art.style.setProperty('--folder-tint', tintFor(item.name));
    const shape = document.createElement('div');
    shape.className = 'foldercard__shape';
    shape.appendChild(folderGlyph({ size: 44, className: 'foldercard__glyph' }));
    art.appendChild(shape);

    // A count is only shown when it is known. A cloud folder whose contents
    // have not been listed shows nothing rather than a made-up zero.
    if (typeof item.count === 'number' && item.count > 0) {
      const badge = document.createElement('span');
      badge.className = 'foldercard__count';
      badge.textContent = String(item.count);
      art.appendChild(badge);
    }

    const title = document.createElement('div');
    title.className = 'foldercard__title';
    title.textContent = item.name;

    card.appendChild(art);
    card.appendChild(title);
    card.addEventListener('click', onClick);
    card.addEventListener('contextmenu', (e) => {
      const s = window.Store.state;
      const matched = (s.folders || []).find((f) => (item.id && f.id === item.id) || (item.path && f.path === item.path));
      if (matched) {
        showFolderMenu(e, matched);
      }
    });
    return card;
  }

  /**
   * Ask the shared thumbnail loader for a file that is not a library row.
   * The glyph underneath stays visible until the real page is ready.
   */
  function mountFileThumbnail(host, item, variant) {
    if (!window.Thumbnails) {
      if (item.image) {
        const img = document.createElement('img');
        img.src = 'file://' + item.path.split('/').map(encodeURIComponent).join('/');
        img.alt = '';
        host.appendChild(img);
      }
      return null;
    }
    return window.Thumbnails.mount(host, {
      filePath: item.path || undefined,
      url: item.path ? undefined : (item.url || undefined),
      remoteId: item.remoteId || undefined,
      variant,
      alt: ''
    });
  }

  /** One file inside a folder. Readable files open; the rest say why not. */
  function fileCard(item, onOpen) {
    const isOnline = window.StatusIndicator ? window.StatusIndicator.isOnlineOnly(item) : false;
    const card = document.createElement('button');
    card.className = 'filecard' + (item.readable ? '' : ' is-unreadable');
    card.type = 'button';
    card.setAttribute(
      'aria-label',
      item.readable
        ? `Open ${item.name}${isOnline ? ' (Online only — Internet connection required)' : ''}`
        : `${item.name}${isOnline ? ' (Online only — Internet connection required)' : ''}, not a book Flipbook can open`
    );

    const art = document.createElement('div');
    art.className = 'filecard__art';
    if (item.image) {
      // Images are shown as themselves: a folder of scans should look like its
      // contents, not a wall of generic document icons.
      const img = document.createElement('img');
      img.src = 'file://' + item.path.split('/').map(encodeURIComponent).join('/');
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        img.remove();
        art.appendChild(fileGlyph({ size: 26 }));
      });
      art.appendChild(img);
    } else if (item.readable && (item.ext === '.pdf' || (item.name && item.name.toLowerCase().endsWith('.pdf')))) {
      // Documents inside a folder are not library rows, so they are addressed
      // by path. The placeholder below stays until a real first page arrives.
      const ext = document.createElement('span');
      ext.className = 'filecard__ext';
      ext.textContent = 'PDF';
      art.appendChild(fileGlyph({ size: 30 }));
      art.appendChild(ext);
      mountFileThumbnail(art, item, 'grid');
    } else {
      art.appendChild(fileGlyph({ size: 30 }));
      const ext = document.createElement('span');
      ext.className = 'filecard__ext';
      ext.textContent = (item.ext || '').replace('.', '').toUpperCase() || 'FILE';
      art.appendChild(ext);
    }

    const title = document.createElement('div');
    title.className = 'filecard__title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(title, item, item.name, { textClassName: 'filecard__title-text' });
    } else {
      title.textContent = item.name;
    }

    card.appendChild(art);
    card.appendChild(title);

    if (item.sizeBytes != null) {
      const size = document.createElement('div');
      size.className = 'filecard__meta';
      size.textContent = formatBytes(item.sizeBytes);
      card.appendChild(size);
    }

    card.addEventListener('click', () => {
      if (item.readable) onOpen(item);
      else toast('Flipbook opens PDF and EPUB files. That one is ' + (item.ext || 'a different type') + '.');
    });
    return card;
  }

  function folderRow(item, onOpen) {
    const row = document.createElement('button');
    row.className = 'filerow';
    row.type = 'button';
    const glyph = document.createElement('span');
    glyph.className = 'filerow__glyph';
    glyph.appendChild(folderGlyph({ size: 17 }));
    const name = document.createElement('span');
    name.className = 'filerow__name';
    name.textContent = item.name;
    row.appendChild(glyph);
    row.appendChild(name);
    row.addEventListener('click', onOpen);
    row.addEventListener('contextmenu', (e) => {
      const s = window.Store.state;
      const matched = (s.folders || []).find((f) => (item.id && f.id === item.id) || (item.path && f.path === item.path));
      if (matched) {
        showFolderMenu(e, matched);
      }
    });
    return row;
  }

  function fileRow(item, onOpen) {
    const isOnline = window.StatusIndicator ? window.StatusIndicator.isOnlineOnly(item) : false;
    const row = document.createElement('button');
    row.className = 'filerow' + (item.readable ? '' : ' is-unreadable');
    row.type = 'button';
    row.setAttribute(
      'aria-label',
      `${item.name}${isOnline ? ' (Online only — Internet connection required)' : ''}`
    );
    const glyph = document.createElement('span');
    glyph.className = 'filerow__glyph';
    glyph.appendChild(fileGlyph({ size: 15 }));

    if (item.readable && (item.ext === '.pdf' || (item.name && item.name.toLowerCase().endsWith('.pdf')))) {
      mountFileThumbnail(glyph, item, 'list');
    }
    const name = document.createElement('span');
    name.className = 'filerow__name';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(name, item, item.name, { textClassName: 'filerow__name-text' });
    } else {
      name.textContent = item.name;
    }
    const meta = document.createElement('span');
    meta.className = 'filerow__meta';
    meta.textContent = item.sizeBytes != null ? formatBytes(item.sizeBytes) : '';
    row.appendChild(glyph);
    row.appendChild(name);
    row.appendChild(meta);
    row.addEventListener('click', () => {
      if (item.readable) onOpen(item);
      else toast('Flipbook opens PDF and EPUB files.');
    });
    return row;
  }

  // ------------------------------ breadcrumbs -----------------------------

  function renderBreadcrumbs(listing, { onJump }) {
    const bar = document.createElement('nav');
    bar.className = 'crumbs';
    bar.setAttribute('aria-label', 'Folder path');

    const trail = listing.trail || [];
    trail.forEach((node, i) => {
      const isLast = i === trail.length - 1;
      const crumb = document.createElement(isLast ? 'span' : 'button');
      crumb.className = 'crumb' + (isLast ? ' is-current' : '');
      crumb.textContent = node.name || 'Folder';
      if (isLast) {
        crumb.setAttribute('aria-current', 'page');
      } else {
        crumb.type = 'button';
        crumb.title = node.name;
        crumb.addEventListener('click', () => onJump(i));
      }
      bar.appendChild(crumb);
      if (!isLast) {
        const sep = document.createElement('span');
        sep.className = 'crumb__sep';
        sep.textContent = '/';
        sep.setAttribute('aria-hidden', 'true');
        bar.appendChild(sep);
      }
    });
    return bar;
  }

  // -------------------------------- states --------------------------------

  /**
   * A state panel for a folder that could not be read as normal contents.
   * Each state names the actual situation and offers the action that fixes it.
   */
  function folderState(listing, { onRetry, onRelocate, onReveal }) {
    const wrap = document.createElement('div');
    wrap.className = 'folderstate';

    const glyph = document.createElement('div');
    glyph.className = 'folderstate__glyph';
    const iconName = listing.state === 'denied' ? 'gear' : listing.state === 'missing' ? 'search' : 'info';
    glyph.appendChild(window.Icons.icon(iconName, { size: 20 }));

    const title = document.createElement('div');
    title.className = 'folderstate__title';

    const body = document.createElement('div');
    body.className = 'folderstate__body';
    body.textContent = listing.message || 'This folder could not be read.';

    const actions = document.createElement('div');
    actions.className = 'folderstate__actions';

    if (listing.state === 'denied') {
      title.textContent = 'No permission to read this folder';
      if (onRetry) {
        actions.appendChild(btn('Try Again', onRetry, true));
      }
      if (listing.path) {
        actions.appendChild(btn('Show in Finder', onReveal));
      }
    } else if (listing.state === 'missing' || listing.state === 'relocate') {
      title.textContent = listing.state === 'relocate' ? 'This folder moved' : 'This folder is gone';
      if (onRelocate) actions.appendChild(btn('Locate Folder…', onRelocate, true));
      actions.appendChild(btn('Remove from Library', onRemovePlaceholder));
    } else {
      title.textContent = 'This folder could not be opened';
      if (onRetry) actions.appendChild(btn('Try Again', onRetry, true));
    }

    wrap.appendChild(glyph);
    wrap.appendChild(title);
    wrap.appendChild(body);
    if (actions.childElementCount) wrap.appendChild(actions);
    return wrap;
  }

  // Filled in by app.js, which owns removal, so this module never has to know
  // about library mutations.
  let onRemovePlaceholder = () => {};

  function btn(label, onClick, primary = false) {
    const b = document.createElement('button');
    b.className = 'btn' + (primary ? ' btn--primary' : '');
    b.type = 'button';
    b.textContent = label;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function emptyFolderState(listing, { onImport, onReveal }) {
    const wrap = document.createElement('div');
    wrap.className = 'empty';
    const glyph = document.createElement('div');
    glyph.className = 'empty__glyph';
    glyph.appendChild(folderGlyph({ size: 22 }));
    const title = document.createElement('div');
    title.className = 'empty__title';
    title.textContent = 'This folder is empty';
    const body = document.createElement('div');
    body.className = 'empty__body';
    body.textContent = listing.provider
      ? 'That cloud folder holds nothing Flipbook can show.'
      : 'Nothing in it yet. Files you add to it on this Mac appear here, and books you import join your library.';

    wrap.appendChild(glyph);
    wrap.appendChild(title);
    wrap.appendChild(body);

    const actions = document.createElement('div');
    actions.className = 'empty__actions';
    if (onImport) actions.appendChild(btn('Import Books…', onImport, true));
    if (onReveal && listing.path) actions.appendChild(btn('Show in Finder', onReveal));
    if (actions.childElementCount) wrap.appendChild(actions);
    return wrap;
  }

  // -------------------------------- render --------------------------------

  function sortFolderItems(items, sortKey, order) {
    const isAsc = String(order).toLowerCase() === 'asc';
    const dir = isAsc ? 1 : -1;
    return [...items].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'title':
        case 'name':
        case 'author':
          cmp = (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true });
          break;
        case 'modified_at':
        case 'modified': {
          const ma = a.mtimeMs || (a.mtime ? new Date(a.mtime).getTime() : 0);
          const mb = b.mtimeMs || (b.mtime ? new Date(b.mtime).getTime() : 0);
          cmp = ma - mb;
          break;
        }
        case 'size_bytes':
        case 'size': {
          const sa = a.sizeBytes ?? a.size ?? 0;
          const sb = b.sizeBytes ?? b.size ?? 0;
          cmp = sa - sb;
          break;
        }
        case 'format':
        case 'file_type': {
          const extA = (a.name || '').split('.').pop().toLowerCase();
          const extB = (b.name || '').split('.').pop().toLowerCase();
          cmp = extA.localeCompare(extB);
          if (cmp === 0) cmp = (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
          break;
        }
        case 'last_opened_at':
        case 'recent': {
          const la = a.lastOpenedAt ? new Date(a.lastOpenedAt).getTime() : (a.mtimeMs || 0);
          const lb = b.lastOpenedAt ? new Date(b.lastOpenedAt).getTime() : (b.mtimeMs || 0);
          cmp = la - lb;
          break;
        }
        case 'created_at':
        case 'date_added':
        default: {
          const ca = a.birthtimeMs || a.mtimeMs || 0;
          const cb = b.birthtimeMs || b.mtimeMs || 0;
          cmp = ca - cb;
          break;
        }
      }
      return cmp * dir;
    });
  }

  /**
   * Render a folder listing into the content area.
   *
   * @param {object} listing   resolved folder contents from the main process
   * @param {object} handlers  { onOpenFolder, onOpenFile, onJump, onRetry,
   *                             onRelocate, onReveal, onImport }
   */
  function render(listing, handlers = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'view view--folder';

    // A trail with a single node would just repeat the toolbar title, so the
    // breadcrumb appears only once there is a path worth showing.
    if (listing && listing.trail && listing.trail.length > 1) {
      wrap.appendChild(renderBreadcrumbs(listing, { onJump: handlers.onJump || (() => {}) }));
    }

    if (!listing || listing.state !== 'ok') {
      wrap.appendChild(folderState(listing || { state: 'error' }, handlers));
      return wrap;
    }

    if (listing.empty) {
      wrap.appendChild(emptyFolderState(listing, handlers));
      return wrap;
    }

    const layout = window.Store.state.layout;
    const sortKey = window.Store.state.sort;
    const sortOrder = window.Store.state.sortOrder;

    const rawFolders = listing.folders || [];
    const rawFiles = (listing.files || []).filter((f) => f.readable || f.image || layout !== 'compact');

    const folders = sortFolderItems(rawFolders, sortKey === 'format' ? 'name' : sortKey, sortOrder);
    const files = sortFolderItems(rawFiles, sortKey, sortOrder);

    if (layout === 'shelf' && window.Shelf && files.length > 0) {
      if (folders.length > 0) {
        const fgrid = document.createElement('div');
        fgrid.className = 'foldergrid' + (layout === 'compact' ? ' foldergrid--compact' : '');
        for (const f of folders) {
          fgrid.appendChild(folderCard(f, () => handlers.onOpenFolder(f)));
        }
        wrap.appendChild(fgrid);
      }
      const container = document.createElement('div');
      container.className = 'folder-shelf-container';
      wrap.appendChild(container);
      return wrap;
    }

    if (layout === 'list' || layout === 'detail') {
      const list = document.createElement('div');
      list.className = 'filelist';
      for (const f of folders) list.appendChild(folderRow(f, () => handlers.onOpenFolder(f)));
      for (const f of files) list.appendChild(fileRow(f, (item) => handlers.onOpenFile(item)));
      wrap.appendChild(list);
      return wrap;
    }

    const grid = document.createElement('div');
    grid.className = 'foldergrid' + (layout === 'compact' ? ' foldergrid--compact' : '');

    for (const f of folders) {
      grid.appendChild(folderCard(f, () => handlers.onOpenFolder(f)));
    }
    for (const f of files) {
      grid.appendChild(fileCard(f, (item) => handlers.onOpenFile(item)));
    }
    wrap.appendChild(grid);
    return wrap;
  }

  // ----------------------------- side effects -----------------------------

  /** Open a stored folder entry by id, from the sidebar or a folder card. */
  async function openFolder(folderId) {
    try {
      const listing = await window.flipbook.folders.resolve(folderId);
      const withRoot = { ...listing, folderId };
      window.Store.set({ folderId });
      window.Store.enterFolder(withRoot, { reset: true });
      paint();
      animateOpen();
      return withRoot;
    } catch (err) {
      toast('Could not open that folder: ' + err.message, { kind: 'error' });
      return null;
    }
  }

  /** Enter a subfolder of the listing currently on screen. */
  async function openChild(child) {
    const s = window.Store.state;
    const parentId = s.folderId;
    if (parentId == null) return null;
    try {
      const currentTrail = s.folderListing && s.folderListing.trail;
      const listing = await window.flipbook.folders.resolveChild(parentId, {
        name: child.name,
        path: child.path,
        remoteId: child.remoteId,
        trail: currentTrail
      });
      const withRoot = { ...listing, folderId: parentId };
      window.Store.enterFolder(withRoot);
      paint();
      animateOpen();
      return withRoot;
    } catch (err) {
      toast('Could not open that folder: ' + err.message, { kind: 'error' });
      return null;
    }
  }

  /** Open a file that lives inside the current folder. */
  async function openFile(item) {
    const s = window.Store.state;
    const folderId = s.folderId;
    if (folderId == null) return;
    try {
      const book = await window.flipbook.folders.openFile(
        folderId,
        item.path || item.remoteId || item.name
      );
      if (!book) {
        toast('That file could not be opened', { kind: 'error' });
        return;
      }
      await window.Library.refresh();
      window.Library.openBook(book);
    } catch (err) {
      toast('Could not open that book: ' + err.message, { kind: 'error' });
    }
  }

  /** Re-read the listing on screen, after a permission grant or a disk change. */
  async function retry() {
    const s = window.Store.state;
    if (s.folderId == null) return;
    const depth = Math.max(0, (s.folderStack || []).length - 1);
    const listing = await openFolder(s.folderId);
    if (listing && depth > 0) {
      // Re-enter to the same depth so a refresh does not kick the user to root.
      window.Store.goToTrailDepth(Math.min(depth, (window.Store.state.folderStack || []).length - 1));
    }
    paint();
  }

  /** Register a new folder from the native picker and open it. */
  async function addFolderFromDialog() {
    try {
      const res = await window.flipbook.folders.addFromDialog();
      if (!res) return null;
      const { folder, state, message, created } = res;
      if (state === 'denied' || state === 'error') {
        toast(message || 'That folder could not be read', { kind: 'error' });
      } else if (created) {
        toast(`“${folder.name}” added to your library`);
      } else {
        toast(`“${folder.name}” is already in your library`);
      }
      await window.Library.refresh();
      return openFolder(folder.id);
    } catch (err) {
      toast('Could not add that folder: ' + err.message, { kind: 'error' });
      return null;
    }
  }

  /** Register a folder from a pasted path or cloud link. */
  async function addFolderFromLink(raw) {
    try {
      const res = await window.flipbook.folders.addLink(raw);
      if (!res) return null;
      const { folder, state, message, created, itemCount } = res;
      if (state !== 'ok') {
        toast(message || 'That folder could not be read', { kind: 'error' });
      } else if (created) {
        toast(`“${folder.name}” added · ${plural(itemCount || 0, 'item')}`);
      } else {
        toast(`“${folder.name}” is already in your library`);
      }
      await window.Library.refresh();
      return openFolder(folder.id);
    } catch (err) {
      toast('Could not add that folder: ' + err.message, { kind: 'error' });
      return null;
    }
  }

  /**
   * Folder opening animation.
   *
   * One short, physical motion: the contents rise and fade in from slightly
   * behind the folder plane. It runs on transform and opacity only, and is
   * skipped entirely when the system asks for reduced motion.
   */
  function animateOpen() {
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const view = content.querySelector('.view--folder');
    if (!view || reduce) return;
    view.animate(
      [
        { opacity: 0, transform: 'scale(.972) translateY(6px)' },
        { opacity: 1, transform: 'scale(1) translateY(0)' }
      ],
      { duration: 200, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'none' }
    );
  }

  // ------------------------------ context menu ----------------------------

  function showFolderMenu(event, folder, { onRename, onRemove, onDelete } = {}) {
    event.preventDefault();
    event.stopPropagation();
    if (window.Library.closeContextMenu) window.Library.closeContextMenu();

    const isCloud = folder && (folder.kind === 'cloud' || !!folder.provider);

    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    menu.style.position = 'fixed';
    menu.style.top = `${Math.min(event.clientY, window.innerHeight - 260)}px`;
    menu.style.left = `${Math.min(event.clientX, window.innerWidth - 230)}px`;
    menu.style.transformOrigin = 'top left';

    const items = [
      { label: 'Open', run: () => openFolder(folder.id) }
    ];

    if (!isCloud && folder.path) {
      items.push({ label: 'Reveal in Finder', run: () => window.flipbook.folders.revealInFinder(folder.id) });
    }

    items.push({ separator: true });
    items.push({ label: 'Import All Books…', run: () => importFolderContents(folder) });

    if (!isCloud) {
      items.push({ separator: true });
      items.push({ label: 'Rename…', run: () => onRename && onRename(folder) });
      items.push({
        label: 'Remove from Flipbook',
        icon: 'trash',
        run: () => (onRemove ? onRemove(folder) : removeFolder(folder))
      });
      items.push({
        label: 'Delete',
        icon: 'trash',
        danger: true,
        run: () => (onDelete ? onDelete(folder) : deleteFolder(folder))
      });
    }

    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'menu__sep';
        menu.appendChild(sep);
        continue;
      }
      const b = document.createElement('button');
      b.className = 'menuitem';
      b.type = 'button';
      b.textContent = item.label;
      if (item.danger) b.style.color = 'var(--danger)';
      b.addEventListener('click', () => {
        if (window.Library.closeContextMenu) window.Library.closeContextMenu();
        item.run();
      });
      menu.appendChild(b);
    }

    document.body.appendChild(menu);
    if (window.Library.setActiveContext) window.Library.setActiveContext(menu);
    return menu;
  }

  async function importFolderContents(folder) {
    try {
      const res = await window.flipbook.folders.importContents(folder.id, { recursive: true });
      const ok = res.imported.length;
      const reasons = Array.isArray(res.errors) ? res.errors.filter((entry) => entry && entry.message) : [];
      if (ok) toast(`Imported ${plural(ok, 'book')}`);
      if (res.failed) {
        toast(`${res.failed} file(s) could not be imported${reasons.length ? `: ${reasons[0].message}` : ''}`, { kind: 'error' });
      }
      if (!ok && !res.failed) toast('Nothing in that folder to import');
      await window.Library.refresh();
    } catch (err) {
      toast('Could not import that folder: ' + err.message, { kind: 'error' });
    }
  }

  async function removeFolder(folder) {
    if (folder.kind === 'cloud' || folder.provider) {
      toast('Cloud folders cannot be removed or deleted from Flipbook.', { kind: 'error' });
      return false;
    }
    try {
      await window.flipbook.folders.remove(folder.id);
      const s = window.Store.state;
      if (s.view === 'folder' && s.folderId === folder.id) {
        window.Store.navigate('home');
      }
      await window.Library.refresh();
      toast(`“${folder.name}” removed from Flipbook`);
      return true;
    } catch (err) {
      toast('Could not remove that folder: ' + err.message, { kind: 'error' });
      return false;
    }
  }

  async function deleteFolder(folder) {
    if (folder.kind === 'cloud' || folder.provider) {
      toast('A cloud folder is never deleted from Flipbook.', { kind: 'error' });
      return false;
    }

    let ok = false;
    if (window.flipbook && window.flipbook.confirmDelete) {
      try {
        ok = await window.flipbook.confirmDelete({
          title: folder.name || 'Folder',
          path: folder.path,
          isFolder: true
        });
      } catch (err) {
        ok = await confirmDialog(
          `Move “${folder.name}” to the Trash?`,
          `The folder at “${folder.path}” and its contents will be moved to the macOS Trash and removed from Flipbook. You can put it back from Finder.`,
          { confirm: 'Move to Trash', danger: true }
        );
      }
    } else {
      ok = await confirmDialog(
        `Move “${folder.name}” to the Trash?`,
        `The folder at “${folder.path}” and its contents will be moved to the macOS Trash and removed from Flipbook. You can put it back from Finder.`,
        { confirm: 'Move to Trash', danger: true }
      );
    }

    if (!ok) return false;

    try {
      await window.flipbook.folders.delete(folder.id);
      const s = window.Store.state;
      if (s.view === 'folder' && s.folderId === folder.id) {
        window.Store.navigate('home');
      }
      await window.Library.refresh();
      toast(`“${folder.name}” moved to the Trash`);
      return true;
    } catch (err) {
      toast(err.message || 'Could not move that folder to the Trash', { kind: 'error' });
      return false;
    }
  }

  /** Jump to a specific depth in the breadcrumb trail. */
  async function jumpToTrailDepth(depth) {
    const s = window.Store.state;
    const trail = s.folderListing && s.folderListing.trail;
    if (!trail || depth < 0 || depth >= trail.length) return;
    if (depth === trail.length - 1) return; // already here

    if (depth === 0) {
      await openFolder(s.folderId);
      return;
    }

    if (s.folderStack && s.folderStack.length > depth && s.folderStack[depth]) {
      window.Store.goToTrailDepth(depth);
      paint();
      return;
    }

    const node = trail[depth];
    try {
      const parentId = s.folderId;
      const listing = await window.flipbook.folders.resolveChild(parentId, {
        name: node.name,
        path: node.path,
        remoteId: node.remoteId,
        trail: trail.slice(0, depth)
      });
      const withRoot = { ...listing, folderId: parentId };
      window.Store.enterFolder(withRoot);
      paint();
    } catch (err) {
      toast('Could not open that folder: ' + err.message, { kind: 'error' });
    }
  }

  /** Repaint the folder view, keeping handlers wired to the current state. */
  function paint() {
    // A folder navigation supersedes the previous listing's pending previews.
    if (window.Thumbnails && window.Thumbnails.beginView) window.Thumbnails.beginView();
    const s = window.Store.state;
    if (s.view !== 'folder' || !s.folderListing) return;
    // The toolbar title, subtitle and history arrows describe this listing, so
    // they are refreshed in the same pass that draws it. Leaving them to a
    // later Library.render() would show the previous folder's name for a beat.
    if (window.Library.syncNavBar) window.Library.syncNavBar();
    if (window.Library.updateChrome) window.Library.updateChrome();
    const rendered = render(s.folderListing, {
      onOpenFolder: (item) => openChild(item),
      onOpenFile: (item) => openFile(item),
      onJump: (depth) => jumpToTrailDepth(depth),
      onRetry: () => retry(),
      onRelocate: () => relocate(),
      onReveal: () => {
        if (s.folderId != null) window.flipbook.folders.revealInFinder(s.folderId);
      },
      onImport: () => window.Library.importBooks()
    });
    content.replaceChildren(rendered);
    const shelfStage = rendered.querySelector('.folder-shelf-container');
    if (shelfStage && window.Shelf) {
      const rawFiles = (s.folderListing.files || []).filter((f) => f.readable || (f.name && f.name.toLowerCase().endsWith('.pdf')));
      const shelfBooks = rawFiles.map((f, i) => ({
        id: f.id || ('file-' + i),
        title: f.title || f.name,
        author: f.author || '',
        path: f.path,
        page_count: f.page_count || f.pageCount,
        format: f.format || (f.ext ? f.ext.replace('.', '') : 'pdf')
      }));
      window.Shelf.render(shelfStage, shelfBooks);
    }
  }

  /**
   * Reconnect a folder that moved.
   *
   * The saved path is stale, so the honest fix is to ask for the folder again
   * and point the existing entry at the new location, keeping its identity,
   * name and last-opened time.
   */
  async function relocate() {
    const s = window.Store.state;
    if (s.folderId == null) return;
    try {
      const res = await window.flipbook.folders.addFromDialog();
      if (!res) return;
      const moved = res.folder;
      await window.flipbook.folders.remove(s.folderId);
      await window.Library.refresh();
      toast(`Reconnected as “${moved.name}”`);
      await openFolder(moved.id);
    } catch (err) {
      toast('Could not reconnect that folder: ' + err.message, { kind: 'error' });
    }
  }

  // A folder painted from the listing cache is refreshed in the background. When
  // the fresh listing lands it is patched in, but only if the contents actually
  // changed: a redundant repaint would throw away the user's scroll position.
  function listingSignature(listing) {
    if (!listing) return '';
    const folders = (listing.folders || []).map((f) => f.name).join('|');
    const files = (listing.files || []).map((f) => f.name).join('|');
    return `${folders}::${files}`;
  }

  if (window.flipbook && window.flipbook.folders && window.flipbook.folders.onListing) {
    window.flipbook.folders.onListing((payload) => {
      if (!payload || !payload.listing) return;
      const s = window.Store.state;
      if (s.view !== 'folder') return;
      const current = s.folderListing || {};
      const sameFolder = (current.remoteId && payload.remoteId && current.remoteId === payload.remoteId)
        || (payload.id != null && s.folderId === payload.id);
      if (!sameFolder) return;
      if (listingSignature(current) === listingSignature(payload.listing)) return;
      window.Store.enterFolder({ ...payload.listing, folderId: payload.id });
      paint();
    });
  }

  window.FolderView = {
    render,
    paint,
    openFolder,
    openChild,
    openFile,
    retry,
    relocate,
    addFolderFromDialog,
    addFolderFromLink,
    importFolderContents,
    removeFolder,
    deleteFolder,
    showFolderMenu,
    folderGlyph,
    tintFor,
    setOnRemove(fn) {
      onRemovePlaceholder = fn;
    }
  };
})();