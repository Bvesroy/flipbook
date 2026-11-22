// test/cloud-core.test.js
// The parts of Feature 03 that must be correct before any UI exists: token
// handling, HTTP retry/redaction, durable storage, duplicate identity, cursor
// discipline, the IPC envelope and the renderer bridge.
//
// No network: every HTTP interaction is a real request to a local server the
// test owns, so these tests exercise the code that will talk to Drive, Dropbox
// and Graph without needing an account.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createTransport, redactUrl, redactHeaders, retryAfterMs, backoffMs } = require('../main/cloud/transport');
const { CredentialVault } = require('../main/cloud/credentials');
const { createOAuthManager, createVerifier, challengeFor, safeEqual } = require('../main/cloud/oauth');
const { createStore } = require('../main/store');
const { createCloudRepo } = require('../main/cloud/repo');
const { createIndexer, deriveTitle, cloudLocator } = require('../main/cloud/indexer');
const { createDeduper, hashFile } = require('../main/cloud/dedupe');
const { createSyncEngine } = require('../main/cloud/sync');
const { createCloudService } = require('../main/cloud');
const { registerCloudIpc, CHANNELS } = require('../main/cloud/ipc');
const { createCloudBridge, METHODS, unwrap } = require('../main/cloud/bridge');
const { createGraphData } = require('../main/cloud/graph-data');
const { CloudError, toWireError } = require('../main/cloud/errors');
const { ERROR_CODES, PROVIDERS, CAPABILITIES, AUTH_KINDS, SYNC_STATUS, AVAILABILITY, CONFLICT_KINDS } = require('../main/cloud/constants');

// ------------------------------- utilities --------------------------------

function tempDir(prefix = 'flipbook-cloud-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

/** Test cipher with the same shape as Electron safeStorage. */
function testCipher() {
  const key = crypto.createHash('sha256').update('flipbook-test-key').digest();
  return {
    name: 'test-aead',
    available: () => true,
    encrypt: (plain) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decrypt: (buffer) => {
      const iv = buffer.subarray(0, 12);
      const tag = buffer.subarray(12, 28);
      const body = buffer.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    }
  };
}

/** A store backed by a throwaway database, with the cloud repo attached. */
function testStore() {
  const dir = tempDir('flipbook-cloud-db-');
  const store = createStore(path.join(dir, 'flipbook.db'));
  return { store, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ------------------------------- transport --------------------------------

test('redactUrl drops every query value but keeps the host and path', () => {
  const out = redactUrl('https://graph.microsoft.com/v1.0/me/drive/items/abc/content?tempauth=SECRET&x=1');
  assert.match(out, /graph\.microsoft\.com\/v1\.0\/me\/drive\/items\/abc\/content/);
  assert.doesNotMatch(out, /SECRET/);
  assert.match(out, /tempauth=<redacted>/);
});

test('redactHeaders hides the authorization header and keeps the rest', () => {
  const out = redactHeaders({ Authorization: 'Bearer abc', Accept: 'application/json' });
  assert.equal(out.authorization, '<redacted>');
  assert.equal(out.accept, 'application/json');
});

test('Retry-After is honoured in seconds and as an HTTP date', () => {
  assert.equal(retryAfterMs('2'), 2000);
  const future = new Date(Date.now() + 3000).toUTCString();
  const parsed = retryAfterMs(future);
  assert.ok(parsed > 1000 && parsed <= 3000);
  assert.equal(retryAfterMs('nonsense'), null);
});

test('backoff is exponential, bounded and jittered', () => {
  const samples = Array.from({ length: 40 }, () => backoffMs(3, null));
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  assert.ok(min >= 800 && max <= 2400, `expected ~1600ms ± jitter, got ${min}..${max}`);
  assert.ok(new Set(samples).size > 1, 'full jitter should vary');
});

test('a retryable GET is retried and then succeeds', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    if (calls < 3) {
      res.writeHead(503, { 'Retry-After': '0' });
      res.end('busy');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const base = await listen(server);
  const transport = createTransport({ attempts: 4 });
  const out = await transport.request(`${base}/x`);
  assert.equal(calls, 3);
  assert.equal(out.json.ok, true);
  await close(server);
});

test('a 401 is not retried: the token will not become valid by asking again', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'invalidAuthenticationToken', message: 'expired' } }));
  });
  const base = await listen(server);
  const transport = createTransport({ attempts: 4 });
  await assert.rejects(() => transport.request(`${base}/x`), (err) => {
    assert.equal(err.code, ERROR_CODES.AUTH_REQUIRED);
    return true;
  });
  assert.equal(calls, 1);
  await close(server);
});

