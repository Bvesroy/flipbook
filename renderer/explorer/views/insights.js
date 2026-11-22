/* ============================================================================
   Library Explorer — Insights view.

   A read-only summary of the current scope: how large the library is, how much
   has been read, which tags/authors recur, and how activity changes over time.
   It is computed from indexed metadata the Explorer already keeps, so it stays
   local and does not invent data it cannot evidence. */

(function () {
  'use strict';

  let host = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (window.Contract && typeof window.Contract.formatBytes === 'function') {
      try { return window.Contract.formatBytes(n); } catch (_) {}
    }
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = n;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[unit]}`;
  }

  function formatNumber(value) {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n.toLocaleString() : '0';
  }

  function formatMinutes(minutes) {
    const m = Math.max(0, Math.round(Number(minutes || 0)));
    if (!m) return '0m';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    if (h < 24) return rem ? `${h}h ${rem}m` : `${h}h`;
    const d = Math.floor(h / 24);
    const hr = h % 24;
    return hr ? `${d}d ${hr}h` : `${d}d`;
  }

  function progressPct(value) {
    const p = Math.max(0, Math.min(1, Number(value || 0)));
    return `${Math.round(p * 100)}%`;
  }

  function statCard(label, value, note) {
    const card = el('div', 'explorer-insight-card');
    card.appendChild(el('div', 'explorer-insight-card__label', label));
    card.appendChild(el('div', 'explorer-insight-card__value', value));
    if (note) card.appendChild(el('div', 'explorer-insight-card__note', note));
    return card;
  }

  function section(title, note) {
    const wrap = el('section', 'explorer-insight-section');
    const head = el('div', 'explorer-insight-section__head');
    head.appendChild(el('h3', 'explorer-insight-section__title', title));
    if (note) head.appendChild(el('div', 'explorer-insight-section__note', note));
    wrap.appendChild(head);
    return wrap;
  }

  function barList(items, opts = {}) {
    const list = el('div', 'explorer-insight-bars');
    const values = (items || []).map((item) => Number(item[opts.valueKey || 'count'] || 0));
    const max = Math.max(1, ...values);
    for (const item of (items || [])) {
      const value = Number(item[opts.valueKey || 'count'] || 0);
      const row = el('div', 'explorer-insight-bar');
      const top = el('div', 'explorer-insight-bar__top');
      const label = el('span', 'explorer-insight-bar__label', item.label || item.key || '—');
      const metaParts = [formatNumber(value)];
      if (opts.showPages && Number(item.pagesRead || 0) > 0) metaParts.push(`${formatNumber(item.pagesRead)} pages read`);
      top.appendChild(label);
      top.appendChild(el('span', 'explorer-insight-bar__value', metaParts.join(' · ')));
      row.appendChild(top);
      const track = el('div', 'explorer-insight-bar__track');
      const fill = el('div', 'explorer-insight-bar__fill');
      fill.style.width = `${Math.max(4, Math.round((value / max) * 100))}%`;
      track.appendChild(fill);
      row.appendChild(track);
      if (typeof opts.onClick === 'function') {
        row.classList.add('is-clickable');
        row.tabIndex = 0;
        row.addEventListener('click', () => opts.onClick(item));
        row.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); opts.onClick(item); }
        });
      }
      list.appendChild(row);
    }
    if (!list.children.length) list.appendChild(el('div', 'explorer-insight-empty', opts.empty || 'No data yet.'));
    return list;
  }

  function activityBars(items, opts = {}) {
    const wrap = el('div', 'explorer-insight-activity');
    const values = (items || []).map((item) => Number(item.count || 0));
    const max = Math.max(1, ...values);
    for (const item of (items || [])) {
      const value = Number(item.count || 0);
      const col = el('div', 'explorer-insight-activity__col');
      col.title = `${item.label || item.key}: ${formatNumber(value)}${opts.suffix || ''}`;
      const bar = el('div', 'explorer-insight-activity__bar');
      const fill = el('div', 'explorer-insight-activity__fill');
      fill.style.height = `${Math.max(4, Math.round((value / max) * 100))}%`;
      bar.appendChild(fill);
      col.appendChild(bar);
      col.appendChild(el('div', 'explorer-insight-activity__label', item.label || item.key || ''));
      col.appendChild(el('div', 'explorer-insight-activity__value', formatNumber(value)));
      wrap.appendChild(col);
    }
    if (!wrap.children.length) wrap.appendChild(el('div', 'explorer-insight-empty', opts.empty || 'No activity yet.'));
    return wrap;
  }

  function documentList(items, ctx) {
    const list = el('div', 'explorer-insight-docs');
    for (const item of (items || [])) {
      const row = el('div', 'explorer-insight-doc');
      const main = el('div', 'explorer-insight-doc__main');
      main.appendChild(el('div', 'explorer-insight-doc__title', item.title || 'Untitled'));
      const meta = [];
      if (item.author) meta.push(item.author);
      if (Number(item.pageCount || 0) > 0) meta.push(`${formatNumber(item.pagesRead || 0)}/${formatNumber(item.pageCount)} pages`);
      meta.push(progressPct(item.progress));
      if (item.readingState) meta.push(String(item.readingState).replace(/_/g, ' '));
      main.appendChild(el('div', 'explorer-insight-doc__meta', meta.join(' · ')));
      row.appendChild(main);

      const bar = el('div', 'explorer-insight-doc__progress');
      const fill = el('div', 'explorer-insight-doc__progress-fill');
      fill.style.width = progressPct(item.progress);
      bar.appendChild(fill);
      row.appendChild(bar);

      row.tabIndex = 0;
      row.classList.add('is-clickable');
      const open = () => {
        if (ctx && ctx.api && typeof ctx.api.open === 'function') ctx.api.open(item);
        else if (window.ExplorerShell && window.ExplorerShell.api) {
          try { window.ExplorerShell.api().open(item); } catch (_) {}
        }
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
      });
      list.appendChild(row);
    }
    if (!list.children.length) list.appendChild(el('div', 'explorer-insight-empty', 'No reading activity recorded yet.'));
    return list;
  }

  function render(payload, ctx) {
    if (!host) return;
    const stats = payload && payload.stats ? payload.stats : null;
    host.replaceChildren();

    if (!stats) {
      host.appendChild(el('div', 'explorer-insight-empty explorer-insight-empty--page', 'Statistics are not available for this view.'));
      return;
    }

    const page = el('div', 'explorer-insights');
    const summary = el('div', 'explorer-insight-cards');
    const count = Number(stats.count || 0);
    const pagesRead = Number(stats.pagesRead || 0);
    const totalPages = Number(stats.totalPages || 0);
    const estimatedReadingMinutes = pagesRead * 2; // rough estimate: ~2 min/page when no tracked reading time exists
    summary.appendChild(statCard('Documents', formatNumber(count), formatBytes(stats.totalBytes || 0)));
    summary.appendChild(statCard('Pages read', formatNumber(pagesRead), totalPages > 0 ? `of ${formatNumber(totalPages)} known pages` : 'page counts not available'));
    summary.appendChild(statCard('Average progress', progressPct(stats.averageProgress || 0), `${formatNumber((stats.byState || {}).in_progress || 0)} in progress · ${formatNumber((stats.byState || {}).finished || 0)} finished`));
    summary.appendChild(statCard('Estimated reading time', formatMinutes(estimatedReadingMinutes), 'estimate based on pages read (~2 min/page)'));
    page.appendChild(summary);

    const grid = el('div', 'explorer-insight-grid');

    const readingSection = section('Reading state', 'How documents are progressing in this scope.');
    readingSection.appendChild(barList([
      { key: 'unread', label: 'Unread', count: (stats.byState || {}).unread || 0 },
      { key: 'in_progress', label: 'In progress', count: (stats.byState || {}).in_progress || 0 },
      { key: 'finished', label: 'Finished', count: (stats.byState || {}).finished || 0 }
    ], {
      empty: 'No documents in this scope.',
      onClick: (item) => {
        const filters = item.key === 'unread'
          ? { readingState: ['unread'] }
          : item.key === 'in_progress'
            ? { readingState: ['started', 'in-progress'] }
            : { readingState: ['completed'] };
        if (window.ExplorerShell && typeof window.ExplorerShell.setFilter === 'function') {
          window.ExplorerShell.setFilter('readingState', filters.readingState);
          if (typeof window.ExplorerShell.setMode === 'function') window.ExplorerShell.setMode('grid');
        } else if (window.Store && typeof window.Store.update === 'function') {
          window.Store.update((s) => {
            s.explorer = s.explorer || {};
            s.explorer.mode = 'grid';
            s.explorer.filters = { ...(s.explorer.filters || {}), ...filters };
            return s;
          });
          if (window.ExplorerShell && typeof window.ExplorerShell.reload === 'function') window.ExplorerShell.reload();
        }
      }
    }));
    grid.appendChild(readingSection);

    const types = Object.entries(stats.byType || {})
      .map(([key, count]) => ({ key, label: key.toUpperCase(), count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
    const typeSection = section('File types', 'Distribution of indexed document types.');
    typeSection.appendChild(barList(types, { empty: 'No file types available.' }));
    grid.appendChild(typeSection);

    const tagsSection = section('Top tags', 'Tags appearing on the most documents.');
    tagsSection.appendChild(barList(stats.topTags || [], {
      empty: 'No tags found. Add tags to documents to see them here.',
      showPages: true,
      onClick: (item) => {
        const tag = String(item.label || '').trim();
        if (!tag) return;
        if (window.Store && typeof window.Store.update === 'function') {
          window.Store.update((s) => {
            s.explorer = s.explorer || {};
            s.explorer.mode = 'grid';
            s.explorer.filters = { ...(s.explorer.filters || {}), tags: [tag] };
            return s;
          });
          if (window.ExplorerShell && typeof window.ExplorerShell.reload === 'function') window.ExplorerShell.reload();
        }
      }
    }));
    grid.appendChild(tagsSection);

    const authorsSection = section('Top authors', 'Authors appearing on the most documents.');
    authorsSection.appendChild(barList(stats.topAuthors || [], { empty: 'No author metadata found.', showPages: true }));
    grid.appendChild(authorsSection);

    const docsSection = section('Most read documents', 'Ranked by pages read, progress, and recent activity.');
    docsSection.classList.add('explorer-insight-section--wide');
    docsSection.appendChild(documentList(stats.mostReadDocuments || [], ctx));
    grid.appendChild(docsSection);

    const addedSection = section('Documents added over time', 'Based on added or source creation dates.');
    addedSection.appendChild(activityBars((stats.activity || {}).addedByMonth || [], { empty: 'No added-date information available.' }));
    grid.appendChild(addedSection);

    const openedSection = section('Reading activity over time', 'Months with opened documents (and pages read when known).');
    openedSection.appendChild(activityBars((stats.activity || {}).openedByMonth || [], { empty: 'No reading activity recorded yet.' }));
    grid.appendChild(openedSection);

    page.appendChild(grid);

    const footer = el('div', 'explorer-insight-footer');
    const generated = stats.generatedAt ? new Date(stats.generatedAt) : null;
    const when = generated && Number.isFinite(generated.getTime()) ? generated.toLocaleString() : '';
    footer.textContent = `Insights computed from indexed metadata${count ? ` for ${formatNumber(count)} documents` : ''}${when ? ` · ${when}` : ''}. Reading time is an estimate.`;
    page.appendChild(footer);

    host.appendChild(page);
  }

  window.ExplorerViews = window.ExplorerViews || {};
  window.ExplorerViews.insights = {
    id: 'insights',
    mount(container, payload, ctx) {
      host = container;
      if (host) host.classList.add('explorer-view', 'explorer-view--insights');
      render(payload || {}, ctx || {});
    },
    update(payload, ctx) {
      render(payload || {}, ctx || {});
    },
    updateSelection() {
      // Insights view has no per-document selection.
    },
    destroy() {
      if (host) {
        host.classList.remove('explorer-view', 'explorer-view--insights');
        host.replaceChildren();
      }
      host = null;
    }
  };
})();
