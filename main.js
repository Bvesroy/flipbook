const { app, BrowserWindow, Menu, shell, protocol, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { registerIpc } = require('./main/ipc');
const { createCloudService } = require('./main/cloud');
const { registerCloudIpc } = require('./main/cloud/ipc');
const { createMcpService, registerMcpIpc } = require('./main/mcp');
const { registerThumbnailScheme, attachThumbnailProtocol } = require('./main/thumb/protocol');
const { registerPaperScheme, attachPaperProtocol } = require('./main/paper/protocol');
const { createMetrics } = require('./main/perf');
const { startCorsoeServer, stopCorsoeServer } = require('./main/corsoe/server');

// One metrics registry for the process, created before anything else starts so
// the startup marks below are real measurements rather than reconstructions.
const metrics = createMetrics();
metrics.mark('startup:process');

// Thumbnails are served over a private scheme so a cached preview is a stable
// URL: the renderer re-mounts the same URL when it switches grid to list and
// Chromium answers from its decoded-image cache instead of re-reading a file.
// This must happen before the app is ready.
registerThumbnailScheme({ protocol });
// Paper textures are content-addressed files served over their own scheme for
// the same reason, plus one more: a texture URL then never carries a filesystem
// path, so the renderer cannot name a file the library does not own.
registerPaperScheme({ protocol });

const isMac = process.platform === 'darwin';
let mainWindow = null;
let journalWindow = null;
let journalWindowReady = false;
let pendingCreateJournal = false;
let corsoeWindow = null;
let corsoeWindowReady = false;

function focusWindow(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateSchedulerPause() {
  const scheduler = app.__flipbookScheduler;
  if (!scheduler || typeof scheduler.setPaused !== 'function') return;
  const hasVisibleWindow = BrowserWindow.getAllWindows().some((win) =>
    !win.isDestroyed() && win.isVisible() && !win.isMinimized()
  );
  scheduler.setPaused(!hasVisibleWindow);
}

function trackWindowVisibility(win) {
  for (const event of ['show', 'hide', 'minimize', 'restore', 'closed']) {
    win.on(event, updateSchedulerPause);
  }
}

// A test harness can point the whole application at a throwaway library, which
// is how `tools/thumbnail-check.js` verifies real rendering without touching the
// reader's own data. Anything else uses Electron's default location.
if (process.env.FLIPBOOK_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.FLIPBOOK_USER_DATA));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 880,
    minHeight: 560,
    icon: path.join(__dirname, 'renderer', 'logo.png'),
    // Hidden title bar with the window's traffic lights inset over our own
    // sidebar — the standard macOS look for a source-list app.
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    // Matches the sidebar material so there is no flash of a wrong colour
    // before the renderer paints.
    backgroundColor: isMac ? '#00000000' : '#1c1c1e',
    vibrancy: isMac ? 'sidebar' : undefined,
    visualEffectState: isMac ? 'followWindow' : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  });
  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  trackWindowVisibility(win);

  // Avoid the white flash: only show once the first paint is ready.
  win.once('ready-to-show', () => {
    metrics.mark('startup:window-ready');
    metrics.measure('startup:process', 'startup:window-ready', 'startup:to-window');
    win.show();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Tell the renderer so the reader can refit its pages and hide its chrome.
  const pushFullScreen = () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen', win.isFullScreen());
  };
  win.on('enter-full-screen', pushFullScreen);
  win.on('leave-full-screen', pushFullScreen);

  // External links open in the browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

function openMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusWindow(mainWindow);
    return mainWindow;
  }
  return createWindow();
}

const JOURNAL_MIN_WIDTH = 760;
const JOURNAL_MIN_HEIGHT = 560;
const JOURNAL_DEFAULT_WIDTH = 1100;
const JOURNAL_DEFAULT_HEIGHT = 780;

function getJournalWindowStatePath() {
  return path.join(app.getPath('userData'), 'journal-window-state.json');
}

