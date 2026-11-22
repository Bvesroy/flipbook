/* ============================================================================
   Settings definitions — system, trust and the end of the list.

   Categories 17–21. These are the places where an application is most tempted
   to invent a control. Everything here either does something measurable or
   states plainly that the build cannot do it.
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
    {
      id: 'privacy', title: 'Privacy & Security', icon: 'shield',
      description: 'What stays on this Mac, what leaves it, and how to remove it.',
      keywords: ['privacy', 'security', 'telemetry', 'history', 'local', 'data'],
      panels: ['privacy']
    },
    {
      id: 'performance', title: 'Performance', icon: 'gauge',
      description: 'Rendering, background work and a live view of what the app is doing.',
      keywords: ['performance', 'memory', 'cpu', 'speed', 'diagnostics', 'cache', 'gpu'],
      panels: ['diagnostics']
    },
    {
      id: 'accessibility', title: 'Accessibility', icon: 'accessibility',
      description: 'Scale, contrast, motion, focus and colour independence in one place.',
      keywords: ['accessibility', 'contrast', 'motion', 'focus', 'scale', 'colour', 'color', 'keyboard'],
    },
    {
      id: 'account', title: 'Account', icon: 'person',
      description: 'Flipbook runs without an account. This page states exactly what that means.',
      keywords: ['account', 'subscription', 'licence', 'license', 'sign in', 'local'],
      panels: ['account']
    },
    {
      id: 'about', title: 'About', icon: 'info',
      description: 'Version, build, licences, credits and where to report a problem.',
      keywords: ['about', 'version', 'build', 'update', 'licence', 'license', 'credits', 'github'],
      panels: ['about']
    }
  ];

  const settings = [
    // ------------------------------------------------------------------ privacy
    {
      id: 'privacy.saveSearchHistory', category: 'privacy', group: 'History', order: 10,
      title: 'Remember settings searches', description: 'Keep recent searches in Settings so they can be offered again. Clearing the list removes them immediately.',
      keywords: ['search', 'history', 'recent', 'remember'], type: 'boolean', default: true,
      control: 'switch', integration: 'privacy'
    },
    {
      id: 'privacy.saveReadingHistory', category: 'privacy', group: 'History', order: 20,
      title: 'Save reading progress', description: 'Record the page you reached and when you read. Turning this off stops new progress from being written; existing history is kept until you clear it.',
      keywords: ['reading', 'progress', 'history', 'resume'], type: 'boolean', default: true,
      control: 'switch', integration: 'privacy'
    },
    {
      id: 'privacy.rememberRecentBooks', category: 'privacy', group: 'History', order: 30,
      title: 'Show recently opened books', description: 'Let Home list the books you opened most recently.',
      keywords: ['recent', 'home', 'history', 'books'], type: 'boolean', default: true,
      control: 'switch', integration: 'privacy'
    },
    {
      id: 'privacy.clearOnQuit', category: 'privacy', group: 'Cleanup', order: 40,
      title: 'Clear settings search history on quit', description: 'Remove the settings search history when Flipbook closes. Reading history and annotations are not affected.',
      keywords: ['clear', 'quit', 'cleanup', 'search'], type: 'boolean', default: false,
      control: 'switch', integration: 'privacy'
    },
    {
      id: 'privacy.telemetry', category: 'privacy', group: 'Network', order: 50,
      title: 'Usage analytics', description: 'Flipbook contains no analytics SDK and sends no usage events. There is nothing to opt out of.',
      keywords: ['telemetry', 'analytics', 'tracking', 'usage'], type: 'enum', default: 'none',
      options: [{ value: 'none', label: 'None — no telemetry' }], control: 'select', readOnly: true,
      unavailable: 'No analytics library is bundled and no endpoint is configured. The absence is a property of the build, not a switch.'
    },
    {
      id: 'privacy.crashReports', category: 'privacy', group: 'Network', order: 60,
      title: 'Crash reports', description: 'Crashes are written to the local log. Nothing is uploaded automatically.',
      keywords: ['crash', 'report', 'log', 'upload'], type: 'enum', default: 'local',
      options: [{ value: 'local', label: 'Local log only' }], control: 'select', readOnly: true,
      unavailable: 'There is no crash-reporting service. The Diagnostics report can be exported and attached to an issue by hand.'
    },
    {
      id: 'privacy.thirdParty', category: 'privacy', group: 'Network', order: 70,
      title: 'Third-party connections', description: 'Network requests happen only when you use a feature that needs them: AI providers you configure, Research Discovery, the PDF Finder, Z-Library and cloud document links. Each is opt-in.',
      keywords: ['network', 'third party', 'requests', 'connections'], type: 'enum', default: 'on-demand',
      options: [{ value: 'on-demand', label: 'Only when used' }], control: 'select', readOnly: true
    },

    // -------------------------------------------------------------- performance
    {
      id: 'performance.hardwareAcceleration', category: 'performance', group: 'Rendering', order: 10,
      title: 'Hardware acceleration', description: 'Use the GPU to draw the interface and page turns. Requires a restart. Turn it off only if the window renders incorrectly.',
      keywords: ['gpu', 'hardware', 'acceleration', 'rendering'], type: 'boolean', default: true,
      control: 'switch', integration: 'system', requiresRestart: true
    },
    {
      id: 'performance.backgroundThrottling', category: 'performance', group: 'Rendering', order: 20,
      title: 'Slow down when in the background', description: 'Reduce animation and timer work when the window is hidden or minimised. Keeps a background library from using a core.',
      keywords: ['background', 'throttle', 'battery', 'cpu'], type: 'boolean', default: true,
      control: 'switch', integration: 'system'
    },
    {
      id: 'performance.largeLibraryMode', category: 'performance', group: 'Rendering', order: 30,
      title: 'Large library mode', description: 'Disable cover lift, blur and long transitions. Useful above a few thousand books or on an older Mac.',
      keywords: ['large', 'library', 'slow', 'lightweight', 'effects'], type: 'boolean', default: false,
      control: 'switch', integration: 'theme'
    },
    {
      id: 'performance.sampleInterval', category: 'performance', group: 'Diagnostics', order: 40,
      title: 'Diagnostics sample interval', description: 'How often the live dashboard refreshes while it is open. Sampling stops when the page is left.',
      keywords: ['diagnostics', 'sample', 'interval', 'refresh'], type: 'number', default: 2,
      min: 1, max: 10, step: 0.5, unit: 's', control: 'slider', integration: 'diagnostics'
    },
    {
      id: 'performance.keepSamples', category: 'performance', group: 'Diagnostics', order: 50,
      title: 'Keep a short history', description: 'Retain the last few minutes of samples in memory so the dashboard can draw a trend. Nothing is written to disk.',
      keywords: ['history', 'trend', 'samples', 'memory'], type: 'boolean', default: true,
      control: 'switch', integration: 'diagnostics'
    },

    // ------------------------------------------------------------- accessibility
    {
      id: 'accessibility.alwaysShowFocus', category: 'accessibility', group: 'Keyboard', order: 10,
      title: 'Always show the focus ring', description: 'Draw a focus ring for mouse clicks as well as keyboard navigation. macOS normally shows it only for the keyboard.',
      keywords: ['focus', 'ring', 'keyboard', 'outline'], type: 'boolean', default: false,
      control: 'switch', integration: 'theme'
    },
    {
      id: 'accessibility.underlineLinks', category: 'accessibility', group: 'Vision', order: 20,
      title: 'Underline links', description: 'Make links distinguishable without relying on colour.',
      keywords: ['link', 'underline', 'colour', 'color'], type: 'boolean', default: false,
      control: 'switch', integration: 'theme'
    },
    {
      id: 'accessibility.differentiateWithoutColour', category: 'accessibility', group: 'Vision', order: 30,
      title: 'Differentiate without colour', description: 'Add shapes and labels to status indicators that would otherwise differ only by hue.',
      keywords: ['colour', 'color', 'status', 'indicator', 'shape'], type: 'boolean', default: false,
      control: 'switch', integration: 'theme'
    },
    {
      id: 'accessibility.reduceTransparency', category: 'accessibility', group: 'Vision', order: 40,
      title: 'Reduce transparency', description: 'Replace translucent materials with opaque surfaces. The same switch is available under Appearance.',
      keywords: ['transparency', 'opaque', 'blur', 'contrast'], type: 'boolean', default: false,
      control: 'switch', integration: 'theme', mirrorOf: 'appearance.transparency', mirrorInvert: true
    },
    {
      id: 'accessibility.screenReader', category: 'accessibility', group: 'VoiceOver', order: 50,
      title: 'VoiceOver', description: 'Flipbook exposes standard roles, labels and live regions. VoiceOver itself is enabled in System Settings › Accessibility.',
      keywords: ['voiceover', 'screen reader', 'aria'], type: 'enum', default: 'system',
      options: [{ value: 'system', label: 'Follows macOS' }], control: 'select', readOnly: true
    },

    // ------------------------------------------------------------------ account
    {
      id: 'account.mode', category: 'account', group: 'Status', order: 10,
      title: 'Account', description: 'Flipbook is a local application. It works with no account, no email address and no sign-in.',
      keywords: ['account', 'sign in', 'local', 'offline'], type: 'enum', default: 'local',
      options: [{ value: 'local', label: 'Local only — no account' }], control: 'select', readOnly: true
    },
    {
      id: 'account.subscription', category: 'account', group: 'Status', order: 20,
      title: 'Subscription', description: 'There is no subscription, licence server or paywall in this build.',
      keywords: ['subscription', 'licence', 'license', 'payment', 'pro'], type: 'enum', default: 'none',
      options: [{ value: 'none', label: 'None' }], control: 'select', readOnly: true
    },
    {
      id: 'account.sync', category: 'account', group: 'Status', order: 30,
      title: 'Cloud sync', description: 'No account service exists, so there is nothing to sync and no server that holds a copy of the library.',
      keywords: ['sync', 'cloud', 'server', 'account'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'There is no backend. Library backups are the supported way to move data between Macs.'
    },

    // -------------------------------------------------------------------- about
    {
      id: 'about.channel', category: 'about', group: 'Build', order: 10,
      title: 'Release channel', description: 'This build is installed from source or a local package. There is no update feed configured.',
      keywords: ['channel', 'beta', 'stable', 'release'], type: 'enum', default: 'local',
      options: [{ value: 'local', label: 'Local build' }], control: 'select', readOnly: true
    },
    {
      id: 'about.updates', category: 'about', group: 'Build', order: 20,
      title: 'Automatic updates', description: 'No auto-updater is bundled. Updates are applied by installing a newer build; there is no background download to toggle.',
      keywords: ['update', 'updater', 'automatic', 'version'], type: 'enum', default: 'manual',
      options: [{ value: 'manual', label: 'Manual installation' }], control: 'select', readOnly: true,
      unavailable: 'electron-updater is not a dependency and no update server is configured, so an “Check for updates” button would have nothing to ask.'
    }
  ];

  const shortcuts = [];

  const external = [
    {
      id: 'panel.privacy', category: 'privacy', mount: 'privacy', order: 10,
      title: 'Data on this Mac', description: 'What is stored, how to clear it, and what never leaves.',
      keywords: ['privacy', 'data', 'clear', 'local']
    },
    {
      id: 'panel.diagnostics', category: 'performance', mount: 'diagnostics', order: 60,
      title: 'Diagnostics', description: 'Live memory, CPU, storage, tasks, feature health and recent errors.',
      keywords: ['diagnostics', 'memory', 'cpu', 'storage', 'health', 'errors']
    },
    {
      id: 'panel.account', category: 'account', mount: 'account', order: 40,
      title: 'Local data', description: 'Export everything or erase this Mac’s Flipbook data.',
      keywords: ['export', 'erase', 'delete', 'local data']
    },
    {
      id: 'panel.about', category: 'about', mount: 'about', order: 30,
      title: 'Version and credits', description: 'Build information, licences, credits and links.',
      keywords: ['version', 'build', 'credits', 'licence', 'github']
    }
  ];

  return { categories, settings, shortcuts, external };
});
