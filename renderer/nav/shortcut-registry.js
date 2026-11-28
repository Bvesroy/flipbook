/* ============================================================================
   nav/shortcut-registry.js — Global keyboard shortcut registry.

   Maintains a map of shortcut strings → handlers.  Other agents (and
   settings) can register, unregister, and query shortcuts without touching
   app.js.  Persists user customizations to localStorage.

   Shortcut string format:  "Meta+K"  "Meta+Shift+P"  "Alt+1"
   Meta = Cmd on Mac.  Keys are normalised to lowercase.
   ============================================================================ */
(() => {
  'use strict';

  const STORAGE_KEY = 'flipbook.nav.shortcuts';

  /* ------------------------------------------------------------------
     Built-in defaults  (id → shortcut string)
     ------------------------------------------------------------------ */
  const BUILTIN_DEFAULTS = {
    'nav.commandPalette':        'Meta+K',
    'nav.search':                'Meta+K',
    'nav.universalSearch':       'Meta+Shift+F',
    'nav.sectionSwitcher':       'Meta+Shift+S',
    'nav.back':                  'Meta+[',
    'nav.forward':               'Meta+]',
    'nav.sidebar':               'Meta+Control+S',
    'nav.go.home':               'Meta+1',
    'nav.go.reader':             'Meta+2',
    'nav.go.journal':            'Meta+3',
    'nav.go.discovery':          'Meta+4',
    'nav.go.research':           'Meta+5',
    'nav.go.graph':              'Meta+6',
    'nav.go.settings':           'Meta+,',
    // These are pre-existing shortcuts in app.js — we re-register them here
    // so the settings panel can describe them, but we do NOT re-bind the
    // handler (app.js still owns them).
    'lib.search':                'Meta+F',
    'lib.import':                'Meta+O',
    'lib.importFolder':          'Meta+Shift+O',
    'lib.newCollection':         'Meta+N',
    'lib.addFolder':             'Meta+Shift+D',
    'lib.modeSwitch':            'Meta+Shift+J'
  };

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */
  /* id → { id, shortcut, label, group, handler, builtin } */
  const registry = new Map();
  const changeListeners = new Set();

  /* User overrides: id → shortcut string */
  let userMap = {};

  function _loadUserMap() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      userMap = raw ? JSON.parse(raw) : {};
    } catch (_) {
      userMap = {};
    }
  }

  function _saveUserMap() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(userMap));
    } catch (_) {}
  }

  function _notifyChange() {
    for (const fn of changeListeners) {
      try { fn([...registry.values()]); } catch (_) {}
    }
  }

  /* ------------------------------------------------------------------
     Parse / serialise shortcut strings
     ------------------------------------------------------------------ */

  /**
   * Parse a shortcut string into a canonical descriptor.
   * "Meta+Shift+K" → { meta:true, shift:true, alt:false, ctrl:false, key:'k' }
   */
  function parse(shortcut) {
    if (!shortcut || typeof shortcut !== 'string') return null;
    const parts = shortcut.split('+');
    const desc = { meta: false, shift: false, alt: false, ctrl: false, key: '' };
    for (const p of parts) {
      const lp = p.toLowerCase();
      if (lp === 'meta' || lp === 'cmd' || lp === 'command') desc.meta = true;
      else if (lp === 'shift') desc.shift = true;
      else if (lp === 'alt' || lp === 'option') desc.alt = true;
      else if (lp === 'ctrl' || lp === 'control') desc.ctrl = true;
      else desc.key = p.toLowerCase();
    }
    return desc.key ? desc : null;
  }

  /** Convert a descriptor back to a canonical string. */
  function stringify(desc) {
    if (!desc) return '';
    const parts = [];
    if (desc.meta) parts.push('Meta');
    if (desc.ctrl) parts.push('Control');
    if (desc.alt) parts.push('Alt');
    if (desc.shift) parts.push('Shift');
    if (desc.key) parts.push(desc.key.toUpperCase());
    return parts.join('+');
  }

  /** True if a KeyboardEvent matches a shortcut descriptor. */
  function matches(event, desc) {
    if (!desc) return false;
    return (
      event.metaKey === desc.meta &&
      event.shiftKey === desc.shift &&
      event.altKey === desc.alt &&
      event.ctrlKey === desc.ctrl &&
      (event.key.toLowerCase() === desc.key || event.code.toLowerCase() === desc.key)
    );
  }

  /* ------------------------------------------------------------------
     Registration
     ------------------------------------------------------------------ */

  /**
   * Register a shortcut.
   *
   * @param {string} id        Unique action id (e.g. 'nav.commandPalette')
   * @param {Object} opts
   * @param {string} opts.label   Human-readable name
   * @param {string} opts.group   Group label (e.g. 'Navigation')
   * @param {string} opts.shortcut Default shortcut string
   * @param {Function} [opts.handler]  Called when the shortcut fires
   * @param {boolean} [opts.builtin]   True for built-ins; false = user-added
   */
  function register(id, opts = {}) {
    if (!id) throw new Error('ShortcutRegistry.register: id required');
    const previous = registry.get(id);
    // The default is whatever the owning module registered (or the built-in
    // table), not necessarily BUILTIN_DEFAULTS.  A later register() without a
    // shortcut must not silently change it — that would make reset() collide
    // with another built-in (e.g. nav.search's Meta+K).
    const defaultShortcut = opts.shortcut ||
      (previous && previous.defaultShortcut) ||
      BUILTIN_DEFAULTS[id] || '';
    const userShortcut = userMap[id];
    const shortcut = userShortcut || defaultShortcut;
    registry.set(id, {
      id,
      label: opts.label || id,
      group: opts.group || 'General',
      shortcut,
      defaultShortcut,
      desc: parse(shortcut),
      handler: opts.handler || null,
      builtin: Boolean(opts.builtin !== false)
    });
    _notifyChange();
  }

  /** Update the shortcut string for an id (user customisation). */
  function setShortcut(id, shortcut) {
    const entry = registry.get(id);
    if (!entry) return false;
    userMap[id] = shortcut;
    _saveUserMap();
    entry.shortcut = shortcut;
    entry.desc = parse(shortcut);
    _notifyChange();
    return true;
  }

  /** Reset a shortcut to its default. */
  function resetShortcut(id) {
    const entry = registry.get(id);
    if (!entry) return false;
    delete userMap[id];
    _saveUserMap();
    const def = entry.defaultShortcut || BUILTIN_DEFAULTS[id] || '';
    entry.shortcut = def;
    entry.desc = parse(def);
    _notifyChange();
    return true;
  }

  /** Reset all shortcuts to defaults. */
  function resetAll() {
    userMap = {};
    _saveUserMap();
    for (const entry of registry.values()) {
      const def = entry.defaultShortcut || BUILTIN_DEFAULTS[entry.id] || '';
      entry.shortcut = def;
      entry.desc = parse(def);
    }
    _notifyChange();
  }

  /** All registered shortcuts. */
  function list() {
    return [...registry.values()];
  }

  /** Find the entry for a KeyboardEvent. */
  function find(event) {
    for (const entry of registry.values()) {
      if (entry.desc && matches(event, entry.desc)) return entry;
    }
    return null;
  }

  /* ------------------------------------------------------------------
     Global keyboard handler  (attached once; delegates to handlers)
     ------------------------------------------------------------------ */
  function _isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
  }

  function _onKeyDown(event) {
    const entry = find(event);
    if (!entry || !entry.handler) return;
    // Most nav shortcuts should not fire while typing in a field.
    if (_isTypingTarget(event.target)) return;
    event.preventDefault();
    try { entry.handler(event); } catch (err) {
      console.error('ShortcutRegistry handler error', entry.id, err);
    }
  }

  /* ------------------------------------------------------------------
     Change subscription
     ------------------------------------------------------------------ */
  function onShortcutsChange(fn) {
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }

  /* ------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------ */
  function init() {
    if (typeof window === 'undefined') return;
    _loadUserMap();
    // Register built-in nav shortcuts (handlers wired by section-switcher.js,
    // command-palette.js etc.)
    const groups = {
      'nav.commandPalette':  { label: 'Command Palette',      group: 'Navigation' },
      'nav.universalSearch': { label: 'Universal Search',     group: 'Navigation' },
      'nav.sectionSwitcher': { label: 'Section Switcher',     group: 'Navigation' },
      'nav.back':            { label: 'Go Back',              group: 'Navigation' },
      'nav.forward':         { label: 'Go Forward',           group: 'Navigation' },
      'nav.sidebar':         { label: 'Toggle Sidebar',       group: 'Navigation' },
      'nav.go.home':         { label: 'Go to Home',           group: 'Go to Section' },
      'nav.go.reader':       { label: 'Go to PDF Reader',     group: 'Go to Section' },
      'nav.go.journal':      { label: 'Go to Journal',        group: 'Go to Section' },
      'nav.go.discovery':    { label: 'Go to Discovery',      group: 'Go to Section' },
      'nav.go.research':     { label: 'Go to Research',       group: 'Go to Section' },
      'nav.go.graph':        { label: 'Go to Knowledge Graph',group: 'Go to Section' },
      'nav.go.settings':     { label: 'Open Settings',        group: 'Go to Section' },
      'lib.search':          { label: 'Search Library',       group: 'Library',  handler: null },
      'lib.import':          { label: 'Import PDFs',          group: 'Library',  handler: null },
      'lib.importFolder':    { label: 'Import Folder',        group: 'Library',  handler: null },
      'lib.newCollection':   { label: 'New Collection',       group: 'Library',  handler: null },
      'lib.addFolder':       { label: 'Add Folder to Browse', group: 'Library',  handler: null },
      'lib.modeSwitch':      { label: 'Toggle Journal Mode',  group: 'Navigation',handler: null }
    };
    for (const [id, meta] of Object.entries(groups)) {
      register(id, { ...meta, builtin: true });
    }
    document.addEventListener('keydown', _onKeyDown, true);
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  if (typeof window !== 'undefined') {
    window.ShortcutRegistry = {
      register,
      setShortcut,
      resetShortcut,
      resetAll,
      list,
      find,
      parse,
      stringify,
      matches,
      onShortcutsChange,
      init,
      BUILTIN_DEFAULTS
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { register, setShortcut, resetShortcut, resetAll, list, find, parse, stringify, matches, onShortcutsChange, init, BUILTIN_DEFAULTS };
  }
})();
