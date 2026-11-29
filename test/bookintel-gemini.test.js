'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const { createBookIntelGemini, extractJson } = require(path.join(ROOT, 'main', 'bookintel', 'gemini.js'));
const { createBookIntelStore } = require(path.join(ROOT, 'main', 'bookintel', 'store.js'));
const { registerBookIntelIpc } = require(path.join(ROOT, 'main', 'bookintel', 'ipc.js'));
const { SETTINGS_KEY } = require(path.join(ROOT, 'main', 'ai', 'config.js'));
const { AI_ERROR } = require(path.join(ROOT, 'main', 'ai', 'contracts.js'));

function makeGeminiFetch(responseText, status = 200) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
    if (status >= 400) {
      return {
        ok: false,
        status,
        text: async () => JSON.stringify({ error: { message: responseText || `HTTP ${status}` } }),
        json: async () => ({ error: { message: responseText || `HTTP ${status}` } })
      };
    }
    const payload = {
      candidates: [{ content: { parts: [{ text: responseText }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 }
    };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload
    };
  };
  return { fetchImpl, calls };
}

function makeFakeCreds(map = {}, backend = 'keychain') {
  return {
    get: async (id) => map[id] || null,
    describe: async (id) => ({ configured: Boolean(map[id]), backend })
  };
}

// ---------------------------------------------------------------------------
// 1. Key resolution & getGeminiStatus()
// ---------------------------------------------------------------------------

test('getGeminiStatus resolves key from credential store and model from library_state', async () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE library_state (key TEXT PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO library_state (key, value) VALUES (?, ?)').run(
    SETTINGS_KEY,
    JSON.stringify({ providers: { gemini: { model: 'gemini-2.5-pro', enabled: true } } })
  );

  try {
    const gemini = createBookIntelGemini({
      db,
      credentials: makeFakeCreds({ gemini: 'AIza-test-keychain-secret' }, 'keychain'),
      env: {}
    });
    const status = await gemini.getGeminiStatus();
    assert.equal(status.configured, true);
    assert.equal(status.model, 'gemini-2.5-pro');
    assert.equal(status.source, 'keychain');
    assert.equal(status.enabled, true);
  } finally {
    db.close();
  }
});

test('getGeminiStatus falls back to GEMINI_API_KEY / GOOGLE_API_KEY env and default model', async () => {
  const g1 = createBookIntelGemini({
    credentials: makeFakeCreds({}),
    aiService: { getSettings: () => ({ providers: { gemini: { model: '', enabled: true } } }) },
    env: { GEMINI_API_KEY: 'AIza-env-1', GEMINI_MODEL: 'gemini-2.0-flash' }
  });
  const s1 = await g1.getGeminiStatus();
  assert.equal(s1.configured, true);
  assert.equal(s1.source, 'env');
  assert.equal(s1.model, 'gemini-2.0-flash');

  const g2 = createBookIntelGemini({
    credentials: makeFakeCreds({}),
    env: { GOOGLE_API_KEY: 'AIza-env-2' }
  });
  const s2 = await g2.getGeminiStatus();
  assert.equal(s2.configured, true);
  assert.equal(s2.source, 'env');
  assert.equal(s2.model, 'gemini-2.5-flash');

  const gNone = createBookIntelGemini({
    credentials: makeFakeCreds({}),
    env: {}
  });
  const sNone = await gNone.getGeminiStatus();
  assert.equal(sNone.configured, false);
  assert.equal(sNone.source, 'none');
  assert.equal(sNone.model, 'gemini-2.5-flash');
});

// ---------------------------------------------------------------------------
// 2. generateJSON parsing & graceful error handling
// ---------------------------------------------------------------------------

test('generateJSON returns structured needsKey error when API key is missing', async () => {
  const gemini = createBookIntelGemini({
    credentials: makeFakeCreds({}),
    env: {}
  });
  const res = await gemini.generateJSON({ prompt: 'Summarize this book.' });
  assert.equal(res.ok, false);
  assert.equal(res.needsKey, true);
  assert.equal(res.code, AI_ERROR.NO_CREDENTIAL);
  assert.match(res.error, /key/i);
});

