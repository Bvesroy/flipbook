/* ============================================================================
   Library Explorer — Grid view.

   Cards, one document each, with the cover the rest of Flipbook already renders.
   The view owns nothing but its DOM: rows arrive from the shell, selection goes
   back through `ctx.api.select`.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;
  let host = null;

  function mount(container, ctx) {
    host = container;
    const rows = ctx.rows || [];

    if (!rows.length) {
      host.appendChild(Contract.emptyState({
        icon: ctx.query || Object.keys(ctx.filters || {}).length ? 'search' : 'books',
        title: ctx.query ? `Nothing matches “${ctx.query}”` : 'Nothing here yet',
        body: ctx.smartCollectionId != null
          ? 'No document in this section fits this collection yet.'
          : 'Import a document, or scan the library to pick up the files you already have.',
        action: { label: 'Scan now', onClick: () => ctx.api.runIndex() }
      }));
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'explorer-grid';
    grid.setAttribute('role', 'listbox');
    grid.setAttribute('aria-multiselectable', 'true');
    grid.dataset.explorerGrid = '1';

    for (const doc of rows) {
      const card = Contract.documentCard(doc, {
        selected: ctx.selection.has(doc.id),
        onActivate: (item) => ctx.api.open(item),
        onSelect: (item, event) => ctx.api.select(item, event),
        onMenu: (item, event) => {
          if (window.ExplorerInteractions) {
            window.ExplorerInteractions.openMenu(item, event, ctx);
          }
        }
      });
      grid.appendChild(card);
    }

    host.appendChild(grid);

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
        // Raise the window rather than paginating: a five-hundred-document
        // section is a normal library, and paging through it in a desktop app
        // would be a web habit that does not belong here.
        if (window.ExplorerShell) window.ExplorerShell.open(ctx.scope, { limit: Math.min(5000, ctx.total) });
      });
      more.appendChild(button);
      host.appendChild(more);
    }
  }

  /** Repaint selection without rebuilding every card, so a click stays instant. */
  function updateSelection(ids) {
    if (!host) return;
    const selected = new Set(ids || []);
    for (const card of host.querySelectorAll('[data-id]')) {
      const isSelected = selected.has(Number(card.dataset.id));
      card.classList.toggle(Contract.CLASSES.selected, isSelected);
      card.setAttribute('aria-selected', String(isSelected));
    }
  }

  function destroy() {
    host = null;
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.grid = { id: 'grid', mount, updateSelection, destroy };
})();
