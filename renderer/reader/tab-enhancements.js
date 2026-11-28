/* ============================================================================
   renderer/reader/tab-enhancements.js

   Tab UI enhancements for unlimited-tab, full-featured tab management.

   Supplements the existing TabManager / TabBar / TabModel with:
     • Keyboard-driven inline rename  (double-click already exists; ⌘⇧R too)
     • Context-menu: rename, group, color, pin, duplicate, close others,
       close to right, split view
     • Drag-and-drop reordering between groups
     • Session-restore banner when previous session was not clean
     • Tab count badge on the window title
     • Unlimited-tab scroll: tab strip never clips, scrolls instead

   This module exposes window.TabEnhancements and is loaded after TabManager.
   It does not replace or patch TabManager — it only wires additional DOM
   events that call existing TabManager methods.
   ============================================================================ */
(() => {
  'use strict';

  // ------------------------------------------------------------------ //
  //  Helpers                                                             //
  // ------------------------------------------------------------------ //

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function $(id) { return document.getElementById(id); }

  // ------------------------------------------------------------------ //
  //  Session-restore banner                                              //
  // ------------------------------------------------------------------ //

  /**
   * If the previous session crashed (closedCleanly === false), show a
   * dismissable banner offering to reload from the last clean save.
   */
  function maybeShowRestoreBanner(session) {
    if (!session || session.closedCleanly !== false) return;
    const existing = $('restoreBanner');
    if (existing) return; // already shown

    const banner = el('div', 'restore-banner');
    banner.id = 'restoreBanner';
    banner.setAttribute('role', 'alert');
    banner.innerHTML = [
      '<span class="restore-banner__icon" data-icon="warning"></span>',
      '<span class="restore-banner__text">Session was not closed cleanly. Your tabs have been recovered.</span>',
      '<button class="restore-banner__close" aria-label="Dismiss" title="Dismiss">×</button>'
    ].join('');

    banner.querySelector('.restore-banner__close').addEventListener('click', () => {
      banner.classList.add('restore-banner--out');
      setTimeout(() => banner.remove(), 300);
    });

    // Insert above the tab strip.
    const strip = $('tabStrip') || $('tabBar');
    if (strip && strip.parentNode) {
      strip.parentNode.insertBefore(banner, strip);
    } else {
      document.body.prepend(banner);
    }

    setTimeout(() => {
      banner.classList.add('restore-banner--out');
      setTimeout(() => banner.remove(), 300);
    }, 8000);
  }

  // ------------------------------------------------------------------ //
  //  Window-title tab count                                             //
  // ------------------------------------------------------------------ //

  function syncWindowTitle(tabCount) {
    const base = 'Flipbook';
    document.title = tabCount > 1 ? `${base} · ${tabCount} tabs` : base;
  }

  // ------------------------------------------------------------------ //
  //  Drag-and-drop reorder                                              //
  // ------------------------------------------------------------------ //

  /**
   * Minimal drag-reorder for the tab scroller. The scroller element is
   * `#tabScroller`; individual tab chips have `draggable="true"` set by
   * TabBar. This wires the DnD events at the scroller level so it works
   * even after the strip re-renders.
   */
  function wireDragDrop(scroller) {
    if (!scroller || scroller._dndWired) return;
    scroller._dndWired = true;

    let dragTabId = null;
    let dragGroupId = null;
    let dropMarker = null;

    function ensureMarker() {
      if (!dropMarker) {
        dropMarker = el('div', 'tab-drop-marker');
        dropMarker.setAttribute('aria-hidden', 'true');
      }
      return dropMarker;
    }

    function removeMarker() {
      if (dropMarker && dropMarker.parentNode) dropMarker.remove();
    }

    function tabIndexAt(x) {
      const tabs = [...scroller.querySelectorAll('.tab[data-id]')];
      let best = tabs.length;
      for (let i = 0; i < tabs.length; i++) {
        const r = tabs[i].getBoundingClientRect();
        if (x < r.left + r.width / 2) { best = i; break; }
      }
      return best;
    }

    scroller.addEventListener('dragstart', (e) => {
      const tab = e.target.closest('.tab[data-id]');
      if (!tab) return;
      dragTabId = tab.dataset.id;
      dragGroupId = tab.dataset.groupId || null;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragTabId);
      tab.classList.add('tab--dragging');
    });

    scroller.addEventListener('dragend', (e) => {
      const tab = e.target.closest('.tab[data-id]');
      if (tab) tab.classList.remove('tab--dragging');
      removeMarker();
      dragTabId = null;
      dragGroupId = null;
    });

    scroller.addEventListener('dragover', (e) => {
      if (!dragTabId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const idx = tabIndexAt(e.clientX);
      const tabs = [...scroller.querySelectorAll('.tab[data-id]')];
      const marker = ensureMarker();
      if (idx < tabs.length) {
        scroller.insertBefore(marker, tabs[idx]);
      } else {
        scroller.appendChild(marker);
      }
    });

    scroller.addEventListener('dragleave', (e) => {
      if (!scroller.contains(e.relatedTarget)) removeMarker();
    });

    scroller.addEventListener('drop', (e) => {
      e.preventDefault();
      removeMarker();
      if (!dragTabId) return;
      const idx = tabIndexAt(e.clientX);
      if (window.TabManager && window.TabManager.reorderTab) {
        window.TabManager.reorderTab(dragTabId, idx);
      }
      dragTabId = null;
    });
  }

  // ------------------------------------------------------------------ //
  //  Context menu                                                       //
  // ------------------------------------------------------------------ //

  const MODEL_COLORS = window.TabModel ? window.TabModel.COLORS : [
    'red','orange','yellow','green','blue','purple','pink','teal','grey'
  ];

  function buildContextMenu(tab, anchorX, anchorY) {
    removeContextMenu();

    const mgr = window.TabManager;
    if (!mgr) return;

    const menu = el('div', 'tab-context-menu');
    menu.id = 'tabContextMenu';
    menu.setAttribute('role', 'menu');

    function item(label, action, opts = {}) {
      const btn = el('button', 'tab-context-menu__item');
      btn.type = 'button';
      btn.role = 'menuitem';
      if (opts.danger) btn.classList.add('tab-context-menu__item--danger');
      if (opts.disabled) { btn.disabled = true; btn.classList.add('tab-context-menu__item--disabled'); }
      btn.textContent = label;
      if (opts.shortcut) {
        const kbd = el('kbd', 'tab-context-menu__shortcut', opts.shortcut);
        btn.appendChild(kbd);
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeContextMenu();
        action();
      });
      return btn;
    }

    function sep() {
      const d = el('hr', 'tab-context-menu__sep');
      d.setAttribute('role', 'separator');
      return d;
    }

    // ---- Rename ----
    menu.appendChild(item('Rename Tab…', () => {
      if (mgr.renameTabPrompt) return mgr.renameTabPrompt(tab.id);
      if (window.FB && window.FB.prompt) {
        window.FB.prompt('Rename Tab', tab.title || '', { confirm: 'Rename', placeholder: 'Tab name' })
          .then((name) => { if (name != null) mgr.renameTab(tab.id, name.trim() || null); })
          .catch(() => {});
      }
    }, { shortcut: '⌘⇧R' }));

    menu.appendChild(sep());

    // ---- Color ----
    const colorRow = el('div', 'tab-context-menu__colors');
    colorRow.setAttribute('aria-label', 'Tab color');
    for (const color of MODEL_COLORS) {
      const swatch = el('button', 'tab-color-swatch');
      swatch.type = 'button';
      swatch.dataset.color = color;
      swatch.title = color.charAt(0).toUpperCase() + color.slice(1);
      swatch.setAttribute('aria-label', color);
      if (tab.color === color) swatch.classList.add('is-active');
      swatch.style.setProperty('--swatch-color',
        window.TabModel && window.TabModel.colorHex ? window.TabModel.colorHex(color) : '#888');
      swatch.addEventListener('click', (e) => {
        e.stopPropagation();
        removeContextMenu();
        mgr.setColor([tab.id], tab.color === color ? null : color);
      });
      colorRow.appendChild(swatch);
    }
    menu.appendChild(colorRow);

    menu.appendChild(sep());

    // ---- Grouping ----
    menu.appendChild(item('New Group with Tab', () => {
      if (mgr.createGroupWithTabs) mgr.createGroupWithTabs([tab.id]);
    }));

    if (tab.groupId) {
      menu.appendChild(item('Remove from Group', () => {
        if (mgr.assignGroup) mgr.assignGroup([tab.id], null);
      }));
    }

    menu.appendChild(sep());

    // ---- Pin ----
    menu.appendChild(item(tab.pinned ? 'Unpin Tab' : 'Pin Tab', () => {
      if (mgr.setPinned) mgr.setPinned(tab.id, !tab.pinned);
    }));

    // ---- Duplicate ----
    menu.appendChild(item('Duplicate Tab', () => {
      if (mgr.duplicateTab) mgr.duplicateTab(tab.id);
    }));

    menu.appendChild(sep());

    // ---- Split view ----
    if (!tab.bookId == null) {
      menu.appendChild(item('Open in Split View', () => {
        if (mgr.splitView) mgr.splitView(tab.id);
      }));
      menu.appendChild(sep());
    }

    // ---- Close group ----
    menu.appendChild(item('Close Other Tabs', () => {
      if (mgr.closeOtherTabs) mgr.closeOtherTabs(tab.id);
    }));

    menu.appendChild(item('Close Tabs to the Right', () => {
      if (mgr.closeTabsToRight) mgr.closeTabsToRight(tab.id);
    }));

    menu.appendChild(sep());

    menu.appendChild(item('Close Tab', () => {
      if (mgr.closeTab) mgr.closeTab(tab.id);
    }, { danger: true, shortcut: '⌘W' }));

    // ---- Position ----
    document.body.appendChild(menu);
    const mr = menu.getBoundingClientRect();
    let left = anchorX;
    let top = anchorY;
    if (left + mr.width > window.innerWidth - 8) left = window.innerWidth - mr.width - 8;
    if (top + mr.height > window.innerHeight - 8) top = anchorY - mr.height;
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top  = `${Math.max(8, top)}px`;

    // Auto-focus first item for keyboard users.
    const first = menu.querySelector('button:not([disabled])');
    if (first) first.focus();
  }

  function removeContextMenu() {
    const m = $('tabContextMenu');
    if (m) m.remove();
  }

  // Close menu on click-outside or Escape.
  document.addEventListener('mousedown', (e) => {
    const m = $('tabContextMenu');
    if (m && !m.contains(e.target)) removeContextMenu();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') removeContextMenu();
  });

  // ------------------------------------------------------------------ //
  //  Wire on TabManager ready                                           //
  // ------------------------------------------------------------------ //

  function wireScroller() {
    const scroller = $('tabScroller');
    if (!scroller) return;
    wireDragDrop(scroller);

    // Right-click on a tab chip → context menu.
    scroller.addEventListener('contextmenu', (e) => {
      const chip = e.target.closest('.tab[data-id]');
      if (!chip) return;
      e.preventDefault();
      const ws = window.TabManager && window.TabManager._ws;
      const tab = ws
        ? (window.TabModel && window.TabModel.tab(ws, chip.dataset.id))
        : null;
      if (tab) buildContextMenu(tab, e.clientX, e.clientY);
    });
  }

  // ------------------------------------------------------------------ //
  //  Public API                                                         //
  // ------------------------------------------------------------------ //

  window.TabEnhancements = {
    maybeShowRestoreBanner,
    syncWindowTitle,
    wireScroller,
    buildContextMenu,
    removeContextMenu
  };

  // Wire as soon as the DOM is ready (called from app.js init).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireScroller);
  } else {
    wireScroller();
  }
})();
