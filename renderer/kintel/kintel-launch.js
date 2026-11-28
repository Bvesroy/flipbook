/* ============================================================================
   Batch 1 — Knowledge Intelligence: additive navigation launcher.

   One button in the existing Knowledge nav group opens the self-contained
   overlay. This file does not register a new view in loadView(), does not add a
   keyboard shortcut, and does not intercept clicks outside the button, so the
   page-flip engine, PanelUI and Leon Vasari effects are untouched.
   ========================================================================== */
(function () {
  'use strict';

  function boot() {
    const button = document.getElementById('kintelNavBtn');
    if (!button) return;
    if (!window.Kintel || typeof window.Kintel.open !== 'function') {
      button.setAttribute('title', 'Knowledge Intelligence is unavailable in this build');
      button.setAttribute('aria-disabled', 'true');
      button.classList.add('is-unavailable');
      return;
    }
    button.addEventListener('click', () => {
      window.Kintel.open();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
