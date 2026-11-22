/* ============================================================================
   Settings descriptors: performance and diagnostics.

   The numbers the diagnostics dashboard shows are measured by
   `main/diagnostics.js` every time it is asked, and while the panel is open only.
   These descriptors are the sampling policy: how often a sample is taken, how
   long a window the CPU figure averages over, and whether a report includes the
   heavyweight storage walk.
   ========================================================================== */

const diagnosticsDescriptors = [
  {
    id: 'diagnostics.sampling.intervalSec',
    category: 'diagnostics',
    group: 'Sampling',
    name: 'Sample every',
    description: 'How often the dashboard refreshes while it is open. The timer stops when the panel closes.',
    type: 'number',
    range: { min: 1, max: 60, step: 1, integer: true, unit: ' s' },
    default: 5,
    keywords: ['sample', 'interval', 'refresh', 'poll', 'monitor'],
    apply: 'apply-diagnostics',
    owner: 'agent6'
  },
  {
    id: 'diagnostics.sampling.cpuWindowSec',
    category: 'diagnostics',
    group: 'Sampling',
    name: 'CPU averaging window',
    description: 'CPU use is the mean over this window, not one instantaneous reading.',
    type: 'number',
    range: { min: 1, max: 30, step: 1, integer: true, unit: ' s' },
    default: 5,
    keywords: ['cpu', 'average', 'window', 'load'],
    apply: 'apply-diagnostics',
    owner: 'agent6'
  },
  {
    id: 'diagnostics.storage.deepScan',
    category: 'diagnostics',
    group: 'Storage',
    name: 'Measure cache size on demand',
    description: 'Walk the cache folders to report their real size. Off reads a stored figure instead.',
    type: 'boolean',
    default: false,
    keywords: ['cache', 'size', 'scan', 'storage', 'disk'],
    apply: 'apply-diagnostics',
    owner: 'agent6'
  },
  {
    id: 'diagnostics.logs.level',
    category: 'diagnostics',
    group: 'Logs',
    name: 'Log level',
    description: 'How much Flipbook writes to its diagnostic log.',
    type: 'enum',
    options: [
      { value: 'error', label: 'Errors only' },
      { value: 'warn', label: 'Errors and warnings' },
      { value: 'info', label: 'Normal' },
      { value: 'debug', label: 'Verbose, for a bug report' }
    ],
    default: 'warn',
    keywords: ['log', 'verbose', 'debug', 'errors', 'console'],
    apply: 'apply-diagnostics',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build reads this value." }
  },
  {
    id: 'diagnostics.logs.retainMb',
    category: 'diagnostics',
    group: 'Logs',
    name: 'Log size limit',
    description: 'Old log files are dropped beyond this size.',
    type: 'number',
    range: { min: 1, max: 200, step: 1, integer: true, unit: ' MB' },
    default: 10,
    keywords: ['log', 'size', 'rotate', 'retention'],
    apply: 'apply-diagnostics',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build reads this value." }
  },
  {
    id: 'diagnostics.render.thumbnailQuality',
    category: 'diagnostics',
    group: 'Rendering',
    name: 'Thumbnail quality',
    description: 'Resolution of generated page and cover thumbnails. Higher is slower to build.',
    type: 'enum',
    options: [
      { value: 'draft', label: 'Draft, fastest' },
      { value: 'standard', label: 'Standard' },
      { value: 'high', label: 'High' }
    ],
    default: 'standard',
    keywords: ['thumbnail', 'quality', 'resolution', 'render', 'speed'],
    apply: 'apply-diagnostics',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build reads this value." }
  },
  {
    id: 'diagnostics.render.pdfCachePages',
    category: 'diagnostics',
    group: 'Rendering',
    name: 'Pages kept rendered',
    description: 'How many rendered pages are kept in memory around the current one.',
    type: 'number',
    range: { min: 2, max: 40, step: 2, integer: true },
    default: 8,
    keywords: ['memory', 'cache', 'pages', 'render', 'scroll'],
    apply: 'apply-diagnostics',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build reads this value." }
  },
  {
    id: 'diagnostics.fullscreen.animate',
    category: 'diagnostics',
    group: 'Rendering',
    name: 'Animate fullscreen chrome',
    description: 'Slide the reading chrome aside on fullscreen instead of hiding it instantly.',
    type: 'boolean',
    default: true,
    keywords: ['fullscreen', 'animate', 'chrome', 'slide'],
    apply: 'apply-diagnostics',
    owner: 'agent6',
    unavailable: { reason: "Nothing in this build reads this value." }
  }
];

module.exports = { diagnosticsDescriptors };
