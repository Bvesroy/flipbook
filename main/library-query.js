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
 * Normalize favorite flags on a book row so both `is_favorite` (0|1) and
 * `favorite` (boolean) are consistently present for Home and 3D shelf views.
 */
function withFavoriteFlags(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const fav = Boolean(row.is_favorite || row.favorite);
    return {
      ...row,
      is_favorite: fav ? 1 : 0,
      favorite: fav
    };
  });
}

/**
 * Build the home screen payload.
 *
 * `opts.limit` is the per-section cap. Favourites are fetched up to
 * `HOME_SHELF_LIMIT` (matching the other shelves) so newly tagged favourites
 * always appear on the Home Favourites shelf and 3D bookshelf, while the
 * favourite *count* comes from `store.countFavorites()`.
 */
function homeSnapshot(store, opts = {}) {
  const sort = opts.sort || 'created_at';
  const order = opts.order;
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : HOME_SECTION_LIMIT;
  const shelfLimit = Math.max(limit, HOME_SHELF_LIMIT);

  const inProgress = withFavoriteFlags(store.listInProgress(limit));
  const recent = withFavoriteFlags(store.getRecent(limit));
  const favorites = withFavoriteFlags(store.listFavorites({ sort, order, limit: shelfLimit }));
  const added = withFavoriteFlags(store.listAll({ sort, order, limit }));
  // The reader's own shelves. Bounded like every other section: a chip needs a
  // count and the front page needs a row, not the entire membership.
  const toRead = withFavoriteFlags(store.listByShelf('to-read', { limit: HOME_SHELF_LIMIT }));
  const finished = withFavoriteFlags(store.listByShelf('finished', { limit: HOME_SHELF_LIMIT }));
  const onReading = withFavoriteFlags(store.listByShelf('reading', { limit: HOME_SHELF_LIMIT }));
  const read = withFavoriteFlags(store.listByShelf('read', { limit: HOME_SHELF_LIMIT }));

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

module.exports = { homeSnapshot, withFavoriteFlags, HOME_SECTION_LIMIT, HOME_SHELF_LIMIT };
