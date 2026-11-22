/* ============================================================================
   nav/section-switcher.js — Floating section switcher (⌘⇧S).

   A compact pill/dock that floats above the bottom-centre of the window.
   Shows all registered switcher-group sections as icon buttons.  Clicking
   navigates; active section is highlighted.

   The switcher lives in its own <div class="section-switcher"> appended to
   <body> so it clears z-stacking from the sidebar and content areas.
   ============================================================================ */
(() => {
  'use strict';

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */
  let _root    = null;
  let _shown   = false;
  let _pinned  = false;    // true = stays visible until explicitly hidden
  let _hoverTimer = null;

  /* ------------------------------------------------------------------
     Build the DOM (once)
     ------------------------------------------------------------------ */
  function _build() {
    if (_root) return;

    _root = document.createElement('div');
    _root.className = 'section-switcher';
    _root.setAttribute('role', 'navigation');
    _root.setAttribute('aria-label', 'Section switcher');

    document.body.appendChild(_root);
  }

  /* ------------------------------------------------------------------
     Render items from the router
     ------------------------------------------------------------------ */
  function _render() {
    if (!_root || !window.NavRouter) return;

    _root.innerHTML = '';

    // Only switcher-group sections
    const sections = window.NavRouter.sections()
      .filter((s) => s.group === 'switcher' || s.group === 'library');

    // We show library sections first, then switcher sections
    const switcher = window.NavRouter.sections()
      .filter((s) => s.group === 'switcher');

    _renderSection(switcher);
  }

  function _renderSection(sections) {
    const s = window.Store ? window.Store.state : {};

    for (const section of sections) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'section-switcher__item';
      btn.dataset.section = section.id;
      btn.title = section.label + (section.placeholder ? ' (coming soon)' : '');

      // Active state
      const isActive = _isActive(section, s);
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));

      // Icon
      if (window.Icons && window.Icons.icon) {
        const ic = document.createElement('span');
        ic.className = 'section-switcher__icon';
        ic.setAttribute('aria-hidden', 'true');
        ic.appendChild(window.Icons.icon(section.icon, { size: 16 }));
        btn.appendChild(ic);
      }

      // Label (visible on hover / always on wide screens)
      const lbl = document.createElement('span');
      lbl.className = 'section-switcher__label';
      lbl.textContent = section.label;
      btn.appendChild(lbl);

      // Placeholder badge
      if (section.placeholder) {
        btn.classList.add('is-placeholder');
        const badge = document.createElement('span');
        badge.className = 'section-switcher__badge';
        badge.textContent = 'Soon';
        btn.appendChild(badge);
      }

      btn.addEventListener('click', () => {
        if (window.NavRouter) window.NavRouter.go(section.id);
        // Don't close if pinned
        if (!_pinned) close();
      });

      _root.appendChild(btn);
    }

    // Pin/unpin toggle
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'section-switcher__pin' + (_pinned ? ' is-pinned' : '');
    pin.title = _pinned ? 'Unpin switcher' : 'Pin switcher';
    pin.setAttribute('aria-pressed', String(_pinned));
    if (window.Icons && window.Icons.icon) {
      pin.appendChild(window.Icons.icon(_pinned ? 'xmark' : 'thumbtack', { size: 12 }));
    }
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      _pinned = !_pinned;
      try { localStorage.setItem('flipbook.nav.switcherPinned', String(_pinned)); } catch (_) {}
      _render();
      if (_pinned) show(); else close();
    });
    _root.appendChild(pin);
  }

  function _isActive(section, s) {
    if (!s || !s.view) return false;
    if (section.view === '_reader')   return false; // reader is a surface, not a view
    if (section.view === '_settings') return false;
    if (section.id === 'discovery')  return s.view === 'discovery';
    if (section.id === 'research')   return s.view === 'research';
    if (section.id === 'graph')      return s.view === 'graph';
    if (section.id === 'chemistry')  return s.view === 'chemistry';
    if (section.id === 'settings')   return false;
    return s.view === section.view;
  }

  /* ------------------------------------------------------------------
     Show / hide
     ------------------------------------------------------------------ */
  function show() {
    _build();
    _render();
    _root.classList.add('is-visible');
    _shown = true;
  }

  function close() {
    if (!_root || _pinned) return;
    _root.classList.remove('is-visible');
    _shown = false;
  }

  function toggle() {
    if (_shown) close(); else show();
  }

  function isOpen() { return _shown; }

  /* ------------------------------------------------------------------
     Hot-edge trigger: show when pointer is near bottom-centre of window
     (optional ergonomic feature)
     ------------------------------------------------------------------ */
  function _onPointerMove(e) {
    if (_pinned) return;
    const nearBottom = e.clientY > window.innerHeight - 20;
    const nearCentre = Math.abs(e.clientX - window.innerWidth / 2) < window.innerWidth * 0.35;
    if (nearBottom && nearCentre) {
      clearTimeout(_hoverTimer);
      _hoverTimer = setTimeout(show, 200);
    } else if (_shown) {
      clearTimeout(_hoverTimer);
      // Only hide if pointer has left the switcher
      if (!_root || !_root.matches(':hover')) {
        _hoverTimer = setTimeout(close, 400);
      }
    }
  }

  /* ------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------ */
  function init() {
    if (typeof window === 'undefined') return;

    // Restore pinned state
    try {
      _pinned = localStorage.getItem('flipbook.nav.switcherPinned') === 'true';
    } catch (_) {
      _pinned = false;
    }

    _build();
    if (_pinned) show();

    // Subscribe to store for active state sync
    if (window.Store) {
      window.Store.subscribe(() => {
        if (_shown || _pinned) _render();
      });
    }

    // Subscribe to router section changes
    if (window.NavRouter) {
      window.NavRouter.onSectionsChange(() => {
        if (_shown || _pinned) _render();
      });
    }

    // Hot-edge activation
    document.addEventListener('pointermove', _onPointerMove);

    // Click outside closes
    document.addEventListener('click', (e) => {
      if (!_root || _pinned || !_shown) return;
      if (!_root.contains(e.target)) close();
    });

    // Wire keyboard shortcut
    if (window.ShortcutRegistry) {
      window.ShortcutRegistry.register('nav.sectionSwitcher', {
        label:    'Section Switcher',
        group:    'Navigation',
        shortcut: 'Meta+Shift+S',
        handler:  toggle
      });
    }
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.SectionSwitcher = { init, show, close, toggle, isOpen };
  }
})();
