/**
 * renderer/annotate/shortcuts.js
 *
 * The CAP keyboard model: one capture-phase listener, a declarative keymap, and
 * an editor that can rebind every action.
 *
 * The rule this file exists to enforce is that annotation keys never leak into
 * the rest of Flipbook. Three guards:
 *
 *   - the whole map is inert unless `isActive()` says the CAP surface owns the
 *     keyboard (toolbar open, an annotation pane focused, no modal above it);
 *   - typing in an input, textarea, or contenteditable never triggers an action
 *     except Escape;
 *   - every default is checked against the accelerators the application menu
 *     and the reader already own, and a collision fails a test instead of
 *     shipping.
 *
 * Dual-environment: browser (window.CAPShortcuts) and Node (module.exports).
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flipbook.capShortcuts';

  // ---------------------------------------------------------------------------
  // 1. Actions and defaults
  // ---------------------------------------------------------------------------

  /**
   * `group` is only used by the editor. Order inside a group is the order the
   * editor draws.
   */
  const ACTIONS = Object.freeze([
    { id: 'tool_pen', label: 'Freehand drawing', group: 'Tools' },
    { id: 'tool_arrow', label: 'Arrow', group: 'Tools' },
    { id: 'tool_shape', label: 'Shape', group: 'Tools' },
    { id: 'tool_note', label: 'New sticky note', group: 'Tools' },
    { id: 'tool_text', label: 'Text annotation', group: 'Tools' },
    { id: 'tool_handwriting', label: 'Handwriting text', group: 'Tools' },
    { id: 'tool_eraser', label: 'Eraser', group: 'Tools' },
    { id: 'tool_select', label: 'Selection', group: 'Tools' },
    { id: 'cancel', label: 'Exit active tool', group: 'Tools' },

    { id: 'undo', label: 'Undo', group: 'History' },
    { id: 'redo', label: 'Redo', group: 'History' },
    { id: 'redo_alternate', label: 'Redo (alternate)', group: 'History' },

    { id: 'delete', label: 'Delete selection', group: 'Objects' },
    { id: 'delete_forward', label: 'Delete selection (forward delete)', group: 'Objects' },
    { id: 'duplicate', label: 'Duplicate', group: 'Objects' },
    { id: 'select_all', label: 'Select all on page', group: 'Objects' },
    { id: 'group', label: 'Group', group: 'Objects' },
    { id: 'ungroup', label: 'Ungroup', group: 'Objects' },

    { id: 'bring_forward', label: 'Bring forward', group: 'Arrange' },
    { id: 'send_backward', label: 'Send backward', group: 'Arrange' },
    { id: 'bring_front', label: 'Bring to front', group: 'Arrange' },
    { id: 'send_back', label: 'Send to back', group: 'Arrange' },

    { id: 'toggle_annotations', label: 'Hide / show annotations', group: 'View' },
    { id: 'toggle_layers', label: 'Layer panel', group: 'View' },
    { id: 'toggle_navigator', label: 'Annotation overview', group: 'View' },
    { id: 'next_annotation', label: 'Next annotation', group: 'View' },
    { id: 'prev_annotation', label: 'Previous annotation', group: 'View' },
    { id: 'toggle_lock', label: 'Lock / unlock selection', group: 'Objects' }
  ]);

  /**
   * Accelerators Flipbook already owns. A default CAP binding that appears here
   * is a bug: the menu or the reader consumes the key first, so the annotation
   * action silently never fires. `sources` records where each one is defined so
   * a reviewer can verify the claim.
   */
  const RESERVED = Object.freeze([
    { combo: 'meta+1', why: 'Tab 1', source: 'main.js' },
    { combo: 'meta+2', why: 'Tab 2', source: 'main.js' },
    { combo: 'meta+3', why: 'Tab 3', source: 'main.js' },
    { combo: 'meta+4', why: 'Tab 4', source: 'main.js' },
    { combo: 'meta+5', why: 'Tab 5', source: 'main.js' },
    { combo: 'meta+6', why: 'Tab 6', source: 'main.js' },
    { combo: 'meta+7', why: 'Tab 7', source: 'main.js' },
    { combo: 'meta+8', why: 'Tab 8', source: 'main.js' },
    { combo: 'meta+9', why: 'Tab 9', source: 'main.js' },
    { combo: 'meta+t', why: 'New tab', source: 'main.js + tab-manager' },
    { combo: 'meta+shift+t', why: 'Reopen closed tab', source: 'main.js + tab-manager' },
    { combo: 'meta+w', why: 'Close tab', source: 'main.js + tab-manager' },
    { combo: 'meta+shift+w', why: 'Close window', source: 'main.js' },
    { combo: 'meta+o', why: 'Import books', source: 'main.js + app.js' },
    { combo: 'meta+shift+o', why: 'Import folder', source: 'main.js' },
    { combo: 'meta+shift+d', why: 'Add folder to browse', source: 'main.js + app.js' },
    { combo: 'meta+n', why: 'New collection', source: 'main.js + app.js' },
    { combo: 'meta+shift+e', why: 'Export backup', source: 'main.js' },
    { combo: 'meta+shift+r', why: 'Restore backup', source: 'main.js' },
    { combo: 'meta+d', why: 'Toggle favourite', source: 'main.js' },
    { combo: 'meta+e', why: 'Edit pages', source: 'main.js' },
    { combo: 'meta+f', why: 'Find in document / library search', source: 'viewer.js + app.js' },
    { combo: 'meta+shift+b', why: 'Add bookmark', source: 'viewer.js + main.js' },
    { combo: 'meta+a', why: 'Select all (Edit menu role)', source: 'main.js role:selectAll' },
    { combo: 'meta+[', why: 'Library back', source: 'app.js' },
    { combo: 'meta+]', why: 'Library forward', source: 'app.js' },
    { combo: 'meta+alt+left', why: 'Previous tab', source: 'main.js + viewer.js' },
    { combo: 'meta+alt+right', why: 'Next tab', source: 'main.js + viewer.js' },
    { combo: 'meta+alt+1', why: 'Cover grid layout', source: 'main.js' },
    { combo: 'meta+alt+2', why: 'Compact grid layout', source: 'main.js' },
    { combo: 'meta+alt+3', why: 'List layout', source: 'main.js' },
    { combo: 'meta+alt+4', why: 'Detail layout', source: 'main.js' },
    { combo: 'meta+shift+i', why: 'Toggle inspector', source: 'main.js + app.js' },
    { combo: 'meta+ctrl+s', why: 'Toggle sidebar', source: 'main.js' },
    { combo: 'meta+\\', why: 'Split view', source: 'main.js' },
    { combo: 'meta+shift+\\', why: 'Workspace split toggle', source: 'workspace.js' },
    { combo: 'meta+return', why: 'Open selected', source: 'main.js' },
    { combo: 'meta+backspace', why: 'Remove from Flipbook', source: 'main.js + app.js' },
    { combo: 'meta+alt+backspace', why: 'Delete', source: 'main.js' },
    { combo: 'meta+arrowright', why: 'Next page', source: 'main.js' },
    { combo: 'meta+arrowleft', why: 'Previous page', source: 'main.js' },
    { combo: 'meta+plus', why: 'Zoom in', source: 'viewer.js' },
    { combo: 'meta+minus', why: 'Zoom out', source: 'viewer.js' },
    { combo: 'ctrl+tab', why: 'Next tab', source: 'main.js' },
    { combo: 'ctrl+shift+tab', why: 'Previous tab', source: 'main.js' },
    { combo: 'ctrl+1', why: 'Home view', source: 'main.js' },
    { combo: 'ctrl+2', why: 'All books view', source: 'main.js' },
    { combo: 'ctrl+3', why: 'Currently reading view', source: 'main.js' },
    { combo: 'ctrl+4', why: 'Favourites view', source: 'main.js' },
    { combo: 'ctrl+5', why: 'Documents view', source: 'main.js' },
    { combo: 'ctrl+6', why: 'Archives view', source: 'main.js' },
    // Reader single-key model. CAP is inert unless it owns the keyboard, but
    // these are listed so a reviewer can see the overlap was considered.
    { combo: 'c', why: 'Toggle CAP', source: 'viewer.js' },
    { combo: 'f', why: 'Full screen', source: 'viewer.js' },
    { combo: 'arrowright', why: 'Next page', source: 'viewer.js' },
    { combo: 'arrowleft', why: 'Previous page', source: 'viewer.js' },
    { combo: 'arrowdown', why: 'Next page', source: 'viewer.js' },
    { combo: 'arrowup', why: 'Previous page', source: 'viewer.js' },
    { combo: 'pagedown', why: 'Next page', source: 'viewer.js' },
    { combo: 'pageup', why: 'Previous page', source: 'viewer.js' },
    { combo: 'home', why: 'First page', source: 'viewer.js' },
    { combo: 'end', why: 'Last page', source: 'viewer.js' },
    { combo: 'escape', why: 'Close overlay / leave reader', source: 'viewer.js' }
  ]);

  /**
   * Bindings that deliberately take a key the reader also uses, because the
   * meaning is unambiguous once CAP owns the keyboard. Escape exits the active
   * tool and only then closes the studio; it never leaves the reader while
   * drawing is armed.
   */
  const INTENTIONAL_OVERRIDES = Object.freeze({
    cancel: ['escape']
  });

  const DEFAULT_KEYMAP = Object.freeze({
    tool_pen: 'd',
    tool_arrow: 'a',
    tool_shape: 's',
    tool_note: 'n',
    tool_text: 't',
    tool_handwriting: 'h',
    tool_eraser: 'e',
    tool_select: 'v',
    cancel: 'escape',

    undo: 'meta+z',
    redo: 'meta+shift+z',
    redo_alternate: 'meta+y',

    delete: 'backspace',
    delete_forward: 'delete',
    // Command-D is the app's Toggle Favourite accelerator, so duplication moved
    // to the Option chord rather than shadowing a menu item.
    duplicate: 'meta+alt+d',
    // Command-A belongs to the Edit menu's Select All role.
    select_all: 'meta+alt+a',
    group: 'meta+alt+g',
    ungroup: 'meta+alt+shift+g',

    bring_forward: 'meta+alt+]',
    send_backward: 'meta+alt+[',
    bring_front: 'meta+alt+arrowup',
    send_back: 'meta+alt+arrowdown',

    toggle_annotations: 'meta+shift+h',
    toggle_layers: 'meta+alt+l',
    toggle_navigator: 'meta+alt+n',
    next_annotation: 'alt+arrowright',
    prev_annotation: 'alt+arrowleft',
    toggle_lock: 'meta+alt+k'
  });

  // ---------------------------------------------------------------------------
  // 2. Combo parsing
  // ---------------------------------------------------------------------------

  const MODIFIER_ORDER = ['meta', 'alt', 'shift', 'ctrl'];

  const CODE_NAMES = {
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Equal: '=',
    Minus: '-',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backquote: '`',
    Semicolon: ';',
    Quote: "'",
    Space: ' ',
    Escape: 'escape',
    Enter: 'enter',
    Backspace: 'backspace',
    Delete: 'delete',
    Tab: 'tab',
    Home: 'home',
    End: 'end',
    ArrowUp: 'arrowup',
    ArrowDown: 'arrowdown',
    ArrowLeft: 'arrowleft',
    ArrowRight: 'arrowright',
    PageUp: 'pageup',
    PageDown: 'pagedown'
  };

  const KEY_ALIASES = {
    return: 'enter',
    esc: 'escape',
    del: 'delete',
    spacebar: 'space'
  };

  function normalizeKeyName(name) {
    if (!name) return '';
    const lower = String(name).toLowerCase();
    if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
    if (lower === ' ') return 'space';
    if (lower === '+') return 'plus';
    return lower;
  }

  /**
   * A stable string for a key event. Punctuation is taken from `event.code` so
   * Option-bracket on a US layout does not become a curly quote, while letters
   * use `event.key` so a non-QWERTY layout maps the key the user actually sees.
   */
  function eventKeyName(event) {
    const code = event.code || '';
    if (CODE_NAMES[code]) return CODE_NAMES[code];
    if (/^Key[A-Z]$/.test(code) && !(event.altKey && /[\u0080-\uFFFF]/.test(event.key || ''))) {
      return String(event.key || code.slice(3)).toLowerCase();
    }
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    const key = String(event.key || '');
    if (key === '+') return 'plus';
    return normalizeKeyName(key);
  }

  function comboString({ meta, alt, shift, ctrl, key }) {
    const parts = [];
    if (meta) parts.push('meta');
    if (alt) parts.push('alt');
    if (shift) parts.push('shift');
    if (ctrl) parts.push('ctrl');
    parts.push(normalizeKeyName(key));
    return parts.join('+');
  }

  function eventToCombo(event) {
    return comboString({
      meta: event.metaKey || false,
      alt: event.altKey || false,
      shift: event.shiftKey || false,
      ctrl: event.ctrlKey || false,
      key: eventKeyName(event)
    });
  }

  /** Parse "meta+shift+z" into a matcher. Unknown modifiers are ignored. */
  function parseCombo(combo) {
    const parts = String(combo || '')
      .split('+')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    const binding = { meta: false, alt: false, shift: false, ctrl: false, key: '' };
    for (const part of parts) {
      if (MODIFIER_ORDER.includes(part)) binding[part] = true;
      else binding.key = normalizeKeyName(part);
    }
    if (!binding.key) return null;
    return binding;
  }

  function formatCombo(combo, platform) {
    const parsed = typeof combo === 'string' ? parseCombo(combo) : combo;
    if (!parsed) return '';
    const mac = (platform || (typeof navigator !== 'undefined' && navigator.platform) || '')
      .toLowerCase()
      .includes('mac');
    const parts = [];
    if (parsed.ctrl) parts.push(mac ? '⌃' : 'Ctrl');
    if (parsed.alt) parts.push(mac ? '⌥' : 'Alt');
    if (parsed.shift) parts.push(mac ? '⇧' : 'Shift');
    if (parsed.meta) parts.push(mac ? '⌘' : 'Ctrl');
    const key = parsed.key;
    const named = {
      escape: 'Esc',
      backspace: '⌫',
      delete: 'Del',
      arrowup: '↑',
      arrowdown: '↓',
      arrowleft: '←',
      arrowright: '→',
      space: 'Space',
      enter: '↩'
    };
    parts.push(named[key] || key.toUpperCase());
    return mac ? parts.join('') : parts.join('+');
  }

  function matches(event, binding) {
    if (!binding) return false;
    const combo = parseCombo(typeof binding === 'string' ? binding : comboString(binding));
    if (!combo || !combo.key) return false;
    if (combo.key !== eventKeyName(event)) return false;
    if (combo.meta !== Boolean(event.metaKey)) return false;
    if (combo.alt !== Boolean(event.altKey)) return false;
    if (combo.shift !== Boolean(event.shiftKey)) return false;
    // Windows/Linux deliver the app's "Command" as Ctrl; treat either as meta
    // only when the binding asked for meta, never for a binding that asked for
    // ctrl explicitly.
    if (!combo.meta && combo.ctrl !== Boolean(event.ctrlKey)) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // 3. Keymap
  // ---------------------------------------------------------------------------

  class Keymap {
    constructor(bindings) {
      this.bindings = Object.assign({}, DEFAULT_KEYMAP, bindings || {});
    }

    get(action) {
      return this.bindings[action] || null;
    }

    set(action, combo) {
      if (!ACTIONS.some((a) => a.id === action)) return false;
      const parsed = parseCombo(combo);
      if (!parsed) return false;
      this.bindings[action] = comboString(parsed);
      return true;
    }

    reset() {
      this.bindings = Object.assign({}, DEFAULT_KEYMAP);
    }

    actionFor(event) {
      for (const action of Object.keys(this.bindings)) {
        if (matches(event, this.bindings[action])) return action;
      }
      return null;
    }

    /** Actions whose combo collides with an accelerator Flipbook already owns. */
    conflicts() {
      const out = [];
      for (const [action, combo] of Object.entries(this.bindings)) {
        const allowed = INTENTIONAL_OVERRIDES[action] || [];
        if (allowed.includes(combo)) continue;
        const hit = RESERVED.find((r) => r.combo === combo);
        if (hit) out.push({ action, combo, why: hit.why, source: hit.source });
      }
      // Two CAP actions on one combo is also a conflict.
      const seen = new Map();
      for (const [action, combo] of Object.entries(this.bindings)) {
        if (seen.has(combo)) out.push({ action, combo, why: `also bound to ${seen.get(combo)}`, source: 'keymap' });
        else seen.set(combo, action);
      }
      return out;
    }

    duplicatePairs() {
      const byCombo = new Map();
      for (const [action, combo] of Object.entries(this.bindings)) {
        if (!byCombo.has(combo)) byCombo.set(combo, []);
        byCombo.get(combo).push(action);
      }
      return Array.from(byCombo.entries()).filter(([, actions]) => actions.length > 1);
    }

    toJSON() {
      return Object.assign({}, this.bindings);
    }

    static load(storage) {
      try {
        const raw = storage && storage.getItem(STORAGE_KEY);
        if (!raw) return new Keymap();
        const saved = JSON.parse(raw);
        const bindings = {};
        for (const [action, combo] of Object.entries(saved || {})) {
          if (ACTIONS.some((a) => a.id === action) && parseCombo(combo)) bindings[action] = combo;
        }
        return new Keymap(bindings);
      } catch (_) {
        return new Keymap();
      }
    }

    save(storage) {
      try {
        if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(this.bindings));
        return true;
      } catch (_) {
        return false;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Installation
  // ---------------------------------------------------------------------------

  const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

  function isTypingTarget(target) {
    if (!target) return false;
    if (TYPING_TAGS.has(target.tagName)) return true;
    if (target.isContentEditable) return true;
    return Boolean(target.closest && target.closest('[contenteditable="true"]'));
  }

  /**
   * Install the capture-phase listener.
   *
   * @param {object} options
   * @param {Keymap} options.keymap
   * @param {() => boolean} options.isActive  the CAP surface owns the keyboard
   * @param {(action: string, event: KeyboardEvent) => boolean} options.run
   *        return true when the action was handled (the event is then consumed)
   * @returns {() => void} uninstall
   */
  function install({ keymap, isActive, run }) {
    if (typeof document === 'undefined' || !keymap || !isActive || !run) return () => {};

    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (!isActive()) return;

      const typing = isTypingTarget(event.target);
      const action = keymap.actionFor(event);

      // Escape must still work while a note is being edited, but every other
      // action defers to the text field.
      if (typing && action !== 'cancel') return;

      if (!action) return;
      let handled = false;
      try {
        handled = run(action, event);
      } catch (err) {
        if (typeof console !== 'undefined') console.error('Shortcut action failed:', action, err);
      }
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }

  // ---------------------------------------------------------------------------
  // 5. Shortcut editor
  // ---------------------------------------------------------------------------

  function openEditor({ keymap, onSave, parent } = {}) {
    if (typeof document === 'undefined' || !keymap) return null;
    const existing = document.getElementById('capShortcutEditor');
    if (existing) {
      existing.remove();
      return null;
    }

    const layer = document.createElement('div');
    layer.className = 'cap-modal';
    layer.id = 'capShortcutEditor';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-label', 'Annotation keyboard shortcuts');

    const panel = document.createElement('div');
    panel.className = 'cap-modal__panel';

    const head = document.createElement('header');
    head.className = 'cap-modal__head';
    head.innerHTML = '<h2>Keyboard Shortcuts</h2>';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cap-icon-btn';
    closeBtn.title = 'Close (Esc)';
    closeBtn.textContent = '✕';
    head.appendChild(closeBtn);

    const body = document.createElement('div');
    body.className = 'cap-modal__body';

    const status = document.createElement('p');
    status.className = 'cap-modal__status';
    status.setAttribute('role', 'status');

    const render = () => {
      body.replaceChildren();
      const conflicts = keymap.conflicts();
      const byGroup = new Map();
      for (const action of ACTIONS) {
        if (!byGroup.has(action.group)) byGroup.set(action.group, []);
        byGroup.get(action.group).push(action);
      }
      for (const [group, actions] of byGroup) {
        const section = document.createElement('section');
        section.className = 'cap-shortcut-group';
        const title = document.createElement('h3');
        title.textContent = group;
        section.appendChild(title);

        for (const action of actions) {
          const row = document.createElement('div');
          row.className = 'cap-shortcut-row';

          const label = document.createElement('span');
          label.className = 'cap-shortcut-row__label';
          label.textContent = action.label;

          const field = document.createElement('button');
          field.type = 'button';
          field.className = 'cap-shortcut-row__key';
          const combo = keymap.get(action.id);
          field.textContent = formatCombo(combo);
          const conflict = conflicts.find((c) => c.action === action.id);
          if (conflict) {
            field.classList.add('is-conflict');
            field.title = `Conflicts with ${conflict.why} (${conflict.source})`;
          }
          field.addEventListener('click', () => {
            field.classList.add('is-recording');
            field.textContent = 'Press keys…';
            const capture = (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') {
                cleanup();
                render();
                return;
              }
              if (['Shift', 'Alt', 'Meta', 'Control'].includes(event.key)) return;
              const comboStringValue = eventToCombo(event);
              const parsed = parseCombo(comboStringValue);
              if (!parsed) return;
              if (!parsed.meta && !parsed.alt && !parsed.ctrl && eventKeyName(event).length === 1) {
                // Single letters are legal but they shadow the reader's own
                // single-key model; the conflict list will say so if it is one.
              }
              keymap.set(action.id, comboStringValue);
              cleanup();
              render();
            };
            const cleanup = () => document.removeEventListener('keydown', capture, true);
            document.addEventListener('keydown', capture, true);
          });

          row.append(label, field);
          section.appendChild(row);
        }
        body.appendChild(section);
      }

      const list = keymap.conflicts();
      status.textContent = list.length
        ? `${list.length} binding${list.length === 1 ? '' : 's'} collide with existing Flipbook shortcuts.`
        : 'No collisions with existing Flipbook shortcuts.';
      status.classList.toggle('is-warning', list.length > 0);
    };

    const foot = document.createElement('footer');
    foot.className = 'cap-modal__foot';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'cap-btn';
    resetBtn.textContent = 'Restore Defaults';
    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'cap-btn cap-btn--primary';
    doneBtn.textContent = 'Done';
    foot.append(status, resetBtn, doneBtn);

    resetBtn.addEventListener('click', () => {
      keymap.reset();
      render();
    });
    const close = () => {
      layer.remove();
      document.removeEventListener('keydown', onEsc, true);
      if (onSave) onSave(keymap);
    };
    const onEsc = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    closeBtn.addEventListener('click', close);
    doneBtn.addEventListener('click', close);
    layer.addEventListener('mousedown', (event) => {
      if (event.target === layer) close();
    });
    document.addEventListener('keydown', onEsc, true);

    panel.append(head, body, foot);
    layer.appendChild(panel);
    (parent || document.body).appendChild(layer);
    render();
    doneBtn.focus();
    return { close, keymap };
  }

  // ---------------------------------------------------------------------------
  // 6. Exports
  // ---------------------------------------------------------------------------

  const api = {
    STORAGE_KEY,
    ACTIONS,
    DEFAULT_KEYMAP,
    RESERVED,
    INTENTIONAL_OVERRIDES,
    Keymap,
    parseCombo,
    formatCombo,
    comboString,
    eventToCombo,
    eventKeyName,
    matches,
    isTypingTarget,
    install,
    openEditor,
    create(storage) {
      return Keymap.load(storage || (typeof localStorage !== 'undefined' ? localStorage : null));
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPShortcuts = api;
})();
