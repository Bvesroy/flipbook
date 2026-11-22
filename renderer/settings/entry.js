/* ============================================================================
   Settings: the public entry point.

   `window.Settings` is called from a dozen places in the app — the sidebar, the
   reader's menu, the journal, the empty state — and every one of those calls was
   written against the old sheet. Rather than edit each caller and risk missing
   one, this file keeps the same object and the same `open(tab)` signature and
   routes it into the new window. Old tab names map onto the categories that
   replaced them, so a call that asked for "reading" still lands on the page-turn
   and reader settings.

   The old sheet is not deleted: `window.SettingsLegacy` is the module that built
   it, and the Finder / Z-Library panels still need it. Settings shows a link to it
   for advanced panels rather than pretending those screens were rebuilt.
   ========================================================================== */

(() => {
  const Legacy = window.Settings || null;

  /** Old sheet tabs → the category that now owns those settings. */
  const TAB_MAP = {
    general: 'general',
    appearance: 'appearance',
    reading: 'reader',
    reader: 'reader',
    library: 'library',
    shortcuts: 'shortcuts',
    storage: 'offline',
    offline: 'offline',
    backup: 'backup',
    finder: 'library',
    ai: 'ai',
    discovery: 'discovery',
    zlib: 'discovery',
    cloud: 'cloud',
    journal: 'journal',
    handwriting: 'handwriting',
    privacy: 'privacy',
    diagnostics: 'diagnostics',
    about: 'about',
    accessibility: 'accessibility',
    notifications: 'notifications',
    gestures: 'gestures',
    voice: 'voice'
  };

  function open(target, options = {}) {
    if (!window.SettingsShell) {
      // The new surface failed to load. The old sheet is a real, working view,
      // so it is the honest fallback rather than a dead menu item.
      if (Legacy) Legacy.open(typeof target === 'string' ? target : 'general');
      return;
    }
    if (target && typeof target === 'object') return open(target.category || 'general', target);
    if (target === 'legacy') return window.SettingsShell.open('general', options);
    const category = TAB_MAP[target] || (typeof target === 'string' ? target : 'general');
    // The old sheet's Finder panel has no equivalent, so an explicit request for
    // it opens the legacy surface rather than being swallowed.
    if (target === 'finder' && options.legacy) {
      window.SettingsShell.close();
      if (Legacy) Legacy.open('finder');
      return;
    }
    window.SettingsShell.open(category, options);
  }

  function close() {
    if (window.SettingsShell) window.SettingsShell.close();
    if (Legacy) Legacy.close();
  }

  function search(query) {
    if (window.SettingsShell) window.SettingsShell.open(stateCategory(), { search: query || '' });
  }

  function stateCategory() {
    return (window.SettingsShell && window.SettingsShell.category && window.SettingsShell.category()) || 'general';
  }

  window.SettingsLegacy = Legacy;
  window.Settings = {
    open,
    close,
    search,
    isOpen: () => !!(window.SettingsShell && window.SettingsShell.isOpen()),
    PREF_KEYS: Legacy && Legacy.PREF_KEYS,
    // The old sheet's localStorage reader is still the source some feature
    // modules were written against; keeping it on the object means those calls
    // keep returning the value the user actually set.
    pref: Legacy && Legacy.pref
  };

  // Every consumer runs once the values are in hand, and again whenever the
  // registry broadcasts. This is the only boot order that works: the settings
  // window may be opened before, during or after the library renders.
  function boot() {
    if (window.SettingsConsumers) {
      window.SettingsConsumers.start();
      window.SettingsConsumers.applyAll();
    }
    if (window.SettingsCore && window.SettingsCore.ready) {
      Promise.resolve(window.SettingsCore.ready()).then(() => {
        if (window.Appearance) window.Appearance.start();
        if (window.SettingsConsumers) window.SettingsConsumers.applyAll();
      }).catch(() => {});
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
