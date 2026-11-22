/* ============================================================================
   Workspace overview.

   Every open document in every workspace, with its reading progress, grouped by
   the workspace it belongs to. Three jobs:

     * find a document you opened somewhere and cannot place;
     * move a document to another workspace or group without hunting for the tab;
     * see what is actually open, including tabs whose pane was unloaded to
       reclaim memory — those are still open, they are just not rendered.

   Progress comes from the library rows (page count and last page), not from a
   guess, and a document with no page count shows "unknown" rather than a fake
   bar.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function debounce(fn, ms) {
    let t = 0;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function mount(host, ctx, payload = {}) {
    const state = {
      rows: [],
      books: new Map(),
      query: '',
      scope: payload.workspaceId || 'all',
      sort: 'recent',
      filter: 'all',
      dragging: null
    };

    host.textContent = '';
    const bar = node('div', 'sp-overview__bar');
    const search = node('input', 'sp-input sp-input--search');
    search.type = 'search';
    search.placeholder = 'Filter by title, author or workspace…';
    search.setAttribute('aria-label', 'Filter open documents');

    const scopeSel = node('select', 'sp-input sp-input--compact');
    const filterSel = node('select', 'sp-input sp-input--compact');
    const sortSel = node('select', 'sp-input sp-input--compact');
    for (const [value, label] of [['all', 'All workspaces'], ['active', 'This workspace']]) {
      const option = node('option', null, label);
      option.value = value;
      scopeSel.append(option);
    }
    for (const [value, label] of [['all', 'Everything'], ['progress', 'In progress'], ['unstarted', 'Not started'], ['pinned', 'Pinned']]) {
      const option = node('option', null, label);
      option.value = value;
      filterSel.append(option);
    }
    for (const [value, label] of [['recent', 'Recently used'], ['title', 'Title'], ['progress', 'Progress']]) {
      const option = node('option', null, label);
      option.value = value;
      sortSel.append(option);
    }
    scopeSel.value = state.scope === 'all' ? 'all' : 'active';
    filterSel.value = state.filter;
    sortSel.value = state.sort;
    bar.append(search, node('span', 'sp-grow'), scopeSel, filterSel, sortSel);
    const list = node('div', 'sp-overview__list');
    const summary = node('div', 'sp-overview__summary');
    host.append(bar, summary, list);

    async function load() {
      const rows = (window.TabManager && window.TabManager.spaceOverview()) || [];
      state.rows = rows;
      try {
        const books = (await api().listBooks({ limit: 2000 })) || [];
        state.books = new Map(books.map((b) => [Number(b.id), b]));
      } catch (_) {
        state.books = new Map();
      }
      render();
    }

    function enriched() {
      return state.rows.map((row) => {
        const book = state.books.get(Number(row.bookId)) || {};
        const pageCount = Number(book.page_count || book.pageCount || 0);
        const lastPage = Number(book.last_page || book.lastPage || row.page || 1);
        const progress = pageCount ? Math.max(0, Math.min(1, lastPage / pageCount)) : null;
        return {
          ...row,
          // A tab can be opened before the library row is read, which leaves it
          // without a title. The book is the authority for the document's name;
          // the tab is only the authority for its reading position.
          title: (book.title && (!row.title || row.title === 'Untitled')) ? book.title : row.title,
          author: book.author || '',
          pageCount,
          lastPage,
          progress,
          thumb_url: book.thumb_url || book.thumbUrl || null,
          pinned: Boolean(row.pinned)
        };
      });
    }

    function visible() {
      const query = state.query.toLowerCase();
      let rows = enriched();
      if (state.scope !== 'all') rows = rows.filter((r) => r.workspaceId === ctx.spaceId);
      if (state.filter === 'progress') rows = rows.filter((r) => r.progress != null && r.progress > 0.005 && r.progress < 0.995);
      if (state.filter === 'unstarted') rows = rows.filter((r) => !r.page || r.page <= 1);
      if (state.filter === 'pinned') rows = rows.filter((r) => r.pinned);
      if (query) {
        rows = rows.filter((r) =>
          `${r.title} ${r.author} ${r.workspaceName} ${r.groupName || ''}`.toLowerCase().includes(query)
        );
      }
      if (state.sort === 'title') rows.sort((a, b) => String(a.title).localeCompare(String(b.title)));
      else if (state.sort === 'progress') rows.sort((a, b) => (b.progress || 0) - (a.progress || 0));
      else rows.sort((a, b) => String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')));
      return rows;
    }

    function card(row) {
      const el = node('article', 'sp-doc');
      el.dataset.book = String(row.bookId);
      el.tabIndex = 0;
      el.draggable = true;
      el.addEventListener('dragstart', (e) => {
        state.dragging = row;
        el.classList.add('is-dragging');
        try {
          e.dataTransfer.setData('text/plain', String(row.bookId));
          e.dataTransfer.effectAllowed = 'move';
        } catch (_) {}
      });
      el.addEventListener('dragend', () => {
        state.dragging = null;
        el.classList.remove('is-dragging');
      });
      el.addEventListener('click', () => open(row));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open(row);
        }
      });

      const cover = node('div', 'sp-doc__cover');
      if (row.thumb_url) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.src = row.thumb_url;
        cover.append(img);
      } else {
        cover.append(icon('doc', 20));
      }
      const body = node('div', 'sp-doc__body');
      body.append(node('div', 'sp-doc__title', row.title));
      if (row.author) body.append(node('div', 'sp-doc__author', row.author));
      const meta = node('div', 'sp-doc__meta');
      const dot = node('span', 'sp-doc__dot');
      dot.style.setProperty('--space-color', ctx.colorHex(row.workspaceColor));
      meta.append(dot, node('span', null, row.workspaceName));
      if (row.groupName) meta.append(node('span', 'sp-doc__group', row.groupName));
      if (row.pinned) meta.append(icon('pin', 10));
      if (!row.shown) meta.append(node('span', 'sp-doc__unloaded', 'unloaded'));
      body.append(meta);

      const progress = node('div', 'sp-doc__progress');
      if (row.progress != null) {
        const track = node('div', 'sp-progress__track');
        const fill = node('div', 'sp-progress__fill');
        fill.style.width = `${Math.round(row.progress * 100)}%`;
        track.append(fill);
        progress.append(track, node('span', 'sp-doc__pages', `${row.lastPage || 1} / ${row.pageCount}`));
      } else {
        progress.append(node('span', 'sp-doc__pages sp-muted', `p. ${row.page || 1}`));
      }
      body.append(progress);

      const actions = node('div', 'sp-doc__actions');
      const move = node('select', 'sp-input sp-input--tiny');
      move.title = 'Move to another workspace';
      const placeholder = node('option', null, 'Move to…');
      placeholder.value = '';
      move.append(placeholder);
      for (const space of (window.TabManager && window.TabManager.spaces()) || []) {
        if (space.id === row.workspaceId) continue;
        const option = node('option', null, space.name);
        option.value = space.id;
        move.append(option);
      }
      move.addEventListener('click', (e) => e.stopPropagation());
      move.addEventListener('change', async () => {
        if (!move.value) return;
        const moved = await window.TabManager.moveTabToSpace(row.tabId, move.value);
        if (moved) {
          ctx.toast && ctx.toast(`Moved to ${(window.TabManager.spaces().find((s) => s.id === move.value) || {}).name}`);
          await load();
        }
      });
      // Group membership is edited here too: a document is often "in the
      // right workspace but the wrong group", and that is a two-click fix when
      // the overview offers it, and a drag hunt when it does not.
      const groups = groupsOf(row.workspaceId);
      let groupSelect = null;
      if (groups.length) {
        groupSelect = node('select', 'sp-input sp-input--tiny');
        groupSelect.title = 'Move into a group';
        const none = node('option', null, 'No group');
        none.value = '';
        groupSelect.append(none);
        for (const group of groups) {
          const option = node('option', null, group.name);
          option.value = group.id;
          groupSelect.append(option);
        }
        groupSelect.value = row.groupId || '';
        groupSelect.addEventListener('click', (e) => e.stopPropagation());
        groupSelect.addEventListener('change', async () => {
          if (row.workspaceId !== ctx.spaceId) await window.TabManager.activateSpace(row.workspaceId);
          window.TabManager.assignGroup([row.tabId], groupSelect.value || null);
          await load();
        });
      }

      const closeTab = node('button', 'iconbtn iconbtn--sm');
      closeTab.type = 'button';
      closeTab.title = 'Close this document';
      closeTab.append(icon('xmark', 11));
      closeTab.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (row.workspaceId !== ctx.spaceId) {
          await window.TabManager.activateSpace(row.workspaceId);
        }
        await window.TabManager.closeTab(row.tabId);
        await load();
      });
      actions.append(move, ...(groupSelect ? [groupSelect] : []), closeTab);
      body.append(actions);

      el.append(cover, body);
      return el;
    }

    function groupsOf(workspaceId) {
      const spaces = window.TabManager && window.TabManager.spacesState;
      const space = spaces && Array.isArray(spaces.workspaces)
        ? spaces.workspaces.find((s) => s.id === workspaceId)
        : null;
      return space && space.tabState && Array.isArray(space.tabState.groups) ? space.tabState.groups : [];
    }

    async function open(row) {
      if (row.workspaceId !== ctx.spaceId) await window.TabManager.activateSpace(row.workspaceId);
      await window.TabManager.activateTab(row.tabId);
      ctx.closeOverlay();
    }

    function workspaceDropZone(space) {
      const zone = node('div', 'sp-overview__drop');
      zone.textContent = space.name;
      zone.addEventListener('dragover', (e) => {
        if (!state.dragging) return;
        e.preventDefault();
        zone.classList.add('is-over');
      });
      zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
      zone.addEventListener('drop', async (e) => {
        e.preventDefault();
        zone.classList.remove('is-over');
        if (!state.dragging) return;
        if (state.dragging.workspaceId === space.id) return;
        const moved = await window.TabManager.moveTabToSpace(state.dragging.tabId, space.id);
        if (moved) {
          ctx.toast && ctx.toast(`Moved to ${space.name}`);
          state.dragging = null;
          await load();
        }
      });
      return zone;
    }

    function render() {
      const rows = visible();
      const spaces = (window.TabManager && window.TabManager.spaces()) || [];
      const openCount = state.rows.length;
      const activeCount = state.rows.filter((r) => r.workspaceId === ctx.spaceId).length;
      summary.textContent = '';
      summary.append(
        node('span', null, `${openCount} open document${openCount === 1 ? '' : 's'}`),
        node('span', 'sp-muted', ` · ${activeCount} in this workspace · ${spaces.length} workspace${spaces.length === 1 ? '' : 's'}`)
      );

      const zones = node('div', 'sp-overview__zones');
      for (const space of spaces) {
        if (space.id === ctx.spaceId) continue;
        zones.append(workspaceDropZone(space));
      }
      if (zones.childElementCount) {
        const wrap = node('div', 'sp-overview__zoneWrap');
        wrap.append(node('span', 'sp-muted', 'Drag a document onto a workspace:'));
        wrap.append(zones);
        summary.append(wrap);
      }

      list.textContent = '';
      if (!rows.length) {
        const empty = node('div', 'sp-empty');
        empty.append(node('div', null, 'Nothing matches this view'));
        const openBtn = node('button', 'btn btn--quiet btn--sm', 'Go to the library');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          ctx.closeOverlay();
          if (window.TabManager) window.TabManager.goToLibrary();
        });
        empty.append(openBtn);
        list.append(empty);
        return;
      }

      if (state.scope === 'all') {
        const bySpace = new Map();
        for (const row of rows) {
          if (!bySpace.has(row.workspaceId)) bySpace.set(row.workspaceId, []);
          bySpace.get(row.workspaceId).push(row);
        }
        const order = spaces.map((s) => s.id);
        for (const spaceId of [...bySpace.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
          const space = spaces.find((s) => s.id === spaceId) || { name: 'Workspace', color: 'blue' };
          const section = node('section', 'sp-overview__group');
          const head = node('div', 'sp-overview__groupHead');
          const dot = node('span', 'space-nav__dot');
          dot.style.setProperty('--space-color', ctx.colorHex(space.color));
          head.append(dot, node('span', null, space.name), node('span', 'sp-muted', String(bySpace.get(spaceId).length)));
          if (space.id === ctx.spaceId) head.append(node('span', 'sp-badge sp-badge--kind', 'active'));
          section.append(head);
          const grid = node('div', 'sp-grid');
          for (const row of bySpace.get(spaceId)) grid.append(card(row));
          section.append(grid);
          list.append(section);
        }
      } else {
        const grid = node('div', 'sp-grid');
        for (const row of rows) grid.append(card(row));
        list.append(grid);
      }
    }

    const onSearch = debounce(() => {
      state.query = search.value.trim();
      render();
    }, 120);
    search.addEventListener('input', onSearch);
    scopeSel.addEventListener('change', () => {
      state.scope = scopeSel.value === 'all' ? 'all' : 'active';
      render();
    });
    filterSel.addEventListener('change', () => {
      state.filter = filterSel.value;
      render();
    });
    sortSel.addEventListener('change', () => {
      state.sort = sortSel.value;
      render();
    });

    void load();
    return {
      refresh: load,
      destroy: () => {
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerOverlay('overview', {
      title: 'Workspace overview',
      icon: 'grid',
      width: 980,
      mount
    });
  }
})();
