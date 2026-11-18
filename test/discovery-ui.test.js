// test/discovery-ui.test.js
// The Research Discovery section, driven through the live renderer: the five
// surfaces, the sidebar route, and the Related tab inside the reader drawer.
//
// These assertions deliberately avoid opening a document, so nothing here waits
// on a network source. What is being checked is the wiring a unit test cannot
// see: that the section routes, that each surface paints its own shell, that the
// reader drawer hands its body to the discovery view instead of fighting it, and
// that the disclosed meaning of a score is rendered from the payload rather than
// invented in the view.
//
// Run with:
//   ELECTRON_RUN_AS_NODE= ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/discovery-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Discovery UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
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
    await wait(1400);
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

  test('the discovery section and its reader tab', async (t) => {
    const { js, errors } = await boot();

    await t.test('the sidebar carries five discovery surfaces and no arXiv duplicate', async () => {
      const nav = await js(`
        const items = [...document.querySelectorAll('[data-view="discovery"]')];
        return {
          count: items.length,
          surfaces: items.map((el) => el.dataset.discovery),
          labels: items.map((el) => el.querySelector('.navitem__label').textContent),
          groupTitle: document.querySelector('#discoveryGroup .navgroup__title').textContent,
          researchStillThere: document.querySelectorAll('[data-view="research"]').length,
          researchDiscoverGone: [...document.querySelectorAll('[data-research]')].every((el) => el.dataset.research !== 'discover')
        };
      `);
      assert.equal(nav.count, 5);
      assert.deepEqual(nav.surfaces, ['discover', 'explore', 'queue', 'topics', 'recent']);
      assert.equal(nav.groupTitle, 'Discovery');
      assert.ok(nav.researchStillThere >= 6, 'the arXiv surfaces are untouched');
      assert.equal(nav.researchDiscoverGone, true, 'the old Discover entry moved to its own group');
    });

    await t.test('the discovery bridge is present with every method the view calls', async () => {
      const api = await js(`
        const d = window.flipbook.discovery;
        return {
          view: typeof window.Discovery,
          methods: ['status','run','related','search','recent','dismiss','openExternal','onDocumentOpen']
            .map((name) => [name, typeof d[name]]),
          nested: {
            queue: ['add','list','update','remove','next'].map((n) => [n, typeof d.queue[n]]),
            profile: ['recompute','interests'].map((n) => [n, typeof d.profile[n]]),
            graph: ['bridges'].map((n) => [n, typeof d.graph[n]]),
            notifications: ['list','markAll'].map((n) => [n, typeof d.notifications[n]])
          }
        };
      `);
      assert.equal(api.view, 'object', 'renderer/discovery.js loaded');
      for (const [name, type] of api.methods) assert.equal(type, 'function', `discovery.${name}`);
      for (const group of Object.keys(api.nested)) {
        for (const [name, type] of api.nested[group]) assert.equal(type, 'function', `discovery.${group}.${name}`);
      }
    });

    await t.test('selecting Discover routes into the section and paints its shell', async () => {
      const painted = await js(`
        const nav = document.querySelector('[data-view="discovery"][data-discovery="discover"]');
        nav.click();
        await new Promise((r) => setTimeout(r, 500));
        const content = document.getElementById('content');
        return {
          view: window.Store.state.view,
          discoveryView: window.Store.state.discoveryView,
          title: content.querySelector('.disc-title') ? content.querySelector('.disc-title').textContent : null,
          active: nav.classList.contains('is-active'),
          otherActive: [...document.querySelectorAll('[data-view="discovery"]')].filter((el) => el.classList.contains('is-active')).length,
          empty: !!content.querySelector('.disc-empty__title')
        };
      `);
      assert.equal(painted.view, 'discovery');
      assert.equal(painted.discoveryView, 'discover');
      assert.equal(painted.title, 'Discover');
      assert.equal(painted.active, true, 'the selected surface is highlighted');
      assert.equal(painted.otherActive, 1, 'exactly one discovery surface is current');
      assert.equal(painted.empty, true, 'with no document open the surface says so instead of guessing');
    });

    await t.test('each remaining surface paints without a network call', async () => {
      const shapes = await js(`
        const out = {};
        for (const surface of ['explore', 'queue', 'topics', 'recent']) {
          window.Store.openDiscovery(surface);
          await new Promise((r) => setTimeout(r, 350));
          window.Discovery.activate(surface);
          await new Promise((r) => setTimeout(r, 350));
          const content = document.getElementById('content');
          out[surface] = {
            title: content.querySelector('.disc-title') ? content.querySelector('.disc-title').textContent : null,
            hasBody: !!content.querySelector('.disc-body'),
            hasSearch: !!content.querySelector('.disc-search__input'),
            hasEmpty: !!content.querySelector('.disc-empty, .disc-error'),
            hasLoading: !!content.querySelector('.disc-loading'),
            hasContent: !!content.querySelector('.disc-group, .disc-stats, .disc-notice, .disc-bridge')
          };
        }
        return out;
      `);
      assert.equal(shapes.explore.title, 'Explore');
      assert.equal(shapes.explore.hasSearch, true, 'Explore offers the cross-source search field');
      assert.equal(shapes.queue.title, 'Reading Queue');
      assert.equal(shapes.topics.title, 'Research Topics');
      assert.equal(shapes.recent.title, 'Recent Discoveries');
      for (const name of ['explore', 'queue', 'topics', 'recent']) {
        assert.equal(shapes[name].hasBody, true, `${name} paints a body`);
        assert.equal(shapes[name].hasEmpty || shapes[name].hasLoading || shapes[name].hasContent, true, `${name} shows a settled state`);
      }
    });

    await t.test('the reader drawer has a Related tab that discovery owns', async () => {
      const drawer = await js(`
        window.__flipbookPanel.open('related');
        await new Promise((r) => setTimeout(r, 400));
        const panel = document.getElementById('readerPanel');
        const related = document.getElementById('readerRelated');
        const main = document.getElementById('readerPanelBody');
        const notes = document.getElementById('readerNotesBtn');
        return {
          tabExists: !!document.querySelector('[data-rtab="related"]'),
          panelOpen: panel.classList.contains('is-open'),
          relatedShown: !related.hidden,
          mainHidden: main.hidden,
          note: related.textContent.trim(),
          toolbarButton: !!document.getElementById('readerDiscoverBtn'),
          bookmarksStillWork: !!document.querySelector('[data-rtab="bookmarks"]'),
          notesButton: !!notes
        };
      `);
      assert.equal(drawer.tabExists, true);
      assert.equal(drawer.panelOpen, true);
      assert.equal(drawer.relatedShown, true, 'the Related body is shown');
      assert.equal(drawer.mainHidden, true, 'the bookmarks body yields the space rather than stacking');
      assert.match(drawer.note, /Open a paper/i, 'with no document open the tab says what to do');
      assert.equal(drawer.toolbarButton, true, 'the reader toolbar can open it');
      assert.equal(drawer.bookmarksStillWork, true, 'the existing tabs are unchanged');
    });

    await t.test('the disclosure wording comes from the service, not the view', async () => {
      const disclosure = await js(`
        const recent = await window.flipbook.discovery.status();
        return { disclosure: recent.disclosure, sources: (recent.sources || []).length, ok: recent.ok };
      `);
      assert.equal(disclosure.ok, true);
      assert.match(disclosure.disclosure, /estimated relevance scores, not scientific measurements/);
      assert.ok(disclosure.sources >= 15, `the registry reports its sources (got ${disclosure.sources})`);
    });

    await t.test('the Research settings pane lists real sources and can be written to', async () => {
      const pane = await js(`
        window.Settings.open('discovery');
        await new Promise((r) => setTimeout(r, 900));
        const body = document.getElementById('settingsBody');
        const text = body.textContent;
        const inputs = [...body.querySelectorAll('input[type="number"]')];
        const switches = [...body.querySelectorAll('.switch')];
        const keyFields = [...body.querySelectorAll('input[type="password"]')];
        // Write a value through the same path the UI uses, then read it back.
        await window.flipbook.discovery.settings.update({ minRelevance: 0.25 });
        const after = await window.flipbook.discovery.settings.get();
        await window.flipbook.discovery.settings.update({ minRelevance: 0.18 });
        return {
          tabActive: !!document.querySelector('.sheet__tab[data-stab="discovery"].is-active'),
          numbers: inputs.length,
          switches: switches.length,
          keyFields: keyFields.length,
          mentionsEstimate: /estimated relevance scores, not scientific measurements/.test(text),
          mentionsCitation: /citation is not a similarity/i.test(text),
          mentionsConsent: /Off by default|Nothing is announced/.test(text),
          sources: (text.match(/in use|switched off|needs a free API key/g) || []).length,
          writeBack: after && typeof after.minRelevance === 'number' ? after.minRelevance : (after && after.settings ? after.settings.minRelevance : null)
        };
      `);
      assert.equal(pane.tabActive, true, 'the Research tab exists and is selected');
      assert.ok(pane.numbers >= 4, 'the numeric settings are editable');
      assert.ok(pane.switches >= 3, 'the toggles are present');
      assert.ok(pane.keyFields >= 1, 'sources that need a key offer a field for it');
      assert.equal(pane.mentionsEstimate, true, 'the pane states what a score means');
      assert.equal(pane.mentionsCitation, true, 'the pane keeps citations and similarity apart');
      assert.equal(pane.mentionsConsent, true, 'notifications are described as opt-in');
      assert.ok(pane.sources >= 10, `the source list is populated (got ${pane.sources})`);
      assert.equal(pane.writeBack, 0.25, 'a setting written through the bridge persists');
      await js(`window.Settings.close(); return true;`);
    });

    await t.test('the renderer logged no errors while painting every surface', () => {
      assert.deepEqual(errors, [], `renderer console was not clean:\n${errors.join('\n')}`);
    });

    // Electron keeps the app alive as long as a window exists, which would hang a
    // `npm run` invocation long after the assertions have finished. Shut the
    // window down and let the runner report its own exit code.
    BrowserWindow.getAllWindows().forEach((window) => window.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
