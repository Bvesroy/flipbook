/* ============================================================================
   The paper service.

   This is the only object the IPC layer talks to, and it holds the two decisions
   the rest of the feature depends on:

     1. **Which appearance a page wears.** Most specific wins: a page override,
        then the journal's paper, then the reader's global default, then the
        built-in default. All four live in one table, so there is one resolution
        order instead of three implicit ones.

     2. **What a reference means.** A reference is either a built-in id or
        `tex:<hash16>`. Resolution happens here, once, and a reference that no
        longer resolves (the texture was deleted) falls back to the journal's
        paper and reports `missing: true` rather than rendering a broken page.

   Everything else — catalog, sources, library, sync — is composed in the
   constructor and exposed without re-implementing any of it.
   ========================================================================== */

const path = require('node:path');

const catalog = require('./catalog');
const style = require('./style');
const {
  STYLE_FIELDS,
  NEUTRAL_STYLE,
  PAPER_CATEGORIES,
  SOURCES,
  SCOPES,
  MAX_TEXTURE_BYTES
} = require('./constants');
const { createPaperRepo } = require('./repo');
const { createPaperLibrary } = require('./library');
const { createPaperSync } = require('./sync');
const { createHttp } = require('./http');
const { createSources } = require('./sources');
const { createSecretStore } = require('../annas/keychain');
const { urlFor } = require('./protocol');

const DEFAULT_PAPER_REF = 'everyday-blank';
const STATE_GLOBAL_REF = 'appearance.global.ref';
const STATE_GLOBAL_STYLE = 'appearance.global.style';
const STATE_RECENT = 'appearance.recent';
const KEY_SERVICE = 'com.flipbook.paper-unsplash';
const KEY_ACCOUNT = 'unsplash-access-key';

/** The paper record a reference resolves to, built-in or texture. */
function builtinRecord(paper) {
  return {
    ref: paper.id,
    name: paper.name,
    category: paper.category,
    blurp: paper.blurb,
    blurbs: undefined,
    blurb: paper.blurb,
    builtin: true,
    paint: paper.paint,
    tags: paper.tags,
    imageUrl: null,
    license: { id: 'builtin', label: 'Built into Flipbook', ok: true, attribution: false }
  };
}

function textureRecord(texture) {
  const textureUrl = urlFor(texture, 'texture');
  const thumbUrl = urlFor(texture, 'thumb');
  return {
    ref: texture.ref,
    name: texture.name,
    category: texture.category || 'everyday',
    blurb: texture.attribution || `Imported from ${texture.source}`,
    builtin: false,
    paint: {
      base: texture.tint || '#f7f3ea',
      ink: null,
      fiber: 0.18,
      mottle: 0.22,
      speck: 0.06,
      tooth: 0.3,
      vignette: 0.12
    },
    tags: texture.tags || [],
    imageUrl: textureUrl,
    textureUrl,
    thumbUrl: texture.thumbName ? thumbUrl : textureUrl,
    textureId: texture.id,
    license: {
      id: texture.license,
      label: texture.license,
      url: texture.licenseUrl,
      ok: texture.licenseOk !== false,
      attribution: Boolean(texture.attribution)
    },
    attribution: texture.attribution || null
  };
}

/**
 * @param {object} options
 * @param {object} options.store       the app store (`store.getDb()` is used)
 * @param {string} options.userData
 * @param {object} [options.http]
 * @param {Function} [options.thumbnail]
 * @param {Function} [options.broadcast]
 * @param {Function} [options.log]
 * @param {object} [options.secrets]   injected secret store (tests)
 */
