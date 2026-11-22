/* ============================================================================
   Library Explorer — composition root.

   Three services, one store, one database handle. The composition is here (and
   not in each caller) so the indexer and the organizer cannot end up with
   different ideas of where the library is, which is the failure mode that makes
   "move" work in one view and silently fail in another.
   ========================================================================== */

const { createIndexService } = require('./index-service');
const { createQueryService } = require('./query-service');
const { createOrganizeService } = require('./organize-service');
const { SCOPES, VIEW_MODES, SORT_KEYS, READING_STATES, SYNC_STATES, DOC_TYPES, SCAN_LIMITS } = require('./contracts');

function createExplorerService({ store, booksDir, trash = null, trashDirs = null, onChanged = null } = {}) {
  if (!store) throw new Error('createExplorerService needs a store');

  const index = createIndexService({ store, booksDir });
  const query = createQueryService({ store });
  const organize = createOrganizeService({
    store,
    booksDir,
    indexService: index,
    trash,
    trashDirs
  });

  function changed() {
    if (typeof onChanged === 'function') {
      try {
        onChanged();
      } catch (_) {
        /* a listener must not fail the operation that succeeded */
      }
    }
  }

  /** Everything the renderer needs to build its own chrome, in one round trip. */
  function describe() {
    return {
      sections: SCOPES,
      viewModes: VIEW_MODES,
      sortKeys: Object.entries(SORT_KEYS).map(([id, spec]) => ({ id, label: spec.label, defaultOrder: spec.defaultOrder })),
      readingStates: READING_STATES,
      syncStates: SYNC_STATES,
      docTypes: DOC_TYPES,
      limits: { ...SCAN_LIMITS }
    };
  }

  return {
    index,
    query,
    organize,
    describe,
    changed,
    status() {
      return index.status();
    },
    dispose() {
      index.dispose();
      query.dispose();
    }
  };
}

module.exports = { createExplorerService };
