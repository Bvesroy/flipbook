/* ============================================================================
   Settings: schema versioning and the one-time legacy import.

   The app grew five persistence mechanisms, and four of them are preferences
   people already set. Throwing those away on upgrade is not an option, and
   leaving the old writers in place is what this programme exists to stop, so
   there is exactly one import: guarded by a marker, run once, and afterwards the
   legacy keys are read by nothing.

   A value whose descriptor does not exist yet (an agent has not landed its
   module) is not dropped — it is parked in `prefs.legacy` so that module can
   adopt it when it registers. Losing a preference because of deployment order
   would be indistinguishable, to the user, from a bug.
   ========================================================================== */

const CURRENT_VERSION = 1;
const VERSION_KEY = 'prefs.schema.version';
const LEGACY_MARK = 'prefs.migrated.legacy';
const PARKING_KEY = 'prefs.legacy';

/**
 * Renderer keys that were preferences, and the registry id each becomes. Keys
 * that only describe a view (expanded nodes, panel splits) are deliberately
 * absent: they stay in localStorage and no agent needs to see them.
 */
const LEGACY_MAP = {
  'flipbook.pageSound': 'reader.pageTurn.sound',
  'flipbook.zoomSensitivity': 'reader.zoomSensitivity',
  'flipbook.scrollSensitivity': 'reader.scrollSensitivity',
  'flipbook.paper': 'reader.paper.default',
  'flipbook.readingZoom': 'reader.defaultZoom',
  'flipbook.layout': 'library.defaultLayout',
  'flipbook.sort': 'library.sort',
  'flipbook.sortOrder': 'library.sortOrder',
  'flipbook.confirmDelete': 'general.confirmDelete',
  'flipbook.scrapeEpub': 'discovery.scrapeEpub'
};

/** Ordered, each `run` inside the caller's transaction. Add, never edit. */
const MIGRATIONS = [
  {
    to: 1,
    description: 'settings live in library_state under settings.<id>',
    run() {
      // Nothing to rewrite: version 1 is the first schema that owns the keys.
      // The legacy import below does the only work this step needs.
    }
  }
];

function readVersion(store) {
  const raw = store.getState(VERSION_KEY);
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function writeVersion(store, version) {
  store.setState(VERSION_KEY, String(version));
  return version;
}

/** Bring the stored schema up to CURRENT_VERSION. Returns what it did. */
function migrate({ store, log = () => {} } = {}) {
  const from = readVersion(store);
  if (from > CURRENT_VERSION) {
    throw new Error(
      `These settings were written by a newer Flipbook (schema ${from}, this build understands ${CURRENT_VERSION}).`
    );
  }
  if (from === CURRENT_VERSION) return { from, to: from, applied: [] };

  const applied = [];
  for (const migration of MIGRATIONS) {
    if (migration.to <= from) continue;
    migration.run({ store });
    applied.push(migration.to);
    log(`settings: migrated schema ${from} → ${migration.to} (${migration.description})`);
  }
  writeVersion(store, CURRENT_VERSION);
  return { from, to: CURRENT_VERSION, applied };
}

/**
 * Import the renderer's old localStorage preferences once.
 *
 * `legacy` is `{ 'flipbook.layout': 'grid', ... }` as sent by the renderer. The
 * import is idempotent: a second call with the same values writes nothing and
 * returns `{ imported: 0, reason: 'already migrated' }`.
 */
function importLegacy({ store, service, legacy = {}, log = () => {} } = {}) {
  if (store.getState(LEGACY_MARK)) return { imported: 0, parked: 0, reason: 'already migrated' };

  const patch = {};
  const parked = {};
  let imported = 0;

  for (const [key, raw] of Object.entries(legacy || {})) {
    if (raw == null || raw === '') continue;
    const id = LEGACY_MAP[key];
    if (!id) continue;
    const known = service.hasSetting(id);
    if (!known) {
      parked[id] = raw;
      continue;
    }
    patch[id] = raw;
  }

  if (Object.keys(patch).length) {
    const result = service.setMany(patch, { origin: 'migration' });
    imported = result.ok ? result.changed.length : 0;
    if (!result.ok) {
      log('settings: legacy import rejected some values: ' + result.errors.map((e) => e.message).join('; '));
    }
  }

  if (Object.keys(parked).length) {
    const existing = store.getState(PARKING_KEY);
    let current = {};
    try {
      current = existing ? JSON.parse(existing) : {};
    } catch (_) {
      current = {};
    }
    store.setState(PARKING_KEY, JSON.stringify({ ...current, ...parked }));
  }

  store.setState(LEGACY_MARK, new Date().toISOString());
  log(`settings: imported ${imported} legacy preference(s), parked ${Object.keys(parked).length}`);
  return { imported, parked: Object.keys(parked).length, reason: null };
}

/** Values parked for a module that has now registered: id → raw legacy value. */
function parkedValues(store) {
  const raw = store.getState(PARKING_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function clearParked(store, ids) {
  const current = parkedValues(store);
  for (const id of ids) delete current[id];
  store.setState(PARKING_KEY, JSON.stringify(current));
  return current;
}

module.exports = {
  CURRENT_VERSION,
  VERSION_KEY,
  LEGACY_MARK,
  LEGACY_MAP,
  MIGRATIONS,
  migrate,
  importLegacy,
  parkedValues,
  clearParked,
  readVersion,
  writeVersion
};
