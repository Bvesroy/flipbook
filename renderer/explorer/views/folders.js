/* ============================================================================
   Library Explorer — Folder view.

   The tree here is the tree on disk, plus the folder links the user registered
   (a Drive folder has no disk path and still belongs in the list). Nodes are
   addressed by their stable `key` — `dir:/Users/…` or `link:12` — so a cloud
   folder and a directory are navigated the same way and neither has to pretend
   to be a path it does not have.

   Navigation is a drill-down with a breadcrumb, the way Finder works. A
   directory with no indexed documents still appears if it is a registered
   folder link, and says so if the volume is gone.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;

  let host = null;

  const keyOf = (node) => (node && node.key) || (node && node.path ? `dir:${node.path}` : null);

  function findNode(roots, target) {
    if (!target) return null;
    const walk = (nodes) => {
      for (const node of nodes || []) {
        if (keyOf(node) === target) return node;
        const hit = walk(node.children);
        if (hit) return hit;
      }
      return null;
    };
    return walk(roots);
  }

  /** The node chain from the top of the tree down to `target`. */
  function ancestorChain(roots, target) {
    const path = [];
    const walk = (nodes, trail) => {
      for (const node of nodes || []) {
        const next = [...trail, node];
        if (keyOf(node) === target) {
          path.push(...next);
          return true;
        }
        if (walk(node.children, next)) return true;
      }
      return false;
    };
    walk(roots, []);
    return path;
  }

  function folderTile(node, ctx) {
    const key = keyOf(node);
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'explorer-folder' + (node.missing ? ' is-missing' : '');
    tile.dataset.folderKey = key || '';
    tile.dataset.folderPath = node.path || '';
    tile.title = node.path || `${node.name} — ${node.provider === 'gdrive' ? 'Google Drive folder' : 'cloud folder'}`;

    const icon = document.createElement('span');
    icon.className = 'explorer-folder__icon';
    if (window.Icons) {
      const name = node.kind === 'cloud-folder' ? 'cloud' : node.kind === 'folder-link' ? 'link' : 'folder';
      icon.appendChild(window.Icons.icon(name, { size: 20 }));
    }
    tile.appendChild(icon);

    const text = document.createElement('span');
    text.className = 'explorer-folder__text';
    const name = document.createElement('span');
    name.className = 'explorer-folder__name';
    name.textContent = node.name;
    text.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'explorer-folder__meta';
    const count = Number(node.totalCount) || 0;
    meta.textContent = node.missing
      ? 'Not available'
      : count === 1 ? '1 document' : `${count} documents`;
    text.appendChild(meta);
    tile.appendChild(text);

    const badge = document.createElement('span');
    badge.className = 'explorer-folder__count';
    badge.textContent = count ? String(count) : '';
    tile.appendChild(badge);

    tile.addEventListener('click', () => ctx.api.enterFolder(key));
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
    const requested = ctx.folderKey || (ctx.folderPath ? `dir:${ctx.folderPath}` : null);
    // A key from a previous scope is not in this tree any more. Falling back to
    // the root listing is honest; an empty screen for a folder that exists
    // somewhere else is not.
    const node = requested ? findNode(roots, requested) : null;
    const currentKey = node ? requested : null;

    const crumbs = document.createElement('div');
    crumbs.className = 'explorer-crumbs';
    const rootCrumb = document.createElement('button');
    rootCrumb.type = 'button';
    rootCrumb.className = 'explorer-crumbs__item';
    rootCrumb.textContent = Contract.SCOPES.find((section) => section.id === ctx.scope)?.label || 'All folders';
    rootCrumb.addEventListener('click', () => ctx.api.enterFolder(null));
    crumbs.appendChild(rootCrumb);

    // Only ancestors that exist in the tree become crumbs. A crumb that leads
    // to an empty screen is a dead end dressed up as navigation.
    for (const ancestor of currentKey ? ancestorChain(roots, currentKey) : []) {
      const separator = document.createElement('span');
      separator.className = 'explorer-crumbs__sep';
      separator.textContent = '›';
      crumbs.appendChild(separator);
      const crumb = document.createElement('button');
      crumb.type = 'button';
      crumb.className = 'explorer-crumbs__item';
      crumb.textContent = ancestor.name;
      crumb.title = ancestor.path || ancestor.name;
      crumb.addEventListener('click', () => ctx.api.enterFolder(keyOf(ancestor)));
      crumbs.appendChild(crumb);
    }

    scroller.appendChild(crumbs);

    const children = node ? node.children || [] : roots;

    if (!node && !children.length) {
      host.replaceChildren(Contract.emptyState({
        icon: 'folder',
        title: 'No folders to show',
        body: 'Folders appear here when your documents live in directories Flipbook can see, or when you add a folder in the sidebar.',
        action: { label: 'Scan now', onClick: () => ctx.api.runIndex() }
      }));
      return;
    }

    if (children.length) {
      const section = document.createElement('section');
      section.className = 'explorer-folders';
      const heading = document.createElement('h2');
      heading.className = 'explorer-section-title';
      heading.textContent = node ? 'Folders inside' : 'Folders';
      section.appendChild(heading);
      const grid = document.createElement('div');
      grid.className = 'explorer-folder-grid';
      for (const child of children) grid.appendChild(folderTile(child, ctx));
      section.appendChild(grid);
      scroller.appendChild(section);
    }

    // Documents in *this* place. A registered cloud folder is not a directory on
    // this machine: its documents are whatever the folder holds, which is
    // exactly what the snapshot already returned for its filter. A directory is
    // matched by its own path, so the list stays honest about what is here
    // rather than what is below.
    const isCloudNode = node && node.kind === 'cloud-folder';
    const rows = isCloudNode
      ? (ctx.rows || []).slice()
      : (ctx.rows || []).filter((doc) => {
        if (!doc.path) return false;
        const dir = doc.path.slice(0, doc.path.lastIndexOf('/')) || '/';
        return node && node.path ? dir === node.path : false;
      });

    if (rows.length) {
      const section = document.createElement('section');
      section.className = 'explorer-section';
      const heading = document.createElement('h2');
      heading.className = 'explorer-section-title';
      heading.textContent = isCloudNode ? 'Documents in this folder' : 'Documents here';
      section.appendChild(heading);
      for (const doc of rows) section.appendChild(documentRowFor(doc, ctx));
      scroller.appendChild(section);
    } else if (node && !children.length) {
      scroller.appendChild(Contract.emptyState({
        icon: 'folder',
        title: node.name || 'This folder',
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
