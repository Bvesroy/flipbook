const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');
const { registerIpc } = require('./main/ipc');

const isMac = process.platform === 'darwin';

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 880,
    minHeight: 560,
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
  win.once('ready-to-show', () => win.show());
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

function buildMenu() {
  const send = (channel, payload) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) win.webContents.send(channel, payload);
  };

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
        { label: 'Import Books…', accelerator: 'CmdOrCtrl+O', click: () => send('menu:import') },
        { label: 'Import Folder…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('menu:importFolder') },
        { label: 'Add Folder to Browse…', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('menu:addFolder') },
        { type: 'separator' },
        { label: 'New Collection…', accelerator: 'CmdOrCtrl+N', click: () => send('menu:newCollection') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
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
        { label: 'Home', accelerator: 'CmdOrCtrl+1', click: () => send('menu:view', 'home') },
        { label: 'All Books', accelerator: 'CmdOrCtrl+2', click: () => send('menu:view', 'all') },
        { label: 'Currently Reading', accelerator: 'CmdOrCtrl+3', click: () => send('menu:view', 'reading') },
        { label: 'Favorites', accelerator: 'CmdOrCtrl+4', click: () => send('menu:view', 'favorites') },
        { label: 'Documents', accelerator: 'CmdOrCtrl+5', click: () => send('menu:view', 'documents') },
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
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [])]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  registerIpc();
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