test('generateJSON extracts JSON from markdown fences, prose, and trailing commas', async () => {
  const fenced = 'Here is the result:\n```json\n{"summary":"Great book","themes":["a","b",]}\n```\nDone.';
  const { fetchImpl, calls } = makeGeminiFetch(fenced);
  const gemini = createBookIntelGemini({
    credentials: makeFakeCreds({ gemini: 'AIza-mock-key' }),
    fetchImpl,
    env: {}
  });

  const res = await gemini.generateJSON({ prompt: 'Profile', schemaHint: '{"summary":"string"}' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data, { summary: 'Great book', themes: ['a', 'b'] });
  assert.equal(calls.length, 1);
});

test('generateJSON handles unparseable text and HTTP 401/403 with secret redaction', async () => {
  const badJsonFetch = makeGeminiFetch('Not JSON at all, sorry.');
  const gBad = createBookIntelGemini({
    credentials: makeFakeCreds({ gemini: 'AIza-secret-123' }),
    fetchImpl: badJsonFetch.fetchImpl,
    env: {}
  });
  const rBad = await gBad.generateJSON({ prompt: 'Return JSON' });
  assert.equal(rBad.ok, false);
  assert.equal(rBad.code, AI_ERROR.BAD_RESPONSE);
  assert.equal(rBad.needsKey, false);

  const authErrFetch = makeGeminiFetch('API key AIza-secret-123 is invalid', 403);
  const gAuth = createBookIntelGemini({
    credentials: makeFakeCreds({ gemini: 'AIza-secret-123' }),
    fetchImpl: authErrFetch.fetchImpl,
    env: {}
  });
  const rAuth = await gAuth.generateJSON({ prompt: 'Return JSON' });
  assert.equal(rAuth.ok, false);
  assert.equal(rAuth.needsKey, true);
  assert.ok(!rAuth.error.includes('AIza-secret-123'), 'API key must be redacted from error');
});

test('extractJson handles nested objects and arrays', () => {
  assert.deepEqual(extractJson('prefix {"a":{"b":[1,2]}} suffix'), { a: { b: [1, 2] } });
  assert.deepEqual(extractJson('```json\n[{"front":"Q","back":"A"}]\n```'), [{ front: 'Q', back: 'A' }]);
  assert.equal(extractJson('plain text'), null);
});

// ---------------------------------------------------------------------------
// 3. bookintel:gemini-* IPC handlers & preload.js bindings
// ---------------------------------------------------------------------------

test('all bookintel:gemini-* IPC handlers work and cache results in bi_cache', async () => {
  const db = new Database(':memory:');
  const store = createBookIntelStore({ db });
  const doc = store.upsertDocument({
    bookId: 1,
    docType: 'textbook',
    metadata: { title: 'Test Systems Book', author: 'A. Author' }
  });
  db.prepare('INSERT INTO bi_passages (document_id, page, text) VALUES (?, ?, ?)').run(
    doc.id, 1, 'Systems architecture relies on clear boundaries and contracts.'
  );
  db.prepare('INSERT INTO bi_passages (document_id, page, text) VALUES (?, ?, ?)').run(
    doc.id, 2, 'Caching reduces redundant network requests.'
  );

  let fetchCount = 0;
  const gemini = createBookIntelGemini({
    db,
    credentials: makeFakeCreds({ gemini: 'AIza-ipc-key' }),
    fetchImpl: async (_url, opts) => {
      fetchCount += 1;
      const body = JSON.parse(opts.body);
      const sys = body.systemInstruction ? body.systemInstruction.parts[0].text : '';
      let data;
      if (sys.includes('structured profile')) {
        data = {
          summary: 'A concise systems overview.',
          themes: ['Modularity', 'Caching'],
          difficulty: 'intermediate',
          targetAudience: 'Engineers',
          takeaways: ['Keep boundaries clean'],
          keyConcepts: ['IPC', 'SQLite'],
          docType: 'textbook'
        };
      } else if (sys.includes('Answer the reader')) {
        data = {
          answer: 'Systems rely on clear boundaries [P1].',
          citations: [{ ref: 'P1', page: 1, note: 'Boundaries' }],
          followUpQuestions: ['How does caching help?']
        };
      } else if (sys.includes('equation or figure')) {
        data = {
          explanation: 'Mass-energy equivalence.',
          intuition: 'Mass and energy are interconvertible.',
          elements: [{ symbolOrPart: 'E', meaning: 'Energy' }],
          significance: 'Foundational physics.'
        };
      } else if (sys.includes('Explain the given passage')) {
        data = {
          explanation: 'Plain explanation of the passage.',
          keyTerms: [{ term: 'Boundary', meaning: 'Interface contract' }],
          takeaways: ['Separation of concerns']
        };
      } else if (sys.includes('flashcards')) {
        data = {
          cards: [{ front: 'What reduces redundant requests?', back: 'Caching', topic: 'Perf', difficulty: 'easy' }]
        };
      } else {
        data = {
          synthesis: 'Both works emphasize structure.',
          commonThemes: ['Architecture'],
          contrasts: ['Scope differs'],
          connections: [{ from: 'Book A', to: 'Book B', relationship: 'Builds on' }],
          readingOrder: [{ title: 'Test Systems Book', reason: 'Foundation' }]
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }]
        })
      };
    },
    env: {}
  });

  const handlers = new Map();
  const mockIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn);
    }
  };
  const mockKernel = {
    store,
    gemini,
    services: { gemini }
  };

  try {
    registerBookIntelIpc({ ipcMain: mockIpcMain, kernel: mockKernel });

    const expectedChannels = [
      'bookintel:gemini-status',
      'bookintel:gemini-profile',
      'bookintel:gemini-ask',
      'bookintel:gemini-explain',
      'bookintel:gemini-synthesize',
      'bookintel:gemini-study-cards',
      'bookintel:gemini-compare'
    ];
    for (const ch of expectedChannels) {
      assert.ok(handlers.has(ch), `Missing IPC handler: ${ch}`);
    }

    const call = (ch, ...args) => handlers.get(ch)({}, ...args);

    const st = await call('bookintel:gemini-status');
    assert.equal(st.ok, true);
    assert.equal(st.data.configured, true);

    const prof1 = await call('bookintel:gemini-profile', 1);
    assert.equal(prof1.ok, true);
    assert.equal(prof1.data.ok, true);
    assert.equal(prof1.data.profile.summary, 'A concise systems overview.');
    const callsAfterProf1 = fetchCount;

    const profCached = await call('bookintel:gemini-profile', 1);
    assert.equal(profCached.data.cached, true);
    assert.equal(fetchCount, callsAfterProf1, 'Cached profile should not call fetch');

    const askRes = await call('bookintel:gemini-ask', { bookId: 1, question: 'Why boundaries?' });
    assert.equal(askRes.ok, true);
    assert.equal(askRes.data.ok, true);
    assert.match(askRes.data.answer, /boundaries/i);

    const expPassage = await call('bookintel:gemini-explain', {
      type: 'passage',
      text: 'Caching reduces redundant network requests.',
      bookId: 1
    });
    assert.equal(expPassage.ok, true);
    assert.equal(expPassage.data.ok, true);
    assert.equal(expPassage.data.explanation, 'Plain explanation of the passage.');

    const expEq = await call('bookintel:gemini-explain', {
      type: 'equation',
      item: { latex: 'E = mc^2' },
      bookId: 1
    });
    assert.equal(expEq.ok, true);
    assert.equal(expEq.data.intuition, 'Mass and energy are interconvertible.');

    const cards1 = await call('bookintel:gemini-study-cards', 1);
    assert.equal(cards1.ok, true);
    assert.equal(cards1.data.cards.length, 1);

    const synth = await call('bookintel:gemini-synthesize', { bookIds: [1], topic: 'Architecture' });
    assert.equal(synth.ok, true);
    assert.equal(synth.data.synthesis, 'Both works emphasize structure.');

    const cmp = await call('bookintel:gemini-compare', { a: 1, b: 1, mode: 'books' });
    assert.equal(cmp.ok, true);
    assert.equal(cmp.data.ok, true);
    assert.equal(cmp.data.gemini.synthesis, 'Both works emphasize structure.');
  } finally {
    db.close();
  }
});

