/* ============================================================================
   OneDrive / SharePoint adapter (Microsoft Graph).

   Graph's delta feed is the pleasant case: it reports creations, updates and
   deletions in one paged stream and hands back a `@odata.deltaLink` that is a
   valid cursor for the next run. Two details still need care:

   1. **A download redirect is a credential boundary.** `…/items/{id}/content`
      answers 302 to a pre-authenticated URL on a different host. Following it
      with `redirect: 'follow'` would carry the bearer token to a host that did
      not ask for it, so the redirect is requested with `redirect: 'manual'`
      and the pre-auth URL is fetched with no `Authorization` header at all.

   2. **Simple uploads stop at 4 MB.** Larger files use an upload session: a
      POST creates a URL that accepts `Content-Range` chunks without a bearer
      token. The implementation uploads in 10 MiB chunks and treats a 202 with
      `nextExpectedRanges` as "keep going", which is what Graph documents and
      what a flaky connection needs.

   Names are not unique in OneDrive. Uploads pass `conflictBehavior=fail`, so a
   name collision is a visible conflict rather than a silent replace.
   ========================================================================== */

const { CloudError } = require('../errors');
const { PROVIDERS, CAPABILITIES, AUTH_KINDS, ERROR_CODES, isDocument, FOLDER_MIME } = require('../constants');
const { defineAdapter, normalizeItem, baseName, requireCapability, delay } = require('./base');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
const CHUNK_BYTES = 10 * 1024 * 1024;

function classifyGraphError(err, provider = PROVIDERS.ONEDRIVE) {
  if (!(err instanceof CloudError)) return err;
  const code = String((err.details && err.details.providerCode) || '');
  if (/activityLimitReached|tooManyRequests|throttl/i.test(code)) {
    return new CloudError(ERROR_CODES.RATE_LIMITED, 'OneDrive is rate limiting Flipbook.', {
      provider, status: err.status, retryable: true, details: err.details
    });
  }
  if (/quotaLimitReached|maxFileSizeExceeded|storageLimit/i.test(code)) {
    return new CloudError(ERROR_CODES.QUOTA, 'The OneDrive storage quota is full.', { provider, status: err.status, details: err.details });
  }
  if (/itemNotFound|notFound/i.test(code)) {
    return new CloudError(ERROR_CODES.NOT_FOUND, 'That item no longer exists in OneDrive.', { provider, status: err.status, details: err.details });
  }
  if (/accessDenied|accessRestricted|insufficient/i.test(code)) {
    return new CloudError(ERROR_CODES.PERMISSION_DENIED, 'OneDrive did not grant access to that item.', { provider, status: err.status, details: err.details });
  }
  if (/invalidAuthenticationToken|unauthenticated/i.test(code)) {
    return new CloudError(ERROR_CODES.AUTH_REQUIRED, 'The OneDrive account needs to be reconnected.', { provider, status: err.status, details: err.details });
  }
  if (/nameAlreadyExists|conflict/i.test(code)) {
    return new CloudError(ERROR_CODES.CONFLICT, 'A file with that name already exists in OneDrive.', { provider, status: err.status, details: err.details });
  }
  return err;
}

/** "/drive/root:/Research/Robotics" -> "/Research/Robotics" */
function stripDriveRoot(parentPath) {
  const raw = String(parentPath || '');
  const marker = raw.indexOf(':');
  if (marker !== -1) {
    const rest = raw.slice(marker + 1);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

function hashFacet(file) {
  const hashes = (file && file.hashes) || {};
  // SHA-256 is comparable with our own content hash; QuickXor is not a SHA and
  // must never be compared against one. Preference order matters.
  if (hashes.sha256Hash) return { hash: hashes.sha256Hash, kind: 'sha256' };
  if (hashes.quickXorHash) return { hash: hashes.quickXorHash, kind: 'quickxor' };
  if (hashes.sha1Hash) return { hash: hashes.sha1Hash, kind: 'sha1' };
  return { hash: null, kind: null };
}

function mapItem(item, provider) {
  if (!item || !item.id) return null;
  const parentPath = item.parentReference && item.parentReference.path
    ? stripDriveRoot(item.parentReference.path)
    : null;
  const isFolder = Boolean(item.folder);
  const hash = hashFacet(item.file);
  return normalizeItem(provider, {
    remoteId: item.id,
    parentRemoteId: (item.parentReference && item.parentReference.id) || null,
    name: item.name || item.id,
    path: parentPath ? `${parentPath}/${item.name}` : `/${item.name || item.id}`,
    isFolder,
    mimeType: isFolder ? FOLDER_MIME : (item.file && item.file.mimeType) || undefined,
    sizeBytes: item.size == null ? null : Number(item.size),
    modifiedAt: (item.fileSystemInfo && item.fileSystemInfo.lastModifiedDateTime) || item.lastModifiedDateTime || null,
    createdAt: (item.fileSystemInfo && item.fileSystemInfo.createdDateTime) || item.createdDateTime || null,
    providerHash: hash.hash,
    providerHashKind: hash.kind,
    revision: item.eTag || item.cTag || null,
    webUrl: item.webUrl || null,
    trashed: Boolean(item.deleted),
    raw: {
      id: item.id,
      eTag: item.eTag || null,
      cTag: item.cTag || null,
      deleted: item.deleted || null,
      parentId: (item.parentReference && item.parentReference.id) || null,
      parentPath
    }
  });
}

function isRelevant(item) {
  if (!item) return false;
  if (item.isFolder) return true;
  return isDocument({ name: item.name, mimeType: item.mimeType });
}

async function graph(ctx, urlOrPath, options = {}) {
  const url = urlOrPath.startsWith('http') ? urlOrPath : `${GRAPH}${urlOrPath}`;
  return ctx.transport.request(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: 'application/json',
      ...(options.headers || {})
    },
    provider: PROVIDERS.ONEDRIVE
  }).catch((err) => { throw classifyGraphError(err); });
}

