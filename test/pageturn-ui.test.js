// test/pageturn-ui.test.js
// Regression coverage for the reader's page-turn engine.
//
// The turn itself is the feature: page-flip draws a soft leaf with a clip-path,
// a bend, and two gradients of shadow, and it draws a *hard* leaf with a flat
// rotateY. The original reader turned spreads with soft leaves from the first
// page; a later change set `showCover: true`, which forced the first leaf hard
// and rotated a lone cover, and a later change let the engine pick a one-page
// portrait layout mid-session. These tests pin the engine contract, the page
// geometry and the drag/spring-back behaviour, so neither can happen silently
// again.
//
// Run with: npm run test:pageturn
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('page-turn tests require the Electron runtime', { skip: 'run with npm run test:pageturn' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-pageturn-'));
  app.setName('flipbook');
  app.setPath('userData', userData);

  let win;
  let js;

  /** A ten-page PDF whose pages are taller than they are wide, so the spread
   *  geometry cannot accidentally look right in a portrait box. */
  async function makePdf() {
    const { PDFDocument, StandardFonts, rgb } = require(path.join(ROOT, 'node_modules', 'pdf-lib'));
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 10; i += 1) {
      const page = doc.addPage([420, 595]); // A5 portrait
      page.drawText(`Leaf ${i}`, { x: 60, y: 500, size: 32, font, color: rgb(0.1, 0.1, 0.1) });
      page.drawText('The quick brown fox jumps over the lazy dog. '.repeat(6), {
        x: 60,
        y: 400,
        size: 12,
        font,
        color: rgb(0.25, 0.25, 0.25),
        maxWidth: 300,
        lineHeight: 18
      });
    }
    return Buffer.from(await doc.save()).toString('base64');
  }

  const STAGE_HELPERS = `
    window.__stage = (w, h) => {
      const host = document.createElement('div');
      host.className = 'reader reader__stage';
      host.style.cssText =
        'position:fixed;left:0;top:0;width:' + w + 'px;height:' + h + 'px;display:flex;' +
        'align-items:center;justify-content:center;overflow:hidden;background:#1c1c1e;z-index:99999';
      document.body.appendChild(host);
      return host;
    };
    window.__engine = (host) => {
      const block = host.querySelector('.stf__block');
      const page = [...host.querySelectorAll('.stf__item')].filter((el) => el.offsetWidth > 0);
      const shadows = [...host.querySelectorAll('.stf__outerShadow, .stf__innerShadow, .stf__hardShadow, .stf__hardInnerShadow')]
        .filter((el) => /display:\\s*block/.test(el.getAttribute('style') || ''));
      const turning = page.filter((el) => !el.className.includes('--simple'));
      return {
        block: block ? { w: block.offsetWidth, h: block.offsetHeight } : null,
        page: page[0] ? { w: page[0].offsetWidth, h: page[0].offsetHeight } : null,
        shadowClasses: shadows.map((el) => el.className),
        shadowGradients: shadows.map((el) => (el.getAttribute('style') || '').match(/linear-gradient\\([^)]*\\)/g) || []).flat(),
        turningDensity: turning.map((el) => (el.className.includes('--hard') ? 'hard' : 'soft')),
        turningTransform: turning.map((el) => getComputedStyle(el).transform),
        turningClip: turning.map((el) => getComputedStyle(el).clipPath || getComputedStyle(el).webkitClipPath)
      };
    };
  `;

  /** Run one animated turn and keep the frame with the most drawable state.
   *  Sampling one instant is fragile: a 500 ms turn on a busy main thread can be
   *  past its midpoint by the time the sample lands. */
  const SAMPLE = `
    window.__sampleTurn = async (host, flip, ms) => {
      const t0 = performance.now();
      flip.flipNext();
      let peak = null;
      while (performance.now() - t0 < ms) {
        const engine = window.__engine(host);
        const score = engine.shadowClasses.length + engine.turningDensity.length;
        if (!peak || score > peak.score) peak = { score, state: flip.getState(), engine, index: flip.getCurrentPageIndex() };
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { peak, after: { state: flip.getState(), index: flip.getCurrentPageIndex() } };
    };
  `;

  /** A drag that starts 20px inside the fore-edge and moves `steps` times. */
  const DRAG = `
    window.__drag = async (host, flip, steps, dx) => {
      const block = host.querySelector('.stf__block');
      const r = block.getBoundingClientRect();
      const start = { x: r.right - 20, y: r.top + r.height / 2 };
      const fire = (type, x, y) => {
        const target = document.elementFromPoint(x, y) || block;
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }));
      };
      const before = flip.getCurrentPageIndex();
      fire('mousedown', start.x, start.y);
      await new Promise((r2) => setTimeout(r2, 40));
      for (let i = 1; i <= steps; i += 1) {
        fire('mousemove', start.x - i * dx, start.y);
        await new Promise((r2) => setTimeout(r2, 22));
      }
      const folded = { state: flip.getState(), engine: window.__engine(host) };
      fire('mouseup', start.x - steps * dx, start.y);
      await new Promise((r2) => setTimeout(r2, 900));
      return { before, folded, after: { state: flip.getState(), index: flip.getCurrentPageIndex() } };
    };
  `;

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

    const consoleErrors = [];
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) consoleErrors.push(msg);
    });
    await wait(1200);

    js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${consoleErrors.join('\n')}`;
        throw err;
      }
    };
    await js(STAGE_HELPERS);
    await js(DRAG);
    await js(SAMPLE);
    return js;
  }

  test('page turn engine', async (t) => {
    await bootRenderer();
    const b64 = await makePdf();
    const opened = await js(`
      const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));
      window.__pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      window.__host = window.__stage(1200, 800);
      window.__pane = new window.DocumentPane(window.__host, {});
      await window.__pane.open({ book: { id: 1 }, pdf: window.__pdf, page: 1, zoom: 100 });
      return { pages: window.__pdf.numPages, state: window.__pane.flip.getState() };
    `);
    assert.equal(opened.pages, 10, 'fixture parsed');

    await t.test('the engine keeps the original reader contract', async () => {
      const s = await js(`
        const s = window.__pane.flip.getSettings();
        return { size: s.size, drawShadow: s.drawShadow, flippingTime: s.flippingTime,
          showCover: s.showCover, usePortrait: s.usePortrait, maxShadowOpacity: s.maxShadowOpacity,
          swipeDistance: s.swipeDistance, minFlipWidth: s.minFlipWidth, clickEvent: s.clickEvent,
          disableFlipByClick: s.disableFlipByClick, mobileScrollSupport: s.mobileScrollSupport };
      `);
      assert.equal(s.size, 'stretch', 'pages fill the stage');
      assert.equal(s.drawShadow, true, 'page shadows are on');
      assert.equal(s.flippingTime, 500, 'a normal turn takes the original 500 ms');
      assert.equal(s.showCover, false, 'the first leaf is part of a spread, not a lone cover');
      assert.equal(s.usePortrait, false, 'a spread never degrades into a one-page layout');
      assert.equal(s.maxShadowOpacity, 0.7, 'shadow strength is the tuned original');
      assert.equal(s.swipeDistance, 20, 'swipe threshold unchanged');
      assert.equal(s.minFlipWidth, 40, 'drag threshold unchanged');
      assert.equal(s.clickEvent, true, 'click-to-turn is on');
      assert.equal(s.disableFlipByClick, false, 'a click turns the page');
      assert.equal(s.mobileScrollSupport, true, 'touch scrolling still supported');
    });

    await t.test('a spread is two full pages at the document aspect', async () => {
      const g = await js(`
        await new Promise((r) => setTimeout(r, 400));
        const pg = await window.__pdf.getPage(1);
        const vp = pg.getViewport({ scale: 1 });
        const pane = window.__pane;
        const e = window.__engine(window.__host);
        return { orientation: pane.flip.getOrientation(), e, aspect: vp.width / vp.height };
      `);
      assert.equal(g.orientation, 'landscape', 'two leaves side by side');
      assert.ok(g.e.block && g.e.page, 'pages are laid out');
      assert.ok(Math.abs(g.e.page.w - g.e.block.w / 2) <= 1, `a page is half the block (${g.e.page.w} of ${g.e.block.w})`);
      const pageAspect = g.e.page.w / g.e.page.h;
      assert.ok(Math.abs(pageAspect - g.aspect) < 0.02, `page aspect matches the PDF (${pageAspect.toFixed(3)} vs ${g.aspect.toFixed(3)})`);
    });

    await t.test('a turn bends a soft leaf and draws both shadows', async () => {
      const mid = await js(`
        const pane = window.__pane;
        await pane.goToPage(2);
        await new Promise((r) => setTimeout(r, 600));
        const before = pane.flip.getCurrentPageIndex();
        const run = await window.__sampleTurn(window.__host, pane.flip, 800);
        return { before, state: run.peak.state, engine: run.peak.engine, after: run.after };
      `);
      assert.equal(mid.state, 'flipping', 'the engine is animating');
      assert.ok(mid.engine.turningDensity.includes('soft'), `the moving leaf is soft, not a hard rotation (${mid.engine.turningDensity})`);
      assert.ok(mid.engine.shadowClasses.includes('stf__outerShadow'), 'outer shadow is drawn');
      assert.ok(mid.engine.shadowClasses.includes('stf__innerShadow'), 'inner shadow is drawn');
      assert.ok(!mid.engine.shadowClasses.includes('stf__hardShadow'), 'no rigid hard-page shadow');
      assert.ok(mid.engine.shadowGradients.some((g) => /rgba\(0, 0, 0, 0\.\d+\)/.test(g)), 'shadows are gradients, not flat boxes');
      assert.ok(mid.engine.turningTransform.some((m) => m && m !== 'none'), 'the leaf is transformed while turning');
      assert.ok(mid.engine.turningClip.some((c) => c && c.includes('polygon')), 'the leaf is clipped along the fold');

      assert.equal(mid.after.state, 'read', 'the turn settles');
      assert.ok(mid.after.index > mid.before, 'the forward turn advances the spread');
      const settled = await js(`
        return { shadows: window.__engine(window.__host).shadowClasses };
      `);
      assert.deepEqual(settled.shadows, [], 'shadows are cleared once the page is at rest');
    });

    await t.test('the very first leaf turns as a soft page', async () => {
      const first = await js(`
        const pane = window.__pane;
        await pane.goToPage(0);
        await new Promise((r) => setTimeout(r, 600));
        const before = pane.flip.getCurrentPageIndex();
        const run = await window.__sampleTurn(window.__host, pane.flip, 800);
        return { before, state: run.peak.state, engine: run.peak.engine };
      `);
      assert.equal(first.before, 0, 'the reader is on the first spread');
      assert.equal(first.state, 'flipping', 'the first leaf is animating');
      assert.ok(first.engine.turningDensity.includes('soft'), `the first turn bends a soft leaf (${first.engine.turningDensity})`);
      assert.ok(!first.engine.shadowClasses.includes('stf__hardShadow'), 'a cover-style hard shadow is not used');
    });

    await t.test('dragging folds the leaf continuously and springs back when released early', async () => {
      const early = await js(`
        const pane = window.__pane;
        await pane.goToPage(4);
        await new Promise((r) => setTimeout(r, 600));
        return window.__drag(window.__host, pane.flip, 4, 22);
      `);
      assert.equal(early.folded.state, 'user_fold', 'the leaf follows the pointer');
      assert.ok(early.folded.engine.turningDensity.length >= 1, 'a leaf is being folded');
      assert.ok(early.folded.engine.turningDensity.includes('soft'), 'the folding leaf is soft');
      assert.ok(early.folded.engine.shadowClasses.length >= 1, 'the fold casts a shadow while dragging');
      assert.equal(early.after.state, 'read', 'the engine returns to rest');
      assert.equal(early.after.index, early.before, 'a short drag springs back to the same spread');

      const done = await js(`
        const pane = window.__pane;
        return window.__drag(window.__host, pane.flip, 14, 40);
      `);
      assert.equal(done.folded.state, 'user_fold', 'a long drag folds the leaf');
      assert.ok(done.after.index > done.before, `a long drag completes the turn (${done.before} -> ${done.after.index})`);
    });

    await t.test('single mode is a one-page portrait surface', async () => {
      const single = await js(`
        const pane = window.__pane;
        pane.setViewMode('single');
        await new Promise((r) => setTimeout(r, 600));
        const e = window.__engine(window.__host);
        return { orientation: pane.flip.getOrientation(), usePortrait: pane.flip.getSettings().usePortrait, e };
      `);
      assert.equal(single.orientation, 'portrait', 'one page at a time');
      assert.equal(single.usePortrait, true, 'portrait layout is allowed in this mode only');
      assert.ok(Math.abs(single.e.page.w - single.e.block.w) <= 1, 'the page fills the block');

      const back = await js(`
        window.__pane.setViewMode('book');
        await new Promise((r) => setTimeout(r, 500));
        return { orientation: window.__pane.flip.getOrientation(), usePortrait: window.__pane.flip.getSettings().usePortrait };
      `);
      assert.equal(back.orientation, 'landscape', 'book mode is a spread again');
      assert.equal(back.usePortrait, false, 'and portrait is disallowed again');
    });

    await t.test('two panes turn independently', async () => {
      const split = await js(`
        const hostB = window.__stage(700, 800);
        const paneB = new window.DocumentPane(hostB, {});
        window.__hostB = hostB;
        window.__paneB = paneB;
        await paneB.open({ book: { id: 1 }, pdf: window.__pdf, page: 5, zoom: 100 });
        window.__pane.goToPage(0);
        await new Promise((r) => setTimeout(r, 300));
        window.__paneB.flip.flipNext();
        await new Promise((r) => setTimeout(r, 800));
        return {
          a: { index: window.__pane.flip.getCurrentPageIndex(), orientation: window.__pane.flip.getOrientation() },
          b: { index: paneB.flip.getCurrentPageIndex(), orientation: paneB.flip.getOrientation() },
          aShadows: window.__engine(window.__host).shadowClasses.length,
          bShadows: window.__engine(hostB).shadowClasses.length
        };
      `);
      assert.ok(split.b.index > 4, 'the second pane turned its own page');
      assert.equal(split.a.index, 0, 'the first pane did not move with it');
      assert.equal(split.a.orientation, 'landscape', 'a narrow pane is still a spread');
      assert.equal(split.aShadows, 0, 'no animation state leaks between panes');
    });

    await t.test('closing a pane stops the engine and removes its surface', async () => {
      const closed = await js(`
        const pane = window.__paneB;
        const host = window.__hostB;
        pane.close();
        const survivors = host.querySelectorAll('.stf__block, .stf__item, .stf__outerShadow').length;
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10 }));
        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 10, clientY: 10 }));
        await new Promise((r) => setTimeout(r, 200));
        return { flip: pane.flip, survivors, live: host.querySelectorAll('.stf__block').length,
          firstPaneBlock: window.__host.querySelectorAll('.stf__block').length };
      `);
      assert.equal(closed.flip, null, 'the engine instance is dropped');
      assert.equal(closed.survivors, 0, 'its DOM is gone');
      assert.equal(closed.live, 0, 'the closed pane listens for nothing');
      assert.equal(closed.firstPaneBlock, 1, 'the other pane is untouched');
    });

    // A visual record of the turn, for review rather than assertion.
    const shotDir = path.join(ROOT, 'shots');
    fs.mkdirSync(shotDir, { recursive: true });
    await js(`
      window.__host.classList.add('is-probe');
      window.__paneB && window.__hostB.remove();
      window.__pane.goToPage(2);
      await new Promise((r) => setTimeout(r, 500));
      window.__pane.flip.flipNext();
      await new Promise((r) => setTimeout(r, 170));
      return true;
    `);
    fs.writeFileSync(path.join(shotDir, 'pageturn-mid.png'), (await win.webContents.capturePage()).toPNG());
  });

  test.after(() => {
    if (!win) return;
    win.destroy();
    fs.rmSync(userData, { recursive: true, force: true });
  });
}
