/* ============================================================================
   Paper tables.

   Three things persist:

     paper_textures    one row per imported file. The `sha256` is the identity —
                       the same scan downloaded twice, or from two sources, is
                       one texture. `slug` is the content-addressed file name, so
                       a row and its bytes can never disagree.
     paper_appearance  which paper a book, journal or single page wears, and with
                       which customisation. The owner is a (kind, id) pair rather
                       than a books(id) foreign key: a journal's id is a string,
                       not a row in `books`, and the reader's global default has
                       no owner at all. All three are the same shape here
                       instead of three code paths.
     paper_state       small key/value: the sync folder, when it last ran, which
                       sources the reader has enabled.

   The schema is created here, not in `main/store.js`: the paper library has to
   work in the same database file but it does not own the library's migration
   ladder, and `CREATE TABLE IF NOT EXISTS` on open is the whole story.
   ========================================================================== */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS paper_textures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'downloaded',
  source TEXT NOT NULL,
  source_id TEXT,
  page_url TEXT,
  author TEXT,
  author_url TEXT,
  license TEXT NOT NULL,
  license_url TEXT,
  attribution TEXT,
  license_ok INTEGER NOT NULL DEFAULT 1,
  file_name TEXT NOT NULL,
  thumb_name TEXT,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  category TEXT,
  tags TEXT,
  tint TEXT,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_textures_sha ON paper_textures(sha256);
CREATE INDEX IF NOT EXISTS idx_paper_textures_source ON paper_textures(source);
CREATE INDEX IF NOT EXISTS idx_paper_textures_category ON paper_textures(category);

CREATE TABLE IF NOT EXISTS paper_appearance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL DEFAULT '',
  page INTEGER,
  paper_ref TEXT NOT NULL,
  style TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_appearance_scope
  ON paper_appearance(owner_kind, owner_id, IFNULL(page, -1));
CREATE INDEX IF NOT EXISTS idx_paper_appearance_owner ON paper_appearance(owner_kind, owner_id);

CREATE TABLE IF NOT EXISTS paper_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const COLUMN_MAP = {
  slug: 'slug',
  name: 'name',
  kind: 'kind',
  source: 'source',
  sourceId: 'source_id',
  pageUrl: 'page_url',
  author: 'author',
  authorUrl: 'author_url',
  license: 'license',
  licenseUrl: 'license_url',
  attribution: 'attribution',
  licenseOk: 'license_ok',
  fileName: 'file_name',
  thumbName: 'thumb_name',
  mime: 'mime',
  width: 'width',
  height: 'height',
  bytes: 'bytes',
  sha256: 'sha256',
  category: 'category',
  tags: 'tags',
  tint: 'tint',
  isFavorite: 'is_favorite'
};

function parseTags(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (_) {
    return String(value).split(',').map((tag) => tag.trim()).filter(Boolean);
  }
}

function parseStyle(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function mapTexture(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    // The reference is content-addressed, not the row id: a texture restored
    // from a backup or pulled from another device is the same asset, and a
    // journal painted with it must keep pointing at it.
    ref: `tex:${String(row.sha256).slice(0, 16)}`,
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    source: row.source,
    sourceId: row.source_id,
    pageUrl: row.page_url,
    author: row.author,
    authorUrl: row.author_url,
    license: row.license,
    licenseUrl: row.license_url,
    attribution: row.attribution,
    licenseOk: Boolean(row.license_ok),
    fileName: row.file_name,
    thumbName: row.thumb_name,
    mime: row.mime,
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    bytes: Number(row.bytes) || 0,
    sha256: row.sha256,
    category: row.category,
    tags: parseTags(row.tags),
    tint: row.tint,
    isFavorite: Boolean(row.is_favorite),
    usageCount: Number(row.usage_count) || 0,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at
  };
}

function mapAppearance(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    ownerKind: row.owner_kind,
    ownerId: row.owner_id == null ? '' : String(row.owner_id),
    page: row.page == null ? null : Number(row.page),
    paperRef: row.paper_ref,
    style: parseStyle(row.style),
    updatedAt: row.updated_at
  };
}

