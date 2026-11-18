/* ============================================================================
   Smart tab organization — suggestions only.

   The rule this file exists to respect: the app never reorganizes tabs on its
   own. Every card below is a proposal with a stated reason, and nothing changes
   until the reader presses the button on that card. Dismissed proposals stay
   dismissed for the session, because a suggestion that keeps reappearing is the
   same as auto-reorganizing with extra clicks.

   The signals are deliberately boring and checkable — duplicate documents,
   shared authors, tabs that belong to no group — because a suggestion the reader
   cannot verify is worse than no suggestion.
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

  const dismissed = new Set();

  function mount(host, ctx) {
    const state = { suggestions: [], loading: true, books: new Map() };

    host.textContent = '';
    const intro = node('div', 'sp-organize__intro');
    intro.append(
      node('div', 'sp-organize__title', 'Suggestions for this workspace'),
      node('div', 'sp-muted', 'Nothing moves until you accept a suggestion. Dismissing one keeps it away for this session.')
    );
    const body = node('div', 'sp-organize__body');
    const footer = node('div', 'sp-organize__footer');
    const rescan = node('button', 'btn btn--quiet btn--sm', 'Rescan');
    rescan.type = 'button';
    rescan.addEventListener('click', () => scan());
    footer.append(rescan);
    host.append(intro, body, footer);

    async function loadBooks() {
      try {
        const books = (await api().listBooks({ limit: 2000 })) || [];
        state.books = new Map(books.map((b) => [Number(b.id), b]));
      } catch (_) {}
    }

    function tabsOf(workspaceId) {
      const state_ = window.TabManager && window.TabManager.spacesState;
      if (!state_) return [];
      if (workspaceId) {
        const space = state_.workspaces.find((s) => s.id === workspaceId);
        return space ? space.tabState.tabs.slice() : [];
      }
      return (window.TabManager.workspace && window.TabManager.workspace.tabs) || [];
    }

    function authorOf(tab) {
      const book = state.books.get(Number(tab.bookId));
      return book && book.author ? String(book.author).split(/[;,]/)[0].trim() : '';
    }

    function buildSuggestions() {
      const out = [];
      const spaces = (window.TabManager && window.TabManager.spaces()) || [];
      const rows = (window.TabManager && window.TabManager.spaceOverview()) || [];
      const activeId = ctx.spaceId;

      // 1. The same document open in more than one workspace.
      const byBook = new Map();
      for (const row of rows) {
        if (!byBook.has(row.bookId)) byBook.set(row.bookId, []);
        byBook.get(row.bookId).push(row);
      }
      for (const [bookId, group] of byBook) {
        if (group.length < 2) continue;
        const names = [...new Set(group.map((g) => g.workspaceName))];
        if (names.length < 2) continue;
        out.push({
          id: `dupe-${bookId}`,
          kind: 'duplicate',
          title: `“${group[0].title}” is open in ${names.length} workspaces`,
          reason: `It is open in ${names.join(', ')}. Two tabs means two parsed documents in memory.`,
          action: 'Consolidate',
          run: async () => {
            const keep = group.find((g) => g.workspaceId === activeId) || group[0];
            for (const extra of group) {
              if (extra.tabId === keep.tabId) continue;
              if (extra.workspaceId !== activeId) await window.TabManager.activateSpace(extra.workspaceId);
              const before = window.TabManager.workspace;
              await window.TabManager.closeTab(extra.tabId, { silent: true });
              if (!before) break;
            }
            if (keep.workspaceId !== activeId) await window.TabManager.activateSpace(keep.workspaceId);
            return 'Consolidated into one tab';
          }
        });
      }

      // 2. Tabs sharing an author, currently ungrouped.
      const tabs = tabsOf();
      const byAuthor = new Map();
      for (const tab of tabs) {
        if (tab.pinned || tab.groupId) continue;
        const author = authorOf(tab);
        if (!author) continue;
        if (!byAuthor.has(author)) byAuthor.set(author, []);
        byAuthor.get(author).push(tab);
      }
      for (const [author, group] of byAuthor) {
        if (group.length < 2) continue;
        out.push({
          id: `author-${author}`,
          kind: 'group',
          title: `${group.length} open documents by ${author}`,
          reason: group.map((t) => t.title || 'Untitled').slice(0, 4).join(' · '),
          action: `Group as “${author}”`,
          run: async () => {
            const ws = window.TabManager.workspace;
            const model = window.TabModel;
            const created = model.createGroup(ws, { name: author, color: 'violet' });
            model.assignGroup(ws, group.map((t) => t.id), created.id);
            window.TabManager.render();
            window.TabManager.scheduleSave();
            return `Grouped ${group.length} tabs`;
          }
        });
      }

      // 3. A crowded strip with no groups at all.
      if (tabs.length >= 6 && !tabs.some((t) => t.groupId)) {
        out.push({
          id: 'ungrouped',
          kind: 'structure',
          title: `${tabs.length} tabs and no groups`,
          reason: 'Groups keep the strip readable at this size, and collapsing one leaves its tabs open.',
          action: 'Group by author',
          run: async () => {
            const ws = window.TabManager.workspace;
            const model = window.TabModel;
            const buckets = new Map();
            for (const tab of tabs) {
              if (tab.pinned) continue;
              const author = authorOf(tab) || 'Unsorted';
              if (!buckets.has(author)) buckets.set(author, []);
              buckets.get(author).push(tab);
            }
            let groups = 0;
            for (const [name, members] of buckets) {
              const created = model.createGroup(ws, { name, color: 'teal' });
              model.assignGroup(ws, members.map((t) => t.id), created.id);
              groups += 1;
            }
            window.TabManager.render();
            window.TabManager.scheduleSave();
            return `Created ${groups} groups`;
          }
        });
      }

      // 4. Documents you opened and never read past the first page.
      const untouched = rows.filter((row) => (row.page || 1) <= 1 && row.workspaceId === activeId);
      if (rows.length >= 4 && untouched.length >= 3) {
        out.push({
          id: 'unread',
          kind: 'cleanup',
          title: `${untouched.length} documents are still on page 1`,
          reason: 'They may be duplicates of something you already read, or tabs you meant to close.',
          action: 'Review in overview',
          run: async () => {
            ctx.closeOverlay();
            ctx.overlay('overview', {});
            return 'Opened the overview';
          }
        });
      }

      // 5. Workspaces that are a single document.
      const small = spaces.filter((s) => s.tabCount === 1 && s.id !== activeId);
      if (small.length >= 2) {
        out.push({
          id: 'small-spaces',
          kind: 'workspace',
          title: `${small.length} workspaces hold a single document`,
          reason: small.map((s) => s.name).join(' · '),
          action: 'Review workspaces',
          run: async () => {
            ctx.closeOverlay();
            ctx.overlay('overview', {});
            return 'Opened the overview';
          }
        });
      }

      return out.filter((s) => !dismissed.has(s.id));
    }

    function card(suggestion) {
      const el = node('article', 'sp-suggestion');
      const head = node('div', 'sp-suggestion__head');
      head.append(icon(suggestion.kind === 'duplicate' ? 'copy' : suggestion.kind === 'cleanup' ? 'trash' : 'tree', 14));
      head.append(node('div', 'sp-suggestion__title', suggestion.title));
      el.append(head);
      el.append(node('div', 'sp-suggestion__reason', suggestion.reason));

      const actions = node('div', 'sp-suggestion__actions');
      const apply = node('button', 'btn btn--primary btn--sm', suggestion.action);
      apply.type = 'button';
      apply.addEventListener('click', async () => {
        apply.disabled = true;
        apply.textContent = 'Working…';
        try {
          const message = await suggestion.run();
          if (message) ctx.toast && ctx.toast(message);
          await scan();
        } catch (err) {
          ctx.toast && ctx.toast(err.message || 'That did not work', { kind: 'error' });
          apply.disabled = false;
          apply.textContent = suggestion.action;
        }
      });
      const dismiss = node('button', 'btn btn--quiet btn--sm', 'Dismiss');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => {
        dismissed.add(suggestion.id);
        el.remove();
        if (!body.querySelector('.sp-suggestion')) renderEmpty();
      });
      actions.append(apply, dismiss);
      el.append(actions);
      return el;
    }

    function renderEmpty() {
      body.textContent = '';
      const empty = node('div', 'sp-organize__empty');
      empty.append(icon('check', 20));
      empty.append(node('div', null, 'Nothing to suggest right now'));
      empty.append(node('div', 'sp-muted', 'The strip is grouped, or there is not enough open to organize.'));
      body.append(empty);
    }

    async function scan() {
      state.loading = true;
      body.textContent = '';
      body.append(node('div', 'sp-muted', 'Reading what is open…'));
      await loadBooks();
      const suggestions = buildSuggestions();
      state.suggestions = suggestions;
      state.loading = false;
      body.textContent = '';
      if (!suggestions.length) return renderEmpty();
      for (const suggestion of suggestions) body.append(card(suggestion));
    }

    void scan();
    return {
      refresh: scan,
      destroy: () => {
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerOverlay('organize', {
      title: 'Organize tabs',
      icon: 'tree',
      width: 720,
      mount
    });
  }
})();