test('a 429 becomes rate-limited and carries the provider message', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'slow down' } }));
  });
  const base = await listen(server);
  const transport = createTransport({ attempts: 1 });
  await assert.rejects(() => transport.request(`${base}/x`), (err) => {
    assert.equal(err.code, ERROR_CODES.RATE_LIMITED);
    assert.equal(err.message, 'slow down');
    return true;
  });
  await close(server);
});

test('a POST is not retried unless it says it is idempotent', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    res.writeHead(500);
    res.end('nope');
  });
  const base = await listen(server);
  const transport = createTransport({ attempts: 3 });
  await assert.rejects(() => transport.request(`${base}/x`, { method: 'POST', body: {} }));
  assert.equal(calls, 1);
  await close(server);
});

test('a stream can refuse to follow a redirect so a token stays where it belongs', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: `${base}/preauth` });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    res.end('%PDF-1.7');
  });
  let base;
  base = await listen(server);
  const transport = createTransport({});
  const head = await transport.stream(`${base}/start`, { headers: { Authorization: 'Bearer t' }, followRedirects: false });
  assert.equal(head.redirected, true);
  assert.match(head.location, /\/preauth$/);
  const body = await transport.stream(head.location, { headers: {} });
  const text = await new Response(body.stream).text();
  assert.equal(text, '%PDF-1.7');
  await close(server);
});

test('a JSON body larger than the ceiling is refused rather than truncated', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ pad: 'x'.repeat(2048) }));
  });
  const base = await listen(server);
  const transport = createTransport({});
  await assert.rejects(() => transport.request(`${base}/x`, { maxBytes: 100 }));
  await close(server);
});

// ------------------------------- credentials ------------------------------

