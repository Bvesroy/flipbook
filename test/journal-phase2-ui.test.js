'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

// ============================================================================
// Lightweight DOM Mock for Renderer IIFE Modules
// ============================================================================

function createMockDom() {
  const elementsById = new Map();

  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFrom(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    _syncTo() {
      this._el._className = Array.from(this._set).join(' ');
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
      this._syncTo();
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
      this._syncTo();
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) this._set.delete(name);
        else this._set.add(name);
      } else if (force) {
        this._set.add(name);
      } else {
        this._set.delete(name);
      }
      this._syncTo();
      return this._set.has(name);
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class MockElement {
    constructor(tagName, namespaceURI = null) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.namespaceURI = namespaceURI;
      this.children = [];
      this.childNodes = this.children;
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this._className = '';
      this.classList = new MockClassList(this);
      this._id = '';
      this._textContent = '';
      this._innerHTML = '';
      this._listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.type = '';
      this.min = '';
      this.max = '';
      this.placeholder = '';
      this.title = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.width = 0;
      this.height = 0;
    }

    get id() {
      return this._id;
    }
    set id(val) {
      if (this._id && elementsById.get(this._id) === this) {
        elementsById.delete(this._id);
      }
      this._id = String(val || '');
      if (this._id) elementsById.set(this._id, this);
    }

    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || '');
      this.classList._syncFrom(this._className);
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent || '').join('');
    }
    set textContent(val) {
      this.children.length = 0;
      this._textContent = val == null ? '' : String(val);
      this._innerHTML = '';
    }

    get innerHTML() {
      if (this._innerHTML) return this._innerHTML;
      return this.children
        .map((c) => c.outerHTML || c.textContent || '')
        .join('');
    }
    set innerHTML(val) {
      this.children.length = 0;
      this._textContent = '';
      this._innerHTML = val == null ? '' : String(val);
    }

    get childElementCount() {
      return this.children.length;
    }

    setAttribute(name, value) {
      const k = String(name);
      const v = String(value);
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      else if (k === 'class') this.className = v;
      else if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = v;
      }
    }

    getAttribute(name) {
      if (name === 'id') return this.id || null;
      if (name === 'class') return this.className || null;
      if (name === 'type') return this.type || null;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    appendChild(child) {
      if (!child) return child;
      if (typeof child === 'string') {
        const txt = new MockElement('#text');
        txt.textContent = child;
        child = txt;
      }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      this._innerHTML = '';
      return child;
    }

    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }

    replaceChildren(...nodes) {
      this.children.length = 0;
      this._textContent = '';
      this._innerHTML = '';
      for (const n of nodes) this.appendChild(n);
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      const set = this._listeners.get(type);
      if (set) set.delete(fn);
    }

    dispatchEvent(evt) {
      const event = typeof evt === 'string' ? { type: evt } : { ...evt };
      event.target = event.target || this;
      event.currentTarget = this;
      event.preventDefault = event.preventDefault || (() => {});
      event.stopPropagation = event.stopPropagation || (() => {});
      const set = this._listeners.get(event.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn.call(this, event);
        }
      }
      return true;
    }

    click() {
      this.dispatchEvent({ type: 'click', button: 0 });
    }

    focus() {}
    select() {}

    getBoundingClientRect() {
      return { top: 100, left: 50, width: 640, height: 480, right: 690, bottom: 580 };
    }

    getContext(kind) {
      if (kind !== '2d') return null;
      return {
        save() {},
        restore() {},
        scale() {},
        clearRect() {},
        translate() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        arc() {},
        fill() {},
        fillText() {},
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        globalAlpha: 1
      };
    }

    _matches(selector) {
      const s = selector.trim();
      if (!s) return false;
      if (s.startsWith('#')) return this.id === s.slice(1);
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      const attrMatch = s.match(/^([a-zA-Z0-9_-]*)\[([^\]=]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, tag, attr, val] = attrMatch;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        const actual = this.getAttribute(attr);
        if (val !== undefined) return actual === val;
        return actual !== null;
      }
      return this.tagName === s.toUpperCase();
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
      const parts = selector.split(',').map((p) => p.trim()).filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (parts.some((p) => child._matches(p))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const head = new MockElement('head');
  const body = new MockElement('body');
  const document = {
    head,
    body,
    createElement: (tag) => new MockElement(tag),
    createElementNS: (ns, tag) => new MockElement(tag, ns),
    getElementById: (id) => elementsById.get(id) || null,
    execCommand: () => true
  };

  const windowListeners = new Map();
  let rafIdCounter = 1;
  const rafTimers = new Map();
  let clipboardText = '';

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    FB: { toast: () => {} },
    Icons: null,
    flipbook: {},
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = windowListeners.get(type);
      if (set) set.delete(fn);
    }
  };

  const navigatorObj = {
    clipboard: {
      writeText: async (text) => {
        clipboardText = String(text || '');
      }
    }
  };

  const requestAnimationFrame = (fn) => {
    const id = rafIdCounter++;
    const t = setTimeout(() => {
      rafTimers.delete(id);
      fn(Date.now());
    }, 0);
    rafTimers.set(id, t);
    return id;
  };

  const cancelAnimationFrame = (id) => {
    const t = rafTimers.get(id);
    if (t) {
      clearTimeout(t);
      rafTimers.delete(id);
    }
  };

  const context = {
    window: windowObj,
    document,
    navigator: navigatorObj,
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    console,
    Math,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    JSON
  };
  windowObj.window = windowObj;
  windowObj.document = document;
  windowObj.navigator = navigatorObj;
  windowObj.requestAnimationFrame = requestAnimationFrame;
  windowObj.cancelAnimationFrame = cancelAnimationFrame;

  function loadRendererScript(relPath) {
    const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    vm.runInNewContext(code, context, { filename: relPath });
  }

  function cleanup() {
    for (const t of rafTimers.values()) clearTimeout(t);
    rafTimers.clear();
  }

  return {
    window: windowObj,
    document,
    getClipboardText: () => clipboardText,
    loadRendererScript,
    cleanup
  };
}

