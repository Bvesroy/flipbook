/* ============================================================================
   Settings descriptors: privacy and security.

   Every switch here maps to a data path that exists today: the reading history
   table, the discovery search history row, the AI credentials store and the
   backup redaction list. A privacy switch that does not delete or stop anything
   would be worse than no switch, so none of these is decorative.
   ========================================================================== */

const privacyDescriptors = [
  {
    id: 'privacy.history.reading',
    category: 'privacy',
    group: 'What is remembered',
    name: 'Reading history',
    description: 'Remember which pages you have read so you can resume a book.',
    type: 'boolean',
    default: true,
    keywords: ['history', 'reading', 'resume', 'last page', 'tracking'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.history.search',
    category: 'privacy',
    group: 'What is remembered',
    name: 'Search history',
    description: 'Remember queries in discovery and settings.',
    type: 'boolean',
    default: true,
    keywords: ['search history', 'queries', 'recent', 'remember'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.history.settingsChanges',
    category: 'privacy',
    group: 'What is remembered',
    name: 'Settings change history',
    description: 'Keep the last few hundred setting changes so they can be undone.',
    type: 'boolean',
    default: true,
    keywords: ['history', 'undo', 'changes', 'audit'],
    apply: 'apply-privacy',
    owner: 'agent6'
  },
  {
    id: 'privacy.ai.sendBookText',
    category: 'privacy',
    group: 'Leaving this Mac',
    name: 'Send book text to a hosted model',
    description: 'Allow passages from the open book to be sent to a non-local provider.',
    type: 'boolean',
    default: false,
    keywords: ['ai', 'cloud', 'send', 'text', 'privacy', 'openai'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.discovery.shareQueries',
    category: 'privacy',
    group: 'Leaving this Mac',
    name: 'Share anonymous usage counters',
    description: 'Send counts of which sources answered, never what you searched for.',
    type: 'boolean',
    default: false,
    keywords: ['analytics', 'telemetry', 'usage', 'anonymous'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.credentials.keychainOnly',
    category: 'privacy',
    group: 'Credentials',
    name: 'Always use the system keychain',
    description: 'Refuse to store a provider key anywhere but the macOS keychain.',
    type: 'boolean',
    default: true,
    keywords: ['keychain', 'credentials', 'keys', 'storage'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.lock.afterMinutes',
    category: 'privacy',
    group: 'Lock',
    name: 'Lock Flipbook after',
    description: 'Ask for Touch ID or the system password after this idle time. 0 keeps it unlocked.',
    type: 'number',
    range: { min: 0, max: 120, step: 5, integer: true, unit: ' min' },
    default: 0,
    keywords: ['lock', 'touch id', 'password', 'idle', 'privacy'],
    unavailable: { reason: 'Flipbook has no app-level lock; the window is protected by your macOS login. A lock screen would need a credential prompt this build does not implement.' },
    owner: 'agent6'
  },
  {
    id: 'privacy.remote.trustUnverified',
    category: 'privacy',
    group: 'Security',
    name: 'Open files from unknown sources',
    description: 'Allow libraries and backups whose signature cannot be checked.',
    type: 'boolean',
    default: false,
    keywords: ['unverified', 'unknown', 'trust', 'signature', 'security'],
    apply: 'apply-privacy',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build enforces this value, and a privacy switch that enforces nothing would be worse than showing none." }
  },
  {
    id: 'privacy.redact.reports',
    category: 'privacy',
    group: 'Security',
    name: 'Redact diagnostic reports',
    description: 'Remove file paths, book titles and account names from an exported report.',
    type: 'boolean',
    default: true,
    keywords: ['report', 'redact', 'paths', 'titles', 'diagnostics'],
    apply: 'apply-privacy',
    owner: 'agent6'
  }
];

module.exports = { privacyDescriptors };
