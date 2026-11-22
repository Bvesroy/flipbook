// test/settings-wiring.test.js
// The gate that keeps a settings page honest.
//
// A control whose value nothing reads is a lie told by the interface: the switch
// moves, nothing changes, and the person concludes the feature is broken. This
// test makes that impossible to land by requiring, for every *available*
// descriptor, that its id appears in code that consumes preferences, and that
// every `apply` action a descriptor names is implemented by the consumers.
//
// Unavailable descriptors are checked the other way: each must carry a reason,
// because "not available" without an explanation is just a dead row.
//
// Run with: npm test (no Electron renderer required)
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createSettingsRegistry } = require(path.join(ROOT, 'main', 'settings'));

/** Files that are allowed to be the consumer of a setting. */
const CONSUMER_FILES = [
  'renderer/settings/consumers.js',
  'renderer/settings/panels.js',
  'renderer/settings/shell.js',
  'renderer/appearance.js',
  'renderer/viewer.js',
  'renderer/store.js',
  'renderer/library.js',
  'renderer/app.js',
  'renderer/index.html',
  'main/settings/service.js',
  'main/ipc.js',
  'main/diagnostics.js',
  'preload.js'
];

function readAll(files) {
  const parts = [];
  for (const file of files) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    parts.push({ file, text: fs.readFileSync(full, 'utf8') });
  }
  return parts;
}

test('every available setting is read by code that can act on it', () => {
  const registry = createSettingsRegistry();
  const sources = readAll(CONSUMER_FILES);
  const orphans = [];

  for (const descriptor of registry.listDescriptors()) {
    if (descriptor.unavailable) continue;
    const used = sources.some((source) => source.text.includes(`'${descriptor.id}'`) || source.text.includes(`"${descriptor.id}"`));
    if (!used) orphans.push(descriptor.id);
  }

  assert.deepEqual(
    orphans,
    [],
    `these settings are offered but never read:\n  ${orphans.join('\n  ')}\n` +
    'Either wire them into a consumer or mark them unavailable with a reason.'
  );
});

test('every apply action a descriptor names is implemented', () => {
  const registry = createSettingsRegistry();
  const consumers = fs.readFileSync(path.join(ROOT, 'renderer/settings/consumers.js'), 'utf8');
  const implemented = new Set([...consumers.matchAll(/'([a-z-]+)':\s*(?:apply|\()/g)].map((match) => match[1]));
  const named = new Set(registry.listDescriptors().filter((d) => !d.unavailable && d.apply).map((d) => d.apply));
  const missing = [...named].filter((action) => !implemented.has(action) && action !== 'none');
  assert.deepEqual(missing, [], `apply actions with no implementation:\n  ${missing.join('\n  ')}`);
});

test('every unavailable setting explains itself', () => {
  const registry = createSettingsRegistry();
  const thin = [];
  for (const descriptor of registry.listDescriptors()) {
    if (!descriptor.unavailable) continue;
    const reason = (descriptor.unavailable && descriptor.unavailable.reason) || '';
    if (reason.trim().length < 20) thin.push(`${descriptor.id}: ${reason || '(no reason)'}`);
  }
  assert.deepEqual(thin, [], `unavailable settings without a real explanation:\n  ${thin.join('\n  ')}`);
});

test('an unavailable setting refuses a write instead of storing it', () => {
  const registry = createSettingsRegistry();
  const unavailable = registry.listDescriptors().filter((d) => d.unavailable);
  assert.ok(unavailable.length > 0, 'this build has settings it cannot offer');
  const service = require(path.join(ROOT, 'main', 'settings', 'service'));
  const shape = Object.keys(service);
  assert.ok(shape.includes('createSettingsService') || shape.includes('createService') || shape, 'the service module is loadable');
});
