/* ============================================================================
   Home Page Recommendation & Curation Engine.

   Provides:
   1. computeLocalRecommendations(snapshot, options) — deterministic, multi-signal
      local scoring for "Recently Read" and "Interested In / Recommended".
   2. getHomeRecommendations({ store, aiManager, forceRefresh, limit }) — runs
      the local engine first, optionally reranks with Gemini (or an active
      keyed AI provider) when configured, and caches AI results for 10 minutes.
   ========================================================================== */

const CACHE_TTL_MS = 10 * 60 * 1000;
const AI_TIMEOUT_MS = 15000;

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'you', 'your', 'about', 'after', 'all', 'also', 'any', 'but',
  'can', 'how', 'into', 'more', 'new', 'not', 'our', 'out', 'over', 'such',
  'than', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'under', 'up', 'use', 'using', 'what', 'when', 'where', 'which',
  'who', 'why', 'book', 'books', 'guide', 'handbook', 'manual', 'introduction',
  'intro', 'edition', 'ed', 'vol', 'volume', 'part', 'chapter', 'pdf', 'epub',
  'mobi', 'txt', 'doc', 'docx', 'second', 'third', 'fourth', 'revised'
]);

const recommendationCache = {
  signature: null,
  computedAtMs: 0,
  result: null
};

function clearRecommendationCache() {
  recommendationCache.signature = null;
  recommendationCache.computedAtMs = 0;
  recommendationCache.result = null;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function parseTimestampMs(ts) {
  if (ts == null || ts === '') return null;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
  const raw = String(ts).trim();
  if (!raw) return null;
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC without a Z suffix.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function ageInDays(ts, nowMs) {
  const ms = parseTimestampMs(ts);
  if (ms == null) return Infinity;
  return Math.max(0, (nowMs - ms) / 86400000);
}

function tokenizeTitle(title) {
  const raw = String(title || '').toLowerCase();
  if (!raw) return [];
  const parts = raw.split(/[^a-z0-9]+/g);
  const tokens = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || part.length < 2) continue;
    if (/^\d+$/.test(part) && part.length < 4) continue;
    if (STOPWORDS.has(part)) continue;
    if (!seen.has(part)) {
      seen.add(part);
      tokens.push(part);
    }
  }
  return tokens;
}