function flushAsync() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function findButtonsByText(root, text) {
  return root.querySelectorAll('button').filter((b) => b.textContent.trim().includes(text));
}

// ============================================================================
// 1. JournalResearchView.renderScientificBlock (100% Offline)
// ============================================================================

test('JournalResearchView.renderScientificBlock renders math, chem, and diagram blocks offline', () => {
  const dom = createMockDom();
  try {
    dom.loadRendererScript('renderer/journal/research-view.js');
    const { renderScientificBlock } = dom.window.JournalResearchView;
    assert.equal(typeof renderScientificBlock, 'function');

    // Math: fractions, Greek symbols, superscripts/subscripts
    const mathEl = renderScientificBlock({
      style: 'math',
      text: '\\frac{\\alpha + \\beta^2}{x_i}'
    });
    assert.ok(mathEl.className.includes('jrv-sci-block--math'));
    assert.ok(mathEl.innerHTML.includes('jrv-math__frac'), 'renders fraction layout');
    assert.ok(mathEl.innerHTML.includes('jrv-math__num'), 'renders numerator');
    assert.ok(mathEl.innerHTML.includes('jrv-math__den'), 'renders denominator');
    assert.ok(mathEl.innerHTML.includes('α'), 'renders lowercase alpha');
    assert.ok(mathEl.innerHTML.includes('β'), 'renders lowercase beta');
    assert.ok(mathEl.innerHTML.includes('<sup>2</sup>'), 'renders superscript');
    assert.ok(mathEl.innerHTML.includes('<sub>') && mathEl.innerHTML.includes('>i<'), 'renders subscript');

    // Chem: chemical formulas (H2O, CO2)
    const chemFormulaEl = renderScientificBlock({
      style: 'chem',
      text: 'H2O + CO2 -> H2CO3'
    });
    assert.ok(chemFormulaEl.className.includes('jrv-sci-block--chem'));
    assert.ok(chemFormulaEl.innerHTML.includes('H<sub>2</sub>O'), 'renders H2O subscript');
    assert.ok(chemFormulaEl.innerHTML.includes('CO<sub>2</sub>'), 'renders CO2 subscript');
    assert.ok(chemFormulaEl.innerHTML.includes('→'), 'renders reaction arrow');

    // Chem: SMILES/ring structures (benzene, c1ccccc1) as SVG
    const benzeneNameEl = renderScientificBlock({ style: 'chem', text: 'benzene' });
    assert.ok(benzeneNameEl.innerHTML.includes('<svg'), 'renders benzene name as SVG');
    assert.ok(benzeneNameEl.innerHTML.includes('<circle'), 'renders aromatic ring circle');

    const benzeneSmilesEl = renderScientificBlock({ style: 'chem', text: 'c1ccccc1' });
    assert.ok(benzeneSmilesEl.innerHTML.includes('<svg'), 'renders c1ccccc1 SMILES as SVG');
    assert.ok(benzeneSmilesEl.innerHTML.includes('<line'), 'renders ring bonds');

    // Diagram: flowchart DSL
    const diagramEl = renderScientificBlock({
      style: 'diagram',
      text: 'A[Start] --> B{Check} --> C[Done]'
    });
    assert.ok(diagramEl.className.includes('jrv-sci-block--diagram'));
    assert.ok(diagramEl.innerHTML.includes('<svg'), 'renders flowchart as SVG');
    assert.ok(diagramEl.innerHTML.includes('Start'), 'includes Start node label');
    assert.ok(diagramEl.innerHTML.includes('Check'), 'includes Check node label');
    assert.ok(diagramEl.innerHTML.includes('Done'), 'includes Done node label');
    assert.ok(diagramEl.innerHTML.includes('<polygon'), 'renders diamond shape for {Check}');
    assert.ok(diagramEl.innerHTML.includes('<rect'), 'renders rect shapes for [Start] and [Done]');
    assert.ok(diagramEl.innerHTML.includes('<path'), 'renders connecting edges');
  } finally {
    dom.cleanup();
  }
});

