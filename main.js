const { app, BrowserWindow, Menu, shell, protocol, ipcMain } = require('electron');
const path = require('path');
const { registerIpc } = require('./main/ipc');
const { createCloudService } = require('./main/cloud');
const { registerCloudIpc } = require('./main/cloud/ipc');
const { registerThumbnailScheme, attachThumbnailProtocol } = require('./main/thumb/protocol');
const { registerPaperScheme, attachPaperProtocol } = require('./main/paper/protocol');
const { createMetrics } = require('./main/perf');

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

  // Avoid the white flash: only show once the first paint is ready.
  win.once('ready-to-show', () => {
    metrics.mark('startup:window-ready');
    metrics.measure('startup:process', 'startup:window-ready', 'startup:to-window');
    win.show();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Background work is for a window the user can see. A hidden or minimised
  // window stops admitting P2/P3 work, so a library left open in the
  // background does not keep a core busy rendering thumbnails.
  const pauseBackground = (paused) => () => {
    const scheduler = app.__flipbookScheduler;
    if (scheduler && typeof scheduler.setPaused === 'function') scheduler.setPaused(paused);
  };
  win.on('hide', pauseBackground(true));
  win.on('show', pauseBackground(false));
  win.on('minimize', pauseBackground(true));
  win.on('restore', pauseBackground(false));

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
        { label: 'New Journal…', accelerator: 'CmdOrCtrl+Shift+J', click: () => send('menu:newJournal') },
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

app.whenReady().then(() => {
  metrics.mark('startup:ready');
  const { thumbnailEngine, scheduler, store, paper } = registerIpc({ metrics });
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

  // The tab strip tells the menu what is open; the menu is then rebuilt so
  // Command-1…9 and the window list describe the real tabs.
  ipcMain.on('tabs:sync', (_event, list) => {
    syncedTabs = Array.isArray(list) ? list : [];
    buildMenu();
  });

  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (cloudService) {
    try {
      cloudService.stop();
    } catch (_) {}
  }
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
