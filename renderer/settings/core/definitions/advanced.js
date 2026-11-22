/* ============================================================================
   Settings definitions — library, integrations and interaction.

   Categories 8–16. Where a feature is owned by a service that keeps its own
   store (AI, Discovery, PDF Finder, Z-Library, backup), the category mounts the
   existing panel instead of copying its controls here. Those panels are real;
   nothing in this file invents a switch for a feature the build does not have.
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
      id: 'ai', title: 'Flipbook AI', icon: 'sparkles',
      description: 'Models, providers, keys and the retrieval settings the assistant uses.',
      keywords: ['ai', 'assistant', 'model', 'provider', 'openai', 'ollama', 'key', 'embedding'],
      panels: ['ai']
    },
    {
      id: 'discovery', title: 'Discovery & Research', icon: 'compass',
      description: 'Open-access search, the PDF Finder and Z-Library. Every source is opt-in.',
      keywords: ['research', 'discovery', 'papers', 'arxiv', 'finder', 'z-library', 'open access', 'unpaywall'],
      panels: ['discovery', 'finder', 'zlib']
    },
    {
      id: 'library', title: 'Library', icon: 'books',
      description: 'How the shelves look, how books are sorted and how imports are organised.',
      keywords: ['library', 'shelf', 'cover', 'sort', 'collection', 'import', 'organise', 'organize'],
      panels: ['library-actions']
    },
    {
      id: 'storage', title: 'Storage & Cache', icon: 'archive',
      description: 'What is on disk, what can be cleared, and where the library lives.',
      keywords: ['storage', 'disk', 'cache', 'space', 'thumbnails', 'clear', 'size'],
      panels: ['storage']
    },
    {
      id: 'cloud', title: 'Cloud & Sync', icon: 'cloud',
      description: 'Cloud documents Flipbook can stream, and the sync this build does not have.',
      keywords: ['cloud', 'sync', 'icloud', 'dropbox', 'drive', 'offline', 'stream'],
      panels: ['cloud']
    },
    {
      id: 'transfer', title: 'Import & Export', icon: 'download',
      description: 'Portable settings, profiles and full-library backups.',
      keywords: ['export', 'import', 'backup', 'restore', 'portable', 'json', 'migrate'],
      panels: ['transfer']
    },
    {
      id: 'shortcuts', title: 'Keyboard Shortcuts', icon: 'keyboard',
      description: 'Every application shortcut, with custom assignments and conflict checks.',
      keywords: ['keyboard', 'shortcut', 'hotkey', 'key', 'command', 'binding'],
    },
    {
      id: 'gestures', title: 'Gestures', icon: 'hand',
      description: 'Trackpad, swipe and pinch behaviour collected in one place.',
      keywords: ['gesture', 'trackpad', 'swipe', 'pinch', 'scroll', 'touch'],
    },
    {
      id: 'notifications', title: 'Notifications', icon: 'bell',
      description: 'How Flipbook tells you something finished, failed or needs attention.',
      keywords: ['notification', 'toast', 'alert', 'sound', 'badge'],
    }
  ];

  const settings = [
    // ------------------------------------------------------------------ library
    {
      id: 'library.coverSize', category: 'library', group: 'Shelves', order: 10,
      title: 'Cover size', description: 'How large book covers are in the grid. Compact and list layouts ignore this.',
      keywords: ['cover', 'size', 'thumbnail', 'grid', 'shelf'], type: 'enum', default: 'medium',
      options: [
        { value: 'small', label: 'Small' },
        { value: 'medium', label: 'Medium' },
        { value: 'large', label: 'Large' }
      ],
      control: 'segmented', integration: 'app'
    },
    {
      id: 'library.showTitles', category: 'library', group: 'Shelves', order: 20,
      title: 'Show titles under covers', description: 'Hide the title and author to fit more covers on screen. Hovering a cover still reveals them.',
      keywords: ['title', 'author', 'caption', 'label'], type: 'boolean', default: true,
      control: 'switch', integration: 'app'
    },
    {
      id: 'library.showProgress', category: 'library', group: 'Shelves', order: 30,
      title: 'Show reading progress', description: 'Display the progress line on covers of books you have started.',
      keywords: ['progress', 'percent', 'reading', 'bar'], type: 'boolean', default: true,
      control: 'switch', integration: 'app'
    },
    {
      id: 'library.hoverPreview', category: 'library', group: 'Shelves', order: 40,
      title: 'Lift covers on hover', description: 'The small lift and shadow when the pointer rests on a book. Turn off for a still shelf.',
      keywords: ['hover', 'animation', 'preview', 'lift'], type: 'boolean', default: true,
      control: 'switch', integration: 'theme'
    },

    // ------------------------------------------------------------------ storage
    {
      id: 'storage.keepThumbnails', category: 'storage', group: 'Thumbnails', order: 10,
      title: 'Keep thumbnail cache', description: 'Covers and page thumbnails are cached so the library opens instantly. Clearing them is safe; they are rebuilt when needed.',
      keywords: ['thumbnail', 'cache', 'covers', 'clear'], type: 'boolean', default: true,
      control: 'switch', integration: 'system'
    },
    {
      id: 'storage.remoteCacheLimit', category: 'storage', group: 'Cloud cache', order: 20,
      title: 'Cloud read cache', description: 'A disposable byte-range cache for streamed PDFs. It makes a second open cheap and can be cleared at any time. Offline copies are separate and are never touched.',
      keywords: ['cache', 'cloud', 'stream', 'limit', 'disk'], type: 'enum', default: '2gb',
      options: [
        { value: 'off', label: 'Off' },
        { value: '512mb', label: '512 MB' },
        { value: '2gb', label: '2 GB' },
        { value: 'unlimited', label: 'Unlimited' }
      ],
      control: 'select', integration: 'system'
    },

    // -------------------------------------------------------------------- cloud
    {
      id: 'cloud.sync', category: 'cloud', group: 'Sync', order: 10,
      title: 'Library sync', description: 'Flipbook has no account service and no sync backend. Libraries move between Macs through Import & Export instead.',
      keywords: ['sync', 'account', 'cloud', 'server'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'No sync service exists in this build. Nothing is uploaded, and there is no account to sign in to. Use a library backup to move between Macs.'
    },
    {
      id: 'cloud.streamRemote', category: 'cloud', group: 'Cloud documents', order: 20,
      title: 'Stream cloud documents', description: 'Read a PDF from a share link in place, fetching only the byte ranges a page needs. The file is never added to the library folder.',
      keywords: ['stream', 'remote', 'cloud', 'link', 'range'], type: 'boolean', default: true,
      control: 'switch', integration: 'system'
    },
    {
      id: 'cloud.prefetch', category: 'cloud', group: 'Cloud documents', order: 30,
      title: 'Prefetch ahead', description: 'Fetch the next few pages while you read so a page turn does not wait on the network. Uses more bandwidth.',
      keywords: ['prefetch', 'buffer', 'ahead', 'network'], type: 'boolean', default: true,
      control: 'switch', integration: 'system'
    },

    // ----------------------------------------------------------------- transfer
    {
      id: 'transfer.includeSettings', category: 'transfer', group: 'Settings export', order: 10,
      title: 'Include settings', description: 'Write every non-secret setting into an exported settings file.',
      keywords: ['export', 'settings', 'include'], type: 'boolean', default: true,
      control: 'switch', integration: 'transfer'
    },
    {
      id: 'transfer.includeProfiles', category: 'transfer', group: 'Settings export', order: 20,
      title: 'Include profiles', description: 'Include custom profiles in an exported settings file. Built-in profiles are always recreated on import.',
      keywords: ['export', 'profiles', 'include'], type: 'boolean', default: true,
      control: 'switch', integration: 'transfer'
    },
    {
      id: 'transfer.includeHistory', category: 'transfer', group: 'Settings export', order: 30,
      title: 'Include settings history', description: 'Include the change log. It records values only; API keys and tokens are never part of it.',
      keywords: ['export', 'history', 'log', 'include'], type: 'boolean', default: false,
      control: 'switch', integration: 'transfer'
    },
    {
      id: 'transfer.secrets', category: 'transfer', group: 'Secrets', order: 40,
      title: 'API keys and tokens', description: 'Secrets live in the macOS Keychain and the library database. They are excluded from every export, always.',
      keywords: ['secret', 'key', 'token', 'password', 'export'], type: 'enum', default: 'excluded',
      options: [{ value: 'excluded', label: 'Always excluded' }], control: 'select', readOnly: true,
      unavailable: 'Exporting a credential would put it in a plain file. Flipbook never does that; re-enter keys on the new Mac.'
    },

    // ---------------------------------------------------------------- shortcuts
    {
      id: 'shortcuts.bindings', category: 'shortcuts', group: 'Assignments', order: 10,
      title: 'Application shortcuts', description: 'Click a shortcut to record a new key combination. Menu items update immediately; reader-only keys are remapped in the window.',
      keywords: ['shortcut', 'keyboard', 'binding', 'custom', 'key'], type: 'object', default: {},
      control: 'shortcuts', integration: 'shortcuts'
    },
    {
      id: 'shortcuts.conflictPolicy', category: 'shortcuts', group: 'Assignments', order: 20,
      title: 'When a combination is taken', description: 'A combination can belong to one action only. “Ask” lets you replace the existing assignment; “Reject” keeps the old one.',
      keywords: ['conflict', 'duplicate', 'shortcut'], type: 'enum', default: 'ask',
      options: [
        { value: 'ask', label: 'Ask to replace' },
        { value: 'reject', label: 'Reject' }
      ],
      control: 'segmented', integration: 'shortcuts'
    },

    // ----------------------------------------------------------------- gestures
    {
      id: 'gestures.haptics', category: 'gestures', group: 'Feedback', order: 10,
      title: 'Trackpad haptics', description: 'Electron does not expose the trackpad’s haptic engine to a web page, so Flipbook cannot tap back when a page turns.',
      keywords: ['haptic', 'feedback', 'trackpad', 'force'], type: 'enum', default: 'unavailable',
      options: [{ value: 'unavailable', label: 'Not available' }], control: 'select', readOnly: true,
      unavailable: 'The renderer has no API for trackpad haptics. Adding a switch here would promise feedback the app cannot deliver.'
    },
    {
      id: 'gestures.swipeDirection', category: 'gestures', group: 'Swipe', order: 20,
      title: 'Swipe direction', description: 'Which way a horizontal swipe turns the page. “Natural” follows the page, like a physical book.',
      keywords: ['swipe', 'direction', 'natural', 'invert'], type: 'enum', default: 'natural',
      options: [
        { value: 'natural', label: 'Natural' },
        { value: 'inverted', label: 'Inverted' }
      ],
      control: 'segmented', integration: 'reader'
    },

    // ------------------------------------------------------------ notifications
    {
      id: 'notifications.position', category: 'notifications', group: 'Appearance', order: 10,
      title: 'Show messages', description: 'Where short status messages appear.',
      keywords: ['toast', 'position', 'place', 'message'], type: 'enum', default: 'bottom',
      options: [
        { value: 'bottom', label: 'Bottom' },
        { value: 'top', label: 'Top' }
      ],
      control: 'segmented', integration: 'notifications'
    },
    {
      id: 'notifications.duration', category: 'notifications', group: 'Appearance', order: 20,
      title: 'Message duration', description: 'How long a message stays on screen. Errors stay until dismissed when this is above four seconds.',
      keywords: ['duration', 'timeout', 'toast', 'seconds'], type: 'number', default: 3.2,
      min: 1.5, max: 8, step: 0.5, unit: 's', control: 'slider', integration: 'notifications'
    },
    {
      id: 'notifications.sound', category: 'notifications', group: 'Sound', order: 30,
      title: 'Play a sound', description: 'A quiet system-style tone when a background task finishes or fails.',
      keywords: ['sound', 'audio', 'tone', 'alert'], type: 'boolean', default: false,
      control: 'switch', integration: 'notifications'
    },
    {
      id: 'notifications.discoveryBadges', category: 'notifications', group: 'Badges', order: 40,
      title: 'Research badges', description: 'Show the unread count beside Research when Discovery has new announcements.',
      keywords: ['badge', 'count', 'research', 'discovery', 'unread'], type: 'boolean', default: true,
      control: 'switch', integration: 'notifications'
    }
  ];

  /* Shortcut catalogue. `menu` is the id the main process uses to rebuild its
     accelerator; `default` is the renderer combination. An action with both
     keeps them in step when the reader assigns a new combination. */
  const shortcuts = [
    { id: 'app.settings', label: 'Open Settings', group: 'Application', default: 'Cmd+,', menu: 'settings', scope: 'app' },
    { id: 'file.newTab', label: 'New Tab', group: 'File', default: 'Cmd+T', menu: 'newTab', scope: 'app' },
    { id: 'file.reopenTab', label: 'Reopen Closed Tab', group: 'File', default: 'Cmd+Shift+T', menu: 'reopenTab', scope: 'app' },
    { id: 'file.importBooks', label: 'Import Books', group: 'File', default: 'Cmd+O', menu: 'import', scope: 'app' },
    { id: 'file.importFolder', label: 'Import Folder', group: 'File', default: 'Cmd+Shift+O', menu: 'importFolder', scope: 'app' },
    { id: 'file.addFolder', label: 'Add Folder to Browse', group: 'File', default: 'Cmd+Shift+D', menu: 'addFolder', scope: 'app' },
    { id: 'file.newCollection', label: 'New Collection', group: 'File', default: 'Cmd+N', menu: 'newCollection', scope: 'app' },
    { id: 'file.exportBackup', label: 'Export Library Backup', group: 'File', default: 'Cmd+Shift+E', menu: 'exportBackup', scope: 'app' },
    { id: 'file.importRestore', label: 'Restore Library Backup', group: 'File', default: 'Cmd+Shift+R', menu: 'importRestore', scope: 'app' },
    { id: 'file.saveWorkspace', label: 'Save Workspace', group: 'File', default: 'Alt+Cmd+S', menu: 'saveWorkspace', scope: 'app' },
    { id: 'file.closeTab', label: 'Close Tab', group: 'File', default: 'Cmd+W', menu: 'closeTab', scope: 'app' },
    { id: 'file.closeWindow', label: 'Close Window', group: 'File', default: 'Cmd+Shift+W', menu: 'closeWindow', scope: 'app' },
    { id: 'view.home', label: 'Home', group: 'View', default: 'Ctrl+1', menu: 'view:home', scope: 'app' },
    { id: 'view.all', label: 'All Books', group: 'View', default: 'Ctrl+2', menu: 'view:all', scope: 'app' },
    { id: 'view.reading', label: 'Currently Reading', group: 'View', default: 'Ctrl+3', menu: 'view:reading', scope: 'app' },
    { id: 'view.favorites', label: 'Favorites', group: 'View', default: 'Ctrl+4', menu: 'view:favorites', scope: 'app' },
    { id: 'view.documents', label: 'Documents', group: 'View', default: 'Ctrl+5', menu: 'view:documents', scope: 'app' },
    { id: 'view.archives', label: 'Archives', group: 'View', default: 'Ctrl+6', menu: 'view:archives', scope: 'app' },
    { id: 'view.layoutGrid', label: 'Cover Grid', group: 'View', default: 'Cmd+Alt+1', menu: 'layout:grid', scope: 'app' },
    { id: 'view.layoutCompact', label: 'Compact Grid', group: 'View', default: 'Cmd+Alt+2', menu: 'layout:compact', scope: 'app' },
    { id: 'view.layoutList', label: 'List', group: 'View', default: 'Cmd+Alt+3', menu: 'layout:list', scope: 'app' },
    { id: 'view.layoutDetail', label: 'Detailed List', group: 'View', default: 'Cmd+Alt+4', menu: 'layout:detail', scope: 'app' },
    { id: 'view.toggleSidebar', label: 'Toggle Sidebar', group: 'View', default: 'Cmd+Ctrl+S', menu: 'toggleSidebar', scope: 'app' },
    { id: 'view.toggleInspector', label: 'Toggle Inspector', group: 'View', default: 'Cmd+Shift+I', menu: 'toggleInspector', scope: 'app' },
    { id: 'view.search', label: 'Search Library', group: 'View', default: 'Cmd+F', menu: 'search', scope: 'library' },
    { id: 'book.open', label: 'Open Selected Book', group: 'Book', default: 'Cmd+Enter', menu: 'openSelected', scope: 'library' },
    { id: 'book.toggleFavorite', label: 'Toggle Favorite', group: 'Book', default: 'Cmd+D', menu: 'toggleFavorite', scope: 'library' },
    { id: 'book.editPages', label: 'Edit Pages', group: 'Book', default: 'Cmd+E', menu: 'editPages', scope: 'library' },
    { id: 'book.remove', label: 'Remove from Flipbook', group: 'Book', default: 'Cmd+Backspace', menu: 'removeSelected', scope: 'library' },
    { id: 'book.delete', label: 'Delete File', group: 'Book', default: 'Cmd+Alt+Backspace', menu: 'deleteSelected', scope: 'library' },
    { id: 'reader.nextPage', label: 'Next Page', group: 'Reader', default: 'ArrowRight', menu: 'nextPage', menuDefault: 'Cmd+Right', scope: 'reader' },
    { id: 'reader.prevPage', label: 'Previous Page', group: 'Reader', default: 'ArrowLeft', menu: 'prevPage', menuDefault: 'Cmd+Left', scope: 'reader' },
    { id: 'reader.firstPage', label: 'First Page', group: 'Reader', default: 'Home', scope: 'reader' },
    { id: 'reader.lastPage', label: 'Last Page', group: 'Reader', default: 'End', scope: 'reader' },
    { id: 'reader.addBookmark', label: 'Add Bookmark', group: 'Reader', default: 'Cmd+Shift+B', menu: 'addBookmark', scope: 'reader' },
    { id: 'reader.find', label: 'Find in Book', group: 'Reader', default: 'Cmd+F', scope: 'reader' },
    { id: 'reader.fullscreen', label: 'Full Screen Reading', group: 'Reader', default: 'Ctrl+Cmd+F', scope: 'reader' },
    { id: 'reader.back', label: 'Back to Library', group: 'Reader', default: 'Escape', scope: 'reader' },
    { id: 'window.nextTab', label: 'Next Tab', group: 'Window', default: 'Cmd+Alt+Right', menu: 'nextTab', scope: 'app' },
    { id: 'window.prevTab', label: 'Previous Tab', group: 'Window', default: 'Cmd+Alt+Left', menu: 'prevTab', scope: 'app' },
    { id: 'window.splitView', label: 'Split View', group: 'Window', default: 'Cmd+\\', menu: 'splitView', scope: 'app' }
  ];

  /* Panels are the existing, working settings surfaces. `mount` names the
     renderer the shell calls; `focusText` lets a search result scroll to the
     label inside a panel without duplicating the control. */
  const external = [
    {
      id: 'panel.ai', category: 'ai', mount: 'ai', order: 10,
      title: 'Models and providers', description: 'Choose a provider, model and endpoint, test it, and manage keys.',
      keywords: ['ai', 'model', 'provider', 'endpoint', 'key']
    },
    {
      id: 'panel.discovery', category: 'discovery', mount: 'discovery', order: 10,
      title: 'Research Discovery', description: 'Sources, ranking and the local topic profile.',
      keywords: ['discovery', 'sources', 'ranking', 'topics']
    },
    {
      id: 'panel.finder', category: 'discovery', mount: 'finder', order: 20,
      title: 'PDF Finder', description: 'Open-access lookup, download limits and credentials.',
      keywords: ['finder', 'open access', 'unpaywall', 'core', 'download']
    },
    {
      id: 'panel.zlib', category: 'discovery', mount: 'zlib', order: 30,
      title: 'Z-Library', description: 'Account, download directory and the opt-in that puts results into Discovery.',
      keywords: ['z-library', 'zlib', 'account', 'download']
    },
    {
      id: 'panel.library-actions', category: 'library', mount: 'library', order: 50,
      title: 'Import and organisation', description: 'Import books, create collections and run AI organisation.',
      keywords: ['import', 'collection', 'organise', 'organize', 'automation']
    },
    {
      id: 'panel.storage', category: 'storage', mount: 'storage', order: 10,
      title: 'This Mac', description: 'Library size, location and cache controls.',
      keywords: ['storage', 'size', 'location', 'cache']
    },
    {
      id: 'panel.cloud', category: 'cloud', mount: 'cloud', order: 10,
      title: 'Cloud documents', description: 'Streaming, offline copies and what is stored locally.',
      keywords: ['cloud', 'stream', 'offline', 'sync']
    },
    {
      id: 'panel.transfer', category: 'transfer', mount: 'transfer', order: 10,
      title: 'Portable settings', description: 'Export and import settings, profiles and history with validation.',
      keywords: ['export', 'import', 'settings', 'profiles', 'json']
    },
    {
      id: 'panel.backup', category: 'transfer', mount: 'backup', order: 20,
      title: 'Library backup', description: 'A single portable archive of books, covers, metadata and history.',
      keywords: ['backup', 'restore', 'library', 'archive']
    },

    // Searchable anchors inside the existing panels. They navigate to the panel
    // and flash the matching row; they do not duplicate the control.
    { id: 'anchor.ai.provider', category: 'ai', mount: 'ai', focusText: 'Model provider', title: 'AI provider', description: 'Where the assistant runs.', keywords: ['provider', 'local', 'cloud', 'model'] },
    { id: 'anchor.ai.model', category: 'ai', mount: 'ai', focusText: 'Model', title: 'AI model', description: 'The model id and endpoint.', keywords: ['model', 'endpoint', 'url'] },
    { id: 'anchor.ai.key', category: 'ai', mount: 'ai', focusText: 'API key', title: 'AI API key', description: 'Stored in the macOS Keychain.', keywords: ['key', 'secret', 'credential'] },
    { id: 'anchor.ai.index', category: 'ai', mount: 'ai', focusText: 'Index', title: 'Document index', description: 'Build or clear the local search index used for answers.', keywords: ['index', 'embedding', 'clear'] },
    { id: 'anchor.finder.email', category: 'discovery', mount: 'finder', focusText: 'Unpaywall email', title: 'Unpaywall email', description: 'The contact address that unlocks open-access locations.', keywords: ['unpaywall', 'email', 'open access'] },
    { id: 'anchor.finder.proxy', category: 'discovery', mount: 'finder', focusText: 'Institutional proxy URL', title: 'Institutional proxy', description: 'Route subscription requests through your library proxy.', keywords: ['proxy', 'institution', 'ezproxy'] },
    { id: 'anchor.finder.speed', category: 'discovery', mount: 'finder', focusText: 'Books at once', title: 'Finder concurrency', description: 'How many books are resolved at once.', keywords: ['concurrency', 'speed', 'parallel'] },
    { id: 'anchor.discovery.sources', category: 'discovery', mount: 'discovery', focusText: 'Sources', title: 'Discovery sources', description: 'Which research sources are enabled.', keywords: ['sources', 'enable', 'disable'] },
    { id: 'anchor.zlib.account', category: 'discovery', mount: 'zlib', focusText: 'Account', title: 'Z-Library account', description: 'Sign in and manage the download directory.', keywords: ['z-library', 'account', 'sign in'] }
  ];

  return { categories, settings, shortcuts, external };
});