function capitalizeWord(word) {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function mapOrObjGet(container, key) {
  if (!container || key == null) return undefined;
  if (container instanceof Map) {
    return container.get(key) ?? container.get(String(key)) ?? container.get(Number(key));
  }
  if (typeof container === 'object') {
    return container[key] ?? container[String(key)];
  }
  return undefined;
}

function normalizeTagEntry(tag) {
  if (!tag) return null;
  if (typeof tag === 'string') {
    const name = tag.trim();
    return name ? { id: name.toLowerCase(), name, color: 'slate', icon: 'tag' } : null;
  }
  const name = String(tag.name || tag.label || '').trim();
  if (!name) return null;
  return {
    id: tag.id ?? name.toLowerCase(),
    name,
    color: tag.color || 'slate',
    icon: tag.icon || 'tag'
  };
}

function normalizeCollectionEntry(col) {
  if (col == null) return null;
  if (typeof col === 'string' || typeof col === 'number') {
    return { id: String(col), name: String(col) };
  }
  const id = col.id ?? col.folder_id ?? col.category_id ?? col.name;
  const name = String(col.name || col.title || id || '').trim();
  if (!name) return null;
  return { id: String(id), name };
}

function normalizeSnapshot(snapshot) {
  const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const books = Array.isArray(src.books) ? src.books : [];

  const tagsByBookId = new Map();
  const addTagForBook = (bookId, rawTag) => {
    const tag = normalizeTagEntry(rawTag);
    if (!tag) return;
    const key = String(bookId);
    if (!tagsByBookId.has(key)) tagsByBookId.set(key, []);
    const list = tagsByBookId.get(key);
    if (!list.some((t) => String(t.id) === String(tag.id) || t.name.toLowerCase() === tag.name.toLowerCase())) {
      list.push(tag);
    }
  };

  if (src.tagsByBookId) {
    const entries = src.tagsByBookId instanceof Map
      ? src.tagsByBookId.entries()
      : Object.entries(src.tagsByBookId);
    for (const [bookId, list] of entries) {
      if (Array.isArray(list)) {
        for (const t of list) addTagForBook(bookId, t);
      }
    }
  }
  if (Array.isArray(src.bookTags)) {
    for (const row of src.bookTags) {
      if (row && row.book_id != null) {
        addTagForBook(row.book_id, row);
      }
    }
  }

  const collectionsByBookId = new Map();
  const addCollectionForBook = (bookId, rawCol) => {
    const col = normalizeCollectionEntry(rawCol);
    if (!col) return;
    const key = String(bookId);
    if (!collectionsByBookId.has(key)) collectionsByBookId.set(key, []);
    const list = collectionsByBookId.get(key);
    if (!list.some((c) => c.id === col.id)) {
      list.push(col);
    }
  };

  const collectionLookup = new Map();
  if (Array.isArray(src.collections)) {
    for (const col of src.collections) {
      const norm = normalizeCollectionEntry(col);
      if (norm) collectionLookup.set(norm.id, norm);
    }
  }

  if (src.collectionsByBookId) {
    const entries = src.collectionsByBookId instanceof Map
      ? src.collectionsByBookId.entries()
      : Object.entries(src.collectionsByBookId);
    for (const [bookId, list] of entries) {
      if (Array.isArray(list)) {
        for (const c of list) {
          const idStr = typeof c === 'object' && c != null ? String(c.id ?? c.name ?? '') : String(c);
          addCollectionForBook(bookId, collectionLookup.get(idStr) || c);
        }
      }
    }
  }
  if (Array.isArray(src.bookCollections)) {
    for (const row of src.bookCollections) {
      if (row && row.book_id != null) {
        const colId = String(row.collection_id ?? row.category_id ?? row.folder_id ?? '');
        addCollectionForBook(row.book_id, collectionLookup.get(colId) || row.name || colId);
      }
    }
  }

  const activityByBookId = new Map();
  const rawSignals = src.activitySignals;
  if (rawSignals) {
    const signalSource = rawSignals.byBookId || rawSignals;
    if (signalSource instanceof Map) {
      for (const [k, v] of signalSource.entries()) activityByBookId.set(String(k), v);
    } else if (typeof signalSource === 'object') {
      for (const [k, v] of Object.entries(signalSource)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          activityByBookId.set(String(k), v);
        }
      }
    }
  }

  for (const book of books) {
    if (!book || book.id == null) continue;
    const key = String(book.id);
    if (Array.isArray(book.tags)) {
      for (const t of book.tags) addTagForBook(key, t);
    }
    const colIds = book.collectionIds || book.categoryIds;
    if (Array.isArray(colIds)) {
      for (const cid of colIds) {
        addCollectionForBook(key, collectionLookup.get(String(cid)) || cid);
      }
    }
    if (book.folder_id != null) {
      addCollectionForBook(key, collectionLookup.get(String(book.folder_id)) || {
        id: String(book.folder_id),
        name: book.folder_name || `Collection ${book.folder_id}`
      });
    }
  }

  return { books, tagsByBookId, collectionsByBookId, activityByBookId };
}

