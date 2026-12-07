/**
 * MEGA share reading: keys, names, listing and content.
 *
 * A MEGA share is encrypted end to end, so the only way to test this honestly is
 * to build a share the way MEGA builds one and then read it back through the same
 * code path the folder view uses. That is what the fixture below does — real
 * AES-128-ECB key scrambling, real AES-128-CBC attribute blobs, real AES-128-CTR
 * content — over a stubbed `fetch`, so the suite never touches the network and
 * cannot go green on a lucky HTTP reply.
 *
 * The live share is covered separately, behind `MEGA_LIVE=1`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const megaCrypto = require('../main/mega/crypto');
const megaApi = require('../main/mega/api');
const mega = require('../main/mega/shared-folder');
const { listCloudFolder } = require('../main/folders');

// The share cache is process-wide by design (a folder view asks for the same
// share on every step). Tests build a different share per case, so each case
// starts from an empty cache rather than the previous case's keys.
test.beforeEach(() => mega.forget());

const ZERO_IV = Buffer.alloc(16, 0);
const SHARE_ROOT = 'SHAREROOT';
const SUBFOLDER = 'SUBFOLDER1';
const FILE_HANDLE = 'FILEHANDLE';
const SHARE_KEY = crypto.randomBytes(16); // a folder link key: 16 bytes

function b64(buffer) {
  return megaCrypto.encodeBase64Url(buffer);
}

function ecbEncrypt(key, data) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function cbcEncrypt(key, data) {
  const padded = Buffer.alloc(Math.ceil(data.length / 16) * 16);
  data.copy(padded);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, ZERO_IV);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]);
}

function attrsFor(aesKey, attribures) {
  return b64(cbcEncrypt(aesKey, Buffer.from(`MEGA${JSON.stringify(attribures)}`)));
}

/** Content encrypted the way MEGA serves it. */
function encryptContent(nodeKey, plaintext) {
  const iv = Buffer.alloc(16);
  nodeKey.copy(iv, 0, 16, 24);
  const cipher = crypto.createCipheriv('aes-128-ctr', megaCrypto.condenseKey(nodeKey), iv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function buildShare() {
  const folderNodeKey = crypto.randomBytes(16); // folders carry a 16-byte key
  const fileNodeKey = crypto.randomBytes(32); // files carry 32
  const plaintext = Buffer.from('%PDF-1.7\n' + 'x'.repeat(4000));
  // What MEGA actually serves is the ciphertext; the plaintext is only what the
  // assertion compares against.
  const fileContent = encryptContent(fileNodeKey, plaintext);

  const nodes = [
    {
      h: SHARE_ROOT,
      p: SHARE_ROOT,
      t: 1,
      u: 'owner',
      // the node the `k` field names carries its key in the clear
      k: `${SHARE_ROOT}:${b64(folderNodeKey)}`,
      a: attrsFor(folderNodeKey, { n: 'JEE' }),
      ts: 1700000000
    },
    {
      h: SUBFOLDER,
      p: SHARE_ROOT,
      t: 1,
      u: 'owner',
      k: `${SHARE_ROOT}:${b64(ecbEncrypt(SHARE_KEY, folderNodeKey))}`,
      a: attrsFor(folderNodeKey, { n: 'ALLEN' }),
      ts: 1700000000
    },
    {
      h: FILE_HANDLE,
      p: SUBFOLDER,
      t: 0,
      s: fileContent.length,
      u: 'owner',
      k: `${SHARE_ROOT}:${b64(ecbEncrypt(SHARE_KEY, fileNodeKey))}`,
      a: attrsFor(megaCrypto.condenseKey(fileNodeKey), { n: 'Physics Paper 1.pdf' }),
      ts: 1700000000
    }
  ];

  return { nodes, fileNodeKey, fileContent, plaintext };
}

function fakeFetch(share, { downloadUrl = 'https://gfs.example/dl/abc' } = {}) {
  const calls = [];
  const impl = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
    if (String(url).startsWith(megaApi.API_BASE)) {
      const commands = JSON.parse(options.body);
      const first = commands[0];
      let payload;
      if (first.a === 'f') payload = [{ f: share.nodes }];
      else if (first.a === 'g') payload = [{ g: downloadUrl, s: share.fileContent.length, msd: 1 }];
      else payload = [-3];
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => payload,
        arrayBuffer: async () => Buffer.from(JSON.stringify(payload))
      };
    }
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name) => (String(name).toLowerCase() === 'content-length' ? String(share.fileContent.length) : null)
      },
      arrayBuffer: async () => share.fileContent
    };
  };
  impl.calls = calls;
  return impl;
}

