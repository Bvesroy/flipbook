/* ============================================================================
   Batch 5 — renderer bootstrap. Idempotent, fault-tolerant, no global writes
   except window.Batch5Boot. Never blocks the existing reader from booting.
   ========================================================================== */
(() => {
  'use strict';
  if (typeof window === 'undefined') return;

  const ORDER = [
    'workspace-tabs', 'split-view', 'drawing-studio', 'sticky-notes',
    'selection-toolbar', 'cross-links', 'ai-assistant', 'bookmarks',
    'handwriting', 'reading-trails'
  ];

  let started = false;
  const diagnostics = [];
  const instances = new Map();

  function log(message) {
    diagnostics.push(message);
    if (diagnostics.length <= 20 && typeof console !== 'undefined' && console.warn) {
      console.warn('[batch5]', message);
    }
  }

  const Boot = {
    diagnostics,
    start(ctx) {
      if (started) return { started: false, diagnostics };
      started = true;
      window.Batch5 = window.Batch5 || {};
      const safeCtx = Object.assign({ bridge: window.batch5 || null }, ctx || {});
      for (const name of ORDER) {
        const module = window.Batch5[name];
        if (!module || typeof module.init !== 'function') {
          log(`${name}: module not loaded`);
          continue;
        }
        try {
          const result = module.init(safeCtx);
          instances.set(name, module);
          if (result && typeof result.then === 'function') result.catch((err) => log(`${name}: ${err && err.message}`));
        } catch (err) {
          log(`${name}: ${err && err.message ? err.message : String(err)}`);
        }
      }
      return { started: true, diagnostics };
    },
    stop() {
      if (!started) return;
      for (const [name, module] of instances) {
        try { if (typeof module.destroy === 'function') module.destroy(); }
        catch (err) { log(`${name} destroy: ${err && err.message}`); }
      }
      instances.clear();
      started = false;
    }
  };

  window.Batch5Boot = Boot;
})();
