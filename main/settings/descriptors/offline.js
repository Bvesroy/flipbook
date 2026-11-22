/* ============================================================================
   Settings descriptors: offline storage and downloads.

   `main/offline.js` already measures usage, checks free space and validates
   copies; these settings are the policy it obeys (what is kept, when a copy is
   dropped, whether a remote book is verified before it is read). The cache
   figures shown in Diagnostics come from the same module, so the number in
   settings and the number in the report cannot disagree.
   ========================================================================== */

const offlineDescriptors = [
  {
    id: 'offline.enabled',
    category: 'offline',
    group: 'Offline copies',
    name: 'Keep books on this Mac',
    description: 'Store a local copy of books you open or mark, so they work without a connection.',
    type: 'boolean',
    default: true,
    keywords: ['offline', 'download', 'local copy', 'airplane'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.autoOpen',
    category: 'offline',
    group: 'Offline copies',
    name: 'Download when opened',
    description: 'Fetch a full offline copy the first time a remote book is opened.',
    type: 'boolean',
    default: false,
    keywords: ['auto download', 'open', 'remote', 'stream'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.budgetMb',
    category: 'offline',
    group: 'Offline copies',
    name: 'Offline storage limit',
    description: 'Stop downloading when offline copies reach this size. 0 means no limit.',
    type: 'number',
    range: { min: 0, max: 200000, step: 500, integer: true, unit: ' MB' },
    default: 0,
    keywords: ['limit', 'budget', 'space', 'quota', 'size'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.evict.lastUsedDays',
    category: 'offline',
    group: 'Eviction',
    name: 'Drop copies unused for',
    description: 'Offline copies not opened in this many days may be removed when space is needed.',
    type: 'number',
    range: { min: 0, max: 365, step: 1, integer: true, unit: ' days' },
    default: 0,
    keywords: ['evict', 'cleanup', 'unused', 'space', 'days'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.integrity.revalidate',
    category: 'offline',
    group: 'Integrity',
    name: 'Verify copies on open',
    description: 'Check the stored size and hash before trusting an offline copy.',
    type: 'boolean',
    default: true,
    keywords: ['integrity', 'checksum', 'corrupt', 'verify', 'hash'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.integrity.hourlyCheck',
    category: 'offline',
    group: 'Integrity',
    name: 'Re-check copies hourly',
    description: 'Run an integrity pass over offline copies in the background.',
    type: 'boolean',
    default: false,
    keywords: ['background', 'sweep', 'health', 'check'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.cache.thumbnailMaxAgeDays',
    category: 'offline',
    group: 'Caches',
    name: 'Keep page thumbnails for',
    description: 'Age at which generated thumbnails may be cleared.',
    type: 'number',
    range: { min: 1, max: 365, step: 1, integer: true, unit: ' days' },
    default: 60,
    keywords: ['thumbnails', 'cache', 'age', 'cleanup'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.cache.downloadDir',
    category: 'offline',
    group: 'Caches',
    name: 'Offline folder',
    description: 'Where offline copies are stored. Empty means the Flipbook data folder.',
    type: 'string',
    default: '',
    keywords: ['folder', 'path', 'location', 'storage'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.remote.rangeChunkKb',
    category: 'offline',
    group: 'Streaming',
    name: 'Streaming chunk size',
    description: 'How much of a remote book is fetched per range request.',
    type: 'number',
    range: { min: 64, max: 4096, step: 64, integer: true, unit: ' KB' },
    default: 512,
    keywords: ['range', 'chunk', 'streaming', 'bandwidth', 'buffer'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  },
  {
    id: 'offline.remote.prefetchPages',
    category: 'offline',
    group: 'Streaming',
    name: 'Preload pages ahead',
    description: 'How many pages beyond the current one are kept in memory.',
    type: 'number',
    range: { min: 0, max: 20, step: 1, integer: true },
    default: 3,
    keywords: ['prefetch', 'preload', 'buffer', 'next page'],
    apply: 'apply-storage',
    owner: 'agent4',
    unavailable: { reason: "Offline storage runs on a fixed policy in this build, so there is no stored preference to honour." }
  }
];

module.exports = { offlineDescriptors };
