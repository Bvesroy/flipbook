/* ============================================================================
   nav/index.js — Bootstrap the full navigation system.

   Load order (from index.html):
     tokens.css, app.css, nav/nav.css
     store.js                   (window.Store)
     renderer/nav/router.js     (window.NavRouter)
     renderer/nav/shortcut-registry.js
     renderer/nav/history.js
     renderer/nav/theme.js
     renderer/nav/sidebar-resize.js
     renderer/nav/command-palette.js
     renderer/nav/universal-search.js
     renderer/nav/section-switcher.js
     renderer/nav/favorites.js
     renderer/nav/context-menu.js
     renderer/nav/index.js      ← this file; runs last

   This file:
     1. Calls init() on each module
     2. Wires nav shortcuts to live handlers
     3. Exposes window.Nav as the top-level integration surface for other agents
   ============================================================================ */
(() => {
  'use strict';

  function init() {
    // 1. Theme — apply before any paint to avoid flash
    if (window.NavTheme) window.NavTheme.init();

    // 2. Sidebar resize handle
    if (window.SidebarResize) window.SidebarResize.init();

    // 3. Shortcut registry — must be before palette/search/switcher
    if (window.ShortcutRegistry) window.ShortcutRegistry.init();

    // 4. History UI (back/forward buttons + breadcrumbs)
    if (window.NavHistory) window.NavHistory.init();

    // 5. Command palette
    if (window.NavPalette) window.NavPalette.init();

    // 6. Universal search
    if (window.UniversalSearch) window.UniversalSearch.init();

    // 7. Section switcher
    if (window.SectionSwitcher) window.SectionSwitcher.init();

    // 8. Pinned favourites
    if (window.NavFavorites) window.NavFavorites.init();

    // Wire nav shortcuts to their handlers
    _wireShortcuts();

    // Wire contextmenu on sidebar nav items to allow pinning
    _wirePinContextMenus();

    // Add smooth-transition class to the app after boot to avoid transition
    // flash on first load (tokens have --duration-slow on sidebar width).
    requestAnimationFrame(() => {
      const app = document.getElementById('app');
      if (app) app.classList.add('nav-ready');
    });
  }

  /* ------------------------------------------------------------------
     Wire nav shortcuts to live handlers
     ------------------------------------------------------------------ */
  function _wireShortcuts() {
    const SR = window.ShortcutRegistry;
    if (!SR) return;

    SR.register('nav.back', {
      label:    'Go Back',
      group:    'Navigation',
      shortcut: 'Meta+[',
      handler:  () => {
        const moved = window.Store && window.Store.goBack();
        if (moved && window.Library && window.Library.render) {
          window.Library.render();
        }
      }
    });

    SR.register('nav.forward', {
      label:    'Go Forward',
      group:    'Navigation',
      shortcut: 'Meta+]',
      handler:  () => {
        const moved = window.Store && window.Store.goForward();
        if (moved && window.Library && window.Library.render) {
          window.Library.render();
        }
      }
    });

    SR.register('nav.sidebar', {
      label:    'Toggle Sidebar',
      group:    'Navigation',
      shortcut: 'Meta+Control+S',
      handler:  () => window.Store && window.Store.toggleSidebar()
    });

    // ⌘1–6 quick-jump to sections
    const quickJumps = [
      ['nav.go.home',      'Meta+1', 'home'],
      ['nav.go.reader',    'Meta+2', 'reader'],
      ['nav.go.journal',   'Meta+3', 'journal'],
      ['nav.go.discovery', 'Meta+4', 'discovery'],
      ['nav.go.research',  'Meta+5', 'research'],
      ['nav.go.graph',     'Meta+6', 'graph']
    ];
    for (const [id, shortcut, sectionId] of quickJumps) {
      SR.register(id, {
        shortcut,
        handler: () => window.NavRouter && window.NavRouter.go(sectionId)
      });
    }

    SR.register('nav.go.settings', {
      shortcut: 'Meta+,',
      handler: () => window.Settings && window.Settings.open()
    });
  }

  /* ------------------------------------------------------------------
     Right-click on existing sidebar nav items → pin/unpin in context menu
     ------------------------------------------------------------------ */
  function _wirePinContextMenus() {
    if (!window.ContextMenu || !window.NavFavorites) return;

    document.querySelectorAll('[data-view]').forEach((el) => {
      const view = el.dataset.view;
      if (!view) return;

      el.addEventListener('contextmenu', (e) => {
        const section = window.NavRouter
          ? window.NavRouter.sections().find((s) => s.view === view && (!el.dataset.research || el.dataset.research === s.id))
          : null;
        const pinId = `section:${view}`;
        const isPinned = window.NavFavorites.isPinned(pinId);
        const label = el.querySelector('.navitem__label')
          ? el.querySelector('.navitem__label').textContent
          : view;

        window.ContextMenu.showFromEvent(e, [
          {
            label: isPinned ? 'Unpin from Pinned' : 'Pin to Pinned',
            icon:  isPinned ? 'xmark' : 'thumbtack',
            run: () => {
              if (isPinned) {
                window.NavFavorites.unpin(pinId);
              } else {
                window.NavFavorites.pin(pinId, {
                  type:    'section',
                  label,
                  icon:    section ? section.icon : 'bookmark',
                  payload: { sectionId: section ? section.id : view, view }
                });
              }
            }
          }
        ]);
      });
    });
  }

  /* ------------------------------------------------------------------
     Navigation API for other agents (window.Nav)
     ------------------------------------------------------------------ */
  window.Nav = {
    /** Register a new section. */
    register: (opts) => window.NavRouter && window.NavRouter.register(opts),

    /** Navigate to a section by id. */
    go:       (id, opts) => window.NavRouter && window.NavRouter.go(id, opts),

    /** Navigate using a raw Store view name. */
    goView:   (view, opts) => window.NavRouter && window.NavRouter.goView(view, opts),

    /** Go back / forward. */
    back:     () => window.NavRouter && window.NavRouter.back(),
    forward:  () => window.NavRouter && window.NavRouter.forward(),

    /** Open the command palette. */
    palette:  () => window.NavPalette && window.NavPalette.open(),

    /** Register a palette command. */
    command:  (id, opts) => window.NavPalette && window.NavPalette.register(id, opts),

    /** Register a universal search provider. */
    search:   (id, opts) => window.UniversalSearch && window.UniversalSearch.registerProvider(id, opts),

    /** Register a keyboard shortcut. */
    shortcut: (id, opts) => window.ShortcutRegistry && window.ShortcutRegistry.register(id, opts),

    /** Pin an item to the sidebar Pinned group. */
    pin:      (id, opts) => window.NavFavorites && window.NavFavorites.pin(id, opts),
    unpin:    (id) => window.NavFavorites && window.NavFavorites.unpin(id),

    /** Theme helpers. */
    theme: {
      set:    (t) => window.NavTheme && window.NavTheme.set(t),
      toggle: ()  => window.NavTheme && window.NavTheme.toggle(),
      active: ()  => window.NavTheme && window.NavTheme.active()
    },

    /** Section switcher. */
    switcher: {
      show:   () => window.SectionSwitcher && window.SectionSwitcher.show(),
      close:  () => window.SectionSwitcher && window.SectionSwitcher.close(),
      toggle: () => window.SectionSwitcher && window.SectionSwitcher.toggle()
    }
  };

  // Run on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
