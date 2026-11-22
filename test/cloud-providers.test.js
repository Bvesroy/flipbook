// test/cloud-providers.test.js
// The four provider adapters, driven against real HTTP servers and a real
// filesystem, not against stubbed methods.
//
// Each adapter hardcodes its production API host because that is what ships.
// The test rewrites those hosts to a loopback server, which keeps the adapter's
// actual wire handling — query strings, pagination, headers, redirects, error
// bodies — under test while keeping the suite offline and credential-free.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createTransport } = require('../main/cloud/transport');
const { ERROR_CODES } = require('../main/cloud/constants');
const googleDrive = require('../main/cloud/providers/google-drive');
const dropbox = require('../main/cloud/providers/dropbox');
const oneDrive = require('../main/cloud/providers/onedrive');
const icloud = require('../main/cloud/providers/icloud');
const { assignPaths, normalizeItem } = require('../main/cloud/providers/base');

const PROVIDER_HOSTS = {
  'https://www.googleapis.com/drive/v3': '/drive/v3',
  'https://www.googleapis.com/upload/drive/v3': '/upload/v3',
  'https://api.dropboxapi.com/2': '/dbx/2',
  'https://content.dropboxapi.com/2': '/dbx-content/2',
  'https://graph.microsoft.com/v1.0': '/graph/v1.0'
};

function rewrite(url, base) {
  for (const [prefix, route] of Object.entries(PROVIDER_HOSTS)) {
    if (url.startsWith(prefix)) return `${base}${route}${url.slice(prefix.length)}`;
  }
  return url;
}

