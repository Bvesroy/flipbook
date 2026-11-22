/* ============================================================================
   Library Explorer — Folder view.

   The tree here is the tree on disk. It is derived from `books.path`, never
   stored, never re-parented, and never rearranged: the view preserves the
   user's filesystem because it has nothing to rearrange it with.

   Navigation is a drill-down with a breadcrumb, the way Finder works. A
   directory with no indexed documents still appears if it is a registered
   folder link, and says so if the volume is gone.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;
  const pathModule = (value) => String(value || '').split('/').filter(Boolean);

  let host = null;

  function findNode(roots, target) {
    if (!target) return null;
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (node.path === target) return node;
        const hit = walk(node.children);
        if (hit) return hit;
      }
      return null;
    };
    return walk(roots);
  }

  /** The node chain from the nearest known root down to `target`. */
  function ancestorChain(roots, target) {
    const chain = [];
    let cursor = target;
    while (cursor) {
      const node = findNode(roots, cursor);
      if (!node) break;
      chain.unshift(node);
      const parent = cursor.replace(/\/[^/]+$/, '');
      if (!parent || parent === cursor) break;
      cursor = parent;
    }
    return chain;
  }

  function folderTile(node, ctx) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'explorer-folder' + (node.missing ? ' is-missing' : '');
    tile.dataset.folderPath = node.path;
    tile.title = node.path;

    const icon = document.createElement('span');
    icon.className = 'explorer-folder__icon';
    if (window.Icons) icon.appendChild(window.Icons.icon(node.kind === 'folder-link' ? 'link' : 'folder', { size: 20 }));
    tile.appendChild(icon);

    const text = document.createElement('span');
    text.className = 'explorer-folder__text';
    const name = document.createElement('span');
    name.className = 'explorer-folder__name';
    name.textContent = node.name;
    text.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'explorer-folder__meta';
    meta.textContent = node.missing
      ? 'Not available'
      : `${node.totalCount} ${node.totalCount === 1 ? 'document' : 'documents'}`;
    text.appendChild(meta);
    tile.appendChild(text);

    const count = document.createElement('span');
    count.className = 'explorer-folder__count';
    count.textContent = node.totalCount ? String(node.totalCount) : '';
    tile.appendChild(count);

    tile.addEventListener('click', () => ctx.api.enterFolder(node.path));
    return tile;
  }

  function documentRowFor(doc, ctx) {
    return Contract.documentRow(doc, {
      selected: ctx.selection.has(doc.id),
      columns: ['title', 'type', 'size', 'added', 'progress'],
      onActivate: (item) => ctx.api.open(item),
      onSelect: (item, event) => ctx.api.select(item, event),
      onMenu: (item, event) => {
        if (window.ExplorerInteractions) window.ExplorerInteractions.openMenu(item, event, ctx);
      }
    });
  }

  function mount(container, ctx) {
    host = container;
    const scroller = document.createElement('div');
    scroller.className = 'explorer-scroll';
    host.appendChild(scroller);

    const roots = (ctx.groups && ctx.groups.roots) || [];
    const currentPath = ctx.folderPath || null;
    const node = currentPath ? findNode(roots, currentPath) : null;

    // Breadcrumb. Each segment is a real destination, so the trail is navigation
    // rather than decoration.
    const crumbs = document.createElement('div');
    crumbs.className = 'explorer-crumbs';
    const rootCrumb = document.createElement('button');
    rootCrumb.type = 'button';
    rootCrumb.className = 'explorer-crumbs__item';
    rootCrumb.textContent = Contract.SCOPES.find((section) => section.id === ctx.scope)?.label || 'All folders';
    rootCrumb.addEventListener('click', () => ctx.api.enterFolder(null));
    crumbs.appendChild(rootCrumb);

    if (currentPath) {
      // Only ancestors that exist in the tree become crumbs. A crumb that leads
      // to an empty screen is a dead end dressed up as navigation.
      for (const ancestor of ancestorChain(roots, currentPath)) {
        const separator = document.createElement('span');
        separator.className = 'explorer-crumbs__sep';
        separator.textContent = '›';
        crumbs.appendChild(separator);
        const crumb = document.createElement('button');
        crumb.type = 'button';
        crumb.className = 'explorer-crumbs__item';
        crumb.textContent = ancestor.name;
        crumb.title = ancestor.path;
        crumb.addEventListener('click', () => ctx.api.enterFolder(ancestor.path));
        crumbs.appendChild(crumb);
      }
    }

    scroller.appendChild(crumbs);

    const children = currentPath
      ? (node ? node.children || [] : [])
      : roots;

    if (!currentPath && !children.length) {
      host.replaceChildren(Contract.emptyState({
        icon: 'folder',
        title: 'No folders to show',
        body: 'Folders appear here when your documents live in directories Flipbook can see.',
        action: { label: 'Scan now', onClick: () => ctx.api.runIndex() }
      }));
      return;
    }

    if (children.length) {
      const section = document.createElement('section');
      section.className = 'explorer-folders';
      const heading = document.createElement('h2');
      heading.className = 'explorer-section-title';
      heading.textContent = currentPath ? 'Folders inside' : 'Folders';
      section.appendChild(heading);
      const grid = document.createElement('div');
      grid.className = 'explorer-folder-grid';
      for (const child of children) grid.appendChild(folderTile(child, ctx));
      section.appendChild(grid);
      scroller.appendChild(section);
    }

    // Documents in *this* directory. The snapshot for a drilled folder already
    // includes descendants; the directory compare keeps the list honest about
    // what is here rather than what is below.
    const rows = (ctx.rows || []).filter((doc) => {
      if (!doc.path) return false;
      const dir = doc.path.slice(0, doc.path.lastIndexOf('/')) || '/';
      return currentPath ? dir === currentPath : false;
    });

    if (rows.length) {
      const section = document.createElement('section');
      section.className = 'explorer-section';
      const heading = document.createElement('h2');
      heading.className = 'explorer-section-title';
      heading.textContent = 'Documents here';
      section.appendChild(heading);
      for (const doc of rows) section.appendChild(documentRowFor(doc, ctx));
      scroller.appendChild(section);
    } else if (currentPath && node && !children.length) {
      scroller.appendChild(Contract.emptyState({
        icon: 'folder',
        title: currentPath.split('/').pop() || currentPath,
        body: 'This folder has no documents Flipbook can index.'
      }));
    }
  }

  function updateSelection(ids) {
    if (!host) return;
    const selected = new Set(ids || []);
    for (const row of host.querySelectorAll('[data-id]')) {
      const isSelected = selected.has(Number(row.dataset.id));
      row.classList.toggle(Contract.CLASSES.selected, isSelected);
    }
  }

  function destroy() {
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.folders = { id: 'folders', mount, updateSelection, destroy };
})();