function getBookSignals(book, activityByBookId) {
  const sig = activityByBookId.get(String(book.id)) || {};
  const pageCount = Math.max(0, Number(book.page_count ?? book.pageCount ?? 0) || 0);
  const lastPage = Math.max(0, Number(book.last_page ?? book.lastPage ?? sig.last_page ?? 0) || 0);
  const lastOpenedAt = book.last_opened_at ?? book.lastOpenedAt ?? sig.last_opened_at ?? null;
  const addedAt = book.added_at ?? book.addedAt ?? book.created_at ?? book.createdAt ?? null;
  const readingTimeMs = Math.max(0, Number(book.reading_time_ms ?? book.readingTimeMs ?? sig.reading_time_ms ?? 0) || 0);
  const openCount = Math.max(0, Number(book.open_count ?? book.openCount ?? sig.open_count ?? 0) || 0);
  const isFavorite = Boolean(book.is_favorite || book.favorite);
  const bookmarksCount = Math.max(0, Number(sig.bookmarks_count ?? book.bookmarks_count ?? 0) || 0);
  const highlightsCount = Math.max(0, Number(sig.highlights_count ?? book.highlights_count ?? 0) || 0);
  const notesCount = Math.max(0, Number(sig.notes_count ?? book.notes_count ?? 0) || 0);

  let progress = 0;
  if (pageCount > 0 && lastPage > 0) {
    progress = clamp(lastPage / pageCount, 0, 1);
  } else if (lastPage > 0) {
    progress = 0.15;
  }

  const format = String(book.format || inferFormatFromPath(book.path) || 'pdf').toLowerCase();
  const author = String(book.author || '').trim();

  return {
    pageCount,
    lastPage,
    lastOpenedAt,
    addedAt,
    readingTimeMs,
    openCount,
    isFavorite,
    bookmarksCount,
    highlightsCount,
    notesCount,
    progress,
    format,
    author
  };
}

function inferFormatFromPath(filePath) {
  if (!filePath) return '';
  const str = String(filePath);
  const dot = str.lastIndexOf('.');
  if (dot < 0 || dot === str.length - 1) return '';
  return str.slice(dot + 1).toLowerCase();
}

function buildRecentlyRead(books, normalized, nowMs, limit) {
  const scored = [];
  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const hasOpened = Boolean(sig.lastOpenedAt);
    const hasActivePage = sig.lastPage > 0;
    if (!hasOpened && !hasActivePage) continue;

    const openedAge = hasOpened ? ageInDays(sig.lastOpenedAt, nowMs) : ageInDays(book.modified_at, nowMs);
    const recencyWeight = Number.isFinite(openedAge) ? Math.exp(-openedAge / 7) : 0.15;

    const isInProgress = sig.progress > 0 && sig.progress < 1;
    const momentumBoost = isInProgress ? 0.35 : (sig.progress >= 1 ? 0.05 : 0.1);

    const readingMinutes = sig.readingTimeMs / 60000;
    const timeDepth = Math.min(1, Math.log1p(readingMinutes) / Math.log1p(60));
    const openDepth = Math.min(1, Math.log1p(sig.openCount) / Math.log1p(10));
    const engagementDepth = 0.7 * timeDepth + 0.3 * openDepth;

    // Dampen accidental 1-second opens so they don't outrank real reading sessions.
    const isAccidentalOpen = sig.readingTimeMs > 0 && sig.readingTimeMs < 15000 && sig.lastPage <= 1 && sig.openCount <= 1;
    const accidentalFactor = isAccidentalOpen ? 0.25 : 1;

    const rawScore = (recencyWeight * 0.52 + momentumBoost * 0.25 + engagementDepth * 0.23) * accidentalFactor;
    const score = clamp(Math.round(rawScore * 100), 1, 100);

    const reasons = [];
    if (isInProgress) {
      reasons.push(`In progress · ${Math.round(sig.progress * 100)}%`);
    } else if (sig.progress >= 1) {
      reasons.push('Finished reading');
    }
    if (Number.isFinite(openedAge)) {
      if (openedAge < 1) reasons.push('Opened today');
      else if (openedAge < 3) reasons.push('Opened recently');
    }
    if (readingMinutes >= 15) {
      reasons.push(`${Math.round(readingMinutes)}m reading time`);
    }

    scored.push({
      ...book,
      is_favorite: sig.isFavorite ? 1 : 0,
      favorite: sig.isFavorite,
      tags: normalized.tagsByBookId.get(String(book.id)) || [],
      collections: normalized.collectionsByBookId.get(String(book.id)) || [],
      progress: Number(sig.progress.toFixed(3)),
      score,
      reasons
    });
  }

  scored.sort((a, b) => b.score - a.score || (parseTimestampMs(b.last_opened_at) || 0) - (parseTimestampMs(a.last_opened_at) || 0));
  return scored.slice(0, limit);
}

