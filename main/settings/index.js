/* ============================================================================
   Settings: composition root.

   One registry, one service, one place that lists which descriptor modules exist.
   Adding a domain is adding a line here and a file under `descriptors/`; nothing
   else in the app decides what a setting is.

   Module ownership is advisory: it records which part of the app a descriptor
   belongs to so a search result can name it, and so a future split into separate
   files has a boundary already drawn. The registry is the only source of truth
   for defaults, validation and search.
   ========================================================================== */

const { createRegistry } = require('./registry');
const { createSettingsService } = require('./service');
const { generalDescriptors } = require('./descriptors/general');
const { appearanceDescriptors } = require('./descriptors/appearance');
const { readerDescriptors } = require('./descriptors/reader');
const { journalDescriptors } = require('./descriptors/journal');
const { handwritingDescriptors } = require('./descriptors/handwriting');
const { voiceDescriptors } = require('./descriptors/voice');
const { aiDescriptors } = require('./descriptors/ai');
const { discoveryDescriptors } = require('./descriptors/discovery');
const { libraryDescriptors } = require('./descriptors/library');
const { offlineDescriptors } = require('./descriptors/offline');
const { cloudDescriptors } = require('./descriptors/cloud');
const { backupDescriptors } = require('./descriptors/backup');
const { shortcutDescriptors, gestureDescriptors } = require('./descriptors/shortcuts');
const { notificationDescriptors } = require('./descriptors/notifications');
const { privacyDescriptors } = require('./descriptors/privacy');
const { diagnosticsDescriptors } = require('./descriptors/diagnostics');
const { accessibilityDescriptors, accountDescriptors, aboutDescriptors } = require('./descriptors/system');

const MODULES = [
  { id: 'general', owner: 'agent6', descriptors: generalDescriptors },
  { id: 'appearance', owner: 'agent6', descriptors: appearanceDescriptors },
  { id: 'reader', owner: 'agent3', descriptors: readerDescriptors },
  { id: 'journal', owner: 'agent3', descriptors: journalDescriptors },
  { id: 'handwriting', owner: 'agent3', descriptors: handwritingDescriptors },
  { id: 'voice', owner: 'agent3', descriptors: voiceDescriptors },
  { id: 'ai', owner: 'agent4', descriptors: aiDescriptors },
  { id: 'discovery', owner: 'agent4', descriptors: discoveryDescriptors },
  { id: 'library', owner: 'agent4', descriptors: libraryDescriptors },
  { id: 'offline', owner: 'agent4', descriptors: offlineDescriptors },
  { id: 'cloud', owner: 'agent5', descriptors: cloudDescriptors },
  { id: 'backup', owner: 'agent5', descriptors: backupDescriptors },
  { id: 'shortcuts', owner: 'agent6', descriptors: shortcutDescriptors },
  { id: 'gestures', owner: 'agent6', descriptors: gestureDescriptors },
  { id: 'notifications', owner: 'agent6', descriptors: notificationDescriptors },
  { id: 'privacy', owner: 'agent6', descriptors: privacyDescriptors },
  { id: 'diagnostics', owner: 'agent6', descriptors: diagnosticsDescriptors },
  { id: 'accessibility', owner: 'agent6', descriptors: accessibilityDescriptors },
  { id: 'account', owner: 'agent6', descriptors: accountDescriptors },
  { id: 'about', owner: 'agent6', descriptors: aboutDescriptors }
];

/** Build a registry with every known module registered. */
function createSettingsRegistry({ modules = MODULES } = {}) {
  const registry = createRegistry();
  for (const module of modules) registry.registerModule(module);
  return registry;
}

/** The service the app uses: registry wired, persisted over the library store. */
function createSettings({ store, log = () => {}, now = () => Date.now(), modules = MODULES } = {}) {
  if (!store) throw new Error('createSettings needs the library store');
  const registry = createSettingsRegistry({ modules });
  return createSettingsService({ store, registry, log, now });
}

module.exports = { createSettings, createSettingsRegistry, MODULES };
