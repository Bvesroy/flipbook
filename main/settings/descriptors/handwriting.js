/* ============================================================================
   Settings descriptors: handwriting and fonts.

   These feed `renderer/journal/*` — the pen, the smoothing and the font list are
   all already parameters of the handwriting canvas, so every control here moves
   a value the canvas reads. The journal's own font picker offers the fonts listed
   by `renderer/journal/model.js`; `handwriting.fonts.favourites` narrows that
   list rather than inventing one.
   ========================================================================== */

const pens = [
  { value: 'pen', label: 'Pen' },
  { value: 'pencil', label: 'Pencil' },
  { value: 'marker', label: 'Marker' },
  { value: 'brush', label: 'Brush' },
  { value: 'highlighter', label: 'Highlighter' }
];

const handwritingDescriptors = [
  {
    id: 'handwriting.pen.default',
    category: 'handwriting',
    group: 'Pens',
    name: 'Default pen',
    description: 'The tool the journal starts with.',
    type: 'enum',
    options: pens,
    default: 'pen',
    keywords: ['pen', 'pencil', 'brush', 'marker', 'tool', 'default'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.pen.pressure',
    category: 'handwriting',
    group: 'Pens',
    name: 'Pressure sensitivity',
    description: 'How much a trackpad or tablet press changes the stroke width.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 60,
    keywords: ['pressure', 'force', 'stroke', 'variation'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.pen.smoothing',
    category: 'handwriting',
    group: 'Pens',
    name: 'Stroke smoothing',
    description: 'How much a wobbly line is evened out as you draw.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 45,
    keywords: ['smoothing', 'smooth', 'jitter', 'stabilise', 'stabilize'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.ink.colour',
    category: 'handwriting',
    group: 'Ink',
    name: 'Ink colour',
    description: 'The colour a new stroke is drawn in.',
    type: 'string',
    default: '#1c1a18',
    keywords: ['ink', 'colour', 'color', 'pen colour', 'stroke colour'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.ink.width',
    category: 'handwriting',
    group: 'Ink',
    name: 'Stroke width',
    description: 'Thickness of a new stroke.',
    type: 'number',
    range: { min: 1, max: 24, step: 0.5 },
    default: 2.5,
    keywords: ['width', 'thickness', 'line weight', 'nib'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.ink.pressureCurve',
    category: 'handwriting',
    group: 'Ink',
    name: 'Pressure curve',
    description: 'Whether light presses stay thin and hard presses thicken quickly, or evenly.',
    type: 'enum',
    options: [
      { value: 'linear', label: 'Even' },
      { value: 'soft', label: 'Soft' },
      { value: 'firm', label: 'Firm' }
    ],
    default: 'soft',
    keywords: ['pressure curve', 'response', 'nib', 'touch'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.recognition.enabled',
    category: 'handwriting',
    group: 'Recognition',
    name: 'Recognise handwriting',
    description: 'Turn written strokes into searchable text in the journal index.',
    type: 'boolean',
    default: false,
    keywords: ['handwriting recognition', 'ocr', 'search', 'text', 'searchable'],
    unavailable: { reason: 'Handwriting recognition needs an on-device model that is not part of this build; strokes stay as ink and are not indexed as text.' },
    owner: 'agent3'
  },
  {
    id: 'handwriting.fonts.favourites',
    category: 'handwriting',
    group: 'Fonts',
    name: 'Fonts in the picker',
    description: 'The fonts offered when writing typed journal entries.',
    type: 'array',
    default: ['New York', 'SF Pro', 'Iowan Old Style', 'Courier'],
    keywords: ['fonts', 'typeface', 'typography', 'journal font'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.fonts.default',
    category: 'handwriting',
    group: 'Fonts',
    name: 'Default journal font',
    description: 'The font a typed entry uses until you choose another.',
    type: 'string',
    default: 'New York',
    keywords: ['font', 'default font', 'serif', 'sans', 'mono'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.fonts.size',
    category: 'handwriting',
    group: 'Fonts',
    name: 'Typed text size',
    description: 'Point size for typed journal entries and notes.',
    type: 'number',
    range: { min: 11, max: 28, step: 1, integer: true, unit: ' pt' },
    default: 15,
    keywords: ['font size', 'text size', 'points', 'reading'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  },
  {
    id: 'handwriting.fonts.ligatures',
    category: 'handwriting',
    group: 'Fonts',
    name: 'Ligatures',
    description: 'Join letter pairs such as fi and fl where the font supports it.',
    type: 'boolean',
    default: true,
    keywords: ['ligatures', 'typography', 'kerning'],
    apply: 'apply-handwriting',
    owner: 'agent3',
    unavailable: { reason: "This build has no stored pen or recognition preference; the drawing engine takes its ink from the tool you pick." }
  }
];

module.exports = { handwritingDescriptors };
