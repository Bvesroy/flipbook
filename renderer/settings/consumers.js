/* ============================================================================
   Settings consumers: the bridge from a stored value to real behaviour.

   Every descriptor names an `apply` action. This module is the only place those
   actions are interpreted, which is what keeps the promise "no fake controls"
   checkable: if a setting changes and nothing here reacts, it is a bug in one
   file rather than a mystery across twenty.

   The rule about the page turn is worth stating plainly. The engine is
   `page-flip 2.0.7` inside `renderer/tabs/document-pane.js`, and its settings are
   read at construction. Nothing here mutates the engine's internals; the three
   settings that are exposed act through the reader's existing public methods
   (`setFlipSpeed`, `setViewMode`) and its existing rebuild, so the restored
   behaviour is preserved by construction. A turn with default settings is the
   original turn — the consumers only ever pass a *different* value when the user
   has asked for one.

   Keyboard shortcuts are dispatched here too, because a shortcut is behaviour:
   the table below is the command list the app really runs, and a custom binding
   is only accepted if it does not collide with another command.
   ========================================================================== */

(() => {
  const root = document.documentElement;

  /** Commands the shortcut layer knows how to run, with their default keys. */
  const SHORTCUTS = [
    { id: 'app.settings', label: 'Open settings', keys: 'CmdOrCtrl+,', group: 'Application', run: () => window.SettingsApp && window.SettingsApp.open() },
    { id: 'app.searchSettings', label: 'Search settings', keys: 'CmdOrCtrl+F', group: 'Application', run: () => window.SettingsApp && window.SettingsApp.search() },
    { id: 'app.library', label: 'Go to the library', keys: 'CmdOrCtrl+1', group: 'Application', run: () => click('navLibrary') },
    { id: 'app.shelf', label: 'Go to the shelf', keys: 'CmdOrCtrl+2', group: 'Application', run: () => click('navShelf') },
    { id: 'reader.open', label: 'Open the selected book', keys: 'Enter', group: 'Reader', when: () => !!window.Library && document.activeElement && document.activeElement.closest('.book') },
    { id: 'reader.next', label: 'Next page', keys: 'ArrowRight', group: 'Reader', run: () => key('ArrowRight') },
    { id: 'reader.previous', label: 'Previous page', keys: 'ArrowLeft', group: 'Reader', run: () => key('ArrowLeft') },
    { id: 'reader.single', label: 'Single page', keys: 'CmdOrCtrl+Shift+1', group: 'Reader', run: () => readerMode('single') },
    { id: 'reader.spread', label: 'Two-page spread', keys: 'CmdOrCtrl+Shift+2', group: 'Reader', run: () => readerMode('book') },
    { id: 'reader.scroll', label: 'Continuous scroll', keys: 'CmdOrCtrl+Shift+3', group: 'Reader', run: () => readerMode('scroll') },
    { id: 'reader.grid', label: 'Page grid', keys: 'CmdOrCtrl+Shift+4', group: 'Reader', run: () => readerMode('grid') },
    { id: 'reader.zoomIn', label: 'Zoom in', keys: 'CmdOrCtrl+=', group: 'Reader', run: () => zoomDelta(10) },
    { id: 'reader.zoomOut', label: 'Zoom out', keys: 'CmdOrCtrl+-', group: 'Reader', run: () => zoomDelta(-10) },
    { id: 'reader.paper', label: 'Toggle paper tone', keys: 'CmdOrCtrl+Shift+P', group: 'Reader', run: () => key('t') },
    { id: 'journal.save', label: 'Save the journal entry now', keys: 'CmdOrCtrl+S', group: 'Journal', when: () => !!(window.Reader && window.Reader.activePaneInfo && (window.Reader.activePaneInfo() || {}).journal), run: () => window.JournalDoc && window.JournalDoc.save && window.JournalDoc.save() }
  ];

  const byId = new Map(SHORTCUTS.map((entry) => [entry.id, entry]));

  function click(id) {
    const el = document.getElementById(id);
    if (el) el.click();
  }

  function key(name) {
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  }

  function zoomDelta(delta) {
    if (window.Reader && window.Reader.activePaneInfo && window.Reader.activePaneInfo()) {
      // The reader exposes zoom through its own controls; drive the same path a
      // person does so the toolbar and the pane cannot disagree.
      const button = document.querySelector(delta > 0 ? '#zoomIn' : '#zoomOut');
      if (button) button.click();
      else key(delta > 0 ? '=' : '-');
    }
  }

  function readerMode(mode) {
    if (window.Reader && window.Reader.setViewMode) void window.Reader.setViewMode(mode);
  }

  function get(id, fallback) {
    const core = window.SettingsCore;
    if (!core) return fallback;
    const value = core.get(id);
    return value === undefined ? fallback : value;
  }

  /** Normalise a binding so two spellings of the same chord compare equal. */
  function normalise(keys) {
    return String(keys || '')
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.toLowerCase().replace('cmdorctrl', 'mod').replace('command', 'mod').replace('cmd', 'mod').replace('ctrl', 'mod'))
      .sort()
      .join('+');
  }

  function bindingFor(id) {
    const custom = get('shortcuts.custom.enabled', true) ? get('shortcuts.custom.bindings', {}) : {};
    const entry = byId.get(id);
    return (custom && custom[id]) || (entry && entry.keys) || '';
  }

  /** Every command with its effective binding and any collision. */
  function shortcuts() {
    const rows = SHORTCUTS.map((entry) => ({ ...entry, keys: bindingFor(entry.id) }));
    const seen = new Map();
    for (const row of rows) {
      const norm = normalise(row.keys);
      if (!norm) continue;
      if (!seen.has(norm)) seen.set(norm, []);
      seen.get(norm).push(row.id);
    }
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      group: row.group,
      keys: row.keys,
      effective: normalise(row.keys),
      conflicts: (seen.get(normalise(row.keys)) || []).filter((id) => id !== row.id)
    }));
  }

  /** Try to bind keys to a command. Refuses, with a reason, on a collision. */
  function rebind(id, keys) {
    const core = window.SettingsCore;
    if (!core) return { ok: false, message: 'Settings are unavailable.' };
    const norm = normalise(keys);
    if (!norm) return { ok: false, message: 'That is not a key combination.' };
    const clash = shortcuts().find((row) => row.id !== id && row.effective === norm);
    if (clash && get('shortcuts.conflict.policy', 'refuse') === 'refuse') {
      return { ok: false, message: `${keys} is already used by “${clash.label}”. Nothing was changed.` };
    }
    const custom = { ...(get('shortcuts.custom.bindings', {}) || {}) };
    const defaults = byId.get(id) ? byId.get(id).keys : '';
    if (normalise(defaults) === norm) delete custom[id];
    else custom[id] = keys;
    if (clash) {
      // Swap: the other command receives the binding this one just left.
      const previous = bindingFor(id);
      if (previous) custom[clash.id] = previous;
    }
    const result = core.set('shortcuts.custom.bindings', custom);
    if (result && result.then) {
      return result.then((response) => response && response.ok === false
        ? { ok: false, message: response.message }
        : { ok: true, rows: shortcuts() });
    }
    return { ok: true, rows: shortcuts() };
  }

  function resetShortcuts() {
    const core = window.SettingsCore;
    if (!core) return Promise.resolve({ ok: false });
    return Promise.resolve(core.set('shortcuts.custom.bindings', {}))
      .then(() => ({ ok: true, rows: shortcuts() }));
  }

  // -------------------------------------------------------------- the dispatch

  function eventKeys(event) {
    const parts = [];
    if (event.metaKey || event.ctrlKey) parts.push('mod');
    if (event.altKey) parts.push('alt');
    if (event.shiftKey) parts.push('shift');
    const key = String(event.key || '').toLowerCase();
    const map = { ' ': 'space', '+': '=', arrowleft: 'arrowleft', arrowright: 'arrowright', arrowup: 'arrowup', arrowdown: 'arrowdown', escape: 'escape', enter: 'enter' };
    parts.push(map[key] || key);
    return parts.sort().join('+');
  }

  function inTextField(target) {
    if (!target || !target.closest) return false;
    return !!target.closest('input, textarea, [contenteditable="true"], select');
  }

  function onKeyDown(event) {
    if (!get('shortcuts.custom.enabled', true)) return;
    const pressed = eventKeys(event);
    const rows = shortcuts();
    const match = rows.find((row) => row.effective === pressed);
    if (!match) return;
    const entry = byId.get(match.id);
    if (!entry) return;
    if (inTextField(event.target) && !/^mod\+/.test(pressed)) return;
    if (entry.id === 'app.searchSettings' && document.getElementById('settingsWindow') && !document.getElementById('settingsWindow').hidden) return;
    if (typeof entry.when === 'function' && !entry.when()) return;
    if (!entry.run) return;
    // A shortcut never fires while the settings window has focus unless it is a
    // settings shortcut: arrow keys belong to the settings list.
    const settingsOpen = document.getElementById('settingsWindow') && !document.getElementById('settingsWindow').hidden;
    if (settingsOpen && !/^mod\+/.test(pressed)) return;
    event.preventDefault();
    try {
      entry.run();
    } catch (err) {
      console.error('[settings] shortcut failed', entry.id, err);
    }
  }

  // --------------------------------------------------------------- appearance

  function applyAppearance() {
    if (window.Appearance) window.Appearance.apply({});
  }

  /** Reader: push the values the reader already knows how to receive. */
  function applyReader(id) {
    const reader = window.Reader;
    if (!reader) return;
    // "Animate page turns" is the engine's own speed control: the reader has no
    // separate switch, and instant is how page-flip already jumps a page.
    const speed = get('reader.pageTurn.enabled', true) ? get('reader.pageTurn.speed', 'normal') : 'instant';
    if (reader.setFlipSpeed) reader.setFlipSpeed(speed);
    if (reader.setPaper) reader.setPaper(get('reader.paper.default', 'light'));
    if (reader.setSound) reader.setSound(get('reader.pageTurn.sound', true));
    if (reader.setZoom) reader.setZoom(get('reader.defaultZoom', 100));
    if (reader.setZoomSensitivity) reader.setZoomSensitivity(zoomLevel(get('gestures.zoom.sensitivity', get('reader.zoomSensitivity', 50))));
    if (reader.setScrollSensitivity) reader.setScrollSensitivity(zoomLevel(get('gestures.scroll.sensitivity', get('reader.scrollSensitivity', 50))));
    // The view mode is a per-tab presentation, so the global default is only
    // pushed when that is the value being changed (or at boot, where there is no
    // pane to disturb).
    if (reader.setViewMode && (!id || id === 'reader.viewMode')) reader.setViewMode(get('reader.viewMode', 'book'));

    // The text layer is a real element on every page; hiding it is how a reader
    // stops text being selectable without taking the words away.
    root.dataset.textLayer = get('reader.render.textLayer', true) ? 'on' : 'off';
  }

  /** 1–100 → the reader's three-step vocabulary, so both stay in step. */
  function zoomLevel(value) {
    const n = Number(value) || 50;
    if (n < 34) return 'slow';
    if (n > 66) return 'fast';
    return 'normal';
  }

  function applyLibrary() {
    // Layout and sort live on the store, which is what the library and the shelf
    // render from; this is the same call the toolbar makes.
    const store = window.Store;
    if (!store) return;
    if (store.setLayout) store.setLayout(get('library.defaultLayout', 'grid'));
    if (store.setSort) store.setSort(get('library.sort', 'recent'));
    if (store.setSortOrder) store.setSortOrder(get('library.sortOrder', 'desc'));
  }

  function applyGestures() {
    if (window.Reader && window.Reader.setZoomSensitivity) window.Reader.setZoomSensitivity(zoomLevel(get('gestures.zoom.sensitivity', 50)));
    if (window.Reader && window.Reader.setScrollSensitivity) window.Reader.setScrollSensitivity(zoomLevel(get('gestures.scroll.sensitivity', 50)));
  }

  function applyAccessibility() {
    if (window.Appearance) window.Appearance.apply({});
  }

  function applyGeneral() {
    const showSwitcher = get('general.showWindowSwitcher', true);
    if (document.body) {
      document.body.classList.toggle('hide-window-switcher', !showSwitcher);
    }
  }

  const ACTIONS = {
    'apply-appearance': applyAppearance,
    'apply-accessibility': applyAccessibility,
    'reload-view': applyAppearance,
    'reload-reader': applyReader,
    'apply-library': () => { applyLibrary(); applyAppearance(); },
    // These are enforced where the work actually happens: the delete
    // confirmation is decided in the main process before the dialog opens, the
    // history filter is applied by the service on write, and the About panel
    // reads the changelog depth when it renders. Nothing is left for the window
    // to re-apply, and the rows still persist.
    'apply-general': applyGeneral,
    'apply-privacy': () => {},
    'apply-diagnostics': applyDiagnostics,
    'apply-about': () => {},
    'apply-shortcuts': () => {},
    'apply-gestures': () => { applyGestures(); applyReader(); },
    'rebuild-flip': applyReader
  };

  /**
   * A sampling change applies to the timer that is already running, so the
   * diagnostics panel starts measuring at the new interval instead of at the
   * next launch.
   */
  function applyDiagnostics(id) {
    if (id !== 'diagnostics.sampling.intervalSec') return;
    const dashboard = window.FlipbookSettings
      && window.FlipbookSettings.diagnostics
      && window.FlipbookSettings.diagnostics.instance;
    if (dashboard && typeof dashboard.restart === 'function') dashboard.restart();
  }

  /** One setting changed: run the action its descriptor names. */
  function apply(id, value) {
    const descriptor = window.SettingsCore && window.SettingsCore.descriptor ? window.SettingsCore.descriptor(id) : null;
    const action = (descriptor && descriptor.apply) || 'reload-view';
    const runner = ACTIONS[action];
    if (!runner) return false;
    runner(id, value);
    return true;
  }

  /** Everything at once, at boot and after a reset or profile switch. */
  function applyAll() {
    applyGeneral();
    applyAppearance();
    applyReader();
    applyLibrary();
    applyGestures();
    applyAccessibility();
  }

  function start() {
    document.addEventListener('keydown', onKeyDown, true);
    const core = window.SettingsCore;
    if (!core || !core.on) return;
    // Every accepted change is applied here. This is the subscription that makes
    // the page real: without it a switch would persist a value and change nothing
    // until the next launch.
    core.on('', (changes) => {
      for (const change of changes || []) {
        if (!change || !change.id) continue;
        apply(change.id, change.value);
      }
    });
  }

  window.SettingsConsumers = { apply, applyAll, start, shortcuts, rebind, resetShortcuts, normalise, SHORTCUTS, zoomLevel };
})();
