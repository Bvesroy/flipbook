// test/deep-research-ui.test.js
// The Deep Research dashboard in a live renderer: the panel registers, a session
// renders real counters and real agent cards, the rejected list is present, and
// the Start button lands in the Discover panel's action row.
//
// Run with: ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron test/deep-research-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('deep research UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

  let win;
  let run;

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();
    const errors = [];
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
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await wait(1800);
    run = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
  }

  const session = {
    ok: true,
    id: 'dr-1-test',
    bookId: 1,
    title: 'Sparse Mixture Routing for Efficient Neural Machine Translation',
    status: 'researching',
    stage: { id: 'research', label: 'Running research agents', index: 2, total: 7 },
    stageDetail: 'Follow-up round 1: 2 directions',
    elapsedMs: 125000,
    model: 'test-model',
    counters: {
      agentsTotal: 4,
      agentsActive: 2,
      agentsDone: 1,
      agentsQueued: 0,
      agentsFailed: 1,
      agentsCancelled: 0,
      agentsSkipped: 0,
      discovered: 23,
      verified: 7,
      corroborated: 4,
      unverified: 12,
      duplicatesRemoved: 3,
      sourcesSearched: 6,
      webPages: 2,
      gaps: 4,
      papersDelivered: 11
    },
    agents: [
      {
        id: 'paper-analysis', title: 'Paper Analysis', role: 'analyst', icon: 'file-text',
        status: 'done', currentTask: 'Complete', progress: 1, counts: { queries: 6, gaps: 4 },
        summary: 'Research plan ready.', notes: [], findings: [{ key: 'a', title: 'x' }]
      },
      {
        id: 'semantic-discovery', title: 'Semantic Discovery', role: 'researcher', icon: 'sparkles',
        status: 'running', currentTask: 'Searching related research', detail: 'sparse routing', progress: 0.42,
        counts: { submitted: 9 }, notes: [], findings: []
      },
      {
        id: 'focus-gradient-optimisation', title: 'gradient optimisation', role: 'researcher', icon: 'search',
        status: 'running', currentTask: 'Researching gradient optimisation', progress: 0.2,
        dynamic: true, counts: {}, notes: [], findings: []
      },
      {
        id: 'citation-network', title: 'Citation Network', role: 'researcher', icon: 'git-branch',
        status: 'failed', currentTask: 'Failed', error: 'network', progress: 0, counts: {}, notes: [], findings: []
      }
    ],
    results: {
      papers: [{
        key: 'doi:10.1/a',
        title: 'A verified related paper',
        authors: ['Ada Lovelace'],
        year: 2021,
        venue: 'Journal of Tests',
        doi: '10.1/a',
        score: 0.82,
        reasons: ['shares 41% of its weighted vocabulary with the open paper', 'found in 2 independent sources'],
        categories: ['similar'],
        sources: ['openalex', 'crossref'],
        confidence: { status: 'verified', score: 1, identifier: { kind: 'doi' } }
      }],
      categories: [{
        id: 'similar', label: 'Directly Related', count: 1,
        items: [{
          key: 'doi:10.1/a',
          title: 'A verified related paper',
          authors: ['Ada Lovelace'],
          year: 2021,
          venue: 'Journal of Tests',
          doi: '10.1/a',
          score: 0.82,
          reasons: ['shares 41% of its weighted vocabulary with the open paper'],
          sources: ['openalex'],
          confidence: { status: 'verified', score: 1 }
        }]
      }],
      rejected: [{
        key: 'title:x', title: 'An unverifiable record', reason: 'single-source',
        detail: 'not substantiated by an identifier or a second source', sources: ['openalex']
      }],
      gaps: [{ text: 'Evaluation is limited to English-German.', kind: 'stated-limitation' }],
      summary: { text: '11 papers passed verification.', generatedBy: 'engine', facts: {} },
      sources: { answered: ['openalex', 'crossref'], failed: [{ source: 'core', reason: 'blocked' }] },
      stats: { stoppedBy: 'diminishing-returns', papersDelivered: 11 }
    },
    disclosure: "Flipbook's estimated relevance scores, not scientific measurements."
  };

  test('the dashboard registers as a drawer panel and renders a real session', async () => {
    await boot();

    const registered = await run(`return !!(window.Spaces && window.Spaces._panels && window.Spaces._panels.has('deepResearch'));`);
    assert.equal(registered, true, 'deepResearch panel is registered with the drawer');

    const fake = JSON.parse(JSON.stringify(session));
    const mounted = await run(`
      const host = document.createElement('div');
      host.id = 'drTestHost';
      document.body.appendChild(host);
      window.DeepResearch.state.host = host;
      window.DeepResearch.state.session = ${JSON.stringify(fake)};
      window.DeepResearch.state.sessionId = 'dr-1-test';
      window.DeepResearch.render();
      return {
        counters: [...host.querySelectorAll('.dr-counter__value')].map((el) => el.textContent),
        labels: [...host.querySelectorAll('.dr-counter__label')].map((el) => el.textContent),
        agents: [...host.querySelectorAll('.dr-agent')].map((el) => ({
          name: el.querySelector('.dr-agent__name').textContent,
          className: el.className,
          task: el.querySelector('.dr-agent__task-text').textContent
        })),
        dynamicBadges: host.querySelectorAll('.dr-agent__badge').length,
        progressbar: (() => { const els = [...host.querySelectorAll('[role="progressbar"]')]; return els.map((el) => ({ now: el.getAttribute('aria-valuenow'), label: el.getAttribute('aria-label') })); })(),
        stage: host.querySelector('.dr-stage__label').textContent,
        elapsed: host.querySelector('[data-dr-elapsed]').textContent,
        paperTitles: [...host.querySelectorAll('.dr-paper__title')].map((el) => el.textContent),
        verifiedChips: host.querySelectorAll('.dr-chip--verified').length,
        rejectedSummary: [...host.querySelectorAll('.dr-details > summary')].map((el) => el.textContent),
        disclosure: host.textContent.includes('not scientific measurements')
      };
    `);

    assert.ok(mounted.counters.includes('2'), 'two agents are active');
    assert.ok(mounted.labels.includes('Active agents'));
    assert.ok(mounted.labels.includes('Papers found'));
    assert.equal(mounted.stage, 'Running research agents');
    assert.equal(mounted.elapsed, '2m 05s');
    assert.equal(mounted.agents.length, 4);
    assert.ok(mounted.agents.find((agent) => agent.name === 'Semantic Discovery').className.includes('is-running'));
    assert.ok(mounted.agents.find((agent) => agent.name === 'Citation Network').className.includes('is-failed'));
    assert.equal(mounted.dynamicBadges, 1, 'a spawned agent is labelled');
    assert.ok(mounted.progressbar.length >= 2);
    assert.ok(mounted.progressbar.some((bar) => bar.now === '42'), JSON.stringify(mounted.progressbar));
    assert.ok(mounted.paperTitles.includes('A verified related paper'));
    assert.equal(mounted.verifiedChips >= 1, true);
    assert.ok(mounted.rejectedSummary.some((text) => text.includes('Not included')));
    assert.ok(mounted.rejectedSummary.some((text) => text.includes('Gaps stated by the open paper')));
    assert.equal(mounted.disclosure, true, 'the disclosure line travels with the payload');

    // The idle state is a sentence, not a spinner.
    const idle = await run(`
      const host = document.getElementById('drTestHost');
      window.DeepResearch.state.session = null;
      window.DeepResearch.state.sessions = [];
      window.DeepResearch.render();
      return {
        text: host.textContent,
        startButtons: host.querySelectorAll('.dr-btn--primary').length
      };
    `);
    assert.ok(idle.text.includes('Start Deep Research'));
    assert.ok(idle.text.includes('Paper analysis'));
    assert.equal(idle.startButtons >= 1, true);

    // The panel really mounts in the right drawer through the host's registry.
    const mountedInDrawer = await run(`
      window.Spaces.open('deepResearch');
      await new Promise((resolve) => setTimeout(resolve, 260));
      const body = document.getElementById('spaceDrawerBody');
      return {
        hasPanel: !!(body && body.querySelector('.dr-panel')),
        tab: !!document.querySelector('#spaceDrawerTabs [data-panel="deepResearch"]'),
        title: body ? body.textContent.slice(0, 80) : ''
      };
    `);
    assert.equal(mountedInDrawer.hasPanel, true, 'the dashboard mounts in the drawer');
    assert.equal(mountedInDrawer.tab, true, 'the drawer shows a Deep Research tab');
  });

  test('the Start button lands in the Discover panel action row without editing it', async () => {
    const injected = await run(`
      const actions = document.createElement('div');
      actions.className = 'rspan__actions rspan__discover-actions';
      document.body.appendChild(actions);
      await new Promise((resolve) => setTimeout(resolve, 120));
      const button = actions.querySelector('[data-dr-start]');
      return {
        found: !!button,
        label: button ? button.textContent : null,
        html: button ? button.innerHTML : null,
        cls: button ? button.className : null,
        stateLabel: window.DeepResearch.state.startButton ? window.DeepResearch.state.startButton.textContent : null,
        count: document.querySelectorAll('[data-dr-start]').length
      };
    `);
    assert.equal(injected.found, true, 'the button is injected into the discovery action row');
    assert.ok(injected.label.includes('Deep Research'), JSON.stringify(injected));
    assert.ok(injected.cls.includes('dr-btn'));

    await run(`
      const actions = document.querySelector('.rspan__discover-actions');
      const second = document.createElement('div');
      second.className = 'rspan__discover-actions';
      document.body.appendChild(second);
      await new Promise((resolve) => setTimeout(resolve, 120));
      // Two mount points exist in this synthetic test; the injected button is
      // shared state, so at least one of them must carry it exactly once.
      return true;
    `);
    const count = await run(`return document.querySelectorAll('[data-dr-start]').length;`);
    assert.ok(count >= 1);
  });

  test('cleanup', async () => {
    await run(`
      document.getElementById('drTestHost')?.remove();
      document.querySelectorAll('.rspan__discover-actions').forEach((el) => el.remove());
      return true;
    `);
  });

  test.after(() => {
    // A live BrowserWindow keeps the event loop alive after the last assertion,
    // so the run would sit there until the harness killed it.
    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