/** A loopback server plus a transport whose URLs point at it. */
async function serve(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
      bodyJson: null
    };
    try { entry.bodyJson = entry.body ? JSON.parse(entry.body) : null; } catch (_) { entry.bodyJson = null; }
    // Handlers read the parsed body off the request, like a framework would.
    req.bodyJson = entry.bodyJson;
    requests.push(entry);
    try {
      await handler(req, res, entry);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // A failed assertion must not leave the listener holding the event loop.
  server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  const inner = createTransport({ log: () => {}, attempts: 1 });
  const transport = {
    request: (url, options) => inner.request(rewrite(url, base), options),
    stream: (url, options) => inner.stream(rewrite(url, base), options),
    redactUrl: inner.redactUrl
  };
  return {
    base,
    requests,
    transport,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function collect(run) {
  const pages = [];
  const result = await run((items, meta) => { pages.push({ items, meta }); });
  return { ...result, pages, items: pages.flatMap((page) => page.items) };
}

// ---------------------------------------------------------------------------
// Shared path assignment
// ---------------------------------------------------------------------------

test('assignPaths keeps the provider folder structure and flags orphans', () => {
  const items = [
    normalizeItem('google-drive', { remoteId: 'f1', name: 'Research', isFolder: true, parentRemoteId: null }),
    normalizeItem('google-drive', { remoteId: 'f2', name: 'Robotics', isFolder: true, parentRemoteId: 'f1' }),
    normalizeItem('google-drive', { remoteId: 'd1', name: 'paper.pdf', parentRemoteId: 'f2' }),
    normalizeItem('google-drive', { remoteId: 'x1', name: 'orphan.pdf', parentRemoteId: 'missing' })
  ];
  const [research, robotics, paper, orphan] = assignPaths(items);
  assert.equal(research.path, '/Research');
  assert.equal(robotics.path, '/Research/Robotics');
  assert.equal(paper.path, '/Research/Robotics/paper.pdf');
  assert.equal(orphan.path, '/orphan.pdf');
  assert.equal(orphan.pathIncomplete, true);
});

// ---------------------------------------------------------------------------
// Google Drive
// ---------------------------------------------------------------------------

test('Google Drive: full listing walks folders, skips Docs and shortcuts, keeps md5 kind', async () => {
  const server = await serve((req, res) => {
    if (req.url.startsWith('/drive/v3/about')) {
      return json(res, 200, { user: { displayName: 'Ada', emailAddress: 'ada@example.com', permissionId: 'p-1' } });
    }
    if (req.url.startsWith('/drive/v3/changes/getStartPageToken')) {
      return json(res, 200, { startPageToken: 'token-1' });
    }
    if (req.url.startsWith('/drive/v3/files?')) {
      assert.match(req.url, /q=trashed[+%20]*(%3D|=)[+%20]*false/);
      return json(res, 200, {
        files: [
          { id: 'f1', name: 'Research', mimeType: 'application/vnd.google-apps.folder' },
          { id: 'd1', name: 'paper.pdf', mimeType: 'application/pdf', size: '120', parents: ['f1'], md5Checksum: 'abc', modifiedTime: '2024-01-01T00:00:00Z' },
          { id: 'g1', name: 'Notes', mimeType: 'application/vnd.google-apps.document', parents: ['f1'] },
          { id: 's1', name: 'Shortcut', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'd9' } },
          { id: 'i1', name: 'cover.png', mimeType: 'image/png', parents: ['f1'] }
        ]
      });
    }
    return json(res, 404, { error: { code: 404 } });
  });
  const ctx = { transport: server.transport, accessToken: 'secret-token', onPage: async () => {} };
  const account = await googleDrive.getAccount(ctx);
  assert.equal(account.email, 'ada@example.com');

  const run = await collect((onPage) => googleDrive.listChanges({ ...ctx, onPage }));
  assert.equal(run.cursor, 'token-1');
  assert.equal(run.full, true);
  assert.equal(run.stopReason, 'complete');
  const byId = Object.fromEntries(run.items.map((item) => [item.remoteId, item]));
  assert.deepEqual(Object.keys(byId).sort(), ['d1', 'f1']);
  assert.equal(byId.d1.path, '/Research/paper.pdf');
  assert.equal(byId.d1.providerHashKind, 'md5');
  assert.equal(byId.f1.isFolder, true);
  // The token travelled in a header, never in the query string.
  assert.equal(server.requests.every((request) => !request.url.includes('secret-token')), true);
  await server.close();
});

test('Google Drive: incremental feed reports removals and advances to the new start token', async () => {
  const server = await serve((req, res) => {
    assert.match(req.url, /includeRemoved=true/);
    return json(res, 200, {
      changes: [
        { fileId: 'gone', removed: true },
        { fileId: 'd1', file: { id: 'd1', name: 'paper.pdf', mimeType: 'application/pdf', size: '120', parents: ['f1'] } }
      ],
      newStartPageToken: 'token-2'
    });
  });
  const run = await collect((onPage) => googleDrive.listChanges({
    transport: server.transport, accessToken: 't', cursor: 'token-1', onPage
  }));
  assert.equal(run.cursor, 'token-2');
  assert.equal(run.full, false);
  assert.deepEqual(run.items.find((item) => item.deleted), { remoteId: 'gone', deleted: true });
  assert.equal(run.items.find((item) => item.remoteId === 'd1').path, '/paper.pdf');
  await server.close();
});

test('Google Drive: a 403 rate limit becomes a retryable RATE_LIMITED, a permission 403 does not', async () => {
  let reason = 'rateLimitExceeded';
  const server = await serve((req, res) => json(res, 403, {
    error: { code: 403, message: 'nope', errors: [{ reason }] }
  }));
  await assert.rejects(
    () => googleDrive.getAccount({ transport: server.transport, accessToken: 't' }),
    (err) => err.code === ERROR_CODES.RATE_LIMITED && err.retryable === true
  );
  reason = 'insufficientFilePermissions';
  await assert.rejects(
    () => googleDrive.getAccount({ transport: server.transport, accessToken: 't' }),
    (err) => err.code === ERROR_CODES.PERMISSION_DENIED
  );
  await server.close();
});

// ---------------------------------------------------------------------------
// Dropbox
// ---------------------------------------------------------------------------

test('Dropbox: list_folder + continue pages, deletions by path, own hash kind', async () => {
  const server = await serve((req, res) => {
    if (req.url === '/dbx/2/files/list_folder') {
      assert.equal(req.bodyJson.include_deleted, true);
      return json(res, 200, {
        entries: [
          { '.tag': 'folder', id: 'id:f1', name: 'Research', path_lower: '/research', path_display: '/Research' },
          { '.tag': 'file', id: 'id:d1', name: 'paper.pdf', path_lower: '/research/paper.pdf', path_display: '/Research/paper.pdf', size: 120, content_hash: 'hash-1', rev: 'r1' },
          { '.tag': 'file', id: 'id:n1', name: 'note.paper', path_lower: '/note.paper', path_display: '/note.paper', size: 10 }
        ],
        cursor: 'c1',
        has_more: true
      });
    }
    if (req.url === '/dbx/2/files/list_folder/continue') {
      assert.equal(req.bodyJson.cursor, 'c1');
      return json(res, 200, {
        entries: [
          { '.tag': 'deleted', name: 'old.pdf', path_lower: '/old.pdf', path_display: '/Old.pdf' }
        ],
        cursor: 'c2',
        has_more: false
      });
    }
    return json(res, 404, { error_summary: 'not_found/' });
  });
  const run = await collect((onPage) => dropbox.listChanges({
    transport: server.transport, accessToken: 't', onPage
  }));
  assert.equal(run.cursor, 'c2');
  assert.equal(run.full, true);
  const live = run.items.filter((item) => !item.deleted);
  assert.deepEqual(live.map((item) => item.path).sort(), ['/Research', '/Research/paper.pdf']);
  assert.equal(live.find((item) => item.remoteId === 'id:d1').providerHashKind, 'dropbox-content-hash');
  assert.deepEqual(run.items.find((item) => item.deleted), { remoteId: null, deleted: true, path: '/Old.pdf' });
  await server.close();
});

test('Dropbox: a 409 out-of-space is QUOTA, not a retry loop', async () => {
  const server = await serve((req, res) => json(res, 409, {
    error_summary: 'insufficient_space/', error: { '.tag': 'insufficient_space' }
  }));
  await assert.rejects(
    () => dropbox.listChanges({ transport: server.transport, accessToken: 't', onPage: async () => {} }),
    (err) => err.code === ERROR_CODES.QUOTA
  );
  await server.close();
});

// ---------------------------------------------------------------------------
// OneDrive
// ---------------------------------------------------------------------------

test('OneDrive: delta pages follow nextLink, deletions arrive as facets, deltaLink becomes the cursor', async () => {
  const server = await serve((req, res) => {
    if (req.url.startsWith('/graph/v1.0/me/drive/root/delta') && !req.url.includes('page=2')) {
      return json(res, 200, {
        value: [
          { id: 'f1', name: 'Research', folder: {}, parentReference: { id: 'root', path: '/drive/root:' } },
          { id: 'd1', name: 'paper.pdf', size: 120, file: { mimeType: 'application/pdf', hashes: { sha1Hash: 'SHA1' } }, parentReference: { id: 'f1', path: '/drive/root:/Research' } }
        ],
        '@odata.nextLink': `${server.base}/graph/v1.0/me/drive/root/delta?page=2`
      });
    }
    if (req.url.includes('page=2')) {
      return json(res, 200, {
        value: [{ id: 'gone', deleted: { state: 'deleted' } }],
        '@odata.deltaLink': `${server.base}/graph/v1.0/me/drive/root/delta?token=final`
      });
    }
    return json(res, 404, {});
  });
  const run = await collect((onPage) => oneDrive.listChanges({
    transport: server.transport, accessToken: 't', onPage
  }));
  assert.equal(run.cursor, `${server.base}/graph/v1.0/me/drive/root/delta?token=final`);
  assert.equal(run.full, true);
  const live = run.items.filter((item) => !item.deleted);
  assert.equal(live.find((item) => item.remoteId === 'd1').path, '/Research/paper.pdf');
  assert.equal(live.find((item) => item.remoteId === 'd1').providerHash, 'SHA1');
  assert.deepEqual(run.items.find((item) => item.deleted), { remoteId: 'gone', deleted: true });
  await server.close();
});

test('OneDrive: a download redirect is fetched without the bearer token', async () => {
  const server = await serve((req, res) => {
    if (req.url === '/graph/v1.0/me/drive/items/d1/content') {
      res.writeHead(302, { location: `${server.base}/download/d1?sig=abc` });
      return res.end();
    }
    if (req.url.startsWith('/download/d1')) {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(Buffer.byteLength('%PDF-1.7 test')) });
      return res.end('%PDF-1.7 test');
    }
    return json(res, 404, {});
  });
  const result = await oneDrive.download(
    { transport: server.transport, accessToken: 'secret-token' },
    { remoteId: 'd1', sizeBytes: 14 }
  );
  const chunks = [];
  for await (const chunk of result.stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), '%PDF-1.7 test');
  const second = server.requests.find((request) => request.url.startsWith('/download/d1'));
  assert.equal(second.headers.authorization, undefined);
  const first = server.requests.find((request) => request.url.endsWith('/content'));
  assert.equal(first.headers.authorization, 'Bearer secret-token');
  if (result.dispose) result.dispose();
  await server.close();
});

