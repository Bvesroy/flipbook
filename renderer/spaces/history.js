/* ============================================================================
   Reading history and navigation.

   Four answers to "where was I?":

     * continue reading — documents with a recorded position, newest first;
     * page timeline — the pages actually visited, grouped by day;
     * recently closed tabs — the strip's own undo trail, one click to reopen;
     * closed workspaces — recorded with their tabs, so deleting a space is
       recoverable rather than final.

   Everything is read from the store, which means it survives restarts and is
   the same list the tab strip would rebuild from.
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

  function dayLabel(iso) {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return 'Earlier';
    const today = new Date();
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const diff = Math.floor((midnight - new Date(at.getFullYear(), at.getMonth(), at.getDate())) / 86400000);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return `${diff} days ago`;
    return at.toLocaleDateString();
  }

  function mount(host, ctx) {
    const state = { recent: [], visits: [], events: [], tab: 'reading' };

    host.textContent = '';
    const tabs = node('div', 'segmented segmented--sm sp-history__tabs');
    for (const [id, label] of [['reading', 'Reading'], ['timeline', 'Timeline'], ['closed', 'Recently closed']]) {
      const btn = node('button', 'segmented__btn', label);
      btn.type = 'button';
      btn.dataset.tab = id;
      btn.classList.toggle('is-active', state.tab === id);
      btn.addEventListener('click', () => {
        state.tab = id;
        tabs.querySelectorAll('.segmented__btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        render();
      });
      tabs.append(btn);
    }
    const body = node('div', 'sp-history__body');
    host.append(tabs, body);

    async function load() {
      const [recent, visits, events] = await Promise.all([
        api().history.recent(24).catch(() => []),
        api().history.visits({ limit: 200 }).catch(() => []),
        api().history.events(null, 40).catch(() => [])
      ]);
      state.recent = recent || [];
      state.visits = visits || [];
      state.events = events || [];
      render();
    }

    function progressRow(book) {
      const row = node('button', 'sp-continue');
      row.type = 'button';
      const cover = node('div', 'sp-continue__cover');
      if (book.thumb_url) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.alt = '';
        img.src = book.thumb_url;
        cover.append(img);
      } else {
        cover.append(icon('doc', 18));
      }
      const body = node('div', 'sp-continue__body');
      body.append(node('div', 'sp-continue__title', book.title || 'Document'));
      if (book.author) body.append(node('div', 'sp-continue__author', book.author));
      const progress = node('div', 'sp-continue__progress');
      const track = node('div', 'sp-progress__track');
      const fill = node('div', 'sp-progress__fill');
      fill.style.width = `${Math.round((book.progress || 0) * 100)}%`;
      track.append(fill);
      progress.append(track, node('span', 'sp-muted', `${book.page || 1} / ${book.pageCount || '?'}`));
      body.append(progress);
      const when = node('span', 'sp-continue__when', ctx.fmtWhen(book.lastOpenedAt));
      row.append(cover, body, node('span', 'sp-grow'), when);
      row.addEventListener('click', () => {
        ctx.openBook(book.bookId, { page: book.page || 1 });
        ctx.closeOverlay();
      });
      return row;
    }

    function renderReading() {
      body.textContent = '';
      if (!state.recent.length) {
        body.append(node('div', 'sp-empty', 'Nothing read yet. Opening a document records where you are.'));
      } else {
        body.append(node('div', 'sp-history__sectionTitle', 'Continue reading'));
        for (const book of state.recent) body.append(progressRow(book));
      }
      // Recently opened in this workspace, if different from the global list.
      if (state.visits.length) {
        body.append(node('div', 'sp-history__sectionTitle', 'Where you stopped, per document'));
        const byBook = new Map();
        for (const visit of state.visits) {
          if (!byBook.has(visit.bookId)) byBook.set(visit.bookId, visit);
        }
        for (const visit of [...byBook.values()].slice(0, 8)) {
          const row = node('button', 'sp-history__visit');
          row.type = 'button';
          row.append(node('span', 'sp-history__visitPage', `p. ${visit.page}`));
          row.append(node('span', 'sp-history__visitTitle', visit.title || 'Document'));
          row.append(node('span', 'sp-grow'), node('span', 'sp-muted', ctx.fmtWhen(visit.visitedAt)));
          row.addEventListener('click', () => {
            ctx.openBook(visit.bookId, { page: visit.page });
            ctx.closeOverlay();
          });
          body.append(row);
        }
      }
    }

    function renderTimeline() {
      body.textContent = '';
      if (!state.visits.length) {
        body.append(node('div', 'sp-empty', 'No page visits recorded yet.'));
        return;
      }
      let currentDay = null;
      for (const visit of state.visits) {
        const day = dayLabel(visit.visitedAt);
        if (day !== currentDay) {
          currentDay = day;
          body.append(node('div', 'sp-history__day', day));
        }
        const row = node('button', 'sp-history__visit');
        row.type = 'button';
        row.append(node('span', 'sp-history__visitPage', `p. ${visit.page}`));
        const title = node('span', 'sp-history__visitTitle', visit.title || 'Document');
        row.append(title);
        if (visit.pageCount) row.append(node('span', 'sp-muted', `/ ${visit.pageCount}`));
        row.append(node('span', 'sp-grow'), node('span', 'sp-muted', new Date(visit.visitedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
        row.addEventListener('click', () => {
          ctx.openBook(visit.bookId, { page: visit.page });
          ctx.closeOverlay();
        });
        body.append(row);
      }
    }

    function renderClosed() {
      body.textContent = '';
      const recent = window.TabManager && window.TabManager.workspace ? window.TabManager.workspace.recent || [] : [];
      const workspaceEvents = state.events.filter((e) => e.kind === 'workspace-closed');

      if (recent.length) {
        body.append(node('div', 'sp-history__sectionTitle', 'Closed tabs'));
        const list = node('div', 'sp-history__closed');
        for (const entry of recent.slice(0, 12)) {
          const row = node('div', 'sp-history__visit');
          const btn = node('button', 'sp-history__visitTitle sp-linkbtn', entry.tab.title || 'Untitled document');
          btn.type = 'button';
          btn.addEventListener('click', async () => {
            const reopened = window.TabManager.reopenClosed(entry.tab.id);
            if (reopened) ctx.closeOverlay();
          });
          row.append(node('span', 'sp-muted', ctx.fmtWhen(entry.closedAt)), btn);
          row.append(node('span', 'sp-grow'));
          const reopen = node('button', 'btn btn--quiet btn--sm', 'Reopen');
          reopen.type = 'button';
          reopen.addEventListener('click', async () => {
            const reopened = window.TabManager.reopenClosed(entry.tab.id);
            if (reopened) {
              ctx.closeOverlay();
              ctx.toast && ctx.toast('Reopened');
            }
          });
          row.append(reopen);
          list.append(row);
        }
        body.append(list);
      }

      if (workspaceEvents.length) {
        body.append(node('div', 'sp-history__sectionTitle', 'Closed workspaces'));
        for (const event of workspaceEvents) {
          const payload = event.payload || {};
          const row = node('div', 'sp-history__visit');
          const dot = node('span', 'space-nav__dot');
          dot.style.setProperty('--space-color', ctx.colorHex(payload.color || 'blue'));
          row.append(dot, node('span', 'sp-history__visitTitle', payload.name || 'Workspace'));
          row.append(node('span', 'sp-muted', `${payload.tabCount || 0} document${payload.tabCount === 1 ? '' : 's'}`), node('span', 'sp-grow'));
          const reopen = node('button', 'btn btn--quiet btn--sm', 'Restore');
          reopen.type = 'button';
          reopen.addEventListener('click', async () => {
            if (!window.TabManager.restoreSpace) return;
            const space = await window.TabManager.restoreSpace(payload);
            if (space) {
              ctx.closeOverlay();
              ctx.toast && ctx.toast(`Restored ${space.name}`);
            }
          });
          row.append(reopen);
          body.append(row);
        }
      }

      if (!recent.length && !workspaceEvents.length) {
        body.append(node('div', 'sp-empty', 'Nothing closed recently.'));
      }
    }

    function render() {
      if (state.tab === 'timeline') renderTimeline();
      else if (state.tab === 'closed') renderClosed();
      else renderReading();
    }

    void load();
    return {
      refresh: load,
      destroy: () => {
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerOverlay('history', {
      title: 'Reading history',
      icon: 'history',
      width: 820,
      mount
    });
  }
})();
