/* ============================================================================
   Organization & Knowledge Tree Component
   Owns the hierarchical subject & topic tree in the left sidebar, category
   browsing, category CRUD, move operations, and sidebar rendering.
   ========================================================================== */
(() => {
  const { $, toast, prompt: promptDialog, confirm: confirmDialog } = window.FB;
  const Store = window.Store;

  let activeContextMenu = null;

  function closeMenu() {
    if (activeContextMenu) {
      activeContextMenu.remove();
      activeContextMenu = null;
    }
  }

  document.addEventListener('click', closeMenu);
  document.addEventListener('contextmenu', (e) => {
    if (activeContextMenu && !activeContextMenu.contains(e.target)) {
      closeMenu();
    }
  });

  /**
   * Render the category tree node recursively.
   */
  function renderTreeNode(node, depth = 0) {
    const s = Store.state;
    const hasChildren = node.children && node.children.length > 0;
    const isExpanded = Store.isCategoryExpanded(node.id);
    const isActive = s.view === 'category' && s.categoryId === node.id;

    const frag = document.createDocumentFragment();

    const row = document.createElement('div');
    row.className = 'org-tree__node' + (isActive ? ' is-active' : '');
    row.dataset.category = String(node.id);
    row.style.paddingLeft = `calc(var(--space-2) + ${depth * 14}px)`;

    // Chevron button for expand/collapse
    const chevron = document.createElement('button');
    chevron.className = 'org-tree__chevron' + (hasChildren ? '' : ' is-leaf');
    chevron.type = 'button';
    chevron.setAttribute('aria-label', hasChildren ? (isExpanded ? 'Collapse' : 'Expand') : 'Leaf');
    if (hasChildren) {
      chevron.appendChild(window.Icons.icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 11 }));
      chevron.addEventListener('click', (e) => {
        e.stopPropagation();
        Store.toggleCategoryExpanded(node.id);
        renderTree();
      });
    }
    row.appendChild(chevron);

    // Icon
    const iconSpan = document.createElement('span');
    iconSpan.className = 'org-tree__icon';
    iconSpan.appendChild(window.Icons.icon(depth === 0 ? 'tree' : 'folder', { size: 13 }));
    row.appendChild(iconSpan);

    // Label
    const label = document.createElement('span');
    label.className = 'org-tree__label';
    label.textContent = node.name;
    label.title = node.name;
    row.appendChild(label);

    // Document count badge
    const count = document.createElement('span');
    count.className = 'org-tree__count';
    const totalCount = node.documentCount !== undefined ? node.documentCount : node.directCount;
    count.textContent = totalCount ? String(totalCount) : '';
    row.appendChild(count);

    // Click to open category
    row.addEventListener('click', async (e) => {
      e.stopPropagation();
      await openCategory(node.id);
    });

    // Context menu
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      showCategoryContextMenu(e, node);
    });

    frag.appendChild(row);

    // Children
    if (hasChildren && isExpanded) {
      const childContainer = document.createElement('div');
      childContainer.className = 'org-tree__children';
      for (const child of node.children) {
        childContainer.appendChild(renderTreeNode(child, depth + 1));
      }
      frag.appendChild(childContainer);
    }

    return frag;
  }

  /**
   * Render the category tree into the sidebar container.
   */
  function renderTree() {
    const container = $('categoryTree');
    if (!container) return;
    container.replaceChildren();

    const tree = Store.state.categoryTree || [];
    if (tree.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sidebar__hint';
      empty.textContent = 'No categories yet';
      container.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const root of tree) {
      frag.appendChild(renderTreeNode(root, 0));
    }
    container.appendChild(frag);
  }

  /**
   * Navigate to a category view.
   */
  async function openCategory(categoryId) {
    try {
      const [pathNodes, books] = await Promise.all([
        window.flipbook.categories.path(categoryId),
        window.flipbook.categories.books(categoryId, { recursive: true, sort: Store.state.sort })
      ]);
      Store.navigate('category', {
        categoryId,
        categoryPath: pathNodes,
        books
      });
      Store.set({ books });
      await window.Library.refresh();
    } catch (err) {
      toast('Could not open category: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Navigate to a tag view.
   */
  async function openTag(tagName) {
    try {
      const books = await window.flipbook.tags.books(tagName, { sort: Store.state.sort });
      Store.navigate('tag', {
        tagName,
        books
      });
      Store.set({ books });
      await window.Library.refresh();
    } catch (err) {
      toast('Could not open tag: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Category Context Menu.
   */
  function showCategoryContextMenu(e, category) {
    closeMenu();

    const menu = document.createElement('div');
    menu.className = 'menu popover popover--menu is-open';
    menu.style.position = 'fixed';
    menu.style.left = `${Math.min(e.clientX, window.innerWidth - 180)}px`;
    menu.style.top = `${Math.min(e.clientY, window.innerHeight - 180)}px`;
    menu.style.zIndex = '9999';

    function menuItem(label, icon, onClick) {
      const item = document.createElement('button');
      item.className = 'menuitem';
      item.type = 'button';
      if (icon) item.appendChild(window.Icons.icon(icon, { size: 13 }));
      const span = document.createElement('span');
      span.textContent = label;
      item.appendChild(span);
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        onClick();
      });
      return item;
    }

    menu.appendChild(menuItem('Open', 'folder', () => openCategory(category.id)));
    menu.appendChild(menuItem('Add Subcategory…', 'plus', () => promptAddCategory(category.id)));
    menu.appendChild(menuItem('AI Reorganize Category…', 'sparkles', () => {
      if (window.AIOrganizeModal) {
        window.AIOrganizeModal.open({
          scope: 'category',
          categoryId: category.id,
          categoryName: category.name
        });
      }
    }));
    menu.appendChild(menuItem('Rename…', 'pencil', () => promptRenameCategory(category)));
    menu.appendChild(menuItem('Move To…', 'arrowLeft', () => promptMoveCategory(category)));

    const sep = document.createElement('div');
    sep.className = 'menu__sep';
    menu.appendChild(sep);

    const delItem = menuItem('Delete Category…', 'trash', () => confirmDeleteCategory(category));
    delItem.classList.add('menuitem--danger');
    menu.appendChild(delItem);

    document.body.appendChild(menu);
    activeContextMenu = menu;
  }

  /**
   * Add a new category (root or child).
   */
  async function promptAddCategory(parentId = null) {
    const title = parentId ? 'New Subcategory' : 'New Category';
    const name = await promptDialog(title, '', { confirm: 'Create' });
    if (!name || !name.trim()) return;

    try {
      const created = await window.flipbook.categories.create({
        name: name.trim(),
        parentId: parentId || null
      });
      if (parentId) {
        Store.setCategoryExpanded(parentId, true);
      }
      toast(`Category "${created.name}" created`);
      await refreshCategories();
    } catch (err) {
      toast('Failed to create category: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Rename a category.
   */
  async function promptRenameCategory(category) {
    const name = await promptDialog('Rename Category', category.name, { confirm: 'Rename' });
    if (!name || !name.trim() || name.trim() === category.name) return;

    try {
      await window.flipbook.categories.update(category.id, { name: name.trim() });
      toast('Category renamed');
      await refreshCategories();
      if (Store.state.view === 'category' && Store.state.categoryId === category.id) {
        await openCategory(category.id);
      }
    } catch (err) {
      toast('Failed to rename category: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Move a category to a different parent.
   */
  async function promptMoveCategory(category) {
    const all = await window.flipbook.categories.list();
    // Exclude self
    const candidates = all.filter((c) => c.id !== category.id);

    // Simple option list
    const options = [
      'Top Level (Root)',
      ...candidates.map((c) => `${c.name} [ID: ${c.id}]`)
    ];

    const chosen = await promptDialog(
      `Move "${category.name}" to:`,
      options[0],
      { confirm: 'Move' }
    );
    if (!chosen) return;

    let targetParentId = null;
    if (chosen !== 'Top Level (Root)') {
      const match = /\[ID:\s*(\d+)\]/.exec(chosen);
      if (match) {
        targetParentId = Number(match[1]);
      } else {
        const found = candidates.find((c) => c.name.toLowerCase() === chosen.trim().toLowerCase());
        if (found) targetParentId = found.id;
      }
    }

    try {
      await window.flipbook.categories.move(category.id, targetParentId);
      if (targetParentId) {
        Store.setCategoryExpanded(targetParentId, true);
      }
      toast('Category moved');
      await refreshCategories();
    } catch (err) {
      toast('Failed to move category: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Delete category with confirmation.
   */
  async function confirmDeleteCategory(category) {
    const confirmed = await confirmDialog({
      title: `Delete Category "${category.name}"?`,
      message: 'This will remove this category and its subcategories. Documents will not be deleted from your library.',
      confirm: 'Delete',
      danger: true
    });
    if (!confirmed) return;

    try {
      await window.flipbook.categories.delete(category.id);
      toast('Category deleted');
      if (Store.state.view === 'category' && Store.state.categoryId === category.id) {
        Store.navigate('all');
      }
      await refreshCategories();
      await window.Library.refresh();
    } catch (err) {
      toast('Failed to delete category: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Refresh category tree and tags from store.
   */
  async function refreshCategories() {
    try {
      const [categoryTree, tags] = await Promise.all([
        window.flipbook.categories.tree({ includeCounts: true }),
        window.flipbook.tags.list()
      ]);
      Store.set({ categoryTree, tags });
      renderTree();
    } catch (err) {
      /* ignore background refresh error */
    }
  }

  // Setup buttons
  function init() {
    const newBtn = $('newCategoryBtn');
    if (newBtn) {
      newBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        promptAddCategory(null);
      });
    }

    const aiBtn = $('aiOrganizeBtn');
    if (aiBtn) {
      aiBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.AIOrganizeModal) window.AIOrganizeModal.open();
      });
    }

    const aiActionBtn = $('aiOrganizeActionBtn');
    if (aiActionBtn) {
      aiActionBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (window.AIOrganizeModal) window.AIOrganizeModal.open();
      });
    }
  }

  window.Organization = {
    init,
    renderTree,
    refreshCategories,
    openCategory,
    openTag,
    promptAddCategory,
    promptRenameCategory,
    promptMoveCategory,
    confirmDeleteCategory
  };
})();
