// Launch the real app entry point (main.js) headlessly and report renderer errors.
const { app, BrowserWindow } = require('electron');
app.setName('flipbook');
app.setPath('userData', require('path').join(app.getPath('appData'), 'flipbook'));

const errors = [];
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  win.webContents.on('did-fail-load', (_ev, code, desc) => errors.push('load failed: ' + desc));
  win.show = () => {}; // keep it off-screen
});

process.chdir('/Users/bves/Developer/Projects/flipbook');
require(require('path').join(__dirname,'..','main.js'));

setTimeout(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) { console.log('NO WINDOW'); app.exit(1); return; }
  const state = await win.webContents.executeJavaScript(`
    JSON.stringify({
      hasStore: !!window.Store,
      hasLibrary: !!window.Library,
      hasReader: !!window.Reader,
      hasInspector: !!window.Inspector,
      hasSettings: !!window.Settings,
      hasIcons: !!window.Icons,
      books: window.Store ? window.Store.state.books.length : -1,
      home: window.Store && window.Store.state.home ? window.Store.state.home.totals : null,
      title: document.title,
      navItems: document.querySelectorAll('[data-view]').length
    })
  `);
  console.log('STATE', state);
  console.log('ERRORS', errors.length ? errors : 'none');
  app.exit(0);
}, 6000);
