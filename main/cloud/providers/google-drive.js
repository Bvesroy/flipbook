/* ============================================================================
   Google Drive adapter.

   Three Drive-specific facts drive this implementation, all of them learned
   from the share-link path already in `main/stream.js`:

   1. `drive.google.com` share links are HTML pages; the API is not. An
      authorised account uses `www.googleapis.com/drive/v3`, with the token in
      an `Authorization` header, and never touches the share-link rewrite.

   2. Drive's `changes.list` is the only incremental feed that reports
      deletions *and* survives pagination. `files.list` is used for the first
      full sync; the cursor is a `startPageToken`, obtained *before* listing so
      a file created during the listing is picked up by the next run rather
      than missed by both.

   3. A Google Doc, Sheet or Slide has no bytes to download. They are not
      documents Flipbook can open, so the adapter reports them as unsupported
      (the indexer skips them) rather than adding a book that fails on open.
      Shortcuts are likewise not followed: a shortcut's bytes live on another
      file that may have its own permissions, and silently materialising it
      would show a document the user did not authorise through this account.

   One more Drive quirk: `403` means five different things. Only two of them
   are retryable (rate limits). The rest are decisions — no permission, no
   quota — and retrying them burns the user's API budget. `classifyDriveError`
   turns the reason into the right code.
   ========================================================================== */

const { CloudError } = require('../errors');
const { PROVIDERS, CAPABILITIES, AUTH_KINDS, ERROR_CODES, isDocument } = require('../constants');
const {
  defineAdapter, normalizeItem, assignPaths, baseName, requireCapability
} = require('./base');

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

/** Fields that are cheap and complete; `*` would pull image blobs per row. */
const FILE_FIELDS = [
  'id', 'name', 'mimeType', 'size', 'modifiedTime', 'createdTime',
  'md5Checksum', 'parents', 'webViewLink', 'trashed', 'shortcutDetails'
].join(',');

/** Drive's 403 has a reason inside the error body; classify it. */
function classifyDriveError(err, provider = PROVIDERS.GOOGLE_DRIVE) {
  if (!(err instanceof CloudError)) return err;
  // Google's discriminator lives in `error.errors[].reason`; the transport hands
  // that array over as `details.reason`.
  const reason = [
    err.details && err.details.providerCode,
    err.details && err.details.reason ? JSON.stringify(err.details.reason) : '',
    err.message
  ].join(' ');
  if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded/i.test(reason)) {
    return new CloudError(ERROR_CODES.RATE_LIMITED, 'Google Drive is rate limiting Flipbook.', {
      provider, status: err.status, retryable: true, details: err.details
    });
  }
  if (/storageQuotaExceeded/i.test(reason)) {
    return new CloudError(ERROR_CODES.QUOTA, 'The Google Drive storage quota is full.', { provider, status: err.status, details: err.details });
  }
  return err;
}

function mapFile(file, provider) {
  if (!file || !file.id) return null;
  const isFolder = file.mimeType === FOLDER_MIME;
  return normalizeItem(provider, {
    remoteId: file.id,
    parentRemoteId: Array.isArray(file.parents) && file.parents.length ? file.parents[0] : null,
    name: file.name || file.id,
    path: `/${file.name || file.id}`,
    isFolder,
    mimeType: file.mimeType,
    sizeBytes: file.size == null ? null : Number(file.size),
    modifiedAt: file.modifiedTime || null,
    createdAt: file.createdTime || null,
    // Drive's checksum is MD5, which is comparable only to another MD5. The
    // kind travels with the value so the dedupe layer never compares an MD5 to
    // a SHA-256 and calls it equal.
    providerHash: file.md5Checksum || null,
    providerHashKind: file.md5Checksum ? 'md5' : null,
    revision: file.modifiedTime || null,
    webUrl: file.webViewLink || null,
    trashed: Boolean(file.trashed),
    raw: {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      shortcut: file.mimeType === SHORTCUT_MIME ? file.shortcutDetails || null : null
    }
  });
}

/** Only files Flipbook can open, plus folders (which carry the structure). */
function isRelevant(item) {
  if (!item) return false;
  if (item.isFolder) return true;
  if (item.mimeType && item.mimeType.startsWith('application/vnd.google-apps.')) return false;
  if (item.remoteId && item.mimeType === SHORTCUT_MIME) return false;
  return isDocument({ name: item.name, mimeType: item.mimeType });
}

