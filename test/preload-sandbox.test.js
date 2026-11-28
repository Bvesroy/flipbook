// test/preload-sandbox.test.js
//
// The preload script runs in Electron's sandbox, where `require` resolves only
// Electron and the Node built-ins. One relative require in that file fails the
// whole preload, and a failed preload is not a degraded app: the window gets no
// bridge at all, so every screen renders as an empty shell. That mistake has
// been made once already.
//
// The test also pins the unified-discovery channel names to the shared
// contract, because the sandbox rule means preload cannot import that contract
// and has to carry a copy.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PRELOAD = path.join(__dirname, '..', 'preload.js');

test('preload requires nothing but electron and node built-ins', () => {
  const source = fs.readFileSync(PRELOAD, 'utf8');
  const requires = [...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.ok(requires.length > 0, 'the preload should require electron at least');

  for (const specifier of requires) {
    assert.ok(
      specifier === 'electron' || specifier.startsWith('node:'),
      `preload.js requires "${specifier}", which cannot load in the sandboxed preload context`
    );
  }
});

test('the unified discovery channels preload carries are the contract channels', () => {
  const contract = require('../main/discovery-unified/ipc-contract');
  const source = fs.readFileSync(PRELOAD, 'utf8');

  const channels = {};
  for (const [, key, value] of source.matchAll(/^\s{6}([a-zA-Z]+):\s*'(unified:[a-z-]+)'/gm)) {
    channels[key] = value;
  }
  assert.deepEqual(channels, contract.CHANNELS);

  const eventChannel = /const EVENT_CHANNEL = '([^']+)'/.exec(source);
  assert.ok(eventChannel, 'preload should name the unified event channel');
  assert.equal(eventChannel[1], contract.EVENTS.channel);
});
