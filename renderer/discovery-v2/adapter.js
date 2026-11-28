/* ============================================================================
   Additive renderer adapter for the Unified Discovery Engine.

   Loaded by renderer/index.html immediately after fde-bundle.js. It creates a
   host container INSIDE the existing Discovery surface and mounts FDE there.
   It never removes, hides, replaces or rebinds any existing view, and exposes
   a small window.UnifiedDiscovery API for the app shell to activate.
   ========================================================================== */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : null;
  if (!root || !root.FDE || typeof root.FDE.mount !== 'function') return;

  var mounted = null;
  var host = null;

  function settingsBridge() {
    var s = root.flipbook && root.flipbook.settings;
    if (!s) return null;
    return {
      get: function (key) {
        return Promise.resolve(s.get ? s.get(key) : null).then(function (r) {
          return r && Object.prototype.hasOwnProperty.call(r, 'value') ? r.value : r;
        });
      },
      set: function (key, value) {
        return s.set ? s.set(key, value) : Promise.resolve({ ok: false });
      },
      getMany: function (keys) { return Promise.resolve(s.getMany ? s.getMany(keys) : {}); },
      setMany: function (values) { return Promise.resolve(s.setMany ? s.setMany(values) : { ok: false }); }
    };
  }

  function bridges() {
    return {
      ipc: root.flipbook && root.flipbook.unifiedDiscovery,
      store: root.Store || null,
      settings: settingsBridge(),
      telemetry: {
        track: function (event, fields) {
          if (root.flipbook && root.flipbook.unifiedDiscovery && root.flipbook.unifiedDiscovery.telemetry) {
            return root.flipbook.unifiedDiscovery.telemetry(event, fields);
          }
        }
      }
    };
  }

  function ensureHost() {
    if (host && host.isConnected !== false) return host;
    var parent = root.document && (root.document.getElementById('content') || root.document.body);
    if (!parent) return null;
    host = root.document.createElement('section');
    host.id = 'unified-discovery-root';
    host.setAttribute('data-fde', 'unified');
    host.hidden = true;
    parent.appendChild(host);
    return host;
  }

  /** Mount graph/hybrid/switcher on top of the standard view. Done after
      FDE.mount because the view factories need the live state/actions. */
  function attachAdvancedViews(h) {
    if (!mounted || mounted.__advancedAttached) return;
    mounted.__advancedAttached = true;
    try {
      if (typeof root.FDE.createGraphView !== 'function'
          || typeof root.FDE.createHybridView !== 'function') return;
      var settings = settingsBridge();
      var current = mounted.state || {};
      var graphView = root.FDE.createGraphView({
        state: { graph: current.graph || null, graphConfig: {} },
        actions: mounted.actions,
        config: { settingsBridge: settings }
      });
      var hybridView = root.FDE.createHybridView({
        state: { results: current.results || [], graph: current.graph || null },
        actions: mounted.actions,
        config: { settingsBridge: settings },
        standardView: mounted.views && mounted.views.standard,
        graphView: graphView
      });
      mounted.attachViews([graphView, hybridView]);
      if (typeof root.FDE.createViewSwitcher === 'function') {
        // The hybrid view adopts the standard view's element as its results
        // pane. Passing both elements to the switcher would hide the parent
        // while showing the child, leaving an empty screen, so visibility is
        // owned here instead and the switcher only reports the chosen mode.
        function showMode(mode) {
          if (graphView && graphView.el && graphView.el.style) {
            graphView.el.style.display = mode === 'graph' ? '' : 'none';
          }
          if (hybridView && hybridView.el && hybridView.el.style) {
            hybridView.el.style.display = mode === 'graph' ? 'none' : '';
          }
        }
        var switcher = root.FDE.createViewSwitcher({
          settingsBridge: settings,
          settingsKey: 'discovery.v2.view',
          onChange: showMode,
          actions: mounted.actions
        });
        showMode(switcher.getActive());
        if (h && h.insertBefore && h.firstChild) h.insertBefore(switcher.el, h.firstChild);
        else if (h && h.appendChild) h.appendChild(switcher.el);
        mounted.__viewSwitcher = switcher;
      }
    } catch (_) { /* advanced views are additive; the standard view survives */ }
  }

  function activate() {
    var h = ensureHost();
    if (!h) return null;
    if (!mounted) mounted = root.FDE.mount(h, bridges());
    attachAdvancedViews(h);
    h.hidden = false;
    return mounted;
  }

  function deactivate() {
    if (host) host.hidden = true;
  }

  root.UnifiedDiscovery = {
    activate: activate,
    deactivate: deactivate,
    isMounted: function () { return Boolean(mounted); },
    instance: function () { return mounted; },
    bridge: bridges
  };

  // Progressive engine events -> mounted UI. Only subscribes; never replaces.
  try {
    var ipc = root.flipbook && root.flipbook.unifiedDiscovery;
    if (ipc && typeof ipc.subscribe === 'function') {
      ipc.subscribe(function (event) {
        if (mounted && typeof mounted.ingest === 'function') mounted.ingest(event);
      });
    }
  } catch (_) { /* bridge subscription is best-effort */ }
})();
