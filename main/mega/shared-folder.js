/* ============================================================================
   A MEGA folder share, read the way Flipbook's folder view needs it.

   One request brings the whole share back — MEGA returns every node with its
   parent handle, so the tree is assembled locally instead of walking folder by
   folder. Listing a subfolder is then a filter, and the names come from the
   attribute blobs decrypted with each node's own key.

   The share is cached briefly: a folder view asks for the same share on every
   navigation step and a refresh, and MEGA rate limits (`-4`) long before a
   person notices.
   ========================================================================== */

const path = require('node:path');
const fs = require('node:fs');

const api = require('./api');
const {
  parseMegaLink,
  readNodeKey,
  decryptAttributes,
  createDecryptor
} = require('./crypto');

const SHARE_TTL_MS = 5 * 60 * 1000;
const shares = new Map(); // cacheKey -> { at, share }

function cacheKey(link) {
  return `${link.rootHandle}/${link.nodeHandle}/${link.key ? link.key.toString('hex') : 'nokey'}`;
}

/** Read a share (cached for a few minutes). */
async function loadShare(remoteId, { refresh = false, fetchImpl = null } = {}) {
  const link = parseMegaLink(remoteId);
  if (!link.hasKey) throw new api.MegaError(-11, api.MEGA_ERRORS['-11']);

  const key = cacheKey(link);
  const hit = shares.get(key);
  if (!refresh && hit && Date.now() - hit.at < SHARE_TTL_MS) return hit.share;

  const { nodes } = await api.listShare(link.rootHandle, { fetchImpl });
  if (!nodes.length) throw new api.MegaError(-9, api.MEGA_ERRORS['-9']);

  const byHandle = new Map();
  for (const node of nodes) {
    if (!node || !node.h) continue;
    const isFolder = node.t === 1;
    let aesKey = null;
    let nodeKey = null;
    try {
      const read = readNodeKey(link.key, node.k, node.h, { directory: isFolder });
      aesKey = read.aesKey;
      nodeKey = read.nodeKey;
    } catch (_) {
      aesKey = null;
    }
    let name = null;
    if (aesKey) {
      try {
        const attrs = decryptAttributes(aesKey, node.a);
        name = typeof attrs.n === 'string' ? attrs.n : null;
      } catch (_) {
        name = null;
      }
    }
    byHandle.set(node.h, {
      handle: node.h,
      parent: node.p || null,
      isFolder,
      isFile: node.t === 0,
      sizeBytes: Number.isFinite(node.s) ? node.s : null,
      name: (name || '').trim() || (isFolder ? 'Untitled folder' : `MEGA file ${node.h}`),
      key: nodeKey,
      timestamp: Number.isFinite(node.ts) ? node.ts * 1000 : null
    });
  }

  const share = { link, byHandle, nodes: Array.from(byHandle.values()) };
  shares.set(key, { at: Date.now(), share });
  return share;
}

/**
 * Children of one node in the share, folders first, each entry shaped like the
 * Drive listing entries the folder view already understands.
 */
async function listNode(remoteId, nodeHandle = null, options = {}) {
  const share = await loadShare(remoteId, options);
  const target = nodeHandle || share.link.nodeHandle;
  const node = share.byHandle.get(target);
  if (!node) throw new api.MegaError(-9, api.MEGA_ERRORS['-9']);
  if (!node.isFolder) throw new Error('That MEGA link points at a file, not a folder');

  const entries = share.nodes
    .filter((child) => child.handle !== target && (child.parent === target || (target === share.link.rootHandle && child.parent === share.link.rootHandle)))
    .filter((child) => child.isFolder || child.isFile)
    .sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    })
    .map((child) => ({
      id: child.handle,
      name: child.name,
      isFolder: child.isFolder,
      sizeBytes: child.sizeBytes,
      ext: child.isFolder ? null : path.extname(child.name).toLowerCase(),
      // The URL a row carries is the share link narrowed to this node, so the
      // importer and the reader can be handed one string and nothing else.
      url: `${linkFor(share.link, child.handle)}`
    }));

  return {
    handle: target,
    name: node.name,
    entries,
    folders: entries.filter((e) => e.isFolder),
    files: entries.filter((e) => !e.isFolder)
  };
}

function linkFor(link, nodeHandle) {
  const key = link.key ? `#${require('./crypto').encodeBase64Url(link.key)}` : '';
  return `mega://folder/${link.rootHandle}/${nodeHandle}${key}`;
}

/**
 * Download a file from the share to `destPath`, decrypting as it arrives.
 *
 * MEGA hands out a single URL for the whole object; there is no range endpoint
 * worth the complexity here, so the file is written in one pass and the caller
 * gets progress as it goes.
 */
async function downloadFile(remoteId, nodeHandle, destPath, options = {}) {
  const { onProgress = null, fetchImpl = null, expectedLength = null, refresh = false } = options;
  const share = await loadShare(remoteId, { fetchImpl, refresh });
  const node = share.byHandle.get(nodeHandle);
  if (!node) throw new api.MegaError(-9, api.MEGA_ERRORS['-9']);
  if (!node.isFile) throw new Error('That MEGA link points at a folder, not a file');
  if (!node.key) throw new Error('MEGA did not give a key for that file');

  const url = await api.downloadUrl(share.link.rootHandle, node.handle, { fetchImpl });
  const doFetch = fetchImpl || fetch;
  const response = await doFetch(url);
  if (!response.ok) throw new Error(`MEGA answered HTTP ${response.status} for that file`);

  const total = expectedLength || node.sizeBytes || Number(response.headers.get('content-length')) || null;
  const decipher = createDecryptor(node.key, 0);
  const tmp = `${destPath}.part`;
  const handle = fs.openSync(tmp, 'w');
  let written = 0;
  try {
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        const chunk = decipher.update(Buffer.from(value));
        if (chunk.length) {
          fs.writeSync(handle, chunk);
          written += chunk.length;
          if (onProgress) onProgress({ received: written, total });
        }
      }
      const tail = decipher.final();
      if (tail && tail.length) {
        fs.writeSync(handle, tail);
        written += tail.length;
      }
    } else {
      const buffer = Buffer.from(await response.arrayBuffer());
      const plain = Buffer.concat([decipher.update(buffer), decipher.final()]);
      fs.writeSync(handle, plain);
      written = plain.length;
      if (onProgress) onProgress({ received: written, total });
    }
  } catch (err) {
    fs.closeSync(handle);
    try {
      fs.unlinkSync(tmp);
    } catch (_) {}
    throw err;
  }
  fs.closeSync(handle);
  fs.renameSync(tmp, destPath);
  return { path: destPath, bytes: written, name: node.name, total };
}

/** Drop cached shares. Tests and the Refresh button use this. */
function forget() {
  shares.clear();
}

module.exports = {
  loadShare,
  listNode,
  downloadFile,
  linkFor,
  forget,
  SHARE_TTL_MS
};
