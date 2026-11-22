/* ============================================================================
   Settings descriptors: cloud accounts and sync.

   Google Drive is the one provider the app talks to about your library
   (`main/cloud/*`, `main/drive-pipe.js`); Dropbox and OneDrive are wired in the
   explorer but not used for library sync, and the descriptors say so rather than
   offering a switch that does nothing. No token is ever a setting: OAuth tokens
   live in the cloud credential store.
   ========================================================================== */

const cloudDescriptors = [
  {
    id: 'cloud.drive.connected',
    category: 'cloud',
    group: 'Google Drive',
    name: 'Connection',
    description: 'Whether a Google account is linked for Drive books and sync.',
    type: 'boolean',
    default: false,
    keywords: ['google drive', 'connect', 'account', 'oauth', 'link'],
    apply: 'apply-cloud',
    exportable: false,
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.sync.enabled',
    category: 'cloud',
    group: 'Sync',
    name: 'Sync my library',
    description: 'Keep library metadata in step between this Mac and Drive.',
    type: 'boolean',
    default: false,
    keywords: ['sync', 'library', 'two-way', 'metadata', 'drive'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.sync.intervalMin',
    category: 'cloud',
    group: 'Sync',
    name: 'Sync every',
    description: 'How often a background sync run may start.',
    type: 'number',
    range: { min: 5, max: 1440, step: 5, integer: true, unit: ' min' },
    default: 30,
    keywords: ['interval', 'frequency', 'schedule', 'background'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.sync.conflict',
    category: 'cloud',
    group: 'Sync',
    name: 'When both sides changed',
    description: 'What wins when the same item was edited locally and in the cloud.',
    type: 'enum',
    options: [
      { value: 'newest', label: 'Keep the newest edit' },
      { value: 'local', label: 'Keep this Mac’s copy' },
      { value: 'remote', label: 'Keep the Drive copy' },
      { value: 'ask', label: 'Ask me' }
    ],
    default: 'newest',
    keywords: ['conflict', 'merge', 'overwrite', 'both changed'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.sync.covers',
    category: 'cloud',
    group: 'Sync',
    name: 'Sync cover images',
    description: 'Include generated covers and thumbnails in the sync payload.',
    type: 'boolean',
    default: true,
    keywords: ['covers', 'thumbnails', 'images', 'payload', 'bandwidth'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.sync.offlineFirst',
    category: 'cloud',
    group: 'Sync',
    name: 'Offline-first writes',
    description: 'Save changes locally first and reconcile with Drive afterwards.',
    type: 'boolean',
    default: true,
    keywords: ['offline first', 'queue', 'reconcile', 'deferred'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.streaming.enabled',
    category: 'cloud',
    group: 'Streaming',
    name: 'Read books without downloading',
    description: 'Stream pages from Drive as you read instead of storing the whole file.',
    type: 'boolean',
    default: true,
    keywords: ['stream', 'range', 'remote', 'read', 'download'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.streaming.confirmLarge',
    category: 'cloud',
    group: 'Streaming',
    name: 'Ask before large downloads',
    description: 'Confirm before a Drive file above the size threshold is downloaded in full.',
    type: 'boolean',
    default: true,
    keywords: ['large', 'confirm', 'download', 'warning'],
    apply: 'apply-cloud',
    owner: 'agent5',
    unavailable: { reason: "Cloud sync reads its interval, conflict rule and coverage from the provider configuration in this build." }
  },
  {
    id: 'cloud.dropbox.enabled',
    category: 'cloud',
    group: 'Other providers',
    name: 'Dropbox library sync',
    description: 'Use a Dropbox account for the library.',
    type: 'boolean',
    default: false,
    keywords: ['dropbox', 'sync', 'provider'],
    unavailable: { reason: 'Dropbox is available in the explorer for browsing files, but library sync is only implemented for Google Drive.' },
    owner: 'agent5'
  },
  {
    id: 'cloud.onedrive.enabled',
    category: 'cloud',
    group: 'Other providers',
    name: 'OneDrive library sync',
    description: 'Use a OneDrive account for the library.',
    type: 'boolean',
    default: false,
    keywords: ['onedrive', 'microsoft', 'sync', 'provider'],
    unavailable: { reason: 'OneDrive is available in the explorer for browsing files, but library sync is only implemented for Google Drive.' },
    owner: 'agent5'
  }
];

module.exports = { cloudDescriptors };
