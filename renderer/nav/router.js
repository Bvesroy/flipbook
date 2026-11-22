/* ============================================================================
   nav/router.js — Section registry and navigation façade for AGENT 2.

   Wraps Store.navigate() with a typed section registry so other agents can
   call NavRouter.go('journal') without knowing view names.  Pure functions;
   no DOM dependency; testable in plain Node.
   ========================================================================== */
(() => {
  'use strict';

  /* ------------------------------------------------------------------
     Section registry
     Each entry describes one top-level section of the app.
     ------------------------------------------------------------------ */
  const DEFAULT_SECTIONS = [
    {
      id: 'home',
      label: 'Home',
      icon: 'house',
      view: 'home',
      group: 'library',
      pinnable: true
    },
    {
      id: 'all',
      label: 'All Books',
      icon: 'books',
      view: 'all',
      group: 'library',
      pinnable: true
    },
    {
      id: 'reading',
      label: 'Currently Reading',
      icon: 'bookmark',
      view: 'reading',
      group: 'library',
      pinnable: true
    },
    {
      id: 'favorites',
      label: 'Favorites',
      icon: 'heart',
      view: 'favorites',
      group: 'library',
      pinnable: true
    },
    {
      id: 'archives',
      label: 'Archives',
      icon: 'archive',
      view: 'archives',
      group: 'library',
      pinnable: true
    },
    {
      id: 'journal',
      label: 'Journal',
      icon: 'note',
      view: 'journal',
      group: 'library',
      pinnable: true
    },
    {
      id: 'analytics',
      label: 'Analytics',
      icon: 'clock',
      view: 'analytics',
      group: 'library',
      pinnable: true
    },
    // ---- section switcher sections ----
    {
      id: 'reader',
      label: 'PDF Reader',
      icon: 'book',
      view: '_reader',       // special: opens the reader overlay
      group: 'switcher',
      pinnable: false
    },
    {
      id: 'discovery',
      label: 'Discovery',
      icon: 'compass',
      view: 'discovery',
      group: 'switcher',
      pinnable: true
    },
    {
      id: 'research',
      label: 'Research',
      icon: 'search',
      view: 'research',
      group: 'switcher',
      pinnable: true
    },
    {
      id: 'graph',
      label: 'Knowledge Graph',
      icon: 'tree',
      view: 'graph',
      group: 'switcher',
      pinnable: true
    },
    {
      id: 'chemistry',
      label: 'Chemistry Explorer',
      icon: 'sparkles',
      view: 'chemistry',    // placeholder — Agent 7 will register its view
      group: 'switcher',
      pinnable: true,
      placeholder: true     // renders a "coming soon" surface
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: 'gear',
      view: '_settings',    // special: opens the settings sheet
      group: 'switcher',
      pinnable: false
    }
  ];

  /* Registry: id → section descriptor */
  const registry = new Map();
  const changeListeners = new Set();

  function notifyChange() {
    for (const fn of changeListeners) {
      try { fn([...registry.values()]); } catch (_) {}
    }
  }

  /**
   * Register a section.  Other agents call this to add their section to both
   * the section switcher and the navigation API.  Re-registering the same id
   * merges opts into the existing descriptor.
   *
   * @param {Object} opts
   * @param {string} opts.id          Unique section id (e.g. 'chemistry')
   * @param {string} opts.label       Display name
   * @param {string} opts.icon        Icon name from window.Icons
   * @param {string} opts.view        Store view name
   * @param {string} [opts.group]     'library'|'switcher'|'custom'
   * @param {boolean} [opts.pinnable] Whether the user can pin it
   * @param {Function} [opts.activate] Called when this section is navigated to
   */
  function register(opts) {
    if (!opts || !opts.id || !opts.view) {
      throw new Error('NavRouter.register: id and view are required');
    }
    const existing = registry.get(opts.id) || {};
    registry.set(opts.id, {
      group: 'custom',
      pinnable: true,
      placeholder: false,
      ...existing,
      ...opts
    });
    notifyChange();
  }

  /** Remove a section registration. */
  function unregister(id) {
    if (registry.delete(id)) notifyChange();
  }

  /** All registered sections as an array. */
  function sections() {
    return [...registry.values()];
  }

  /** Look up a section by id. */
  function get(id) {
    return registry.get(id) || null;
  }

  /* ------------------------------------------------------------------
     Navigation
     ------------------------------------------------------------------ */

  /**
   * Navigate to a section by id.
   *
   * @param {string} id  Section id (e.g. 'journal', 'chemistry')
   * @param {Object} [opts]  Forwarded to Store.navigate as extra options
   */
  function go(id, opts = {}) {
    const section = registry.get(id);
    if (!section) {
      console.warn('NavRouter.go: unknown section', id);
      return false;
    }

    // Special views handled outside Store.navigate
    if (section.view === '_reader') {
      // The reader is AGENT 1's domain; call its public hook if present.
      if (typeof window !== 'undefined' && window.Reader && window.Reader.show) {
        window.Reader.show();
      }
      return true;
    }
    if (section.view === '_settings') {
      if (typeof window !== 'undefined' && window.Settings) {
        window.Settings.open();
      }
      return true;
    }

    // Placeholder sections get a lightweight stub view instead of crashing.
    if (section.placeholder) {
      _showPlaceholder(section);
      return true;
    }

    if (typeof window !== 'undefined' && window.Store) {
      window.Store.navigate(section.view, opts);
      // Call any activate hook the section registered
      if (typeof section.activate === 'function') {
        try { section.activate(opts); } catch (_) {}
      }
    }
    return true;
  }

  /**
   * Navigate using a raw Store view name (backward-compat shim for callers
   * that already have the view string rather than a section id).
   */
  function goView(view, opts = {}) {
    // Find section by view name
    for (const s of registry.values()) {
      if (s.view === view) return go(s.id, opts);
    }
    // Fall through: direct Store navigate for unlisted views
    if (typeof window !== 'undefined' && window.Store) {
      window.Store.navigate(view, opts);
    }
    return true;
  }

  function back() {
    if (typeof window !== 'undefined' && window.Store) {
      return window.Store.goBack();
    }
    return false;
  }

  function forward() {
    if (typeof window !== 'undefined' && window.Store) {
      return window.Store.goForward();
    }
    return false;
  }

  function canBack() {
    if (typeof window !== 'undefined' && window.Store) {
      return window.Store.canGoBack();
    }
    return false;
  }

  function canForward() {
    if (typeof window !== 'undefined' && window.Store) {
      return window.Store.canGoForward();
    }
    return false;
  }

  /* ------------------------------------------------------------------
     Placeholder rendering — for sections that are "coming soon"
     ------------------------------------------------------------------ */
  function _showPlaceholder(section) {
    if (typeof window === 'undefined') return;
    const content = document.getElementById('content');
    if (!content) return;

    if (window.Store) {
      // Push a synthetic history entry so back works
      window.Store.navigate('home');  // land on home then override
    }

    content.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'nav-placeholder';
    wrap.setAttribute('role', 'main');
    wrap.setAttribute('aria-label', section.label + ' — coming soon');

    const icon = document.createElement('div');
    icon.className = 'nav-placeholder__icon';
    icon.setAttribute('aria-hidden', 'true');
    if (window.Icons && window.Icons.icon) {
      icon.appendChild(window.Icons.icon(section.icon, { size: 32 }));
    }

    const title = document.createElement('h2');
    title.className = 'nav-placeholder__title';
    title.textContent = section.label;

    const sub = document.createElement('p');
    sub.className = 'nav-placeholder__sub';
    sub.textContent = 'This section is coming in a future update.';

    wrap.appendChild(icon);
    wrap.appendChild(title);
    wrap.appendChild(sub);
    content.appendChild(wrap);
  }

  /* ------------------------------------------------------------------
     Change subscription
     ------------------------------------------------------------------ */
  function onSectionsChange(fn) {
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }

  /* ------------------------------------------------------------------
     Boot: seed the registry with default sections
     ------------------------------------------------------------------ */
  for (const s of DEFAULT_SECTIONS) {
    register(s);
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.NavRouter = {
      register,
      unregister,
      sections,
      get,
      go,
      goView,
      back,
      forward,
      canBack,
      canForward,
      onSectionsChange,
      // Expose internals for tests
      _DEFAULT_SECTIONS: DEFAULT_SECTIONS,
      _registry: registry
    };
  }

  /* Node export for pure-JS tests */
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { register, unregister, sections, get, go, goView, back, forward, canBack, canForward, onSectionsChange, DEFAULT_SECTIONS, _registry: registry };
  }
})();
