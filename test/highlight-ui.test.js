// test/highlight-ui.test.js
// End-to-end coverage for text highlighting in the live reader: the selectable
// glyph layer, the selection menu, the ink that gets painted, persistence through
// the sidecar, alignment across zoom, and removal.
//
// These assert against rendered DOM geometry and on-disk records, because the
// failures they guard against (a highlight that lands beside the words, a mark
// that survives a reopen only in memory) are invisible to unit tests.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

const LINES = [
  'The quick brown fox jumps over the lazy dog.',
  'A second line carries more words for the drag.',
  'Highlighting must follow the glyph boundaries.',
  'Not a rectangle drawn over the page.'
];

if (!inElectron) {
  test('highlight UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

  let win;

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

    const rendererErrors = [];
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });
    await wait(1400);
    const run = async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };
    return run;
  }

  /** A three-page PDF whose text sits at known positions. */
  async function makePdf() {
    const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let p = 0; p < 3; p++) {
      const page = doc.addPage([612, 792]);
      page.drawText(`Page ${p + 1}`, { x: 60, y: 720, size: 18, font });
      LINES.forEach((line, i) => {
        page.drawText(line, { x: 60, y: 660 - i * 26, size: 13, font, color: rgb(0.1, 0.1, 0.1) });
      });
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-hl-ui-'));
    const file = path.join(dir, 'highlight-fixture.pdf');
    fs.writeFileSync(file, await doc.save());
    return { dir, file };
  }

  test('text highlighting in the reader', async (t) => {
    const fixture = await makePdf();
    const js = await bootRenderer();

    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(400);

    const imported = await js(`
      const res = await window.flipbook.importPaths(${JSON.stringify(fixture.file)});
      return { id: res.imported && res.imported[0] ? res.imported[0].id : null, failed: res.failed };
    `);
    assert.ok(imported.id, 'fixture PDF imports into the library');
    const bookId = imported.id;

    const book = await js(`
      await window.Library.refresh();
      const b = window.Store.state.books.find((x) => x.id === ${JSON.stringify(bookId)});
      if (!b) return null;
      await window.Library.openBook(b);
      return { id: b.id, title: b.title };
    `);
    assert.ok(book && book.id, 'reader opens the fixture');
    await wait(3200);

    await t.test('the rendered page carries a selectable glyph layer', async () => {
      const state = await js(`
        const page = document.querySelector('.reader .page.is-rendered');
        if (!page) return null;
        const layer = page.querySelector('.hl-textlayer');
        const spans = layer ? [...layer.querySelectorAll('span[data-o]')] : [];
        const css = layer ? getComputedStyle(layer) : null;
        return {
          page: Number(page.dataset.page),
          spans: spans.length,
          offsets: spans.slice(0, 5).map((s) => Number(s.dataset.o)),
          layerW: layer ? Math.round(layer.getBoundingClientRect().width) : 0,
          pageW: Math.round(page.getBoundingClientRect().width),
          selectable: css ? css.userSelect !== 'none' : false,
          spanSelectable: spans[0] ? getComputedStyle(spans[0]).userSelect : 'none'
        };
      `);
      assert.ok(state, 'a page is rendered');
      assert.ok(state.spans > 0, 'the layer has one span per glyph run');
      assert.equal(state.offsets[0], 0, 'runs carry document-order char offsets');
      assert.ok(state.layerW > 0, 'the layer has a measurable box');
      assert.ok(Math.abs(state.layerW - state.pageW) <= 2, 'the layer matches the page box');
      assert.equal(state.spanSelectable, 'text', 'glyph runs can be selected');
    });

    await t.test('drag-selecting words opens the contextual menu', async () => {
      const state = await js(`
        const page = document.querySelector('.reader .page.is-rendered');
        const spans = [...page.querySelectorAll('.hl-textlayer span[data-o]')];
        const start = spans.find((s) => (s.textContent || '').includes('quick'));
        const end = spans.find((s) => (s.textContent || '').includes('brown'));
        if (!start || !end) return { error: 'words not found', words: spans.map((s) => s.textContent) };
        const range = document.createRange();
        range.setStart(start.firstChild, 0);
        range.setEnd(end.firstChild, end.firstChild.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        page.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return { selected: sel.toString(), text: null };
      `);
      assert.ok(!state.error, state.error || '');
      assert.match(state.selected, /quick brown/, 'the drag selects the swept words');

      const menu = await js(`
        const bar = document.querySelector('.reader__stage .pane__selbar');
        const primary = bar && bar.querySelector('.hl-btn--primary');
        const box = bar ? bar.getBoundingClientRect() : null;
        return {
          visible: !!bar && !bar.hidden,
          label: primary ? primary.textContent.trim() : '',
          inside: box ? (box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight) : false
        };
      `);
      assert.equal(menu.visible, true, 'the selection menu appears');
      assert.match(menu.label, /Highlight/, 'the menu offers a highlight action');
      assert.equal(menu.inside, true, 'the menu stays inside the window');
    });

    await t.test('applying a highlight paints ink on the glyphs', async () => {
      const applied = await js(`
        const btn = document.querySelector('.reader__stage .pane__selbar .hl-btn--primary');
        btn.click();
        await new Promise((r) => setTimeout(r, 500));
        const page = document.querySelector('.reader .page.is-rendered');
        const marks = [...page.querySelectorAll('.reader__marks .hl-mark')];
        const rects = marks.map((m) => {
          const b = m.getBoundingClientRect();
          return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), style: m.className };
        });
        window.getSelection().removeAllRanges();
        return { count: marks.length, rects };
      `);
      assert.ok(applied.count > 0, 'one mark per glyph run was painted');
      assert.ok(applied.rects.every((r) => r.w > 2 && r.h > 2), 'marks have real area');
      assert.ok(applied.rects.every((r) => /hl-mark/.test(r.style)), 'marks use the ink layer');

      const sidecar = path.join(app.getPath('userData'), 'books', `${bookId}.highlights.json`);
      assert.ok(fs.existsSync(sidecar), 'a sidecar record was written next to the book');
      const rows = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      const list = rows.highlights || rows;
      assert.equal(list.length, 1, 'exactly one highlight is stored');
      const rec = list[0];
      assert.equal(rec.kind, 'text-highlight');
      assert.equal(rec.page, 1);
      assert.match(rec.text, /quick brown/);
      assert.ok(rec.offsets && rec.offsets.end > rec.offsets.start, 'character offsets are recorded');
      assert.ok(rec.segments[0].rects.length > 0, 'glyph rects are recorded');
      assert.ok(rec.color && rec.style, 'colour and style are recorded');
    });

    await t.test('a drag across the spread records one segment per page', async () => {
      const state = await js(`
        const pages = [...document.querySelectorAll('.reader .page.is-rendered')];
        const first = pages[0];
        const second = pages[1];
        if (!first || !second) return { error: 'spread has one rendered page' };
        const a = first.querySelector('.hl-textlayer span[data-o]');
        const b = second.querySelector('.hl-textlayer span[data-o]');
        if (!a || !b) return { error: 'missing text layers' };
        const range = document.createRange();
        range.setStart(a.firstChild, 0);
        range.setEnd(b.firstChild, b.firstChild.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        first.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return { selected: sel.toString().slice(0, 80) };
      `);
      assert.ok(!state.error, state.error || '');

      const menu = await js(`
        const bar = document.querySelector('.reader__stage .pane__selbar');
        return { visible: !!bar && !bar.hidden };
      `);
      assert.equal(menu.visible, true, 'a spread-wide selection still opens the menu');

      const applied = await js(`
        document.querySelector('.reader__stage .pane__selbar .hl-btn--primary').click();
        await new Promise((r) => setTimeout(r, 600));
        window.getSelection().removeAllRanges();
        return true;
      `);
      assert.equal(applied, true);

      const sidecar = path.join(app.getPath('userData'), 'books', `${bookId}.highlights.json`);
      const rows = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      const list = rows.highlights || rows;
      assert.equal(list.length, 1, 'the spread highlight is one record');
      const pages = list[0].segments.map((s) => s.page);
      assert.deepEqual(pages, [1, 2], 'the record keeps one segment per page');
      assert.ok(list[0].segments.every((s) => s.rects.length > 0), 'each segment carries its own glyph rects');
    });

    await t.test('geometry stays on the words through a zoom change', async () => {
      const aligned = await js(`
        const wide = () => Math.round(document.querySelector('.reader .page.is-rendered').clientWidth);
        const before = wide();
        window.Reader.setZoom(150);
        // Wait for the page-flip surface to take the new size, then for the text
        // layer to be rebuilt at that size. Both are async by design.
        for (let i = 0; i < 40; i++) {
          const p = document.querySelector('.reader .page.is-rendered');
          const l = p && p.querySelector('.hl-textlayer');
          if (p && wide() > before && l && l.dataset.builtWidth === String(wide())) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        const page = document.querySelector('.reader .page.is-rendered');
        const spans = [...page.querySelectorAll('.hl-textlayer span[data-o]')];
        const target = spans.find((s) => (s.textContent || '').includes('quick'));
        const b = target && target.getBoundingClientRect();
        // Several marks live on this page; the one that belongs to the word is
        // the one sharing horizontal ground with its glyph run.
        let mark = null;
        let a = null;
        for (const m of page.querySelectorAll('.reader__marks .hl-mark')) {
          const r = m.getBoundingClientRect();
          if (!b) continue;
          const overlap = Math.min(r.right, b.right) - Math.max(r.left, b.left);
          if (overlap > 0 && (!a || r.height < a.height)) { a = r; mark = m; }
        }
        if (!mark || !b) { window.Reader.setZoom(100); return null; }
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        const out = {
          overlapX: Math.round(overlapX), overlapY: Math.round(overlapY),
          mark: { x: Math.round(a.left), y: Math.round(a.top), w: Math.round(a.width), h: Math.round(a.height) },
          span: { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) },
          pageW: wide(), builtW: page.querySelector('.hl-textlayer').dataset.builtWidth
        };
        window.Reader.setZoom(100);
        await new Promise((r) => setTimeout(r, 900));
        return out;
      `);
      assert.ok(aligned, 'mark and glyph run both exist while zoomed');
      assert.ok(aligned.overlapX > 0, `the mark still covers the word horizontally ${JSON.stringify(aligned)}`);
      assert.ok(aligned.overlapY > 0, `the mark still covers the word vertically ${JSON.stringify(aligned)}`);
      assert.equal(aligned.builtW, String(aligned.pageW), 'the layer was rebuilt at the zoomed size');
    });

    await t.test('the highlight survives closing and reopening the book', async () => {
      const reopened = await js(`
        window.Reader.close();
        await new Promise((r) => setTimeout(r, 400));
        const b = window.Store.state.books.find((x) => x.id === ${JSON.stringify(bookId)});
        await window.Library.openBook(b);
        await new Promise((r) => setTimeout(r, 2600));
        const page = document.querySelector('.reader .page.is-rendered');
        return {
          marks: page ? page.querySelectorAll('.reader__marks .hl-mark').length : 0,
          spans: page ? page.querySelectorAll('.hl-textlayer span[data-o]').length : 0
        };
      `);
      assert.ok(reopened.spans > 0, 'the text layer is rebuilt on reopen');
      assert.ok(reopened.marks > 0, 'the stored highlight is repainted on reopen');
    });

    await t.test('clicking a highlight opens edit and Remove deletes it', async () => {
      const removed = await js(`
        const page = document.querySelector('.reader .page.is-rendered');
        const mark = page.querySelector('.reader__marks .hl-mark');
        const box = mark.getBoundingClientRect();        page.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2
        }));
        await new Promise((r) => setTimeout(r, 200));
        const bar = document.querySelector('.reader__stage .pane__selbar');
        const danger = bar && bar.querySelector('.hl-btn--danger');
        if (!danger) return { opened: false, marks: page.querySelectorAll('.reader__marks .hl-mark').length };
        danger.click();
        await new Promise((r) => setTimeout(r, 600));
        return { opened: true, marks: page.querySelectorAll('.reader__marks .hl-mark').length };
      `);
      assert.equal(removed.opened, true, 'clicking a mark opens the edit menu');
      assert.equal(removed.marks, 0, 'Remove clears the ink layer');

      const sidecar = path.join(app.getPath('userData'), 'books', `${bookId}.highlights.json`);
      const rows = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      const list = rows.highlights || rows;
      assert.equal(list.length, 0, 'the sidecar no longer holds the removed highlight');
    });

    await js(`window.Reader.close(); await window.flipbook.removeBook(${JSON.stringify(bookId)}); return true;`);
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });
}
