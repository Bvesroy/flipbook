/* ============================================================================
   nav/theme.js — Light / dark theme management.

   The app already has full token sets for light and dark via tokens.css.
   This module handles toggling data-theme on <html>, persisting the choice,
   and respecting the OS preference as the default.
   ============================================================================ */
(() => {
  'use strict';

  const STORAGE_KEY = 'flipbook.nav.theme';
  const VALID = ['light', 'dark', 'auto'];

  const listeners = new Set();

  /**
   * Returns 'light' or 'dark' taking 'auto' into account.
   */
  function resolved(raw) {
    if (raw === 'dark') return 'dark';
    if (raw === 'light') return 'light';
    // 'auto': follow OS
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  /**
   * Apply a theme ('light', 'dark', or 'auto') and persist it.
   */
  function set(theme) {
    if (!VALID.includes(theme)) theme = 'auto';
    try { localStorage.setItem(STORAGE_KEY, theme); } catch (_) {}
    _apply(theme);
  }

  function _apply(theme) {
    const actual = resolved(theme);
    const root = document.documentElement;
    if (actual === 'dark') {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
    for (const fn of listeners) {
      try { fn(actual, theme); } catch (_) {}
    }
  }

  /**
   * Get the stored preference ('light', 'dark', 'auto').
   */
  function current() {
    try {
      return localStorage.getItem(STORAGE_KEY) || 'auto';
    } catch (_) { return 'auto'; }
  }

  /**
   * Get the resolved (actual) theme: 'light' or 'dark'.
   */
  function active() {
    return resolved(current());
  }

  /**
   * Toggle between light and dark (ignores 'auto').
   */
  function toggle() {
    set(active() === 'dark' ? 'light' : 'dark');
  }

  /**
   * Subscribe to theme changes: fn(actualTheme, preference)
   */
  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /**
   * Boot: apply the persisted or OS theme.
   */
  function init() {
    if (typeof window === 'undefined') return;
    const stored = current();
    _apply(stored);

    // Track OS preference changes when set to 'auto'
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      if (current() === 'auto') _apply('auto');
    });
  }

  if (typeof window !== 'undefined') {
    window.NavTheme = { set, get: current, active, toggle, onChange, init };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { set, get: current, active, toggle, onChange, resolved };
  }
})();