const googleDrive = defineAdapter({
  id: PROVIDERS.GOOGLE_DRIVE,
  label: 'Google Drive',
  authKind: AUTH_KINDS.OAUTH,
  capabilities: [
    CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.UPLOAD,
    CAPABILITIES.DELETE, CAPABILITIES.RENAME, CAPABILITIES.DELTA,
    CAPABILITIES.SHARED, CAPABILITIES.FOLDERS, CAPABILITIES.CONTENT_HASH
  ],

  oauth: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    envVar: 'FLIPBOOK_GOOGLE_CLIENT_ID',
    label: 'Google Drive',
    // `access_type=offline` is what makes Drive return a refresh token;
    // `prompt=consent` is what makes it return one again on reconnect instead
    // of silently reusing an earlier grant with fewer scopes.
    authorizeParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' }
  },

  /** Identify the account so a second authorization updates the same row. */
  async getAccount(ctx) {
    const response = await ctx.transport.request(
      `${API}/about?fields=user(displayName,emailAddress,permissionId,photoLink)`,
      { headers: { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' }, provider: this.id }
    ).catch((err) => { throw classifyDriveError(err, this.id); });
    const user = (response.json && response.json.user) || {};
    return {
      externalId: user.permissionId || user.emailAddress || 'unknown',
      email: user.emailAddress || null,
      displayName: user.displayName || user.emailAddress || null,
      avatarUrl: user.photoLink || null
    };
  },

  /**
   * List changes since `ctx.cursor`.
   *
   * No cursor (first sync): obtain a start token, then page the full file list.
   * A cursor: page `changes.list` until Drive returns the next start token.
   * Each page is handed to `ctx.onPage` immediately, so a sync that hits its
   * time budget still persists everything it saw.
   */
  async listChanges(ctx) {
    const provider = this.id;
    const headers = { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' };
    const pageSize = Math.min(ctx.pageSize || 1000, 1000);
    let cursor = ctx.cursor || null;
    let added = 0;
    let pages = 0;

    const emit = async (items) => {
      if (!items.length) return;
      await ctx.onPage(items, { page: pages, cursor });
      added += items.length;
    };

    if (!cursor) {
      // The token is obtained first so a file created while we are listing is
      // reported by the next incremental run instead of falling between the
      // two mechanisms.
      const start = await ctx.transport.request(`${API}/changes/getStartPageToken`, {
        headers, provider
      }).catch((err) => { throw classifyDriveError(err, provider); });
      cursor = (start.json && start.json.startPageToken) || null;

      let pageToken = null;
      do {
        if (ctx.deadline && Date.now() > ctx.deadline) {
          return { cursor, full: true, reset: true, stopReason: 'time-limit', scanned: added };
        }
        pages += 1;
        if (pages > (ctx.maxPages || 200)) {
          return { cursor, full: true, reset: true, stopReason: 'page-limit', scanned: added };
        }
        const params = new URLSearchParams({
          pageSize: String(pageSize),
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          // A trashed file is a deletion for our purposes; including it would
          // only create rows we immediately mark unavailable.
          q: 'trashed = false',
          spaces: 'drive'
        });
        if (pageToken) params.set('pageToken', pageToken);
        const response = await ctx.transport.request(`${API}/files?${params}`, { headers, provider })
          .catch((err) => { throw classifyDriveError(err, provider); });
        const files = (response.json && response.json.files) || [];
        const items = assignPaths(files.map((file) => mapFile(file, provider)).filter(Boolean));
        await emit(items.filter(isRelevant));
        pageToken = response.json && response.json.nextPageToken;
      } while (pageToken);

      return { cursor, full: true, reset: true, scanned: added, stopReason: 'complete' };
    }

    let pageToken = cursor;
    let newStartToken = null;
    for (;;) {
      if (ctx.deadline && Date.now() > ctx.deadline) {
        return { cursor, full: false, reset: false, stopReason: 'time-limit', scanned: added };
      }
      pages += 1;
      if (pages > (ctx.maxPages || 200)) {
        return { cursor, full: false, reset: false, stopReason: 'page-limit', scanned: added };
      }
      const params = new URLSearchParams({
        pageToken,
        pageSize: String(pageSize),
        fields: `nextPageToken,newStartPageToken,changes(removed,fileId,file(${FILE_FIELDS}))`,
        includeRemoved: 'true',
        restrictToMyDrive: 'false'
      });
      const response = await ctx.transport.request(`${API}/changes?${params}`, { headers, provider })
        .catch((err) => { throw classifyDriveError(err, provider); });
      const body = response.json || {};
      const changes = Array.isArray(body.changes) ? body.changes : [];
      const live = [];
      const deleted = [];
      for (const change of changes) {
        if (!change || !change.fileId) continue;
        if (change.removed || (change.file && change.file.trashed)) {
          deleted.push(change.fileId);
          continue;
        }
        if (!change.file) continue;
        const item = mapFile(change.file, provider);
        if (item && isRelevant(item)) live.push(item);
      }
      if (live.length) await emit(assignPaths(live));
      if (deleted.length) await ctx.onPage(deleted.map((remoteId) => ({ remoteId, deleted: true })), { page: pages, cursor });
      if (body.newStartPageToken) {
        newStartToken = body.newStartPageToken;
        break;
      }
      if (!body.nextPageToken) break;
      pageToken = body.nextPageToken;
    }

    return {
      cursor: newStartToken || cursor,
      full: false,
      reset: false,
      scanned: added,
      stopReason: 'complete'
    };
  },

  async getItem(ctx, remoteId) {
    const response = await ctx.transport.request(
      `${API}/files/${encodeURIComponent(remoteId)}?fields=${FILE_FIELDS}`,
      { headers: { Authorization: `Bearer ${ctx.accessToken}`, Accept: 'application/json' }, provider: this.id }
    ).catch((err) => { throw classifyDriveError(err, this.id); });
    return mapFile(response.json, this.id);
  },

  /** Stream a file's bytes. `alt=media` is the only endpoint that returns them. */
  async download(ctx, item, options = {}) {
    const url = `${API}/files/${encodeURIComponent(item.remoteId)}?alt=media&supportsAllDrives=true`;
    const result = await ctx.transport.stream(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${ctx.accessToken}`, Accept: '*/*' },
      signal: options.signal,
      provider: this.id,
      followRedirects: true
    }).catch((err) => { throw classifyDriveError(err, this.id); });
    return {
      ...result,
      // Drive does not always send a Content-Length on a chunked download; the
      // caller falls back to the listing's size when this is null.
      length: result.length == null ? item.sizeBytes || null : result.length
    };
  },

  /**
   * Create a file in a folder. Uses the resumable endpoint even for small files
   * because a single PUT of the bytes is one round trip and needs no multipart
   * encoding of the PDF.
   */
  async upload(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { parentRemoteId, name, mimeType, data, size } = args;
    if (!parentRemoteId) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'Google Drive uploads need a destination folder.', { provider: this.id });
    }
    const metadata = { name, mimeType: mimeType || 'application/pdf', parents: [parentRemoteId] };
    const init = await ctx.transport.request(`${UPLOAD_API}/files?uploadType=resumable&supportsAllDrives=true`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': metadata.mimeType,
        ...(Number.isFinite(size) ? { 'X-Upload-Content-Length': String(size) } : {})
      },
      body: metadata,
      provider: this.id,
      idempotent: false
    }).catch((err) => { throw classifyDriveError(err, this.id); });
    const location = init.headers && init.headers.get ? init.headers.get('location') : null;
    if (!location) throw new CloudError(ERROR_CODES.INTERNAL, 'Google Drive did not return an upload session.', { provider: this.id });
    const put = await ctx.transport.request(location, {
      method: 'PUT',
      headers: { 'Content-Type': metadata.mimeType },
      body: data,
      provider: this.id,
      idempotent: false,
      parse: 'json',
      timeoutMs: 120000
    }).catch((err) => { throw classifyDriveError(err, this.id); });
    return mapFile({ ...(put.json || {}), parents: [parentRemoteId] }, this.id);
  },

  /** Replace an existing file's bytes, honouring an If-Match revision if given. */
  async update(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { remoteId, name, data, mimeType, ifMatch } = args;
    const headers = { Authorization: `Bearer ${ctx.accessToken}`, 'Content-Type': mimeType || 'application/pdf' };
    if (ifMatch) headers['If-Match'] = ifMatch;
    const response = await ctx.transport.request(
      `${UPLOAD_API}/files/${encodeURIComponent(remoteId)}?uploadType=media`,
      { method: 'PATCH', headers, body: data, provider: this.id, idempotent: false, parse: 'json', timeoutMs: 120000 }
    ).catch((err) => { throw classifyDriveError(err, this.id); });
    if (name) {
      await ctx.transport.request(`${API}/files/${encodeURIComponent(remoteId)}?fields=${FILE_FIELDS}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ctx.accessToken}`, 'Content-Type': 'application/json' },
        body: { name },
        provider: this.id,
        idempotent: false
      }).catch((err) => { throw classifyDriveError(err, this.id); });
    }
    return mapFile(response.json || { id: remoteId, name: name || baseName(remoteId) }, this.id);
  },

  /** Move to Drive's trash. Nothing here ever hard-deletes. */
  async remove(ctx, item) {
    requireCapability(this, CAPABILITIES.DELETE);
    await ctx.transport.request(`${API}/files/${encodeURIComponent(item.remoteId)}?fields=id`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${ctx.accessToken}`, 'Content-Type': 'application/json' },
      body: { trashed: true },
      provider: this.id,
      idempotent: false
    }).catch((err) => { throw classifyDriveError(err, this.id); });
    return true;
  },

  async revoke(ctx) {
    const token = ctx.refreshToken || ctx.accessToken;
    if (!token) return false;
    try {
      await ctx.transport.request(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        provider: this.id,
        idempotent: false,
        parse: 'none'
      });
      return true;
    } catch (_) {
      return false;
    }
  }
});

module.exports = googleDrive;
module.exports.classifyDriveError = classifyDriveError;
module.exports.mapFile = mapFile;
module.exports.isRelevant = isRelevant;
module.exports.FILE_FIELDS = FILE_FIELDS;
module.exports.FOLDER_MIME = FOLDER_MIME;