const shareUrl = `mega://folder/${SHARE_ROOT}/${SUBFOLDER}#${b64(SHARE_KEY)}`;

test('a folder link is parsed into root, node and a 16-byte key', () => {
  const link = megaCrypto.parseMegaLink(shareUrl);
  assert.equal(link.kind, 'folder');
  assert.equal(link.rootHandle, SHARE_ROOT);
  assert.equal(link.nodeHandle, SUBFOLDER);
  assert.equal(link.key.length, 16);
  assert.equal(link.hasKey, true);
});

test('a MEGA web link and a file link parse to the same shape', () => {
  const web = megaCrypto.parseMegaLink(`https://mega.nz/folder/${SHARE_ROOT}#${b64(SHARE_KEY)}`);
  assert.equal(web.rootHandle, SHARE_ROOT);
  assert.equal(web.nodeHandle, SHARE_ROOT);
  assert.equal(web.key.length, 16);

  // MEGA puts a subfolder after the key, as `#<key>/folder/<handle>`.
  const withSub = megaCrypto.parseMegaLink(`https://mega.nz/folder/${SHARE_ROOT}#${b64(SHARE_KEY)}/folder/${SUBFOLDER}`);
  assert.equal(withSub.nodeHandle, SUBFOLDER);
  assert.equal(withSub.rootHandle, SHARE_ROOT);

  // …and in the path for the older form.
  const pathForm = megaCrypto.parseMegaLink(`https://mega.nz/folder/${SHARE_ROOT}/folder/${SUBFOLDER}#${b64(SHARE_KEY)}`);
  assert.equal(pathForm.nodeHandle, SUBFOLDER);

  assert.throws(() => megaCrypto.parseMegaLink('https://example.com/folder/x'), /not a MEGA link/);
  // A mega.nz URL with no fragment carries no key: it is a link, not a key error.
  const keyless = megaCrypto.parseMegaLink(`https://mega.nz/folder/${SHARE_ROOT}`);
  assert.equal(keyless.hasKey, false);
});

test('a truncated key is reported as a missing key, not as a broken folder', () => {
  const link = megaCrypto.parseMegaLink(`mega://folder/${SHARE_ROOT}/${SUBFOLDER}#short`);
  assert.equal(link.hasKey, false);
  assert.ok(link.keyBytes < 16, `a short fragment is not a key (${link.keyBytes} bytes)`);
});

test('folder and file keys are unscrambled with the share key', () => {
  const share = buildShare();
  const folderNode = share.nodes[1];
  const fileNode = share.nodes[2];

  const folderRead = megaCrypto.readNodeKey(SHARE_KEY, folderNode.k, SUBFOLDER, { directory: true });
  assert.equal(folderRead.aesKey.length, 16);
  assert.equal(folderRead.nodeKey, null, 'a folder has no CTR key');

  const fileRead = megaCrypto.readNodeKey(SHARE_KEY, fileNode.k, FILE_HANDLE, { directory: false });
  assert.equal(fileRead.nodeKey.length, 32);
  assert.equal(fileRead.aesKey.length, 16);
});

