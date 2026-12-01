'use strict';

/* ============================================================================
   Journal visual QA harness.

   Opens the real renderer in two windows (journal shelf/workspace and the
   reader), seeds a deterministic set of journals in an isolated profile, and
   captures every major screen at a fixed viewport. Nothing here touches the
   operator's real userData unless SHOT_PROFILE points at it.

   Usage:
     env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       tools/journal-shoot.js
   Env: SHOT_OUT, SHOT_PHASE, SHOT_ONLY, SHOT_W, SHOT_H, SHOT_THEME, SHOT_PROFILE
   ========================================================================== */

const { app, BrowserWindow, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const PHASE = process.env.SHOT_PHASE || 'before';
const OUT = process.env.SHOT_OUT || path.join(ROOT, 'reports', 'phase4', 'screens', PHASE);
const ONLY = (process.env.SHOT_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const WIDTH = Number(process.env.SHOT_W || 1440);
const HEIGHT = Number(process.env.SHOT_H || 900);
const THEME = process.env.SHOT_THEME || 'light';
const KEEP_PROFILE = process.env.SHOT_PROFILE || '';
const PROFILE = KEEP_PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-journal-shots-'));

fs.mkdirSync(OUT, { recursive: true });
app.setName('flipbook');
app.setPath('userData', PROFILE);
app.commandLine.appendSwitch('force-device-scale-factor', '1');

const failures = [];
const captured = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const want = (key) => ONLY.length === 0 || ONLY.some((token) => key.includes(token));

function log(...args) { process.stdout.write(args.join(' ') + '\n'); }

async function makeWindow(query) {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    backgroundColor: '#f2efe8',
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  });
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) log('[renderer]', message);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    failures.push({ screen: 'renderer', error: 'render-process-gone ' + JSON.stringify(details) });
  });
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query });
  await wait(1800);
  return win;
}

async function js(win, code) {
  return win.webContents.executeJavaScript('(async () => {' + code + '})()', true);
}

async function shot(win, name) {
  if (!want(name)) return;
  await wait(320);
  const image = await win.webContents.capturePage();
  const file = path.join(OUT, name + '.png');
  fs.writeFileSync(file, image.toPNG());
  captured.push(name);
  log('shot', name);
}

async function withScreen(name, fn) {
  try { await fn(); } catch (err) { failures.push({ screen: name, error: err.message }); log('FAIL', name, err.message); }
}

