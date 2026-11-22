/* ============================================================================
   nav/history.js — Navigation history UI: back/forward buttons + breadcrumbs.

   Wraps Store's existing back/forward stack with UI controls and a breadcrumb
   renderer.  Pure-DOM; no dependency on other nav/ modules except it needs
   window.Store to exist.
   ============================================================================ */
(() => {
  'use strict';

  /* ------------------------------------------------------------------
     Breadcrumb labels
     Map view names → human labels.  Extended entries fill in special cases.
     ------------------------------------------------------------------ */
  const VIEW_LABELS = {
    home:        'Home',
    all:         'All Books',
    reading:     'Currently Reading',
    favorites:   'Favorites',
    archives:    'Archives',
    journal:     'Journals',
    analytics:   'Analytics',
    collection:  'Collection',
    folder:      'Folder',
    category:    'Category',
    tag:         'Tag',
    research:    'Research',
    discovery:   'Discovery',
    graph:       'Knowledge Graph',
    publication: 'Publication Lookup',
    explorer:    'File Explorer',
    finder:      'PDF Finder',
    chemistry:   'Chemistry Explorer'
  };

  const RESEARCH_LABELS = {
    discover:    'Discover',
    search:      'Search',
    categories:  'Categories',
    latest:      'Latest',
    popular:     'Popular',
    saved:       'Saved Papers',
    history:     'History',
    downloads:   'Downloads',
    paper:       'Paper'
  };

  const DISCOVERY_LABELS = {
    search:    'Search Everything',
    browse:    'Web Browser',
    papers:    'arXiv Papers',
    books:     "Anna's Archive",
    ai:        'Assistant',
    downloads: 'Downloads'
  };

  function labelForState(snap) {
    if (!snap) return '';
    const { view, collectionId, tagName, folderId, authorName,
            researchView, discoveryView } = snap;

    if (view === 'collection' && snap._collectionName) return snap._collectionName;
    if (view === 'folder'     && snap._folderName)     return snap._folderName;
    if (view === 'category'   && snap._categoryName)   return snap._categoryName;
    if (view === 'tag'        && tagName)               return `#${tagName}`;
    if (view === 'author'     && authorName)            return authorName;
    if (view === 'research')  return RESEARCH_LABELS[researchView] || 'Research';
    if (view === 'discovery') return DISCOVERY_LABELS[discoveryView] || 'Discovery';
    return VIEW_LABELS[view] || view || '';
  }

  /* ------------------------------------------------------------------
     Toolbar controls
     ------------------------------------------------------------------ */
  let _backBtn   = null;
  let _fwdBtn    = null;
  let _crumbsEl  = null;
  let _navBar    = null;

  function _syncButtons() {
    if (_backBtn) {
      const can = window.Store.canGoBack();
      _backBtn.disabled = !can;
      _backBtn.classList.toggle('is-disabled', !can);
      _backBtn.setAttribute('aria-disabled', String(!can));
    }
    if (_fwdBtn) {
      const can = window.Store.canGoForward();
      _fwdBtn.disabled = !can;
      _fwdBtn.classList.toggle('is-disabled', !can);
      _fwdBtn.setAttribute('aria-disabled', String(!can));
    }
  }

  function _syncNavBar() {
    if (!_navBar) return;
    // Show the navbar when there's something to navigate (has history) or when
    // in a sub-view (not home).
    const s = window.Store.state;
    const show = window.Store.canGoBack() || window.Store.canGoForward() || s.view !== 'home';
    _navBar.hidden = !show;
  }

  function _buildCrumbs() {
    if (!_crumbsEl) return;
    _crumbsEl.innerHTML = '';
    const s = window.Store.state;

    // Build breadcrumb trail from the current view
    const crumbs = [];

    if (s.view === 'folder' && s.folderStack && s.folderStack.length > 1) {
      // Multi-level folder path
      s.folderStack.forEach((listing, depth) => {
        crumbs.push({
          label: listing.name || listing.folderId || 'Folder',
          onClick: depth < s.folderStack.length - 1
            ? () => window.Store.goToTrailDepth(depth)
            : null
        });
      });
    } else {
      // Single segment
      const label = labelForState(s);
      if (label && s.view !== 'home') {
        crumbs.push({ label, onClick: null });
      }
    }

    crumbs.forEach((crumb, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'navbar__sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '/';
        _crumbsEl.appendChild(sep);
      }
      if (crumb.onClick) {
        const btn = document.createElement('button');
        btn.className = 'navbar__crumb navbar__crumb--link';
        btn.type = 'button';
        btn.textContent = crumb.label;
        btn.addEventListener('click', crumb.onClick);
        _crumbsEl.appendChild(btn);
      } else {
        const span = document.createElement('span');
        span.className = 'navbar__crumb navbar__crumb--current';
        span.textContent = crumb.label;
        span.setAttribute('aria-current', 'page');
        _crumbsEl.appendChild(span);
      }
    });
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */

  /**
   * Wire the history UI.  Called once by nav/index.js at boot.
   * Uses the existing #navBack, #navForward, #navCrumbs, #navBar elements
   * that the HTML already declares.
   */
  function init() {
    if (typeof window === 'undefined') return;

    _backBtn   = document.getElementById('navBack');
    _fwdBtn    = document.getElementById('navForward');
    _crumbsEl  = document.getElementById('navCrumbs');
    _navBar    = document.getElementById('navBar');

    if (_backBtn) {
      _backBtn.addEventListener('click', () => {
        if (window.Store.goBack()) _refresh();
      });
    }
    if (_fwdBtn) {
      _fwdBtn.addEventListener('click', () => {
        if (window.Store.goForward()) _refresh();
      });
    }

    // Subscribe to store changes for live sync
    window.Store.subscribe(() => _refresh());
    _refresh();
  }

  function _refresh() {
    _syncButtons();
    _syncNavBar();
    _buildCrumbs();
  }

  if (typeof window !== 'undefined') {
    window.NavHistory = { init, labelForState };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { labelForState, VIEW_LABELS, RESEARCH_LABELS, DISCOVERY_LABELS };
  }
})();
