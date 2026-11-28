/* ============================================================================
   Settings definitions — core reading environment.

   Pure data. No DOM, no Electron. Every entry is the single source of truth for
   a setting's identifier, type, default, validation bounds and copy. The store,
   search index, profiles, import/export and the UI all read this file.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FlipbookSettings = root.FlipbookSettings || {};
    root.FlipbookSettings.definitionModules = root.FlipbookSettings.definitionModules || [];
    root.FlipbookSettings.definitionModules.push(api);
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const categories = [
    { id: 'general', title: 'General', icon: 'gear', description: 'How Flipbook starts, sorts your library and behaves around the system.', keywords: ['startup', 'defaults', 'language', 'spelling'] },
    { id: 'appearance', title: 'Appearance', icon: 'sun', description: 'Theme, accent, scale, density, materials and motion for the whole application.', keywords: ['theme', 'dark', 'light', 'colour', 'color', 'font', 'density', 'blur', 'animation'] },
    { id: 'reader', title: 'PDF Reader', icon: 'bookopen', description: 'Paper, zoom, rendering and the reading surface itself.', keywords: ['pdf', 'zoom', 'sepia', 'paper', 'reader'] },
    { id: 'page-turn', title: 'Page Turns', icon: 'refresh', description: 'The feel of the page-turn engine: timing, shadow, swipe and click behaviour.', keywords: ['flip', 'animation', 'shadow', 'swipe', 'speed', 'turn'] },
    { id: 'journal', title: 'Journal', icon: 'note', description: 'Dedicated Journal window defaults, paper styles, formats and note-taking behaviour.', keywords: ['notes', 'sticky', 'annotation', 'writing', 'journal'] },
    { id: 'handwriting', title: 'Handwriting & Fonts', icon: 'pen', description: 'Ink, stroke smoothing and the typography used by Flipbook’s own interface.', keywords: ['ink', 'pen', 'stroke', 'font', 'typography', 'handwriting'] },
    { id: 'voice', title: 'Voice & Dictation', icon: 'speaker', description: 'Read pages aloud with macOS voices. Speech-to-text dictation is not part of this build.', keywords: ['speech', 'read aloud', 'tts', 'voice', 'dictation'] }
  ];

  const settings = [
    // ---------------------------------------------------------------- general
    {
      id: 'general.defaultView', category: 'general', group: 'Startup', order: 10,
      title: 'Open Flipbook to', description: 'The view shown when the application starts.',
      keywords: ['start', 'home', 'library', 'launch'], type: 'enum', default: 'home',
      options: [
        { value: 'home', label: 'Home' },
        { value: 'all', label: 'All Books' },
        { value: 'reading', label: 'Currently Reading' },
        { value: 'favorites', label: 'Favorites' }
      ],
      control: 'segmented', integration: 'app'
    },
    {
      id: 'general.defaultLayout', category: 'general', alsoIn: ['library'], group: 'Library', order: 20,
      title: 'Default layout', description: 'How books are arranged when a library view opens.',
      keywords: ['grid', 'list', 'compact', 'detail'], type: 'enum', default: 'grid',
      options: [
        { value: 'grid', label: 'Cover Grid' },
        { value: 'compact', label: 'Compact' },
        { value: 'list', label: 'List' },
        { value: 'detail', label: 'Detailed' }
      ],
      control: 'segmented', integration: 'app'
    },
    {
      id: 'general.defaultSort', category: 'general', alsoIn: ['library'], group: 'Library', order: 30,
      title: 'Sort books by', description: 'The default order of every library list.',
      keywords: ['order', 'sort', 'recent', 'title', 'author'], type: 'enum', default: 'created_at',
      options: [
        { value: 'created_at', label: 'Date Added' },
        { value: 'last_opened_at', label: 'Last Read' },
        { value: 'title', label: 'Title' },
        { value: 'author', label: 'Author' }
      ],
      control: 'select', integration: 'app'
    },
    {
      id: 'general.sortOrder', category: 'general', alsoIn: ['library'], group: 'Library', order: 40,
      title: 'Sort direction', description: 'Ascending or descending for the default sort.',
      keywords: ['ascending', 'descending', 'order'], type: 'enum', default: 'desc',
      options: [
        { value: 'desc', label: 'Descending' },
        { value: 'asc', label: 'Ascending' }
      ],
      control: 'segmented', integration: 'app'
    },
    {
      id: 'general.confirmRemove', category: 'general', alsoIn: ['library'], group: 'Library', order: 50,
      title: 'Confirm before removing', description: 'Ask before a book is removed from the library. Moving a file to the Trash always asks.',
      keywords: ['delete', 'remove', 'confirmation', 'safety'], type: 'boolean', default: true,
      control: 'switch', integration: 'app'
    },
    {
      id: 'general.reopenLastSession', category: 'general', group: 'Startup', order: 60,
      title: 'Reopen the last session', description: 'Restore open tabs and the focused document when Flipbook starts. Turn this off to always begin at the library.',
      keywords: ['session', 'tabs', 'restore', 'resume'], type: 'boolean', default: true,
      control: 'switch', integration: 'app'
    },
    {
      id: 'general.openJournalOnStartup', category: 'general', group: 'Startup', order: 65,
      title: 'Open Journal window on startup', description: 'Launch the dedicated Journal window automatically alongside the library when Flipbook starts.',
      keywords: ['journal', 'startup', 'launch', 'window'], type: 'boolean', default: false,
      control: 'switch', integration: 'app'
    },
    {
      id: 'general.checkSpelling', category: 'general', group: 'Writing', order: 70,
      title: 'Check spelling as you type', description: 'Use the macOS spell checker in text fields and notes.',
      keywords: ['spelling', 'dictionary', 'writing'], type: 'boolean', default: true,
      control: 'switch', integration: 'system'
    },
    {
      id: 'general.showWindowSwitcher', category: 'general', group: 'Window', order: 75,
      title: 'Show window switcher button', description: 'Display the Journal / Library switcher button in the window toolbar.',
      keywords: ['window', 'switcher', 'toolbar', 'journal', 'library'], type: 'boolean', default: true,
      control: 'switch', integration: 'app', apply: 'apply-general'
    },
    {
      id: 'general.openAtLogin', category: 'general', group: 'System', order: 80,
      title: 'Open at login', description: 'Ask macOS to launch Flipbook when you sign in. macOS may still require your approval in System Settings.',
      keywords: ['login', 'startup', 'launch'], type: 'boolean', default: false,
      control: 'switch', integration: 'system'
    },
    {
      id: 'general.journalDefaultPaper', category: 'general', group: 'Journal', order: 82,
      title: 'Default journal paper', description: 'The paper style selected by default when creating a new journal.',
      keywords: ['journal', 'paper', 'ruled', 'plain', 'dotted', 'grid'], type: 'enum', default: 'ruled',
      options: [
        { value: 'ruled', label: 'Ruled' },
        { value: 'plain', label: 'Plain' },
        { value: 'dotted', label: 'Dotted' },
        { value: 'grid', label: 'Grid' },
        { value: 'aged', label: 'Aged' },
        { value: 'cream', label: 'Cream' },
        { value: 'kraft', label: 'Kraft' },
        { value: 'black', label: 'Black' }
      ],
      control: 'select', integration: 'app'
    },
    {
      id: 'general.journalDefaultFormat', category: 'general', group: 'Journal', order: 84,
      title: 'Default journal format', description: 'The page size used by default when creating a new journal.',
      keywords: ['journal', 'format', 'size', 'a5', 'a4', 'letter'], type: 'enum', default: 'a5',
      options: [
        { value: 'a5', label: 'A5' },
        { value: 'a4', label: 'A4' },
        { value: 'letter', label: 'Letter' },
        { value: 'square', label: 'Square' },
        { value: 'wide', label: 'Wide' }
      ],
      control: 'select', integration: 'app'
    },
    {
      id: 'general.language', category: 'general', group: 'Language', order: 90,
      title: 'Interface language', description: 'Flipbook currently ships with an English interface only. No other localisations are installed.',
      keywords: ['language', 'locale', 'translation'], type: 'enum', default: 'en',
      options: [{ value: 'en', label: 'English' }], control: 'select', readOnly: true,
      unavailable: 'This build contains one interface language. Localisation strings are not installed, so no other language can be selected honestly.'
    },

    // ------------------------------------------------------------- appearance
    {
      id: 'appearance.theme', category: 'appearance', group: 'Theme', order: 10,
      title: 'Appearance', description: 'Light, dark, or follow the Mac automatically.',
      keywords: ['theme', 'dark', 'light', 'system', 'appearance'], type: 'enum', default: 'system',
      options: [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'system', label: 'System' }
      ],
      control: 'segmented', integration: 'theme'
    },
    {
      id: 'appearance.accent', category: 'appearance', group: 'Colour', order: 20,
      title: 'Accent colour', description: 'Selection, focus rings and primary actions. “System” follows the macOS accent colour.',
      keywords: ['colour', 'color', 'accent', 'blue', 'purple', 'graphite'], type: 'enum', default: 'system',
      options: [
        { value: 'system', label: 'System' },
        { value: 'blue', label: 'Blue' },
        { value: 'purple', label: 'Purple' },
        { value: 'pink', label: 'Pink' },
        { value: 'red', label: 'Red' },
        { value: 'orange', label: 'Orange' },
        { value: 'yellow', label: 'Yellow' },
        { value: 'green', label: 'Green' },
        { value: 'graphite', label: 'Graphite' },
        { value: 'custom', label: 'Custom' }
      ],
      control: 'accent', integration: 'theme'
    },
    {
      id: 'appearance.customAccent', category: 'appearance', group: 'Colour', order: 30,
      title: 'Custom accent', description: 'Used when Accent colour is set to Custom. Contrast is checked against the current theme.',
      keywords: ['custom', 'colour', 'color', 'hex'], type: 'color', default: '#0a84ff',
      control: 'color', integration: 'theme', validate: 'hex'
    },
    {
      id: 'appearance.uiScale', category: 'appearance', alsoIn: ['accessibility'], group: 'Layout', order: 40,
      title: 'Interface scale', description: 'Scale the entire application. This uses the same page zoom as a browser, so text and controls stay in proportion.',
      keywords: ['scale', 'zoom', 'size', 'bigger', 'smaller'], type: 'number', default: 100,
      min: 85, max: 125, step: 5, unit: '%', control: 'slider', integration: 'theme'
    },
    {
      id: 'appearance.density', category: 'appearance', group: 'Layout', order: 50,
      title: 'Interface density', description: 'How tightly rows, controls and lists are packed.',
      keywords: ['density', 'spacing', 'compact', 'comfortable'], type: 'enum', default: 'comfortable',
      options: [
        { value: 'compact', label: 'Compact' },
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'spacious', label: 'Spacious' }
      ],
      control: 'segmented', integration: 'theme'
    },
    {
      id: 'appearance.sidebarWidth', category: 'appearance', group: 'Layout', order: 60,
      title: 'Settings sidebar width', description: 'The width of the category sidebar inside Settings. It narrows automatically in small windows.',
      keywords: ['sidebar', 'width', 'navigation'], type: 'enum', default: 'medium',
      options: [
        { value: 'narrow', label: 'Narrow' },
        { value: 'medium', label: 'Medium' },
        { value: 'wide', label: 'Wide' }
      ],
      control: 'segmented', integration: 'theme'
    },
    {
      id: 'appearance.transparency', category: 'appearance', alsoIn: ['accessibility'], group: 'Materials', order: 70,
      title: 'Translucent materials', description: 'Let the desktop show through the sidebar and Settings chrome. Turn off for an opaque, higher-contrast window.',
      keywords: ['transparency', 'blur', 'vibrancy', 'materials'], type: 'boolean', default: true,
      control: 'switch', integration: 'theme'
    },
    {
      id: 'appearance.vibrancy', category: 'appearance', group: 'Materials', order: 80,
      title: 'Window vibrancy', description: 'Use the native macOS sidebar material behind the window. Requires translucency to be on.',
      keywords: ['vibrancy', 'native', 'window'], type: 'boolean', default: true,
      control: 'switch', integration: 'theme', advanced: true
    },
    {
      id: 'appearance.motion', category: 'appearance', alsoIn: ['accessibility'], group: 'Motion', order: 90,
      title: 'Animation intensity', description: 'How much motion the interface uses. “Reduced” keeps state changes immediate without removing feedback.',
      keywords: ['motion', 'animation', 'reduce', 'transitions'], type: 'enum', default: 'full',
      options: [
        { value: 'full', label: 'Full' },
        { value: 'reduced', label: 'Reduced' },
        { value: 'minimal', label: 'Minimal' }
      ],
      control: 'segmented', integration: 'theme'
    },
    {
      id: 'appearance.reduceMotion', category: 'appearance', alsoIn: ['accessibility'], group: 'Motion', order: 100,
      title: 'Respect Reduce Motion', description: 'When the Mac asks for reduced motion, soften transitions even if Full intensity is selected.',
      keywords: ['accessibility', 'motion', 'system'], type: 'enum', default: 'system',
      options: [
        { value: 'system', label: 'System' },
        { value: 'always', label: 'Always' },
        { value: 'never', label: 'Never' }
      ],
      control: 'segmented', integration: 'theme', advanced: true
    },
    {
      id: 'appearance.contrast', category: 'appearance', alsoIn: ['accessibility'], group: 'Contrast', order: 110,
      title: 'Increase contrast', description: 'Strengthen borders and secondary text. Useful in bright rooms or on lower-contrast displays.',
      keywords: ['contrast', 'accessibility', 'borders'], type: 'enum', default: 'normal',
      options: [
        { value: 'normal', label: 'Normal' },
        { value: 'more', label: 'Increased' }
      ],
      control: 'segmented', integration: 'theme'
    },
    {
      id: 'appearance.uiFont', category: 'appearance', alsoIn: ['handwriting'], group: 'Typography', order: 120,
      title: 'Interface typeface', description: 'The typeface used by Flipbook’s chrome. PDF pages always keep their embedded fonts.',
      keywords: ['font', 'typeface', 'system', 'serif', 'rounded'], type: 'enum', default: 'system',
      options: [
        { value: 'system', label: 'System' },
        { value: 'serif', label: 'Serif' },
        { value: 'rounded', label: 'Rounded' },
        { value: 'mono', label: 'Mono' }
      ],
      control: 'select', integration: 'theme'
    },
    {
      id: 'appearance.preset', category: 'appearance', group: 'Presets', order: 130,
      title: 'Appearance preset', description: 'A starting point for theme, accent, contrast and density. Every value stays editable afterwards.',
      keywords: ['preset', 'theme', 'warm', 'graphite'], type: 'enum', default: 'default',
      options: [
        { value: 'default', label: 'Flipbook' },
        { value: 'warm', label: 'Warm Paper' },
        { value: 'graphite', label: 'Graphite' },
        { value: 'contrast', label: 'High Contrast' }
      ],
      control: 'select', integration: 'theme'
    },

    // ----------------------------------------------------------------- reader
    {
      id: 'reader.paper', category: 'reader', group: 'Paper', order: 10,
      title: 'Reading paper', description: 'The colour of the page surface inside the reader.',
      keywords: ['paper', 'theme', 'sepia', 'dark', 'light'], type: 'enum', default: 'light',
      options: [
        { value: 'light', label: 'Light' },
        { value: 'sepia', label: 'Sepia' },
        { value: 'dark', label: 'Dark' }
      ],
      control: 'segmented', integration: 'reader'
    },
    {
      id: 'reader.defaultZoom', category: 'reader', group: 'Paper', order: 20,
      title: 'Default page scale', description: 'The zoom applied when a document opens.',
      keywords: ['zoom', 'scale', 'size'], type: 'number', default: 100,
      min: 60, max: 200, step: 5, unit: '%', control: 'slider', integration: 'reader'
    },
    {
      id: 'reader.pageSound', category: 'reader', alsoIn: ['page-turn'], group: 'Sound', order: 30,
      title: 'Page-turn sound', description: 'A soft rustle as a page turns. It never plays while zooming.',
      keywords: ['sound', 'audio', 'rustle', 'turn'], type: 'boolean', default: true,
      control: 'switch', integration: 'reader'
    },
    {
      id: 'reader.zoomSensitivity', category: 'reader', alsoIn: ['gestures'], group: 'Trackpad', order: 40,
      title: 'Pinch zoom sensitivity', description: 'How quickly a two-finger pinch changes the page scale.',
      keywords: ['pinch', 'zoom', 'trackpad', 'sensitivity'], type: 'enum', default: 'normal',
      options: [
        { value: 'slow', label: 'Slow' },
        { value: 'normal', label: 'Normal' },
        { value: 'fast', label: 'Fast' }
      ],
      control: 'segmented', integration: 'reader'
    },
    {
      id: 'reader.scrollSensitivity', category: 'reader', alsoIn: ['gestures'], group: 'Trackpad', order: 50,
      title: 'Pan sensitivity', description: 'How far two fingers move a zoomed page.',
      keywords: ['scroll', 'pan', 'trackpad', 'sensitivity'], type: 'enum', default: 'normal',
      options: [
        { value: 'slow', label: 'Slow' },
        { value: 'normal', label: 'Normal' },
        { value: 'fast', label: 'Fast' }
      ],
      control: 'segmented', integration: 'reader'
    },
    {
      id: 'reader.pinchZoom', category: 'reader', alsoIn: ['gestures'], group: 'Trackpad', order: 60,
      title: 'Pinch to zoom', description: 'Allow a two-finger pinch to scale the page. When off, the zoom slider and menu commands still work.',
      keywords: ['pinch', 'zoom', 'gesture', 'trackpad'], type: 'boolean', default: true,
      control: 'switch', integration: 'reader'
    },
    {
      id: 'reader.naturalScroll', category: 'reader', alsoIn: ['gestures'], group: 'Trackpad', order: 70,
      title: 'Natural scrolling', description: 'Move the page in the same direction as your fingers. Turn off to invert two-finger panning.',
      keywords: ['scroll', 'natural', 'direction', 'invert'], type: 'boolean', default: true,
      control: 'switch', integration: 'reader'
    },
    {
      id: 'reader.renderQuality', category: 'reader', group: 'Rendering', order: 80,
      title: 'Page rendering', description: 'Higher quality keeps pages sharp when zoomed, at the cost of memory. Standard is kinder to older Macs.',
      keywords: ['render', 'quality', 'sharp', 'memory', 'resolution'], type: 'enum', default: 'high',
      options: [
        { value: 'standard', label: 'Standard' },
        { value: 'high', label: 'High' }
      ],
      control: 'segmented', integration: 'reader', advanced: true
    },
    {
      id: 'reader.fitMode', category: 'reader', group: 'Layout', order: 90,
      title: 'Page layout', description: 'A two-page spread is the original Flipbook experience. Single page is available for narrow windows and portrait documents.',
      keywords: ['spread', 'single', 'portrait', 'layout'], type: 'enum', default: 'spread',
      options: [
        { value: 'spread', label: 'Two-page spread' },
        { value: 'single', label: 'Single page' }
      ],
      control: 'segmented', integration: 'reader', requiresReload: true
    },
    {
      id: 'reader.keepAwake', category: 'reader', group: 'Reading', order: 100,
      title: 'Keep the display awake while reading', description: 'Prevent the Mac from sleeping while a document is open. The block is released when you leave the reader.',
      keywords: ['sleep', 'display', 'awake', 'power'], type: 'boolean', default: false,
      control: 'switch', integration: 'system'
    },
    {
      id: 'reader.rememberPosition', category: 'reader', group: 'Reading', order: 110,
      title: 'Remember my place', description: 'Save reading position and resume there next time.',
      keywords: ['resume', 'position', 'progress', 'history'], type: 'boolean', default: true,
      control: 'switch', integration: 'reader'
    },
    {
      id: 'reader.autoHideChrome', category: 'reader', group: 'Reading', order: 120,
      title: 'Auto-hide controls in full screen', description: 'Reveal the toolbar from the top edge and navigation from the bottom edge. Turn off to keep them visible.',
      keywords: ['fullscreen', 'chrome', 'toolbar', 'hide'], type: 'boolean', default: true,
      control: 'switch', integration: 'reader'
    },
    {
      id: 'reader.annotationsVisible', category: 'reader', group: 'Annotations', order: 130,
      title: 'Show annotations', description: 'Display highlights, ink and sticky notes over the page. Hiding them never deletes anything.',
      keywords: ['annotations', 'highlights', 'ink', 'notes', 'visible'], type: 'boolean', default: true,
      control: 'switch', integration: 'annotations'
    },

    // -------------------------------------------------------------- page-turn
    {
      id: 'pageTurn.effect', category: 'page-turn', group: 'Animation', order: 5,
      title: 'Page transition effect', description: 'Transition between pages using a smooth horizontal slide or a 3D book curl.',
      keywords: ['slide', 'flip', 'transition', 'animation', 'effect'], type: 'enum', default: 'slide',
      options: [
        { value: 'slide', label: 'Horizontal Slide' },
        { value: 'flip', label: '3D Page Curl' }
      ],
      control: 'segmented', integration: 'pageturn'
    },
    {
      id: 'pageTurn.duration', category: 'page-turn', group: 'Timing', order: 10,
      title: 'Turn duration', description: 'How long one page turn takes. The original Flipbook timing is 400 ms.',
      keywords: ['speed', 'duration', 'timing', 'flip'], type: 'number', default: 400,
      min: 150, max: 900, step: 10, unit: 'ms', control: 'slider', integration: 'pageturn'
    },
    {
      id: 'pageTurn.shadow', category: 'page-turn', group: 'Depth', order: 20,
      title: 'Page shadow', description: 'Draw the moving shadow that gives the turning page its depth.',
      keywords: ['shadow', 'depth', 'light'], type: 'boolean', default: true,
      control: 'switch', integration: 'pageturn'
    },
    {
      id: 'pageTurn.shadowOpacity', category: 'page-turn', group: 'Depth', order: 30,
      title: 'Shadow strength', description: 'The darkest the turning-page shadow becomes. The original is 70%.',
      keywords: ['shadow', 'opacity', 'strength'], type: 'number', default: 0.7,
      min: 0, max: 1, step: 0.05, unit: '', control: 'slider', integration: 'pageturn',
      format: 'percent', advanced: true
    },
    {
      id: 'pageTurn.swipeDistance', category: 'page-turn', alsoIn: ['gestures'], group: 'Interaction', order: 40,
      title: 'Swipe distance', description: 'How far a finger must travel before a swipe turns the page. The original is 20 px.',
      keywords: ['swipe', 'gesture', 'distance', 'trackpad'], type: 'number', default: 20,
      min: 10, max: 120, step: 5, unit: 'px', control: 'slider', integration: 'pageturn'
    },
    {
      id: 'pageTurn.swipeEnabled', category: 'page-turn', alsoIn: ['gestures'], group: 'Interaction', order: 50,
      title: 'Swipe to turn pages', description: 'Allow a horizontal swipe to turn the page. Clicking and the arrow keys always work.',
      keywords: ['swipe', 'gesture', 'turn'], type: 'boolean', default: true,
      control: 'switch', integration: 'pageturn'
    },
    {
      id: 'pageTurn.clickToTurn', category: 'page-turn', group: 'Interaction', order: 60,
      title: 'Click a page edge to turn', description: 'Click the outer quarter of a page to turn it, exactly as the original engine does.',
      keywords: ['click', 'turn', 'edge'], type: 'boolean', default: true,
      control: 'switch', integration: 'pageturn'
    },
    {
      id: 'pageTurn.coverAnimation', category: 'page-turn', group: 'Advanced', order: 70,
      title: 'Animate the cover as a hard page', description: 'Treat the first and last pages as covers. Off is the original Flipbook behaviour.',
      keywords: ['cover', 'hard', 'page'], type: 'boolean', default: false,
      control: 'switch', integration: 'pageturn', advanced: true
    },
    {
      id: 'pageTurn.mobileScrollSupport', category: 'page-turn', group: 'Advanced', order: 80,
      title: 'Allow page scrolling on touch devices', description: 'Let a vertical drag scroll the page instead of being captured by the flip surface.',
      keywords: ['touch', 'scroll', 'mobile'], type: 'boolean', default: true,
      control: 'switch', integration: 'pageturn', advanced: true
    },

    // ----------------------------------------------------------------- journal
    {
      id: 'journal.defaultTool', category: 'journal', group: 'Notes', order: 10,
      title: 'Default annotation tool', description: 'The tool selected when the annotation bar opens in the reader.',
      keywords: ['tool', 'highlight', 'underline', 'pen', 'sticky'], type: 'enum', default: 'highlight',
      options: [
        { value: 'none', label: 'None' },
        { value: 'highlight', label: 'Highlight' },
        { value: 'underline', label: 'Underline' },
        { value: 'freehand', label: 'Ink' },
        { value: 'sticky', label: 'Sticky Note' }
      ],
      control: 'select', integration: 'annotations'
    },
    {
      id: 'journal.showStickyPins', category: 'journal', group: 'Notes', order: 20,
      title: 'Show sticky-note pins', description: 'Display the pin markers for notes placed on a page.',
      keywords: ['sticky', 'pin', 'note'], type: 'boolean', default: true,
      control: 'switch', integration: 'annotations'
    },
    {
      id: 'journal.noteFontSize', category: 'journal', alsoIn: ['handwriting'], group: 'Notes', order: 30,
      title: 'Note text size', description: 'Text size in the bookmarks and notes panel.',
      keywords: ['note', 'text', 'size', 'font'], type: 'number', default: 13,
      min: 11, max: 18, step: 1, unit: 'px', control: 'slider', integration: 'annotations'
    },
    {
      id: 'journal.noteLineHeight', category: 'journal', alsoIn: ['handwriting'], group: 'Notes', order: 40,
      title: 'Note line spacing', description: 'Line height for notes and sticky-note text.',
      keywords: ['note', 'line', 'spacing'], type: 'number', default: 1.5,
      min: 1.2, max: 2, step: 0.1, unit: '', control: 'slider', integration: 'annotations', advanced: true
    },
    {
      id: 'journal.saveDelay', category: 'journal', group: 'Saving', order: 50,
      title: 'Annotation save delay', description: 'How long Flipbook waits after the last stroke before saving. Shorter is safer; longer writes less.',
      keywords: ['save', 'delay', 'autosave', 'ink'], type: 'number', default: 500,
      min: 200, max: 2000, step: 100, unit: 'ms', control: 'slider', integration: 'annotations', advanced: true
    },
    {
      id: 'journal.surface', category: 'journal', group: 'Journal', order: 60,
      title: 'Journal pages', description: 'A dedicated journal surface (dated pages, templates and daily prompts) is not part of this build. Reader notes and ink are fully available.',
      keywords: ['journal', 'daily', 'template', 'pages'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'No journal document type exists in this repository. The controls above apply to reader annotations, which are real and persisted.'
    },

    // ------------------------------------------------------------ handwriting
    {
      id: 'handwriting.inkColor', category: 'handwriting', alsoIn: ['journal'], group: 'Ink', order: 10,
      title: 'Ink colour', description: 'Colour for new ink strokes. Existing strokes keep the colour they were drawn with.',
      keywords: ['ink', 'pen', 'colour', 'color'], type: 'color', default: '#1c1a18',
      control: 'color', integration: 'annotations', validate: 'hex'
    },
    {
      id: 'handwriting.inkWidth', category: 'handwriting', alsoIn: ['journal'], group: 'Ink', order: 20,
      title: 'Ink width', description: 'Stroke width for new freehand ink.',
      keywords: ['ink', 'width', 'stroke', 'pen'], type: 'number', default: 3,
      min: 1, max: 12, step: 0.5, unit: 'px', control: 'slider', integration: 'annotations'
    },
    {
      id: 'handwriting.smoothing', category: 'handwriting', alsoIn: ['journal'], group: 'Ink', order: 30,
      title: 'Stroke smoothing', description: 'Smooth hand-drawn lines. At zero, every sampled point is kept.',
      keywords: ['smoothing', 'stabilise', 'stroke', 'line'], type: 'number', default: 35,
      min: 0, max: 100, step: 5, unit: '%', control: 'slider', integration: 'annotations'
    },
    {
      id: 'handwriting.highlighterOpacity', category: 'handwriting', alsoIn: ['journal'], group: 'Highlight', order: 40,
      title: 'Highlighter opacity', description: 'How strongly a highlighter stroke tints the text beneath it.',
      keywords: ['highlight', 'opacity', 'tint'], type: 'number', default: 0.35,
      min: 0.1, max: 0.8, step: 0.05, unit: '', control: 'slider', format: 'percent', integration: 'annotations'
    },
    {
      id: 'handwriting.pressure', category: 'handwriting', group: 'Advanced', order: 50,
      title: 'Pressure sensitivity', description: 'Vary stroke width with stylus pressure. Flipbook does not read tablet pressure events, so this is unavailable.',
      keywords: ['pressure', 'stylus', 'tablet'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'The annotation canvas records pointer position only; it does not read pressure. Enabling a fake control would change nothing.'
    },
    {
      id: 'handwriting.eraser', category: 'handwriting', group: 'Advanced', order: 60,
      title: 'Eraser', description: 'A dedicated eraser tool is not implemented. Delete an annotation from the reader’s annotation list instead.',
      keywords: ['eraser', 'delete', 'remove'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'There is no eraser tool in the annotation surface. Annotations are removed individually from their list.'
    },
    {
      id: 'handwriting.readerChromeSize', category: 'handwriting', alsoIn: ['accessibility'], group: 'Interface', order: 70,
      title: 'Reader control text size', description: 'Text size for the reader toolbar, page controls and notes panel chrome.',
      keywords: ['font', 'size', 'toolbar', 'reader'], type: 'number', default: 13,
      min: 11, max: 16, step: 1, unit: 'px', control: 'slider', integration: 'theme'
    },

    // ------------------------------------------------------------------- voice
    {
      id: 'voice.enabled', category: 'voice', group: 'Read Aloud', order: 10,
      title: 'Enable read aloud', description: 'Allow Flipbook to speak the text of the current page using a macOS voice.',
      keywords: ['speech', 'tts', 'read aloud', 'voice'], type: 'boolean', default: true,
      control: 'switch', integration: 'voice'
    },
    {
      id: 'voice.voiceURI', category: 'voice', group: 'Read Aloud', order: 20,
      title: 'Voice', description: 'The system voice used for read aloud. Voices are supplied by macOS.',
      keywords: ['voice', 'speaker', 'language', 'system'], type: 'string', default: '',
      control: 'select', optionsSource: 'voices', integration: 'voice'
    },
    {
      id: 'voice.rate', category: 'voice', group: 'Read Aloud', order: 30,
      title: 'Speaking rate', description: 'How fast the voice reads.',
      keywords: ['speed', 'rate', 'speech'], type: 'number', default: 1,
      min: 0.5, max: 2, step: 0.1, unit: '×', control: 'slider', integration: 'voice'
    },
    {
      id: 'voice.pitch', category: 'voice', group: 'Read Aloud', order: 40,
      title: 'Pitch', description: 'The pitch of the speaking voice.',
      keywords: ['pitch', 'tone', 'speech'], type: 'number', default: 1,
      min: 0, max: 2, step: 0.1, unit: '', control: 'slider', integration: 'voice', advanced: true
    },
    {
      id: 'voice.volume', category: 'voice', group: 'Read Aloud', order: 50,
      title: 'Volume', description: 'Speaking volume, independent of the system volume.',
      keywords: ['volume', 'loud', 'speech'], type: 'number', default: 1,
      min: 0, max: 1, step: 0.05, unit: '', control: 'slider', format: 'percent', integration: 'voice'
    },
    {
      id: 'voice.autoReadPage', category: 'voice', group: 'Read Aloud', order: 60,
      title: 'Continue on the next page', description: 'When a page finishes, read the next page automatically while the reader stays open.',
      keywords: ['automatic', 'continue', 'page', 'speech'], type: 'boolean', default: false,
      control: 'switch', integration: 'voice'
    },
    {
      id: 'voice.dictation', category: 'voice', group: 'Dictation', order: 70,
      title: 'Speech-to-text dictation', description: 'Dictating into notes requires a speech-recognition service. This build has none.',
      keywords: ['dictation', 'microphone', 'speech to text', 'transcribe'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'No speech-recognition pipeline is installed. Flipbook will not request microphone access for a feature it cannot complete.'
    },
    {
      id: 'voice.highlightSpoken', category: 'voice', group: 'Dictation', order: 80,
      title: 'Highlight the spoken word', description: 'Following the spoken word requires a PDF text layer and word-boundary events. Flipbook renders pages to canvas and does not expose word geometry.',
      keywords: ['highlight', 'word', 'speech', 'karaoke'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'Pages are rendered as canvas images, so there is no word geometry to highlight. The voice still reads the extracted page text.'
    }
  ];

  const shortcuts = [];

  const external = [];

  return { categories, settings, shortcuts, external };
});
