/* ============================================================================
   Dropbox adapter.

   Dropbox differs from Drive in ways that change the sync engine's behaviour:

   * Its incremental feed is a *cursor over a recursive listing*, not a change
     log. `files/list_folder/continue` returns what changed since the cursor,
     including deletions — but only if the cursor was created with
     `include_deleted: true`. So the first full listing always asks for deleted
     entries, even though it is not showing any yet.

   * Identity is `id:...`, not the path. A file moved between folders keeps its
     id and gets a new `path_display`; keying on the path would delete and
     re-add the document, losing its reading position. The adapter therefore
     always downloads by id, and treats the path as display data that sync
     updates in place.

   * `content_hash` is Dropbox's own tree hash over 4 MB blocks. It is an
     excellent identity within Dropbox and meaningless against an MD5 or a
     SHA-256, so it is stored with `providerHashKind: 'dropbox-content-hash'`
     and the dedupe layer refuses to compare it across kinds.

   * Writes are add-or-update, never implicit overwrite. An upload uses
     `mode: add` + `strict_conflict`, so a name collision is reported as a
     conflict for the user to resolve instead of silently replacing a file.
   ========================================================================== */

const { CloudError } = require('../errors');
const { PROVIDERS, CAPABILITIES, AUTH_KINDS, ERROR_CODES, isDocument } = require('../constants');
const { defineAdapter, normalizeItem, baseName, parentPathOf, requireCapability } = require('./base');

const RPC = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';

/** Dropbox's 409 body has a tagged error; turn the useful tags into codes. */
function classifyDropboxError(err, provider = PROVIDERS.DROPBOX) {
  if (!(err instanceof CloudError)) return err;
  // Dropbox's discriminator is the tagged `error['.tag']` (or `error_summary`
  // on older endpoints). The transport surfaces both.
  const summary = [
    err.details && err.details.providerCode,
    err.details && err.details.summary,
    err.details && err.details.reason ? JSON.stringify(err.details.reason) : '',
    err.message
  ].join(' ');
  if (/insufficient_space/i.test(summary)) {
    return new CloudError(ERROR_CODES.QUOTA, 'The Dropbox account is out of space.', { provider, status: err.status, details: err.details });
  }
  if (/not_found/i.test(summary)) {
    return new CloudError(ERROR_CODES.NOT_FOUND, 'That item no longer exists in Dropbox.', { provider, status: err.status, details: err.details });
  }
  if (/conflict|already_exists|file_conflict/i.test(summary)) {
    return new CloudError(ERROR_CODES.CONFLICT, 'A file with that name already exists in Dropbox.', { provider, status: err.status, details: err.details });
  }
  if (/too_many_requests|rate_limit|retry_later/i.test(summary)) {
    return new CloudError(ERROR_CODES.RATE_LIMITED, 'Dropbox is rate limiting Flipbook.', { provider, status: err.status, retryable: true, details: err.details });
  }
  if (/no_permission|access_denied|missing_scope/i.test(summary)) {
    return new CloudError(ERROR_CODES.PERMISSION_DENIED, 'Dropbox did not grant access to that item.', { provider, status: err.status, details: err.details });
  }
  return err;
}

function isFolderEntry(entry) {
  return entry && entry['.tag'] === 'folder';
}