test('the vault round-trips tokens and never stores plaintext', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  await vault.set(7, { accessToken: 'AT-secret', refreshToken: 'RT-secret', expiresAt: Date.now() + 60000 });
  const onDisk = fs.readFileSync(vault.file, 'utf8');
  assert.doesNotMatch(onDisk, /AT-secret/);
  assert.doesNotMatch(onDisk, /RT-secret/);
  assert.equal(fs.statSync(vault.file).mode & 0o777, 0o600);
  const read = await vault.get(7);
  assert.equal(read.accessToken, 'AT-secret');
  assert.equal(read.refreshToken, 'RT-secret');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the vault refuses to write when secure storage is unavailable', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: { name: 'none', available: () => false } });
  await assert.rejects(
    () => vault.set(1, { accessToken: 'x' }),
    (err) => err.code === ERROR_CODES.INTERNAL
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refresh keeps the old refresh token when the provider omits one', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  await vault.set(1, { accessToken: 'old', refreshToken: 'keep-me', expiresAt: 1 });
  await vault.refresh(1, { accessToken: 'new', expiresAt: Date.now() + 60000 });
  const read = await vault.get(1);
  assert.equal(read.accessToken, 'new');
  assert.equal(read.refreshToken, 'keep-me');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('describe never returns a token value', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  await vault.set(3, { accessToken: 'AT', refreshToken: 'RT' });
  const described = JSON.stringify(await vault.describe(3));
  assert.doesNotMatch(described, /"AT"|"RT"/);
  assert.match(described, /hasAccessToken/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an undecryptable vault is moved aside, not silently emptied', async () => {
  const dir = tempDir();
  const good = new CredentialVault({ dir, cipher: testCipher() });
  await good.set(1, { accessToken: 'AT' });
  const other = {
    name: 'other',
    available: () => true,
    encrypt: testCipher().encrypt,
    decrypt: () => { throw new Error('wrong key'); }
  };
  const bad = new CredentialVault({ dir, cipher: other });
  const tokens = await bad.get(1);
  assert.equal(tokens, null);
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('undecryptable'));
  assert.equal(leftovers.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

// --------------------------------- OAuth ----------------------------------

const FAKE_ADAPTER = {
  id: PROVIDERS.DROPBOX,
  label: 'Dropbox',
  authKind: AUTH_KINDS.OAUTH,
  capabilities: [CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.DELTA],
  oauth: {
    authorizeUrl: 'https://example.invalid/authorize',
    tokenUrl: 'https://example.invalid/token',
    envVar: 'FAKE',
    label: 'Dropbox'
  }
};

test('PKCE verifier and challenge follow RFC 7636', async () => {
  const verifier = createVerifier();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  const challenge = challengeFor(verifier);
  const expected = crypto.createHash('sha256').update(verifier).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  assert.equal(challenge, expected);
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
});

test('an authorization round-trips through the loopback redirect and the token exchange', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  let tokenRequest = null;
  const tokenServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      tokenRequest = { method: req.method, headers: req.headers, body: new URLSearchParams(body) };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        access_token: 'AT', refresh_token: 'RT', expires_in: 3600, token_type: 'bearer', scope: 'files.metadata.read'
      }));
    });
  });
  const tokenBase = await listen(tokenServer);
  const adapter = { ...FAKE_ADAPTER, oauth: { ...FAKE_ADAPTER.oauth, tokenUrl: `${tokenBase}/token` } };
  const config = {
    clientFor: () => ({ clientId: 'client-1', scopes: ['files.metadata.read'], port: 0, redirectUri: 'http://127.0.0.1:0/oauth/callback' }),
    configured: () => true
  };
  // Use a real free port: the manager binds its own server, so pick one first.
  const probe = http.createServer();
  const probeBase = await listen(probe);
  const port = Number(new URL(probeBase).port);
  await close(probe);
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
  config.clientFor = () => ({ clientId: 'client-1', scopes: ['files.metadata.read'], port, redirectUri });

  const openExternal = async (urlString) => {
    const url = new URL(urlString);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('code_challenge'));
    assert.equal(url.searchParams.get('redirect_uri'), redirectUri);
    const state = url.searchParams.get('state');
    setImmediate(async () => {
      await fetch(`${redirectUri}?code=the-code&state=${encodeURIComponent(state)}`);
    });
  };
  const manager = createOAuthManager({ transport: createTransport({}), config, vault, openExternal });
  const tokens = await manager.authorize(adapter, {});
  assert.equal(tokens.accessToken, 'AT');
  assert.equal(tokens.refreshToken, 'RT');
  assert.equal(tokenRequest.method, 'POST');
  assert.equal(tokenRequest.body.get('code'), 'the-code');
  assert.equal(tokenRequest.body.get('client_id'), 'client-1');
  assert.equal(tokenRequest.body.get('code_verifier').length, 43);
  // A public client sends no secret.
  assert.equal(tokenRequest.body.get('client_secret'), null);
  await close(tokenServer);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a callback with the wrong state is refused and the browser is told', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  const probe = http.createServer();
  const probeBase = await listen(probe);
  const port = Number(new URL(probeBase).port);
  await close(probe);
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
  const config = { clientFor: () => ({ clientId: 'c', scopes: [], port, redirectUri }) };
  const openExternal = async (urlString) => {
    const url = new URL(urlString);
    // The state the provider echoed is not the state this process issued.
    setImmediate(async () => {
      const response = await fetch(`${redirectUri}?code=x&state=${encodeURIComponent('forged')}`);
      assert.equal(response.status, 400);
      assert.match(await response.text(), /did not match/);
    });
    assert.ok(url.searchParams.get('state'));
  };
  const manager = createOAuthManager({ transport: createTransport({}), config, vault, openExternal });
  await assert.rejects(() => manager.authorize(FAKE_ADAPTER, {}), (err) => {
    assert.equal(err.code, ERROR_CODES.AUTH_STATE_MISMATCH);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a provider denial becomes auth-denied with the provider description', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  const probe = http.createServer();
  const probeBase = await listen(probe);
  const port = Number(new URL(probeBase).port);
  await close(probe);
  const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
  const config = { clientFor: () => ({ clientId: 'c', scopes: [], port, redirectUri }) };
  const openExternal = async (urlString) => {
    const state = new URL(urlString).searchParams.get('state');
    setImmediate(async () => {
      await fetch(`${redirectUri}?error=access_denied&error_description=User%20said%20no&state=${encodeURIComponent(state)}`);
    });
  };
  const manager = createOAuthManager({ transport: createTransport({}), config, vault, openExternal });
  await assert.rejects(() => manager.authorize(FAKE_ADAPTER, {}), (err) => {
    assert.equal(err.code, ERROR_CODES.AUTH_DENIED);
    assert.match(err.message, /User said no/);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an unconfigured provider says so instead of opening a rejected browser tab', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  const config = { clientFor: () => null };
  const manager = createOAuthManager({
    transport: createTransport({}), config, vault, openExternal: async () => {
      throw new Error('should not open');
    }
  });
  await assert.rejects(() => manager.authorize(FAKE_ADAPTER, {}), (err) => {
    assert.equal(err.code, ERROR_CODES.NOT_CONFIGURED);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('concurrent access-token reads cause one refresh, not one per caller', async () => {
  const dir = tempDir();
  const vault = new CredentialVault({ dir, cipher: testCipher() });
  await vault.set(9, { accessToken: 'old', refreshToken: 'RT', expiresAt: Date.now() - 1000 });
  let refreshes = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/token') {
      refreshes += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'new', expires_in: 3600 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const base = await listen(server);
  const adapter = { ...FAKE_ADAPTER, oauth: { ...FAKE_ADAPTER.oauth, tokenUrl: `${base}/token` } };
  const config = { clientFor: () => ({ clientId: 'c', scopes: [] }) };
  const manager = createOAuthManager({ transport: createTransport({}), config, vault, openExternal: async () => {} });
  const tokens = await Promise.all(Array.from({ length: 8 }, () => manager.accessToken(adapter, 9)));
  assert.ok(tokens.every((token) => token === 'new'));
  assert.equal(refreshes, 1);
  await close(server);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------- repo ----------------------------------

test('the repo creates its schema additively and is idempotent', () => {
  const { store, cleanup } = testStore();
  const repo = store.cloud;
  const tables = store._db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const table of ['cloud_accounts', 'cloud_items', 'cloud_sync_runs', 'cloud_conflicts', 'cloud_duplicates', 'cloud_hashes', 'cloud_events']) {
    assert.ok(tables.includes(table), `missing ${table}`);
  }
  const cols = store._db.prepare('PRAGMA table_info(books)').all().map((row) => row.name);
  assert.ok(cols.includes('cloud_item_id'));
  assert.ok(cols.includes('cloud_account_id'));
  // A second repo on the same connection must not throw on the same DDL.
  createCloudRepo(store._db);
  cleanup();
});

test('accounts upsert by provider identity and cascade their items', () => {
  const { store, cleanup } = testStore();
  const repo = store.cloud;
  const first = repo.accounts.upsert({ provider: PROVIDERS.GOOGLE_DRIVE, externalId: 'pid-1', email: 'a@example.com' });
  const second = repo.accounts.upsert({ provider: PROVIDERS.GOOGLE_DRIVE, externalId: 'pid-1', email: 'a@example.com' });
  assert.equal(first.id, second.id);
  repo.items.upsert({ accountId: first.id, provider: PROVIDERS.GOOGLE_DRIVE, remoteId: 'file-1', name: 'a.pdf', path: '/a.pdf' });
  assert.equal(repo.items.listByAccount(first.id).length, 1);
  repo.accounts.remove(first.id);
  assert.equal(repo.items.listByAccount(first.id).length, 0);
  cleanup();
});

test('an item upsert reports changed only when a provider fact moved', () => {
  const { store, cleanup } = testStore();
  const repo = store.cloud;
  const account = repo.accounts.upsert({ provider: PROVIDERS.DROPBOX, externalId: 'dbx-1' });
  const base = { accountId: account.id, provider: PROVIDERS.DROPBOX, remoteId: 'id:1', name: 'p.pdf', path: '/p.pdf', revision: 'r1', sizeBytes: 10 };
  assert.equal(repo.items.upsert(base).created, true);
  assert.equal(repo.items.upsert(base).changed, false);
  assert.equal(repo.items.upsert({ ...base, revision: 'r2' }).changed, true);
  cleanup();
});

test('folders are preserved by path and tree() nests them', () => {
  const { store, cleanup } = testStore();
  const repo = store.cloud;
  const account = repo.accounts.upsert({ provider: PROVIDERS.DROPBOX, externalId: 'dbx-2' });
  repo.items.upsert({ accountId: account.id, provider: PROVIDERS.DROPBOX, remoteId: 'id:f', name: 'Research', path: '/Research', isFolder: true });
  repo.items.upsert({ accountId: account.id, provider: PROVIDERS.DROPBOX, remoteId: 'id:ff', name: 'Robotics', path: '/Research/Robotics', parentRemoteId: '/Research', isFolder: true });
  repo.items.upsert({ accountId: account.id, provider: PROVIDERS.DROPBOX, remoteId: 'id:d', name: 'paper.pdf', path: '/Research/Robotics/paper.pdf', parentRemoteId: '/Research/Robotics' });
  const tree = repo.items.tree(account.id);
  assert.equal(tree[0].name, 'Research');
  assert.equal(tree[0].children[0].name, 'Robotics');
  assert.equal(tree[0].children[0].children[0].name, 'paper.pdf');
  cleanup();
});

test('duplicate pairs are stored once, with the smaller id as primary', () => {
  const { store, cleanup } = testStore();
  const repo = store.cloud;
  const a = store.addBook({ title: 'A', path: '/tmp/a.pdf' });
  const b = store.addBook({ title: 'B', path: '/tmp/b.pdf' });
  repo.duplicates.upsert({ primaryBookId: b, duplicateBookId: a, reason: 'content-hash' });
  repo.duplicates.upsert({ primaryBookId: a, duplicateBookId: b, reason: 'content-hash' });
  const pairs = repo.duplicates.list();
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].primaryBookId, Math.min(a, b));
  assert.equal(repo.duplicates.map()[Math.max(a, b)], Math.min(a, b));
  cleanup();
});

// ------------------------------- indexer ----------------------------------

function fakeAccount(store, provider = PROVIDERS.GOOGLE_DRIVE) {
  return store.cloud.accounts.upsert({ provider, externalId: 'acct-1', email: 'user@example.com' });
}

test('a document item becomes a books row with cloud provenance and a synthetic path', () => {
  const { store, cleanup } = testStore();
  const account = fakeAccount(store);
  const indexer = createIndexer({ store, repo: store.cloud });
  const { item } = store.cloud.items.upsert({
    accountId: account.id,
    provider: account.provider,
    remoteId: 'file-1',
    name: 'Robotics.pdf',
    path: '/Research/Robotics/Robotics.pdf',
    sizeBytes: 1234,
    revision: 'rev-1'
  });
  const result = indexer.indexItem(item, account);
  assert.equal(result.action, 'added');
  assert.equal(result.book.title, 'Robotics');
  assert.equal(result.book.origin, 'remote');
  assert.equal(result.book.source, 'remote');
  assert.equal(result.book.remote_provider, PROVIDERS.GOOGLE_DRIVE);
  assert.equal(result.book.remote_id, 'file-1');
  assert.equal(result.book.remote_url, null);
  assert.equal(result.book.cloud_item_id, item.id);
  assert.equal(result.book.cloud_account_id, account.id);
  assert.match(result.book.path, /^cloud:\/\/google-drive\//);
  // An ordinary open of this row would try to stream; the offline copy is what
  // makes it readable, and that is the download manager's job.
  assert.equal(result.book.offline_copy_path, null);
  cleanup();
});

test('a provider rename updates an auto title but never a user title', () => {
  const { store, cleanup } = testStore();
  const account = fakeAccount(store);
  const indexer = createIndexer({ store, repo: store.cloud });
  const first = store.cloud.items.upsert({
    accountId: account.id, provider: account.provider, remoteId: 'f1', name: 'Old Name.pdf', path: '/Old Name.pdf'
  });
  const added = indexer.indexItem(first.item, account);
  const renamed = store.cloud.items.upsert({
    accountId: account.id, provider: account.provider, remoteId: 'f1', name: 'New Name.pdf', path: '/New Name.pdf'
  });
  const updated = indexer.indexItem(renamed.item, account);
  assert.equal(updated.book.title, 'New Name');
  // The user renames the book locally; a later provider rename must not undo it.
  store.updateBook(added.book.id, { title: 'My Reading Copy' });
  const renamedAgain = store.cloud.items.upsert({
    accountId: account.id, provider: account.provider, remoteId: 'f1', name: 'Third Name.pdf', path: '/Third Name.pdf'
  });
  indexer.indexItem(renamedAgain.item, account);
  assert.equal(store.getBook(added.book.id).title, 'My Reading Copy');
  cleanup();
});

test('a provider deletion keeps the book and opens a conflict instead of deleting', () => {
  const { store, cleanup } = testStore();
  const account = fakeAccount(store);
  const indexer = createIndexer({ store, repo: store.cloud });
  const added = store.cloud.items.upsert({
    accountId: account.id, provider: account.provider, remoteId: 'f2', name: 'Gone.pdf', path: '/Gone.pdf'
  });
  const indexed = indexer.indexItem(added.item, account);
  const removed = indexer.applyPage([{ remoteId: 'f2', deleted: true }], account);
  assert.equal(removed.removed, 1);
  const book = store.getBook(indexed.book.id);
  assert.ok(book, 'the book row survives a remote deletion');
  assert.equal(book.storage_status, 'missing');
  const conflicts = store.cloud.conflicts.open();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].kind, CONFLICT_KINDS.REMOTE_DELETED);
  cleanup();
});

test('folders are indexed as structure, never as books', () => {
  const { store, cleanup } = testStore();
  const account = fakeAccount(store);
  const indexer = createIndexer({ store, repo: store.cloud });
  const folder = store.cloud.items.upsert({
    accountId: account.id, provider: account.provider, remoteId: 'dir1', name: 'Research', path: '/Research', isFolder: true
  });
  const result = indexer.indexItem(folder.item, account);
  assert.equal(result.action, 'skipped');
  assert.equal(store.listAll({}).length, 0);
  cleanup();
});

// -------------------------------- dedupe ----------------------------------

test('hashFile streams a file and reports its sha256', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'x.pdf');
  fs.writeFileSync(file, '%PDF-1.7 hello');
  const out = await hashFile(file);
  const expected = crypto.createHash('sha256').update('%PDF-1.7 hello').digest('hex');
  assert.equal(out.sha256, expected);
  assert.equal(out.sizeBytes, 14);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('byte-identical local and cloud copies are recorded as one duplicate pair', async () => {
  const { store, cleanup } = testStore();
  const dir = tempDir();
  const bytes = Buffer.from('%PDF-1.7 identical');
  const localPath = path.join(dir, 'local.pdf');
  const copyPath = path.join(dir, 'cloud-copy.pdf');
  fs.writeFileSync(localPath, bytes);
  fs.writeFileSync(copyPath, bytes);

  const localId = store.addBook({ title: 'Paper', path: localPath, sizeBytes: bytes.length });
  const cloudId = store.addBook({ title: 'Paper', path: 'cloud://x', sizeBytes: bytes.length });
  store.updateBook(cloudId, { origin: 'remote', source: 'remote', offlineCopyPath: copyPath, offlineCopyBytes: bytes.length, offlineState: 'complete', remoteProvider: PROVIDERS.DROPBOX });

  const deduper = createDeduper({ store, repo: store.cloud });
  const result = await deduper.scan();
  assert.ok(result.pairs >= 1);
  const pairs = store.cloud.duplicates.list();
  assert.ok(pairs.some((pair) => pair.primaryBookId === localId && pair.duplicateBookId === cloudId));
  assert.equal(deduper.canonicalId(cloudId), localId);
  fs.rmSync(dir, { recursive: true, force: true });
  cleanup();
});

// --------------------------------- sync -----------------------------------

function fakeAdapter(overrides = {}) {
  return {
    id: PROVIDERS.GOOGLE_DRIVE,
    label: 'Google Drive',
    authKind: AUTH_KINDS.OAUTH,
    capabilities: [CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.DELTA],
    delta: true,
    oauth: { tokenUrl: 'https://invalid/token', authorizeUrl: 'https://invalid/auth', envVar: 'X', label: 'Drive' },
    async getAccount() { return { externalId: 'acct-1', email: 'u@example.com' }; },
    async listChanges(ctx) {
      await ctx.onPage([
        { provider: this.id, remoteId: 'a', name: 'A.pdf', path: '/A.pdf', isFolder: false, revision: 'r1', sizeBytes: 10 },
        { provider: this.id, remoteId: 'b', name: 'B.pdf', path: '/B.pdf', isFolder: false, revision: 'r1', sizeBytes: 20 }
      ], { page: 0 });
      return { cursor: 'cursor-1', full: true, reset: true, stopReason: 'complete', scanned: 2 };
    },
    async download() { throw new Error('not used'); },
    ...overrides
  };
}

function syncHarness(adapter) {
  const { store, cleanup } = testStore();
  const account = store.cloud.accounts.upsert({ provider: adapter.id, externalId: 'acct-1', email: 'u@example.com' });
  const oauth = { accessToken: async () => 'token' };
  const deduper = createDeduper({ store, repo: store.cloud });
  const indexer = createIndexer({ store, repo: store.cloud });
  const sync = createSyncEngine({
    store,
    repo: store.cloud,
    oauth,
    adapterFor: () => adapter,
    indexer,
    deduper
  });
  return { store, account, sync, cleanup };
}

test('a complete run advances the cursor and indexes every document', async () => {
  const { store, account, sync, cleanup } = syncHarness(fakeAdapter());
  const result = await sync.syncAccount(account, { kind: 'full' });
  assert.equal(result.status, SYNC_STATUS.OK);
  assert.equal(result.counts.added, 2);
  assert.equal(store.cloud.accounts.get(account.id).cursor, 'cursor-1');
  assert.equal(store.listAll({}).length, 2);
  cleanup();
});

test('a partial run does not move the cursor, so nothing is skipped', async () => {
  const adapter = fakeAdapter({
    async listChanges(ctx) {
      await ctx.onPage([{ provider: this.id, remoteId: 'a', name: 'A.pdf', path: '/A.pdf', isFolder: false, revision: 'r1' }], { page: 0 });
      return { cursor: 'cursor-partial', full: true, reset: true, stopReason: 'time-limit', scanned: 1 };
    }
  });
  const { store, account, sync, cleanup } = syncHarness(adapter);
  const result = await sync.syncAccount(account, { kind: 'full' });
  assert.equal(result.status, SYNC_STATUS.PARTIAL);
  assert.equal(store.cloud.accounts.get(account.id).cursor, null);
  assert.equal(store.listAll({}).length, 1);
  cleanup();
});

test('an auth failure marks the account expired and does not retry automatically', async () => {
  const adapter = fakeAdapter({
    async listChanges() {
      throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'Needs reconnect');
    }
  });
  const { store, account, sync, cleanup } = syncHarness(adapter);
  const oauth = { accessToken: async () => { throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'Needs reconnect'); } };
  const sync2 = createSyncEngine({
    store, repo: store.cloud, oauth,
    adapterFor: () => adapter,
    indexer: createIndexer({ store, repo: store.cloud }),
    deduper: createDeduper({ store, repo: store.cloud })
  });
  await assert.rejects(() => sync2.syncAccount(account, { kind: 'full' }), (err) => err.code === ERROR_CODES.AUTH_REQUIRED);
  const after = store.cloud.accounts.get(account.id);
  assert.equal(after.status, 'expired');
  assert.ok(after.lastError);
  const runs = store.cloud.runs.list(account.id);
  assert.equal(runs[0].status, 'failed');
  assert.equal(runs[0].stopReason, 'auth');
  cleanup();
});

test('two concurrent syncs of one account share one run', async () => {
  let calls = 0;
  const adapter = fakeAdapter({
    async listChanges(ctx) {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { cursor: 'c', full: true, reset: true, stopReason: 'complete', scanned: 0 };
    }
  });
  const { account, sync, cleanup } = syncHarness(adapter);
  await Promise.all([sync.syncAccount(account, { kind: 'full' }), sync.syncAccount(account, { kind: 'full' })]);
  assert.equal(calls, 1);
  cleanup();
});

// --------------------------------- graph ----------------------------------

test('the unified graph joins a local paper and a Drive paper through a shared author', () => {
  const { store, cleanup } = testStore();
  const localId = store.addBook({ title: 'Robotics', author: 'Ada Lovelace', path: '/tmp/l.pdf' });
  const cloudId = store.addBook({ title: 'Control Theory', author: 'Ada Lovelace', path: 'cloud://drive/x' });
  store.updateBook(localId, { subject: 'Robotics' });
  store.updateBook(cloudId, {
    origin: 'remote', source: 'remote',
    remoteProvider: PROVIDERS.GOOGLE_DRIVE,
    cloudAccountId: 1, cloudItemId: 1, subject: 'Robotics'
  });
  const graph = createGraphData({ store, repo: store.cloud });
  const data = graph.build({ scope: 'all' });
  assert.equal(data.nodes.length, 2);
  const authorEdge = data.edges.find((edge) => edge.kind === 'author');
  assert.ok(authorEdge, 'shared author must produce an edge');
  assert.equal(authorEdge.origin, 'integration');
  assert.deepEqual(authorEdge.evidence, { author: 'ada lovelace' });
  const node = data.nodes.find((entry) => entry.bookId === cloudId);
  assert.equal(node.origin, 'cloud');
  assert.equal(node.source, PROVIDERS.GOOGLE_DRIVE);
  assert.equal(data.stats.cloud, 1);
  assert.equal(data.stats.local, 1);
  cleanup();
});

test('the graph shows one node for a document that exists locally and in the cloud', () => {
  const { store, cleanup } = testStore();
  const localId = store.addBook({ title: 'Same Paper', author: 'Ada Lovelace', path: '/tmp/paper.pdf' });
  const cloudId = store.addBook({ title: 'Same Paper', author: 'Ada Lovelace', path: 'cloud://drive/p' });
  store.updateBook(cloudId, {
    origin: 'remote', source: 'remote',
    remoteProvider: PROVIDERS.GOOGLE_DRIVE,
    cloudAccountId: 1, cloudItemId: 1
  });
  store.cloud.duplicates.upsert({
    primaryBookId: localId,
    duplicateBookId: cloudId,
    reason: 'sha256',
    confidence: 1
  });
  const data = createGraphData({ store, repo: store.cloud }).build({ scope: 'all' });
  assert.equal(data.nodes.length, 1, 'one document must not become two nodes');
  const node = data.nodes[0];
  assert.equal(node.bookId, localId);
  assert.equal(node.sources.length, 2);
  assert.deepEqual(node.sources.map((copy) => copy.source).sort(), ['google-drive', 'local']);
  assert.equal(node.duplicateCount, 1);
  assert.equal(data.stats.duplicatePairs, 1);
  assert.equal(data.edges.filter((edge) => edge.from === edge.to).length, 0);
  // The Cloud graph alone has no local row to collapse into, so the Drive copy
  // stays a node rather than disappearing.
  const cloudOnly = createGraphData({ store, repo: store.cloud }).build({ scope: 'cloud' });
  assert.equal(cloudOnly.nodes.length, 1);
  assert.equal(cloudOnly.nodes[0].bookId, cloudId);
  cleanup();
});

// ---------------------------------- ipc -----------------------------------

test('IPC handlers return envelopes and keep the error code', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const fakeService = {
    status: () => ({ ok: true }),
    connect: async () => { throw new CloudError(ERROR_CODES.NOT_CONFIGURED, 'No client id'); }
  };
  for (const method of Object.values(CHANNELS)) {
    if (!fakeService[method]) fakeService[method] = async () => null;
  }
  const ipc = registerCloudIpc({ ipcMain, service: fakeService, broadcast: () => {} });
  assert.ok(ipc.channels.includes('cloud:status'));
  const ok = await handlers.get('cloud:status')({}, {});
  assert.equal(ok.ok, true);
  const bad = await handlers.get('cloud:connect')({}, { provider: 'dropbox' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, ERROR_CODES.NOT_CONFIGURED);
});

test('the renderer bridge unwraps data and turns envelopes into coded errors', async () => {
  const invoke = async (channel) => (channel === 'cloud:status'
    ? { ok: true, data: { accounts: [] } }
    : { ok: false, error: { code: ERROR_CODES.AUTH_REQUIRED, message: 'Reconnect', status: 401, retryable: false } });
  const bridge = createCloudBridge({ invoke, on: () => {}, removeListener: () => {} });
  assert.deepEqual(await bridge.status(), { accounts: [] });
  await assert.rejects(() => bridge.connect({ provider: 'dropbox' }), (err) => {
    assert.equal(err.code, ERROR_CODES.AUTH_REQUIRED);
    assert.equal(err.status, 401);
    return true;
  });
});

test('the bridge exposes operations only, never a generic invoke', () => {
  const bridge = createCloudBridge({ invoke: async () => ({ ok: true, data: null }), on: () => {}, removeListener: () => {} });
  assert.equal(typeof bridge.invoke, 'undefined');
  assert.equal(typeof bridge.status, 'function');
  assert.equal(typeof bridge.onEvent, 'function');
  assert.deepEqual(Object.keys(bridge).sort(), Object.values(METHODS).concat('onEvent').sort());
});

// -------------------------------- service ---------------------------------

test('the service status carries account facts and no token material', async () => {
  const { store, cleanup } = testStore();
  const userData = tempDir();
  const service = createCloudService({
    store,
    userData,
    openExternal: async () => {},
    autoSync: false,
    log: () => {}
  });
  const status = service.status();
  assert.equal(status.accounts.length, 0);
  assert.equal(status.security.tokensExposedToRenderer, false);
  assert.ok(Array.isArray(status.providers) && status.providers.length === 4);
  assert.ok(status.configuration.every((entry) => typeof entry.configured === 'boolean'));
  const serialised = JSON.stringify(status);
  assert.doesNotMatch(serialised, /accessToken|refreshToken/);
  service.stop();
  fs.rmSync(userData, { recursive: true, force: true });
  cleanup();
});