// ============================================================================
// 2. JournalAiPanel.create & attachSelectionToolbar
// ============================================================================

test('JournalAiPanel.create renders scope selector, non-destructive preview card, citation chips, and selection toolbar', async () => {
  const dom = createMockDom();
  try {
    dom.loadRendererScript('renderer/journal/ai-panel.js');
    const { create, attachSelectionToolbar } = dom.window.JournalAiPanel;

    const inserted = [];
    const navigated = [];
    const askCalls = [];
    const transformCalls = [];

    const mockApi = {
      aiTransform: async (payload) => {
        transformCalls.push(payload);
        return {
          ok: true,
          action: payload.action,
          resultText: 'Refined: ' + payload.text,
          model: 'offline-fallback',
          isFallback: true,
          sources: [{ journalId: 'j-1', page: 2, title: 'Lab Notes', excerpt: 'Original excerpt' }]
        };
      },
      aiAsk: async (payload) => {
        askCalls.push(payload);
        return {
          ok: true,
          answer: 'Based on your notes, gradient clipping prevents exploding gradients.',
          model: 'gemini-test',
          isFallback: false,
          citations: [
            { journalId: 'j-1', page: 3, title: 'ML Journal', excerpt: 'Gradient clipping excerpt' }
          ]
        };
      }
    };

    const container = dom.document.createElement('div');
    const panel = create({
      container,
      api: () => mockApi,
      getContext: () => ({
        journal: { id: 'j-1', title: 'ML Journal', pages: [{ number: 1 }, { number: 2 }, { number: 3 }] },
        pageNumber: 2,
        selectedText: 'rough draft note',
        pageText: 'Full page text'
      }),
      onInsertBlock: (text, style, sourceRef) => inserted.push({ text, style, sourceRef }),
      onOpenJournalPage: (journalId, page) => navigated.push({ journalId, page })
    });

    // Scope selector: switch to "This Notebook"
    const scopeBtns = container.querySelectorAll('.jai__scope');
    assert.equal(scopeBtns.length, 3);
    const notebookBtn = scopeBtns.find((b) => b.textContent.trim() === 'This Notebook');
    assert.ok(notebookBtn);
    notebookBtn.click();
    assert.ok(notebookBtn.classList.contains('is-active'));

    // Run Ask AI via form submit
    const askInput = container.querySelector('.jai__ask-input');
    const askForm = container.querySelector('.jai__ask-form');
    askInput.value = 'What prevents exploding gradients?';
    askForm.dispatchEvent({ type: 'submit' });
    await flushAsync();

    assert.equal(askCalls.length, 1);
    assert.equal(askCalls[0].scope, 'notebook');
    assert.equal(askCalls[0].question, 'What prevents exploding gradients?');

    // Preview card & grounded citation chip
    const preview = container.querySelector('.jai__preview');
    assert.ok(preview, 'preview card rendered');
    assert.ok(preview.textContent.includes('gradient clipping prevents exploding gradients'));
    const chips = preview.querySelectorAll('.jai__chip');
    assert.equal(chips.length, 1);
    assert.ok(chips[0].textContent.includes('ML Journal'));
    chips[0].click();
    assert.deepEqual(navigated, [{ journalId: 'j-1', page: 3 }]);

    // Non-destructive insert as AI Note
    const insertAiBtn = findButtonsByText(preview, 'Insert as AI Note')[0];
    assert.ok(insertAiBtn);
    insertAiBtn.click();
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].style, 'ai_note');
    assert.equal(inserted[0].sourceRef.id, 'j-1');
    assert.equal(inserted[0].sourceRef.page, 3);

    // Dismiss hides preview
    const dismissBtn = findButtonsByText(preview, 'Dismiss')[0];
    dismissBtn.click();
    assert.equal(container.querySelector('.jai__preview'), null);

    // Selection toolbar
    const textarea = dom.document.createElement('textarea');
    textarea.value = 'Hello selected world';
    textarea.selectionStart = 6;
    textarea.selectionEnd = 14;
    const toolbarActions = [];
    const detach = attachSelectionToolbar(textarea, (action, selectedText) => {
      toolbarActions.push({ action, selectedText });
    });

    const pop = dom.document.body.querySelector('.jai-popover');
    assert.ok(pop, 'selection popover appended to body');
    assert.equal(pop.hidden, true);

    textarea.dispatchEvent({ type: 'mouseup' });
    assert.equal(pop.hidden, false, 'popover becomes visible when text is selected');

    const summarizeBtn = findButtonsByText(pop, 'Summarize')[0];
    assert.ok(summarizeBtn);
    summarizeBtn.click();
    assert.deepEqual(toolbarActions, [{ action: 'summarize', selectedText: 'selected' }]);
    assert.equal(pop.hidden, true);

    detach();
    assert.equal(dom.document.body.querySelector('.jai-popover'), null, 'detach removes popover');
    panel.destroy();
  } finally {
    dom.cleanup();
  }
});

