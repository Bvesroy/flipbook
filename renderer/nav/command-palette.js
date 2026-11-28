/* ============================================================================
   nav/command-palette.js — Global command palette (⌘K).

   A floating, keyboard-driven fuzzy-search panel over all registered commands,
   sections and shortcuts.  Other agents register commands via
   NavPalette.register().

   Architecture:
     - Commands live in a flat registry (id → {id, label, group, keywords, run})
     - Opening the palette renders a full-screen scrim + a centred input + list
     - Typing filters by fuzzy label+keyword match
     - Arrow keys + Enter navigate and execute
     - Escape closes
   ============================================================================ */
(() => {
  'use strict';

  /* ------------------------------------------------------------------
     Command registry
     ------------------------------------------------------------------ */
  const registry = new Map();

  /**
   * Register a command.
   *
   * @param {string} id  Unique command id
   * @param {Object} opts
   * @param {string}   opts.label      Display label
   * @param {string}   [opts.group]    Section header in results
   * @param {string[]} [opts.keywords] Extra search terms
   * @param {string}   [opts.shortcut] Shortcut hint (display only)
   * @param {string}   [opts.icon]     Icon name
   * @param {Function} opts.run        Executed when chosen
   */
  function register(id, opts = {}) {
    if (!id) throw new Error('NavPalette.register: id required');
    if (typeof opts.run !== 'function') throw new Error('NavPalette.register: run() is required for ' + id);
    registry.set(id, {
      id,
      label:    opts.label || id,
      group:    opts.group || 'Actions',
      keywords: opts.keywords || [],
      shortcut: opts.shortcut || '',
      icon:     opts.icon || '',
      run:      opts.run
    });
  }

  function unregister(id) {
    registry.delete(id);
  }

  /* ------------------------------------------------------------------
     Fuzzy search
     ------------------------------------------------------------------ */

  /**
   * Score a command against a query.  Returns 0 if no match, >0 otherwise.
   * Higher = better.
   */
  function score(cmd, query) {
    if (!query) return 1;  // show all when no query
    const q = query.toLowerCase();
    const target = ([cmd.label, ...cmd.keywords].join(' ')).toLowerCase();

    // Exact prefix on label scores highest
    if (cmd.label.toLowerCase().startsWith(q)) return 100;
    // All chars in order (fuzzy)
    let ti = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const idx = target.indexOf(q[qi], ti);
      if (idx === -1) return 0;
      ti = idx + 1;
    }
    // Score by how compact the match is relative to target length
    return Math.max(1, 50 - target.length);
  }

  function search(query) {
    const results = [];
    for (const cmd of registry.values()) {
      const s = score(cmd, query);
      if (s > 0) results.push({ cmd, score: s });
    }
    results.sort((a, b) => b.score - a.score || a.cmd.label.localeCompare(b.cmd.label));
    return results.map((r) => r.cmd);
  }

  /* ------------------------------------------------------------------
     DOM (created lazily on first open)
     ------------------------------------------------------------------ */
  let _scrim  = null;
  let _input  = null;
  let _list   = null;
  let _active = -1;
  let _shown  = false;
  let _results = [];

  function _build() {
    if (_scrim) return;

    _scrim = document.createElement('div');
    _scrim.className = 'cmdpal__scrim';
    _scrim.setAttribute('role', 'dialog');
    _scrim.setAttribute('aria-modal', 'true');
    _scrim.setAttribute('aria-label', 'Command Palette');

    const panel = document.createElement('div');
    panel.className = 'cmdpal__panel';

    const inputWrap = document.createElement('div');
    inputWrap.className = 'cmdpal__inputwrap';

    const icon = document.createElement('span');
    icon.className = 'cmdpal__search-icon';
    icon.setAttribute('aria-hidden', 'true');
    if (window.Icons && window.Icons.icon) {
      icon.appendChild(window.Icons.icon('search', { size: 14 }));
    }

    _input = document.createElement('input');
    _input.type = 'text';
    _input.className = 'cmdpal__input';
    _input.placeholder = 'Search commands…';
    _input.setAttribute('aria-label', 'Search commands');
    _input.setAttribute('aria-autocomplete', 'list');
    _input.setAttribute('aria-controls', 'cmdpalList');
    _input.setAttribute('autocomplete', 'off');
    _input.setAttribute('spellcheck', 'false');

    const kbHint = document.createElement('kbd');
    kbHint.className = 'cmdpal__esc-hint';
    kbHint.textContent = 'Esc';

    inputWrap.appendChild(icon);
    inputWrap.appendChild(_input);
    inputWrap.appendChild(kbHint);

    _list = document.createElement('div');
    _list.id = 'cmdpalList';
    _list.className = 'cmdpal__list';
    _list.setAttribute('role', 'listbox');
    _list.setAttribute('aria-label', 'Commands');

    panel.appendChild(inputWrap);
    panel.appendChild(_list);
    _scrim.appendChild(panel);

    // Close on scrim click
    _scrim.addEventListener('mousedown', (e) => {
      if (e.target === _scrim) close();
    });

    _input.addEventListener('input', () => {
      _active = -1;
      _renderList(_input.value);
    });

    _input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        _setActive(Math.min(_active + 1, _results.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        _setActive(Math.max(_active - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const idx = _active >= 0 ? _active : 0;
        if (_results[idx]) _execute(_results[idx]);
      }
    });
  }

  function _renderList(query) {
    _results = search(query || '');
    _list.innerHTML = '';
    _active = -1;

    if (_results.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cmdpal__empty';
      empty.textContent = 'No results';
      _list.appendChild(empty);
      return;
    }

    let currentGroup = null;
    _results.forEach((cmd, i) => {
      if (cmd.group !== currentGroup) {
        currentGroup = cmd.group;
        const header = document.createElement('div');
        header.className = 'cmdpal__group';
        header.textContent = cmd.group;
        _list.appendChild(header);
      }

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'cmdpal__item';
      item.dataset.idx = String(i);
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');

      if (cmd.icon && window.Icons && window.Icons.icon) {
        const ic = document.createElement('span');
        ic.className = 'cmdpal__item-icon';
        ic.appendChild(window.Icons.icon(cmd.icon, { size: 14 }));
        item.appendChild(ic);
      }

      const labelEl = document.createElement('span');
      labelEl.className = 'cmdpal__item-label';
      labelEl.textContent = cmd.label;
      item.appendChild(labelEl);

      if (cmd.shortcut) {
        const sc = document.createElement('kbd');
        sc.className = 'cmdpal__item-shortcut';
        sc.textContent = cmd.shortcut;
        item.appendChild(sc);
      }

      item.addEventListener('click', () => _execute(cmd));
      item.addEventListener('mouseenter', () => _setActive(i));

      _list.appendChild(item);
    });
  }

  function _setActive(idx) {
    if (_active >= 0) {
      const prev = _list.querySelector(`[data-idx="${_active}"]`);
      if (prev) {
        prev.classList.remove('is-active');
        prev.setAttribute('aria-selected', 'false');
      }
    }
    _active = idx;
    if (_active >= 0) {
      const next = _list.querySelector(`[data-idx="${_active}"]`);
      if (next) {
        next.classList.add('is-active');
        next.setAttribute('aria-selected', 'true');
        next.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function _execute(cmd) {
    close();
    try { cmd.run(); } catch (err) {
      console.error('NavPalette command error', cmd.id, err);
    }
  }

  /* ------------------------------------------------------------------
     Open / close
     ------------------------------------------------------------------ */
  function open() {
    if (_shown) return;
    _build();
    _renderList('');
    document.body.appendChild(_scrim);
    _scrim.classList.add('is-open');
    _shown = true;
    requestAnimationFrame(() => _input.focus());
  }

  function close() {
    if (!_shown || !_scrim) return;
    _scrim.classList.remove('is-open');
    _shown = false;
    // Remove after transition
    const done = () => {
      if (_scrim && _scrim.parentNode) _scrim.parentNode.removeChild(_scrim);
    };
    _scrim.addEventListener('transitionend', done, { once: true });
    setTimeout(done, 300);  // fallback
  }

  function toggle() {
    if (_shown) close(); else open();
  }

  function isOpen() { return _shown; }

  /* ------------------------------------------------------------------
     Boot: register built-in nav commands
     ------------------------------------------------------------------ */
  function _registerBuiltins() {
    const Router  = window.NavRouter;
    const Store   = window.Store;

    // Section navigation
    if (Router) {
      const sections = Router.sections();
      for (const s of sections) {
        if (s.placeholder) continue;
        register(`go.${s.id}`, {
          label:    `Go to ${s.label}`,
          group:    'Navigation',
          icon:     s.icon,
          keywords: [s.label, s.id, 'navigate', 'go'],
          run:      () => Router.go(s.id)
        });
      }
    }

    // Library commands
    register('lib.import', {
      label: 'Import PDFs…',
      group: 'Library',
      icon:  'plus',
      keywords: ['import', 'add', 'open', 'pdf'],
      run:  () => window.Library && window.Library.importBooks && window.Library.importBooks()
    });
    register('lib.importFolder', {
      label: 'Import Folder…',
      group: 'Library',
      icon:  'folder',
      keywords: ['import', 'folder', 'scan'],
      run:  () => window.Library && window.Library.importFolder && window.Library.importFolder()
    });
    register('lib.newCollection', {
      label: 'New Collection…',
      group: 'Library',
      icon:  'plus',
      keywords: ['new', 'collection', 'folder', 'organize'],
      run:  () => window.Library && window.Library.newCollection && window.Library.newCollection()
    });
    register('lib.search', {
      label: 'Search Library',
      group: 'Library',
      icon:  'search',
      keywords: ['search', 'find', 'query', 'library'],
      run:  () => {
        const inp = document.getElementById('searchInput');
        if (inp) { inp.focus(); inp.select(); }
      }
    });

    // Appearance
    register('theme.toggle', {
      label: 'Toggle Dark Mode',
      group: 'Appearance',
      icon:  'moon',
      keywords: ['dark', 'light', 'theme', 'mode', 'appearance'],
      run:  () => window.NavTheme && window.NavTheme.toggle()
    });
    register('theme.light', {
      label: 'Switch to Light Mode',
      group: 'Appearance',
      icon:  'sun',
      keywords: ['light', 'theme'],
      run:  () => window.NavTheme && window.NavTheme.set('light')
    });
    register('theme.dark', {
      label: 'Switch to Dark Mode',
      group: 'Appearance',
      icon:  'moon',
      keywords: ['dark', 'theme'],
      run:  () => window.NavTheme && window.NavTheme.set('dark')
    });

    // Reader commands (safe no-ops if reader not open)
    register('reader.open', {
      label: 'Open PDF Reader',
      group: 'Reader',
      icon:  'book',
      keywords: ['reader', 'open', 'pdf'],
      run:  () => window.Reader && window.Reader.show && window.Reader.show()
    });
    register('reader.back', {
      label: 'Back to Library',
      group: 'Reader',
      icon:  'chevron-left',
      keywords: ['back', 'library', 'close reader'],
      run:  () => window.Reader && window.Reader.hide && window.Reader.hide()
    });

    // Settings
    register('settings.open', {
      label: 'Open Settings',
      group: 'App',
      icon:  'gear',
      shortcut: '⌘,',
      keywords: ['settings', 'preferences', 'config'],
      run:  () => window.Settings && window.Settings.open()
    });
    register('sidebar.toggle', {
      label: 'Toggle Sidebar',
      group: 'App',
      icon:  'sidebar',
      keywords: ['sidebar', 'panel', 'hide', 'show'],
      run:  () => Store && Store.toggleSidebar()
    });
  }

  function init() {
    if (typeof window === 'undefined') return;
    _registerBuiltins();
    // Wire the ⌘K shortcut through ShortcutRegistry if available
    if (window.ShortcutRegistry) {
      window.ShortcutRegistry.register('nav.commandPalette', {
        label:   'Command Palette',
        group:   'Navigation',
        shortcut: 'Meta+Shift+K',
        handler: open
      });
    } else {
      // Fallback: wire directly
      document.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
          if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
          e.preventDefault();
          toggle();
        }
      }, true);
    }
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.NavPalette = { register, unregister, search, open, close, toggle, isOpen, init };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { register, unregister, search, score };
  }
})();
