/* ============================================================================
   Library Explorer — List view.

   Detailed rows with a header that sorts. The header is the sort control: a
   list whose columns look clickable and are not is worse than a list with no
   header at all.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;

  const COLUMNS = [
    { id: 'title', label: 'Name', sort: 'title', width: 'minmax(220px, 2.4fr)' },
    { id: 'author', label: 'Author', sort: 'author', width: 'minmax(120px, 1.2fr)' },
    { id: 'type', label: 'Type', sort: 'type', width: '92px' },
    { id: 'size', label: 'Size', sort: 'size', width: '84px' },
    { id: 'pages', label: 'Pages', sort: 'pages', width: '72px' },
    { id: 'year', label: 'Year', sort: 'published', width: '66px' },
    { id: 'added', label: 'Added', sort: 'added', width: '104px' },
    { id: 'progress', label: 'Progress', sort: 'progress', width: '126px' }
  ];

  let host = null;

  function mount(container, ctx) {
    host = container;
    const rows = ctx.rows || [];

    const table = document.createElement('div');
    table.className = 'explorer-table';
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', 'Documents');

    const header = document.createElement('div');
    header.className = 'explorer-table__head';
    header.setAttribute('role', 'row');
    header.style.gridTemplateColumns = COLUMNS.map((column) => column.width).join(' ');

    for (const column of COLUMNS) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'explorer-table__th';
      cell.setAttribute('role', 'columnheader');
      cell.textContent = column.label;
      const active = ctx.sort === column.sort;
      cell.classList.toggle('is-sorted', active);
      if (active) {
        cell.dataset.order = ctx.order;
        const marker = document.createElement('span');
        marker.className = 'explorer-table__sortmark';
        marker.textContent = ctx.order === 'asc' ? '↑' : '↓';
        cell.appendChild(marker);
      }
      cell.addEventListener('click', () => {
        ctx.api.setSort(column.sort, active ? (ctx.order === 'asc' ? 'desc' : 'asc') : null);
      });
      header.appendChild(cell);
    }
    table.appendChild(header);

    if (!rows.length) {
      host.appendChild(table);
      host.appendChild(Contract.emptyState({
        icon: ctx.query ? 'search' : 'books',
        title: ctx.query ? `Nothing matches “${ctx.query}”` : 'No documents in this view',
        body: 'Adjust the filters, or scan the library to index what is already on this Mac.',
        action: { label: 'Scan now', onClick: () => ctx.api.runIndex() }
      }));
      return;
    }

    const body = document.createElement('div');
    body.className = 'explorer-table__body';
    body.setAttribute('role', 'rowgroup');
    body.style.setProperty('--explorer-columns', COLUMNS.map((column) => column.width).join(' '));

    for (const doc of rows) {
      const row = Contract.documentRow(doc, {
        selected: ctx.selection.has(doc.id),
        columns: COLUMNS.map((column) => column.id),
        onActivate: (item) => ctx.api.open(item),
        onSelect: (item, event) => ctx.api.select(item, event),
        onMenu: (item, event) => {
          if (window.ExplorerInteractions) {
            window.ExplorerInteractions.openMenu(item, event, ctx);
          }
        }
      });
      row.style.gridTemplateColumns = COLUMNS.map((column) => column.width).join(' ');
      body.appendChild(row);
    }

    table.appendChild(body);
    host.appendChild(table);

    if (ctx.total > rows.length) {
      const more = document.createElement('div');
      more.className = 'explorer__more';
      const label = document.createElement('span');
      label.textContent = `${(ctx.total - rows.length).toLocaleString()} more not shown`;
      more.appendChild(label);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn--quiet btn--sm';
      button.textContent = 'Show all';
      button.addEventListener('click', () => {
        if (window.ExplorerShell) window.ExplorerShell.open(ctx.scope, { limit: Math.min(5000, ctx.total) });
      });
      more.appendChild(button);
      host.appendChild(more);
    }
  }

  function updateSelection(ids) {
    if (!host) return;
    const selected = new Set(ids || []);
    for (const row of host.querySelectorAll('[data-id]')) {
      const isSelected = selected.has(Number(row.dataset.id));
      row.classList.toggle(Contract.CLASSES.selected, isSelected);
      row.setAttribute('aria-selected', String(isSelected));
    }
  }

  function destroy() {
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.list = { id: 'list', mount, updateSelection, destroy, COLUMNS };
})();