// ============================================================================
// 3. JournalGraphView, JournalOrganizeView, JournalDailyView
// ============================================================================

test('JournalGraphView.create mounts, filters, searches, and invokes onNavigate', async () => {
  const dom = createMockDom();
  try {
    dom.loadRendererScript('renderer/journal/graph-view.js');
    const { create } = dom.window.JournalGraphView;

    const buildCalls = [];
    const navigated = [];
    const mockApi = {
      buildGraph: async (opts) => {
        buildCalls.push(opts);
        const nodes = [
          { id: 'journal:j1', type: 'journal', label: 'Physics Notebook', journalId: 'j1', page: 1, tags: ['quantum'] },
          { id: 'concept:quantum', type: 'concept', label: 'quantum' }
        ];
        if (opts.includeBooks) {
          nodes.push({ id: 'book:b1', type: 'book', label: 'Quantum Mechanics PDF', bookId: 'b1', page: 12 });
        }
        return {
          nodes,
          edges: [
            { source: 'journal:j1', target: 'book:b1', relation: 'cites' },
            { source: 'journal:j1', target: 'concept:quantum', relation: 'tagged' }
          ]
        };
      },
      getBacklinks: async () => ({ incoming: [], outgoing: [] })
    };

    const container = dom.document.createElement('div');
    const view = create({
      container,
      api: () => mockApi,
      onNavigate: (payload) => navigated.push(payload)
    });
    await flushAsync();

    assert.equal(buildCalls.length, 1);
    const stat = container.querySelector('.jgraph__stat');
    assert.ok(stat.textContent.includes('3 nodes'), `expected 3 nodes, got ${stat.textContent}`);

    // Search filter (non-matching query hides all nodes)
    const searchInput = container.querySelector('.jgraph__search');
    searchInput.value = 'nonexistent-query';
    searchInput.dispatchEvent({ type: 'input' });
    assert.ok(stat.textContent.includes('0 nodes'), `expected 0 nodes after filter, got ${stat.textContent}`);

    // Clear filter and toggle Books off
    searchInput.value = '';
    searchInput.dispatchEvent({ type: 'input' });
    const bookToggle = findButtonsByText(container, 'Books / PDFs')[0];
    bookToggle.click();
    await flushAsync();
    assert.equal(buildCalls[buildCalls.length - 1].includeBooks, false);
    assert.ok(stat.textContent.includes('2 nodes'));

    // Select node & navigate
    await view.selectNode('journal:j1');
    const openSourceBtn = findButtonsByText(container, 'Open Source')[0];
    assert.ok(openSourceBtn);
    openSourceBtn.click();
    assert.equal(navigated.length, 1);
    assert.equal(navigated[0].type, 'journal');
    assert.equal(navigated[0].journalId, 'j1');

    view.destroy();
  } finally {
    dom.cleanup();
  }
});

