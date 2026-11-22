/* ============================================================================
   Settings descriptors: appearance.

   The appearance engine is `renderer/appearance.js`: it is the only writer of
   `data-theme`, `data-density`, `data-contrast`, `--accent-*` and the UI scale on
   the document, and it runs before the first paint so a dark-theme user never
   sees a white flash. The ids here are fixed by SETTINGS_CONTRACTS.md §4.

   Three settings are deliberately *not* offered:

     - a "translucent sidebar" toggle, because transparency is a macOS
       accessibility preference the app must follow, not override (it is exposed
       as reduce-transparency in Accessibility);
     - per-window themes, which would make two windows disagree about the same
       document;
     - a colour wheel for every surface, which produces unreadable combinations.
       Accent is one colour; the palette derives from it.
   ========================================================================== */

const accentSwatches = [
  { value: 'system', label: 'System accent' },
  { value: 'blue', label: 'Blue' },
  { value: 'graphite', label: 'Graphite' },
  { value: 'green', label: 'Green' },
  { value: 'orange', label: 'Orange' },
  { value: 'pink', label: 'Pink' },
  { value: 'purple', label: 'Purple' },
  { value: 'red', label: 'Red' },
  { value: 'yellow', label: 'Yellow' },
  { value: 'custom', label: 'Custom colour' }
];

const appearanceDescriptors = [
  {
    id: 'appearance.theme',
    category: 'appearance',
    group: 'Theme',
    name: 'Appearance',
    description: 'Follow the system, or keep Flipbook light or dark all the time.',
    type: 'enum',
    options: [
      { value: 'system', label: 'Match the system' },
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' }
    ],
    default: 'system',
    keywords: ['theme', 'dark', 'light', 'night', 'colour scheme', 'color scheme', 'mode'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.accent',
    category: 'appearance',
    group: 'Theme',
    name: 'Accent colour',
    description: 'The colour of selection, focus and primary buttons across the app.',
    type: 'enum',
    options: accentSwatches,
    default: 'system',
    keywords: ['accent', 'colour', 'color', 'tint', 'highlight colour', 'selection'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.accent.custom',
    category: 'appearance',
    group: 'Theme',
    name: 'Custom accent',
    description: 'The exact colour used when Accent colour is set to Custom.',
    type: 'string',
    default: '#5b7cfa',
    keywords: ['custom colour', 'hex', 'picker', 'accent'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.preset',
    category: 'appearance',
    group: 'Presets',
    name: 'Appearance preset',
    description: 'A named combination of theme, density and corner radius you can apply in one step.',
    type: 'enum',
    options: [
      { value: 'flipbook', label: 'Flipbook, paper and ink' },
      { value: 'graphite', label: 'Graphite, low colour' },
      { value: 'studio', label: 'Studio, roomy' },
      { value: 'compact', label: 'Compact, dense' }
    ],
    default: 'flipbook',
    keywords: ['preset', 'theme preset', 'style', 'appearance', 'look'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.density',
    category: 'appearance',
    group: 'Layout',
    name: 'Interface density',
    description: 'How much room rows, toolbars and lists take.',
    type: 'enum',
    options: [
      { value: 'comfortable', label: 'Comfortable' },
      { value: 'standard', label: 'Standard' },
      { value: 'compact', label: 'Compact' }
    ],
    default: 'standard',
    keywords: ['density', 'spacing', 'compact', 'roomy', 'comfortable'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.scale',
    category: 'appearance',
    group: 'Layout',
    name: 'Interface scale',
    description: 'Scale the whole interface, including the sidebar and the settings window.',
    type: 'number',
    range: { min: 0.85, max: 1.3, step: 0.05 },
    default: 1,
    keywords: ['scale', 'zoom', 'ui size', 'bigger', 'smaller'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.radius',
    category: 'appearance',
    group: 'Layout',
    name: 'Corner radius',
    description: 'How rounded panels, controls and covers are.',
    type: 'enum',
    options: [
      { value: 'square', label: 'Square' },
      { value: 'soft', label: 'Soft' },
      { value: 'round', label: 'Round' }
    ],
    default: 'soft',
    keywords: ['radius', 'corners', 'rounded', 'square'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.sidebar.width',
    category: 'appearance',
    group: 'Sidebar',
    name: 'Sidebar width',
    description: 'Where the divider sits when the sidebar is open.',
    type: 'number',
    range: { min: 180, max: 360, step: 4, integer: true, unit: ' px' },
    default: 232,
    keywords: ['sidebar', 'width', 'divider', 'panel'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.sidebar.icons',
    category: 'appearance',
    group: 'Sidebar',
    name: 'Show sidebar icons',
    description: 'Draw a glyph beside each sidebar entry.',
    type: 'boolean',
    default: true,
    keywords: ['icons', 'sidebar', 'glyphs'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.motion',
    category: 'appearance',
    group: 'Motion',
    name: 'Animation intensity',
    description: 'How much movement the interface uses. Page turns follow this too.',
    type: 'enum',
    options: [
      { value: 'full', label: 'Full' },
      { value: 'subtle', label: 'Subtle' },
      { value: 'reduced', label: 'Reduced' },
      { value: 'none', label: 'None' }
    ],
    default: 'full',
    keywords: ['animation', 'motion', 'transitions', 'reduced motion', 'springs'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.contrast',
    category: 'appearance',
    group: 'Theme',
    name: 'Contrast',
    description: 'Raise the contrast of text and outlines throughout the interface.',
    type: 'enum',
    options: [
      { value: 'normal', label: 'Normal' },
      { value: 'high', label: 'Increased' }
    ],
    default: 'normal',
    keywords: ['contrast', 'accessibility', 'visibility'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.transparency',
    category: 'appearance',
    group: 'Materials',
    name: 'Translucent materials',
    description: 'Use the blurred, translucent sidebar and toolbar macOS is known for.',
    type: 'boolean',
    default: true,
    keywords: ['transparency', 'blur', 'vibrancy', 'materials'],
    apply: 'apply-appearance',
    owner: 'agent6'
  },
  {
    id: 'appearance.toolbar.style',
    category: 'appearance',
    group: 'Materials',
    name: 'Toolbar',
    description: 'Whether the reading toolbar is translucent or solid.',
    type: 'enum',
    options: [
      { value: 'material', label: 'Translucent' },
      { value: 'solid', label: 'Solid' }
    ],
    default: 'material',
    keywords: ['toolbar', 'solid', 'material', 'chrome'],
    apply: 'apply-appearance',
    owner: 'agent6',
    unavailable: { reason: "The app keeps this behaviour fixed in code, so nothing would read a stored preference." }
  },
  {
    id: 'appearance.window.vibrancy',
    category: 'appearance',
    group: 'Materials',
    name: 'Window vibrancy',
    description: 'Let the desktop tint the window the way Finder does.',
    type: 'boolean',
    default: false,
    keywords: ['vibrancy', 'window', 'desktop', 'tint'],
    unavailable: { reason: 'The window is created without a vibrancy view, and turning it on at runtime restarts the renderer. Kept off rather than shipping a switch that needs a relaunch it cannot ask for.' },
    owner: 'agent6'
  }
];

module.exports = { appearanceDescriptors };
