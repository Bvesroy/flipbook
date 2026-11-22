/* ============================================================================
   Settings descriptors: general preferences.

   The settings here are the ones the app already reads at boot: which surface
   opens, whether a session resumes, how the library is named on disk and how
   many background jobs may run. Each carries the `apply` action the renderer
   uses to make the change visible without a restart, and every one is read back
   by `renderer/settings/consumers.js` — nothing here is decoration.
   ========================================================================== */

const generalDescriptors = [
  {
    id: 'general.startup.surface',
    category: 'general',
    group: 'Opening Flipbook',
    name: 'Open on launch',
    description: 'The surface Flipbook shows when it starts.',
    type: 'enum',
    options: [
      { value: 'last', label: 'Whatever I used last' },
      { value: 'library', label: 'The library' },
      { value: 'shelf', label: 'The shelf' },
      { value: 'reader', label: 'The last document' }
    ],
    default: 'last',
    keywords: ['startup', 'launch', 'open', 'start page', 'home'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.session.resume',
    category: 'general',
    group: 'Opening Flipbook',
    name: 'Resume where I left off',
    description: 'Reopen the documents and pages from the previous session.',
    type: 'boolean',
    default: true,
    keywords: ['resume', 'restore', 'session', 'last page', 'continue reading'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.session.maxTabs',
    category: 'general',
    group: 'Opening Flipbook',
    name: 'Tabs to restore',
    description: 'How many open documents are brought back at launch.',
    type: 'number',
    range: { min: 1, max: 24, step: 1, integer: true },
    default: 8,
    keywords: ['tabs', 'restore', 'session', 'windows'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.confirmDelete',
    category: 'general',
    group: 'Safety',
    name: 'Ask before deleting',
    description: 'Ask for confirmation before a book or note leaves the library.',
    type: 'boolean',
    default: true,
    keywords: ['confirm', 'delete', 'trash', 'safety', 'accidental'],
    apply: 'apply-general',
    owner: 'agent6',
  },
  {
    id: 'general.confirm.quit',
    category: 'general',
    group: 'Safety',
    name: 'Warn about unfinished work',
    description: 'Ask before closing while a page turn, import or export is still running.',
    type: 'boolean',
    default: true,
    keywords: ['quit', 'close', 'unsaved', 'warn'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.autosave.intervalSec',
    category: 'general',
    group: 'Saving',
    name: 'Autosave every',
    description: 'How often notes and highlights are written while you type.',
    type: 'number',
    range: { min: 5, max: 300, step: 5, integer: true, unit: ' s' },
    default: 30,
    keywords: ['autosave', 'save', 'interval', 'persist'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.date.format',
    category: 'general',
    group: 'Saving',
    name: 'Date format',
    description: 'How dates are written in notes, history and the library.',
    type: 'enum',
    options: [
      { value: 'system', label: 'Match this Mac' },
      { value: 'iso', label: '2026-11-21' },
      { value: 'us', label: '21/11/2026' },
      { value: 'long', label: '21 November 2026' }
    ],
    default: 'system',
    keywords: ['date', 'format', 'locale', 'time', 'clock'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.language',
    category: 'general',
    group: 'Language',
    name: 'Interface language',
    description: 'The language Flipbook speaks. Interface strings ship in English today.',
    type: 'enum',
    options: [
      { value: 'system', label: 'Match this Mac' },
      { value: 'en', label: 'English' }
    ],
    default: 'system',
    keywords: ['language', 'locale', 'translation', 'english'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.background.jobs',
    category: 'general',
    group: 'Background work',
    name: 'Background jobs',
    description: 'How many indexing, thumbnail and sync jobs may run at once.',
    type: 'number',
    range: { min: 1, max: 8, step: 1, integer: true },
    default: 3,
    keywords: ['concurrency', 'jobs', 'workers', 'background', 'performance'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'general.background.pauseLowBattery',
    category: 'general',
    group: 'Background work',
    name: 'Pause on low battery',
    description: 'Stop indexing and sync while the Mac is running on a low battery.',
    type: 'boolean',
    default: true,
    keywords: ['battery', 'power', 'pause', 'indexing'],
    apply: 'apply-general',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  }
];

module.exports = { generalDescriptors };
