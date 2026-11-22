/* ============================================================================
   Settings descriptors: notifications.

   Flipbook has one toast surface (`renderer/ui.js` toast) and the macOS
   notification centre. Both are real; the settings choose between them, how long
   a message stays, and which events are worth a message at all.
   ========================================================================== */

const notificationDescriptors = [
  {
    id: 'notifications.channel',
    category: 'notifications',
    group: 'Delivery',
    name: 'Show messages',
    description: 'Where Flipbook reports finished jobs and problems.',
    type: 'enum',
    options: [
      { value: 'inApp', label: 'Inside Flipbook' },
      { value: 'system', label: 'macOS notifications' },
      { value: 'both', label: 'Both' },
      { value: 'none', label: 'Neither' }
    ],
    default: 'inApp',
    keywords: ['notifications', 'toast', 'banner', 'alerts', 'macos'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.durationSec',
    category: 'notifications',
    group: 'Delivery',
    name: 'Keep messages for',
    description: 'How long an in-app message stays on screen.',
    type: 'number',
    range: { min: 1, max: 12, step: 1, integer: true, unit: ' s' },
    default: 4,
    keywords: ['duration', 'timeout', 'toast', 'stay'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.events.downloads',
    category: 'notifications',
    group: 'Events',
    name: 'Downloads finish',
    description: 'Report a download when it completes or fails.',
    type: 'boolean',
    default: true,
    keywords: ['downloads', 'finished', 'complete'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.events.indexing',
    category: 'notifications',
    group: 'Events',
    name: 'Indexing finishes',
    description: 'Report when a book has finished being made searchable.',
    type: 'boolean',
    default: false,
    keywords: ['index', 'searchable', 'ai', 'background'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.events.sync',
    category: 'notifications',
    group: 'Events',
    name: 'Cloud sync',
    description: 'Report sync results, including conflicts that need a decision.',
    type: 'boolean',
    default: true,
    keywords: ['sync', 'cloud', 'conflict', 'drive'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.events.backup',
    category: 'notifications',
    group: 'Events',
    name: 'Backups',
    description: 'Report a completed or failed backup.',
    type: 'boolean',
    default: true,
    keywords: ['backup', 'restore', 'export'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.events.errors',
    category: 'notifications',
    group: 'Events',
    name: 'Errors',
    description: 'Report failures that stop what you asked for. Strongly recommended.',
    type: 'boolean',
    default: true,
    keywords: ['errors', 'failures', 'problems'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  },
  {
    id: 'notifications.sound',
    category: 'notifications',
    group: 'Delivery',
    name: 'Play a sound',
    description: 'Use the system sound with a notification.',
    type: 'boolean',
    default: false,
    keywords: ['sound', 'audio', 'alert', 'chime'],
    apply: 'apply-notifications',
    owner: 'agent6',
    unavailable: { reason: "Marking a notification channel, sound or event here would change nothing: no notification pipeline reads these values yet." }
  }
];

module.exports = { notificationDescriptors };
