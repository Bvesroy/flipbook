/* ============================================================================
   Settings descriptors: import, export and backup.

   The settings slice of a backup is defined by the settings service itself
   (`exportSettings` / `importSettings`); these descriptors are the *policy*
   around it — what a full backup includes, whether it is verified, and how many
   backups are kept. `renderer/backup-ui.js` and `main/backup-service.js` already
   run the library half of this.
   ========================================================================== */

const backupDescriptors = [
  {
    id: 'backup.include.settings',
    category: 'backup',
    group: 'What a backup contains',
    name: 'Settings and profiles',
    description: 'Include preferences, profiles and sidebar customisation.',
    type: 'boolean',
    default: true,
    keywords: ['settings', 'profiles', 'preferences', 'backup'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.include.notes',
    category: 'backup',
    group: 'What a backup contains',
    name: 'Notes and highlights',
    description: 'Include journal entries, highlights and sticky notes.',
    type: 'boolean',
    default: true,
    keywords: ['notes', 'highlights', 'journal', 'annotations'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.include.library',
    category: 'backup',
    group: 'What a backup contains',
    name: 'Library metadata',
    description: 'Include titles, shelves and reading positions. Book files themselves are not copied.',
    type: 'boolean',
    default: true,
    keywords: ['library', 'metadata', 'shelves', 'positions'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.include.covers',
    category: 'backup',
    group: 'What a backup contains',
    name: 'Cover images',
    description: 'Include generated covers and page thumbnails.',
    type: 'boolean',
    default: false,
    keywords: ['covers', 'thumbnails', 'images', 'size'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.verify.afterExport',
    category: 'backup',
    group: 'Safety',
    name: 'Verify a backup after writing it',
    description: 'Read the archive back and check every entry before calling it saved.',
    type: 'boolean',
    default: true,
    keywords: ['verify', 'checksum', 'integrity', 'validate'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.rollback.onFailure',
    category: 'backup',
    group: 'Safety',
    name: 'Roll back a failed restore',
    description: 'If an import fails part-way, put the previous settings back automatically.',
    type: 'boolean',
    default: true,
    keywords: ['rollback', 'restore', 'failure', 'undo', 'safe'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.schedule.frequency',
    category: 'backup',
    group: 'Schedule',
    name: 'Automatic backups',
    description: 'How often Flipbook writes a backup of its own.',
    type: 'enum',
    options: [
      { value: 'off', label: 'Never' },
      { value: 'daily', label: 'Daily' },
      { value: 'weekly', label: 'Weekly' },
      { value: 'monthly', label: 'Monthly' }
    ],
    default: 'weekly',
    keywords: ['schedule', 'automatic', 'daily', 'weekly', 'backup'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.retention.count',
    category: 'backup',
    group: 'Schedule',
    name: 'Backups to keep',
    description: 'Older automatic backups are removed beyond this count.',
    type: 'number',
    range: { min: 1, max: 50, step: 1, integer: true },
    default: 5,
    keywords: ['retention', 'keep', 'history', 'prune'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.folder',
    category: 'backup',
    group: 'Schedule',
    name: 'Backup folder',
    description: 'Where backups are written. Empty means the Flipbook data folder.',
    type: 'string',
    default: '',
    keywords: ['folder', 'path', 'destination', 'location'],
    apply: 'apply-backup',
    owner: 'agent5',
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  },
  {
    id: 'backup.export.redact',
    category: 'backup',
    group: 'Privacy',
    name: 'Strip credentials from exports',
    description: 'Remove API keys, OAuth tokens and session cookies from every export.',
    type: 'boolean',
    default: true,
    keywords: ['redact', 'secrets', 'credentials', 'tokens', 'privacy'],
    apply: 'apply-backup',
    owner: 'agent5',
    exportable: false,
    unavailable: { reason: "The backup service runs on a fixed policy in this build, so this value has nothing to change yet." }
  }
];

module.exports = { backupDescriptors };