function mapEntry(entry, provider) {
  if (!entry) return null;
  if (entry['.tag'] === 'deleted') {
    // A deleted entry gives us only the path; the sync engine resolves it to
    // the row it already knows by path_lower.
    return { remoteId: entry.id || null, deleted: true, path: entry.path_display || entry.path_lower || null };
  }
  const isFolder = isFolderEntry(entry);
  const path = entry.path_display || entry.path_lower || `/${entry.name}`;
  return normalizeItem(provider, {
    remoteId: entry.id || `path:${entry.path_lower || path}`,
    // Dropbox reports paths, not parent ids. The parent path is the linkage the
    // tree uses, and it is exactly the original folder structure.
    parentRemoteId: parentPathOf(path) === '/' ? null : parentPathOf(path),
    name: entry.name || baseName(path),
    path,
    isFolder,
    mimeType: isFolder ? 'application/vnd.flipbook.folder' : undefined,
    sizeBytes: isFolder ? null : Number(entry.size) || null,
    modifiedAt: entry.server_modified || entry.client_modified || null,
    createdAt: entry.client_modified || null,
    providerHash: isFolder ? null : entry.content_hash || null,
    providerHashKind: entry.content_hash ? 'dropbox-content-hash' : null,
    revision: entry.rev || null,
    webUrl: null,
    raw: {
      id: entry.id || null,
      pathLower: entry.path_lower || null,
      rev: entry.rev || null,
      tag: entry['.tag']
    }
  });
}

function isRelevant(item) {
  if (!item) return false;
  if (item.isFolder) return true;
  if (item.name && /\.(paper|dropbox)$/i.test(item.name)) return false;
  return isDocument({ name: item.name, mimeType: item.mimeType });
}

