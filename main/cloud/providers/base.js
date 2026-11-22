/* ============================================================================
   Cloud Explorer: the provider adapter contract, and the helpers every adapter
   shares so no two of them disagree about a path or a deletion.

   An adapter is a small object, and the contract is deliberately narrow:

     id, label, authKind, capabilities
     oauth               (OAuth providers only: endpoints, scopes, registration)
     getAccount(ctx)     -> { externalId, email, displayName, avatarUrl }
     listChanges(ctx)    -> { cursor, full, reset }   calls ctx.onPage(items)
     getItem(ctx, id)    -> item | null
     download(ctx, item) -> { stream, length, etag, contentType, dispose }
     upload(ctx, args)   -> item                      (when capabilities.upload)
     revoke(ctx)         -> void                      (best effort)

   The canonical item shape is fixed here (`normalizeItem`). An adapter maps its
   provider's JSON onto it and nothing else:

     { provider, remoteId, parentRemoteId, name, path, isFolder, mimeType,
       sizeBytes, modifiedAt, createdAt, providerHash, providerHashKind,
       revision, webUrl, trashed, raw }

   Deletions are items too: `{ remoteId, deleted: true }`. A provider whose
   incremental feed will not report deletions sets `capabilities.delta = false`
   and the sync engine reconciles with a full listing instead of pretending a
   missing row means "unchanged".

   Paths are the original folder structure and are never flattened. Providers
   that return only parent ids (Drive, OneDrive) go through `assignPaths`, which
   builds the tree once per page set and refuses to invent a path for an item
   whose parent is not in the set: that item is reported with a path of its own
   name and a `pathIncomplete: true` marker, which the UI shows honestly instead
   of silently moving it to the root.
   ========================================================================== */

const { CloudError } = require('../errors');
const { ERROR_CODES, CAPABILITIES, AUTH_KINDS } = require('../constants');

/** Join a provider folder path with a child name, always with one slash. */
function joinPath(parentPath, name) {
  const clean = String(name || '').replace(/^\/+|\/+$/g, '');
  const parent = String(parentPath || '').replace(/\/+$/g, '');
  if (!parent) return `/${clean}`;
  return `${parent}/${clean}`;
}

/** Parent path of a provider path; '/' for a root child. */
function parentPathOf(path) {
  const clean = String(path || '').replace(/\/+$/g, '');
  const index = clean.lastIndexOf('/');
  if (index <= 0) return '/';
  return clean.slice(0, index);
}

/** Stable, human-readable item name from a path. */
function baseName(path) {
  const clean = String(path || '').replace(/\/+$/g, '');
  const index = clean.lastIndexOf('/');
  return index === -1 ? clean : clean.slice(index + 1);
}

/**
 * Build the canonical item. `extra` is spread last so an adapter can add
 * provider-specific fields, but the identity fields cannot be overridden.
 */
function normalizeItem(provider, input = {}) {
  const isFolder = Boolean(input.isFolder);
  const name = String(input.name || baseName(input.path) || 'Untitled');
  return {
    provider,
    remoteId: String(input.remoteId || ''),
    parentRemoteId: input.parentRemoteId == null ? null : String(input.parentRemoteId),
    name,
    path: input.path || `/${name}`,
    isFolder,
    mimeType: input.mimeType || (isFolder ? 'application/vnd.flipbook.folder' : null),
    sizeBytes: Number.isFinite(input.sizeBytes) ? input.sizeBytes : null,
    modifiedAt: input.modifiedAt || null,
    createdAt: input.createdAt || null,
    providerHash: input.providerHash || null,
    providerHashKind: input.providerHashKind || null,
    revision: input.revision || null,
    webUrl: input.webUrl || null,
    trashed: Boolean(input.trashed),
    raw: input.raw || null
  };
}

/**
 * Assign full paths to items that only know their parent.
 *
 * @param {Array} items  canonical items with remoteId + parentRemoteId
 * @param {object} [options]
 * @param {string} [options.rootPath] path of the listing root ('' for a whole drive)
 * @param {Array<string>} [options.rootIds] parent ids considered roots
 * @returns {Array} new items with `path` (and `pathIncomplete` when needed)
 */
function assignPaths(items, options = {}) {
  const rootPath = options.rootPath || '';
  const rootIds = new Set(options.rootIds || []);
  const byId = new Map(items.map((item) => [item.remoteId, item]));
  const resolved = new Map();
  const resolving = new Set();

  const resolve = (item) => {
    if (resolved.has(item.remoteId)) return resolved.get(item.remoteId);
    if (resolving.has(item.remoteId)) {
      // A parent cycle is a provider bug; do not hang the sync on it.
      const cyclic = { ...item, path: joinPath(rootPath, item.name), pathIncomplete: true };
      resolved.set(item.remoteId, cyclic);
      return cyclic;
    }
    resolving.add(item.remoteId);
    const parentId = item.parentRemoteId;
    let path;
    let incomplete = false;
    if (!parentId || rootIds.has(parentId)) {
      path = joinPath(rootPath, item.name);
    } else {
      const parent = byId.get(parentId);
      if (!parent) {
        path = joinPath(rootPath, item.name);
        incomplete = true;
      } else if (parent.isFolder) {
        const parentResolved = resolve(parent);
        path = joinPath(parentResolved.path, item.name);
        incomplete = Boolean(parentResolved.pathIncomplete);
      } else {
        path = joinPath(rootPath, item.name);
        incomplete = true;
      }
    }
    resolving.delete(item.remoteId);
    const out = { ...item, path, ...(incomplete ? { pathIncomplete: true } : {}) };
    resolved.set(item.remoteId, out);
    return out;
  };

  return items.map(resolve);
}

/** Throw unless the adapter declares a capability. */
function requireCapability(adapter, capability) {
  if (!adapter.capabilities.includes(capability)) {
    throw new CloudError(
      ERROR_CODES.PROVIDER_UNSUPPORTED,
      `${adapter.label} does not support ${capability} through its API.`,
      { provider: adapter.id }
    );
  }
}

/** Build an adapter from a partial definition, validating the contract early. */
function defineAdapter(definition) {
  const required = ['id', 'label', 'authKind', 'capabilities', 'getAccount', 'listChanges', 'download'];
  for (const key of required) {
    if (definition[key] == null) {
      throw new CloudError(ERROR_CODES.INTERNAL, `Provider adapter is missing ${key}.`);
    }
  }
  if (!Object.values(AUTH_KINDS).includes(definition.authKind)) {
    throw new CloudError(ERROR_CODES.INTERNAL, `Provider adapter has an unknown auth kind: ${definition.authKind}`);
  }
  if (definition.authKind === AUTH_KINDS.OAUTH && !definition.oauth) {
    throw new CloudError(ERROR_CODES.INTERNAL, 'An OAuth adapter needs an oauth block.');
  }
  const capabilities = Array.from(new Set(definition.capabilities));
  for (const capability of capabilities) {
    if (!Object.values(CAPABILITIES).includes(capability)) {
      throw new CloudError(ERROR_CODES.INTERNAL, `Provider adapter declares an unknown capability: ${capability}`);
    }
  }
  return { ...definition, capabilities };
}

/** A tiny abortable delay an adapter can use for pagination pacing. */
function delay(ms, signal) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CloudError(ERROR_CODES.CANCELLED, 'The request was cancelled.'));
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

module.exports = {
  defineAdapter,
  normalizeItem,
  assignPaths,
  joinPath,
  parentPathOf,
  baseName,
  requireCapability,
  delay
};
