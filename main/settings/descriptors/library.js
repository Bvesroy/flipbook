/* ============================================================================
   Settings descriptors: the library grid.

   Seeded by Agent 2; Agent 4 owns this file. These are the three preferences the
   library already keeps in localStorage (`flipbook.layout`, `flipbook.sort`,
   `flipbook.sortOrder`), moved here so the existing behaviour has a descriptor
   to read instead of a key of its own.
   ========================================================================== */

const libraryDescriptors = [
  {
    id: 'library.defaultLayout',
    category: 'library',
    group: 'View',
    name: 'Default view',
    description: 'How the library opens: a grid of covers or a list of rows.',
    type: 'enum',
    options: [
      { value: 'grid', label: 'Grid' },
      { value: 'list', label: 'List' }
    ],
    default: 'grid',
    keywords: ['layout', 'grid', 'list', 'view', 'covers'],
    apply: 'apply-library',
    owner: 'agent4'
  },
  {
    id: 'library.sort',
    category: 'library',
    group: 'Sorting',
    name: 'Sort by',
    description: 'The order books are listed in by default.',
    type: 'enum',
    options: [
      { value: 'added', label: 'Date added' },
      { value: 'title', label: 'Title' },
      { value: 'author', label: 'Author' },
      { value: 'last_opened', label: 'Last opened' }
    ],
    default: 'added',
    keywords: ['sort', 'order', 'arrange', 'title', 'recent'],
    apply: 'apply-library',
    owner: 'agent4'
  },
  {
    id: 'library.sortOrder',
    category: 'library',
    group: 'Sorting',
    name: 'Sort direction',
    description: 'Ascending or descending.',
    type: 'enum',
    options: [
      { value: 'asc', label: 'Ascending' },
      { value: 'desc', label: 'Descending' }
    ],
    default: 'desc',
    keywords: ['ascending', 'descending', 'reverse', 'order'],
    apply: 'apply-library',
    owner: 'agent4'
  },
  {
    id: 'library.cover.size',
    category: 'library',
    group: 'View',
    name: 'Cover size',
    description: 'How large a cover is drawn in the grid.',
    type: 'enum',
    options: [
      { value: 'small', label: 'Small' },
      { value: 'medium', label: 'Medium' },
      { value: 'large', label: 'Large' }
    ],
    default: 'medium',
    keywords: ['cover', 'size', 'grid', 'thumbnail', 'large'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.cover.spine',
    category: 'library',
    group: 'View',
    name: 'Draw a book spine',
    description: 'Give each cover a spine edge so it reads as a book rather than a picture.',
    type: 'boolean',
    default: true,
    keywords: ['spine', 'cover', 'book', 'edge'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.thumbnail.quality',
    category: 'library',
    group: 'Thumbnails',
    name: 'Thumbnail quality',
    description: 'Resolution of the generated page thumbnails used by the grid and the reader strip.',
    type: 'enum',
    options: [
      { value: 'draft', label: 'Draft, fastest' },
      { value: 'standard', label: 'Standard' },
      { value: 'high', label: 'High, sharpest' }
    ],
    default: 'standard',
    keywords: ['thumbnail', 'quality', 'sharp', 'resolution', 'speed'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.thumbnail.eager',
    category: 'library',
    group: 'Thumbnails',
    name: 'Generate thumbnails on import',
    description: 'Build a cover as soon as a book is imported, instead of when it is first shown.',
    type: 'boolean',
    default: true,
    keywords: ['thumbnails', 'import', 'eager', 'background', 'cover'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.import.copyIntoLibrary',
    category: 'library',
    group: 'Files',
    name: 'Copy imported files into my library',
    description: 'Keep Flipbook’s own copy of a file, so moving the original does not break the book.',
    type: 'boolean',
    default: false,
    keywords: ['import', 'copy', 'move', 'files', 'original'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.import.watchFolder',
    category: 'library',
    group: 'Files',
    name: 'Watch a folder for new books',
    description: 'Add a PDF that appears in the watched folder to the library automatically.',
    type: 'boolean',
    default: false,
    keywords: ['watch', 'folder', 'automatic', 'import', 'add'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.files.renameOnDisk',
    category: 'library',
    group: 'Files',
    name: 'Rename files to match titles',
    description: 'Keep the file name in step when a book is renamed in Flipbook.',
    type: 'boolean',
    default: false,
    keywords: ['rename', 'file name', 'disk', 'title'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.files.missingAction',
    category: 'library',
    group: 'Files',
    name: 'When a book file is missing',
    description: 'What Flipbook does to a book whose file can no longer be found.',
    type: 'enum',
    options: [
      { value: 'keep', label: 'Keep it and mark it missing' },
      { value: 'relocate', label: 'Ask me to relocate it' },
      { value: 'remove', label: 'Remove it from the library' }
    ],
    default: 'keep',
    keywords: ['missing', 'broken', 'relocate', 'remove', 'file'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  },
  {
    id: 'library.search.scope',
    category: 'library',
    group: 'Search',
    name: 'Search covers',
    description: 'What the library search looks at.',
    type: 'enum',
    options: [
      { value: 'metadata', label: 'Titles, authors and tags' },
      { value: 'text', label: 'Also the text inside books' },
      { value: 'notes', label: 'Also my notes and highlights' }
    ],
    default: 'metadata',
    keywords: ['search', 'scope', 'full text', 'notes', 'metadata'],
    apply: 'apply-library',
    owner: 'agent4',
    unavailable: { reason: "Nothing in this build reads this value; the library uses its own rule." }
  }
];

module.exports = { libraryDescriptors };