async function rpc(ctx, route, body) {
  return ctx.transport.request(`${RPC}${route}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: body || null,
    provider: PROVIDERS.DROPBOX,
    idempotent: false
  }).catch((err) => { throw classifyDropboxError(err); });
}

const dropbox = defineAdapter({
  id: PROVIDERS.DROPBOX,
  label: 'Dropbox',
  authKind: AUTH_KINDS.OAUTH,
  capabilities: [
    CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.UPLOAD,
    CAPABILITIES.DELETE, CAPABILITIES.RENAME, CAPABILITIES.DELTA,
    CAPABILITIES.SHARED, CAPABILITIES.FOLDERS, CAPABILITIES.CONTENT_HASH
  ],

  oauth: {
    authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    envVar: 'FLIPBOOK_DROPBOX_APP_KEY',
    label: 'Dropbox',
    // Without offline access Dropbox issues a four-hour access token and no
    // refresh token, which would sign the user out every afternoon.
    authorizeParams: { token_access_type: 'offline', force_reapprove: 'false' }
  },

  async getAccount(ctx) {
    const response = await rpc(ctx, '/users/get_current_account');
    const body = response.json || {};
    return {
      externalId: body.account_id || 'unknown',
      email: body.email || null,
      displayName: (body.name && (body.name.display_name || body.name.familiar_name)) || body.email || null,
      avatarUrl: body.profile_photo_url || null
    };
  },

  async listChanges(ctx) {
    const provider = this.id;
    const limit = Math.min(ctx.pageSize || 2000, 2000);
    let cursor = ctx.cursor || null;
    let scanned = 0;
    let pages = 0;

    const applyPage = async (body) => {
      const entries = Array.isArray(body.entries) ? body.entries : [];
      const live = [];
      const deleted = [];
      for (const entry of entries) {
        const mapped = mapEntry(entry, provider);
        if (!mapped) continue;
        if (mapped.deleted) deleted.push(mapped);
        else if (isRelevant(mapped)) live.push(mapped);
      }
      if (live.length) await ctx.onPage(live, { page: pages, cursor: cursor || null });
      if (deleted.length) await ctx.onPage(deleted, { page: pages, cursor: cursor || null });
      scanned += live.length + deleted.length;
      cursor = body.cursor || cursor;
    };

    if (!ctx.cursor) {
      // include_deleted is what makes the cursor able to report later deletions.
      let response = await rpc(ctx, '/files/list_folder', {
        path: '',
        recursive: true,
        include_deleted: true,
        include_mounted_folders: true,
        include_non_downloadable_files: false,
        limit
      });
      for (;;) {
        if (ctx.deadline && Date.now() > ctx.deadline) {
          return { cursor, full: true, reset: true, stopReason: 'time-limit', scanned };
        }
        pages += 1;
        if (pages > (ctx.maxPages || 200)) {
          return { cursor, full: true, reset: true, stopReason: 'page-limit', scanned };
        }
        await applyPage(response.json || {});
        if (!(response.json && response.json.has_more)) break;
        response = await rpc(ctx, '/files/list_folder/continue', { cursor });
      }
      return { cursor, full: true, reset: true, scanned, stopReason: 'complete' };
    }

    for (;;) {
      if (ctx.deadline && Date.now() > ctx.deadline) {
        return { cursor, full: false, reset: false, stopReason: 'time-limit', scanned };
      }
      pages += 1;
      if (pages > (ctx.maxPages || 200)) {
        return { cursor, full: false, reset: false, stopReason: 'page-limit', scanned };
      }
      const response = await rpc(ctx, '/files/list_folder/continue', { cursor });
      await applyPage(response.json || {});
      if (!(response.json && response.json.has_more)) break;
    }
    return { cursor, full: false, reset: false, scanned, stopReason: 'complete' };
  },

  async getItem(ctx, remoteId) {
    const response = await rpc(ctx, '/files/get_metadata', { path: remoteId, include_deleted: false });
    return mapEntry(response.json, this.id);
  },

  async download(ctx, item, options = {}) {
    // Dropbox takes the argument in a header, and the body is the file. Passing
    // the id rather than the path means a file moved mid-read still downloads.
    const arg = JSON.stringify({ path: item.remoteId, rev: item.revision || undefined });
    const result = await ctx.transport.stream(`${CONTENT}/files/download`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Dropbox-API-Arg': arg,
        Accept: 'application/octet-stream'
      },
      signal: options.signal,
      provider: this.id,
      followRedirects: true
    }).catch((err) => { throw classifyDropboxError(err); });
    return { ...result, length: result.length == null ? item.sizeBytes || null : result.length };
  },

  async upload(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { parentRemoteId, name, data, size } = args;
    // The parent is a path in Dropbox; a file added at the root uses ''.
    const path = `${String(parentRemoteId || '').replace(/\/+$/g, '')}/${name}`.replace(/^\/+/, '/');
    const arg = JSON.stringify({
      path,
      mode: 'add',
      autorename: false,
      mute: true,
      strict_conflict: true
    });
    const result = await ctx.transport.request(`${CONTENT}/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Dropbox-API-Arg': arg,
        'Content-Type': 'application/octet-stream'
      },
      body: data,
      provider: this.id,
      idempotent: false,
      parse: 'json',
      timeoutMs: 180000,
      maxBytes: 32 * 1024 * 1024
    }).catch((err) => { throw classifyDropboxError(err); });
    return mapEntry(result.json, this.id);
  },

  /** Replace bytes of an existing revision, or fail with a conflict. */
  async update(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const { item, data } = args;
    const arg = JSON.stringify({
      path: item.remoteId,
      mode: { '.tag': 'update', update: item.revision },
      mute: true
    });
    const result = await ctx.transport.request(`${CONTENT}/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Dropbox-API-Arg': arg,
        'Content-Type': 'application/octet-stream'
      },
      body: data,
      provider: this.id,
      idempotent: false,
      parse: 'json',
      timeoutMs: 180000
    }).catch((err) => { throw classifyDropboxError(err); });
    return mapEntry(result.json, this.id);
  },

  /** Move to the Dropbox trash. A permanent delete is never issued. */
  async remove(ctx, item) {
    requireCapability(this, CAPABILITIES.DELETE);
    await rpc(ctx, '/files/delete_v2', { path: item.remoteId });
    return true;
  },

  async revoke(ctx) {
    try {
      await ctx.transport.request(`${RPC}/auth/token/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.accessToken}` },
        provider: this.id,
        idempotent: false,
        parse: 'none'
      });
      return true;
    } catch (_) {
      return false;
    }
  },

  /** Exposed for tests: the mapping is where most Dropbox bugs live. */
  mapEntry,
  isRelevant
});

module.exports = dropbox;
module.exports.classifyDropboxError = classifyDropboxError;
module.exports.mapEntry = mapEntry;
module.exports.isRelevant = isRelevant;
