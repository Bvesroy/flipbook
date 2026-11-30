/* ============================================================================
   Flipbook Academy — Sub-Navigation Sidebar
   ========================================================================== */
(() => {
  'use strict';

  const EXTRA_ICONS = {
    'bar-chart': '<path d="M3 13V8.5M8 13V3.5M13 13V6"/>',
    layers: '<polygon points="8,2 14,5.5 8,9 2,5.5"/><path d="m2 8.5 6 3.5 6-3.5M2 11.5 8 15l6-3.5"/>',
    'git-branch': '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-3 3-7 3"/>',
    terminal: '<path d="m3.5 5 3 3-3 3M8 11.5h4.5"/>',
    cpu: '<rect x="4" y="4" width="8" height="8" rx="1.2"/><path d="M6.2 2v2M9.8 2v2M6.2 12v2M9.8 12v2M2 6.2h2M2 9.8h2M12 6.2h2M12 9.8h2"/>',
    atom: '<circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><ellipse cx="8" cy="8" rx="6" ry="2.4" transform="rotate(35 8 8)"/><ellipse cx="8" cy="8" rx="6" ry="2.4" transform="rotate(-35 8 8)"/>',
    sigma: '<path d="M12 3.5H4.5L9 8l-4.5 4.5H12"/>',
    divide: '<path d="M3 8h10"/><circle cx="8" cy="4.2" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="11.8" r="1" fill="currentColor" stroke="none"/>',
    'folder-plus': '<path d="M2.2 4.2a1 1 0 0 1 1-1h3l1.4 1.8h5.2a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.2Z"/><path d="M8 7v3.6M6.2 8.8h3.6"/>',
    transfer: '<path d="M4.5 3v10M2.5 5l2-2 2 2M11.5 13V3M9.5 11l2 2 2-2"/>',
    home: '<path d="M2.5 7.5 8 2.8l5.5 4.7V13a1 1 0 0 1-1 1h-3v-3.8H6.5V14h-3a1 1 0 0 1-1-1V7.5Z"/>',
    settings: '<circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9"/>',
  };

  function makeIcon(name, size = 15) {
    if (EXTRA_ICONS[name]) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.45');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML = EXTRA_ICONS[name];
      return svg;
    }
    if (window.AcademyCards && window.AcademyCards.makeIcon) {
      return window.AcademyCards.makeIcon(name, size);
    }
    if (window.Icons && window.Icons.icon) {
      return window.Icons.icon(name, { size });
    }
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  const REPOSITORIES = [
    { id: 'cs-video-courses', label: 'cs-video-courses', short: '01', title: 'Developer-Y / cs-video-courses', icon: 'git-branch' },
    { id: 'math-science-video-lectures', label: 'math-science-lectures', short: '02', title: 'Developer-Y / math-science-video-lectures', icon: 'git-branch' },
    { id: 'zero-to-ai', label: 'zero-to-ai', short: '03', title: 'PavanMudigonda / zero-to-ai', icon: 'sparkles' },
    { id: 'coding-interview-university', label: 'coding-interview-univ', short: '04', title: 'John Washam / coding-interview-university', icon: 'terminal' },
    { id: 'ai-engineering-from-scratch', label: 'ai-engineering-scratch', short: '05', title: 'Rohit G / ai-engineering-from-scratch', icon: 'cpu' },
  ];

  function categoryIconName(id) {
    switch (id) {
      case 'all': return 'compass';
      case 'calculus': return 'sigma';
      case 'ai': return 'sparkles';
      case 'cs': return 'terminal';
      case 'math': return 'divide';
      case 'physics': return 'atom';
      case 'chemistry': return 'flask';
      case 'robotics':
      case 'engineering': return 'cpu';
      default: return 'book';
    }
  }

  function makeNavItem({ label, iconName, count, active, collapsed, mono = false, title, onClick, dotColor, hideCountOnHover = false }) {
    const btn = el('button', `acad-nav-item${active ? ' is-active' : ''}`);
    btn.type = 'button';
    btn.title = title || label;
    btn.addEventListener('click', onClick);

    const left = el('div', 'acad-nav-item__left');
    if (dotColor) {
      const dot = el('span', 'acad-col-dot');
      dot.style.background = dotColor;
      left.appendChild(dot);
    } else {
      const ic = el('span', 'acad-nav-item__icon');
      ic.appendChild(makeIcon(iconName, 15));
      left.appendChild(ic);
    }

    if (!collapsed) {
      left.appendChild(el('span', `acad-nav-item__label${mono ? ' acad-nav-item__label--mono' : ''}`, label));
    }
    btn.appendChild(left);

    if (!collapsed && count !== undefined && count !== null && count !== '') {
      btn.appendChild(
        el(
          'span',
          `acad-nav-item__count${hideCountOnHover ? ' acad-nav-item__count--hide-hover' : ''}`,
          String(count)
        )
      );
    }

    return btn;
  }

  function wireDropTarget(elTarget, onDropIds) {
    if (!onDropIds) return;
    elTarget.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('application/x-corsoe-courses')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        elTarget.classList.add('is-drop-target');
      }
    });
    elTarget.addEventListener('dragleave', () => {
      elTarget.classList.remove('is-drop-target');
    });
    elTarget.addEventListener('drop', (e) => {
      elTarget.classList.remove('is-drop-target');
      const raw = e.dataTransfer && e.dataTransfer.getData('application/x-corsoe-courses');
      if (!raw) return;
      e.preventDefault();
      try {
        const ids = JSON.parse(raw);
        if (Array.isArray(ids) && ids.length > 0) onDropIds(ids);
      } catch (_) {}
    });
  }

  function render(state, handlers) {
    const {
      collapsed = false,
      activeCategory = 'all',
      isHomeActive = false,
      isSettingsActive = false,
      showOnlyBookmarked = false,
      isRecentlyViewedActive = false,
      isAnalyticsActive = false,
      isLearningPathsActive = false,
      activeCollectionId = null,
      activeRepoFilter = 'all',
      bookmarkedCount = 0,
      recentlyViewedCount = 0,
      totalCompletedCount = 0,
      categories = [],
      collections = [],
    } = state || {};

    const aside = el('aside', `acad-sidebar${collapsed ? ' is-collapsed' : ''}`);
    aside.setAttribute('aria-label', 'Corsoe navigation');

    // Brand Header
    const head = el('div', 'acad-sidebar__head');
    if (!collapsed) {
      const brand = el('button', 'acad-sidebar__brand');
      brand.type = 'button';
      brand.title = 'Corsoe Home';
      brand.addEventListener('click', () =>
        handlers.onSelectHome ? handlers.onSelectHome() : handlers.onExploreAll && handlers.onExploreAll()
      );

      const logo = el('div', 'acad-sidebar__logo');
      logo.appendChild(makeIcon('book', 15));
      brand.appendChild(logo);

      const text = el('div', 'acad-sidebar__brand-text');
      text.appendChild(el('span', 'acad-sidebar__title', 'Corsoe'));
      text.appendChild(el('span', 'acad-sidebar__subtitle', 'Athenaeum Library'));
      brand.appendChild(text);
      head.appendChild(brand);

      const collapseBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
      collapseBtn.type = 'button';
      collapseBtn.title = 'Collapse sidebar';
      collapseBtn.setAttribute('aria-label', 'Collapse sidebar');
      collapseBtn.appendChild(makeIcon('chevron-left', 14));
      collapseBtn.addEventListener('click', () => handlers.onToggleCollapse && handlers.onToggleCollapse());
      head.appendChild(collapseBtn);
    } else {
      const expandBtn = el('button', 'acad-sidebar__logo');
      expandBtn.type = 'button';
      expandBtn.style.border = '0';
      expandBtn.style.margin = '0 auto';
      expandBtn.title = 'Expand Academy sidebar';
      expandBtn.setAttribute('aria-label', 'Expand sidebar');
      expandBtn.appendChild(makeIcon('book', 15));
      expandBtn.addEventListener('click', () => handlers.onToggleCollapse && handlers.onToggleCollapse());
      head.appendChild(expandBtn);
    }
    aside.appendChild(head);

    const scroll = el('div', 'acad-sidebar__scroll');

    // 1. Library section
    const libSec = el('div');
    const libHead = el('div', 'acad-sidebar__group-head', collapsed ? '·' : 'Library');
    libSec.appendChild(libHead);

    const isExploreActive =
      !isHomeActive &&
      !isSettingsActive &&
      activeCategory === 'all' &&
      !showOnlyBookmarked &&
      !isRecentlyViewedActive &&
      !isAnalyticsActive &&
      !isLearningPathsActive &&
      !activeCollectionId &&
      activeRepoFilter === 'all';

    const libList = el('div', 'acad-nav-list');
    libList.appendChild(
      makeNavItem({
        label: 'Home',
        iconName: 'home',
        active: isHomeActive,
        collapsed,
        onClick: () => handlers.onSelectHome && handlers.onSelectHome(),
      })
    );
    libList.appendChild(
      makeNavItem({
        label: 'All Courses',
        iconName: 'compass',
        active: isExploreActive,
        collapsed,
        onClick: () => handlers.onExploreAll && handlers.onExploreAll(),
      })
    );
    libList.appendChild(
      makeNavItem({
        label: 'Learning Paths',
        iconName: 'layers',
        active: isLearningPathsActive,
        collapsed,
        onClick: () => handlers.onOpenLearningPaths && handlers.onOpenLearningPaths(),
      })
    );
    const bmItem = makeNavItem({
      label: 'Bookmarks',
      iconName: 'bookmark',
      count: bookmarkedCount > 0 ? bookmarkedCount : undefined,
      active: showOnlyBookmarked,
      collapsed,
      onClick: () => handlers.onSelectBookmarks && handlers.onSelectBookmarks(),
    });
    wireDropTarget(bmItem, (ids) => handlers.onDropCourseToBookmarks && handlers.onDropCourseToBookmarks(ids));
    libList.appendChild(bmItem);
    libList.appendChild(
      makeNavItem({
        label: 'Recently Viewed',
        iconName: 'clock',
        count: recentlyViewedCount > 0 ? recentlyViewedCount : undefined,
        active: isRecentlyViewedActive,
        collapsed,
        onClick: () => handlers.onSelectRecentlyViewed && handlers.onSelectRecentlyViewed(),
      })
    );
    libList.appendChild(
      makeNavItem({
        label: 'Study Analytics',
        iconName: 'bar-chart',
        count: totalCompletedCount > 0 ? totalCompletedCount : undefined,
        active: isAnalyticsActive,
        collapsed,
        onClick: () => handlers.onSelectAnalytics && handlers.onSelectAnalytics(),
      })
    );
    libList.appendChild(
      makeNavItem({
        label: 'Settings',
        iconName: 'settings',
        active: isSettingsActive,
        collapsed,
        onClick: () => handlers.onSelectSettings && handlers.onSelectSettings(),
      })
    );
    libSec.appendChild(libList);
    scroll.appendChild(libSec);

    scroll.appendChild(el('div', 'acad-sidebar__divider'));

    // 2. Repositories section
    const repoSec = el('div');
    const repoHead = el('div', 'acad-sidebar__group-head');
    if (collapsed) {
      repoHead.appendChild(makeIcon('git-branch', 13));
    } else {
      repoHead.textContent = 'Repositories';
    }
    repoSec.appendChild(repoHead);

    const repoList = el('div', 'acad-nav-list');
    for (const repo of REPOSITORIES) {
      repoList.appendChild(
        makeNavItem({
          label: repo.label,
          iconName: repo.icon,
          count: repo.short,
          active: activeRepoFilter === repo.id,
          collapsed,
          mono: true,
          title: repo.title,
          onClick: () => handlers.onSelectRepo && handlers.onSelectRepo(repo.id),
        })
      );
    }
    repoSec.appendChild(repoList);
    scroll.appendChild(repoSec);

    scroll.appendChild(el('div', 'acad-sidebar__divider'));

    // 3. Disciplines section
    const discSec = el('div');
    discSec.appendChild(el('div', 'acad-sidebar__group-head', collapsed ? '·' : 'Disciplines'));
    const discList = el('div', 'acad-nav-list');

    for (const cat of categories.filter((c) => c.id !== 'all')) {
      const isSelected =
        !isHomeActive &&
        !isSettingsActive &&
        activeCategory === cat.id &&
        !showOnlyBookmarked &&
        !isRecentlyViewedActive &&
        !isAnalyticsActive &&
        !isLearningPathsActive &&
        !activeCollectionId &&
        activeRepoFilter === 'all';

      discList.appendChild(
        makeNavItem({
          label: cat.name,
          iconName: categoryIconName(cat.id),
          count: cat.count,
          active: isSelected,
          collapsed,
          onClick: () => handlers.onSelectCategory && handlers.onSelectCategory(cat.id),
        })
      );
    }
    discSec.appendChild(discList);
    scroll.appendChild(discSec);

    scroll.appendChild(el('div', 'acad-sidebar__divider'));

    // 4. User Collections section
    const colSec = el('div');
    const colHead = el('div', 'acad-sidebar__group-head');
    if (!collapsed) {
      colHead.appendChild(el('span', null, 'Collections'));
    }
    const colActs = el('div', 'acad-sidebar__group-actions');
    const ioBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
    ioBtn.type = 'button';
    ioBtn.title = 'Export or Import Collections (JSON)';
    ioBtn.setAttribute('aria-label', 'Export or Import Collections');
    ioBtn.appendChild(makeIcon('transfer', 13));
    ioBtn.addEventListener('click', () => handlers.onOpenImportExport && handlers.onOpenImportExport());
    colActs.appendChild(ioBtn);

    const addColBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
    addColBtn.type = 'button';
    addColBtn.title = 'New Collection';
    addColBtn.setAttribute('aria-label', 'New Collection');
    addColBtn.appendChild(makeIcon('folder-plus', 13));
    addColBtn.addEventListener('click', () => handlers.onOpenCreateCollection && handlers.onOpenCreateCollection());
    colActs.appendChild(addColBtn);

    colHead.appendChild(colActs);
    colSec.appendChild(colHead);

    const colList = el('div', 'acad-nav-list');
    if (collections.length === 0 && !collapsed) {
      const empty = el('div', 'acad-sidebar__empty');
      empty.appendChild(el('div', null, 'No collections yet'));
      colList.appendChild(empty);
    } else {
      for (const col of collections) {
        const row = el('div', 'acad-nav-row');
        const isSelected = activeCollectionId === col.id;
        wireDropTarget(row, (ids) => handlers.onDropCourseToCollection && handlers.onDropCourseToCollection(col.id, ids));
        row.appendChild(
          makeNavItem({
            label: col.name,
            iconName: 'folder',
            dotColor: col.color || 'var(--acad-accent)',
            count: Array.isArray(col.courseIds) ? col.courseIds.length : 0,
            active: isSelected,
            collapsed,
            hideCountOnHover: true,
            onClick: () => handlers.onSelectCollection && handlers.onSelectCollection(col.id),
          })
        );

        if (!collapsed) {
          const rowActs = el('div', 'acad-nav-row__actions');
          if (handlers.onExportCollection) {
            const expBtn = el('button', 'acad-icon-btn acad-icon-btn--sm');
            expBtn.type = 'button';
            expBtn.title = `Export "${col.name}" as JSON`;
            expBtn.setAttribute('aria-label', expBtn.title);
            expBtn.appendChild(makeIcon('download', 12));
            expBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              handlers.onExportCollection(col);
            });
            rowActs.appendChild(expBtn);
          }

          if (handlers.onDeleteCollection) {
            const delBtn = el('button', 'acad-icon-btn acad-icon-btn--sm acad-icon-btn--danger');
            delBtn.type = 'button';
            delBtn.title = `Delete "${col.name}"`;
            delBtn.setAttribute('aria-label', delBtn.title);
            delBtn.appendChild(makeIcon('trash', 12));
            delBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              handlers.onDeleteCollection(col);
            });
            rowActs.appendChild(delBtn);
          }
          row.appendChild(rowActs);
        }
        colList.appendChild(row);
      }
    }
    colSec.appendChild(colList);
    scroll.appendChild(colSec);

    aside.appendChild(scroll);

    if (collapsed) {
      const foot = el('div', 'acad-sidebar__footer');
      const exp = el('button', 'acad-icon-btn');
      exp.type = 'button';
      exp.title = 'Expand sidebar';
      exp.setAttribute('aria-label', 'Expand sidebar');
      exp.appendChild(makeIcon('chevron-right', 14));
      exp.addEventListener('click', () => handlers.onToggleCollapse && handlers.onToggleCollapse());
      foot.appendChild(exp);
      aside.appendChild(foot);
    }

    return aside;
  }

  window.AcademySidebar = {
    REPOSITORIES,
    render,
  };
})();
