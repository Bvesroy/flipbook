/* ============================================================================
   Cloud Explorer: the service.

   Composition root for the feature. It owns the lifecycle of the vault, the
   OAuth manager, the adapters, the sync engine and the download manager, and
   exposes a small, renderer-shaped API that `main/cloud/ipc.js` forwards over
   IPC. Nothing above this file knows about a provider's protocol; nothing below
   it knows about a window.

   Account lifecycle is the part with the most user-visible consequences:

     connect(provider)     authorize -> identify the account -> store tokens
                           encrypted -> create the row -> first sync
     disconnect(account)    revoke at the provider when the provider supports
                           it -> delete tokens -> mark cloud books unavailable
                           -> delete cloud rows. Local files and annotations
                           survive. The provider's files are never touched.
     reauthorize(account)   same flow, updating the existing row, keeping the
                           cursor so the next sync is incremental.

   A disconnect is deliberately the only operation that removes cloud rows, and
   it still does not delete a book row: the documents remain in the library with
   their reading history, and say they are no longer connected.
   ========================================================================== */

const path = require('node:path');
const { CloudError } = require('./errors');
const {
  ERROR_CODES, PROVIDERS, ACCOUNT_STATUS, AVAILABILITY, CAPABILITIES,
  CONFLICT_KINDS, CONFLICT_RESOLUTIONS, DUPLICATE_REASONS, sourceLabel, isKnownProvider
} = require('./constants');
const { createConfig } = require('./config');
const { createVault } = require('./credentials');
const { createTransport } = require('./transport');
const { createOAuthManager } = require('./oauth');
const { adapterFor, list: listAdapters } = require('./providers');
const { createIndexer } = require('./indexer');
const { createDeduper } = require('./dedupe');
const { createDownloads } = require('./downloads');
const { createSyncEngine } = require('./sync');
const { createGraphData } = require('./graph-data');

