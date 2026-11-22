/* ============================================================================
   Cloud indexer: provider item -> library book.

   A cloud document becomes a real `books` row, which is the whole reason the
   reader, annotations, reading progress, tags, categories, search and the
   knowledge graph work on it without knowing it is in the cloud. The indexer
   owns exactly one direction of that mapping:

     cloud_items (provider truth)  ->  books (library identity)

   Rules, each protecting something a user would notice if it were violated:

   * **Provider identity columns are written here and nowhere else.** `path` is
     a synthetic `cloud://` locator, not a filesystem path, so a stray
     `existsSync` cannot mistake a cloud row for a local file. `remote_url`
     stays null: these documents are fetched through the adapter, with the
     account's token, never through the public share-link path.
   * **A user's title survives a provider rename.** On first index the title is
     the filename without its extension. On a later sync the title is replaced
     only when it still equals the title derived from the *previous* provider
     name. A title the user edited is theirs.
   * **A deletion upstream is not a deletion locally.** The book row, its
     annotations, its reading position and its categories all stay; the row is
     marked unavailable and a conflict row explains why.
   * **Batch writes share one transaction.** A 1,000-item page either lands or
     does not; a half-applied page would make the next sync's diff meaningless.
   ========================================================================== */

const { CloudError } = require('./errors');
const { ERROR_CODES, AVAILABILITY, formatOf, isDocument } = require('./constants');

/** Strip a known document extension for a display title. */
function deriveTitle(name) {
  return String(name || 'Untitled').replace(/\.(pdf|epub)$/i, '') || 'Untitled';
}

/** Synthetic, unmistakably-not-a-file locator for a cloud book. */
function cloudLocator(provider, remoteId) {
  return `cloud://${provider}/${encodeURIComponent(remoteId)}`;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} options.repo
 * @param {Function} [options.log]
 */
