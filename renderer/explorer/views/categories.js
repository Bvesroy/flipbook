/* ============================================================================
   Library Explorer — Category view.

   The subject tree on the left is the user's own taxonomy (the categories the
   organisation features and the sidebar already maintain). The right pane is
   the documents filed under whatever is selected, counted from the same result
   set as every other view — so a category that says "12" shows twelve rows.

   Nothing here creates a category; that belongs to Organisation. This view is
   for navigating a structure that already exists.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;
  const EXPANDED = new Set();

  let host = null;

  function flatten(nodes, depth = 0, out = []) {
    for (const node of nodes || []) {
      out.push({ ...node, depth });
      flatten(node.children, depth + 1, out);
    }
    return out;
  }

  function treeRow(node, ctx) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'explorer-cat' + (String(ctx.filters.categoryId) === String(node.id) ? ' is-active' : '');
    row.style.paddingLeft = `${8 + node.depth * 14}px`;
    row.dataset.categoryId = String(node.id);

    const hasChildren = node.children && node.children.length > 0;
    const chevron = document.createElement('span');
    chevron.className = 'explorer-cat__chevron';
    if (hasChildren && window.Icons) {
      chevron.appendChild(window.Icons.icon(EXPANDED.has(node.id) ? 'chevron-down' : 'chevron-right', { size: 10 }));
    }
    row.appendChild(chevron);

    if (node.color) {
      const swatch = document.createElement('span');
      swatch.className = 'explorer-cat__swatch';
      swatch.style.background = node.color;
      row.appendChild(swatch);
    } else if (window.Icons) {
      const icon = document.createElement('span');
      icon.className = 'explorer-cat__icon';
      icon.appendChild(window.Icons.icon(node.depth === 0 ? 'tree' : 'folder', { size: 12 }));
      row.appendChild(icon);
    }

    const name = document.createElement('span');
    name.className = 'explorer-cat__name';
    name.textContent = node.name;
    name.title = node.name;
    row.appendChild(name);

    const count = document.createElement('span');
    count.className = 'explorer-cat__count';
    count.textContent = node.totalCount ? String(node.totalCount) : '';
    row.appendChild(count);

    row.addEventListener('click', (event) => {
      // A chevron toggles the twig; anywhere else selects the subject.
      if (event.target.closest('.explorer-cat__chevron') && hasChildren) {
        event.stopPropagation();
        if (EXPANDED.has(node.id)) EXPANDED.delete(node.id);
        else EXPANDED.add(node.id);
        if (window.ExplorerShell) window.ExplorerShell.reload();
        return;
      }
      ctx.api.setFilter({ categoryId: ctx.filters.categoryId === node.id ? null : node.id });
    });

    return row;
  }

  function mount(container, ctx) {
    host = container;
    const split = document.createElement('div');
    split.className = 'explorer-split';
    host.appendChild(split);

    const rail = document.createElement('aside');
    rail.className = 'explorer-split__rail';
    rail.setAttribute('aria-label', 'Categories');
    split.appendChild(rail);

    const pane = document.createElement('div');
    pane.className = 'explorer-split__pane';
    split.appendChild(pane);

    const tree = (ctx.groups && ctx.groups.tree) || [];
    if (!tree.length) {
      split.remove();
      host.appendChild(Contract.emptyState({
        icon: 'tree',
        title: 'No categories yet',
        body: 'Organise your library into subjects and they will appear here.',
        action: {
          label: 'Open Organisation',
          onClick: () => window.Store && window.Store.navigate('home')
        }
      }));
      return;
    }

    const all = flatten(tree);
    // A category with children is collapsed until the user opens it, unless a
    // descendant is the current filter — then its whole lineage is open, or the
    // selected subject would be invisible inside a closed parent.
    const selectedId = ctx.filters.categoryId;
    if (selectedId != null) {
      for (const node of all) {
        if (String(node.id) === String(selectedId)) EXPANDED.add(node.id);
      }
      for (const node of all) {
        if ((node.children || []).some((child) => String(child.id) === String(selectedId))) EXPANDED.add(node.id);
      }
    }

    const railHeader = document.createElement('div');
    railHeader.className = 'explorer-split__title';
    railHeader.textContent = 'Subjects';
    rail.appendChild(railHeader);

    const renderNodes = (nodes) => {
      for (const node of nodes) {
        const depth = all.find((entry) => entry.id === node.id)?.depth || 0;
        rail.appendChild(treeRow({ ...node, depth }, ctx));
        if (EXPANDED.has(node.id) && node.children && node.children.length) renderNodes(node.children);
      }
    };
    renderNodes(tree);

    // Right pane.
    const heading = document.createElement('div');
    heading.className = 'explorer-split__title';

    if (selectedId == null) {
      heading.textContent = 'Top-level subjects';
      pane.appendChild(heading);
      const board = document.createElement('div');
      board.className = 'explorer-cat-board';
      for (const node of tree) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'explorer-cat-card';
        if (node.color) card.style.setProperty('--cat-color', node.color);
        const name = document.createElement('span');
        name.className = 'explorer-cat-card__name';
        name.textContent = node.name;
        card.appendChild(name);
        const meta = document.createElement('span');
        meta.className = 'explorer-cat-card__meta';
        meta.textContent = `${node.totalCount} ${node.totalCount === 1 ? 'document' : 'documents'}`;
        card.appendChild(meta);
        card.addEventListener('click', () => ctx.api.setFilter({ categoryId: node.id }));
        board.appendChild(card);
      }
      pane.appendChild(board);
      return;
    }

    const selected = all.find((node) => String(node.id) === String(selectedId));
    heading.textContent = selected ? selected.name : 'Category';
    pane.appendChild(heading);

    const rows = ctx.rows || [];
    if (!rows.length) {
      pane.appendChild(Contract.emptyState({
        icon: 'books',
        title: 'Nothing filed here',
        body: 'Documents you assign to this subject will appear in this pane.'
      }));
      return;
    }

    const list = document.createElement('div');
    list.className = 'explorer-list explorer-list--flush';
    for (const doc of rows) {
      list.appendChild(Contract.documentRow(doc, {
        selected: ctx.selection.has(doc.id),
        columns: ['title', 'author', 'type', 'year', 'progress'],
        onActivate: (item) => ctx.api.open(item),
        onSelect: (item, event) => ctx.api.select(item, event),
        onMenu: (item, event) => {
          if (window.ExplorerInteractions) window.ExplorerInteractions.openMenu(item, event, ctx);
        }
      }));
    }
    pane.appendChild(list);
  }

  function updateSelection(ids) {
    if (!host) return;
    const selected = new Set(ids || []);
    for (const row of host.querySelectorAll('[data-id]')) {
      row.classList.toggle(Contract.CLASSES.selected, selected.has(Number(row.dataset.id)));
    }
  }

  function destroy() {
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.categories = { id: 'categories', mount, updateSelection, destroy };
})();