test('JournalOrganizeView.create mounts, searches semantically, switches tabs, and navigates', async () => {
  const dom = createMockDom();
  try {
    dom.loadRendererScript('renderer/journal/organize-view.js');
    const { create } = dom.window.JournalOrganizeView;

    const navigated = [];
    const calls = [];
    const mockApi = {
      list: async () => [{ id: 'j1', title: 'Research Log' }],
      semanticSearch: async (payload) => {
        calls.push({ fn: 'semanticSearch', payload });
        return {
          results: [
            { journalId: 'j1', journalTitle: 'Research Log', page: 4, score: 0.92, excerpt: 'Transformer attention heads' }
          ]
        };
      },
      getSmartCollections: async () => {
        calls.push({ fn: 'getSmartCollections' });
        return { collections: [{ id: 'c1', name: 'Deep Learning', items: [{ journalId: 'j1', title: 'Research Log', page: 4 }] }] };
      },
      generateMindMap: async () => {
        calls.push({ fn: 'generateMindMap' });
        return { root: 'r', nodes: [{ id: 'r', label: 'Research Log', type: 'root', journalId: 'j1', page: 1 }], edges: [] };
      },
      getTimeline: async () => {
        calls.push({ fn: 'getTimeline' });
        return { events: [{ journalId: 'j1', journalTitle: 'Research Log', page: 4, date: '2026-11-29', excerpt: 'Entry' }] };
      },
      detectDuplicates: async () => {
        calls.push({ fn: 'detectDuplicates' });
        return { pairs: [] };
      }
    };

    const container = dom.document.createElement('div');
    const view = create({
      container,
      api: () => mockApi,
      onOpenJournalPage: (journalId, page) => navigated.push({ journalId, page })
    });
    await flushAsync();

    // Semantic Search
    const searchInput = container.querySelector('input[type="search"]');
    assert.ok(searchInput);
    searchInput.value = 'attention';
    searchInput.dispatchEvent({ type: 'input' });
    const searchBtn = container.querySelectorAll('button').find((b) => b.textContent.trim() === 'Search');
    assert.ok(searchBtn);
    searchBtn.click();
    await flushAsync();

    assert.ok(calls.some((c) => c.fn === 'semanticSearch' && c.payload.query === 'attention'));
    const cards = container.querySelectorAll('.jorg__card--clickable');
    assert.equal(cards.length, 1);
    cards[0].click();
    assert.deepEqual(navigated, [{ journalId: 'j1', page: 4 }]);

    // Switch tabs
    await view.setTab('collections');
    await flushAsync();
    assert.ok(calls.some((c) => c.fn === 'getSmartCollections'));

    await view.setTab('mindmap');
    await flushAsync();
    assert.ok(calls.some((c) => c.fn === 'generateMindMap'));

    await view.setTab('timeline');
    await flushAsync();
    assert.ok(calls.some((c) => c.fn === 'getTimeline'));

    await view.setTab('duplicates');
    await flushAsync();
    assert.ok(calls.some((c) => c.fn === 'detectDuplicates'));

    view.destroy();
  } finally {
    dom.cleanup();
  }
});

