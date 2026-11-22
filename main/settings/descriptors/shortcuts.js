/* ============================================================================
   Settings descriptors: keyboard shortcuts and gestures.

   The shortcut list itself is data, not a setting: it comes from
   `renderer/settings/shortcuts.js`, which reads the command table the app really
   dispatches. The descriptors here are the two preferences that table honours —
   whether custom bindings are on, and how a conflict is reported — plus the
   gesture numbers the reader already uses (`reader.scrollSensitivity`,
   `reader.zoomSensitivity`) expressed once, in the place a person looks for them.
   ========================================================================== */

const shortcutDescriptors = [
  {
    id: 'shortcuts.custom.enabled',
    category: 'shortcuts',
    group: 'Custom bindings',
    name: 'Custom keyboard shortcuts',
    description: 'Let Flipbook use your own key combinations instead of the defaults.',
    type: 'boolean',
    default: true,
    keywords: ['custom', 'remap', 'rebind', 'shortcut', 'keyboard'],
    apply: 'apply-shortcuts',
    owner: 'agent6'
  },
  {
    id: 'shortcuts.custom.bindings',
    category: 'shortcuts',
    group: 'Custom bindings',
    name: 'Your bindings',
    description: 'Key combinations reassigned from the defaults, by command id.',
    type: 'object',
    default: {},
    keywords: ['bindings', 'keys', 'assigned', 'custom', 'map'],
    apply: 'apply-shortcuts',
    owner: 'agent6'
  },
  {
    id: 'shortcuts.conflict.policy',
    category: 'shortcuts',
    group: 'Conflicts',
    name: 'When two commands share keys',
    description: 'A conflict is never silent: it is either refused or reported.',
    type: 'enum',
    options: [
      { value: 'refuse', label: 'Refuse the new binding' },
      { value: 'swap', label: 'Swap the two commands' }
    ],
    default: 'refuse',
    keywords: ['conflict', 'clash', 'duplicate', 'collision'],
    apply: 'apply-shortcuts',
    owner: 'agent6'
  },
  {
    id: 'shortcuts.search.focus',
    category: 'shortcuts',
    group: 'Settings',
    name: 'Search settings with',
    description: 'The key combination that opens settings search from anywhere.',
    type: 'string',
    default: 'CmdOrCtrl+F',
    keywords: ['search', 'settings', 'find', 'keyboard'],
    apply: 'apply-shortcuts',
    owner: 'agent6',
    unavailable: { reason: "No part of the app reads this value in this build." }
  }
];

const gestureDescriptors = [
  {
    id: 'gestures.swipe.turn',
    category: 'gestures',
    group: 'Page turn',
    name: 'Swipe to turn pages',
    description: 'A horizontal two-finger swipe turns the page, as it does now.',
    type: 'boolean',
    default: true,
    keywords: ['swipe', 'turn', 'gesture', 'trackpad'],
    apply: 'apply-gestures',
    owner: 'agent6',
    unavailable: { reason: "No part of the app reads this value in this build." }
  },
  {
    id: 'gestures.scroll.natural',
    category: 'gestures',
    group: 'Scrolling',
    name: 'Natural scrolling',
    description: 'Move content with your fingers, the way macOS does. Off inverts the direction.',
    type: 'boolean',
    default: true,
    keywords: ['natural', 'invert', 'scroll', 'direction'],
    apply: 'apply-gestures',
    owner: 'agent6',
    unavailable: { reason: "The reader scrolls the way macOS scrolls; a stored natural-scroll flag would change nothing." }
  },
  {
    id: 'gestures.scroll.sensitivity',
    category: 'gestures',
    group: 'Scrolling',
    name: 'Scroll sensitivity',
    description: 'How far one scroll step moves a zoomed page or a scrolling document.',
    type: 'number',
    range: { min: 1, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['scroll', 'sensitivity', 'speed', 'wheel'],
    apply: 'apply-gestures',
    owner: 'agent6'
  },
  {
    id: 'gestures.zoom.pinch',
    category: 'gestures',
    group: 'Zoom',
    name: 'Pinch to zoom',
    description: 'A two-finger pinch zooms the page under the pointer.',
    type: 'boolean',
    default: true,
    keywords: ['pinch', 'zoom', 'gesture', 'magnify'],
    apply: 'apply-gestures',
    owner: 'agent6',
    unavailable: { reason: "No part of the app reads this value in this build." }
  },
  {
    id: 'gestures.zoom.sensitivity',
    category: 'gestures',
    group: 'Zoom',
    name: 'Zoom sensitivity',
    description: 'How far a pinch or a modifier-scroll travels.',
    type: 'number',
    range: { min: 1, max: 100, step: 1, integer: true },
    default: 50,
    keywords: ['zoom', 'sensitivity', 'pinch', 'scale'],
    apply: 'apply-gestures',
    owner: 'agent6'
  },
  {
    id: 'gestures.zoom.doubleTap',
    category: 'gestures',
    group: 'Zoom',
    name: 'Double-tap toggles zoom',
    description: 'A double click or double tap jumps between fit and actual size.',
    type: 'boolean',
    default: true,
    keywords: ['double tap', 'double click', 'zoom', 'fit'],
    apply: 'apply-gestures',
    owner: 'agent6',
    unavailable: { reason: "No part of the app reads this value in this build." }
  },
  {
    id: 'gestures.sidebar.swipe',
    category: 'gestures',
    group: 'Navigation',
    name: 'Two-finger swipe back',
    description: 'Swipe horizontally near the edge to go back in the library.',
    type: 'boolean',
    default: true,
    keywords: ['swipe back', 'navigation', 'edge', 'history'],
    apply: 'apply-gestures',
    owner: 'agent6',
    unavailable: { reason: "No part of the app reads this value in this build." }
  },
  {
    id: 'gestures.haptic.pressure',
    category: 'gestures',
    group: 'Force touch',
    name: 'Force-click a book for actions',
    description: 'A deeper press on a cover opens its quick actions.',
    type: 'boolean',
    default: true,
    keywords: ['force touch', 'pressure', 'press', 'quick actions'],
    unavailable: { reason: 'This build does not receive pressure events from the window; quick actions live in the context menu and the toolbar.' },
    owner: 'agent6'
  }
];

module.exports = { shortcutDescriptors, gestureDescriptors };
