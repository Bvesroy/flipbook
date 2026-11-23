/* ============================================================================
   Flipbook Settings — Application Runtime Integration.

   Connects the settings store to the live Flipbook application:
   - Mirrors reader & layout values to legacy localStorage keys
   - Notifies viewer.js and document panes of paper, zoom, sound and page-turns
   - Binds speech synthesis for voice reading
   - Provides global window.Settings API for app.js and native menus
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.appIntegration = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function attachIntegration({ store, appearance, registry } = {}) {
    if (!store) return;

    // 1. Synchronize to legacy localStorage keys for existing viewer/library readers
    const MIRROR_TO_LOCALSTORAGE = {
      'reader.paper': 'flipbook.paper',
      'reader.pageSound': 'flipbook.pageSound',
      'reader.defaultZoom': 'flipbook.readingZoom',
      'reader.zoomSensitivity': 'flipbook.zoomSensitivity',
      'reader.scrollSensitivity': 'flipbook.scrollSensitivity',
      'general.defaultLayout': 'flipbook.layout',
      'general.defaultSort': 'flipbook.sort',
      'general.sortOrder': 'flipbook.sortOrder',
      'general.confirmDelete': 'flipbook.confirmDelete',
      'general.scrapeEpub': 'flipbook.scrapeEpub'
    };

    function syncToLocalStorage(id, value) {
      const legacyKey = MIRROR_TO_LOCALSTORAGE[id];
      if (!legacyKey) return;
      try {
        localStorage.setItem(legacyKey, String(value));
      } catch (_) {}
    }

    // Initialize all existing mirror keys
    for (const [settingId, legacyKey] of Object.entries(MIRROR_TO_LOCALSTORAGE)) {
      const val = store.get(settingId);
      if (val != null) syncToLocalStorage(settingId, val);
    }

    // React to store changes
    store.onChange((change) => {
      syncToLocalStorage(change.id, change.newValue);

      // Paper change -> update any active reader paper attribute
      if (change.id === 'reader.paper') {
        const paper = String(change.newValue);
        document.querySelectorAll('.book-viewer, .document-pane, .wspage__paper').forEach(el => {
          el.dataset.paper = paper;
        });
      }

      // Voice synthesis settings
      if (change.id.startsWith('voice.')) {
        if (typeof window !== 'undefined' && window.speechSynthesis) {
          // Keep speech settings ready
        }
      }
    });

    // 2. Text-to-speech engine helper
    function speakText(text) {
      if (typeof window === 'undefined' || !window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      if (!text || !text.trim()) return;

      const utterance = new SpeechSynthesisUtterance(text.trim());
      utterance.rate = Number(store.get('voice.rate') || 1);
      utterance.pitch = Number(store.get('voice.pitch') || 1);

      const voiceName = store.get('voice.voice');
      if (voiceName) {
        const voices = window.speechSynthesis.getVoices();
        const found = voices.find(v => v.name === voiceName);
        if (found) utterance.voice = found;
      }

      window.speechSynthesis.speak(utterance);
    }

    function stopSpeaking() {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    }

    // 3. Page-Turn options adapter
    function getPageFlipOptions(baseW, baseH, initialZeroIdx) {
      const duration = Number(store.get('pageTurn.duration') || 400);
      const drawShadow = Boolean(store.get('pageTurn.shadow') !== false);
      const shadowOpacity = Number(store.get('pageTurn.shadowOpacity') != null ? store.get('pageTurn.shadowOpacity') : 0.7);
      const swipeDistance = Number(store.get('pageTurn.swipeDistance') || 20);
      const swipeEnabled = Boolean(store.get('pageTurn.swipeEnabled') !== false);
      const clickToTurn = Boolean(store.get('pageTurn.clickToTurn') !== false);
      const coverAnimation = Boolean(store.get('pageTurn.coverAnimation'));
      const mobileScrollSupport = Boolean(store.get('pageTurn.mobileScrollSupport') !== false);

      return {
        width: Math.max(200, baseW),
        height: Math.max(200, baseH),
        size: 'stretch',
        drawShadow,
        flippingTime: duration,
        startPage: initialZeroIdx,
        showCover: coverAnimation,
        swipeDistance: swipeEnabled ? swipeDistance : 999999,
        clickEvent: clickToTurn,
        disableFlipByClick: !clickToTurn,
        mobileScrollSupport,
        usePortrait: false,
        maxShadowOpacity: shadowOpacity,
        minFlipWidth: 40
      };
    }

    // Expose helpers globally on FlipbookSettings
    const targetRoot = typeof window !== 'undefined' ? window : globalThis;
    targetRoot.FlipbookSettings = targetRoot.FlipbookSettings || {};
    targetRoot.FlipbookSettings.getPageFlipOptions = getPageFlipOptions;
    targetRoot.FlipbookSettings.speakText = speakText;
    targetRoot.FlipbookSettings.stopSpeaking = stopSpeaking;

    return {
      getPageFlipOptions,
      speakText,
      stopSpeaking
    };
  }

  return {
    attachIntegration
  };
});