function buildInterestProfile(books, normalized, nowMs) {
  const tagMap = new Map();
  const collectionMap = new Map();
  const authorMap = new Map();
  const formatMap = new Map();
  const keywordMap = new Map();
  const engagedBooks = [];

  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const tags = normalized.tagsByBookId.get(String(book.id)) || [];
    const collections = normalized.collectionsByBookId.get(String(book.id)) || [];

    let engagement = 0;
    if (sig.isFavorite) engagement += 3.0;
    if (sig.readingTimeMs > 0) engagement += Math.min(4.0, Math.log1p(sig.readingTimeMs / 60000) * 1.1);
    if (sig.openCount > 0) engagement += Math.min(2.0, Math.log1p(sig.openCount) * 0.6);
    if (sig.lastOpenedAt) {
      const days = ageInDays(sig.lastOpenedAt, nowMs);
      if (Number.isFinite(days)) engagement += 2.5 * Math.exp(-days / 14);
    }
    if (sig.progress >= 0.9) engagement += 1.5;
    else if (sig.progress > 0) engagement += 1.2;
    if (tags.length > 0) engagement += 0.8;
    const annotationSignals = sig.bookmarksCount + sig.highlightsCount + sig.notesCount;
    if (annotationSignals > 0) engagement += Math.min(1.5, annotationSignals * 0.4);

    if (engagement <= 0.2) continue;

    engagedBooks.push({ id: book.id, title: book.title, engagement });

    for (const tag of tags) {
      const key = tag.name.toLowerCase();
      const prev = tagMap.get(key) || { ...tag, weight: 0 };
      prev.weight += engagement;
      tagMap.set(key, prev);
    }

    for (const col of collections) {
      const key = col.id;
      const prev = collectionMap.get(key) || { ...col, weight: 0 };
      prev.weight += engagement;
      collectionMap.set(key, prev);
    }

    if (sig.author) {
      const key = sig.author.toLowerCase();
      const prev = authorMap.get(key) || { name: sig.author, weight: 0 };
      prev.weight += engagement;
      authorMap.set(key, prev);
    }

    if (sig.format) {
      const prev = formatMap.get(sig.format) || { format: sig.format, weight: 0 };
      prev.weight += engagement * 0.5;
      formatMap.set(sig.format, prev);
    }

    for (const token of tokenizeTitle(book.title)) {
      const prev = keywordMap.get(token) || { keyword: token, weight: 0 };
      prev.weight += engagement;
      keywordMap.set(token, prev);
    }
  }

  const sortDesc = (map) => Array.from(map.values()).sort((a, b) => b.weight - a.weight);

  return {
    tagMap,
    collectionMap,
    authorMap,
    formatMap,
    keywordMap,
    engagedBookCount: engagedBooks.length,
    summary: {
      engagedBookCount: engagedBooks.length,
      topTags: sortDesc(tagMap).slice(0, 8),
      topCollections: sortDesc(collectionMap).slice(0, 6),
      topAuthors: sortDesc(authorMap).slice(0, 6),
      topFormats: sortDesc(formatMap).slice(0, 4),
      topKeywords: sortDesc(keywordMap).slice(0, 12)
    }
  };
}

function maxWeight(map) {
  let m = 0;
  for (const entry of map.values()) {
    if (entry.weight > m) m = entry.weight;
  }
  return m || 1;
}

