/* ============================================================================
   Settings descriptors: accessibility, account and about.

   Accessibility here is real: each switch adds an attribute or a class the
   stylesheet and the reader already understand, or it changes a value the reader
   reads. Account and about are read-only in the honest sense — the app has no
   purchase flow to switch on and no updater to disable, so those descriptors
   either read a real state or say that the capability is absent.
   ========================================================================== */

const accessibilityDescriptors = [
  {
    id: 'accessibility.textScale',
    category: 'accessibility',
    group: 'Seeing',
    name: 'Interface text size',
    description: 'Scale labels and menus without changing the size of a document page.',
    type: 'number',
    range: { min: 1, max: 1.6, step: 0.05 },
    default: 1,
    keywords: ['text size', 'larger text', 'scale', 'font size', 'vision'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.contrast',
    category: 'accessibility',
    group: 'Seeing',
    name: 'Increase contrast',
    description: 'Strengthen borders and secondary text so edges are easier to see.',
    type: 'enum',
    options: [
      { value: 'normal', label: 'Normal' },
      { value: 'high', label: 'Increased' }
    ],
    default: 'normal',
    keywords: ['contrast', 'borders', 'contrast ratio', 'wcag'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.transparency',
    category: 'accessibility',
    group: 'Seeing',
    name: 'Reduce transparency',
    description: 'Make translucent surfaces solid, so text sits on a flat colour.',
    type: 'boolean',
    default: false,
    keywords: ['transparency', 'blur', 'vibrancy', 'solid'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.motion',
    category: 'accessibility',
    group: 'Motion',
    name: 'Reduce motion',
    description: 'Shorten transitions and page turns. The turn stays a turn, only quicker.',
    type: 'boolean',
    default: false,
    keywords: ['motion', 'animation', 'vestibular', 'reduce'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.flash',
    category: 'accessibility',
    group: 'Motion',
    name: 'Avoid flashing',
    description: 'Never blink or pulse an element, even for an error.',
    type: 'boolean',
    default: false,
    keywords: ['flash', 'blink', 'seizure', 'epilepsy', 'photosensitive'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.focusRing',
    category: 'accessibility',
    group: 'Keyboard',
    name: 'Always show focus ring',
    description: 'Draw the focus ring even when you are pointing with a mouse.',
    type: 'boolean',
    default: false,
    keywords: ['focus', 'ring', 'outline', 'keyboard'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.caretWidth',
    category: 'accessibility',
    group: 'Keyboard',
    name: 'Thicker text cursor',
    description: 'Draw a wider caret in text fields.',
    type: 'boolean',
    default: false,
    keywords: ['caret', 'cursor', 'text cursor', 'thick'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.announce',
    category: 'accessibility',
    group: 'Screen reader',
    name: 'Extra spoken detail',
    description: 'Speak the page number and the control name after an action.',
    type: 'boolean',
    default: false,
    keywords: ['screen reader', 'voiceover', 'announce', 'spoken'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  },
  {
    id: 'accessibility.reader.textLayer',
    category: 'accessibility',
    group: 'Reading',
    name: 'Selectable text layer',
    description: 'Keep the selectable text layer on top of every rendered page.',
    type: 'boolean',
    default: true,
    keywords: ['text layer', 'select', 'copy', 'screen reader', 'pdf'],
    apply: 'apply-accessibility',
    owner: 'agent6',
    unavailable: { reason: "This build has no setting of its own for this; the appearance page owns the theme, scale and motion values that do exist." }
  }
];

const accountDescriptors = [
  {
    id: 'account.plan',
    category: 'account',
    group: 'Plan',
    name: 'Plan',
    description: 'The Flipbook edition this install runs as.',
    type: 'enum',
    options: [
      { value: 'local', label: 'Local — no account' },
      { value: 'supporter', label: 'Supporter' }
    ],
    default: 'local',
    keywords: ['plan', 'subscription', 'licence', 'license', 'edition'],
    unavailable: { reason: 'Flipbook is a local-first app with no account server; there is no subscription to manage in this build.' },
    owner: 'agent6'
  },
  {
    id: 'account.devices',
    category: 'account',
    group: 'Devices',
    name: 'Signed-in devices',
    description: 'Macs currently using this library.',
    type: 'array',
    default: [],
    keywords: ['devices', 'sessions', 'macs', 'account'],
    unavailable: { reason: 'Devices are only known to an account server. With local-only libraries, this Mac is the only device Flipbook can name — and the library folder is what you share.' },
    owner: 'agent6'
  },
  {
    id: 'account.newsletter',
    category: 'account',
    group: 'Contact',
    name: 'Release notes by email',
    description: 'Receive a note when a new version ships.',
    type: 'boolean',
    default: false,
    keywords: ['email', 'newsletter', 'updates', 'marketing'],
    unavailable: { reason: 'There is no mailing list integration in this build; releases are published in the repository and the in-app changelog.' },
    owner: 'agent6'
  }
];

const aboutDescriptors = [
  {
    id: 'about.updates.channel',
    category: 'about',
    group: 'Updates',
    name: 'Update channel',
    description: 'Which release line automatic checks would follow.',
    type: 'enum',
    options: [
      { value: 'stable', label: 'Stable' },
      { value: 'beta', label: 'Beta' }
    ],
    default: 'stable',
    keywords: ['update', 'channel', 'beta', 'stable', 'release'],
    unavailable: { reason: 'This build has no auto-updater configured (electron-builder publishes a CI artefact only), so a channel selection would change nothing. Releases are checked by hand against the repository.' },
    owner: 'agent6'
  },
  {
    id: 'about.updates.checkOnLaunch',
    category: 'about',
    group: 'Updates',
    name: 'Check for updates at launch',
    description: 'Look for a newer release when Flipbook starts.',
    type: 'boolean',
    default: false,
    keywords: ['update', 'launch', 'check', 'version'],
    unavailable: { reason: 'No update feed is configured in this build; the About page reports the version and links to the repository instead.' },
    owner: 'agent6'
  },
  {
    id: 'about.telemetry.crashReports',
    category: 'about',
    group: 'Diagnostics',
    name: 'Send crash reports',
    description: 'Upload a crash dump automatically when something goes wrong.',
    type: 'boolean',
    default: false,
    keywords: ['crash', 'report', 'telemetry', 'upload'],
    unavailable: { reason: 'Flipbook has no crash-report endpoint. Crashes stay in the local log, which you can export from Performance & Diagnostics.' },
    owner: 'agent6'
  },
  {
    id: 'about.changelog.window',
    category: 'about',
    group: 'Updates',
    name: 'Changelog detail',
    description: 'How much of each release note the About page shows.',
    type: 'enum',
    options: [
      { value: 'summary', label: 'Headlines' },
      { value: 'full', label: 'Full notes' }
    ],
    default: 'summary',
    keywords: ['changelog', 'release notes', 'version history'],
    apply: 'apply-about',
    owner: 'agent6'
  }
];

module.exports = { accessibilityDescriptors, accountDescriptors, aboutDescriptors };
