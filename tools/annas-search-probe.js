/* Live probe: does an Anna's Archive search return records right now?
 *
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/annas-search-probe.js "the name of the rose"
 *
 * Reads the account key from the login Keychain exactly as the app does, runs
 * one search through main/annas/client.js, and prints what came back. No key
 * material is printed.
 */
const path = require('node:path');
const root = path.join(__dirname, '..');
const { createSecretStore } = require(path.join(root, 'main/annas/keychain.js'));
const { createAnnasClient } = require(path.join(root, 'main/annas/client.js'));

(async () => {
  const query = process.argv[2] || 'the name of the rose';
  const secretStore = createSecretStore({ log: (m) => console.log('[keychain]', m) });
  const status = typeof secretStore.status === 'function' ? await secretStore.status() : null;
  console.log('key status:', JSON.stringify(status && { configured: status.configured, storage: status.storage, hint: status.hint }));

  const key = await secretStore.get();
  if (!key) {
    console.log('NO KEY: cannot search');
    process.exit(2);
  }

  const client = createAnnasClient({ keyProvider: async () => key, log: (m) => console.log('[client]', m) });
  const started = Date.now();
  try {
    const page = await client.search({ query, page: 1, limit: 5, key, tld: process.argv[3] || null });
    console.log('ok in', Date.now() - started, 'ms');
    console.log('total:', page.total, 'hasMore:', page.hasMore, 'results:', (page.results || []).length);
    for (const r of (page.results || []).slice(0, 5)) {
      console.log(' -', r.md5, '|', r.format, '|', String(r.title).slice(0, 70), '|', r.author || '');
    }
  } catch (err) {
    console.log('FAILED in', Date.now() - started, 'ms');
    console.log('code:', err && err.code, 'status:', err && err.status);
    console.log('message:', err && err.message);
  }
  process.exit(0);
})();