function loadJournalWindowBounds() {
  try {
    const raw = fs.readFileSync(getJournalWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const width = Number.isFinite(parsed.width)
      ? Math.max(JOURNAL_MIN_WIDTH, Math.round(parsed.width))
      : JOURNAL_DEFAULT_WIDTH;
    const height = Number.isFinite(parsed.height)
      ? Math.max(JOURNAL_MIN_HEIGHT, Math.round(parsed.height))
      : JOURNAL_DEFAULT_HEIGHT;
    const bounds = { width, height };
    if (Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      bounds.x = Math.round(parsed.x);
      bounds.y = Math.round(parsed.y);
    }
    return bounds;
  } catch (_) {
    return null;
  }
}

function saveJournalWindowBounds(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const rawBounds = (win.isMinimized() || win.isMaximized() || win.isFullScreen())
      ? win.getNormalBounds()
      : win.getBounds();
    if (
      !rawBounds ||
      !Number.isFinite(rawBounds.x) ||
      !Number.isFinite(rawBounds.y) ||
      !Number.isFinite(rawBounds.width) ||
      !Number.isFinite(rawBounds.height)
    ) {
      return;
    }
    const payload = {
      x: Math.round(rawBounds.x),
      y: Math.round(rawBounds.y),
      width: Math.max(JOURNAL_MIN_WIDTH, Math.round(rawBounds.width)),
      height: Math.max(JOURNAL_MIN_HEIGHT, Math.round(rawBounds.height))
    };
    fs.writeFileSync(getJournalWindowStatePath(), JSON.stringify(payload), 'utf8');
  } catch (_) {}
}