function applyDiversityRerank(candidates, limit) {
  const remaining = candidates.slice();
  const selected = [];
  const authorCounts = new Map();
  const folderCounts = new Map();

  while (remaining.length > 0 && selected.length < limit) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const item = remaining[i];
      const authorKey = String(item.author || '').trim().toLowerCase();
      const folderKey = item.folder_id != null
        ? `folder:${item.folder_id}`
        : (item.collections && item.collections[0] ? `col:${item.collections[0].id}` : '');

      let penalty = 0;
      if (authorKey) {
        const aCount = authorCounts.get(authorKey) || 0;
        if (aCount >= 1) penalty += aCount * 8;
      }
      if (folderKey) {
        const fCount = folderCounts.get(folderKey) || 0;
        if (fCount >= 2) penalty += (fCount - 1) * 7;
      }

      const adjusted = item.score - penalty;
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    const authorKey = String(chosen.author || '').trim().toLowerCase();
    const folderKey = chosen.folder_id != null
      ? `folder:${chosen.folder_id}`
      : (chosen.collections && chosen.collections[0] ? `col:${chosen.collections[0].id}` : '');
    if (authorKey) authorCounts.set(authorKey, (authorCounts.get(authorKey) || 0) + 1);
    if (folderKey) folderCounts.set(folderKey, (folderCounts.get(folderKey) || 0) + 1);

    selected.push({
      ...chosen,
      score: clamp(Math.round(bestAdjusted), 1, 100)
    });
  }

  return selected;
}

