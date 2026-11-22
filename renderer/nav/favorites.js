/* ============================================================================
   nav/favorites.js — Pinned folders and favourites sidebar section.

   Maintains a persistent list of pinned items (sections, folders, collections)
   shown in a "Pinned" group at the top of the sidebar nav.

   Data model:
     PinnedItem { id, type, label, icon, payload }
     type: 'section' | 'folder' | 'collection' | 'custom'
     payload: forwarded to NavRouter.go() or Store.navigate()
   ============================================================================ */
(() => {
  'use strict';

  const STORAGE_KEY = 'flipbook.nav.pinned';

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */
  let _items = [];

  function _load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      _items = raw ? JSON.parse(raw) : [];
    } catch (_) {
      _items = [];
    }
  }

  function _save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_items));
    } catch (_) {}
  }

  /* ------------------------------------------------------------------
     API
     ------------------------------------------------------------------ */

  /**
   * Pin an item.
   * @param {string} id  Unique pin id (e.g. 'section:journal' or 'folder:42')
   * @param {Object} opts
   * @param {string} opts.label
   * @param {string} opts.icon
   * @param {string} opts.type  'section'|'folder'|'collection'|'custom'
   * @param {Object} [opts.payload]  Forwarded on click
   */
  function pin(id, opts = {}) {
    if (_items.some((i) => i.id === id)) return; // already pinned
    _items.push({ id, type: opts.type || 'custom', label: opts.label || id, icon: opts.icon || 'bookmark', payload: opts.payload || {} });
    _save();
    _render();
  }

  function unpin(id) {
    const len = _items.length;
    _items = _items.filter((i) => i.id !== id);
    if (_items.length !== len) { _save(); _render(); }
  }

  function isPinned(id) {
    return _items.some((i) => i.id === id);
  }

  function list() {
    return [..._items];
  }

  /* ------------------------------------------------------------------
     Drag-and-drop reorder
     ------------------------------------------------------------------ */
  let _dragId = null;

  function _onDragStart(e, item) {
    _dragId = item.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.id);
  }

  function _onDragOver(e, item) {
    if (!_dragId || _dragId === item.id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }

  function _onDrop(e, targetItem) {
    if (!_dragId || _dragId === targetItem.id) return;
    e.preventDefault();
    const fromIdx = _items.findIndex((i) => i.id === _dragId);
    const toIdx   = _items.findIndex((i) => i.id === targetItem.id);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = _items.splice(fromIdx, 1);
    _items.splice(toIdx, 0, moved);
    _dragId = null;
    _save();
    _render();
  }

  /* ------------------------------------------------------------------
     Render
     ------------------------------------------------------------------ */
  let _host = null;

  function _render() {
    if (!_host) return;
    _host.innerHTML = '';

    if (_items.length === 0) {
      const hint = document.createElement('div');
      hint.className = 'sidebar__hint';
      hint.textContent = 'Right-click any section to pin it';
      _host.appendChild(hint);
      return;
    }

    for (const item of _items) {
      const btn = document.createElement('button');
      btn.className = 'navitem';
      btn.type = 'button';
      btn.draggable = true;

      const s = window.Store ? window.Store.state : {};
      const isActive = item.type === 'section'
        ? s.view === (window.NavRouter ? (window.NavRouter.get(item.payload.sectionId || item.id.replace('section:', '')) || {}).view : '') : false;
      btn.classList.toggle('is-active', isActive);

      const iconWrap = document.createElement('span');
      iconWrap.className = 'navitem__icon';
      if (window.Icons && window.Icons.icon) {
        iconWrap.appendChild(window.Icons.icon(item.icon, { size: 15 }));
      }
      btn.appendChild(iconWrap);

      const label = document.createElement('span');
      label.className = 'navitem__label';
      label.textContent = item.label;
      btn.appendChild(label);

      // Unpin on middle-click
      btn.addEventListener('auxclick', (e) => {
        if (e.button === 1) { e.preventDefault(); unpin(item.id); }
      });

      btn.addEventListener('click', () => _navigate(item));
      btn.addEventListener('contextmenu', (e) => _contextMenu(e, item));

      // DnD
      btn.addEventListener('dragstart', (e) => _onDragStart(e, item));
      btn.addEventListener('dragover',  (e) => _onDragOver(e, item));
      btn.addEventListener('drop',      (e) => _onDrop(e, item));

      _host.appendChild(btn);
    }
  }

  function _navigate(item) {
    if (item.type === 'section' && window.NavRouter) {
      window.NavRouter.go(item.payload.sectionId || item.id.replace('section:', ''));
    } else if (item.type === 'folder' && window.FolderView) {
      window.FolderView.openFolder(item.payload.folderId);
    } else if (item.type === 'collection' && window.Store) {
      window.Store.navigate('collection', { collectionId: item.payload.collectionId });
      if (window.Library && window.Library.loadView) window.Library.loadView();
    } else if (item.payload && item.payload.view && window.Store) {
      window.Store.navigate(item.payload.view, item.payload);
    }
  }

  function _contextMenu(e, item) {
    e.preventDefault();
    e.stopPropagation();
    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    menu.style.cssText = `position:fixed;top:${e.clientY}px;left:${e.clientX}px`;
    const unpinBtn = document.createElement('button');
    unpinBtn.className = 'menuitem';
    unpinBtn.type = 'button';
    unpinBtn.textContent = 'Unpin';
    unpinBtn.addEventListener('click', () => { menu.remove(); unpin(item.id); });
    menu.appendChild(unpinBtn);
    document.body.appendChild(menu);
    const close = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('mousedown', close, true); } };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  /* ------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------ */
  function init() {
    if (typeof window === 'undefined') return;
    _load();

    // Find or create the pinned section in the sidebar
    _host = document.getElementById('pinnedList');
    if (!_host) {
      // Inject the section above the first navgroup
      const nav = document.getElementById('sidebarNav');
      if (!nav) return;

      const group = document.createElement('div');
      group.className = 'navgroup';
      group.id = 'pinnedGroup';

      const header = document.createElement('div');
      header.className = 'navgroup__header';

      const title = document.createElement('span');
      title.className = 'navgroup__title';
      title.textContent = 'Pinned';

      header.appendChild(title);
      group.appendChild(header);

      _host = document.createElement('div');
      _host.id = 'pinnedList';
      group.appendChild(_host);

      nav.insertBefore(group, nav.firstChild);
    }

    _render();

    // Sync on store changes (active state)
    if (window.Store) {
      window.Store.subscribe(() => _render());
    }
  }

  if (typeof window !== 'undefined') {
    window.NavFavorites = { pin, unpin, isPinned, list, init };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { pin, unpin, isPinned, list };
  }
})();