test('preload.js exposes all 7 bookIntel Gemini bindings', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const expectedBindings = [
    ['geminiStatus', 'bookintel:gemini-status'],
    ['geminiProfile', 'bookintel:gemini-profile'],
    ['geminiAsk', 'bookintel:gemini-ask'],
    ['geminiExplain', 'bookintel:gemini-explain'],
    ['geminiSynthesize', 'bookintel:gemini-synthesize'],
    ['geminiStudyCards', 'bookintel:gemini-study-cards'],
    ['geminiCompare', 'bookintel:gemini-compare']
  ];
  for (const [method, channel] of expectedBindings) {
    assert.ok(
      preloadSrc.includes(method) && preloadSrc.includes(`'${channel}'`),
      `preload.js must bind ${method} -> ${channel}`
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Renderer bookintel UI wiring for Gemini actions
// ---------------------------------------------------------------------------

function createMiniDom() {
  class MiniNode {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.attributes = {};
      this.style = {};
      this.listeners = {};
      this.className = '';
      this.id = '';
      this.hidden = false;
      this.value = '';
      this._text = '';
      this.parentNode = null;
    }
    set textContent(v) {
      this._text = String(v == null ? '' : v);
      this.children = [];
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set innerHTML(v) {
      this._text = String(v || '');
      this.children = [];
    }
    get innerHTML() {
      return this._text;
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...items) {
      for (const item of items) {
        if (item == null) continue;
        this.appendChild(typeof item === 'string' || typeof item === 'number' ? document.createTextNode(String(item)) : item);
      }
    }
    prepend(...items) {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item == null) continue;
        const node = typeof item === 'string' || typeof item === 'number' ? document.createTextNode(String(item)) : item;
        node.parentNode = this;
        this.children.unshift(node);
      }
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      }
    }
    focus() {}
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) {
      return this.attributes[k];
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    click() {
      for (const fn of (this.listeners.click || [])) fn({ preventDefault() {}, target: this });
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (matches(c, selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  function matches(node, selector) {
    if (selector.startsWith('.')) {
      return String(node.className || '').split(/\s+/).includes(selector.slice(1));
    }
    if (selector.startsWith('#')) {
      return node.id === selector.slice(1);
    }
    return node.tagName === selector.toUpperCase();
  }
  const document = {
    createElement: (tag) => new MiniNode(tag),
    createTextNode: (text) => {
      const n = new MiniNode('#text');
      n.textContent = text;
      return n;
    },
    getElementById: () => null,
    addEventListener: () => {}
  };
  return { document, MiniNode };
}

test('renderer bookintel UI mounts Gemini header badge, Ask Gemini panel, and all panel Gemini actions', async () => {
  const { document } = createMiniDom();
  const askCalls = [];
  const fakeApi = {
    geminiStatus: async () => ({ ok: true, data: { configured: true, model: 'gemini-2.5-flash', source: 'env' } }),
    geminiAsk: async (input) => {
      askCalls.push(input);
      return {
        ok: true,
        data: {
          ok: true,
          answer: 'Mock Gemini answer.',
          citations: [{ ref: 'P1', page: 3, note: 'Core claim' }],
          followUpQuestions: ['What next?'],
          model: 'gemini-2.5-flash'
        }
      };
    },
    geminiProfile: async () => ({ ok: true, data: { ok: true, profile: { summary: 'Mock profile' } } }),
    geminiStudyCards: async () => ({ ok: true, data: { ok: true, cards: [] } }),
    geminiExplain: async () => ({ ok: true, data: { ok: true, explanation: 'Mock explanation' } }),
    geminiCompare: async () => ({ ok: true, data: { ok: true, gemini: { synthesis: 'Mock compare' } } }),
    geminiSynthesize: async () => ({ ok: true, data: { ok: true, synthesis: 'Mock synthesis' } }),
    overview: async () => ({ ok: true, data: { books: [] } }),
    scannerList: async () => ({ ok: true, data: [] }),
    analyticsOverview: async () => ({ ok: true, data: { books: [], totals: {} } }),
    relationsGraph: async () => ({ ok: true, data: { nodes: [], edges: [] } }),
    compareList: async () => ({ ok: true, data: [] }),
    onEvent: () => () => {}
  };

  const sandbox = {
    window: null,
    document,
    console,
    setTimeout,
    clearTimeout,
    URL,
    HTMLElement: Object
  };
  sandbox.window = sandbox;
  sandbox.window.flipbook = {
    bookIntel: fakeApi,
    listBooks: async () => []
  };
  sandbox.window.Settings = { open: () => {} };

  const files = [
    'bookintel-view.js',
    'scanner.js',
    'passages.js',
    'compare.js',
    'dna.js',
    'analytics.js',
    'equations.js',
    'figures.js',
    'citations.js',
    'relations.js',
    'structure.js'
  ];

  for (const file of files) {
    const code = fs.readFileSync(path.join(ROOT, 'renderer', 'bookintel', file), 'utf8');
    vm.runInNewContext(code, sandbox, { filename: file });
  }

  const host = document.createElement('div');
  sandbox.window.BookIntel.mount(host, { context: { api: fakeApi } });
  await new Promise((r) => setTimeout(r, 15));

  const badge = host.querySelector('.bi-gemini-badge');
  assert.ok(badge, 'Header should render .bi-gemini-badge');
  assert.match(badge.textContent, /Gemini · gemini-2\.5-flash/);

  const askTabBtn = host.querySelectorAll('.bi-tab').find((b) => b.getAttribute('data-panel') === 'ask');
  assert.ok(askTabBtn, 'Ask Gemini tab should be registered');
  askTabBtn.click();
  await new Promise((r) => setTimeout(r, 10));

  const form = host.querySelector('.bi-gemini-ask-form');
  assert.ok(form, 'Ask Gemini panel should render .bi-gemini-ask-form');
  const input = form.querySelector('input') || form.querySelector('textarea');
  assert.ok(input, 'Ask Gemini form should have a question input');
  input.value = 'What are the core themes?';
  for (const fn of (input.listeners.input || [])) fn({ target: input });
  const submitHandlers = form.listeners.submit || [];
  assert.ok(submitHandlers.length > 0, 'Ask form should bind submit handler');
  await submitHandlers[0]({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(askCalls.length, 1);
  assert.equal(askCalls[0].question, 'What are the core themes?');
  assert.match(host.textContent, /Mock Gemini answer\./);

  // Verify all other panels have Gemini action wiring in their source
  const panelExpectations = [
    ['scanner.js', /Profile with Gemini|Analyze with Gemini/],
    ['dna.js', /Profile with Gemini/],
    ['passages.js', /Explain with Gemini/],
    ['equations.js', /Explain with Gemini/],
    ['figures.js', /Explain with Gemini/],
    ['citations.js', /Explain with Gemini/],
    ['structure.js', /Explain section with Gemini|Explain with Gemini/],
    ['compare.js', /Gemini Deep Compare/],
    ['relations.js', /Gemini Synthesis/],
    ['analytics.js', /Gemini Reading Insights/]
  ];
  for (const [file, pattern] of panelExpectations) {
    const src = fs.readFileSync(path.join(ROOT, 'renderer', 'bookintel', file), 'utf8');
    assert.match(src, pattern, `${file} should contain Gemini UI action`);
  }
});
