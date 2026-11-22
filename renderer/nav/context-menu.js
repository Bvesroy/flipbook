/* ============================================================================
   nav/context-menu.js — Contextual action menu builder.

   Provides a consistent API for building right-click / context menus across
   all sections.  Returns a detachable instance so callers don't have to manage
   their own click-away listeners.

   Usage:
     const menu = ContextMenu.build([
       { label: 'Open',   run: () => ... },
       { separator: true },
       { label: 'Delete', danger: true, run: () => ... }
     ]);
     menu.show(event.clientX, event.clientY);
   ============================================================================ */
(() => {
  'use strict';

  /* Dismiss any open menu before showing a new one */
  let _current = null;

  function _dismiss() {
    if (_current) { _current.remove(); _current = null; }
  }

  document.addEventListener('mousedown', (e) => {
    if (_current && !_current.contains(e.target)) _dismiss();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && _current) { _dismiss(); e.stopPropagation(); }
  });

  /* ------------------------------------------------------------------
     Item types
     { label, hint?, icon?, danger?, disabled?, run() }
     { separator: true }
     { label, submenu: [...items] }
   ------------------------------------------------------------------ */

  /**
   * Build a context menu.
   *
   * @param {Object[]} items  Menu item descriptors
   * @param {Object}   [opts]
   * @param {number}   [opts.width]  Menu width px (default 200)
   * @returns {{ show(x,y), remove() }}
   */
  function build(items, opts = {}) {
    const el = document.createElement('div');
    el.className = 'popover popover--context';
    el.style.position = 'fixed';
    el.style.width    = (opts.width || 200) + 'px';
    el.setAttribute('role', 'menu');

    _buildItems(el, items);

    function show(x, y) {
      _dismiss();
      _current = el;

      // Position with boundary clamp
      document.body.appendChild(el);
      const rect = el.getBoundingClientRect();
      const finalX = Math.min(x, window.innerWidth  - rect.width  - 8);
      const finalY = Math.min(y, window.innerHeight - rect.height - 8);
      el.style.left = Math.max(8, finalX) + 'px';
      el.style.top  = Math.max(8, finalY) + 'px';

      // Animate in
      requestAnimationFrame(() => el.classList.add('is-open'));
    }

    function remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
      if (_current === el) _current = null;
    }

    return { show, remove };
  }

  function _buildItems(container, items) {
    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'popover__sep';
        sep.setAttribute('role', 'separator');
        container.appendChild(sep);
        continue;
      }

      if (Array.isArray(item.submenu)) {
        // Submenu (expandable group, not fly-out for simplicity)
        const btn = _makeItem(item);
        const arrow = document.createElement('span');
        arrow.className = 'menuitem__arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '▸';
        btn.appendChild(arrow);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          _toggleSubmenu(btn, item.submenu);
        });
        container.appendChild(btn);
        continue;
      }

      const btn = _makeItem(item);
      btn.addEventListener('click', () => {
        _dismiss();
        if (!item.disabled && typeof item.run === 'function') {
          try { item.run(); } catch (err) { console.error('ContextMenu run error', err); }
        }
      });
      container.appendChild(btn);
    }
  }

  function _makeItem(item) {
    const btn = document.createElement('button');
    btn.className = 'menuitem';
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    if (item.disabled) {
      btn.disabled = true;
      btn.setAttribute('aria-disabled', 'true');
    }
    if (item.danger) btn.classList.add('menuitem--danger');

    if (item.icon && window.Icons && window.Icons.icon) {
      const ic = document.createElement('span');
      ic.className = 'menuitem__icon';
      ic.setAttribute('aria-hidden', 'true');
      ic.appendChild(window.Icons.icon(item.icon, { size: 13 }));
      btn.appendChild(ic);
    }

    const lbl = document.createElement('span');
    lbl.textContent = item.label || '';
    btn.appendChild(lbl);

    if (item.hint) {
      const hint = document.createElement('span');
      hint.className = 'menuitem__hint';
      hint.textContent = item.hint;
      btn.appendChild(hint);
    }

    return btn;
  }

  function _toggleSubmenu(btn, subitems) {
    // Inline expand (no fly-out)
    let existing = btn.nextElementSibling;
    if (existing && existing.classList.contains('menuitem__submenu')) {
      existing.remove();
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    const sub = document.createElement('div');
    sub.className = 'menuitem__submenu';
    _buildItems(sub, subitems);
    btn.parentNode.insertBefore(sub, btn.nextSibling);
    btn.setAttribute('aria-expanded', 'true');
  }

  /* ------------------------------------------------------------------
     Convenience: show a menu directly from a contextmenu event
     ------------------------------------------------------------------ */
  function showFromEvent(event, items, opts = {}) {
    event.preventDefault();
    event.stopPropagation();
    const menu = build(items, opts);
    menu.show(event.clientX, event.clientY);
    return menu;
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.ContextMenu = { build, showFromEvent };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { build, showFromEvent };
  }
})();
