/* ============================================================================
   nav/sidebar-resize.js — Resizable sidebar drag handle.

   Adds a 4px drag handle on the right edge of the sidebar.  Dragging sets the
   sidebar width between MIN_WIDTH and MAX_WIDTH, persisting to localStorage.
   Double-clicking the handle resets to the default.
   ============================================================================ */
(() => {
  'use strict';

  const STORAGE_KEY  = 'flipbook.nav.sidebarWidth';
  const DEFAULT_WIDTH = 232;
  const MIN_WIDTH     = 160;
  const MAX_WIDTH     = 400;

  let _handle  = null;
  let _sidebar = null;
  let _dragging = false;
  let _startX   = 0;
  let _startW   = 0;

  function _clamp(w) {
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));
  }

  function _persist(w) {
    try { localStorage.setItem(STORAGE_KEY, String(w)); } catch (_) {}
  }

  function _load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? _clamp(Number(raw)) : DEFAULT_WIDTH;
    } catch (_) { return DEFAULT_WIDTH; }
  }

  function _apply(w) {
    if (!_sidebar) return;
    // Update the CSS custom property so the sidebar transition still works
    document.documentElement.style.setProperty('--sidebar-width', w + 'px');
    _sidebar.style.width = w + 'px';
  }

  function reset() {
    _apply(DEFAULT_WIDTH);
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
  }

  /* ------------------------------------------------------------------
     Drag handling
     ------------------------------------------------------------------ */
  function _onPointerDown(e) {
    e.preventDefault();
    _dragging = true;
    _startX = e.clientX;
    _startW = _sidebar ? _sidebar.offsetWidth : DEFAULT_WIDTH;

    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    document.addEventListener('pointermove', _onPointerMove);
    document.addEventListener('pointerup',   _onPointerUp);
  }

  function _onPointerMove(e) {
    if (!_dragging) return;
    const delta = e.clientX - _startX;
    const newW  = _clamp(_startW + delta);
    _apply(newW);
  }

  function _onPointerUp() {
    if (!_dragging) return;
    _dragging = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.removeEventListener('pointermove', _onPointerMove);
    document.removeEventListener('pointerup',   _onPointerUp);
    // Persist final width
    const w = _sidebar ? _clamp(_sidebar.offsetWidth) : DEFAULT_WIDTH;
    _persist(w);
  }

  /* ------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------ */
  function init() {
    if (typeof window === 'undefined') return;

    _sidebar = document.getElementById('sidebar');
    if (!_sidebar) return;

    // Apply persisted width
    _apply(_load());

    // Build the drag handle
    _handle = document.createElement('div');
    _handle.className = 'sidebar-resize-handle';
    _handle.setAttribute('aria-hidden', 'true');
    _handle.title = 'Drag to resize · Double-click to reset';

    _handle.addEventListener('pointerdown', _onPointerDown);
    _handle.addEventListener('dblclick', reset);

    _sidebar.appendChild(_handle);
  }

  if (typeof window !== 'undefined') {
    window.SidebarResize = { init, reset };
  }
})();
