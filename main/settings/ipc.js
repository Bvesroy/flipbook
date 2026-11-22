/* ============================================================================
   Settings: IPC surface.

   One namespace, one envelope. Every handler answers `{ ok: true, ...payload }`
   or `{ ok: false, message }`, so the renderer has exactly one error shape to
   handle and a thrown validation message never becomes an unhandled rejection in
   a long-lived window.

   Changes are broadcast back to every window rather than echoed per call: a
   setting can be changed from the sheet, a menu command or a feature module, and
   all three must leave every open window showing the same value.
   ========================================================================== */

const CHANGED_CHANNEL = 'settings:changed';

function registerSettingsIpc({ ipcMain, settings, broadcast }) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('registerSettingsIpc needs ipcMain');
  if (!settings) throw new Error('registerSettingsIpc needs the settings service');
  const send = typeof broadcast === 'function' ? broadcast : () => {};

  const guard = (fn) => async (_event, ...args) => {
    try {
      const result = await fn(...args);
      return result && typeof result === 'object' && 'ok' in result ? result : { ok: true, ...(result || {}) };
    } catch (err) {
      return { ok: false, message: (err && err.message) || 'The setting could not be changed.' };
    }
  };

  // Kept in this exact shape on purpose: the integration audit resolves a
  // wrapper back to its channels by reading the source
  // (tools/integration-audit.js), and it fails the product's seam test if a
  // channel lives behind something it cannot see. A one-line wrapper is what it
  // documents; do not bury this in a class or a second indirection.
  const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));

  handle('settings:ready', async () => ({
    ok: true,
    ...(await settings.ready()),
    inspect: settings.inspect()
  }));

  handle('settings:registry', () => ({
    ok: true,
    categories: settings.categories(),
    descriptors: settings.registry.listDescriptors(),
    modules: settings.registry.modules()
  }));

  handle('settings:get', (id) => ({ ok: true, id, value: settings.get(id) }));
  handle('settings:getMany', (ids) => ({ ok: true, values: settings.getMany(ids) }));
  handle('settings:getAll', (filter) => ({ ok: true, values: settings.getAll(filter || {}) }));

  handle('settings:set', (id, value, options) => settings.set(id, value, options || {}));
  handle('settings:setMany', (patch, options) => settings.setMany(patch || {}, options || {}));
  handle('settings:reset', (id) => settings.reset(id));
  handle('settings:resetCategory', (category) => settings.resetCategory(category));
  handle('settings:resetAll', (options) => settings.resetAll(options || {}));

  handle('settings:search', (query, options) => ({ ok: true, results: settings.search(query, options || {}) }));

  handle('settings:profiles', () => ({
    ok: true,
    active: settings.activeProfile()?.id || null,
    profiles: settings.listProfiles()
  }));
  handle('settings:profile', (id) => ({ ok: true, profile: settings.getProfile(id) }));
  handle('settings:activateProfile', (id) => settings.activateProfile(id));
  handle('settings:createProfile', (input) => ({ ok: true, profile: settings.createProfile(input || {}) }));
  handle('settings:duplicateProfile', (id, name) => ({ ok: true, profile: settings.duplicateProfile(id, name) }));
  handle('settings:updateProfile', (id, patch) => ({ ok: true, profile: settings.updateProfile(id, patch || {}) }));
  handle('settings:removeProfile', (id) => ({ ok: true, removed: settings.removeProfile(id) }));
  handle('settings:exportProfile', (id) => ({ ok: true, document: settings.exportProfile(id) }));
  handle('settings:importProfile', (document) => ({ ok: true, profile: settings.importProfile(document) }));

  handle('settings:history', (options) => ({ ok: true, entries: settings.listHistory(options || {}) }));
  handle('settings:undo', (count) => settings.undo(count || 1));
  handle('settings:undoBatch', (batchId) => settings.undoBatch(batchId));

  handle('settings:customisation', () => ({ ok: true, customisation: settings.customisation() }));
  handle('settings:patchCustomisation', (patch) => ({ ok: true, customisation: settings.patchCustomisation(patch || {}) }));
  handle('settings:visited', (id) => ({ ok: true, customisation: settings.noteVisited(id) }));

  handle('settings:export', () => ({ ok: true, document: settings.exportSettings() }));
  handle('settings:import', (document, options) => settings.importSettings(document, options || {}));

  // The renderer holds the legacy localStorage preferences; main cannot read
  // them, so the first client to start sends them once and the migration runs.
  handle('settings:migrateLegacy', (legacy) => {
    const result = settings.importLegacy(legacy || {});
    return { ok: true, ...result };
  });

  const unsubscribe = settings.on('', (changes) => {
    send(CHANGED_CHANNEL, { changes });
  });

  return { channels: CHANGED_CHANNEL, dispose: unsubscribe };
}

module.exports = { registerSettingsIpc, CHANGED_CHANNEL };