function createCloudService(options = {}) {
  const { store, userData, openExternal } = options;
  if (!store || !userData || typeof openExternal !== 'function') {
    throw new CloudError(ERROR_CODES.INTERNAL, 'The cloud service is missing a dependency.');
  }
  const log = typeof options.log === 'function' ? options.log : () => {};
  const emit = typeof options.emit === 'function' ? options.emit : () => {};
  const repo = store.cloud;

  const config = createConfig({ dir: path.join(userData, 'cloud'), log });
  const vault = createVault({ userData, log });
  const transport = createTransport({ log, fetchImpl: options.fetchImpl });
  const oauth = createOAuthManager({ transport, config, vault, openExternal, log });
  const indexer = createIndexer({ store, repo, log });
  const deduper = createDeduper({ store, repo, log });
  const downloads = createDownloads({
    store, repo, oauth, transport, adapterFor,
    dirs: { userData },
    emit,
    log
  });
  const sync = createSyncEngine({
    store, repo, oauth, transport, adapterFor, indexer, deduper, emit, log
  });
  const graph = createGraphData({ store, repo, log });

  let started = false;
  let stopScheduler = null;

  /**
   * Status is the renderer's one snapshot. It contains no token, no path inside
   * the vault, and no provider payload — only what the UI must paint.
   */
  function status() {
    const accounts = repo.accounts.list().map((account) => {
      const adapter = isKnownProvider(account.provider) ? adapterFor(account.provider) : null;
      const lastRun = repo.runs.latest(account.id);
      return {
        id: account.id,
        provider: account.provider,
        providerLabel: adapter ? adapter.label : sourceLabel(account.provider),
        email: account.email,
        displayName: account.displayName,
        avatarUrl: account.avatarUrl,
        status: account.status,
        writeEnabled: account.writeEnabled,
        connectedAt: account.connectedAt,
        lastSyncAt: account.lastSyncAt,
        lastSyncStatus: account.lastSyncStatus,
        lastError: account.lastError,
        documents: repo.items.countByAccount(account.id),
        lastRun: lastRun ? {
          status: lastRun.status,
          startedAt: lastRun.startedAt,
          finishedAt: lastRun.finishedAt,
          added: lastRun.added,
          updated: lastRun.updated,
          removed: lastRun.removed,
          scanned: lastRun.scanned,
          stopReason: lastRun.stopReason,
          error: lastRun.error
        } : null
      };
    });
    const stats = repo.stats();
    return {
      accounts,
      stats,
      sync: sync.status(),
      conflicts: repo.conflicts.open(),
      duplicates: repo.duplicates.list(),
      providers: listAdapters(),
      configuration: config.describe(),
      security: {
        vaultAvailable: vault.available(),
        vaultName: vault.cipherName(),
        // No token value ever appears in this object, by construction.
        tokensExposedToRenderer: false
      },
      supported: {
        duplicates: true,
        upload: true,
        delete: false // Flipbook never deletes a provider file from this UI
      }
    };
  }

  /** Connect an OAuth provider, or add the local iCloud source. */
  async function connect(request = {}) {
    const provider = request.provider;
    if (!isKnownProvider(provider)) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, `${provider} is not a supported provider.`);
    }
    const adapter = adapterFor(provider);
    if (adapter.authKind === 'local') {
      return connectLocal(adapter, request);
    }
    if (!vault.available()) {
      throw new CloudError(
        ERROR_CODES.INTERNAL,
        `Secure credential storage (${vault.cipherName()}) is unavailable, so Flipbook cannot store a cloud token.`,
        { details: { cipher: vault.cipherName() } }
      );
    }
    const tokens = await oauth.authorize(adapter, { write: Boolean(request.write), signal: request.signal });
    const ctx = { account: null, accessToken: tokens.accessToken, transport, log };
    let identity;
    try {
      identity = await adapter.getAccount(ctx);
    } catch (err) {
      await adapter.revoke({ ...ctx, refreshToken: tokens.refreshToken }).catch(() => {});
      throw err instanceof CloudError ? err : CloudError.from(err);
    }
    const account = repo.accounts.upsert({
      provider,
      externalId: identity.externalId,
      email: identity.email,
      displayName: identity.displayName,
      avatarUrl: identity.avatarUrl,
      scopes: (config.clientFor(provider, { write: Boolean(request.write) }) || {}).scopes || [],
      status: ACCOUNT_STATUS.CONNECTED,
      writeEnabled: Boolean(request.write),
      rootPath: identity.rootPath || null
    });
    await vault.set(account.id, tokens);
    repo.events.add({ accountId: account.id, kind: 'connected', message: `${adapter.label} connected as ${identity.email || identity.displayName || 'account'}` });
    emit('cloud:account', { action: 'connected', accountId: account.id, provider });
    log(`cloud: connected ${provider} account ${account.id}`);
    // First sync is part of connecting: an account with no index is not usable
    // and the user should not have to press a second button to see anything.
    sync.syncAccount(account, { kind: 'full' }).catch((err) => {
      log(`cloud: first sync after connect failed: ${err && err.message}`);
    });
    return { account: publicAccount(account), status: status() };
  }

  async function connectLocal(adapter, request) {
    const root = identityRoot(request);
    const ctx = { account: { rootPath: root }, accessToken: null, transport, log };
    const identity = await adapter.getAccount(ctx);
    const account = repo.accounts.upsert({
      provider: adapter.id,
      externalId: identity.externalId,
      email: null,
      displayName: identity.displayName,
      avatarUrl: identity.avatarUrl,
      scopes: [],
      status: ACCOUNT_STATUS.CONNECTED,
      writeEnabled: true,
      rootPath: identity.rootPath || root
    });
    repo.events.add({ accountId: account.id, kind: 'connected', message: 'iCloud Drive added' });
    emit('cloud:account', { action: 'connected', accountId: account.id, provider: adapter.id });
    sync.syncAccount(account, { kind: 'full' }).catch((err) => {
      log(`cloud: iCloud scan failed: ${err && err.message}`);
    });
    return { account: publicAccount(account), status: status() };
  }

  function identityRoot(request) {
    if (request && typeof request.rootPath === 'string' && request.rootPath.trim()) return request.rootPath.trim();
    return null;
  }

  function publicAccount(account) {
    return {
      id: account.id,
      provider: account.provider,
      providerLabel: sourceLabel(account.provider),
      email: account.email,
      displayName: account.displayName,
      status: account.status,
      writeEnabled: account.writeEnabled,
      connectedAt: account.connectedAt,
      rootPath: account.rootPath
    };
  }

  /**
   * Disconnect. Tokens go, cloud rows go, cloud membership on books goes.
   * Files at the provider and files on this Mac stay.
   */
  async function disconnect(request = {}) {
    const account = repo.accounts.get(request.accountId);
    if (!account) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That account is not connected.');
    const adapter = adapterFor(account.provider);
    if (request.revoke !== false) {
      try {
        const tokens = await vault.get(account.id);
        if (tokens) {
          await adapter.revoke({
            account: account,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            transport,
            log
          });
        }
      } catch (err) {
        // A failed revoke must not block a local disconnect; the user asked to
        // remove it here, and the token is about to be deleted anyway.
        log(`cloud: revoke at ${account.provider} failed: ${err && err.message}`);
      }
    }
    const items = repo.items.listByAccount(account.id);
    for (const item of items) {
      if (!item.bookId) continue;
      store.updateBook(item.bookId, {
        cloudItemId: null,
        cloudAccountId: null,
        storageStatus: 'missing',
        storageCheckedAt: new Date().toISOString()
      });
    }
    await vault.delete(account.id);
    repo.accounts.remove(account.id);
    repo.events.add({ accountId: account.id, kind: 'disconnected', message: `${adapter.label} disconnected` });
    emit('cloud:account', { action: 'disconnected', accountId: account.id, provider: account.provider });
    log(`cloud: disconnected ${account.provider} account ${account.id}`);
    return { ok: true, status: status() };
  }

  /** Re-run authorization for an existing account, keeping its cursor. */
  async function reauthorize(request = {}) {
    const account = repo.accounts.get(request.accountId);
    if (!account) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That account is not connected.');
    if (account.provider === PROVIDERS.ICLOUD) {
      return connectLocal(adapterFor(account.provider), {});
    }
    const adapter = adapterFor(account.provider);
    const tokens = await oauth.authorize(adapter, { write: account.writeEnabled, signal: request.signal });
    const ctx = { account, accessToken: tokens.accessToken, transport, log };
    const identity = await adapter.getAccount(ctx);
    if (identity.externalId && identity.externalId !== account.externalId) {
      // A different account was authorised. Do not silently hijack the row; the
      // caller must connect it as a new account.
      throw new CloudError(
        ERROR_CODES.AUTH_DENIED,
        `That browser session authorized a different ${adapter.label} account. Add it as a new account instead.`,
        { details: { expected: account.email, got: identity.email } }
      );
    }
    await vault.set(account.id, tokens);
    repo.accounts.setStatus(account.id, ACCOUNT_STATUS.CONNECTED, null);
    repo.events.add({ accountId: account.id, kind: 'reauthorized', message: `${adapter.label} reauthorized` });
    return { account: publicAccount(repo.accounts.get(account.id)), status: status() };
  }

  async function setWriteEnabled(request = {}) {
    const account = repo.accounts.get(request.accountId);
    if (!account) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That account is not connected.');
    const adapter = adapterFor(account.provider);
    if (request.enabled && !adapter.capabilities.includes(CAPABILITIES.UPLOAD)) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, `${adapter.label} cannot accept uploads.`);
    }
    if (account.provider !== PROVIDERS.ICLOUD) {
      await reauthorize({ accountId: account.id });
    }
    repo.accounts.upsert({
      provider: account.provider,
      externalId: account.externalId,
      email: account.email,
      displayName: account.displayName,
      avatarUrl: account.avatarUrl,
      scopes: account.scopes,
      status: account.status,
      writeEnabled: Boolean(request.enabled),
      rootPath: account.rootPath,
      settings: account.settings
    });
    return status();
  }

  // ------------------------------- listing ---------------------------------

  /** Cloud documents as library rows, with their provider facts attached. */
  function listCloud(request = {}) {
    const rows = repo.listCloudBooks({
      accountId: request.accountId || null,
      limit: Math.min(Number(request.limit) || 500, 5000),
      offset: Math.max(Number(request.offset) || 0, 0)
    });
    const accounts = new Map(repo.accounts.list().map((account) => [account.id, account]));
    let books = rows.map((row) => decorate(row, accounts));
    books = applyFilters(books, request.filters || {});
    if (request.query) {
      const q = String(request.query).toLowerCase();
      books = books.filter((book) => `${book.title || ''} ${book.author || ''} ${book.cloud.path || ''}`.toLowerCase().includes(q));
    }
    books = sortRows(books, request.sort, request.order);
    return { books, total: books.length, facets: repo.facets({ accountId: request.accountId || null }) };
  }

  /**
   * All Files: offline, imported, cloud and synced documents in one list.
   *
   * Duplicate groups collapse to one row. The row keeps *every* source, because
   * hiding the fact that the same paper is also in Drive is exactly the
   * information the user needs to decide what to keep offline.
   */
  function listAllFiles(request = {}) {
    const all = store.listAll({}) || [];
    const accounts = new Map(repo.accounts.list().map((account) => [account.id, account]));
    const items = new Map();
    for (const book of all) {
      if (book.cloud_item_id) {
        const item = repo.items.get(book.cloud_item_id);
        if (item) items.set(book.id, item);
      }
    }
    const duplicatePairs = repo.duplicates.list();
    const canonical = new Map();
    const sourcesByBook = new Map();
    const canonicalOf = (id) => canonical.get(id) || id;

    for (const pair of duplicatePairs) {
      const primary = canonicalOf(pair.primaryBookId);
      const duplicate = canonicalOf(pair.duplicateBookId);
      const keep = Math.min(primary, duplicate);
      canonical.set(pair.primaryBookId, keep);
      canonical.set(pair.duplicateBookId, keep);
      canonical.set(primary, keep);
      canonical.set(duplicate, keep);
    }

    for (const book of all) {
      const canonicalId = canonicalOf(book.id);
      if (!sourcesByBook.has(canonicalId)) sourcesByBook.set(canonicalId, []);
      sourcesByBook.get(canonicalId).push(book.id);
    }

    const byId = new Map(all.map((book) => [book.id, book]));
    const rows = [];
    for (const [canonicalId, ids] of sourcesByBook) {
      const books = ids.map((id) => byId.get(id)).filter(Boolean);
      const primary = books.find((book) => (book.origin || book.source) !== 'remote') || books[0];
      if (!primary) continue;
      const sources = books.map((book) => {
        const item = items.get(book.id);
        const cloud = Boolean(item) || (book.origin || book.source) === 'remote';
        const provider = item ? item.provider : book.remote_provider || null;
        return {
          kind: cloud ? 'cloud' : 'local',
          provider: cloud ? provider : null,
          providerLabel: cloud ? sourceLabel(provider) : 'On this Mac',
          bookId: book.id,
          availability: item ? item.availability : (book.offline_copy_path ? AVAILABILITY.OFFLINE : AVAILABILITY.ONLINE),
          path: item ? item.path : book.path
        };
      });
      // Drop an exact duplicate source entry (same book id twice cannot happen,
      // but the guard keeps the badge strip honest if a mapping is re-run).
      const uniqueSources = [];
      const seen = new Set();
      for (const source of sources) {
        const key = `${source.kind}:${source.provider || ''}:${source.bookId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueSources.push(source);
      }
      const row = decorate(primary, accounts, items.get(primary.id));
      row.duplicateSources = uniqueSources;
      row.sources = uniqueSources;
      row.sourceCount = uniqueSources.length;
      row.duplicateOf = uniqueSources.filter((source) => source.bookId !== primary.id);
      rows.push(row);
    }

    let books = applyFilters(rows, request.filters || {});
    if (request.query) {
      const q = String(request.query).toLowerCase();
      books = books.filter((book) => `${book.title || ''} ${book.author || ''} ${book.cloud && book.cloud.path ? book.cloud.path : ''}`.toLowerCase().includes(q));
    }
    books = sortRows(books, request.sort, request.order);
    return {
      books,
      total: books.length,
      stats: {
        documents: books.length,
        local: books.filter((book) => book.sources.some((s) => s.kind === 'local')).length,
        cloud: books.filter((book) => book.sources.some((s) => s.kind === 'cloud')).length,
        multiSource: books.filter((book) => book.sourceCount > 1).length
      }
    };
  }

  function decorate(book, accounts, item) {
    const account = book.cloud_account_id ? accounts.get(book.cloud_account_id) : null;
    const cloudItem = item || (book.cloud_item_id ? repo.items.get(book.cloud_item_id) : null);
    return {
      ...book,
      sourceKind: cloudItem || (book.origin || book.source) === 'remote' ? 'cloud' : 'local',
      sourceLabel: cloudItem || (book.origin || book.source) === 'remote'
        ? sourceLabel(cloudItem ? cloudItem.provider : book.remote_provider)
        : 'On this Mac',
      account: account ? { id: account.id, email: account.email, displayName: account.displayName, provider: account.provider } : null,
      cloud: cloudItem ? {
        itemId: cloudItem.id,
        accountId: cloudItem.accountId,
        provider: cloudItem.provider,
        providerLabel: sourceLabel(cloudItem.provider),
        path: cloudItem.path,
        name: cloudItem.name,
        folder: cloudItem.path.replace(/\/[^/]+$/, '') || '/',
        availability: cloudItem.availability,
        revision: cloudItem.revision,
        webUrl: cloudItem.webUrl,
        sizeBytes: cloudItem.sizeBytes,
        modifiedAt: cloudItem.modifiedAt
      } : null
    };
  }

  function applyFilters(rows, filters) {
    let out = rows;
    const eq = (field, value) => {
      if (value == null || value === '') return;
      const wanted = String(value).toLowerCase();
      out = out.filter((row) => String(row[field] || '').toLowerCase() === wanted);
    };
    if (filters.source) {
      const wanted = String(filters.source).toLowerCase();
      out = out.filter((row) => {
        const sources = row.sources || [row];
        return sources.some((source) => String(source.provider || source.kind).toLowerCase() === wanted);
      });
    }
    eq('subject', filters.subject);
    eq('category', filters.category);
    eq('subcategory', filters.subtopic || filters.subcategory);
    eq('author', filters.author);
    eq('format', filters.format || filters.fileType);
    if (filters.folder) {
      const wanted = String(filters.folder);
      out = out.filter((row) => row.cloud && row.cloud.folder === wanted);
    }
    if (filters.status) {
      const wanted = String(filters.status);
      out = out.filter((row) => {
        if (wanted === 'offline') return Boolean(row.offline_copy_path) || (row.cloud && row.cloud.availability === AVAILABILITY.OFFLINE);
        if (wanted === 'online') return row.cloud && row.cloud.availability !== AVAILABILITY.OFFLINE;
        if (wanted === 'unread') return !row.last_opened_at;
        if (wanted === 'reading') return Boolean(row.last_opened_at) && !(Number(row.last_page) >= Number(row.page_count));
        if (wanted === 'finished') return Boolean(row.page_count) && Number(row.last_page) >= Number(row.page_count);
        return true;
      });
    }
    if (filters.recent) {
      const days = Number(filters.recent);
      if (Number.isFinite(days) && days > 0) {
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        out = out.filter((row) => {
          const when = Date.parse(row.last_opened_at || row.modified_at || row.created_at || 0);
          return Number.isFinite(when) && when >= cutoff;
        });
      }
    }
    if (filters.tag) {
      const tag = String(filters.tag).toLowerCase();
      const tagged = new Set();
      try {
        const rowsWithTag = store.listBooksByTag
          ? store.listBooksByTag(filters.tag)
          : [];
        for (const row of rowsWithTag) tagged.add(row.id);
      } catch (_) {}
      out = out.filter((row) => tagged.has(row.id));
    }
    return out;
  }

  function sortRows(rows, sort, order = 'asc') {
    const dir = String(order).toLowerCase() === 'desc' ? -1 : 1;
    const key = sort || 'title';
    const value = (row) => {
      switch (key) {
        case 'size_bytes': return Number(row.size_bytes) || 0;
        case 'modified_at': return Date.parse(row.modified_at || row.created_at || 0) || 0;
        case 'created_at': return Date.parse(row.created_at || 0) || 0;
        case 'last_opened_at': return Date.parse(row.last_opened_at || 0) || 0;
        case 'author': return String(row.author || '').toLowerCase();
        case 'format': return String(row.format || '');
        case 'page_count': return Number(row.page_count) || 0;
        default: return String(row.title || '').toLowerCase();
      }
    };
    return rows.slice().sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
  }

  function tree(request = {}) {
    const account = repo.accounts.get(request.accountId);
    if (!account) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That account is not connected.');
    return { account: publicAccount(account), tree: repo.items.tree(account.id) };
  }

  function facets(request = {}) {
    return repo.facets({ accountId: request.accountId || null });
  }

  // ------------------------------ documents --------------------------------

  /** Ensure the bytes are here, then let the existing reader open the book. */
  async function openDocument(request = {}) {
    const bookId = Number(request.bookId);
    if (!Number.isFinite(bookId)) throw new CloudError(ERROR_CODES.INTERNAL, 'A book id is required.');
    const result = await downloads.ensureLocal(bookId, { pin: Boolean(request.pin), signal: request.signal });
    return {
      bookId,
      path: result.path,
      cached: Boolean(result.cached),
      pinned: Boolean(result.pinned),
      stale: Boolean(result.stale)
    };
  }

  async function ensureLocal(request = {}) {
    return openDocument(request);
  }

  async function pin(request = {}) {
    const bookId = Number(request.bookId);
    const result = await downloads.ensureLocal(bookId, { pin: true, signal: request.signal });
    return { bookId, path: result.path, pinned: true };
  }

  async function unpin(request = {}) {
    await downloads.removeOffline(Number(request.bookId));
    return { ok: true };
  }

  function cancelDownload(request = {}) {
    return { cancelled: downloads.cancel(Number(request.bookId)) };
  }

  async function upload(request = {}) {
    const uploaded = await downloads.upload({
      bookId: Number(request.bookId),
      parentRemoteId: request.parentRemoteId || null,
      name: request.name || null,
      folderPath: request.folderPath || null
    });
    if (uploaded) {
      const indexed = indexer.indexItem(uploaded, repo.accounts.get(Number(request.accountId) || (repo.items.byRemote(Number(request.accountId), uploaded.remoteId) || {}).accountId));
      return { ok: true, item: uploaded, book: indexed.book };
    }
    return { ok: true, item: null };
  }

  async function resolveConflict(request = {}) {
    const conflictId = Number(request.conflictId);
    const resolution = request.resolution;
    if (!Object.values(CONFLICT_RESOLUTIONS).includes(resolution)) {
      throw new CloudError(ERROR_CODES.INTERNAL, `Unknown resolution: ${resolution}`);
    }
    const open = repo.conflicts.open();
    const conflict = open.find((entry) => entry.id === conflictId);
    if (!conflict) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That conflict is no longer open.');
    const bookId = conflict.bookId;
    if (resolution === CONFLICT_RESOLUTIONS.KEEP_REMOTE && bookId) {
      // Removing the local copy makes the next open fetch the provider's
      // current revision. It does not upload, and it does not touch the remote.
      await downloads.removeOffline(bookId).catch((err) => {
        log(`cloud: could not drop the stale copy for book ${bookId}: ${err && err.message}`);
      });
    }
    if (resolution === CONFLICT_RESOLUTIONS.KEEP_BOTH && bookId) {
      if (!request.confirmUpload) {
        throw new CloudError(ERROR_CODES.CONFLICT, 'Keeping both copies uploads the local one under a new name. Confirm to proceed.');
      }
      await upload({ bookId, accountId: conflict.accountId, name: request.name || null });
    }
    repo.conflicts.resolve(conflictId, resolution);
    emit('cloud:conflict', { conflictId, resolution });
    return { ok: true, resolution, status: status() };
  }

  async function scanDuplicates(request = {}) {
    const result = await deduper.scan({ full: Boolean(request.full), signal: request.signal });
    emit('cloud:duplicates', { pairs: result.pairs, hashed: result.hashed });
    return result;
  }

  /**
   * The wrapped-open contract used by the renderer adapter: a cloud book with
   * no copy gets one first, and an unconnected cloud book says so instead of
   * failing deep inside the reader.
   */
  async function prepareOpen(request) {
    // The IPC surface passes one request object per call, while the renderer's
    // adapter and the internal callers pass a bare book id. Both are accepted
    // here, because binding an object into a positional query is exactly the
    // failure this guards: "Too few parameter values were provided".
    const bookId = Number(request && typeof request === 'object' ? request.bookId : request);
    if (!Number.isFinite(bookId)) return { cloud: false };
    const book = store.getBook(bookId);
    if (!book) return { cloud: false };
    if (!book.cloud_item_id) return { cloud: false, bookId };
    const account = book.cloud_account_id ? repo.accounts.get(book.cloud_account_id) : null;
    if (!account) {
      return {
        cloud: true,
        bookId,
        unavailable: true,
        reason: 'The account this document came from is no longer connected.'
      };
    }
    const result = await downloads.ensureLocal(bookId, {});
    return { cloud: true, bookId, path: result.path, cached: Boolean(result.cached) };
  }

  // ------------------------------ lifecycle --------------------------------

  function start() {
    if (started) return;
    started = true;
    try {
      const swept = repo.runs.sweepInterrupted();
      if (swept) log(`cloud: closed ${swept} sync run(s) interrupted by the last quit`);
    } catch (err) {
      log(`cloud: could not sweep interrupted runs: ${err && err.message}`);
    }
    if (options.autoSync !== false) {
      stopScheduler = sync.startScheduler({ intervalMs: options.syncIntervalMs });
    }
  }

  function stop() {
    started = false;
    sync.cancelAll();
    if (typeof stopScheduler === 'function') stopScheduler();
    stopScheduler = null;
  }

  return {
    start,
    stop,
    // status / configuration
    status,
    providers: listAdapters,
    configuration: () => config.describe(),
    setClient: (provider, payload) => config.setClient(provider, payload),
    // accounts
    connect,
    disconnect,
    reauthorize,
    setWriteEnabled,
    // sync
    syncAccount: (request) => sync.syncAccount(Number(request.accountId), { kind: request.full ? 'full' : 'manual', signal: request.signal }),
    syncAll: (request = {}) => sync.syncAll({ kind: request.full ? 'full' : 'manual', signal: request.signal }),
    cancelSync: (request) => ({ cancelled: sync.cancel(Number(request.accountId)) }),
    syncStatus: () => sync.status(),
    // listing
    listCloud,
    listAllFiles,
    tree,
    facets,
    duplicates: () => repo.duplicates.list(),
    duplicateMap: () => repo.duplicates.map(),
    scanDuplicates,
    dismissDuplicate: (request) => ({ ok: repo.duplicates.dismiss(Number(request.id)) }),
    // documents
    openDocument,
    ensureLocal,
    prepareOpen,
    pin,
    unpin,
    cancelDownload,
    upload,
    conflicts: () => repo.conflicts.open(),
    resolveConflict,
    // graph
    graph: (request) => graph.build(request),
    graphExtraEdges: (request) => graph.extraEdges(request),
    graphLegend: () => graph.legend(),
    // internals for tests and for the IPC layer's progress wiring
    _internals: { repo, config, vault, transport, oauth, indexer, deduper, downloads, sync, graph }
  };
}

module.exports = { createCloudService };