function createPaperService({
  store,
  userData,
  http = null,
  thumbnail = null,
  broadcast = () => {},
  log = () => {},
  secrets = null
} = {}) {
  if (!store || typeof store.getDb !== 'function') throw new Error('The paper service needs the library store.');
  if (!userData) throw new Error('The paper service needs a userData directory.');

  const repo = createPaperRepo(store.getDb());
  const client = http || createHttp({ log });
  const library = createPaperLibrary({ userData, repo, http: client, thumbnail });

  const keyStore = secrets || createSecretStore({
    service: KEY_SERVICE,
    account: KEY_ACCOUNT,
    log: (message) => log(`[paper] ${message}`)
  });

  const sources = createSources({
    http: client,
    accessKey: async () => {
      if (process.env.FLIPBOOK_UNSPLASH_KEY) return process.env.FLIPBOOK_UNSPLASH_KEY;
      try {
        return await keyStore.get();
      } catch (_) {
        return null;
      }
    }
  });

  const sync = createPaperSync({ repo, library, userData });

  // ---------------------------------------------------------------- catalog

  /**
   * Everything the paper panel needs before it makes a request: the built-ins,
   * the style contract, the families, the sources and the reader's library.
   */
  function overview() {
    const base = catalog.catalog();
    // Every built-in carries its own painted variables, so a card is a real
    // painting and the panel needs no request per card.
    const papers = base.papers.map((paper) => {
      const styleValue = paper.style || catalog.initialStyle(paper);
      const painted = style.cssVariables({ paint: paper.paint, style: styleValue });
      return { ...paper, style: styleValue, css: painted.vars, base: painted.base, ink: painted.ink };
    });
    const libraryTextures = library.list().map((texture) => ({
      ...texture,
      textureUrl: urlFor(texture, 'texture'),
      thumbUrl: texture.thumbName ? urlFor(texture, 'thumb') : urlFor(texture, 'texture')
    }));
    return {
      ...base,
      papers,
      styleFields: STYLE_FIELDS,
      sources: SOURCES,
      scopes: SCOPES,
      textures: libraryTextures,
      favorites: libraryTextures.filter((texture) => texture.isFavorite),
      sync: sync.status(),
      usage: library.usage(),
      defaultPaper: DEFAULT_PAPER_REF
    };
  }

  function listTextures(options) {
    return library.list(options).map((texture) => ({
      ...texture,
      textureUrl: urlFor(texture, 'texture'),
      thumbUrl: texture.thumbName ? urlFor(texture, 'thumb') : urlFor(texture, 'texture')
    }));
  }

  function listBuiltins({ category = null, query = '' } = {}) {
    return catalog.search(query, { category });
  }

  // ------------------------------------------------------------- appearance

  /** Resolve a reference to a record, or null. */
  function resolve(ref) {
    const parsed = catalog.parseRef(ref);
    if (!parsed) return null;
    if (parsed.kind === 'builtin') {
      const paper = catalog.getPaper(parsed.id);
      return paper ? builtinRecord(paper) : null;
    }
    const texture = repo.getByRef(parsed.ref);
    if (!texture) return null;
    return textureRecord(library.decorate(texture));
  }

  /** The global default, read from state rather than from a magic row. */
  function globalAppearance() {
    const ref = repo.getState(STATE_GLOBAL_REF, DEFAULT_PAPER_REF) || DEFAULT_PAPER_REF;
    const saved = repo.getState(STATE_GLOBAL_STYLE, null);
    return { ref, style: saved };
  }

  /**
   * The owner a request names. A journal has a string id and does not live in
   * `books`; the reader's global default has no owner at all.
   */
  function ownerOf({ bookId = null, journalId = null } = {}) {
    if (journalId != null && String(journalId).trim()) {
      return { kind: 'journal', id: String(journalId).trim() };
    }
    if (bookId != null && String(bookId).trim()) {
      return { kind: 'book', id: String(bookId).trim() };
    }
    return { kind: 'global', id: '' };
  }

  /**
   * The appearance a page wears. Most specific wins: page override, then the
   * owner's paper, then the reader's global default, then the built-in default.
   */
  function appearanceFor({ bookId = null, journalId = null, page = null } = {}) {
    const owner = ownerOf({ bookId, journalId });
    const rows = owner.kind === 'global' ? { owner: null, pages: [] } : repo.listAppearance({ ownerKind: owner.kind, ownerId: owner.id });
    const pageRow = owner.kind !== 'global' && page != null ? repo.getAppearance({ ownerKind: owner.kind, ownerId: owner.id, page }) : null;
    const journal = rows.owner;
    const global = globalAppearance();

    const picked = pageRow || journal || (global.ref ? { paperRef: global.ref, style: global.style || {}, page: null } : null);
    const ref = (picked && picked.paperRef) || DEFAULT_PAPER_REF;
    const scope = pageRow ? 'page' : journal ? owner.kind : 'global';

    let record = resolve(ref);
    let missing = false;
    if (!record) {
      // A deleted texture must not leave a page blank: fall back to the owner's
      // paper, then to the built-in default, and say that it happened.
      missing = true;
      const fallbackRef = (journal && journal.paperRef) || DEFAULT_PAPER_REF;
      record = resolve(fallbackRef) || resolve(DEFAULT_PAPER_REF);
    }

    const defaults = record && record.builtin ? catalog.getPaper(record.ref).style : NEUTRAL_STYLE;
    const styleValue = style.normalizeStyle({ ...defaults, ...(picked && picked.style ? picked.style : {}) }, defaults || NEUTRAL_STYLE);
    const painted = style.cssVariables({ paint: record ? record.paint : { base: '#ffffff' }, style: styleValue });

    return {
      ownerKind: owner.kind,
      ownerId: owner.id,
      bookId: bookId == null ? null : Number(bookId) || null,
      journalId: owner.kind === 'journal' ? owner.id : null,
      page: page == null ? null : Number(page),
      scope,
      ref: record ? record.ref : DEFAULT_PAPER_REF,
      requestedRef: ref,
      missing,
      paper: record,
      style: styleValue,
      css: painted.vars,
      ink: painted.ink,
      base: painted.base,
      edge: painted.edge,
      description: style.describe(record, styleValue)
    };
  }

  /** All page overrides in a book or journal, for the page-overview badges. */
  function journalAppearance({ bookId = null, journalId = null } = {}) {
    const owner = ownerOf({ bookId, journalId });
    if (owner.kind === 'global') return { owner: null, pages: [] };
    const rows = repo.listAppearance({ ownerKind: owner.kind, ownerId: owner.id });
    return {
      owner: rows.owner ? appearanceFor({ bookId, journalId, page: null }) : null,
      pages: rows.pages.map((row) => {
        const record = resolve(row.paperRef);
        return { page: row.page, ref: row.paperRef, name: (record && record.name) || 'Unknown paper' };
      })
    };
  }

  /**
   * Apply a paper.
   *
   * `scope: 'page'` needs a page; `scope: 'journal'` sets the journal's paper and
   * clears a page override when one is being replaced; `scope: 'global'` sets the
   * reader's default and is stored in state because it has no book.
   */
  function apply({ bookId = null, journalId = null, page = null, ref, scope = 'journal', style: patch = null } = {}) {
    const record = resolve(ref);
    if (!record) throw new Error('That paper is no longer in the library.');
    const owner = ownerOf({ bookId, journalId });

    const defaults = record.builtin && catalog.getPaper(record.ref)
      ? catalog.getPaper(record.ref).style
      : NEUTRAL_STYLE;
    const current = appearanceFor({ bookId, journalId, page: scope === 'page' ? page : null });
    const merged = style.mergeStyle({ ...defaults, ...(current && current.style ? current.style : {}) }, patch || {});
    const normalized = style.normalizeStyle(merged, defaults);

    if (scope === 'global') {
      repo.setState(STATE_GLOBAL_REF, record.ref);
      repo.setState(STATE_GLOBAL_STYLE, normalized);
    } else if (scope === 'page') {
      if (owner.kind === 'global' || page == null) throw new Error('A page appearance needs a document and a page number.');
      repo.setAppearance({ ownerKind: owner.kind, ownerId: owner.id, page: Number(page), paperRef: record.ref, style: normalized });
    } else {
      if (owner.kind === 'global') throw new Error('A journal appearance needs a journal.');
      repo.setAppearance({ ownerKind: owner.kind, ownerId: owner.id, page: null, paperRef: record.ref, style: normalized });
    }

    if (record.textureId) repo.touchUsage(record.textureId);

    // Recent list: a short, deduplicated history that makes the panel usable on
    // the second visit without a second trip to the sources.
    const recent = [record.ref, ...(repo.getState(STATE_RECENT, []) || []).filter((item) => item !== record.ref)].slice(0, 8);
    repo.setState(STATE_RECENT, recent);

    const applied = appearanceFor({ bookId, journalId, page: scope === 'page' ? page : null });
    broadcast('paper:changed', { ownerKind: owner.kind, ownerId: owner.id, page: page == null ? null : Number(page), scope, appearance: applied });
    return applied;
  }

  /** Save customisation without changing which paper is worn. */
  function customize({ bookId = null, journalId = null, page = null, scope = 'journal', style: patch = {} } = {}) {
    const current = appearanceFor({ bookId, journalId, page: scope === 'page' ? page : null });
    if (scope === 'global') {
      const next = style.mergeStyle(current.style, patch);
      repo.setState(STATE_GLOBAL_REF, current.ref);
      repo.setState(STATE_GLOBAL_STYLE, next);
      const applied = appearanceFor({ bookId, journalId, page: null });
      broadcast('paper:changed', { ownerKind: 'global', ownerId: '', page: null, scope: 'global', appearance: applied });
      return applied;
    }
    return apply({ bookId, journalId, page, ref: current.ref, scope, style: patch });
  }

  /** Remove an override, revealing the layer beneath it. */
  function clear({ bookId = null, journalId = null, page = null, scope = 'journal' } = {}) {
    const owner = ownerOf({ bookId, journalId });
    if (scope === 'global') {
      repo.setState(STATE_GLOBAL_REF, null);
      repo.setState(STATE_GLOBAL_STYLE, null);
    } else if (owner.kind !== 'global') {
      repo.clearAppearance({ ownerKind: owner.kind, ownerId: owner.id, page: scope === 'page' ? page : null });
    }
    const applied = appearanceFor({ bookId, journalId, page: scope === 'page' ? page : null });
    broadcast('paper:changed', { ownerKind: owner.kind, ownerId: owner.id, page, scope, appearance: applied });
    return applied;
  }

  // --------------------------------------------------------------- sources

  async function searchTextures(options = {}) {
    const envelope = await sources.search(options);
    return envelope;
  }

  /** Import one search result into the library. */
  async function downloadTexture({ item } = {}) {
    if (!item || !item.sourceId || !item.id) throw new Error('That result is incomplete.');
    const prepare = await sources.prepare(item);
    await sources.beforeDownload(item);
    const imported = await library.download(item, prepare);
    if (!imported.deduped) broadcast('paper:library', { added: imported.texture.id });
    return imported;
  }

  async function sourceAvailability() {
    return sources.availability();
  }

  async function keyStatus() {
    try {
      return await keyStore.describe();
    } catch (_) {
      return { configured: false, backend: 'unavailable', hint: null, warning: null };
    }
  }

  async function setKey(value) {
    const result = await keyStore.set(value);
    return { ...result, status: await keyStatus() };
  }

  async function removeKey() {
    const result = await keyStore.remove();
    return { ...result, status: await keyStatus() };
  }

  // --------------------------------------------------------------- imports

  /** Import chosen or dropped files. Paths come from the caller; bytes are read here. */
  async function importFiles(paths = []) {
    const results = [];
    for (const entry of paths) {
      try {
        const imported = await library.importFile(String(entry), { kind: 'uploaded', source: 'upload' });
        results.push({ path: String(entry), ok: true, texture: imported.texture, deduped: imported.deduped });
      } catch (err) {
        results.push({ path: String(entry), ok: false, error: err.message });
      }
    }
    const added = results.filter((result) => result.ok && !result.deduped).length;
    if (added) broadcast('paper:library', { added });
    return {
      results,
      imported: added,
      duplicates: results.filter((result) => result.ok && result.deduped).length,
      failed: results.filter((result) => !result.ok).length
    };
  }

  function setFavorite({ id, favorite } = {}) {
    const texture = library.setFavorite(id, favorite);
    if (!texture) throw new Error('That texture is not in the library.');
    broadcast('paper:library', { favorite: texture.id, value: Boolean(favorite) });
    return texture;
  }

  /**
   * Delete a texture. The reference is content-addressed, so a journal painted
   * with it degrades to its journal/default paper on the next read; the tombstones
   * make sure another device deletes its copy too instead of re-pushing the file.
   */
  async function deleteTexture({ id } = {}) {
    const texture = library.get(id);
    if (!texture) throw new Error('That texture is not in the library.');
    await sync.tombstone(texture);
    const removed = library.remove(id);
    broadcast('paper:library', { removed: id });
    return { removed: Boolean(removed), id, ref: texture.ref };
  }

  // ------------------------------------------------------------------ sync

  function syncStatus() {
    return sync.status();
  }

  function setSyncFolder(folder) {
    const status = sync.setFolder(folder);
    broadcast('paper:sync', { status });
    return status;
  }

  async function runSync(options = {}) {
    const result = await sync.run(options);
    broadcast('paper:sync', { status: syncStatus(), result });
    return result;
  }

  // ---------------------------------------------------------------- backup

  /**
   * What the backup writer needs: the rows, and the files they point at. The
   * archive stores bytes under `paper/…` and the rows in `data/paper.json`.
   */
  function exportForBackup() {
    const data = repo.exportAll();
    const paths = library.paths();
    const files = [];
    for (const texture of data.textures) {
      const full = path.join(paths.textures, texture.fileName);
      const thumb = texture.thumbName ? path.join(paths.thumbs, texture.thumbName) : null;
      files.push({ kind: 'texture', texture, path: full, archivePath: `paper/textures/${texture.fileName}`, exists: require('node:fs').existsSync(full) });
      if (thumb) {
        files.push({ kind: 'thumb', texture, path: thumb, archivePath: `paper/thumbs/${texture.thumbName}`, exists: require('node:fs').existsSync(thumb) });
      }
    }
    return { data, files, count: data.textures.length };
  }

  /**
   * Restore the rows and the bytes a backup carries. The files are written back
   * into the library's own directories under their content-addressed names, so a
   * texture restored twice is still one file, and the appearance rows are merged
   * by hash rather than duplicated.
   *
   * A book's id does not survive a restore — the books table assigns a new one —
   * so book appearances are remapped through `bookIdMap`. Journal ids are strings
   * and travel unchanged, which is why a journal keeps its paper across machines.
   */
  async function restoreForBackup({ data = {}, readFile = () => null, bookIdMap = new Map() } = {}) {
    const fs = require('node:fs');
    const paths = library.paths();
    fs.mkdirSync(paths.textures, { recursive: true });
    fs.mkdirSync(paths.thumbs, { recursive: true });

    const restored = [];
    const missing = [];
    for (const texture of data.textures || []) {
      if (!texture || !texture.fileName || !texture.sha256) continue;
      const target = path.join(paths.textures, texture.fileName);
      if (!fs.existsSync(target)) {
        const bytes = readFile(`paper/textures/${texture.fileName}`);
        if (!bytes) {
          missing.push(texture.name || texture.fileName);
          continue;
        }
        fs.writeFileSync(target, bytes);
      }
      if (texture.thumbName) {
        const thumbTarget = path.join(paths.thumbs, texture.thumbName);
        if (!fs.existsSync(thumbTarget)) {
          const thumbBytes = readFile(`paper/thumbs/${texture.thumbName}`);
          if (thumbBytes) fs.writeFileSync(thumbTarget, thumbBytes);
        }
      }
      restored.push(texture);
    }

    const appearances = [];
    for (const appearance of data.appearances || []) {
      if (!appearance || !appearance.paperRef) continue;
      if (appearance.ownerKind === 'book') {
        const mapped = bookIdMap instanceof Map
          ? bookIdMap.get(String(appearance.ownerId)) || bookIdMap.get(Number(appearance.ownerId))
          : null;
        if (!mapped) continue;
        appearances.push({ ...appearance, ownerId: String(mapped) });
        continue;
      }
      appearances.push(appearance);
    }

    const counts = repo.importAll({ textures: restored, appearances, state: data.state || {} });
    broadcast('paper:library', { restored: counts.textures + counts.merged });
    return { ...counts, restored: restored.length, missing };
  }

  return {
    // catalog / library
    overview,
    listBuiltins,
    listTextures,
    // appearance
    appearanceFor,
    journalAppearance,
    apply,
    customize,
    clear,
    resolve,
    // sources
    searchTextures,
    downloadTexture,
    sourceAvailability,
    keyStatus,
    setKey,
    removeKey,
    // imports
    importFiles,
    setFavorite,
    deleteTexture,
    // sync
    syncStatus,
    setSyncFolder,
    runSync,
    // backup
    exportForBackup,
    restoreForBackup,
    // internals for tests
    _internals: { repo, library, sync, sources, catalog, style, keyStore, client }
  };
}

module.exports = {
  createPaperService,
  buildRecord: { builtinRecord, textureRecord },
  DEFAULT_PAPER_REF,
  PAPER_CATEGORIES,
  MAX_TEXTURE_BYTES
};