const oneDrive = defineAdapter({
  id: PROVIDERS.ONEDRIVE,
  label: 'OneDrive',
  authKind: AUTH_KINDS.OAUTH,
  capabilities: [
    CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.UPLOAD,
    CAPABILITIES.DELETE, CAPABILITIES.RENAME, CAPABILITIES.DELTA,
    CAPABILITIES.SHARED, CAPABILITIES.FOLDERS, CAPABILITIES.CONTENT_HASH
  ],

  oauth: {
    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    envVar: 'FLIPBOOK_ONEDRIVE_CLIENT_ID',
    label: 'OneDrive',
    // `common` covers personal and work accounts; `select_account` makes the
    // multi-account chooser appear instead of silently reusing the last one.
    authorizeParams: { prompt: 'select_account' }
  },

  async getAccount(ctx) {
    const response = await graph(ctx, '/me?$select=id,displayName,mail,userPrincipalName');
    const body = response.json || {};
    return {
      externalId: body.id || 'unknown',
      email: body.mail || body.userPrincipalName || null,
      displayName: body.displayName || body.mail || null,
      avatarUrl: null
    };
  },

  async listChanges(ctx) {
    const provider = this.id;
    let url = ctx.cursor || `${GRAPH}/me/drive/root/delta?$top=${Math.min(ctx.pageSize || 1000, 1000)}`;
    let cursor = ctx.cursor || null;
    let scanned = 0;
    let pages = 0;

    for (;;) {
      if (ctx.deadline && Date.now() > ctx.deadline) {
        return { cursor, full: !ctx.cursor, reset: !ctx.cursor, stopReason: 'time-limit', scanned };
      }
      pages += 1;
      if (pages > (ctx.maxPages || 200)) {
        return { cursor, full: !ctx.cursor, reset: !ctx.cursor, stopReason: 'page-limit', scanned };
      }
      const response = await graph(ctx, url);
      const body = response.json || {};
      const values = Array.isArray(body.value) ? body.value : [];
      const live = [];
      const deleted = [];
      for (const entry of values) {
        const mapped = mapItem(entry, provider);
        if (!mapped) continue;
        if (mapped.trashed) deleted.push({ remoteId: mapped.remoteId, deleted: true });
        else if (isRelevant(mapped)) live.push(mapped);
      }
      if (live.length) await ctx.onPage(live, { page: pages, cursor });
      if (deleted.length) await ctx.onPage(deleted, { page: pages, cursor });
      scanned += live.length + deleted.length;

      if (body['@odata.nextLink']) {
        url = body['@odata.nextLink'];
        continue;
      }
      if (body['@odata.deltaLink']) {
        cursor = body['@odata.deltaLink'];
        return { cursor, full: !ctx.cursor, reset: !ctx.cursor, scanned, stopReason: 'complete' };
      }
      return { cursor, full: !ctx.cursor, reset: !ctx.cursor, scanned, stopReason: 'complete' };
    }
  },

  async getItem(ctx, remoteId) {
    const response = await graph(ctx, `/me/drive/items/${encodeURIComponent(remoteId)}`);
    return mapItem(response.json, this.id);
  },

  async download(ctx, item, options = {}) {
    const url = `${GRAPH}/me/drive/items/${encodeURIComponent(item.remoteId)}/content`;
    const head = await ctx.transport.stream(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
      signal: options.signal,
      provider: this.id,
      // Do not follow here: the target is a different host and must not see
      // this bearer token.
      followRedirects: false
    });
    if (!head.redirected) {
      // Graph occasionally answers with the bytes directly (small files, or a
      // drive that is not a OneDrive).
      return { ...head, length: head.length == null ? item.sizeBytes || null : head.length };
    }
    if (!head.location) {
      throw new CloudError(ERROR_CODES.NETWORK, 'OneDrive redirected the download without a location.', { provider: this.id });
    }
    // The pre-authenticated URL carries its own signature. No Authorization.
    const result = await ctx.transport.stream(head.location, {
      method: 'GET',
      headers: { Accept: 'application/octet-stream' },
      signal: options.signal,
      provider: this.id,
      followRedirects: true
    });
    return { ...result, length: result.length == null ? item.sizeBytes || null : result.length };
  },

  async upload(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { parentRemoteId, name, mimeType, data, size } = args;
    if (!parentRemoteId) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'OneDrive uploads need a destination folder.', { provider: this.id });
    }
    const encoded = encodeURIComponent(name);
    const path = `/me/drive/items/${encodeURIComponent(parentRemoteId)}:/${encoded}:/content?@microsoft.graph.conflictBehavior=fail`;
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (bytes.length <= SIMPLE_UPLOAD_LIMIT) {
      const response = await graph(ctx, path, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType || 'application/pdf' },
        body: bytes,
        idempotent: false,
        timeoutMs: 120000
      });
      return mapItem(response.json, this.id);
    }
    return uploadSession(ctx, { parentRemoteId, name, mimeType, bytes, size: size || bytes.length });
  },

  async update(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { item, bytes, mimeType } = args;
    const response = await graph(ctx, `/me/drive/items/${encodeURIComponent(item.remoteId)}/content`, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType || 'application/pdf',
        ...(item.revision ? { 'If-Match': item.revision } : {})
      },
      body: bytes,
      idempotent: false,
      timeoutMs: 180000
    });
    return mapItem(response.json, this.id);
  },

  /** Graph DELETE moves to the OneDrive recycle bin. Explicit action only. */
  async remove(ctx, item) {
    requireCapability(this, CAPABILITIES.DELETE);
    await graph(ctx, `/me/drive/items/${encodeURIComponent(item.remoteId)}`, {
      method: 'DELETE',
      idempotent: false,
      parse: 'none'
    });
    return true;
  },

  /** Microsoft has no per-app token revocation endpoint for public clients. */
  async revoke() {
    return false;
  },

  mapItem,
  isRelevant,
  stripDriveRoot,
  hashFacet
});