function buildRecommended(books, normalized, profile, nowMs, limit) {
  const maxTagW = maxWeight(profile.tagMap);
  const maxColW = maxWeight(profile.collectionMap);
  const maxAuthorW = maxWeight(profile.authorMap);
  const maxFormatW = maxWeight(profile.formatMap);
  const maxKwW = maxWeight(profile.keywordMap);
  const hasProfile = profile.engagedBookCount > 0;

  const candidates = [];

  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const tags = normalized.tagsByBookId.get(String(book.id)) || [];
    const collections = normalized.collectionsByBookId.get(String(book.id)) || [];
    const reasons = [];

    let affinityScore = 0;

    // 1. Tag overlap (up to 24 pts)
    let tagScore = 0;
    let bestMatchedTag = null;
    for (const tag of tags) {
      const entry = profile.tagMap.get(tag.name.toLowerCase());
      if (entry) {
        const contrib = entry.weight / maxTagW;
        tagScore += contrib;
        if (!bestMatchedTag || entry.weight > bestMatchedTag.weight) {
          bestMatchedTag = { name: tag.name, weight: entry.weight };
        }
      }
    }
    if (tagScore > 0) {
      affinityScore += Math.min(24, tagScore * 14);
      if (bestMatchedTag) reasons.push(`Tagged #${bestMatchedTag.name}`);
    }

    // 2. Collection overlap (up to 14 pts)
    let colScore = 0;
    let bestMatchedCol = null;
    for (const col of collections) {
      const entry = profile.collectionMap.get(col.id);
      if (entry) {
        colScore += entry.weight / maxColW;
        if (!bestMatchedCol || entry.weight > bestMatchedCol.weight) {
          bestMatchedCol = { name: col.name, weight: entry.weight };
        }
      }
    }
    if (colScore > 0) {
      affinityScore += Math.min(14, colScore * 11);
      if (bestMatchedCol) reasons.push(`In ${bestMatchedCol.name}`);
    }

    // 3. Author match (up to 14 pts)
    if (sig.author) {
      const authorEntry = profile.authorMap.get(sig.author.toLowerCase());
      if (authorEntry) {
        affinityScore += Math.min(14, (authorEntry.weight / maxAuthorW) * 14);
        reasons.push(`By ${sig.author}, an author you read`);
      }
    }

    // 4. Title keyword similarity (up to 16 pts)
    const tokens = tokenizeTitle(book.title);
    let kwScore = 0;
    let bestKw = null;
    for (const token of tokens) {
      const entry = profile.keywordMap.get(token);
      if (entry) {
        kwScore += entry.weight / maxKwW;
        if (!bestKw || entry.weight > bestKw.weight) {
          bestKw = entry;
        }
      }
    }
    if (kwScore > 0) {
      affinityScore += Math.min(16, kwScore * 9);
      if (bestKw) reasons.push(`Matches your interest in ${capitalizeWord(bestKw.keyword)}`);
    }

    // 5. Format affinity (up to 4 pts)
    const fmtEntry = profile.formatMap.get(sig.format);
    if (fmtEntry) {
      affinityScore += Math.min(4, (fmtEntry.weight / maxFormatW) * 4);
    }

    // 6. Momentum / Unfinished curiosity & Favorite priority (up to 20 pts + favorite boost)
    const openedAge = sig.lastOpenedAt ? ageInDays(sig.lastOpenedAt, nowMs) : Infinity;
    let momentumScore = 0;
    if (sig.progress > 0 && sig.progress < 0.95) {
      // Books with unfinished progress get a curiosity boost, but if opened
      // today they already sit at the top of Recently Read, so dampen slightly
      // to let fresh discovery matches surface in Recommended.
      momentumScore += openedAge < 1 ? 4 : 14;
      reasons.push(`Continue where you left off (${Math.round(sig.progress * 100)}%)`);
    } else if (sig.progress >= 0.95) {
      // Completed books get a slight dampener so unfinished/unread discoveries surface
      momentumScore -= 12;
    }

    let favoriteBoost = 0;
    if (sig.isFavorite) {
      favoriteBoost = sig.progress < 0.95 ? 24 : 10;
      reasons.push(sig.progress > 0 && sig.progress < 0.95 ? 'Favorited · In progress' : 'Favorited and ready to read');
    }

    // 7. Freshness / Discovery boost (up to 15 pts)
    const addedAge = ageInDays(sig.addedAt, nowMs);
    let freshnessScore = 0;
    if (Number.isFinite(addedAge) && addedAge <= 30) {
      const decay = Math.exp(-addedAge / 14);
      const relevanceMultiplier = hasProfile ? (affinityScore > 8 ? 1.0 : 0.45) : 1.0;
      freshnessScore = 15 * decay * relevanceMultiplier;
      if (freshnessScore >= 6) {
        reasons.push('Newly added to your library');
      }
    }
    const discoveryBonus = hasProfile && !sig.lastOpenedAt && affinityScore >= 10 ? 10 : 0;

    // Cold-start baseline when user has no engagement history
    let baseline = 0;
    if (!hasProfile) {
      if (sig.isFavorite) baseline += 25;
      if (tags.length > 0) baseline += 10;
      if (collections.length > 0) baseline += 8;
      baseline += 15;
      if (reasons.length === 0) reasons.push('Ready to explore in your library');
    } else if (reasons.length === 0) {
      if (affinityScore > 0) reasons.push('Similar to books you read recently');
      else reasons.push('Discover from your library');
    }

    const rawTotal = affinityScore + momentumScore + freshnessScore + discoveryBonus + favoriteBoost + baseline;
    const recentEchoFactor = openedAge < 1 && !sig.isFavorite ? 0.45 : 1;
    const score = clamp(Math.round(rawTotal * recentEchoFactor), 1, 100);

    candidates.push({
      ...book,
      is_favorite: sig.isFavorite ? 1 : 0,
      favorite: sig.isFavorite,
      tags,
      collections,
      progress: Number(sig.progress.toFixed(3)),
      score,
      reasons: Array.from(new Set(reasons)).slice(0, 3)
    });
  }

  candidates.sort((a, b) => b.score - a.score || (parseTimestampMs(b.created_at) || 0) - (parseTimestampMs(a.created_at) || 0));
  return applyDiversityRerank(candidates, limit);
}