// ---------------------------------------------------------------------------
// iCloud Drive
// ---------------------------------------------------------------------------

test('iCloud: local tree, placeholder decoding, ignored names, deletion by manifest', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-icloud-'));
  await fsp.mkdir(path.join(root, 'Research', 'Robotics'), { recursive: true });
  await fsp.writeFile(path.join(root, 'Research', 'Robotics', 'paper.pdf'), '%PDF-1.7 local');
  await fsp.writeFile(path.join(root, 'Research', '.Hidden.pdf.icloud'), 'placeholder');
  await fsp.writeFile(path.join(root, '.DS_Store'), 'x');
  await fsp.writeFile(path.join(root, 'notes.txt'), 'not a document');
  await fsp.symlink('/etc/passwd', path.join(root, 'escape.pdf'));

  const ctx = (cursor) => ({
    transport: { request: async () => { throw new Error('iCloud must not use HTTP'); } },
    accessToken: null,
    account: { rootPath: root },
    cursor,
    onPage: async () => {}
  });

  const first = await collect((onPage) => icloud.listChanges({ ...ctx(null), onPage }));
  const paths = first.items.map((item) => item.path).sort();
  assert.deepEqual(paths, [
    '/Research',
    '/Research/Hidden.pdf',
    '/Research/Robotics',
    '/Research/Robotics/paper.pdf'
  ]);
  const placeholder = first.items.find((item) => item.name === 'Hidden.pdf');
  assert.equal(placeholder.sizeBytes, null);
  assert.equal(placeholder.raw.placeholder, true);
  assert.equal(first.full, true);
  assert.equal(first.reset, true);

  // Second run with the manifest cursor: unchanged files are not re-emitted,
  // and a removed file is reported as a deletion.
  const second = await collect((onPage) => icloud.listChanges({ ...ctx(first.cursor), onPage }));
  // Folders and placeholders are re-emitted on purpose: a folder can gain a
  // child, and a placeholder must be able to flip to downloaded the moment
  // Finder materialises it. An unchanged, downloadable document must not be.
  const reemittedDocuments = second.items.filter((item) => !item.deleted && !item.isFolder && !(item.raw && item.raw.placeholder));
  assert.deepEqual(reemittedDocuments, []);
  assert.equal(second.items.some((item) => item.raw && item.raw.placeholder), true);
  await fsp.rm(path.join(root, 'Research', 'Robotics', 'paper.pdf'));
  const third = await collect((onPage) => icloud.listChanges({ ...ctx(second.cursor), onPage }));
  assert.equal(third.items.find((item) => item.deleted)?.path, '/Research/Robotics/paper.pdf');

  await fsp.rm(root, { recursive: true, force: true });
});

test('iCloud: downloading a placeholder fails with a message naming Finder, never fake bytes', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-icloud-'));
  await fsp.writeFile(path.join(root, '.Hidden.pdf.icloud'), 'placeholder');
  await assert.rejects(
    () => icloud.download(
      { account: { rootPath: root }, transport: {} },
      { remoteId: 'path:Hidden.pdf', path: '/Hidden.pdf', raw: { relative: 'Hidden.pdf' } }
    ),
    (err) => err.code === ERROR_CODES.NO_BYTES && /Finder/i.test(err.message)
  );
  assert.equal(fs.existsSync(path.join(root, 'Hidden.pdf')), false);
  await fsp.rm(root, { recursive: true, force: true });
});
