/* ==========================================================================
   LDR keyboard shortcuts — renderer-only browser IIFE.

   Registers Cmd/Ctrl+Shift+1..6 to switch the Local Deep Research drawer tab
   (opening the drawer first when it is closed) and Escape to close the drawer
   when LDR is the active panel. No Node or Electron imports, no DOM mutation
   beyond clicking the panel's own tab buttons, no inline styles.

   The hooks used here are the public ones published by renderer/ldr/ldr.js:
     window.LDR.open(), window.LDR.panel === 'ldr'
     window.Spaces.activePanel / window.Spaces.close()
     button.ldr-tab[role="tab"][data-ldr-tab="<id>"]#ldr-tab-<id>
     root[data-ldr="1"]

   The listener is installed on window in the capture phase so a claimed chord
   reaches this module before the document-level shortcut dispatcher in
   renderer/settings/consumers.js. Nothing is claimed while the user is typing
   or when a chord belongs to an application-menu accelerator (checked against
   main.js: CmdOrCtrl+1..9, Control+1..6, CmdOrCtrl+Alt+1..4 — none of those are
   Shift+digit, so the LDR chords do not collide with the menu).
   ========================================================================== */
(() => {
  'use strict';

  const PANEL = 'ldr';
  const EDITABLE = 'input, textarea, select, [contenteditable]';

  const TABS = [
    { digit: 1, id: 'engines', label: 'Engines' },
    { digit: 2, id: 'research', label: 'Research' },
    { digit: 3, id: 'chat', label: 'Chat' },
    { digit: 4, id: 'subscriptions', label: 'Subscriptions' },
    { digit: 5, id: 'analytics', label: 'Analytics' },
    { digit: 6, id: 'settings', label: 'Settings' }
  ];

  /** Digit chords owned by main.js menu accelerators; never claimed here. */
  const MENU_RESERVED = new Set();
  for (let n = 1; n <= 9; n += 1) MENU_RESERVED.add(`mod+${n}`);
  for (let n = 1; n <= 6; n += 1) MENU_RESERVED.add(`ctrl+${n}`);
  for (let n = 1; n <= 4; n += 1) MENU_RESERVED.add(`mod+alt+${n}`);

  let installed = false;
  let handler = null;
  /** Deferred tab-click retries, so uninstall() leaves no timers behind. */
  const pending = new Set();

  function isTyping(event) {
    const candidates = [event && event.target, document.activeElement];
    for (const el of candidates) {
      if (el && typeof el.closest === 'function' && el.closest(EDITABLE)) return true;
    }
    return false;
  }

  function digitOf(event) {
    const key = String((event && event.key) || '');
    if (/^[1-6]$/.test(key)) return Number(key);
    // Shift+1 is "!" on a US layout; the physical digit remains in event.code.
    const code = String((event && event.code) || '');
    const match = /^(?:Digit|Numpad)([1-6])$/.exec(code);
    return match ? Number(match[1]) : 0;
  }

  function chordOf(event, digit) {
    const parts = [];
    if (event.metaKey) parts.push('mod');
    else if (event.ctrlKey) parts.push('ctrl');
    if (event.altKey) parts.push('alt');
    if (event.shiftKey) parts.push('shift');
    parts.push(String(digit));
    return parts.sort().join('+');
  }

  function isReservedMenuChord(event, digit) {
    return MENU_RESERVED.has(chordOf(event, digit));
  }

  function panelName() {
    return (window.LDR && window.LDR.panel) || PANEL;
  }

  function isPanelActive() {
    if (!!window.Spaces && window.Spaces.activePanel === panelName()) return true;
    // The full-view overlay (used from the library) marks itself via the sheet.
    const sheet = document.getElementById('spaceSheet');
    const root = document.getElementById('spaceOverlay');
    return !!(root && !root.hidden && sheet && sheet.dataset.overlay === 'Local Deep Research');
  }

  function tabButton(id, label) {
    const root = document.querySelector('[data-ldr="1"]') || document;
    return root.querySelector(`[data-ldr-tab="${id}"]`)
      || document.getElementById(`ldr-tab-${id}`)
      || Array.from(document.querySelectorAll('.ldr-tab'))
        .find((el) => (el.textContent || '').trim() === label)
      || null;
  }

  function clickTab(id, label, attempt) {
    if (!installed) return;
    const button = tabButton(id, label);
    if (button && typeof button.click === 'function') {
      button.click();
      return;
    }
    if (attempt >= 3) return;
    // The drawer mounts synchronously, but defer once in case it does not.
    const timer = setTimeout(() => {
      pending.delete(timer);
      clickTab(id, label, attempt + 1);
    }, 0);
    pending.add(timer);
  }

  function switchTab(digit) {
    const tab = TABS.find((entry) => entry.digit === digit);
    if (!tab) return;
    if (!isPanelActive() && window.LDR && typeof window.LDR.open === 'function') {
      try { window.LDR.open(); } catch (_) { /* host is not mounted yet */ }
    }
    clickTab(tab.id, tab.label, 0);
  }

  function closePanel() {
    if (!isPanelActive()) return;
    const root = document.getElementById('spaceOverlay');
    if (root && !root.hidden && window.Spaces && typeof window.Spaces.closeOverlay === 'function') {
      try { window.Spaces.closeOverlay(); } catch (_) { /* ignore */ }
      return;
    }
    if (window.Spaces && typeof window.Spaces.close === 'function') {
      try { window.Spaces.close(); } catch (_) { /* host is not mounted yet */ }
    }
  }

  function onKeyDown(event) {
    if (!event || typeof event.key !== 'string') return;
    if (isTyping(event)) return;

    if (event.key === 'Escape' || event.code === 'Escape') {
      if (!isPanelActive()) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
      return;
    }

    // Cmd/Ctrl + Shift + digit: exactly one modifier, no Alt, no second mod.
    if (!(event.metaKey || event.ctrlKey) || (event.metaKey && event.ctrlKey)) return;
    if (event.altKey || !event.shiftKey) return;

    const digit = digitOf(event);
    if (!digit || isReservedMenuChord(event, digit)) return;

    // Cmd/Ctrl+Shift+1..4 are also the reader's view-mode shortcuts
    // (renderer/settings/consumers.js). The existing feature wins unless the
    // LDR panel is already active — a new user can still open LDR from the
    // sidebar and then use the digits inside it.
    if (digit <= 4 && !isPanelActive()) return;

    event.preventDefault();
    event.stopPropagation();
    switchTab(digit);
  }

  function install() {
    if (installed || typeof window === 'undefined' || typeof document === 'undefined') return installed;
    handler = onKeyDown;
    window.addEventListener('keydown', handler, true);
    installed = true;
    return true;
  }

  function uninstall() {
    if (!installed) return false;
    if (handler) window.removeEventListener('keydown', handler, true);
    handler = null;
    for (const timer of pending) clearTimeout(timer);
    pending.clear();
    installed = false;
    return true;
  }

  window.LDR_SHORTCUTS = { install, uninstall };
})();
