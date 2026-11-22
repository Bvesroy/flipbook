// test/ai-ui.test.js
// The assistant panel and the temporary highlighter, driven through the live
// renderer. These are the parts a unit test cannot reach: DOM layers, geometry
// as CSS percentages, the shortcut, and the rule that closing the panel takes
// every mark with it.
//
// Run with: npm run test:ai
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('AI panel UI tests require the Electron runtime', { skip: 'run with npm run test:ai' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();
    const errors = [];
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) errors.push(msg);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1200);
    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    return { win, js, errors };
  }

  test('assistant panel and temporary highlights', async (t) => {
    const { js, errors } = await boot();

    await t.test('the panel is in the document, closed, and empty of claims', async () => {
      const state = await js(`
        const panel = document.getElementById('aiPanel');
        return {
          exists: !!panel,
          hidden: panel ? panel.hidden : null,
          hasComposer: !!document.getElementById('aiInput'),
          hasClear: !!document.getElementById('aiClearHlBtn'),
          toolbar: !!document.getElementById('readerAiBtn'),
          assistant: typeof window.AIAssistant,
          highlighter: typeof window.AIHighlights,
          textLayer: typeof window.AIText
        };
      `);
      assert.equal(state.exists, true);
      assert.equal(state.hidden, true, 'the panel starts closed');
      assert.equal(state.hasComposer, true);
      assert.equal(state.hasClear, true, 'there is a Clear highlights action');
      assert.equal(state.toolbar, true, 'the reader toolbar has an entry point');
      assert.equal(state.assistant, 'object');
      assert.equal(state.highlighter, 'object');
      assert.equal(state.textLayer, 'object');
    });

    await t.test('opening with no document keeps the composer live and explains', async () => {
      // A restored session legitimately opens the last book. This subtest is
      // about the other case, so empty the workspace first.
      await js(`
        if (window.TabManager) {
          await window.TabManager.init();
          await window.TabManager.closeAllTabs();
        } else {
          window.Reader.hide();
        }
        return true;
      `);
      await wait(300);
      await js(`await window.AIAssistant.open(); return true;`);
      await wait(400);
      const state = await js(`
        const panel = document.getElementById('aiPanel');
        return {
          hidden: panel.hidden,
          bodyClass: document.body.classList.contains('ai-open'),
          feed: document.getElementById('aiFeed').textContent.trim(),
          sendDisabled: document.getElementById('aiSend').disabled,
          inputDisabled: document.getElementById('aiInput').disabled
        };
      `);
      assert.equal(state.hidden, false);
      assert.equal(state.bodyClass, true);
      assert.match(state.feed, /Open a book/i);
      // A dead composer is how "the chat box does not work" begins: the reader
      // types, nothing happens, and the panel looks broken.
      assert.equal(state.sendDisabled, false, 'send stays available without a book');
      assert.equal(state.inputDisabled, false, 'the composer accepts typing without a book');
    });

    await t.test('typing and pressing Enter sends; Shift+Enter keeps the newline', async () => {
      const typed = await js(`
        const input = document.getElementById('aiInput');
        input.focus();
        input.value = 'Explain this paper';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await new Promise((r) => setTimeout(r, 350));
        const afterEnter = {
          value: input.value,
          messages: window.AIAssistant.state.messages.length,
          feed: document.getElementById('aiFeed').textContent.replace(/\s+/g, ' ').trim()
        };
        input.value = 'line one';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        return { afterEnter, afterShift: { value: input.value, messages: window.AIAssistant.state.messages.length } };
      `);
      assert.equal(typed.afterEnter.value, '', 'Enter consumes the question');
      assert.equal(typed.afterEnter.messages, 2, 'the question and the panel reply are both in the feed');
      assert.match(typed.afterEnter.feed, /no document open yet/i);
      assert.equal(typed.afterShift.value, 'line one', 'Shift+Enter is a new line, not a send');
      assert.equal(typed.afterShift.messages, 2, 'Shift+Enter sends nothing');
      await js(`document.getElementById('aiInput').value = ''; window.AIAssistant.state.messages.length = 0; window.AIAssistant.close(); return true;`);
      await wait(200);
    });

    await t.test('an answer with markup renders emphasis and bullets, not asterisks', async () => {
      // The answer text is built and serialised in Node, so no escaping inside a
      // template literal can turn a newline into a syntax error.
      const answerText = ['The paper presents **ARSA** [S1].', '- faster step [S1]', '- keeps cost'].join('\n');
      const rendered = await js(`
        window.AIAssistant.close();
        window.AIAssistant.state.bookId = 1;
        window.AIAssistant.state.messages.length = 0;
        window.AIAssistant.state.messages.push(
          { role: 'user', text: 'what is it' },
          { role: 'assistant', text: ${JSON.stringify(answerText)}, citations: [{ sourceId: 'S1', page: 3, quote: 'q', rects: [] }] }
        );
        window.AIAssistant.state.streaming = false;
        await window.AIAssistant.open();
        await new Promise((r) => setTimeout(r, 300));
        const body = document.querySelector('.ai-msg--assistant .ai-msg__text');
        return {
          present: !!body,
          text: body ? body.textContent : '',
          strong: body ? body.querySelectorAll('strong').length : 0,
          bullets: body ? body.querySelectorAll('.ai-list li').length : 0,
          hasAsterisks: body ? body.textContent.indexOf('**') !== -1 : null
        };
      `);
      assert.equal(rendered.present, true, 'the answer body is rendered');
      assert.equal(rendered.hasAsterisks, false, 'no literal ** survives into the feed');
      assert.equal(rendered.strong, 1, 'bold becomes a real strong element');
      assert.equal(rendered.bullets, 2, 'bullet lines become a list');
      assert.match(rendered.text, /ARSA/);
    });

    await t.test('the shortcut toggles the panel', async () => {
      await js(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, shiftKey: true, bubbles: true }));
        return true;
      `);
      await wait(250);
      const closed = await js(`return document.getElementById('aiPanel').hidden;`);
      assert.equal(closed, true, 'the configured shortcut closes an open panel');

      await js(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, shiftKey: true, bubbles: true }));
        return true;
      `);
      await wait(250);
      const reopened = await js(`return document.getElementById('aiPanel').hidden;`);
      assert.equal(reopened, false, 'and opens a closed one');
    });

    await t.test('highlights draw at page coordinates, are distinct per source, and vanish on clear', async () => {
      // A real .page node, without needing a PDF: the highlighter only needs the
      // page element and normalized rects.
      const marks = await js(`
        // The pane's book element only exists once a tab has been mounted, so fall
        // back to the stage: these assertions are about the highlight layer, not
        // about which host the synthetic page happens to hang from.
        const book = document.getElementById('book') || document.getElementById('readerStage');
        const page = document.createElement('div');
        page.className = 'page is-rendered';
        page.dataset.page = '7';
        page.style.position = 'relative';
        page.style.width = '600px';
        page.style.height = '800px';
        book.appendChild(page);
        const realPageElement = window.Reader.pageElement;
        window.Reader.pageElement = () => page;

        window.AIHighlights.apply([
          { id: 'S1', page: 7, quote: 'First supporting passage', precise: true,
            rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.03 }, { x: 0.1, y: 0.24, w: 0.4, h: 0.03 }] },
          { id: 'S2', page: 7, quote: 'Second supporting passage', precise: true,
            rects: [{ x: 0.1, y: 0.6, w: 0.45, h: 0.03 }] }
        ], { follow: false });
        await new Promise((r) => setTimeout(r, 60));

        const nodes = [...page.querySelectorAll('.ai-hl')];
        window.__restorePageElement = () => { window.Reader.pageElement = realPageElement; page.remove(); };
        return {
          count: nodes.length,
          positions: nodes.map((n) => ({ left: n.style.left, top: n.style.top, width: n.style.width })),
          colours: [...new Set(nodes.map((n) => n.style.background))],
          badges: [...page.querySelectorAll('.ai-hl-badge')].map((b) => b.textContent),
          annotations: page.querySelectorAll('.an-overlay').length,
          sources: window.AIHighlights.list().map((s) => s.id)
        };
      `);
      assert.equal(marks.count, 3, 'one mark per rect');
      assert.deepEqual(marks.positions[0], { left: '10%', top: '20%', width: '50%' });
      assert.equal(marks.colours.length, 2, 'each source has its own colour');
      assert.deepEqual(marks.badges, ['1', '2'], 'a source marker sits on each passage');
      assert.equal(marks.annotations, 0, 'highlights never masquerade as an annotation');
      assert.deepEqual(marks.sources, ['S1', 'S2']);

      const afterClear = await js(`
        window.AIHighlights.clear();
        await new Promise((r) => setTimeout(r, 30));
        const page = document.querySelector('.page[data-page="7"]');
        const left = page ? page.querySelectorAll('.ai-hl').length : 0;
        window.__restorePageElement();
        return { left, count: window.AIHighlights.count };
      `);
      assert.equal(afterClear.left, 0, 'Clear removes every mark');
      assert.equal(afterClear.count, 0);
    });

    await t.test('a source with no geometry produces no highlight and says so', async () => {
      const state = await js(`
        const book = document.getElementById('book') || document.getElementById('readerStage');
        const page = document.createElement('div');
        page.className = 'page is-rendered';
        page.dataset.page = '3';
        book.appendChild(page);
        const real = window.Reader.pageElement;
        window.Reader.pageElement = () => page;
        window.AIHighlights.apply([{ id: 'S1', page: 3, quote: 'scan without a text layer', rects: [], precise: false }], { follow: false });
        const count = page.querySelectorAll('.ai-hl').length;
        const listed = window.AIHighlights.list();
        window.AIHighlights.clear();
        window.Reader.pageElement = real;
        page.remove();
        return { count, listed };
      `);
      assert.equal(state.count, 0, 'no rects means no marks, never a guessed box');
      assert.deepEqual(state.listed, [], 'and nothing is claimed as highlighted');
    });

    await t.test('closing the panel clears highlights', async () => {
      const state = await js(`
        const page = document.createElement('div');
        page.className = 'page is-rendered';
        page.dataset.page = '4';
        (document.getElementById('book') || document.getElementById('readerStage')).appendChild(page);
        const real = window.Reader.pageElement;
        window.Reader.pageElement = () => page;
        window.AIHighlights.apply([{ id: 'S1', page: 4, quote: 'q', precise: true, rects: [{ x: 0.2, y: 0.3, w: 0.3, h: 0.03 }] }], { follow: false });
        const before = page.querySelectorAll('.ai-hl').length;
        await window.AIAssistant.close();
        await new Promise((r) => setTimeout(r, 50));
        const after = page.querySelectorAll('.ai-hl').length;
        window.Reader.pageElement = real;
        page.remove();
        return { before, after, hidden: document.getElementById('aiPanel').hidden };
      `);
      assert.equal(state.before, 1);
      assert.equal(state.after, 0, 'closing the assistant drops every mark');
      assert.equal(state.hidden, true);
    });

    await t.test('a real page gets a selectable text layer, so "Ask AI" can read a selection', async (t) => {
      // Uses a book from the development library when there is one. The panel is
      // NOT opened, so this never indexes anything: it exercises the text layer
      // and the selection bridge on their own.
      await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
      const picked = await js(`
        const books = (window.Store.state.books || [])
          .filter((b) => b.format === 'pdf' && (b.source !== 'remote' || b.offline_copy_path));
        const small = books.find((b) => !b.size_bytes || b.size_bytes < 12 * 1024 * 1024) || books[0];
        if (!small) return null;
        await window.Library.openBook(small);
        return { id: small.id, title: small.title };
      `);
      if (!picked) {
        t.diagnostic('no local PDF in the development library; text layer not exercised');
        return;
      }
      try {
        // Wait for the first page to rasterise, then build the layer by hand.
        const built = await js(`
          for (let i = 0; i < 80; i++) {
            if (window.Reader.pageElement(window.Reader.page())) break;
            await new Promise((r) => setTimeout(r, 150));
          }
          window.AIText.setEnabled(true);
          const page = window.Reader.page();
          const entry = await window.AIText.buildLayer(page);
          const host = window.Reader.pageElement(page);
          // The reader now keeps one always-on, offset-tagged text layer and the
          // assistant reuses it, so a page may carry either layer. Both are
          // selectable; only the assistant-owned one is CSS-scaled.
          const layer = host ? host.querySelector('.ai-textlayer, .hl-textlayer') : null;
          const spans = layer ? layer.querySelectorAll('span') : [];
          return {
            page,
            layers: window.AIText.layers.size,
            spans: spans.length,
            firstText: spans.length ? spans[0].textContent.slice(0, 24) : '',
            shared: !!(layer && layer.classList.contains('hl-textlayer')),
            transform: layer ? layer.style.transform : ''
          };
        `);
        assert.equal(built.layers >= 1, true, 'a layer is mounted for the visible page');
        assert.ok(built.spans > 5, `the page has selectable spans (got ${built.spans})`);
        if (built.shared) {
          assert.equal(built.transform, '', 'the shared layer is laid out in page pixels, not scaled');
        } else {
          assert.match(built.transform, /^scale\(/, 'the layer is scaled to the page box, not to a fixed size');
        }

        const selection = await js(`
          const host = window.Reader.pageElement(window.Reader.page());
          const spans = [...host.querySelectorAll('.ai-textlayer span, .hl-textlayer span')].filter((s) => s.textContent.trim().length > 3);
          if (spans.length < 2) return null;
          const range = document.createRange();
          range.setStart(spans[0].firstChild, 0);
          const end = spans[1].firstChild;
          range.setEnd(end, Math.min(12, end.textContent.length));
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          const info = window.AIText.selectionInfo();
          return info;
        `);
        assert.ok(selection && selection.text.length > 3, 'a selection inside the page is readable');
        assert.equal(selection.page, built.page, 'the selection knows which page it is on');
      } finally {
        await js(`
          window.getSelection().removeAllRanges();
          window.AIText.setEnabled(false);
          window.AIText.reset();
          window.Reader.close();
          return true;
        `);
        await wait(300);
      }
    });

    await t.test('the renderer logged no errors while the panel ran', () => {
      const relevant = errors.filter((line) => /Uncaught|is not a function|Cannot read/.test(line));
      assert.deepEqual(relevant, [], `renderer errors: ${relevant.join(' | ')}`);
    });

    // A live BrowserWindow keeps the event loop alive after the last assertion,
    // so the run would sit there until the harness killed it. Tear down explicitly.
    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
