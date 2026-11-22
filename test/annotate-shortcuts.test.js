// test/annotate-shortcuts.test.js
// The keymap is only safe if its defaults cannot shadow something Flipbook
// already owns. This test reads the real accelerator table out of main.js and
// fails if a CAP default collides with it, so the conflict table cannot rot.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../renderer/annotate/shortcuts.js');

const ROOT = path.join(__dirname, '..');

function canonical(binding) {
  const order = ['meta', 'alt', 'shift', 'ctrl'];
  const parts = order.filter((k) => binding[k]);
  parts.push(binding.key);
  return parts.join('+');
}

const KEY_ALIASES = {
  right: 'arrowright',
  left: 'arrowleft',
  up: 'arrowup',
  down: 'arrowdown',
  return: 'enter',
  escape: 'escape',
  backspace: 'backspace',
  delete: 'delete',
  tab: 'tab',
  space: 'space',
  '\\': '\\',
  '=': '=',
  '-': '-'
};

function parseAccelerator(accelerator) {
  const binding = { meta: false, alt: false, shift: false, ctrl: false, key: '' };
  // main.js writes a literal backslash as 'CmdOrCtrl+\\' in source.
  const text = accelerator.replace(/\\\\/g, '\\');
  for (const raw of text.split('+')) {
    const part = raw.trim().toLowerCase();
    if (!part) continue;
    if (part === 'cmdorctrl' || part === 'command' || part === 'cmd' || part === 'super') binding.meta = true;
    else if (part === 'alt' || part === 'option') binding.alt = true;
    else if (part === 'shift') binding.shift = true;
    else if (part === 'ctrl' || part === 'control') binding.ctrl = true;
    else binding.key = KEY_ALIASES[part] || part;
  }
  return binding.key ? S.comboString(binding) : null;
}

function menuAccelerators() {
  const source = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const out = new Set();
  const literals = source.matchAll(/accelerator:\s*'([^']+)'/g);
  for (const match of literals) {
    const combo = parseAccelerator(match[1]);
    if (combo) out.add(combo);
  }
  // Command-1…9 are built from a template literal in main.js.
  for (let i = 1; i <= 9; i++) out.add(`meta+${i}`);
  return out;
}

test('shortcuts: every default is a parseable, canonical combo', () => {
  for (const [action, combo] of Object.entries(S.DEFAULT_KEYMAP)) {
    const parsed = S.parseCombo(combo);
    assert.ok(parsed, `${action} has an unparseable default: ${combo}`);
    assert.equal(S.comboString(parsed), combo, `${action} is not in canonical modifier order`);
  }
});

test('shortcuts: no two actions share a default', () => {
  const seen = new Map();
  for (const [action, combo] of Object.entries(S.DEFAULT_KEYMAP)) {
    assert.equal(seen.has(combo), false, `${action} and ${seen.get(combo)} both use ${combo}`);
    seen.set(combo, action);
  }
});

test('shortcuts: no default collides with an application-menu accelerator', () => {
  const accelerators = menuAccelerators();
  assert.ok(accelerators.size > 20, `expected to parse the menu, got ${accelerators.size}`);
  const collisions = [];
  for (const [action, combo] of Object.entries(S.DEFAULT_KEYMAP)) {
    if (accelerators.has(combo)) collisions.push(`${action} -> ${combo}`);
  }
  assert.deepEqual(collisions, [], `CAP shortcuts shadow the app menu: ${collisions.join(', ')}`);
});

test('shortcuts: the reserved table is checked against the real menu', () => {
  // Every reserved entry that claims to come from the menu must actually be in
  // it. (Roles such as Select All are not accelerators and are excluded.)
  const accelerators = menuAccelerators();
  const missing = [];
  for (const entry of S.RESERVED) {
    if (entry.source !== 'main.js') continue;
    const parsed = S.parseCombo(entry.combo);
    const combo = parsed ? S.comboString(parsed) : entry.combo;
    if (!accelerators.has(combo)) missing.push(`${entry.combo} (${entry.why})`);
  }
  assert.deepEqual(missing, [], `reserved entries not found in main.js: ${missing.join(', ')}`);
});

test('shortcuts: the reader single-key model is reserved', () => {
  const reserved = new Set(S.RESERVED.map((r) => r.combo));
  for (const key of ['c', 'f', 'arrowleft', 'arrowright', 'home', 'end', 'escape']) {
    assert.ok(reserved.has(key), `${key} must be documented as reserved`);
    assert.equal(S.DEFAULT_KEYMAP[key], undefined, `${key} must never be a CAP default`);
  }
});

test('shortcuts: matching is modifier-exact', () => {
  const base = { key: 'z', code: 'KeyZ', metaKey: true, altKey: false, shiftKey: false, ctrlKey: false };
  assert.equal(S.matches(base, 'meta+z'), true);
  assert.equal(S.matches({ ...base, shiftKey: true }, 'meta+z'), false);
  assert.equal(S.matches({ ...base, shiftKey: true }, 'meta+shift+z'), true);
  assert.equal(S.matches({ ...base, metaKey: false }, 'meta+z'), false);

  // Option-bracket must normalise through the physical key, not the composed
  // character macOS produces.
  const bracket = { key: '“', code: 'BracketLeft', metaKey: true, altKey: true, shiftKey: false, ctrlKey: false };
  assert.equal(S.matches(bracket, 'meta+alt+['), true);
});

test('shortcuts: rebinding, persisting and restoring', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v)
  };

  const keymap = S.Keymap.load(storage);
  assert.equal(keymap.get('undo'), 'meta+z');
  assert.equal(keymap.set('undo', 'meta+alt+u'), true);
  keymap.save(storage);

  const restored = S.Keymap.load(storage);
  assert.equal(restored.get('undo'), 'meta+alt+u');
  restored.reset();
  assert.equal(restored.get('undo'), 'meta+z');

  // A stale action name from a previous version is ignored, not fatal.
  store.set(S.STORAGE_KEY, JSON.stringify({ removed_action: 'meta+q', redo: 'meta+shift+z' }));
  const migrated = S.Keymap.load(storage);
  assert.equal(migrated.get('removed_action'), null);
  assert.equal(migrated.get('redo'), 'meta+shift+z');
});

test('shortcuts: conflicts() reports both reserved and duplicate bindings', () => {
  const keymap = new S.Keymap();
  assert.deepEqual(keymap.conflicts(), []);

  keymap.set('undo', 'meta+d'); // Toggle Favourite
  const conflicts = keymap.conflicts();
  assert.ok(conflicts.some((c) => c.action === 'undo' && c.why.includes('favourite')));

  keymap.set('undo', 'meta+z');
  keymap.set('redo', 'meta+z');
  const duplicates = keymap.conflicts();
  assert.ok(duplicates.some((c) => c.why.includes('also bound to')));
});

test('shortcuts: typing targets are detected without a DOM', () => {
  assert.equal(S.isTypingTarget({ tagName: 'INPUT' }), true);
  assert.equal(S.isTypingTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(S.isTypingTarget({ tagName: 'SELECT' }), true);
  assert.equal(S.isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(S.isTypingTarget({ tagName: 'DIV', closest: () => ({}) }), true);
  assert.equal(S.isTypingTarget({ tagName: 'DIV', closest: () => null }), false);
  assert.equal(S.isTypingTarget(null), false);
});