/**
 * Deterministic, multi-signal local recommendation engine.
 * @param {object} snapshot `{ books, tagsByBookId, collectionsByBookId, activitySignals }`
 * @param {object} [options]
 */
function computeLocalRecommendations(snapshot, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const limit = clamp(Number(options.limit) || 12, 1, 50);
  const recentLimit = clamp(Number(options.recentLimit) || limit, 1, 50);

  const normalized = normalizeSnapshot(snapshot);
  const recentlyRead = buildRecentlyRead(normalized.books, normalized, nowMs, recentLimit);
  const profile = buildInterestProfile(normalized.books, normalized, nowMs);
  const recommended = buildRecommended(normalized.books, normalized, profile, nowMs, limit);

  return {
    recentlyRead,
    recommended,
    interestProfile: profile.summary
  };
}

function buildSnapshotFromStore(store) {
  if (!store) return { books: [] };
  if (typeof store.getHomeSignalSnapshot === 'function') {
    return store.getHomeSignalSnapshot();
  }
  const books = typeof store.listBooks === 'function' ? store.listBooks({ limit: 500 }) : [];
  const collections = [];
  if (typeof store.listFolders === 'function') {
    for (const f of store.listFolders() || []) collections.push(f);
  }
  if (typeof store.listCategories === 'function') {
    for (const c of store.listCategories() || []) collections.push(c);
  }
  const tagsByBookId = {};
  if (typeof store.getBookTags === 'function') {
    for (const b of books) {
      if (b && b.id != null) {
        const t = store.getBookTags(b.id);
        if (Array.isArray(t) && t.length > 0) tagsByBookId[b.id] = t;
      }
    }
  }
  return { books, collections, tagsByBookId };
}

async function detectAiTarget(aiManager) {
  if (!aiManager || typeof aiManager.list !== 'function' || typeof aiManager.resolve !== 'function') {
    return { geminiConfigured: false, targetId: null, model: null };
  }
  try {
    const providers = await aiManager.list();
    if (!Array.isArray(providers)) {
      return { geminiConfigured: false, targetId: null, model: null };
    }
    const gemini = providers.find((p) => p && (p.id === 'gemini' || p.kind === 'gemini'));
    const geminiConfigured = Boolean(gemini && gemini.enabled && gemini.configured);
    if (geminiConfigured) {
      return { geminiConfigured: true, targetId: gemini.id, model: gemini.model || null };
    }
    const active = providers.find((p) => p && p.active && p.enabled && p.configured && p.needsKey);
    if (active) {
      return { geminiConfigured: false, targetId: active.id, model: active.model || null };
    }
    return { geminiConfigured: false, targetId: null, model: null };
  } catch (err) {
    return { geminiConfigured: false, targetId: null, model: null };
  }
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch (err) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch (err2) {
        return null;
      }
    }
    return null;
  }
}

function buildAiPrompt(interestProfile, candidates) {
  const signals = [];
  for (const t of (interestProfile.topTags || []).slice(0, 3)) signals.push(`tag:${t.name}`);
  for (const c of (interestProfile.topCollections || []).slice(0, 2)) signals.push(`collection:${c.name}`);
  for (const a of (interestProfile.topAuthors || []).slice(0, 2)) signals.push(`author:${a.name}`);
  for (const k of (interestProfile.topKeywords || []).slice(0, 3)) signals.push(`topic:${k.keyword}`);

  const compactCandidates = candidates.slice(0, 20).map((b) => ({
    id: b.id,
    title: String(b.title || '').slice(0, 90),
    author: b.author ? String(b.author).slice(0, 50) : '',
    tags: (b.tags || []).slice(0, 4).map((t) => t.name),
    progress: b.progress
  }));

  return [
    {
      role: 'system',
      content: 'You are a concise library curator. Return strict JSON only: {"picks":[{"id":number,"boost":number,"reason":string}]}. Keep boost between -15 and 25, and reason under 10 words.'
    },
    {
      role: 'user',
      content: JSON.stringify({
        interests: signals.slice(0, 8),
        candidates: compactCandidates
      })
    }
  ];
}