function openJournalWindow({ create = false } = {}) {
  if (create) pendingCreateJournal = true;
  if (journalWindow && !journalWindow.isDestroyed()) {
    if (journalWindowReady) {
      focusWindow(journalWindow);
      if (pendingCreateJournal) {
        pendingCreateJournal = false;
        journalWindow.webContents.send('menu:newJournal');
      }
    }
    return journalWindow;
  }

  journalWindowReady = false;
  const savedBounds = loadJournalWindowBounds();
  const win = new BrowserWindow({
    width: savedBounds ? savedBounds.width : JOURNAL_DEFAULT_WIDTH,
    height: savedBounds ? savedBounds.height : JOURNAL_DEFAULT_HEIGHT,
    ...(savedBounds && savedBounds.x !== undefined && savedBounds.y !== undefined
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: JOURNAL_MIN_WIDTH,
    minHeight: JOURNAL_MIN_HEIGHT,
    title: 'Journal — Flipbook',
    icon: path.join(__dirname, 'renderer', 'logo.png'),
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: isMac ? '#00000000' : '#1c1c1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  });
  journalWindow = win;
  trackWindowVisibility(win);

  let saveBoundsTimer = null;
  const scheduleSaveBounds = () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(() => {
      saveBoundsTimer = null;
      saveJournalWindowBounds(win);
    }, 250);
  };
  win.on('resize', scheduleSaveBounds);
  win.on('move', scheduleSaveBounds);
  win.on('close', () => {
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    saveJournalWindowBounds(win);
  });

  win.once('ready-to-show', () => {
    if (journalWindow !== win || win.isDestroyed()) return;
    journalWindowReady = true;
    focusWindow(win);
    if (pendingCreateJournal) {
      pendingCreateJournal = false;
      win.webContents.send('menu:newJournal');
    }
  });
  win.on('closed', () => {
    if (journalWindow === win) {
      journalWindow = null;
      journalWindowReady = false;
      pendingCreateJournal = false;
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { window: 'journal' } });

  const pushFullScreen = () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen', win.isFullScreen());
  };
  win.on('enter-full-screen', pushFullScreen);
  win.on('leave-full-screen', pushFullScreen);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

async function openCorsoeWindow({ courseId = null, lessonId = null } = {}) {
  if (corsoeWindow && !corsoeWindow.isDestroyed()) {
    if (corsoeWindowReady) {
      focusWindow(corsoeWindow);
      if (courseId) {
        corsoeWindow.webContents.send('corsoe:open-course', { courseId, lessonId });
      }
    }
    return corsoeWindow;
  }

  const serverUrl = await startCorsoeServer();
  if (corsoeWindow && !corsoeWindow.isDestroyed()) {
    if (corsoeWindowReady) {
      focusWindow(corsoeWindow);
    }
    return corsoeWindow;
  }

  corsoeWindowReady = false;
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Corsoe — Athenaeum Course Library',
    icon: path.join(__dirname, 'renderer', 'logo.png'),
    backgroundColor: '#1c1c1e',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  });
  corsoeWindow = win;
  trackWindowVisibility(win);

  win.once('ready-to-show', () => {
    if (corsoeWindow !== win || win.isDestroyed()) return;
    corsoeWindowReady = true;
    focusWindow(win);
  });
  win.on('closed', () => {
    if (corsoeWindow === win) {
      corsoeWindow = null;
      corsoeWindowReady = false;
    }
  });

  win.loadURL(serverUrl);

  const pushFullScreen = () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen', win.isFullScreen());
  };
  win.on('enter-full-screen', pushFullScreen);
  win.on('leave-full-screen', pushFullScreen);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

// The open tabs, as the renderer last reported them. The Window menu is built
// from this, the way a document-based Mac app lists its open windows.
let syncedTabs = [];

function buildMenu() {
  const send = (channel, payload) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) win.webContents.send(channel, payload);
  };

  const tabItems = syncedTabs.length
    ? [
        ...syncedTabs.slice(0, 20).map((tab, index) => ({
          label: tab.label || 'Untitled',
          type: 'checkbox',
          checked: Boolean(tab.active),
          accelerator: index < 9 ? `CmdOrCtrl+${index + 1}` : undefined,
          click: () => send('menu:selectTab', tab.id)
        }))
      ]
    : [{ label: 'No Open Tabs', enabled: false }];

  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('menu:settings') },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
          ]
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => send('menu:newTab') },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => send('menu:reopenTab') },
        { type: 'separator' },
        { label: 'Import Books…', accelerator: 'CmdOrCtrl+O', click: () => send('menu:import') },
        { label: 'Import Folder…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('menu:importFolder') },
        { label: 'Add Folder to Browse…', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('menu:addFolder') },
        { type: 'separator' },
        { label: 'New Collection…', accelerator: 'CmdOrCtrl+N', click: () => send('menu:newCollection') },
        { label: 'Open Journal Window', click: () => openJournalWindow() },
        { label: 'New Journal…', click: () => openJournalWindow({ create: true }) },
        { label: 'Open Corsoe Window', click: () => openCorsoeWindow() },
        { type: 'separator' },
        { label: 'Export Annotated PDF…', accelerator: 'CmdOrCtrl+Shift+A', click: () => send('menu:exportAnnotatedPdf') },
        { label: 'Export / Backup Library…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('menu:exportBackup') },
        { label: 'Import / Restore Library…', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('menu:importRestore') },
        { type: 'separator' },
        { label: 'Save Workspace', accelerator: 'Alt+CmdOrCtrl+S', click: () => send('menu:saveWorkspace') },
        { label: 'Restore Last Session', click: () => send('menu:restoreSession') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('menu:closeTab') },
        { label: 'Close All Tabs', click: () => send('menu:closeAllTabs') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
        { type: 'separator' },
        isMac ? { role: 'quit' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        // Command-1…9 belongs to the tabs, so the library views moved to
        // Control-1…6 — the same split Safari uses.
        { label: 'Home', accelerator: 'Control+1', click: () => send('menu:view', 'home') },
        { label: 'All Books', accelerator: 'Control+2', click: () => send('menu:view', 'all') },
        { label: 'Currently Reading', accelerator: 'Control+3', click: () => send('menu:view', 'reading') },
        { label: 'Favorites', accelerator: 'Control+4', click: () => send('menu:view', 'favorites') },
        { label: 'Documents', accelerator: 'Control+5', click: () => send('menu:view', 'documents') },
        { label: 'Archives', accelerator: 'Control+6', click: () => send('menu:view', 'archives') },
        { type: 'separator' },
        { label: 'Cover Grid', accelerator: 'CmdOrCtrl+Alt+1', click: () => send('menu:layout', 'grid') },
        { label: 'Compact Grid', accelerator: 'CmdOrCtrl+Alt+2', click: () => send('menu:layout', 'compact') },
        { label: 'List', accelerator: 'CmdOrCtrl+Alt+3', click: () => send('menu:layout', 'list') },
        { label: 'Detailed List', accelerator: 'CmdOrCtrl+Alt+4', click: () => send('menu:layout', 'detail') },
        { type: 'separator' },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+Ctrl+S', click: () => send('menu:toggleSidebar') },
        { label: 'Toggle Inspector', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('menu:toggleInspector') },
        { type: 'separator' },
        { label: 'Search Library', accelerator: 'CmdOrCtrl+F', click: () => send('menu:search') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Book',
      submenu: [
        { label: 'Open', accelerator: 'CmdOrCtrl+Return', click: () => send('menu:openSelected') },
        { label: 'Toggle Favorite', accelerator: 'CmdOrCtrl+D', click: () => send('menu:toggleFavorite') },
        { type: 'separator' },
        { label: 'Next Page', accelerator: 'CmdOrCtrl+Right', click: () => send('menu:nextPage') },
        { label: 'Previous Page', accelerator: 'CmdOrCtrl+Left', click: () => send('menu:prevPage') },
        { label: 'Add Bookmark', accelerator: 'CmdOrCtrl+Shift+B', click: () => send('menu:addBookmark') },
        { type: 'separator' },
        // No accelerator here: the panel owns the shortcut so the reader can
        // change it in Settings, and a menu accelerator would steal the key
        // before the renderer saw it.
        { label: 'Ask Flipbook AI', click: () => send('menu:aiAssist') },
        { type: 'separator' },
        { label: 'Edit Pages…', accelerator: 'CmdOrCtrl+E', click: () => send('menu:editPages') },
        { label: 'Download for Offline…', click: () => send('menu:downloadOffline') },
        { label: 'Remove Offline Copy', click: () => send('menu:removeOffline') },
        { type: 'separator' },
        { label: 'Remove from Flipbook', accelerator: 'CmdOrCtrl+Backspace', click: () => send('menu:removeSelected') },
        { label: 'Delete…', accelerator: 'CmdOrCtrl+Alt+Backspace', click: () => send('menu:deleteSelected') }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { label: 'Flipbook Library', accelerator: 'CmdOrCtrl+Shift+L', click: () => openMainWindow() },
        { label: 'Journal', accelerator: 'CmdOrCtrl+Shift+J', click: () => openJournalWindow() },
        { label: 'Corsoe', accelerator: 'CmdOrCtrl+Shift+C', click: () => openCorsoeWindow() },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show Next Tab', accelerator: 'Control+Tab', click: () => send('menu:nextTab') },
        { label: 'Show Previous Tab', accelerator: 'Control+Shift+Tab', click: () => send('menu:prevTab') },
        // Command-Option arrows are the tab pair the prompt asked for; the
        // renderer also handles them so they work with the menu closed.
        { label: 'Next Tab', accelerator: 'CmdOrCtrl+Alt+Right', click: () => send('menu:nextTab') },
        { label: 'Previous Tab', accelerator: 'CmdOrCtrl+Alt+Left', click: () => send('menu:prevTab') },
        { label: 'Split View', accelerator: 'CmdOrCtrl+\\', click: () => send('menu:splitView') },
        { type: 'separator' },
        ...tabItems,
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [])
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Cloud Explorer (Feature 03). Created after the library because it shares the
// library's one SQLite connection: a cloud index write and a books write must be
// able to share a transaction, and a second connection would make WAL the
// arbiter of which one won.
let cloudService = null;

// The MCP surface: what a coding agent connects to. It is created after the IPC
// layer because it borrows that layer's service instances, and it starts before
// the first window so an agent can attach the moment the app is up.
let mcpService = null;

app.whenReady().then(() => {
  metrics.mark('startup:ready');
  const services = registerIpc({ metrics });
  const { thumbnailEngine, scheduler, store, paper } = services;
  metrics.mark('startup:ipc-registered');
  metrics.measure('startup:process', 'startup:ipc-registered', 'startup:to-ipc');
  app.__flipbookScheduler = scheduler;
  attachThumbnailProtocol(thumbnailEngine, { protocol });
  attachPaperProtocol(paper, { protocol });

  const broadcast = (channel, payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };
  try {
    cloudService = createCloudService({
      store,
      userData: app.getPath('userData'),
      openExternal: (url) => shell.openExternal(url),
      emit: (type, payload) => broadcast('cloud:event', { type, payload }),
      log: (message) => console.log(message)
    });
    registerCloudIpc({
      ipcMain,
      service: cloudService,
      broadcast,
      log: (message) => console.log(message)
    });
    cloudService.start();
  } catch (err) {
    // A cloud subsystem that cannot start must not take the library with it.
    console.error('cloud: failed to start:', err && err.message);
    cloudService = null;
  }

  // Agent access. The same services the window uses, wrapped in a permission
  // policy that is read-only until someone with the window open changes it.
  // A failure here must not stop the app from opening: the reader is the app,
  // the MCP surface is an amenity.
  try {
    mcpService = createMcpService({
      services: { ...services, cloud: cloudService, mcpServerVersion: '1.0.0' },
      userData: app.getPath('userData'),
      log: (message) => console.log(message)
    });
    registerMcpIpc({ ipcMain, service: mcpService, log: (message) => console.log(message) });
    mcpService.start().then(
      (status) => console.log(`[mcp] ready on ${status.url || 'no transport'} (${status.tools} tools, ${status.permissions.mode})`),
      (err) => console.error('[mcp] failed to start:', err && err.message)
    );
  } catch (err) {
    console.error('[mcp] failed to initialise:', err && err.message);
    mcpService = null;
  }

  // The tab strip tells the menu what is open; the menu is then rebuilt so
  // Command-1…9 and the window list describe the real tabs.
  ipcMain.on('tabs:sync', (event, list) => {
    try {
      const winParam = new URL(event.sender.getURL()).searchParams.get('window');
      if (winParam === 'journal' || winParam === 'corsoe') return;
    } catch (_) {}
    syncedTabs = Array.isArray(list) ? list : [];
    buildMenu();
  });

  ipcMain.on('journal:open-window', (_event, options) => {
    openJournalWindow({ create: Boolean(options && options.create) });
  });
  ipcMain.on('corsoe:open-window', (_event, options) => {
    openCorsoeWindow({
      courseId: options && options.courseId ? String(options.courseId) : null,
      lessonId: options && options.lessonId != null ? Number(options.lessonId) : null
    });
  });
  ipcMain.on('window:open-main', () => openMainWindow());

  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else focusWindow(mainWindow);
  });
});

app.on('before-quit', () => {
  // Research Lab sessions are already persisted in SQLite; only its in-memory
  // controllers need to be released on the way out.
  try {
    const getLab = require('./main/ipc').getActiveResearchLab;
    const lab = typeof getLab === 'function' ? getLab() : null;
    if (lab && typeof lab.dispose === 'function') lab.dispose();
  } catch (_) {}
  if (mcpService) {
    try {
      mcpService.stop();
    } catch (_) {}
  }
  if (cloudService) {
    try {
      cloudService.stop();
    } catch (_) {}
  }
});

app.on('will-quit', () => {
  stopCorsoeServer().catch(() => {});
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
