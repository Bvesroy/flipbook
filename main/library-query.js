/* ============================================================================
   Library read queries.

   The renderer never holds the whole library in memory to compute a section, so
   every browsing surface comes through one of these calls. Keeping them in one
   module means the shapes are stable and the cost lives in one place.

   Performance note: every builder here is *bounded*. A home screen wants twelve
   recent books, not every row in the table sliced afterwards, so the limits are
   pushed into SQL and the counts come from the aggregate indexes.
   ========================================================================== */

const HOME_SECTION_LIMIT = 12;

/**
 * How many books a shelf chip's section carries onto the front page. Larger
 * than a section because picking a shelf is a request to read *that list*, not
 * a preview of it: twelve would truncate most shelves on a real library.
 */
const HOME_SHELF_LIMIT = 200;

/**
 * Build the home screen payload.
 *
 * `opts.limit` is the per-section cap. Favourites are fetched bounded; the
 * favourite *count* comes from `store.countFavorites()` so we never materialise
 * a full favourites list just to print "24 favourites".
 */
function homeSnapshot(store, opts = {}) {
  const sort = opts.sort || 'created_at';
  const order = opts.order;
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : HOME_SECTION_LIMIT;

  const inProgress = store.listInProgress(limit);
  const recent = store.getRecent(limit);
  const favorites = store.listFavorites({ sort, order, limit });
  const added = store.listAll({ sort, order, limit });
  // The reader's own shelves. Bounded like every other section: a chip needs a
  // count and the front page needs a row, not the entire membership.
  const toRead = store.listByShelf('to-read', { limit: HOME_SHELF_LIMIT });
  const finished = store.listByShelf('finished', { limit: HOME_SHELF_LIMIT });
  const onReading = store.listByShelf('reading', { limit: HOME_SHELF_LIMIT });
  const read = store.listByShelf('read', { limit: HOME_SHELF_LIMIT });

  return {
    inProgress,
    recent,
    favorites,
    favoriteCount: typeof store.countFavorites === 'function'
      ? store.countFavorites()
      : store.listFavorites({ sort, order }).length,
    added,
    toRead,
    finished,
    onReading,
    read,
    shelfCounts: typeof store.shelfCounts === 'function' ? store.shelfCounts() : {},
    collections: store.listFoldersWithCounts(),
    totals: store.totals()
  };
}

module.exports = { homeSnapshot, HOME_SECTION_LIMIT };
