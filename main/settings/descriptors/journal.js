/* ============================================================================
   Settings descriptors: the journal.

   The journal has its own page turn, its own paper and its own autosave. Its
   turn shares the reader's engine (`renderer/journal/model.js` FLIP_TIME), so the
   journal speed setting resolves to the same vocabulary: `normal` stays 500 ms,
   which is the value the journal shipped with.
   ========================================================================== */

const journalDescriptors = [
  {
    id: 'journal.pageSize',
    category: 'journal',
    group: 'Page',
    name: 'Page size',
    description: 'The shape of a new journal page.',
    type: 'enum',
    options: [
      { value: 'a5', label: 'A5, portrait' },
      { value: 'a4', label: 'A4, portrait' },
      { value: 'letter', label: 'US Letter' },
      { value: 'square', label: 'Square' },
      { value: 'landscape', label: 'A5, landscape' }
    ],
    default: 'a5',
    keywords: ['page size', 'paper', 'a5', 'a4', 'letter', 'shape'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.paper.texture',
    category: 'journal',
    group: 'Page',
    name: 'Paper texture',
    description: 'The material a journal page is printed on.',
    type: 'enum',
    options: [
      { value: 'plain', label: 'Plain' },
      { value: 'ruled', label: 'Ruled' },
      { value: 'grid', label: 'Grid' },
      { value: 'dotted', label: 'Dotted' },
      { value: 'parchment', label: 'Parchment' }
    ],
    default: 'ruled',
    keywords: ['paper', 'texture', 'ruled', 'lined', 'grid', 'dotted'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.paper.tone',
    category: 'journal',
    group: 'Page',
    name: 'Paper tone',
    description: 'The colour of the page under your handwriting.',
    type: 'enum',
    options: [
      { value: 'white', label: 'White' },
      { value: 'cream', label: 'Cream' },
      { value: 'sepia', label: 'Sepia' },
      { value: 'charcoal', label: 'Charcoal' }
    ],
    default: 'cream',
    keywords: ['paper colour', 'tone', 'cream', 'sepia', 'dark paper'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.lineSpacing',
    category: 'journal',
    group: 'Page',
    name: 'Line spacing',
    description: 'Distance between ruled lines, or between text lines in a typed entry.',
    type: 'number',
    range: { min: 18, max: 56, step: 1, integer: true, unit: ' px' },
    default: 30,
    keywords: ['line spacing', 'leading', 'ruled', 'spacing'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.pageTurn.speed',
    category: 'journal',
    group: 'Page turn',
    name: 'Journal turn speed',
    description: 'The page turn inside the journal. Normal is the original journal timing.',
    type: 'enum',
    options: [
      { value: 'slow', label: 'Slow' },
      { value: 'normal', label: 'Normal' },
      { value: 'quick', label: 'Quick' },
      { value: 'instant', label: 'Instant' }
    ],
    default: 'normal',
    keywords: ['journal turn', 'page flip', 'speed', 'timing'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.pageTurn.enabled',
    category: 'journal',
    group: 'Page turn',
    name: 'Animate journal pages',
    description: 'Turn journal pages with the page-turn engine. Off moves the page without a flip.',
    type: 'boolean',
    default: true,
    keywords: ['journal animation', 'flip', 'turn'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.autosave.delayMs',
    category: 'journal',
    group: 'Saving',
    name: 'Autosave delay',
    description: 'How long after you stop writing the entry is written to disk.',
    type: 'number',
    range: { min: 250, max: 5000, step: 250, integer: true, unit: ' ms' },
    default: 800,
    keywords: ['autosave', 'debounce', 'save', 'delay'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.entry.dateTemplate',
    category: 'journal',
    group: 'Saving',
    name: 'New entry title',
    description: 'How a new entry is named before you give it a title.',
    type: 'enum',
    options: [
      { value: 'date', label: 'Just the date' },
      { value: 'dateTime', label: 'Date and time' },
      { value: 'weekday', label: 'Weekday and date' },
      { value: 'blank', label: 'Leave it blank' }
    ],
    default: 'date',
    keywords: ['title', 'entry name', 'template', 'date'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.view.showMargins',
    category: 'journal',
    group: 'Layout',
    name: 'Show margins',
    description: 'Draw the page margin guides while writing.',
    type: 'boolean',
    default: true,
    keywords: ['margin', 'guides', 'layout'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  },
  {
    id: 'journal.view.spread',
    category: 'journal',
    group: 'Layout',
    name: 'Two pages side by side',
    description: 'Open the journal as a spread. Off shows one page at a time.',
    type: 'boolean',
    default: false,
    keywords: ['spread', 'two pages', 'book', 'layout'],
    apply: 'apply-journal',
    owner: 'agent3',
    unavailable: { reason: "A journal stores its own page size, paper and turn settings with the document, so a global value would be overwritten on open." }
  }
];

module.exports = { journalDescriptors };
