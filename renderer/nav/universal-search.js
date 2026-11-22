/* ============================================================================
   nav/universal-search.js — Universal search overlay (⌘⇧F).

   Aggregates results from multiple registered search providers.
   Each provider is a function that returns a Promise<SearchResult[]>.

   SearchResult shape:
     { id, title, subtitle, icon, section, url?, onClick() }

   The UI is a floating panel (similar to Spotlight) that appears at the top-
   centre of the window.
   ============================================================================ */
(() => {
  'use strict';

  /* ------------------------------------------------------------------
     Provider registry
     ------------------------------------------------------------------ */
  const providers = new Map();

  /**
   * Register a search provider.
   *
   * @param {string}   id       Unique provider id (e.g. 'library', 'journal')
   * @param {Object}   opts
   * @param {string}   opts.label   Display label for this provider's section header
   * @param {Function} opts.search  async (query:string) => SearchResult[]
   * @param {number}   [opts.priority] Higher = shown first (default 0)
   */
  function registerProvider(id, opts = {}) {
    if (!id) throw new Error('UniversalSearch.registerProvider: id required');
    if (typeof opts.search !== 'function') throw new Error('UniversalSearch.registerProvider: search() required');
    providers.set(id, {
      id,
      label:    opts.label || id,
      search:   opts.search,
      priority: opts.priority || 0
    });
  }

  function unregisterProvider(id) {
    providers.delete(id);
  }

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */
  let _root      = null;
  let _input     = null;
  let _list      = null;
  let _shown     = false;
  let _results   = [];
  let _active    = -1;
  let _searchTimer = null;

  /* ------------------------------------------------------------------
     Build DOM (lazy)
     ------------------------------------------------------------------ */
  function _build() {
    if (_root) return;

    _root = document.createElement('div');
    _root.className = 'usearch__overlay';
    _root.setAttribute('role', 'dialog');
    _root.setAttribute('aria-modal', 'true');
    _root.setAttribute('aria-label', 'Universal Search');

    const panel = document.createElement('div');
    panel.className = 'usearch__panel';

    const inputWrap = document.createElement('div');
    inputWrap.className = 'usearch__inputwrap';

    const icon = document.createElement('span');
    icon.className = 'usearch__icon';
    icon.setAttribute('aria-hidden', 'true');
    if (window.Icons && window.Icons.icon) {
      icon.appendChild(window.Icons.icon('search', { size: 16 }));
    }

    _input = document.createElement('input');
    _input.type = 'text';
    _input.className = 'usearch__input';
    _input.placeholder = 'Search everything…';
    _input.setAttribute('aria-label', 'Universal search');
    _input.setAttribute('autocomplete', 'off');
    _input.setAttribute('spellcheck', 'false');

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'usearch__clear';
    clear.setAttribute('aria-label', 'Clear search');
    clear.textContent = '✕';
    clear.addEventListener('click', () => {
      _input.value = '';
      _runSearch('');
      _input.focus();
    });

    inputWrap.appendChild(icon);
    inputWrap.appendChild(_input);
    inputWrap.appendChild(clear);

    _list = document.createElement('div');
    _list.className = 'usearch__list';
    _list.setAttribute('role', 'listbox');
    _list.setAttribute('aria-label', 'Search results');

    const footer = document.createElement('div');
    footer.className = 'usearch__footer';
    footer.textContent = '↑↓ navigate · Enter open · Esc close';

    panel.appendChild(inputWrap);
    panel.appendChild(_list);
    panel.appendChild(footer);
    _root.appendChild(panel);

    // Close on backdrop click
    _root.addEventListener('mousedown', (e) => {
      if (e.target === _root) close();
    });

    _input.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      const q = _input.value;
      _searchTimer = setTimeout(() => _runSearch(q), 180);
    });

    _input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); close();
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

  /* ------------------------------------------------------------------
     Search execution
     ------------------------------------------------------------------ */
  async function _runSearch(query) {
    _results = [];
    _active = -1;

    if (!query || query.length < 2) {
      _renderEmpty(query ? 'Type at least 2 characters' : '');
      return;
    }

    _renderLoading();

    const sorted = [...providers.values()].sort((a, b) => b.priority - a.priority);
    const allResults = [];

    await Promise.allSettled(
      sorted.map(async (provider) => {
        try {
          const res = await provider.search(query);
          if (Array.isArray(res)) {
            allResults.push({ provider, items: res });
          }
        } catch (_) {}
      })
    );

    _results = allResults.flatMap((p) => p.items);
    _renderResults(allResults, query);
  }

  function _renderEmpty(msg) {
    if (!_list) return;
    _list.innerHTML = '';
    if (msg) {
      const el = document.createElement('div');
      el.className = 'usearch__empty';
      el.textContent = msg;
      _list.appendChild(el);
    }
  }

  function _renderLoading() {
    if (!_list) return;
    _list.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'usearch__loading';
    el.textContent = 'Searching…';
    _list.appendChild(el);
  }

  function _renderResults(groups, query) {
    if (!_list) return;
    _list.innerHTML = '';
    _active = -1;

    let globalIdx = 0;
    let hasAny = false;

    for (const { provider, items } of groups) {
      if (!items.length) continue;
      hasAny = true;

      const header = document.createElement('div');
      header.className = 'usearch__section';
      header.textContent = provider.label;
      _list.appendChild(header);

      for (const result of items.slice(0, 8)) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'usearch__item';
        item.dataset.idx = String(globalIdx);
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', 'false');

        if (result.icon && window.Icons && window.Icons.icon) {
          const ic = document.createElement('span');
          ic.className = 'usearch__item-icon';
          ic.appendChild(window.Icons.icon(result.icon, { size: 14 }));
          item.appendChild(ic);
        }

        const body = document.createElement('span');
        body.className = 'usearch__item-body';

        const title = document.createElement('span');
        title.className = 'usearch__item-title';
        title.textContent = result.title || '';
        body.appendChild(title);

        if (result.subtitle) {
          const sub = document.createElement('span');
          sub.className = 'usearch__item-sub';
          sub.textContent = result.subtitle;
          body.appendChild(sub);
        }

        item.appendChild(body);

        if (result.section) {
          const sec = document.createElement('span');
          sec.className = 'usearch__item-section';
          sec.textContent = result.section;
          item.appendChild(sec);
        }

        const myIdx = globalIdx;
        item.addEventListener('click', () => _execute(_results[myIdx]));
        item.addEventListener('mouseenter', () => _setActive(myIdx));
        _list.appendChild(item);
        globalIdx++;
      }
    }

    if (!hasAny) {
      const el = document.createElement('div');
      el.className = 'usearch__empty';
      el.textContent = `No results for "${query}"`;
      _list.appendChild(el);
    }
  }

  function _setActive(idx) {
    if (_active >= 0) {
      const prev = _list.querySelector(`[data-idx="${_active}"]`);
      if (prev) { prev.classList.remove('is-active'); prev.setAttribute('aria-selected','false'); }
    }
    _active = idx;
    if (_active >= 0) {
      const next = _list.querySelector(`[data-idx="${_active}"]`);
      if (next) { next.classList.add('is-active'); next.setAttribute('aria-selected','true'); next.scrollIntoView({ block: 'nearest' }); }
    }
  }

  function _execute(result) {
    close();
    if (typeof result.onClick === 'function') {
      try { result.onClick(); } catch (err) {
        console.error('UniversalSearch result error', result.id, err);
      }
    }
  }

  /* ------------------------------------------------------------------
     Open / close
     ------------------------------------------------------------------ */
  function open() {
    if (_shown) return;
    _build();
    document.body.appendChild(_root);
    _root.classList.add('is-open');
    _shown = true;
    requestAnimationFrame(() => { _input.value = ''; _renderEmpty(''); _input.focus(); });
  }

  function close() {
    if (!_shown || !_root) return;
    _root.classList.remove('is-open');
    _shown = false;
    setTimeout(() => {
      if (_root && _root.parentNode) _root.parentNode.removeChild(_root);
    }, 250);
  }

  function toggle() {
    if (_shown) close(); else open();
  }

  function isOpen() { return _shown; }

  /* ------------------------------------------------------------------
     Boot: register built-in library search provider
     ------------------------------------------------------------------ */
  function _registerLibraryProvider() {
    registerProvider('library', {
      label:    'Library',
      priority: 10,
      search:   async (query) => {
        if (!window.flipbook || !window.flipbook.librarySearch) return [];
        try {
          const books = await window.flipbook.librarySearch(query, { limit: 10 });
          return (books || []).map((b) => ({
            id:       `book-${b.id}`,
            title:    b.title || 'Untitled',
            subtitle: b.author || b.path || '',
            icon:     'book',
            section:  'Library',
            onClick:  () => window.Library && window.Library.openBook && window.Library.openBook(b)
          }));
        } catch (_) { return []; }
      }
    });
  }

  function _registerCommandProvider() {
    registerProvider('commands', {
      label:    'Commands',
      priority: 5,
      search:   async (query) => {
        if (!window.NavPalette) return [];
        return window.NavPalette.search(query).slice(0, 5).map((cmd) => ({
          id:       `cmd-${cmd.id}`,
          title:    cmd.label,
          subtitle: cmd.group,
          icon:     cmd.icon || 'sparkles',
          section:  'Commands',
          onClick:  cmd.run
        }));
      }
    });
  }

  function init() {
    if (typeof window === 'undefined') return;
    _registerLibraryProvider();
    _registerCommandProvider();

    if (window.ShortcutRegistry) {
      window.ShortcutRegistry.register('nav.universalSearch', {
        label:    'Universal Search',
        group:    'Navigation',
        shortcut: 'Meta+Shift+F',
        handler:  open
      });
    }
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.UniversalSearch = {
      registerProvider,
      unregisterProvider,
      open,
      close,
      toggle,
      isOpen,
      init
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { registerProvider, unregisterProvider };
  }
})();