/** Chunked upload through a Graph upload session. No bearer token on the session URL. */
async function uploadSession(ctx, { parentRemoteId, name, mimeType, bytes, size }) {
  const encoded = encodeURIComponent(name);
  const create = await graph(
    ctx,
    `/me/drive/items/${encodeURIComponent(parentRemoteId)}:/${encoded}:/createUploadSession`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { item: { '@microsoft.graph.conflictBehavior': 'fail', name } },
      idempotent: false
    }
  );
  const uploadUrl = create.json && create.json.uploadUrl;
  if (!uploadUrl) {
    throw new CloudError(ERROR_CODES.INTERNAL, 'OneDrive did not return an upload session.', { provider: PROVIDERS.ONEDRIVE });
  }
  let offset = 0;
  let last = null;
  while (offset < bytes.length) {
    const end = Math.min(offset + CHUNK_BYTES, bytes.length);
    const chunk = bytes.subarray(offset, end);
    const response = await ctx.transport.request(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${offset}-${end - 1}/${bytes.length}`
      },
      body: chunk,
      provider: PROVIDERS.ONEDRIVE,
      idempotent: false,
      parse: 'json',
      timeoutMs: 180000
    }).catch((err) => { throw classifyGraphError(err); });
    if (response.status === 202) {
      const ranges = response.json && response.json.nextExpectedRanges;
      if (Array.isArray(ranges) && ranges.length) {
        const next = Number(String(ranges[0]).split('-')[0]);
        if (Number.isFinite(next) && next > offset) offset = next;
        else offset = end;
      } else {
        offset = end;
      }
      last = response.json || null;
      // Graph asks for a small pause between chunks under load.
      await delay(50, ctx.signal);
      continue;
    }
    offset = end;
    last = response.json || null;
  }
  return mapItem({
    ...(last && last.id ? last : {}),
    id: (last && last.id) || parentRemoteId,
    name,
    size,
    file: { mimeType: mimeType || 'application/pdf' },
    parentReference: { id: parentRemoteId }
  }, PROVIDERS.ONEDRIVE);
}

module.exports = oneDrive;
module.exports.classifyGraphError = classifyGraphError;
module.exports.mapItem = mapItem;
module.exports.isRelevant = isRelevant;
module.exports.stripDriveRoot = stripDriveRoot;
module.exports.hashFacet = hashFacet;
module.exports.uploadSession = uploadSession;
