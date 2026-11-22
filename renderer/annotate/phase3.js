/**
 * renderer/annotate/phase3.js
 *
 * The Phase 3 controller: binds the layer registry, the layer panel and the
 * annotation overview to one engine, installs the configurable keymap once for
 * the window, and puts the panels' entry points on the CAP toolbar.
 *
 * It composes rather than rewrites. The engine keeps its own callbacks; this
 * controller wraps them so every selection, history or note change refreshes
 * the panels, then calls the original. That is why the toolbar and the panels
 * never disagree about what is selected or how deep the undo stack is.
 *
 * The CAP toolbar is created lazily by the annotation manager, so the buttons
 * are injected on the first refresh that can see it rather than at mount time.
 *
 * Browser-only: requires DOM.
 */
(() => {
  'use strict';

  const L = (typeof window !== 'undefined' && window.CAPLayers) || null;
  const PANEL = (typeof window !== 'undefined' && window.CAPLayerPanel) || null;
  const NAV = (typeof window !== 'undefined' && window.CAPNavigator) || null;

  /** Live controllers, one per pane. The keymap routes to the armed one. */
  const controllers = new Set();
  let keymap = null;
  let shortcutsInstalled = false;

  function activeController() {
    for (const controller of controllers) {
      try {
        if (controller.isActive()) return controller;
      } catch (_) {
        /* an engine torn down mid-keydown simply is not active */
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Keyboard actions
  // ---------------------------------------------------------------------------

  function runAction(controller, action) {
    if (!controller) return false;
    const engine = controller.engine;

    const toolFor = {
      tool_pen: 'pen',
      tool_arrow: 'arrow_straight',
      tool_shape: 'rectangle',
      tool_note: 'sticky',
      tool_text: 'text',
      tool_handwriting: 'handwriting',
      tool_eraser: 'eraser',
      tool_select: 'select'
    };
    if (action in toolFor) {
      if (typeof engine.setTool === 'function') engine.setTool(toolFor[action]);
      return true;
    }

    switch (action) {
      case 'cancel':
        if (engine.tool && engine.tool !== 'select') {
          engine.setTool('select');
          return true;
        }
        if (window.Annotations && window.Annotations.toggleCap) {
          window.Annotations.toggleCap();
          return true;
        }
        return false;

      case 'undo':
        return engine.undo();
      case 'redo':
      case 'redo_alternate':
        return engine.redo();

      case 'delete':
      case 'delete_forward':
        if (!engine.selectedIds || engine.selectedIds.size === 0) return false;
        engine.deleteSelected();
        return true;

      case 'duplicate':
        if (!engine.selectedIds || engine.selectedIds.size === 0) return false;
        engine.duplicateSelected();
        return true;

      case 'select_all':
        if (engine.tool !== 'select') return false;
        engine.selectAll();
        return true;

      case 'group': {
        const ids = Array.from(engine.selectedIds || []);
        if (ids.length < 2) return false;
        engine.setGroup(ids);
        return true;
      }

      case 'ungroup': {
        const ids = Array.from(engine.selectedIds || []);
        if (!ids.length) return false;
        return engine.ungroup(ids);
      }

      case 'bring_forward':
        return engine.bringForward ? engine.bringForward() : false;
      case 'send_backward':
        return engine.sendBackward ? engine.sendBackward() : false;
      case 'bring_front':
        return engine.bringToFront ? engine.bringToFront() : false;
      case 'send_back':
        return engine.sendToBack ? engine.sendToBack() : false;

      case 'toggle_lock':
        if (!engine.selectedIds || !engine.selectedIds.size) return false;
        engine.toggleLockSelected();
        return true;

      case 'toggle_annotations':
        if (typeof engine.toggleAnnotationsVisible !== 'function') return false;
        engine.toggleAnnotationsVisible();
        controller.refresh();
        return true;

      case 'toggle_layers':
        controller.toggleLayers();
        return true;

      case 'toggle_navigator':
        controller.toggleNavigator();
        return true;

      case 'next_annotation':
        return controller.next();

      case 'prev_annotation':
        return controller.prev();

      default:
        return false;
    }
  }

  /**
   * Install the configurable keymap once for the whole window. A key is only
   * consumed while a CAP controller reports itself armed, which is the same
   * condition the engine uses for pointer input.
   */
  function installShortcuts() {
    if (shortcutsInstalled || !window.CAPShortcuts) return;
    shortcutsInstalled = true;
    keymap = window.CAPShortcuts.create(window.localStorage);
    window.CAPShortcuts.install({
      keymap,
      isActive: () => activeController() !== null,
      run: (action) => runAction(activeController(), action)
    });

    // Give menus and the reader chrome a stable handle on the panels even if
    // the annotation manager does not expose one.
    if (window.Annotations) {
      if (typeof window.Annotations.toggleLayers !== 'function') {
        window.Annotations.toggleLayers = () => {
          const controller = activeController();
          if (!controller) return false;
          controller.toggleLayers();
          return true;
        };
      }
      if (typeof window.Annotations.toggleNavigator !== 'function') {
        window.Annotations.toggleNavigator = () => {
          const controller = activeController();
          if (!controller) return false;
          controller.toggleNavigator();
          return true;
        };
      }
      if (typeof window.Annotations.keymap === 'undefined') {
        Object.defineProperty(window.Annotations, 'keymap', { get: () => keymap, configurable: true });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Toolbar buttons (one set for the whole window)
  // ---------------------------------------------------------------------------

  let toolbarButtons = null;
  let toolbarObserver = null;

  function watchForToolbar() {
    if (toolbarObserver || typeof MutationObserver === 'undefined') return;
    toolbarObserver = new MutationObserver(() => {
      if (ensureToolbarButtons() && toolbarObserver) {
        toolbarObserver.disconnect();
        toolbarObserver = null;
      }
    });
    toolbarObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function makeToolbarButton(glyph, title, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cap-toolbar__panel-btn';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    const icon = document.createElement('span');
    icon.className = 'cap-toolbar__panel-glyph';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = glyph;
    const badge = document.createElement('span');
    badge.className = 'cap-toolbar__panel-badge';
    badge.hidden = true;
    btn.append(icon, badge);
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return { btn, badge };
  }

  function ensureToolbarButtons() {
    if (toolbarButtons) return toolbarButtons;
    if (typeof document === 'undefined') return null;
    const toolbar = document.getElementById('capToolbar');
    const headerActions = toolbar && toolbar.querySelector('.cap-toolbar__header-actions');
    if (!headerActions) {
      // The toolbar is built on first open; wait for it rather than dropping
      // the controls because mount ran before CAP was ever shown.
      watchForToolbar();
      return null;
    }

    const route = (method) => () => {
      const controller = activeController();
      if (controller) {
        controller[method]();
        return;
      }
      if (window.Annotations && typeof window.Annotations[method] === 'function') window.Annotations[method]();
    };

    const visibility = makeToolbarButton('👁', 'Hide annotations (⌘⇧H)', () => {
      const engine = window.Annotations && window.Annotations.engine;
      if (engine && typeof engine.toggleAnnotationsVisible === 'function') engine.toggleAnnotationsVisible();
      const controller = activeController();
      if (controller) controller.refresh();
    });
    const overview = makeToolbarButton('☰', 'Annotation overview (⌥⌘N)', route('toggleNavigator'));
    const layers = makeToolbarButton('▤', 'Layers (⌥⌘L)', route('toggleLayers'));
    const keys = makeToolbarButton('⌨', 'Keyboard shortcuts', () => {
      if (!window.CAPShortcuts || !keymap) return;
      window.CAPShortcuts.openEditor({ keymap });
    });

    headerActions.insertBefore(visibility.btn, headerActions.firstChild);
    headerActions.insertBefore(overview.btn, visibility.btn.nextSibling);
    headerActions.insertBefore(layers.btn, overview.btn.nextSibling);
    headerActions.insertBefore(keys.btn, layers.btn.nextSibling);

    toolbarButtons = { visibility, overview, layers, keys };
    return toolbarButtons;
  }

  function paintToolbarBadges(engine, registry) {
    if (!toolbarButtons) return;
    if (toolbarButtons.overview) {
      const total = (engine && engine.annotations ? engine.annotations.length : 0);
      toolbarButtons.overview.badge.textContent = total > 99 ? '99+' : String(total);
      toolbarButtons.overview.badge.hidden = total === 0;
    }
    if (toolbarButtons.layers && registry) {
      const hidden = registry.describe().filter((layer) => !layer.visible).length;
      toolbarButtons.layers.badge.textContent = hidden ? String(hidden) : '';
      toolbarButtons.layers.badge.hidden = hidden === 0;
      toolbarButtons.layers.btn.classList.toggle('is-muted', hidden > 0);
    }
    if (toolbarButtons.visibility) {
      const visible = !engine || engine.annotationsVisible !== false;
      toolbarButtons.visibility.btn.classList.toggle('is-off', !visible);
      toolbarButtons.visibility.btn.title = visible ? 'Hide annotations (⌘⇧H)' : 'Show annotations (⌘⇧H)';
    }
  }

  // ---------------------------------------------------------------------------
  // Controller
  // ---------------------------------------------------------------------------

  /**
   * @param {object} engine AnnotationEngine
   * @param {object} options
   * @param {number} [options.paneIndex]
   * @param {HTMLElement} [options.host]
   * @param {() => boolean} [options.isActive]
   * @param {(page:number, annotation?:object) => void} [options.onJump]
   * @param {() => {page:number, y:number}} [options.anchor]
   * @param {() => void} [options.onLayerChange]
   */
  function mount(engine, options = {}) {
    if (!engine) return null;
    const host = options.host || document.getElementById('reader') || document.body;
    const isActive = options.isActive || (() => Boolean(engine.active));

    const registry = L ? L.bindEngine(engine) : null;

    const layerPanel = PANEL
      ? new PANEL.LayerPanel({
          engine,
          host,
          getSelection: () => engine.getSelectedObjects(),
          onToast: (message) => {
            if (window.FB && window.FB.toast) window.FB.toast(message);
          }
        })
      : null;

    const navigator = NAV
      ? new NAV.Navigator({
          engine,
          host,
          onJump: (page, annotation) => {
            if (options.onJump) options.onJump(page, annotation);
          },
          currentAnchor: options.anchor || null
        })
      : null;

    function refresh() {
      ensureToolbarButtons();
      if (layerPanel && layerPanel.isOpen) layerPanel.refresh();
      if (navigator && navigator.isOpen) navigator.refresh();
      paintToolbarBadges(engine, registry);
      if (options.onLayerChange) options.onLayerChange();
    }

    // Wrap the callbacks the engine already owns; never replace them.
    const originalSelection = engine.onSelectionChange;
    engine.onSelectionChange = (selected) => {
      if (typeof originalSelection === 'function') originalSelection(selected);
      refresh();
    };
    const originalHistory = engine.onHistoryChange;
    engine.onHistoryChange = (state) => {
      if (typeof originalHistory === 'function') originalHistory(state);
      refresh();
    };
    const originalNotes = engine.onNotesChanged;
    engine.onNotesChanged = (payload) => {
      if (typeof originalNotes === 'function') originalNotes(payload);
      refresh();
    };

    function toggleLayers() {
      if (!layerPanel) return;
      if (navigator && navigator.isOpen) navigator.close();
      layerPanel.toggle();
      if (layerPanel.isOpen) layerPanel.refresh();
    }

    function toggleNavigator() {
      if (!navigator) return;
      if (layerPanel && layerPanel.isOpen) layerPanel.close();
      navigator.toggle();
      if (navigator.isOpen) navigator.refresh();
    }

    function next() {
      if (!navigator) return false;
      navigator.refresh();
      return navigator.step(1);
    }

    function prev() {
      if (!navigator) return false;
      navigator.refresh();
      return navigator.step(-1);
    }

    function closeAll() {
      if (layerPanel) layerPanel.close();
      if (navigator) navigator.close();
    }

    function destroy() {
      closeAll();
      if (layerPanel) layerPanel.destroy();
      if (navigator) navigator.destroy();
      controllers.delete(controller);
      const buttons = toolbarButtons;
      if (buttons) {
        for (const entry of [buttons.visibility, buttons.overview, buttons.layers, buttons.keys]) {
          if (entry && entry.btn.parentElement) entry.btn.parentElement.removeChild(entry.btn);
        }
        toolbarButtons = null;
      }
      if (toolbarObserver) {
        toolbarObserver.disconnect();
        toolbarObserver = null;
      }
      engine.onSelectionChange = originalSelection;
      engine.onHistoryChange = originalHistory;
      engine.onNotesChanged = originalNotes;
    }

    const controller = {
      engine,
      paneIndex: options.paneIndex != null ? options.paneIndex : 0,
      registry,
      layerPanel,
      navigator,
      refresh,
      toggleLayers,
      toggleNavigator,
      next,
      prev,
      closeAll,
      destroy,
      isActive
    };

    controllers.add(controller);
    installShortcuts();

    // Paint the initial badge counts without opening anything.
    refresh();
    return controller;
  }

  const api = { mount, runAction, activeController };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPPhase3 = api;
})();
