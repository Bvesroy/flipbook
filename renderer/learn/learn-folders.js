/* ============================================================================
   Learn — folder browser.

   Two panes: the tree (every folder, nested, with counts) and the contents of
   the selected folder. Sub-folders are listed above the books, because a shelf
   inside a shelf should read as structure, not as another card in a grid.

   Custom order is a real order. When `sortMode === 'custom'` the list view
   exposes drag handles and Alt+Arrow keys, and the resulting id order is
   written with `folders.reorderBooks`.
   ========================================================================== */
(() => {
  'use strict';

  const { el, icon, button, coverInto, bookCoverInto, meter, fmtPercent, fmtRelative, plural, openBook } = window.Learn;
  const { entityCard, emptyState, sectionHead, linkButton } = window.LearnDashboard;

  const SORT_LABELS = {
    custom: 'Custom order',
    title: 'Title',
    date: 'Date added',
    progress: 'Progress'
  };

  function actions() {
    return (window.Learn && window.Learn.actions) || {};
  }

  function treeRow(folder, selectedId, depth, onSelect) {
    const row = el('button', `lfolder-tree__row${Number(folder.id) === Number(selectedId) ? ' is-active' : ''}`);
    row.type = 'button';
    row.dataset.learnFolder = String(folder.id);
    row.style.setProperty('--depth', String(depth));
    row.appendChild(icon(folder.icon || 'folder', 12));
    row.appendChild(el('span', null, folder.name));
    row.appendChild(el('span', 'lfolder-tree__count', String(folder.totalBooks != null ? folder.totalBooks : folder.bookCount || 0)));
    row.addEventListener('click', () => onSelect(folder.id));
    return row;
  }

  function tree(rootFolders, selectedId, onSelect) {
    const host = el('div', 'lfolder-tree');
    host.setAttribute('role', 'tree');
    host.appendChild(
      (() => {
        const all = el('button', `lfolder-tree__row${selectedId == null ? ' is-active' : ''}`);
        all.type = 'button';
        all.appendChild(icon('layers', 12));
        all.appendChild(el('span', null, 'All learning folders'));
        all.addEventListener('click', () => onSelect(null));
        return all;
      })()
    );
    const walk = (nodes, depth) => {
      for (const folder of nodes) {
        host.appendChild(treeRow(folder, selectedId, depth, onSelect));
        if (folder.children && folder.children.length) walk(folder.children, depth + 1);
      }
    };
    walk(rootFolders, 0);
    return host;
  }

  function folderMenu(anchor, folder) {
    const act = actions();
    if (act.entityMenu) act.entityMenu(anchor, 'folder', folder);
  }

  function renderFolder({ folder, path = [], books = [], children = [], progress = {}, tree: rootFolders = [] }, options = {}) {
    const act = actions();
    const root = el('div', 'learn');
    const layout = el('div', 'lfolder-layout');

    layout.appendChild(tree(rootFolders, folder ? folder.id : null, (id) => {
      if (act.openFolder) act.openFolder(id);
    }));

    const body = el('div', 'lfolder-body');

    // -------------------------------------------------------------- crumb --
    const crumbs = el('div', 'ldetail__crumbs');
    crumbs.appendChild(linkButton('Learn', () => act.goHome && act.goHome()));
    for (const parent of path) {
      crumbs.appendChild(icon('chevron-right', 11));
      const b = linkButton(parent.name, () => act.openFolder && act.openFolder(parent.id));
      crumbs.appendChild(b);
    }
    body.appendChild(crumbs);

    if (!folder) {
      // "All folders" landing: every top-level folder plus loose books.
      const head = el('div', 'ldetail__head');
      const cover = el('div', 'ldetail__cover');
      coverInto(cover, { coverPreset: 'blueprint', icon: 'layers' }, { glyph: 'layers' });
      head.appendChild(cover);
      const text = el('div');
      text.appendChild(el('h1', 'ldetail__title', 'All learning folders'));
      text.appendChild(
        el('p', 'ldetail__desc', 'A folder is a reference collection. Books stay in the library; folders only point at them.')
      );
      head.appendChild(text);
      const headActions = el('div', 'ldetail__actions');
      const add = button('New folder', { cls: 'btn btn--primary', iconName: 'plus' });
      add.addEventListener('click', () => act.newFolder && act.newFolder());
      headActions.appendChild(add);
      head.appendChild(headActions);
      body.appendChild(head);

      const grid = el('div', 'learn-grid');
      for (const child of rootFolders) {
        grid.appendChild(
          entityCard('folder', { ...child, title: child.name }, {
            onOpen: (entity) => act.openFolder && act.openFolder(entity.id),
            onMenu: (anchor, entity) => folderMenu(anchor, entity)
          })
        );
      }
      if (!rootFolders.length) {
        body.appendChild(
          emptyState('No folders yet', 'Create a folder, then add books you already own. Nothing is duplicated.', {
            iconName: 'folder',
            action: (() => {
              const b = button('Create a folder', { cls: 'btn btn--quiet', iconName: 'plus' });
              b.addEventListener('click', () => act.newFolder && act.newFolder());
              return b;
            })()
          })
        );
      } else {
        body.appendChild(grid);
      }
      layout.appendChild(body);
      root.appendChild(layout);
      return root;
    }

    // --------------------------------------------------------------- head --
    const head = el('div', 'ldetail__head');
    const cover = el('div', 'ldetail__cover');
    coverInto(cover, folder, { glyph: folder.icon || 'folder' });
    head.appendChild(cover);

    const text = el('div');
    text.appendChild(el('h1', 'ldetail__title', folder.name));
    if (folder.description) text.appendChild(el('p', 'ldetail__desc', folder.description));
    const meta = el('div', 'ldetail__meta');
    meta.appendChild(el('span', null, plural(progress.total || books.length, 'book')));
    if (children.length) meta.appendChild(el('span', null, plural(children.length, 'sub-folder')));
    meta.appendChild(el('span', null, `Updated ${fmtRelative(folder.updatedAt || folder.createdAt)}`));
    text.appendChild(meta);

    const progressWrap = el('div', 'ldetail__progress');
    progressWrap.appendChild(meter(progress.percent || 0, { success: progress.completed === progress.total && progress.total > 0 }));
    progressWrap.appendChild(
      el('div', 'lprogress-label', `${progress.completed || 0}/${progress.total || 0} complete · ${fmtPercent(progress.percent || 0)}`)
    );
    text.appendChild(progressWrap);
    head.appendChild(text);

    const headActions = el('div', 'ldetail__actions');
    const addBooks = button('Add books', { cls: 'btn btn--primary', iconName: 'plus' });
    addBooks.addEventListener('click', () => act.addBooksToFolder && act.addBooksToFolder(folder.id));
    const sub = button('Sub-folder', { cls: 'btn btn--quiet', iconName: 'folder' });
    sub.addEventListener('click', () => act.newFolder && act.newFolder({ parentId: folder.id }));
    const more = button(null, { cls: 'btn btn--quiet', iconName: 'ellipsis' });
    more.setAttribute('aria-label', 'Folder options');
    more.addEventListener('click', (event) => folderMenu(event.currentTarget, folder));
    headActions.append(addBooks, sub, more);
    head.appendChild(headActions);
    body.appendChild(head);

    // ------------------------------------------------------------ toolbar --
    const toolbar = el('div', 'lfolder-toolbar');
    const search = el('div', 'lsearch');
    search.appendChild(icon('search', 13));
    const input = el('input');
    input.type = 'search';
    input.placeholder = 'Filter this folder';
    input.setAttribute('aria-label', 'Filter books in this folder');
    search.appendChild(input);
    toolbar.appendChild(search);

    const sortSelect = el('select', 'input');
    sortSelect.style.width = 'auto';
    sortSelect.setAttribute('aria-label', 'Sort books');
    for (const [value, label] of Object.entries(SORT_LABELS)) {
      const opt = el('option', null, label);
      opt.value = value;
      if ((folder.sortMode || 'custom') === value) opt.selected = true;
      sortSelect.appendChild(opt);
    }
    sortSelect.addEventListener('change', async () => {
      try {
        await window.Learn.requireApi().folders.update(folder.id, { sortMode: sortSelect.value });
        if (act.refresh) act.refresh();
      } catch (err) {
        window.Learn.toast(err.message, { kind: 'error' });
      }
    });
    toolbar.appendChild(sortSelect);

    const layoutButtons = el('div');
    layoutButtons.style.display = 'flex';
    layoutButtons.style.gap = '2px';
    for (const [mode, iconName, label] of [['grid', 'grid', 'Grid'], ['list', 'list', 'List']]) {
      const b = el('button', `lrow__btn${(folder.layout || 'grid') === mode ? ' is-on' : ''}`);
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', `${label} layout`);
      b.appendChild(icon(iconName, 13));
      b.addEventListener('click', async () => {
        try {
          await window.Learn.requireApi().folders.update(folder.id, { layout: mode });
          if (act.refresh) act.refresh();
        } catch (err) {
          window.Learn.toast(err.message, { kind: 'error' });
        }
      });
      layoutButtons.appendChild(b);
    }
    toolbar.appendChild(layoutButtons);
    body.appendChild(toolbar);

    // ---------------------------------------------------------- subfolders --
    if (children.length) {
      const subs = el('div', 'lsubfolders');
      for (const child of children) {
        const card = el('button', 'lsubfolder');
        card.type = 'button';
        card.dataset.learnFolder = String(child.id);
        card.appendChild(icon(child.icon || 'folder', 12));
        card.appendChild(el('span', null, child.name));
        card.appendChild(el('span', 'lfolder-tree__count', String(child.totalBooks != null ? child.totalBooks : child.bookCount || 0)));
        card.addEventListener('click', () => act.openFolder && act.openFolder(child.id));
        card.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          folderMenu(card, child);
        });
        subs.appendChild(card);
      }
      body.appendChild(subs);
    }

    // --------------------------------------------------------------- books --
    const booksHost = el('div');
    body.appendChild(booksHost);
    let mode = folder.layout || 'grid';
    let sortMode = folder.sortMode || 'custom';
    let query = '';

    function paintBooks() {
      booksHost.replaceChildren();
      const needle = query.trim().toLowerCase();
      const visible = books.filter(
        (entry) =>
          !needle ||
          String(entry.book.title || '').toLowerCase().includes(needle) ||
          String(entry.book.author || '').toLowerCase().includes(needle)
      );
      if (!visible.length) {
        booksHost.appendChild(
          emptyState(needle ? 'No match in this folder' : 'This folder is empty', needle ? 'Try a different title.' : 'Add existing books — the PDFs stay where they are.', {
            iconName: 'books',
            action: (() => {
              const b = button('Add books', { cls: 'btn btn--quiet', iconName: 'plus' });
              b.addEventListener('click', () => act.addBooksToFolder && act.addBooksToFolder(folder.id));
              return b;
            })()
          })
        );
        return;
      }

      if (mode === 'list') {
        const list = el('div', 'llist');
        for (const entry of visible) {
          const row = el('div', 'llist__row');
          row.dataset.bookId = String(entry.book.id);
          if (sortMode === 'custom') {
            row.style.gridTemplateColumns = '22px 34px 1fr 120px 80px';
            const handle = el('button', 'lrow__handle');
            handle.type = 'button';
            handle.tabIndex = 0;
            handle.setAttribute('aria-label', `Reorder ${entry.book.title}. Drag, or press Alt with the arrow keys.`);
            handle.appendChild(icon('grip', 13));
            row.appendChild(handle);
          }
          const thumb = el('div', 'llist__thumb');
          if (entry.book.coverPath) {
            const img = el('img');
            img.src = window.Learn.fileUrl(entry.book.coverPath);
            img.alt = '';
            thumb.appendChild(img);
          }
          row.appendChild(thumb);
          const title = el('button', 'llist__title');
          title.type = 'button';
          title.textContent = entry.book.title || 'Untitled';
          title.addEventListener('click', () => openBook(entry.book));
          row.appendChild(title);
          const barWrap = el('div');
          barWrap.appendChild(meter(entry.percent || 0, { success: !!entry.completed }));
          row.appendChild(barWrap);
          const remove = el('button', 'lrow__btn lrow__btn--danger');
          remove.type = 'button';
          remove.title = 'Remove from folder';
          remove.setAttribute('aria-label', `Remove ${entry.book.title} from this folder`);
          remove.appendChild(icon('xmark', 12));
          remove.addEventListener('click', () => act.removeBookFromFolder && act.removeBookFromFolder(folder.id, entry.book, entry));
          row.appendChild(remove);
          list.appendChild(row);
        }
        booksHost.appendChild(list);
        if (sortMode === 'custom' && window.LearnSortable) {
          const sorter = window.LearnSortable.makeSortable(list, {
            itemSelector: '[data-book-id]',
            handleSelector: '.lrow__handle',
            idOf: (row) => Number(row.dataset.bookId),
            onReorder: (order) => {
              window.Learn.requireApi()
                .folders.reorderBooks(folder.id, order)
                .then(() => act.notifyChanged && act.notifyChanged())
                .catch((err) => window.Learn.toast(err.message, { kind: 'error' }));
            }
          });
          options.sortables && options.sortables.push(sorter);
        }
      } else {
        const grid = el('div', 'learn-grid learn-grid--books');
        for (const entry of visible) {
          const tile = el('button', 'lbook');
          tile.type = 'button';
          tile.dataset.bookId = String(entry.book.id);
          tile.draggable = true;
          if (entry.completed) tile.classList.add('lbook--done');
          const cover = el('div');
          bookCoverInto(cover, entry.book);
          tile.appendChild(cover);
          tile.appendChild(el('div', 'lbook__title', entry.book.title || 'Untitled'));
          tile.appendChild(el('div', 'lbook__meta', entry.book.author || 'Unknown author'));
          if (entry.percent || entry.completed) {
            const bar = meter(entry.percent || 0, { success: !!entry.completed });
            bar.classList.add('lbook__progress');
            tile.appendChild(bar);
          }
          tile.addEventListener('click', () => openBook(entry.book));
          tile.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            act.bookMenu && act.bookMenu(tile, entry.book, { scope: 'folder', scopeId: folder.id });
          });
          tile.addEventListener('dragstart', (event) => {
            event.dataTransfer.setData('application/x-flipbook-book', String(entry.book.id));
            event.dataTransfer.setData('text/plain', String(entry.book.id));
            event.dataTransfer.effectAllowed = 'move';
            tile.style.opacity = '0.5';
          });
          tile.addEventListener('dragend', () => {
            tile.style.opacity = '';
          });
          grid.appendChild(tile);
        }
        booksHost.appendChild(grid);
      }
    }

    input.addEventListener('input', () => {
      query = input.value;
      paintBooks();
    });
    paintBooks();

    layout.appendChild(body);
    root.appendChild(layout);

    // Drop targets: any folder row in the tree accepts a dragged book.
    if (window.LearnSortable) {
      const cleanup = window.LearnSortable.makeFolderDropTargets(layout, {
        onDrop: (bookId, folderId) => act.moveBookToFolder && act.moveBookToFolder(bookId, folderId)
      });
      options.cleanups && options.cleanups.push(cleanup);
    }

    root.dataset.learnFolderRoot = String(folder.id);
    return root;
  }

  window.LearnFolders = { renderFolder };
})();
