/* ============================================================================
   Flipbook Settings — Central Ecosystem Bootstrap.

   Coordinates all 21 categories, definitions, registry, reactive store,
   debounced persistence, appearance tokens, instant search, live previews,
   profiles, history, transfer, diagnostics, and application integration.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});

  function initialize() {
    // 1. Verify definition modules and registry
    const registry = NS.registry;
    if (!registry) {
      console.error('Flipbook Settings: registry module is not loaded.');
      return null;
    }

    // 2. Storage & Core Data Layer
    const persistFactory = NS.persistence ? NS.persistence.createPersistence : null;
    const persistence = persistFactory ? persistFactory({ registry }) : null;

    const histFactory = NS.history ? NS.history.createHistory : null;
    const history = histFactory ? histFactory({ persistence, registry }) : null;

    const storeFactory = NS.store ? NS.store.createStore : null;
    const store = storeFactory ? storeFactory({ registry, persistence, history }) : null;

    const profFactory = NS.profiles ? NS.profiles.createProfiles : null;
    const profiles = profFactory ? profFactory({ store, persistence, registry }) : null;
    if (profiles && profiles.setStore) profiles.setStore(store);

    const transFactory = NS.transfer ? NS.transfer.createTransfer : null;
    const transfer = transFactory ? transFactory({ store, profiles, history, registry }) : null;

    // 3. Toast helper
    const toast = (msg, opts) => {
      if (root.FB && typeof root.FB.toast === 'function') {
        root.FB.toast(msg, opts);
      } else {
        console.log('[Flipbook Settings]', msg);
      }
    };

    // 4. Appearance Engine
    let appearance = null;
    if (NS.appearance && NS.appearance.createAppearanceEngine) {
      appearance = NS.appearance.createAppearanceEngine({ store });
      appearance.apply();
    }

    // 5. Search Engine
    let searchIndex = null;
    if (NS.search && NS.search.createSearchIndex) {
      searchIndex = NS.search.createSearchIndex({ registry, store });
    }

    // 6. Contextual Preview
    let previewManager = null;
    if (NS.preview && NS.preview.createPreviewManager) {
      previewManager = NS.preview.createPreviewManager({ store, appearance });
    }

    // 7. Sub-UIs
    const profilesUi = (NS.profilesUi && NS.profilesUi.createProfilesUi)
      ? NS.profilesUi.createProfilesUi({ store, profiles, registry, toast })
      : null;

    const historyUi = (NS.historyUi && NS.historyUi.createHistoryUi)
      ? NS.historyUi.createHistoryUi({ store, history, registry, toast })
      : null;

    const transferUi = (NS.transferUi && NS.transferUi.createTransferUi)
      ? NS.transferUi.createTransferUi({ store, transfer, toast })
      : null;

    const diagnostics = (NS.diagnostics && NS.diagnostics.createDiagnosticsDashboard)
      ? NS.diagnostics.createDiagnosticsDashboard({ store })
      : null;
    // The live dashboard is reachable from the consumer actions, so a change to
    // the sampling interval restarts a running timer instead of waiting for the
    // next launch.
    if (diagnostics && NS.diagnostics) NS.diagnostics.instance = diagnostics;

    const shortcutsManager = (NS.shortcutsUi && NS.shortcutsUi.createShortcutsManager)
      ? NS.shortcutsUi.createShortcutsManager({ store, persistence, toast })
      : null;

    const panelHost = (NS.panels && NS.panels.createPanelHost)
      ? NS.panels.createPanelHost({ store, transferUi, historyUi, diagnostics, toast })
      : null;

    // 8. Runtime Integration
    if (NS.appIntegration && NS.appIntegration.attachIntegration) {
      NS.appIntegration.attachIntegration({ store, appearance, registry });
    }

    // 9. Sheet DOM Container Setup
    const scrim = document.getElementById('settingsScrim');
    const sheet = document.getElementById('settingsSheet');

    if (sheet) {
      sheet.className = 'sheet sheet--settings-system';
      sheet.innerHTML = '<div id="settingsSystemHost" style="height: 100%; width: 100%;"></div>';
    }

    const host = document.getElementById('settingsSystemHost');
    let ui = null;
    if (host && NS.ui && NS.ui.createSettingsUi) {
      ui = NS.ui.createSettingsUi({
        container: host,
        store,
        registry,
        profiles,
        history,
        transfer,
        appearance,
        searchIndex,
        previewManager,
        profilesUi,
        historyUi,
        transferUi,
        diagnostics,
        shortcutsManager,
        panelHost,
        toast
      });
      ui.render();
    }

    // 10. Open / Close controls
    const TAB_TO_CATEGORY_MAP = {
      'general': 'general',
      'reading': 'reader',
      'reader': 'reader',
      'appearance': 'appearance',
      'page-turn': 'page-turn',
      'journal': 'journal',
      'handwriting': 'handwriting',
      'voice': 'voice',
      'ai': 'ai',
      'discovery': 'discovery',
      'finder': 'discovery',
      'zlib': 'discovery',
      'library': 'library',
      'storage': 'storage',
      'offline': 'storage',
      'cloud': 'cloud',
      'backup': 'transfer',
      'transfer': 'transfer',
      'shortcuts': 'shortcuts',
      'gestures': 'gestures',
      'notifications': 'notifications',
      'privacy': 'privacy',
      'performance': 'performance',
      'diagnostics': 'performance',
      'accessibility': 'accessibility',
      'account': 'account',
      'about': 'about'
    };

    function open(tabOrCategory) {
      if (!scrim) return;
      scrim.hidden = false;
      const targetCat = TAB_TO_CATEGORY_MAP[tabOrCategory] || tabOrCategory || 'general';
      if (ui) ui.selectCategory(targetCat);
      if (diagnostics && targetCat === 'performance') diagnostics.startLive();
    }

    function close() {
      if (!scrim) return;
      scrim.hidden = true;
      if (diagnostics) diagnostics.stopLive();
    }

    if (scrim) {
      scrim.addEventListener('mousedown', (e) => {
        if (e.target === scrim) close();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && scrim && !scrim.hidden) {
        e.stopPropagation();
        close();
      }
      // Cmd+F inside settings focuses search
      if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F') && scrim && !scrim.hidden) {
        const searchInput = document.querySelector('.set-search-input');
        if (searchInput) {
          e.preventDefault();
          searchInput.focus();
          searchInput.select();
        }
      }
    });

    // 11. Legacy compatibility
    const PREF_KEYS = {
      pageSound: 'flipbook.pageSound',
      zoomSensitivity: 'flipbook.zoomSensitivity',
      scrollSensitivity: 'flipbook.scrollSensitivity',
      paper: 'flipbook.paper',
      readingZoom: 'flipbook.readingZoom',
      defaultLayout: 'flipbook.layout',
      confirmDelete: 'flipbook.confirmDelete',
      scrapeEpub: 'flipbook.scrapeEpub'
    };

    const pref = {
      get(key, fallback) {
        const v = localStorage.getItem(key);
        return v === null ? fallback : v;
      },
      set(key, value) {
        localStorage.setItem(key, String(value));
      },
      getBool(key, fallback) {
        const v = localStorage.getItem(key);
        return v === null ? fallback : v === 'true';
      }
    };

    const apiInstance = {
      open,
      close,
      store,
      registry,
      profiles,
      history,
      transfer,
      appearance,
      ui,
      pref,
      PREF_KEYS
    };

    root.Settings = apiInstance;
    return apiInstance;
  }

  // Auto-initialize when DOM is ready or immediately if document is loaded
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initialize);
    } else {
      setTimeout(initialize, 0);
    }
  }

  NS.initialize = initialize;
})(typeof window !== 'undefined' ? window : globalThis);