// Runs inside the renderer. Must stay self-contained: it is serialised and executed.
async function seedRenderer() {
  const api = window.flipbook.journal;
  const existing = await api.list({});
  for (const item of existing) { if (item && item.id) await api.remove(item.id); }

  async function makeImage(label, colors) {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 900, 600);
    grad.addColorStop(0, colors[0]);
    grad.addColorStop(0.55, colors[1]);
    grad.addColorStop(1, colors[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 900, 600);
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 28; i += 1) {
      ctx.beginPath();
      ctx.arc((i * 137) % 900, (i * 83) % 600, 30 + ((i * 17) % 90), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(20,18,15,0.68)';
    ctx.font = '600 44px -apple-system, Helvetica, sans-serif';
    ctx.fillText(label, 54, 540);
    return canvas.toDataURL('image/png');
  }

  const first = await api.create({
    title: 'Field Notes',
    subtitle: 'Coastal Ecology · Autumn',
    author: 'Mara Venn',
    collection: 'Field Work',
    notebookType: 'standard',
    paper: { type: 'ruled', accent: '#7c6a4f' },
    format: { preset: 'a5' },
    tags: ['ecology', 'field'],
    pageCount: 14,
    pages: [
      {
        background: 'ruled',
        decorations: { header: 'Field Notes', footer: 'Coastal Ecology', pageNumbers: true, showDate: true },
        text: [
          { style: 'title', text: 'The tide-line transect', size: 26 },
          { style: 'body', text: 'Six quadrats between the dune slack and the low-water mark. The sand was still cold from the night; the first crabs moved only when the sun cleared the headland.', size: 13 },
          { style: 'h2', text: 'What the transect showed', size: 17 },
          { style: 'body', text: 'Species richness rises sharply in the mid-shore and then flattens. The pattern held at all three sites, which is more than the pilot season could claim.', size: 13 },
          { style: 'quote', text: '“The shore is a clock that keeps several times at once.”', size: 14 },
          { style: 'list', listKind: 'bullet', text: 'Quadrats 1–3: sand, little cover', size: 12 },
          { style: 'list', listKind: 'bullet', text: 'Quadrats 4–5: mixed weed and rock', size: 12 },
          { style: 'list', listKind: 'bullet', text: 'Quadrat 6: shallow pool, high richness', size: 12 }
        ],
        stickers: [
          { kind: 'washitape', x: 0.12, y: 0.055, w: 0.34, h: 0.05, rotation: -3, color: '#d9c49a', opacity: 0.9 },
          { kind: 'stamp', x: 0.79, y: 0.72, size: 0.13, rotation: 8, color: '#8d5a4a', text: 'FIELD' }
        ],
        shapes: [
          { kind: 'line', x: 0.08, y: 0.62, x2: 0.92, y2: 0.62, color: '#b9a98b', strokeWidth: 1 }
        ]
      },
      { background: 'dot', text: [ { style: 'title', text: 'Species log', size: 22 }, { style: 'body', text: 'Carcinus maenas · 14  |  Patella vulgata · 62  |  Fucus vesiculosus · abundant', size: 13 } ] },
      { background: 'grid', text: [ { style: 'h2', text: 'Site sketches', size: 17 } ] },
      { background: 'ruled' }, { background: 'ruled' }, { background: 'ruled' },
      { background: 'dot' }, { background: 'dot' },
      { background: 'ruled' }, { background: 'ruled' },
      { background: 'grid' }, { background: 'grid' },
      { background: 'plain' }, { background: 'plain' }
    ]
  });

  const studioImage = await makeImage('Kyoto, 06:40', ['#cbb89a', '#7d8f86', '#3f4d50']);
  const studioAsset = await api.assets.save(first.journal.id, { name: 'kyoto.png', mimeType: 'image/png', dataBase64: studioImage });

  const sketch = await api.create({
    title: 'Studio Sketchbook',
    subtitle: 'Paper, ink, and things cut out',
    author: 'Mara Venn',
    collection: 'Studio',
    notebookType: 'standard',
    paper: { type: 'plain', background: '#f3eee2', accent: '#9a6f4d' },
    format: { preset: 'square' },
    pageCount: 16,
    pages: [
      {
        background: 'kraft',
        layers: [
          { paper: 'cream', x: 0.06, y: 0.07, w: 0.55, h: 0.42, rotation: -2.5, torn: true, tornSeed: 7 },
          { paper: 'parchment', x: 0.46, y: 0.3, w: 0.47, h: 0.45, rotation: 3, torn: true, tornSeed: 19 }
        ],
        text: [
          { style: 'title', text: 'Cut & keep', size: 30, x: 0.09, y: 0.11, width: 0.48, fontFamily: 'serif' },
          { style: 'body', text: 'A page is a place to put things down, then move them around until they agree.', size: 13, x: 0.1, y: 0.23, width: 0.4 },
          { style: 'handwritten', text: 'the green is not right yet', size: 16, x: 0.55, y: 0.58, width: 0.32, rotation: -4, color: '#4e5f52' }
        ],
        embeds: [ { kind: 'image', assetId: studioAsset.assetId, src: studioAsset.fileUrl, title: 'Kyoto', caption: 'a morning, remembered', x: 0.52, y: 0.1, w: 0.36, h: 0.33, rotation: 2.5, border: 'polaroid' } ],
        stickers: [
          { kind: 'sticker', x: 0.13, y: 0.68, size: 0.09, rotation: -12, color: '#c97b5a' },
          { kind: 'star', x: 0.29, y: 0.7, size: 0.055, rotation: 14, color: '#d8b45c' },
          { kind: 'paperclip', x: 0.5, y: 0.06, size: 0.06, rotation: -10, color: '#8a8f96' },
          { kind: 'label', x: 0.7, y: 0.78, w: 0.2, h: 0.07, rotation: 2, color: '#e5d3ad', text: 'vol. ii' }
        ],
        shapes: [ { kind: 'rect', x: 0.1, y: 0.62, w: 0.26, h: 0.16, color: '#8a6a3f', fill: null, strokeWidth: 1.2, rotation: -1 } ]
      },
      { background: 'plain' }, { background: 'grid' }, { background: 'dot' }, { background: 'plain' }, { background: 'plain' },
      { background: 'kraft' }, { background: 'cream' }, { background: 'plain' }, { background: 'plain' },
      { background: 'grid' }, { background: 'grid' }, { background: 'plain' }, { background: 'plain' },
      { background: 'plain' }, { background: 'plain' }, { background: 'plain' }
    ]
  });

  const research = await api.create({
    title: 'Reading Log',
    subtitle: 'Cognitive science, 2024–25',
    author: 'Mara Venn',
    collection: 'Research',
    notebookType: 'research',
    paper: { type: 'dot', accent: '#4e6a7c' },
    format: { preset: 'a5' },
    pageCount: 22,
    tags: ['cognition', 'memory'],
    pages: [
      {
        background: 'dot',
        decorations: { header: 'Reading Log', footer: 'Cognitive science', pageNumbers: true },
        text: [
          { style: 'title', text: 'Memory is a reconstruction', size: 25 },
          { style: 'body', text: 'The chapter argues that recall is nearer to rebuilding than to retrieval. See [[Embodied Cognition]] and [[Predictive Processing]]. #memory #perception', size: 13 },
          { style: 'callout', calloutTone: 'insight', text: 'If recall is reconstruction, then a note is not a copy — it is a new instrument.', size: 13 },
          { style: 'h2', text: 'Open questions', size: 17 },
          { style: 'list', listKind: 'number', text: 'What counts as a stable trace?', size: 12 },
          { style: 'list', listKind: 'number', text: 'Does external memory change the reconstruction?', size: 12 },
          { style: 'body', text: 'Related: [[Attention Schema]] · [[Active Inference]] · #cognition #notes', size: 12 }
        ],
        citations: [ { title: 'The Remembered Present', author: 'Edelman, G.', year: 1989, style: 'apa' } ]
      },
      { background: 'dot', text: [ { style: 'title', text: 'Attention schema', size: 21 }, { style: 'body', text: 'A model of attention is not attention. #attention #cognition', size: 12 } ] },
      { background: 'ruled', text: [ { style: 'title', text: 'Predictive processing', size: 21 }, { style: 'body', text: 'Prediction error is the only signal that survives. [[Memory is a reconstruction]] #prediction', size: 12 } ] },
      { background: 'dot' }, { background: 'dot' }, { background: 'grid' }, { background: 'grid' },
      { background: 'dot' }, { background: 'dot' }, { background: 'ruled' }, { background: 'ruled' },
      { background: 'dot' }, { background: 'dot' }, { background: 'grid' }, { background: 'grid' },
      { background: 'dot' }, { background: 'dot' }, { background: 'ruled' }, { background: 'ruled' },
      { background: 'dot' }, { background: 'dot' }, { background: 'dot' }
    ]
  });

  const daily = await api.create({
    title: 'Morning Pages',
    subtitle: 'A daily record',
    author: 'Mara Venn',
    collection: 'Daily',
    notebookType: 'daily',
    paper: { type: 'lined', accent: '#a87957' },
    format: { preset: 'a5' },
    pageCount: 9,
    pages: [
      {
        background: 'lined',
        decorations: { header: 'Morning Pages', pageNumbers: true, showDate: true },
        text: [
          { style: 'title', text: 'Monday, 24 November', size: 22 },
          { style: 'body', text: 'Woke before the alarm. The rain had stopped and the street was doing that thing where every sound arrives a little late.', size: 13 },
          { style: 'body', text: 'Three things for today: finish the transect write-up, call the framer, walk without headphones.', size: 13 }
        ],
        tasks: [ { text: 'Transect write-up', done: false, priority: 'high' }, { text: 'Call the framer', done: true, priority: 'normal' }, { text: 'Walk without headphones', done: false, priority: 'low' } ],
        habits: [ { name: 'Walk', done: true }, { name: 'Read 20 pages', done: false } ]
      },
      { background: 'lined' }, { background: 'lined' }, { background: 'lined' }, { background: 'lined' },
      { background: 'lined' }, { background: 'lined' }, { background: 'lined' }, { background: 'lined' }
    ]
  });

  const lecture = await api.create({
    title: 'Lecture Notes',
    subtitle: 'Topology · MT 2025',
    author: 'Mara Venn',
    collection: 'Study',
    notebookType: 'standard',
    paper: { type: 'scientific', accent: '#3b6e8c' },
    format: { preset: 'letter' },
    pageCount: 12,
    pages: [
      {
        background: 'scientific',
        decorations: { header: 'Topology', footer: 'Michaelmas 2025', pageNumbers: true },
        text: [
          { style: 'title', text: 'Compactness, again', size: 25 },
          { style: 'body', text: 'A space is compact when every open cover has a finite subcover. The definition is short; the consequences are not.', size: 13 },
          { style: 'h2', text: 'Heine–Borel', size: 17 },
          { style: 'body', text: 'In R^n, compact is exactly closed and bounded. The proof is the one to be able to write from memory.', size: 13 },
          { style: 'callout', calloutTone: 'warning', text: 'This fails in infinite dimensions — the closed unit ball is not compact.', size: 12 }
        ],
        embeds: [ { kind: 'latex', latex: 'X \\text{ compact } \\iff \\forall \\{U_\\alpha\\}: X = \\bigcup U_\\alpha \\Rightarrow \\exists F \\subset \\alpha, |F| < \\infty', x: 0.1, y: 0.66, w: 0.8, h: 0.14 } ],
        stickers: [ { kind: 'margin', x: 0.02, y: 0.08, w: 0.045, h: 0.84, color: '#c9d8e4' } ]
      },
      { background: 'scientific' }, { background: 'scientific' }, { background: 'grid' }, { background: 'grid' },
      { background: 'scientific' }, { background: 'scientific' }, { background: 'scientific' },
      { background: 'grid' }, { background: 'grid' }, { background: 'scientific' }, { background: 'scientific' }
    ]
  });

  const travel = await api.create({
    title: 'Travel Journal',
    subtitle: 'Kyoto, in November',
    author: 'Mara Venn',
    collection: 'Travel',
    notebookType: 'standard',
    paper: { type: 'kraft', accent: '#8b5e3c' },
    format: { preset: 'a5' },
    pageCount: 18,
    pages: [
      {
        background: 'kraft',
        text: [
          { style: 'title', text: 'Kyoto, first light', size: 27, color: '#3b2c1e' },
          { style: 'body', text: 'The temple opened at six. There were two other people and a cat, and the gravel was raked into a sea that no one had told the wind about.', size: 13 },
          { style: 'handwritten', text: 'come back in spring', size: 18, x: 0.58, y: 0.68, width: 0.3, rotation: -5, color: '#6b4a2f' }
        ],
        stickers: [
          { kind: 'postage', x: 0.72, y: 0.08, size: 0.13, rotation: 6, color: '#c9a36b', text: '京都' },
          { kind: 'postcard', x: 0.1, y: 0.5, w: 0.3, h: 0.2, rotation: -3, color: '#efe4cf' }
        ]
      },
      { background: 'kraft' }, { background: 'kraft' }, { background: 'plain' }, { background: 'plain' },
      { background: 'kraft' }, { background: 'kraft' }, { background: 'kraft' }, { background: 'plain' },
      { background: 'plain' }, { background: 'kraft' }, { background: 'kraft' }, { background: 'kraft' },
      { background: 'plain' }, { background: 'plain' }, { background: 'kraft' }, { background: 'kraft' }, { background: 'plain' }
    ]
  });

  try {
    await api.addReference({ journalId: research.journal.id, reference: { kind: 'book', title: 'The Remembered Present', authors: ['Edelman, G.'], year: 1989 } });
    await api.addReference({ journalId: research.journal.id, reference: { kind: 'article', title: 'The attention schema theory', authors: ['Graziano, M.'], year: 2011 } });
  } catch (err) { /* references are decorative in the harness */ }

  return {
    primary: first.journal.id,
    sketch: sketch.journal.id,
    research: research.journal.id,
    daily: daily.journal.id,
    lecture: lecture.journal.id,
    travel: travel.journal.id
  };
}

async function theme(win, name) {
  await js(win, "if (window.FB && window.FB.applyTheme) window.FB.applyTheme('" + name + "'); document.documentElement.dataset.theme = '" + name + "'; return true;").catch(() => {});
  await wait(260);
}

async function journalMode(win, mode) {
  await js(win, 'window.JournalView.setMode(' + JSON.stringify(mode) + '); return true;');
  await wait(mode === 'graph' ? 1600 : 900);
}

(async () => {
  await app.whenReady();
  nativeTheme.themeSource = THEME === 'dark' ? 'dark' : 'light';
  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  registerIpc({ quiet: true });

  const journalWin = await makeWindow({ window: 'journal' });
  const readerWin = await makeWindow({});
  let ids = null;

  try {
    ids = await js(journalWin, 'return (' + seedRenderer.toString() + ')()');
    log('seeded', JSON.stringify(ids));
    await js(journalWin, 'await window.JournalView.load(); window.Store.navigate("journal"); window.JournalView.paint(document.getElementById("content")); return true;');
    await wait(1200);
    await theme(journalWin, THEME);
    await theme(readerWin, THEME);

    await withScreen('library', async () => {
      await journalMode(journalWin, 'library');
      await shot(journalWin, THEME + '-01-journal-library');
      await js(journalWin, "window.JournalView.state.query = 'zzzz-no-match'; window.JournalView.paint(document.getElementById('content')); return true;");
      await wait(500);
      await shot(journalWin, THEME + '-02-journal-empty-search');
      await js(journalWin, "window.JournalView.state.query = ''; window.JournalView.paint(document.getElementById('content')); return true;");
      await wait(500);
    });

    await withScreen('create-sheet', async () => {
      await js(journalWin, 'window.JournalView.sheet(); return true;');
      await wait(700);
      await shot(journalWin, THEME + '-03-journal-create-sheet');
      await journalWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      await journalWin.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      await wait(500);
    });

    await withScreen('studio', async () => {
      await journalMode(journalWin, 'studio');
      await shot(journalWin, THEME + '-04-studio-page');
      await js(journalWin, "const b = document.querySelector('.jmode__ai-btn'); if (b) b.click(); return true;");
      await wait(900);
      await shot(journalWin, THEME + '-05-studio-ai-drawer');
      await js(journalWin, "const b = document.querySelector('.jmode__ai-btn'); if (b) b.click(); return true;");
      await wait(500);
      await shot(journalWin, THEME + '-06-studio-toolbar');
    });

    await withScreen('research', async () => {
      await journalMode(journalWin, 'research');
      await shot(journalWin, THEME + '-07-research-citations');
    });

    await withScreen('graph', async () => {
      await journalMode(journalWin, 'graph');
      await shot(journalWin, THEME + '-08-knowledge-graph');
    });

    await withScreen('daily', async () => {
      await journalMode(journalWin, 'daily');
      await shot(journalWin, THEME + '-09-daily');
    });

    await withScreen('organize', async () => {
      await journalMode(journalWin, 'organize');
      await shot(journalWin, THEME + '-10-organize');
    });

    await withScreen('reader', async () => {
      await js(readerWin, "await window.Reader.openJournal('" + ids.primary + "'); return true;");
      await wait(2200);
      await shot(readerWin, THEME + '-11-reader-book');
      for (const mode of ['single', 'double', 'scroll', 'grid']) {
        const applied = await js(readerWin, 'return await window.Reader.setViewMode(' + JSON.stringify(mode) + ');');
        await wait(1100);
        if (applied) await shot(readerWin, THEME + '-12-reader-' + mode);
      }
      await js(readerWin, "await window.Reader.setViewMode('book'); return true;");
      await wait(700);
    });

    await withScreen('creator', async () => {
      await js(journalWin, 'window.JournalView.state.selectedId = ' + JSON.stringify(ids.sketch) + '; window.JournalView.state.studioJournalId = ' + JSON.stringify(ids.sketch) + '; return true;');
      await journalMode(journalWin, 'studio');
      await shot(journalWin, THEME + '-13-creative-scrapbook');
    });

    await withScreen('responsive', async () => {
      journalWin.setContentSize(1024, 700);
      await wait(700);
      await journalMode(journalWin, 'library');
      await shot(journalWin, THEME + '-14-library-1024');
      await journalMode(journalWin, 'studio');
      await shot(journalWin, THEME + '-15-studio-1024');
      journalWin.setContentSize(1920, 1080);
      await wait(700);
      await journalMode(journalWin, 'library');
      await shot(journalWin, THEME + '-16-library-1920');
      journalWin.setContentSize(WIDTH, HEIGHT);
      await wait(500);
    });

    log('captured', captured.length, 'screens');
    for (const f of failures) log('FAILED', JSON.stringify(f));
    log('profile', PROFILE);
    app.exit(failures.length ? 1 : 0);
  } catch (err) {
    log('FATAL', err.stack || err.message);
    for (const f of failures) log('FAILED', JSON.stringify(f));
    app.exit(2);
  }
})();