function createIndexer(options = {}) {
  const { store, repo } = options;
  const log = typeof options.log === 'function' ? options.log : () => {};
  if (!store || !repo) throw new CloudError(ERROR_CODES.INTERNAL, 'The indexer needs the store and the cloud repo.');

  /**
   * Index one provider item. Returns { book, action } where action is
   * 'added' | 'updated' | 'unchanged' | 'skipped' | 'removed'.
   */
  function indexItem(item, account, context = {}) {
    if (!item) return { book: null, action: 'skipped' };
    if (item.deleted) return removeItem(item, account, context);
    if (item.isFolder) return { book: null, action: 'skipped' };
    if (!isDocument({ name: item.name, mimeType: item.mimeType })) {
      return { book: null, action: 'skipped', reason: 'unsupported-file' };
    }

    const existing = repo.items.byRemote(account.id, item.remoteId);
    if (!existing) {
      // The sync engine upserts the item before indexing it. A missing row here
      // means a caller bypassed that contract; index it anyway so no document
      // is silently dropped.
      const created = repo.items.upsert({ ...item, accountId: account.id, provider: account.provider });
      return indexItem(created.item, account, context);
    }

    if (existing.bookId) {
      const book = store.getBook(existing.bookId);
      if (book) {
        const patch = {};
        // A title is auto-derived until the user edits it. `cloud_auto_title`
        // remembers what the indexer last wrote, so a provider rename updates
        // only a title that is still the derived one.
        const nextTitle = deriveTitle(item.name);
        const autoTitle = book.cloud_auto_title || null;
        const wasDerived = autoTitle != null
          ? book.title === autoTitle
          : book.title === deriveTitle(context.previousName || existing.name);
        if (wasDerived && book.title !== nextTitle) {
          patch.title = nextTitle;
          patch.cloudAutoTitle = nextTitle;
        }
        if (existing.sizeBytes !== item.sizeBytes) patch.sizeBytes = item.sizeBytes;
        if (existing.path !== item.path) {
          // The provider path is display provenance; `books.path` is the
          // synthetic locator and never changes for a given item.
          patch.modifiedAt = item.modifiedAt || book.modified_at;
        }
        if (item.modifiedAt && item.modifiedAt !== book.modified_at) patch.modifiedAt = item.modifiedAt;
        const changed = Object.keys(patch).length > 0;
        if (changed) {
          store.updateBook(book.id, patch);
          return { book: store.getBook(book.id), action: 'updated' };
        }
        return { book, action: 'unchanged' };
      }
      // The book row vanished (removed from library). Recreate it, but keep the
      // item row's identity so no provider data is lost.
      repo.items.setBook(existing.id, null);
    }

    const title = deriveTitle(item.name);
    const format = formatOf({ name: item.name, mimeType: item.mimeType });
    const id = store.addBook({
      title,
      path: cloudLocator(account.provider, item.remoteId),
      sizeBytes: item.sizeBytes,
      format
    });
    store.updateBook(id, {
      origin: 'remote',
      source: 'remote',
      cloudAutoTitle: title,
      remoteUrl: null,
      remoteProvider: account.provider,
      remoteId: item.remoteId,
      remoteEtag: item.revision || null,
      cloudItemId: existing.id,
      cloudAccountId: account.id,
      storageStatus: 'cloud',
      storageCheckedAt: new Date().toISOString()
    });
    repo.items.setBook(existing.id, id);
    repo.items.setAvailability(existing.id, AVAILABILITY.ONLINE, null, null);
    return { book: store.getBook(id), action: 'added' };
  }

  /**
   * A provider deletion. The book stays; its availability changes and a
   * conflict explains what happened. `removed` is the count the run reports.
   */
  function removeItem(item, account, context = {}) {
    const existing = item.remoteId
      ? repo.items.byRemote(account.id, item.remoteId)
      : findByPath(account.id, item.path);
    if (!existing) return { book: null, action: 'unchanged' };
    repo.items.markTrashed(existing.id);
    repo.events.add({
      accountId: account.id,
      kind: 'remote-deleted',
      bookId: existing.bookId || null,
      itemId: existing.id,
      message: `${existing.name} is no longer in ${account.provider}.`
    });
    if (existing.bookId) {
      const book = store.getBook(existing.bookId);
      if (book) {
        store.updateBook(book.id, {
          storageStatus: 'missing',
          storageCheckedAt: new Date().toISOString()
        });
        repo.conflicts.add({
          accountId: account.id,
          itemId: existing.id,
          bookId: book.id,
          kind: 'remote-deleted',
          localValue: { title: book.title, origin: book.origin },
          remoteValue: { provider: account.provider, path: existing.path, deletedAt: new Date().toISOString() }
        });
      }
    }
    return { book: existing.bookId ? store.getBook(existing.bookId) : null, action: 'removed' };
  }

  function findByPath(accountId, path) {
    if (!path) return null;
    const items = repo.items.listByAccount(accountId);
    return items.find((entry) => entry.path === path) || null;
  }

  /**
   * Apply one sync page inside one transaction.
   * @returns {{added, updated, removed, unchanged, skipped}}
   */
  function applyPage(items, account, context = {}) {
    const counts = { added: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0 };
    const run = repo.raw.transaction(() => {
      for (const incoming of items) {
        let item = incoming;
        let pageContext = context;
        if (!incoming.deleted) {
          const upserted = repo.items.upsert({
            ...incoming,
            accountId: account.id,
            provider: account.provider
          });
          item = upserted.item;
          // The name before this upsert lets the indexer distinguish a title it
          // derived from the old filename from a title the user chose.
          pageContext = { ...context, previousName: upserted.before ? upserted.before.name : null };
        }
        const result = indexItem(item, account, pageContext);
        const action = result.action === 'skipped' ? 'skipped' : result.action;
        if (counts[action] != null) counts[action] += 1;
      }
    });
    try {
      run();
    } catch (err) {
      log(`cloud: indexer page failed: ${err && err.message}`);
      throw err;
    }
    return counts;
  }

  /** Re-run dedupe for the books a page touched, cheaply (size collisions). */
  function booksFromPage() {
    return store.listAll({}) || [];
  }

  return { indexItem, applyPage, removeItem, deriveTitle, cloudLocator, booksFromPage };
}

module.exports = { createIndexer, deriveTitle, cloudLocator };