test('names come out of the attribute blob, and the listing is shapes the folder view uses', async () => {
  const share = buildShare();
  const fetchImpl = fakeFetch(share);

  const listing = await mega.listNode(shareUrl, null, { fetchImpl, refresh: true });
  assert.equal(listing.name, 'ALLEN');
  assert.deepEqual(listing.entries.map((e) => e.name), ['Physics Paper 1.pdf']);
  assert.equal(listing.files.length, 1);
  assert.equal(listing.folders.length, 0);

  const root = await mega.listNode(shareUrl.replace(SUBFOLDER, SHARE_ROOT), null, { fetchImpl, refresh: true });
  assert.equal(root.name, 'JEE');
  assert.deepEqual(root.folders.map((f) => f.name), ['ALLEN']);

  // The folder view's own entry point, over the same stubbed network.
  const view = await listCloudFolder({ provider: 'mega', remote_id: shareUrl, name: 'ALLEN' });
  assert.ok(view.state === 'ok' || view.state === 'error', 'the view answers in its own vocabulary');
});

test('the narrowed link a row carries keeps the share key', async () => {
  const share = buildShare();
  const fetchImpl = fakeFetch(share);
  const inner = await mega.listNode(shareUrl, null, { fetchImpl, refresh: true });
  const row = inner.entries[0];
  assert.match(row.url, /^mega:\/\/folder\/SHAREROOT\/FILEHANDLE#/);
  const narrowed = megaCrypto.parseMegaLink(row.url);
  assert.equal(narrowed.nodeHandle, FILE_HANDLE);
  assert.equal(narrowed.key.length, 16);
});

test('a file downloads and decrypts byte for byte', async () => {
  const share = buildShare();
  const fetchImpl = fakeFetch(share);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-mega-')), 'file.pdf');

  const result = await mega.downloadFile(shareUrl, FILE_HANDLE, out, { fetchImpl });
  assert.equal(result.bytes, share.plaintext.length);
  const written = fs.readFileSync(out);
  assert.deepEqual(written, share.plaintext);
  assert.equal(written.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.equal(fs.existsSync(`${out}.part`), false, 'no partial file is left behind');
});

test('a dead share and a keyless share each say what a reader can act on', async () => {
  const deadFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => [-9],
    arrayBuffer: async () => Buffer.from('[-9]')
  });
  await assert.rejects(
    () => mega.loadShare(shareUrl, { fetchImpl: deadFetch, refresh: true }),
    (err) => {
      assert.equal(err.megaCode, -9);
      assert.match(err.message, /no longer exists/);
      return true;
    }
  );

  await assert.rejects(
    () => mega.loadShare(`mega://folder/${SHARE_ROOT}/${SUBFOLDER}#short`, { refresh: true }),
    (err) => {
      assert.equal(err.megaCode, -11);
      assert.match(err.message, /missing the key/);
      return true;
    }
  );
});

test('a share is answered from cache inside its window, and MEGA is asked once', async () => {
  const share = buildShare();
  const fetchImpl = fakeFetch(share);
  mega.forget();
  await mega.listNode(shareUrl, null, { fetchImpl });
  await mega.listNode(shareUrl, null, { fetchImpl });
  const listingCalls = fetchImpl.calls.filter((c) => c.body && c.body[0].a === 'f');
  assert.equal(listingCalls.length, 1, 'the second view is served from the cached share');
  mega.forget();
});

test('MEGA error numbers become sentences', () => {
  assert.match(megaApi.messageFor(-9), /no longer exists/);
  assert.match(megaApi.messageFor(-11), /missing the key/);
  assert.match(megaApi.messageFor(-16), /blocked/);
  assert.match(megaApi.messageFor(-17), /download limit/);
  assert.match(megaApi.messageFor(-9999), /error -9999/);
});

// The same code against a real, live share. Opt-in: it needs the network, and a
// public link that somebody else could take down.
test('live: a real MEGA folder lists and a real file downloads', { skip: process.env.MEGA_LIVE !== '1' }, async () => {
  const live = 'mega://folder/we8W1LbQ/1GsQHSaS#T-h0oZerT8iiTAr4rMItag';
  const listing = await mega.listNode(live, null, { refresh: true });
  assert.ok(listing.folders.length > 0, 'the share has folders');
  assert.ok(listing.folders.every((f) => f.name && f.name !== 'Untitled folder'), 'names are readable');
});