test('JournalDailyView.create mounts, loads daily entry, searches history, and navigates', async () => {
  const dom = createMockDom();
  try {
    dom.loadRendererScript('renderer/journal/daily-view.js');
    const { create } = dom.window.JournalDailyView;

    const navigated = [];
    const calls = [];
    const mockApi = {
      getDailyEntry: async (opts) => {
        calls.push({ fn: 'getDailyEntry', opts });
        return {
          journal: { id: 'daily-1', title: 'Daily Journal', notebookType: 'daily' },
          page: {
            number: 1,
            date: opts.date,
            text: [{ style: 'body', text: 'Morning reflection' }],
            tasks: [{ id: 't1', text: 'Review notes', done: false, priority: 'high' }],
            habits: [{ id: 'h1', name: 'Read 30m', streak: 3, completedDates: [] }],
            goals: [{ id: 'g1', title: 'Finish paper', progress: 1, target: 2, unit: 'sections', done: false }]
          }
        };
      },
      getCalendar: async (opts) => {
        calls.push({ fn: 'getCalendar', opts });
        return { days: [{ date: '2026-11-29', hasEntry: true, taskCount: 1, doneCount: 0, habitCount: 1 }] };
      },
      searchHistory: async (opts) => {
        calls.push({ fn: 'searchHistory', opts });
        return {
          items: [
            { journalId: 'daily-1', pageNumber: 1, date: '2026-11-29', kind: 'entry', snippet: 'Morning reflection' }
          ]
        };
      }
    };

    const container = dom.document.createElement('div');
    const view = create({
      container,
      api: () => mockApi,
      onOpenJournalPage: (journalId, page) => navigated.push({ journalId, page })
    });
    await flushAsync();

    assert.ok(calls.some((c) => c.fn === 'getDailyEntry'));
    assert.ok(calls.some((c) => c.fn === 'getCalendar'));
    assert.ok(calls.some((c) => c.fn === 'searchHistory'));
    assert.ok(container.textContent.includes('Review notes'));
    assert.ok(container.textContent.includes('Read 30m'));
    assert.ok(container.textContent.includes('Finish paper'));

    // Click Open in Reader button in topbar
    const openPageBtn = findButtonsByText(container, 'Open in Reader')[0];
    assert.ok(openPageBtn);
    openPageBtn.click();
    assert.deepEqual(navigated, [{ journalId: 'daily-1', page: 1 }]);

    view.destroy();
  } finally {
    dom.cleanup();
  }
});

// ============================================================================
// 4. Full registerJournalIpc Round-Trip (All 28 Phase 2 Channels)
// ============================================================================

