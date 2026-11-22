/* ============================================================================
   Settings descriptors: the reader and the page turn.

   Seeded by Agent 2; Agent 3 owns this file. The four working page-turn
   settings are the four the engine actually parameterises (SETTINGS_CONTRACTS.md
   §8). The four below them are registered *unavailable* on purpose: the UI must
   draw them disabled with a reason, and this is the descriptor-level proof that
   the app can say "this does not exist" instead of shipping a slider that does
   nothing.

   The engine itself is not touched here. `renderer/settings/consumers/reader.js`
   (Agent 3) is what turns these values into a `flippingTime` and a
   `swipeDistance`, through the existing getter and a rebuild.
   ========================================================================== */

const pageTurnSpeeds = [
  { value: 'slow', label: 'Slow' },
  { value: 'normal', label: 'Normal' },
  { value: 'quick', label: 'Quick' },
  { value: 'instant', label: 'Instant' }
];

const readerDescriptors = [
  {
    id: 'reader.spread',
    category: 'reader',
    group: 'Layout',
    name: 'Two pages side by side',
    description: 'Open a document as a spread. Off shows one page at a time.',
    type: 'boolean',
    default: true,
    keywords: ['spread', 'two pages', 'double', 'single', 'layout'],
    apply: 'reload-reader',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.viewMode',
    category: 'reader',
    group: 'Layout',
    name: 'Default view',
    description: 'How a document opens: page turn, single page, scrolling or a page grid.',
    type: 'enum',
    options: [
      { value: 'book', label: 'Page turn, spread' },
      { value: 'single', label: 'Page turn, one page' },
      { value: 'double', label: 'Two pages, no turn' },
      { value: 'scroll', label: 'Continuous scroll' },
      { value: 'grid', label: 'Page grid' }
    ],
    default: 'book',
    keywords: ['view', 'layout', 'single page', 'scroll', 'grid', 'spread'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.highlight.colour',
    category: 'reader',
    group: 'Annotations',
    name: 'Highlight colour',
    description: 'The colour a new highlight is drawn in.',
    type: 'string',
    default: '#ffd76e',
    keywords: ['highlight', 'colour', 'annotate', 'marker'],
    apply: 'reload-reader',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.highlight.style',
    category: 'reader',
    group: 'Annotations',
    name: 'Highlight style',
    description: 'How a highlight sits on the page: behind the text, underlined, or only in the margin.',
    type: 'enum',
    options: [
      { value: 'behind', label: 'Behind the text' },
      { value: 'underline', label: 'Underline' },
      { value: 'margin', label: 'Margin mark only' }
    ],
    default: 'behind',
    keywords: ['highlight style', 'underline', 'margin', 'annotation'],
    apply: 'reload-reader',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.render.quality',
    category: 'reader',
    group: 'Rendering',
    name: 'Page rendering',
    description: 'Render at full resolution, or at a lighter resolution while scrolling quickly.',
    type: 'enum',
    options: [
      { value: 'quality', label: 'Sharp' },
      { value: 'balanced', label: 'Balanced' },
      { value: 'speed', label: 'Fast' }
    ],
    default: 'balanced',
    keywords: ['render', 'quality', 'sharp', 'blurry', 'performance'],
    apply: 'reload-reader',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.render.textLayer',
    category: 'reader',
    group: 'Rendering',
    name: 'Selectable text',
    description: 'Keep a selectable text layer over each page so text can be copied and found.',
    type: 'boolean',
    default: true,
    keywords: ['text layer', 'select', 'copy', 'find', 'search text'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.pageShadow',
    category: 'reader',
    group: 'Rendering',
    name: 'Page shadow',
    description: 'Draw a soft shadow under the open page.',
    type: 'boolean',
    default: true,
    keywords: ['shadow', 'page', 'depth', 'paper'],
    apply: 'reload-reader',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.pageTurn.sound',
    category: 'pageturn',
    group: 'Page turn',
    name: 'Turn sound',
    description: 'Play the paper sound when a page turns.',
    type: 'boolean',
    default: true,
    keywords: ['sound', 'audio', 'paper', 'flip noise'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.enabled',
    category: 'pageturn',
    group: 'Page turn',
    name: 'Animate page turns',
    description: 'Turn pages with the animation. Off jumps straight to the next page.',
    type: 'boolean',
    default: true,
    keywords: ['animation', 'flip', 'turn', 'motion'],
    apply: 'rebuild-flip',
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.speed',
    category: 'pageturn',
    group: 'Page turn',
    name: 'Turn speed',
    description: 'How long a page takes to turn. Normal is the original timing.',
    type: 'enum',
    options: pageTurnSpeeds,
    default: 'normal',
    keywords: ['speed', 'duration', 'slower', 'faster', 'timing'],
    apply: 'rebuild-flip',
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.gestureSensitivity',
    category: 'pageturn',
    group: 'Page turn',
    name: 'Swipe sensitivity',
    description: 'How far a swipe has to travel before it turns the page.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['swipe', 'gesture', 'drag', 'sensitivity', 'trackpad'],
    apply: 'rebuild-flip',
    owner: 'agent3',
    unavailable: { reason: "Nothing in this build reads this value; the reader draws pages the way it always has." }
  },
  {
    id: 'reader.defaultZoom',
    category: 'reader',
    group: 'Layout',
    name: 'Default zoom',
    description: 'The zoom a document opens at.',
    type: 'number',
    range: { min: 25, max: 400, step: 5, integer: true, unit: '%' },
    default: 100,
    keywords: ['zoom', 'scale', 'magnify', 'fit'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.zoomSensitivity',
    category: 'reader',
    group: 'Layout',
    name: 'Zoom sensitivity',
    description: 'How far a pinch or scroll zoom travels.',
    type: 'number',
    range: { min: 1, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['pinch', 'zoom', 'trackpad'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.scrollSensitivity',
    category: 'reader',
    group: 'Layout',
    name: 'Scroll sensitivity',
    description: 'How far a scroll moves the page in continuous mode.',
    type: 'number',
    range: { min: 1, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['scroll', 'wheel', 'trackpad', 'speed'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.paper.default',
    category: 'reader',
    group: 'Layout',
    name: 'Page background',
    description: 'The paper tone a document opens with.',
    type: 'enum',
    // These are the three papers the reader actually draws (`#paperTypes` in
    // index.html). A fourth option here would be a switch that selected nothing.
    options: [
      { value: 'light', label: 'Light paper' },
      { value: 'sepia', label: 'Sepia' },
      { value: 'dark', label: 'Dark paper' }
    ],
    default: 'light',
    keywords: ['paper', 'background', 'tone', 'sepia', 'dark page'],
    apply: 'reload-reader',
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.curvature',
    category: 'pageturn',
    group: 'Page turn (unavailable)',
    name: 'Curvature',
    description: 'How deeply a turning page bends.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['curve', 'bend', 'fold', 'stiffness'],
    unavailable: { reason: 'The page-turn engine bends a leaf from its own geometry; there is no curvature parameter to set.' },
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.shadowIntensity',
    category: 'pageturn',
    group: 'Page turn (unavailable)',
    name: 'Shadow intensity',
    description: 'How dark the shadow under a turning page is.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 70,
    keywords: ['shadow', 'depth', 'darkness'],
    unavailable: { reason: 'The shadow strength is part of the restored page-turn look (0.7); changing it changes what the animation is.' },
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.pageThickness',
    category: 'pageturn',
    group: 'Page turn (unavailable)',
    name: 'Page thickness',
    description: 'How thick the stack of pages appears.',
    type: 'number',
    range: { min: 0, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['thickness', 'stack', 'depth'],
    unavailable: { reason: 'Soft leaves are drawn flat; the engine has no page thickness.' },
    owner: 'agent3'
  },
  {
    id: 'reader.pageTurn.direction',
    category: 'pageturn',
    group: 'Page turn (unavailable)',
    name: 'Turn direction',
    description: 'Whether pages turn left to right or right to left.',
    type: 'enum',
    options: [
      { value: 'ltr', label: 'Left to right' },
      { value: 'rtl', label: 'Right to left' }
    ],
    default: 'ltr',
    keywords: ['direction', 'rtl', 'right to left', 'arabic', 'manga'],
    unavailable: { reason: 'The engine turns the way the binding reads; right-to-left documents would need a mirrored page layout.' },
    owner: 'agent3'
  }
];

module.exports = { readerDescriptors };
