/* Cross-feature fuzz: dynamically load every landed Batch 5 core module and
   hammer its §2/§5 ops with deterministic adversarial payloads.

   A module that has not landed is PENDING (explicit t.skip), never a silent
   pass. A landed module is checked against the contract and all invariants.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const channelOwners = new Map();
const inventory = [];

test('Batch 5 module inventory and seed manifest', (t) => {
  t.diagnostic(`root=${H.ROOT}`);
  t.diagnostic(`master=0x${H.SEED_MANIFEST.master.toString(16)} catalog=0x${H.SEED_MANIFEST.adversarialCatalog.toString(16)} pageTurn=0x${H.SEED_MANIFEST.pageTurn.toString(16)} samples=${H.SAMPLES}`);
  for (const key of H.FEATURE_KEYS) {
    const loaded = H.loadFeatureModule(key);
    inventory.push({ key, status: loaded.status });
    t.diagnostic(`${key}: ${loaded.status}${loaded.file ? ' @ ' + loaded.file : ''}${loaded.error ? ' — ' + loaded.error.message : ''}`);
  }
  assert.equal(inventory.length, 10);
  t.diagnostic(`LANDED=${inventory.filter((x) => x.status === 'LOADED').length} PENDING=${inventory.filter((x) => x.status === 'PENDING').length} ERROR=${inventory.filter((x) => x.status === 'ERROR').length}`);
});

function makeCtx(db) {
  return {
    db,
    app: { whenReady: () => Promise.resolve(), getPath: () => process.cwd(), quit() {} },
    settings: {
      get: (_k, d) => d,
      set() {},
      getPageFlipOptions: () => ({})
    },
    ai: {
      // A grounded canned answer: only the stored canonical quote may be
      // attributed to the book. A module that invents a book quote fails.
      ask: async () => ({
        answer: '',
        citations: [{
          documentId: 1, title: 'Fuzz Book', page: 3,
          quote: H.STORED_QUOTE, confidence: 0.95, source: 'book'
        }]
      })
    },
    log: { debug() {}, info() {}, warn() {}, error() {}, trace() {} }
  };
}

for (const key of H.FEATURE_KEYS) {
  test(`cross-feature fuzz: ${key}`, async (t) => {
    const loaded = H.loadFeatureModule(key);
    if (loaded.status === 'PENDING') {
      t.skip(`PENDING: ${loaded.file} has not landed in this swarm`);
      return;
    }
    if (loaded.status === 'ERROR') {
      assert.fail(`module ${key} exists but require() failed: ${loaded.error && loaded.error.stack ? loaded.error.stack : H.describe(loaded.error)}`);
    }

    const mod = loaded.mod;
    const shape = [];
    if (!mod || typeof mod !== 'object') {
      assert.fail(`${key} must export an object, got ${H.describe(mod)}`);
    }
    if (mod.name !== key) shape.push(`name=${H.describe(mod.name)} expected ${key}`);
    if (mod.version !== 1) shape.push(`version=${H.describe(mod.version)} expected 1`);
    if (typeof mod.migrate !== 'function') shape.push('migrate is not a function');
    if (typeof mod.createService !== 'function') shape.push('createService is not a function');
    if (typeof mod.registerIpc !== 'function') shape.push('registerIpc is not a function');
    assert.deepStrictEqual(shape, [], `${key} contract shape violations`);

    const db = H.openMemoryDb();
    try {
      const mig = H.checkMigrateIdempotency(mod, db);
      assert.deepStrictEqual(mig, [], `${key}.migrate(db) idempotency on :memory:`);

      const ctx = makeCtx(db);
      let service;
      try {
        service = mod.createService(ctx);
      } catch (err) {
        if (!(err instanceof Error)) {
          assert.fail(`${key}.createService threw a NON-ERROR: ${H.describe(err)}`);
        }
        assert.fail(`${key}.createService threw: ${err.stack || err.message}`);
      }
      assert.ok(service && typeof service === 'object', `${key}.createService must return an object`);

      const ipc = H.collectChannels(mod, ctx ? Object.assign({}, ctx, { service }) : ctx);
      assert.deepStrictEqual(
        H.channelFindings(key, ipc.channels, ipc.error), [], `${key} IPC registration`
      );
      for (const c of ipc.channels) {
        const owner = channelOwners.get(c);
        if (owner) assert.fail(`IPC channel registered by two features: ${c} (${owner} and ${key})`);
        channelOwners.set(c, key);
      }
      t.diagnostic(`channels=${H.describe(ipc.channels)}`);

      const ops = H.OPS[key];
      const available = ops.filter((op) => typeof service[op] === 'function');
      if (available.length === 0) {
        assert.fail(`${key} service exposes none of the contract ops: ${ops.join(', ')}`);
      }
      const missing = ops.filter((op) => !available.includes(op));
      if (missing.length) t.diagnostic(`NOTE: service missing contract ops (no method to fuzz): ${missing.join(', ')}`);

      for (const op of available) {
        const cases = H.casesFor(key, op, H.SAMPLES);
        const storedQuotes = H.collectQuotes(cases);
        const fn = service[op].bind(service);
        let accepted = 0, rejected = 0;
        for (let i = 0; i < cases.length; i++) {
          const c = cases[i];
          const r = await H.invokeOp(fn, c.payload, storedQuotes);
          const where = `${key}.${op} case ${i} (${c.tag}; seed=0x${H.SEED_MANIFEST.features[key].toString(16)})`;
          if (r.status === 'non-error-throw') {
            assert.fail(`${where} threw a NON-ERROR: ${r.thrown}\npayload=${H.describe(c.payload)}`);
          }
          assert.equal(r.mutated, false, `${where} mutated the caller's input\npayload=${H.describe(c.payload)}`);
          if (r.violations && r.violations.length) {
            assert.fail(`${where} invariant violations:\n  ${r.violations.join('\n  ')}\npayload=${H.describe(c.payload)}\nresult=${H.describe(r.value, 900)}`);
          }
          if (r.status === 'rejected') rejected++; else accepted++;
        }
        t.diagnostic(`${op}: ${cases.length} cases — ${accepted} returned, ${rejected} rejected (Errors)`);
      }
    } finally {
      try { db.close(); } catch (_) { /* already closed by a buggy module */ }
    }
  });
}