/**
 * @param {object} db  the better-sqlite3 handle (`store.getDb()`)
 */
function createPaperRepo(db) {
  if (!db) throw new Error('The paper repository needs a database handle.');
  db.exec(SCHEMA);

  const statements = {
    insertTexture: db.prepare(`
      INSERT INTO paper_textures (
        slug, name, kind, source, source_id, page_url, author, author_url,
        license, license_url, attribution, license_ok, file_name, thumb_name,
        mime, width, height, bytes, sha256, category, tags, tint, is_favorite
      ) VALUES (
        @slug, @name, @kind, @source, @sourceId, @pageUrl, @author, @authorUrl,
        @license, @licenseUrl, @attribution, @licenseOk, @fileName, @thumbName,
        @mime, @width, @height, @bytes, @sha256, @category, @tags, @tint, @isFavorite
      )
    `),
    byId: db.prepare('SELECT * FROM paper_textures WHERE id = ?'),
    bySha: db.prepare('SELECT * FROM paper_textures WHERE sha256 = ?'),
    bySourceId: db.prepare('SELECT * FROM paper_textures WHERE source = ? AND source_id = ? LIMIT 1'),
    byHashPrefix: db.prepare('SELECT * FROM paper_textures WHERE substr(sha256, 1, 16) = ? LIMIT 1'),
    all: db.prepare('SELECT * FROM paper_textures ORDER BY created_at DESC, id DESC'),
    delete: db.prepare('DELETE FROM paper_textures WHERE id = ?'),
    setFavorite: db.prepare('UPDATE paper_textures SET is_favorite = ? WHERE id = ?'),
    touch: db.prepare("UPDATE paper_textures SET usage_count = usage_count + 1, last_used_at = datetime('now') WHERE id = ?"),
    setThumb: db.prepare('UPDATE paper_textures SET thumb_name = ?, width = COALESCE(?, width), height = COALESCE(?, height) WHERE id = ?'),

    appearanceFor: db.prepare('SELECT * FROM paper_appearance WHERE owner_kind = ? AND owner_id = ? AND IFNULL(page, -1) = ?'),
    appearanceForOwner: db.prepare('SELECT * FROM paper_appearance WHERE owner_kind = ? AND owner_id = ? ORDER BY page ASC'),
    upsertAppearance: db.prepare(`
      INSERT INTO paper_appearance (owner_kind, owner_id, page, paper_ref, style, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT DO UPDATE SET paper_ref = excluded.paper_ref, style = excluded.style, updated_at = datetime('now')
    `),
    deleteAppearance: db.prepare('DELETE FROM paper_appearance WHERE owner_kind = ? AND owner_id = ? AND IFNULL(page, -1) = ?'),
    deleteAppearanceOwner: db.prepare('DELETE FROM paper_appearance WHERE owner_kind = ? AND owner_id = ?'),
    deleteAllAppearances: db.prepare('DELETE FROM paper_appearance'),

    stateGet: db.prepare('SELECT value FROM paper_state WHERE key = ?'),
    stateSet: db.prepare(`
      INSERT INTO paper_state (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `),
    stateAll: db.prepare('SELECT key, value FROM paper_state')
  };

  const getTexture = (id) => mapTexture(statements.byId.get(Number(id)));

  return {
    db,

    listTextures({ query = '', category = null, favorite = null, kind = null } = {}) {
      const needle = String(query || '').trim().toLowerCase();
      return statements.all.all()
        .map(mapTexture)
        .filter((row) => {
          if (category && row.category !== category) return false;
          if (favorite === true && !row.isFavorite) return false;
          if (kind && row.kind !== kind) return false;
          if (!needle) return true;
          return [row.name, row.author, row.license, row.category, ...row.tags].join(' ').toLowerCase().includes(needle);
        });
    },

    getTexture,

    getBySha(sha256) {
      return mapTexture(statements.bySha.get(String(sha256 || '')));
    },

    /** Resolve `tex:<hash16>` to a row. */
    getByRef(ref) {
      const match = String(ref || '').match(/^tex:([0-9a-f]{8,64})$/i);
      if (!match) return null;
      return mapTexture(statements.byHashPrefix.get(match[1].toLowerCase()));
    },

    getBySourceId(source, sourceId) {
      return mapTexture(statements.bySourceId.get(String(source || ''), String(sourceId == null ? '' : sourceId)));
    },

    insertTexture(record = {}) {
      // Every named parameter is given a value here: better-sqlite3 rejects a
      // statement whose named parameters are not all supplied, and a caller
      // should not have to know which of sixteen columns are optional.
      const payload = {
        slug: null,
        name: 'Untitled texture',
        kind: 'downloaded',
        source: 'unknown',
        sourceId: null,
        pageUrl: null,
        author: null,
        authorUrl: null,
        license: 'unknown',
        licenseUrl: null,
        attribution: null,
        licenseOk: 1,
        fileName: null,
        thumbName: null,
        mime: 'image/jpeg',
        width: null,
        height: null,
        bytes: 0,
        sha256: null,
        category: null,
        tags: '[]',
        tint: null,
        isFavorite: 0,
        ...record
      };
      if (Array.isArray(payload.tags)) payload.tags = JSON.stringify(payload.tags);
      const info = statements.insertTexture.run(payload);
      return getTexture(Number(info.lastInsertRowid));
    },

    updateTexture(id, patch = {}) {
      const keys = Object.keys(patch).filter((key) => COLUMN_MAP[key]);
      if (!keys.length) return getTexture(id);
      const assignments = keys.map((key) => `${COLUMN_MAP[key]} = @${key}`);
      const params = { id: Number(id) };
      for (const key of keys) {
        const value = patch[key];
        params[key] = key === 'isFavorite' ? (value ? 1 : 0)
          : key === 'licenseOk' ? (value ? 1 : 0)
            : key === 'tags' ? JSON.stringify(Array.isArray(value) ? value : [])
              : value;
      }
      db.prepare(`UPDATE paper_textures SET ${assignments.join(', ')} WHERE id = @id`).run(params);
      return getTexture(id);
    },

    setFavorite(id, favorite) {
      statements.setFavorite.run(favorite ? 1 : 0, Number(id));
      return getTexture(id);
    },

    setThumb(id, { thumbName = null, width = null, height = null } = {}) {
      statements.setThumb.run(thumbName, width, height, Number(id));
      return getTexture(id);
    },

    touchUsage(id) {
      statements.touch.run(Number(id));
    },

    deleteTexture(id) {
      const texture = getTexture(id);
      if (!texture) return null;
      statements.delete.run(Number(id));
      return texture;
    },

    countTextures() {
      return this.listTextures().length;
    },

    // ---- appearance -------------------------------------------------------

    getAppearance({ ownerKind = 'book', ownerId = '', page = null } = {}) {
      const row = statements.appearanceFor.get(
        String(ownerKind),
        String(ownerId == null ? '' : ownerId),
        page == null ? -1 : Number(page)
      );
      return mapAppearance(row);
    },

    /** Every row an owner has: its paper, plus any page overrides. */
    listAppearance({ ownerKind = 'book', ownerId = '' } = {}) {
      const rows = statements.appearanceForOwner.all(String(ownerKind), String(ownerId == null ? '' : ownerId)).map(mapAppearance);
      return {
        owner: rows.find((row) => row.page == null) || null,
        pages: rows.filter((row) => row.page != null)
      };
    },

    /** The old name, kept because the service and the tests read better with it. */
    getJournalAppearance(bookId) {
      return this.listAppearance({ ownerKind: 'journal', ownerId: String(bookId) });
    },

    setAppearance({ ownerKind = 'book', ownerId = '', page = null, paperRef, style = {} }) {
      statements.upsertAppearance.run(
        String(ownerKind),
        String(ownerId == null ? '' : ownerId),
        page == null ? null : Number(page),
        String(paperRef),
        JSON.stringify(style || {})
      );
      return mapAppearance(statements.appearanceFor.get(
        String(ownerKind),
        String(ownerId == null ? '' : ownerId),
        page == null ? -1 : Number(page)
      ));
    },

    clearAppearance({ ownerKind = 'book', ownerId = '', page = null } = {}) {
      statements.deleteAppearance.run(
        String(ownerKind),
        String(ownerId == null ? '' : ownerId),
        page == null ? -1 : Number(page)
      );
      return true;
    },

    /** Drop every row for one owner, e.g. when a book or journal is deleted. */
    clearOwner({ ownerKind = 'book', ownerId = '' } = {}) {
      statements.deleteAppearanceOwner.run(String(ownerKind), String(ownerId == null ? '' : ownerId));
      return true;
    },

    // ---- state ------------------------------------------------------------

    getState(key, fallback = null) {
      const row = statements.stateGet.get(String(key));
      if (!row) return fallback;
      try {
        return JSON.parse(row.value);
      } catch (_) {
        return row.value;
      }
    },

    setState(key, value) {
      statements.stateSet.run(String(key), JSON.stringify(value == null ? null : value));
      return value;
    },

    allState() {
      const out = {};
      for (const row of statements.stateAll.all()) {
        try {
          out[row.key] = JSON.parse(row.value);
        } catch (_) {
          out[row.key] = row.value;
        }
      }
      return out;
    },

    // ---- backup -----------------------------------------------------------

    /** Everything the paper library owns, for the backup archive. */
    exportAll() {
      const textures = statements.all.all().map(mapTexture);
      const appearances = db.prepare('SELECT * FROM paper_appearance').all().map(mapAppearance);
      return { textures, appearances, state: this.allState() };
    },

    /**
     * Restore rows whose files the caller has already placed on disk. Identity
     * is the hash, so restoring a backup over a library that already holds an
     * asset merges rather than duplicating it.
     */
    importAll({ textures = [], appearances = [], state = {} } = {}) {
      const counts = { textures: 0, merged: 0, appearances: 0 };
      for (const texture of textures) {
        if (!texture || !texture.sha256 || !texture.fileName) continue;
        const existing = this.getBySha(texture.sha256);
        if (existing) {
          counts.merged += 1;
          continue;
        }
        this.insertTexture({
          slug: texture.slug,
          name: texture.name || 'Restored texture',
          kind: texture.kind || 'downloaded',
          source: texture.source || 'backup',
          sourceId: texture.sourceId || null,
          pageUrl: texture.pageUrl || null,
          author: texture.author || null,
          authorUrl: texture.authorUrl || null,
          license: texture.license || 'unknown',
          licenseUrl: texture.licenseUrl || null,
          attribution: texture.attribution || null,
          licenseOk: texture.licenseOk === false ? 0 : 1,
          fileName: texture.fileName,
          thumbName: texture.thumbName || null,
          mime: texture.mime || 'image/jpeg',
          width: texture.width || null,
          height: texture.height || null,
          bytes: texture.bytes || 0,
          sha256: texture.sha256,
          category: texture.category || null,
          tags: JSON.stringify(texture.tags || []),
          tint: texture.tint || null,
          isFavorite: texture.isFavorite ? 1 : 0
        });
        counts.textures += 1;
      }
      for (const appearance of appearances) {
        if (!appearance || !appearance.paperRef) continue;
        // A restored appearance may point at a book that does not exist in this
        // library. Books are numeric rows we can check; journals live outside
        // the books table but come back with the same backup, so they are kept.
        if (appearance.ownerKind === 'book' || appearance.bookId != null) {
          const ownerId = appearance.ownerId != null ? appearance.ownerId : appearance.bookId;
          const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(Number(ownerId));
          if (!exists) continue;
        }
        this.setAppearance({
          ownerKind: appearance.ownerKind || 'book',
          ownerId: String(appearance.ownerId != null ? appearance.ownerId : appearance.bookId == null ? '' : appearance.bookId),
          page: appearance.page == null ? null : Number(appearance.page),
          paperRef: appearance.paperRef,
          style: appearance.style || {}
        });
        counts.appearances += 1;
      }
      for (const [key, value] of Object.entries(state || {})) this.setState(key, value);
      return counts;
    }
  };
}

module.exports = { createPaperRepo, SCHEMA };