test('registerJournalIpc round-trips all journal:ai:*, journal:graph:*, journal:research:*, and journal:daily:* channels', async () => {
  const { createJournalService } = require(path.join(ROOT, 'main', 'journal', 'service.js'));
  const { registerJournalIpc } = require(path.join(ROOT, 'main', 'journal', 'ipc.js'));

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-j-ipc-p2-'));
  const events = [];
  const handlers = new Map();
  const mockIpcMain = {
    handle(channel, fn) {
      handlers.set(channel, fn);
    }
  };
  const invoke = (channel, ...args) => {
    const fn = handlers.get(channel);
    assert.ok(fn, `handler missing for ${channel}`);
    return fn({}, ...args);
  };

  try {
    const journal = createJournalService({ userData });
    const reg = registerJournalIpc({
      ipcMain: mockIpcMain,
      journal,
      broadcast: (event, payload) => events.push({ event, payload })
    });

    const expectedPhase2Channels = [
      'journal:ai:transform',
      'journal:ai:summarizeChapter',
      'journal:ai:extract',
      'journal:ai:ask',
      'journal:ai:semanticSearch',
      'journal:ai:autoTag',
      'journal:ai:detectDuplicates',
      'journal:ai:generateMindMap',
      'journal:graph:build',
      'journal:graph:backlinks',
      'journal:graph:related',
      'journal:graph:timeline',
      'journal:graph:smartCollections',
      'journal:graph:linkSource',
      'journal:research:addReference',
      'journal:research:removeReference',
      'journal:research:formatCitation',
      'journal:research:bibliography',
      'journal:research:linkPdfPassage',
      'journal:research:listLibrarySources',
      'journal:daily:getEntry',
      'journal:daily:calendar',
      'journal:daily:addTask',
      'journal:daily:toggleTask',
      'journal:daily:addGoal',
      'journal:daily:updateGoal',
      'journal:daily:trackHabit',
      'journal:daily:searchHistory'
    ];
    for (const ch of expectedPhase2Channels) {
      assert.ok(reg.channels.includes(ch), `channel ${ch} in returned channels list`);
      assert.ok(handlers.has(ch), `channel ${ch} registered on ipcMain`);
    }

    // Seed two journals via IPC
    const created1 = await invoke('journal:create', {
      title: 'Attention & Transformers',
      notebookType: 'research',
      tags: ['ml', 'transformers'],
      pages: [
        {
          text: [
            { style: 'heading', text: 'Self-Attention' },
            { style: 'body', text: 'Scaled dot-product attention computes weights over values. #attention #ml' }
          ]
        },
        {
          text: [
            { style: 'heading', text: 'Multi-Head Attention' },
            { style: 'body', text: 'Multi-head attention projects queries, keys, and values into subspaces.' }
          ]
        }
      ]
    });
    const j1 = created1.journal;
    assert.ok(j1 && j1.id);

    const created2 = await invoke('journal:create', {
      title: 'Related ML Notes',
      notebookType: 'research',
      pages: [
        {
          text: [
            { style: 'body', text: 'Scaled dot-product attention computes weights over values.' }
          ]
        }
      ]
    });
    const j2 = created2.journal;

    // --- journal:ai:* (8 channels) ---
    const tRes = await invoke('journal:ai:transform', {
      journalId: j1.id,
      page: 1,
      text: 'Scaled dot-product attention computes weights over values.',
      action: 'summarize'
    });
    assert.equal(tRes.ok, true);
    assert.ok(tRes.resultText);

    const chRes = await invoke('journal:ai:summarizeChapter', {
      journalId: j1.id,
      startPage: 1,
      endPage: 2,
      title: j1.title
    });
    assert.equal(chRes.ok, true);
    assert.ok(chRes.summary);

    const exRes = await invoke('journal:ai:extract', {
      journalId: j1.id,
      page: 1,
      text: 'Gradient Descent is defined as an optimization algorithm. TODO: Test attention.'
    });
    assert.equal(exRes.ok, true);
    assert.ok(Array.isArray(exRes.concepts));

    const askRes = await invoke('journal:ai:ask', {
      journalId: j1.id,
      page: 1,
      scope: 'all',
      question: 'What does scaled dot-product attention compute?'
    });
    assert.equal(askRes.ok, true);
    assert.ok(askRes.answer);
    assert.ok(Array.isArray(askRes.citations));

    const searchRes = await invoke('journal:ai:semanticSearch', { query: 'scaled dot-product attention' });
    assert.ok(Array.isArray(searchRes.results) && searchRes.results.length >= 1);

    const tagRes = await invoke('journal:ai:autoTag', { journalId: j1.id, apply: true });
    assert.equal(tagRes.applied, true);
    assert.ok(Array.isArray(tagRes.tags));

    const dupRes = await invoke('journal:ai:detectDuplicates', { threshold: 0.3 });
    assert.ok(Array.isArray(dupRes.pairs));

    const mmRes = await invoke('journal:ai:generateMindMap', { journalId: j1.id });
    assert.ok(mmRes && (Array.isArray(mmRes.nodes) || mmRes.tree));

    // --- journal:graph:* (6 channels) ---
    const linkRes = await invoke('journal:graph:linkSource', {
      journalId: j1.id,
      page: 1,
      targetType: 'journal',
      targetId: j2.id,
      targetPage: 1,
      label: 'Related ML Notes',
      relation: 'references'
    });
    assert.ok(linkRes);

    const graphRes = await invoke('journal:graph:build', { includeBooks: true, includePapers: true, includeConcepts: true });
    assert.ok(Array.isArray(graphRes.nodes) && graphRes.nodes.length >= 2);
    assert.ok(Array.isArray(graphRes.edges) && graphRes.edges.length >= 1);

    const backlinksRes = await invoke('journal:graph:backlinks', { targetType: 'journal', targetId: j2.id });
    assert.ok(Array.isArray(backlinksRes.incoming) && backlinksRes.incoming.length >= 1);

    const relatedRes = await invoke('journal:graph:related', { journalId: j1.id, page: 1 });
    assert.ok(Array.isArray(relatedRes.items || relatedRes.related || relatedRes));

    const timelineRes = await invoke('journal:graph:timeline', {});
    assert.ok(Array.isArray(timelineRes.events));

    const collectionsRes = await invoke('journal:graph:smartCollections');
    assert.ok(Array.isArray(collectionsRes.collections));

    // --- journal:research:* (6 channels) ---
    const addRefRes = await invoke('journal:research:addReference', {
      journalId: j1.id,
      reference: {
        type: 'paper',
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        venue: 'NeurIPS'
      }
    });
    assert.ok(addRefRes && addRefRes.reference && addRefRes.reference.id);
    const refId = addRefRes.reference.id;

    const fmtRes = await invoke('journal:research:formatCitation', {
      reference: addRefRes.reference,
      style: 'apa'
    });
    assert.ok(fmtRes && fmtRes.text && fmtRes.text.includes('2017'));

    const bibRes = await invoke('journal:research:bibliography', {
      journalId: j1.id,
      style: 'bibtex'
    });
    assert.ok(bibRes && bibRes.text && bibRes.text.includes('Attention Is All You Need'));

    const linkPdfRes = await invoke('journal:research:linkPdfPassage', {
      journalId: j1.id,
      page: 1,
      bookId: 'book-42',
      bookTitle: 'Deep Learning Book',
      bookPage: 15,
      quote: 'Attention weights sum to one.'
    });
    assert.ok(linkPdfRes && linkPdfRes.reference);

    const libSrcRes = await invoke('journal:research:listLibrarySources', { query: '' });
    assert.ok(Array.isArray(libSrcRes));

    const remRefRes = await invoke('journal:research:removeReference', {
      journalId: j1.id,
      refId
    });
    assert.equal(remRefRes.removed, true);

    // --- journal:daily:* (8 channels) ---
    const date = '2026-11-29';
    const entryRes = await invoke('journal:daily:getEntry', { date });
    assert.ok(entryRes && entryRes.journal && entryRes.page);
    const dailyId = entryRes.journal.id;
    const dailyPage = entryRes.page.number;

    const calRes = await invoke('journal:daily:calendar', { year: 2026, month: 11, journalId: dailyId });
    assert.ok(calRes && Array.isArray(calRes.days));

    const addTaskRes = await invoke('journal:daily:addTask', {
      journalId: dailyId,
      page: dailyPage,
      text: 'Verify IPC round-trip',
      priority: 'high'
    });
    assert.ok(addTaskRes && addTaskRes.task && addTaskRes.task.id);

    const toggleTaskRes = await invoke('journal:daily:toggleTask', {
      journalId: dailyId,
      page: dailyPage,
      taskId: addTaskRes.task.id
    });
    assert.equal(toggleTaskRes.task.done, true);

    const addGoalRes = await invoke('journal:daily:addGoal', {
      journalId: dailyId,
      page: dailyPage,
      title: 'Ship Phase 2',
      target: 10,
      unit: 'tests'
    });
    assert.ok(addGoalRes && addGoalRes.goal && addGoalRes.goal.id);

    const updateGoalRes = await invoke('journal:daily:updateGoal', {
      journalId: dailyId,
      page: dailyPage,
      goalId: addGoalRes.goal.id,
      progress: 10
    });
    assert.equal(updateGoalRes.goal.done, true);

    const habitRes = await invoke('journal:daily:trackHabit', {
      journalId: dailyId,
      page: dailyPage,
      date,
      name: 'Write tests'
    });
    assert.ok(habitRes && habitRes.habit && habitRes.habit.streak >= 1);

    const histRes = await invoke('journal:daily:searchHistory', {
      query: 'IPC'
    });
    assert.ok(histRes && Array.isArray(histRes.results) && histRes.results.length >= 1);

    // Verify mutating IPC channels emitted journal:changed broadcasts
    const reasons = new Set(events.filter((e) => e.event === 'journal:changed').map((e) => e.payload.reason));
    for (const r of ['create', 'autoTag', 'linkSource', 'addReference', 'removeReference', 'linkPdfPassage', 'addTask', 'toggleTask', 'addGoal', 'updateGoal', 'trackHabit']) {
      assert.ok(reasons.has(r), `expected journal:changed broadcast for ${r}`);
    }
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