function snapshotSignature(snapshot, targetId, model, limit) {
  const books = Array.isArray(snapshot?.books) ? snapshot.books : [];
  let maxOpened = '';
  const favIds = [];
  for (const b of books) {
    const opened = b?.last_opened_at || b?.lastOpenedAt || '';
    if (opened > maxOpened) maxOpened = opened;
    if (b?.is_favorite || b?.favorite) favIds.push(b.id);
  }
  return `${books.length}|${maxOpened}|fav:${favIds.join(',')}|${targetId || ''}|${model || ''}|${limit}`;
}

/**
 * Computes home recommendations using the local multi-signal engine first,
 * then optionally refines & reranks with Gemini (or an active keyed provider).
 */
async function getHomeRecommendations({ store, aiManager = null, forceRefresh = false, limit = 12 } = {}) {
  const snapshot = buildSnapshotFromStore(store);
  const local = computeLocalRecommendations(snapshot, { limit, recentLimit: limit });
  const target = await detectAiTarget(aiManager);
  const sig = snapshotSignature(snapshot, target.targetId, target.model, limit);
  const nowMs = Date.now();

  if (
    !forceRefresh &&
    target.targetId &&
    recommendationCache.result &&
    recommendationCache.signature === sig &&
    nowMs - recommendationCache.computedAtMs < CACHE_TTL_MS
  ) {
    return recommendationCache.result;
  }

  let recommended = local.recommended;
  let usedAi = false;
  let usedModel = null;

  if (target.targetId && local.recommended.length > 0) {
    try {
      const provider = await aiManager.resolve(target.targetId);
      const messages = buildAiPrompt(local.interestProfile, local.recommended);
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(AI_TIMEOUT_MS)
        : null;
      const response = await provider.chat({
        messages,
        signal,
        temperatureOverride: 0.2,
        maxTokensOverride: 700
      });

      const parsed = extractJsonObject(response && response.text);
      if (parsed && Array.isArray(parsed.picks)) {
        const pickMap = new Map();
        for (const pick of parsed.picks) {
          if (pick && pick.id != null) {
            pickMap.set(String(pick.id), pick);
          }
        }

        recommended = local.recommended
          .map((book) => {
            const pick = pickMap.get(String(book.id));
            if (!pick) return book;
            const boost = clamp(Number(pick.boost) || 0, -20, 25);
            const reason = typeof pick.reason === 'string' && pick.reason.trim()
              ? pick.reason.trim().slice(0, 120)
              : null;
            const reasons = reason
              ? Array.from(new Set([reason, ...(book.reasons || [])])).slice(0, 3)
              : book.reasons;
            return {
              ...book,
              score: clamp(Math.round(book.score + boost), 1, 100),
              reasons
            };
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);

        usedAi = true;
        usedModel = (response && response.model) || target.model || null;
      }
    } catch (err) {
      // Fall back silently to local deterministic recommendations.
    }
  }

  const result = {
    ok: true,
    recentlyRead: local.recentlyRead,
    recommended,
    interestProfile: local.interestProfile,
    engine: {
      mode: usedAi ? 'gemini' : 'local-algorithm',
      geminiConfigured: target.geminiConfigured,
      model: usedAi ? usedModel : null,
      computedAt: new Date(nowMs).toISOString()
    }
  };

  if (usedAi) {
    recommendationCache.signature = sig;
    recommendationCache.computedAtMs = nowMs;
    recommendationCache.result = result;
  }

  return result;
}

module.exports = {
  computeLocalRecommendations,
  getHomeRecommendations,
  clearRecommendationCache,
  tokenizeTitle
};
