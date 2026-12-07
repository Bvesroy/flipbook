'use strict';

// Pure-Node consolidated test suite for the Unified Discovery & Explore overhaul.
// Requires neither Electron nor better-sqlite3.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function flushMicrotasks(rounds = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) p = p.then(() => {});
  return p;
}

// ---------------------------------------------------------------------------
// Lightweight DOM stub supporting selectors, bubbling, classList, forms, etc.
// ---------------------------------------------------------------------------
function makeDomStub() {
  function splitSelectorList(sel) {
    return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
  }

  function matchSimple(node, part) {
    if (!node || !node.tagName) return false;
    let rest = part.trim();
    if (!rest) return false;

    const attrMatches = [];
    rest = rest.replace(/\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g, (_, name, dq, sq, bare) => {
      attrMatches.push({
        name: name.trim(),
        hasValue: dq !== undefined || sq !== undefined || bare !== undefined,
        value: dq !== undefined ? dq : (sq !== undefined ? sq : (bare !== undefined ? bare : null))
      });
      return '';
    });

    const idMatch = /#([A-Za-z0-9_-]+)/.exec(rest);
    if (idMatch) {
      if (node.id !== idMatch[1]) return false;
      rest = rest.replace(/#[A-Za-z0-9_-]+/g, '');
    }

    const classes = [];
    rest = rest.replace(/\.([A-Za-z0-9_-]+)/g, (_, cls) => {
      classes.push(cls);
      return '';
    });

    const tag = rest.trim();
    if (tag && tag !== '*' && node.tagName !== tag.toUpperCase()) return false;

    for (const cls of classes) {
      if (!node.classList.contains(cls)) return false;
    }

    for (const a of attrMatches) {
      const actual = node.getAttribute(a.name);
      if (actual === null) return false;
      if (a.hasValue && actual !== String(a.value)) return false;
    }
    return true;
  }

  function tokenizeBranch(branch) {
    const tokens = [];
    let cur = '';
    let bracketDepth = 0;
    let quote = null;
    for (let i = 0; i < branch.length; i += 1) {
      const ch = branch[i];
      if (quote) {
        cur += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '[') { bracketDepth += 1; cur += ch; continue; }
      if (ch === ']') { bracketDepth = Math.max(0, bracketDepth - 1); cur += ch; continue; }
      if (bracketDepth === 0 && ch === '>') {
        if (cur.trim()) tokens.push(cur.trim());
        tokens.push('>');
        cur = '';
        continue;
      }
      if (bracketDepth === 0 && /\s/.test(ch)) {
        if (cur.trim()) tokens.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) tokens.push(cur.trim());
    return tokens;
  }

  function matchesSelector(node, selector) {
    const branches = splitSelectorList(selector);
    for (const branch of branches) {
      const tokens = tokenizeBranch(branch);
      let cur = node;
      let idx = tokens.length - 1;
      if (!matchSimple(cur, tokens[idx])) continue;
      idx -= 1;
      let ok = true;
      while (idx >= 0) {
        if (tokens[idx] === '>') {
          idx -= 1;
          cur = cur.parentNode;
          if (!cur || !matchSimple(cur, tokens[idx])) { ok = false; break; }
          idx -= 1;
        } else {
          let ancestor = cur.parentNode;
          let found = null;
          while (ancestor) {
            if (matchSimple(ancestor, tokens[idx])) { found = ancestor; break; }
            ancestor = ancestor.parentNode;
          }
          if (!found) { ok = false; break; }
          cur = found;
          idx -= 1;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  function walk(node, out) {
    for (const child of node.children) {
      out.push(child);
      walk(child, out);
    }
    return out;
  }

  const doc = {
    activeElement: null,
    _listeners: Object.create(null),
    addEventListener(type, fn) {
      (this._listeners[type] || (this._listeners[type] = [])).push(fn);
    },
    removeEventListener(type, fn) {
      this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn);
    },
    createTextNode(text) {
      return {
        nodeType: 3,
        textContent: String(text == null ? '' : text),
        parentNode: null,
        children: []
      };
    },
    createDocumentFragment() {
      return {
        nodeType: 11,
        children: [],
        parentNode: null,
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        get firstChild() { return this.children[0] || null; }
      };
    },
    createElement(tag) {
      const tagUpper = String(tag).toUpperCase();
      const attrs = Object.create(null);
      const listeners = Object.create(null);
      let classStr = '';
      let hiddenFlag = false;
      let valueStr = '';

      const classList = {
        add(...tokens) {
          const set = new Set(classStr.split(/\s+/).filter(Boolean));
          for (const t of tokens) if (t) set.add(t);
          classStr = Array.from(set).join(' ');
        },
        remove(...tokens) {
          const drop = new Set(tokens);
          classStr = classStr.split(/\s+/).filter((c) => c && !drop.has(c)).join(' ');
        },
        toggle(token, force) {
          const has = classList.contains(token);
          const next = force === undefined ? !has : Boolean(force);
          if (next) classList.add(token);
          else classList.remove(token);
          return next;
        },
        contains(token) {
          return classStr.split(/\s+/).filter(Boolean).includes(token);
        }
      };

      const node = {
        nodeType: 1,
        tagName: tagUpper,
        style: {},
        children: [],
        get childNodes() { return this.children; },
        get childElementCount() { return this.children.filter((c) => c.nodeType === 1).length; },
        get firstChild() { return this.children[0] || null; },
        parentNode: null,
        clientHeight: 600,
        scrollTop: 0,
        offsetHeight: 160,
        disabled: false,
        checked: false,
        selected: false,
        _text: '',
        get textContent() {
          if (this.children.length === 0) return this._text;
          return this._text + this.children.map((c) => c.textContent || '').join('');
        },
        set textContent(val) {
          this.children = [];
          this._text = val == null ? '' : String(val);
        },
        get className() { return classStr; },
        set className(val) { classStr = String(val || ''); },
        classList,
        get hidden() { return hiddenFlag; },
        set hidden(val) {
          hiddenFlag = Boolean(val);
          if (hiddenFlag) attrs.hidden = '';
          else delete attrs.hidden;
        },
        get id() { return attrs.id || ''; },
        set id(val) { attrs.id = String(val || ''); },
        get value() {
          if (tagUpper === 'SELECT' && !valueStr && this.children.length) {
            const sel = this.children.find((o) => o.selected) || this.children[0];
            return sel ? sel.value : '';
          }
          return valueStr;
        },
        set value(val) {
          valueStr = val == null ? '' : String(val);
          if (tagUpper === 'SELECT') {
            for (const opt of this.children) opt.selected = opt.value === valueStr;
          }
        },
        get options() { return this.children.filter((c) => c.tagName === 'OPTION'); },
        get isConnected() {
          let cur = this;
          while (cur) {
            if (cur === doc.body || cur === doc.head || cur === doc.documentElement) return true;
            cur = cur.parentNode;
          }
          return false;
        },
        setAttribute(k, v) {
          const key = String(k);
          const val = String(v);
          attrs[key] = val;
          if (key === 'hidden') hiddenFlag = true;
          if (key === 'class') classStr = val;
          if (key === 'value') valueStr = val;
        },
        getAttribute(k) {
          const key = String(k);
          if (key === 'class') return classStr || null;
          if (key === 'hidden') return hiddenFlag ? (attrs.hidden || '') : null;
          return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null;
        },
        removeAttribute(k) {
          const key = String(k);
          delete attrs[key];
          if (key === 'hidden') hiddenFlag = false;
        },
        hasAttribute(k) {
          return this.getAttribute(k) !== null;
        },
        appendChild(child) {
          if (!child) return child;
          if (child.nodeType === 11) {
            for (const item of child.children.slice()) this.appendChild(item);
            child.children = [];
            return child;
          }
          if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
            child.parentNode.removeChild(child);
          }
          this.children.push(child);
          child.parentNode = this;
          return child;
        },
        insertBefore(child, ref) {
          if (!ref) return this.appendChild(child);
          if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
            child.parentNode.removeChild(child);
          }
          const idx = this.children.indexOf(ref);
          if (idx === -1) this.children.push(child);
          else this.children.splice(idx, 0, child);
          child.parentNode = this;
          return child;
        },
        removeChild(child) {
          this.children = this.children.filter((c) => c !== child);
          if (child) child.parentNode = null;
          return child;
        },
        replaceChildren(...nodes) {
          this.children.forEach((c) => { c.parentNode = null; });
          this.children = [];
          this._text = '';
          for (const n of nodes) this.appendChild(n);
        },
        addEventListener(type, fn) {
          (listeners[type] || (listeners[type] = [])).push(fn);
        },
        removeEventListener(type, fn) {
          listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
        },
        dispatchEvent(ev) {
          const event = Object.assign({
            type: 'click',
            target: this,
            currentTarget: this,
            bubbles: true,
            defaultPrevented: false,
            _stopped: false,
            preventDefault() { this.defaultPrevented = true; },
            stopPropagation() { this._stopped = true; }
          }, ev || {});
          let cur = this;
          while (cur && !event._stopped) {
            event.currentTarget = cur;
            const list = (cur._listeners && cur._listeners[event.type]) || [];
            for (const fn of list.slice()) fn.call(cur, event);
            if (!event.bubbles) break;
            cur = cur.parentNode;
          }
          return !event.defaultPrevented;
        },
        _listeners: listeners,
        click() {
          if (this.disabled) return;
          this.dispatchEvent({ type: 'click', bubbles: true });
        },
        querySelector(sel) {
          return this.querySelectorAll(sel)[0] || null;
        },
        querySelectorAll(sel) {
          return walk(this, []).filter((n) => n.nodeType === 1 && matchesSelector(n, sel));
        },
        getBoundingClientRect() {
          return { left: 10, top: 20, width: 960, height: 640 };
        },
        getContext() { return null; },
        focus() { doc.activeElement = this; },
        blur() { if (doc.activeElement === this) doc.activeElement = null; },
        scrollIntoView() {}
      };
      return node;
    }
  };

  doc.documentElement = doc.createElement('html');
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.getElementById = (id) => doc.documentElement.querySelector('#' + id);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  return doc;
}

// ---------------------------------------------------------------------------
// a) Sidebar Consolidation
// ---------------------------------------------------------------------------
test('Sidebar consolidation: #discoveryGroup keeps only the 5 core entries and drops #openlibExtendedGroup + 11 moved items', () => {
  const html = read('renderer/index.html');
  const start = html.indexOf('id="discoveryGroup"');
  assert.notEqual(start, -1, '#discoveryGroup exists');
  const nextGroup = html.indexOf('<div class="navgroup"', start + 1);
  const discoveryGroup = html.slice(start, nextGroup === -1 ? html.length : nextGroup);

  assert.match(discoveryGroup, /data-view="unified-discovery"/, 'Unified Discovery entry is in #discoveryGroup');
  const discoveryButtons = Array.from(discoveryGroup.matchAll(/data-discovery="([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(discoveryButtons, ['search', 'export', 'libgen', 'zlib']);

  for (const moved of ['browse', 'engines', 'wiki', 'papers', 'books', 'ai', 'downloads']) {
    assert.equal(html.includes(`data-discovery="${moved}"`), false, `moved item ${moved} is removed from sidebar`);
  }
  for (const engine of ['arxiv', 'pubmed', 'semantic-scholar', 'searxng']) {
    assert.equal(html.includes(`data-ldr-engine="${engine}"`), false, `moved LDR engine ${engine} is removed from sidebar`);
  }

  assert.equal(html.indexOf('id="openlibExtendedGroup"'), -1, '#openlibExtendedGroup is removed from sidebar');
  for (const surface of ['annas', 'annas-saved', 'annas-downloads', 'annas-settings']) {
    assert.equal(html.includes(`data-research="${surface}"`), false, `OpenlibExtended surface ${surface} is removed from sidebar`);
  }
});

// ---------------------------------------------------------------------------
// b) Backend Single-Bar Connectors
// ---------------------------------------------------------------------------
test('Backend single-bar connectors: registry includes all 8 sources, emits valid UnifiedDocuments, and SearXNG handles config honestly', async () => {
  const { createConnectorRegistry } = require('../main/discovery-unified/connectors/registry');
  const contracts = require('../main/discovery-unified/contracts');

  const expectedIds = [
    'wikipedia', 'searxng', 'wikinews', 'wayback',
    'annas-openlib', 'arxiv', 'pubmed', 'semanticscholar'
  ];

  const annasService = {
    async keyStatus() { return { configured: true }; },
    async search({ query }) {
      return {
        results: [{
          md5: '0123456789abcdef0123456789abcdef',
          title: `Book on ${query}`,
          author: 'Emmy Noether',
          year: 1921,
          format: 'pdf',
          isbn: '9780000000001'
        }]
      };
    }
  };

  const registry = createConnectorRegistry({
    config: {
      annasService,
      concurrency: 4
    }
  });

  const listedIds = new Set(registry.list().map((s) => s.id));
  for (const id of expectedIds) {
    assert.ok(listedIds.has(id), `registry includes connector ${id}`);
  }

  const mockFetch = async (url) => {
    const s = String(url);
    const makeRes = (body, isJson = true) => ({
      ok: true,
      status: 200,
      headers: new Map([['content-type', isJson ? 'application/json' : 'application/xml']]),
      async json() { return body; },
      async text() { return typeof body === 'string' ? body : JSON.stringify(body); }
    });

    if (s.includes('en.wikipedia.org/w/api.php')) {
      return makeRes({
        query: {
          pages: [{
            pageid: 101,
            title: 'Quantum computing',
            extract: 'Quantum computing uses quantum mechanics.',
            fullurl: 'https://en.wikipedia.org/wiki/Quantum_computing',
            thumbnail: { source: 'https://upload.wikimedia.org/wiki/q.png' }
          }]
        }
      });
    }
    if (s.includes('searx.test.local/search')) {
      return makeRes({
        results: [{
          url: 'https://example.org/searx-hit',
          title: 'SearXNG Quantum Result',
          content: 'Result from configured SearXNG instance.',
          engines: ['duckduckgo']
        }]
      });
    }
    if (s.includes('en.wikinews.org/w/api.php')) {
      return makeRes({
        query: {
          search: [{
            pageid: 202,
            title: 'Quantum Standard Published',
            snippet: 'News item on quantum computing.',
            timestamp: '2026-03-01T12:00:00Z'
          }]
        }
      });
    }
    if (s.includes('archive.org/advancedsearch.php')) {
      return makeRes({
        response: {
          docs: [{
            identifier: 'quantum-archive-1',
            title: 'Archived Quantum Lecture',
            creator: 'Richard Feynman',
            year: 1982,
            mediatype: 'texts',
            description: 'Classic lecture notes.'
          }]
        }
      });
    }
    if (s.includes('export.arxiv.org/api/query')) {
      const atom = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        '  <entry>',
        '    <id>http://arxiv.org/abs/2401.12345v1</id>',
        '    <title>arXiv Quantum Paper</title>',
        '    <summary>Quantum error correction study.</summary>',
        '    <published>2024-01-15T00:00:00Z</published>',
        '    <author><name>Peter Shor</name></author>',
        '    <link rel="alternate" type="text/html" href="http://arxiv.org/abs/2401.12345v1"/>',
        '    <link title="pdf" rel="related" type="application/pdf" href="http://arxiv.org/pdf/2401.12345v1"/>',
        '  </entry>',
        '</feed>'
      ].join('\n');
      return makeRes(atom, false);
    }
    if (s.includes('esearch.fcgi')) {
      return makeRes({ esearchresult: { idlist: ['987654'] } });
    }
    if (s.includes('esummary.fcgi')) {
      return makeRes({
        result: {
          '987654': {
            title: 'PubMed Quantum Biology',
            authors: [{ name: 'J. Doe' }],
            pubdate: '2024 May',
            fulljournalname: 'Journal of Biophysics',
            articleids: [{ idtype: 'doi', value: '10.1000/pubmed-q' }]
          }
        }
      });
    }
    if (s.includes('api.semanticscholar.org/graph/v1/paper/search')) {
      return makeRes({
        data: [{
          paperId: 's2paper99',
          title: 'Semantic Scholar Quantum Graph',
          abstract: 'Graph analysis of quantum citations.',
          year: 2025,
          authors: [{ name: 'A. Turing' }],
          citationCount: 42,
          externalIds: { DOI: '10.1000/s2-q' },
          openAccessPdf: { url: 'https://example.org/s2-q.pdf' }
        }]
      });
    }
    throw new Error(`Unexpected fetch URL in mock: ${s}`);
  };

  // 1) SearXNG without configured URL reports 'unavailable' honestly
  const prevEnv = process.env.SEARXNG_URL;
  delete process.env.SEARXNG_URL;
  const unconfEvents = [];
  for await (const ev of registry.search({ text: 'quantum', sources: ['searxng'] }, { fetch: mockFetch, settings: {} })) {
    unconfEvents.push(ev);
  }
  if (prevEnv !== undefined) process.env.SEARXNG_URL = prevEnv;
  const searxUnavail = unconfEvents.find((e) => e.type === 'status' && e.source === 'searxng' && e.status === 'unavailable');
  assert.ok(searxUnavail, 'searxng emits status=unavailable when no URL is configured');

  // 2) Configured SearXNG + all 7 other connectors return valid UnifiedDocuments
  const events = [];
  for await (const ev of registry.search(
    { text: 'quantum', sources: expectedIds, limit: 5 },
    { fetch: mockFetch, settings: { 'ldr.searxng.url': 'https://searx.test.local' } }
  )) {
    events.push(ev);
  }

  const emittedBySource = new Map();
  for (const ev of events) {
    if (ev.type === 'results') {
      const prev = emittedBySource.get(ev.source) || [];
      emittedBySource.set(ev.source, prev.concat(ev.documents));
    }
  }

  for (const id of expectedIds) {
    const docs = emittedBySource.get(id) || [];
    assert.ok(docs.length >= 1, `${id} emitted at least one UnifiedDocument`);
    for (const d of docs) {
      const check = contracts.validateUnifiedDocument(d);
      assert.equal(check.ok, true, `${id} doc passes validateUnifiedDocument: ${check.errors.join('; ')}`);
    }
  }
});

// ---------------------------------------------------------------------------
// c) Unified Discovery Bundle & All 7 Integrated Workspaces
// ---------------------------------------------------------------------------
test('Unified Discovery fde-bundle mounts cleanly, runs single-bar fan-out, switches layouts, and invokes every workspace bridge', async () => {
  const doc = makeDomStub();
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    open() {},
    navigator: { clipboard: { writeText: async () => {} } }
  };
  const sandbox = {
    window: win,
    document: doc,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id)
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const bundleSource = read('renderer/discovery-v2/fde-bundle.js');
  vm.runInNewContext(bundleSource, sandbox, { filename: 'fde-bundle.js' });
  const FDE = sandbox.FDE || win.FDE;
  assert.ok(FDE && typeof FDE.mount === 'function', 'FDE.mount is exported by fde-bundle.js');

  const calls = {
    ipcSearch: 0,
    wikiSearch: 0,
    wikiImport: 0,
    annasSearch: 0,
    annasSaved: 0,
    annasDownloads: 0,
    annasKeyStatus: 0,
    ldrEngines: 0,
    ldrSearch: [],
    hubPapers: 0,
    hubRead: 0,
    browseNavigate: 0,
    browseCapture: 0,
    browseHide: 0,
    assistantStatus: 0,
    assistantAsk: 0,
    hubDownloads: 0,
    hubSetConcurrency: []
  };

  const bridges = {
    ipc: {
      async sources() {
        return {
          ok: true,
          data: [
            { id: 'wikipedia', name: 'Wikipedia', category: 'general', enabled: true },
            { id: 'arxiv', name: 'arXiv', category: 'scientific', enabled: true },
            { id: 'annas-openlib', name: "Anna's Archive / OpenlibExtended", category: 'books', enabled: true }
          ]
        };
      },
      async search(query) {
        calls.ipcSearch += 1;
        return {
          ok: true,
          data: {
            streaming: false,
            events: [
              {
                type: 'results',
                source: 'openalex',
                documents: [{
                  id: 'openalex:W1',
                  fingerprint: 'fp:oa1',
                  kind: 'paper',
                  title: `OpenAlex Study on ${query.text}`,
                  authors: [{ name: 'Marie Curie' }],
                  year: 2024,
                  abstract: 'Federated OpenAlex paper.',
                  source: 'openalex',
                  sourceName: 'OpenAlex',
                  sourceCategory: 'scientific',
                  availability: 'open_access',
                  openAccess: true,
                  fileFormats: ['pdf'],
                  url: 'https://openalex.org/W1'
                }]
              },
              { type: 'done', total: 1, elapsedMs: 12, partial: false }
            ]
          }
        };
      }
    },
    wikipedia: {
      async search({ query }) {
        calls.wikiSearch += 1;
        return {
          ok: true,
          results: [{
            pageid: 77,
            title: `Wikipedia: ${query}`,
            extract: '== Overview ==\nEncyclopedia summary text.',
            wordcount: 1400,
            lang: 'en',
            url: 'https://en.wikipedia.org/wiki/Quantum_topology'
          }]
        };
      },
      async article({ title }) {
        return { ok: true, article: { title, preview: '== Overview ==\nFull article preview.', textLength: 5000, lang: 'en', url: 'https://en.wikipedia.org/wiki/Quantum_topology' } };
      },
      async importArticle({ title }) {
        calls.wikiImport += 1;
        return { ok: true, created: true, book: { id: 'book-wiki-1', title, pageCount: 6 } };
      }
    },
    annas: {
      async keyStatus() {
        calls.annasKeyStatus += 1;
        return { ok: true, configured: true, storage: 'Keychain', hint: '****1234' };
      },
      async status() { return { ok: true, mirrors: [{ tld: 'org', label: 'annas-archive.org' }] }; },
      async settings() { return { ok: true, settings: { pageSize: 20, tld: 'org' } }; },
      async search({ query }) {
        calls.annasSearch += 1;
        return {
          ok: true,
          page: 1,
          hasMore: false,
          results: [{
            md5: 'abcd1234abcd1234abcd1234abcd1234',
            title: `OpenlibExtended Book: ${query}`,
            author: 'Paul Dirac',
            year: 1930,
            format: 'pdf',
            url: 'https://annas-archive.org/md5/abcd1234abcd1234abcd1234abcd1234'
          }]
        };
      },
      async saved() {
        calls.annasSaved += 1;
        return { ok: true, records: [], counts: { all: 0, downloads: 0, references: 0 } };
      },
      async downloads() {
        calls.annasDownloads += 1;
        return { ok: true, items: [], total: 0 };
      },
      async downloadStatus() { return { ok: true, activeCount: 0 }; }
    },
    ldr: {
      async engines() {
        calls.ldrEngines += 1;
        return { ok: true, value: [{ id: 'arxiv' }, { id: 'pubmed' }, { id: 'semantic-scholar' }, { id: 'searxng' }, { id: 'wikipedia' }] };
      },
      async configGet() { return { ok: true, value: { 'engines.searxng.instanceUrl': 'https://searx.example.org' } }; },
      async search({ engine, query }) {
        calls.ldrSearch.push(engine);
        return {
          ok: true,
          value: {
            results: [{
              title: `${engine} hit for ${query}`,
              url: `https://example.org/${engine}`,
              snippet: 'Engine result snippet.'
            }]
          }
        };
      }
    },
    discoveryHub: {
      async papers({ query }) {
        calls.hubPapers += 1;
        return {
          ok: true,
          value: {
            items: [{
              id: 'arxiv:2405.00001',
              arxivId: '2405.00001',
              title: `arXiv Preprint: ${query}`,
              authors: ['Ada Lovelace'],
              year: 2024,
              abstract: 'Preprint abstract.',
              pdfUrl: 'https://arxiv.org/pdf/2405.00001.pdf',
              landingUrl: 'https://arxiv.org/abs/2405.00001'
            }]
          }
        };
      },
      async books() { return { ok: true, value: { items: [] } }; },
      async read(url) {
        calls.hubRead += 1;
        return { ok: true, value: { url, title: 'Fetched Page', text: 'Clean extracted text.', chars: 21 } };
      },
      async assistantStatus() {
        calls.assistantStatus += 1;
        return { ok: true, value: { configured: true, provider: 'Anthropic', model: 'claude' } };
      },
      async ask(payload) {
        calls.assistantAsk += 1;
        return { ok: true, value: { answer: `Answered: ${payload.question || payload.mode}` } };
      },
      async downloads() {
        calls.hubDownloads += 1;
        return { ok: true, value: { items: [], stats: { running: 0, queued: 0, done: 0, failed: 0, bytes: 0, bytesPerSecond: 0, concurrency: 4, paused: false } } };
      },
      async setConcurrency(n) {
        calls.hubSetConcurrency.push(n);
        return { ok: true };
      },
      browse: {
        async state() { return { ok: true, value: { open: false, visible: false, url: '', title: '' } }; },
        async navigate(url) {
          calls.browseNavigate += 1;
          return { ok: true, state: { open: true, visible: true, url, title: 'Example Domain', canGoBack: false, canGoForward: false } };
        },
        async capture() {
          calls.browseCapture += 1;
          return { ok: true, value: { url: 'https://example.org', title: 'Example Domain', text: 'Captured body', chars: 13 } };
        },
        async bounds() { return { ok: true }; },
        async show() { return { ok: true }; },
        async hide() {
          calls.browseHide += 1;
          return { ok: true };
        }
      }
    }
  };

  const host = doc.createElement('section');
  host.id = 'unified-discovery-root';
  doc.body.appendChild(host);

  const mounted = FDE.mount(host, bridges);
  await flushMicrotasks();

  // 1) All 8 workspace tabs rendered
  const tabLabels = host.querySelectorAll('.fde-workspace-tab').map((t) => t.textContent);
  assert.deepEqual(tabLabels, [
    'All Results',
    'Wikipedia',
    'Academic',
    'Free Engines & SearXNG',
    "OpenlibExtended & Anna's",
    'Web Browser',
    'Assistant',
    'Downloads'
  ]);

  // 2) Single search bar triggers ipc.search + parallel fan-out + telemetry strip
  const searchInput = host.querySelector('input[aria-label="Discovery search"]');
  assert.ok(searchInput, 'single search input present');
  searchInput.value = 'quantum topology';
  searchInput.dispatchEvent({ type: 'input', bubbles: true });
  const searchForm = host.querySelector('form.fde-search');
  searchForm.dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(10);

  assert.equal(calls.ipcSearch, 1, 'primary ipc.search called');
  assert.ok(calls.wikiSearch >= 1, 'fan-out invoked wikipedia.search');
  assert.ok(calls.annasSearch >= 1, 'fan-out invoked annas.search');
  assert.ok(calls.ldrSearch.includes('searxng'), 'fan-out invoked ldr.search(searxng)');
  assert.ok(calls.hubPapers >= 1, 'fan-out invoked discoveryHub.papers');

  const results = mounted.state.results || [];
  assert.ok(results.length >= 4, `expected >= 4 unified results, got ${results.length}`);
  const telemetryPills = host.querySelectorAll('.fde-telemetry__pill');
  assert.ok(telemetryPills.length >= 4, 'telemetry strip renders source pills');

  // 3) Layout modes: cards, compact, grouped
  assert.equal(host.querySelectorAll('.fde-card').length >= 4, true, 'cards layout renders result cards');

  host.querySelector('[data-fde-layout="compact"]').click();
  await flushMicrotasks();
  assert.ok(host.querySelector('.fde-results--compact'), 'compact layout applies .fde-results--compact');
  assert.ok(host.querySelectorAll('.fde-card--compact').length >= 4, 'compact layout renders compact rows');

  host.querySelector('[data-fde-layout="grouped"]').click();
  await flushMicrotasks();
  const groupBuckets = host.querySelectorAll('.fde-group');
  assert.ok(groupBuckets.length >= 3, `grouped layout creates source buckets (got ${groupBuckets.length})`);

  // 4) Switch into EACH of the 7 workspaces and exercise real bridges
  // 4.1 Wikipedia
  host.querySelector('[data-fde-workspace="wikipedia"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.wikiSearch >= 2 || host.querySelectorAll('.fde-wiki__card').length >= 1, 'wikipedia workspace searched');
  const wikiImportBtn = host.querySelector('.fde-wiki__card .fde-card__action--primary');
  assert.ok(wikiImportBtn, 'wikipedia import button rendered');
  wikiImportBtn.click();
  await flushMicrotasks();
  assert.equal(calls.wikiImport, 1, 'wikipedia.importArticle invoked');

  // 4.2 Academic
  host.querySelector('[data-fde-workspace="academic"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.ldrSearch.includes('arxiv'), 'academic workspace invoked ldr.search(arxiv)');
  assert.ok(calls.ldrSearch.includes('pubmed'), 'academic workspace invoked ldr.search(pubmed)');
  assert.ok(calls.ldrSearch.includes('semantic-scholar'), 'academic workspace invoked ldr.search(semantic-scholar)');
  assert.ok(calls.hubPapers >= 2, 'academic workspace invoked discoveryHub.papers');

  // 4.3 Free Engines & SearXNG
  host.querySelector('[data-fde-workspace="engines"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.ldrEngines >= 1, 'engines workspace invoked ldr.engines');
  const engineForm = host.querySelector('form.fde-engines__bar');
  engineForm.dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(8);
  const fetchInput = host.querySelector('input[aria-label="URL to fetch"]');
  fetchInput.value = 'https://example.org/paper';
  fetchInput.dispatchEvent({ type: 'input', bubbles: true });
  host.querySelector('form.fde-engines__fetch-form').dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(8);
  assert.equal(calls.hubRead, 1, 'engines URL Fetcher invoked discoveryHub.read');

  // 4.4 OpenlibExtended & Anna's
  host.querySelector('[data-fde-workspace="openlib"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.annasKeyStatus >= 1, 'openlib workspace invoked annas.keyStatus');
  const openlibInput = host.querySelector('input[aria-label="Search OpenlibExtended and Anna\'s Archive"]');
  openlibInput.value = 'Dirac';
  openlibInput.dispatchEvent({ type: 'input', bubbles: true });
  host.querySelector('.fde-openlib form.fde-ws__bar').dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(8);
  assert.ok(calls.annasSearch >= 2, 'openlib workspace invoked annas.search');
  host.querySelector('[data-openlib-tab="saved"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.annasSaved >= 1, 'openlib Saved Books tab invoked annas.saved');
  host.querySelector('[data-openlib-tab="downloads"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.annasDownloads >= 1, 'openlib Downloads tab invoked annas.downloads');

  // 4.5 Web Browser
  host.querySelector('[data-fde-workspace="browser"]').click();
  await flushMicrotasks(8);
  const addrInput = host.querySelector('input[aria-label="Browser address"]');
  addrInput.value = 'https://example.org';
  addrInput.dispatchEvent({ type: 'input', bubbles: true });
  host.querySelector('form.fde-browser__bar').dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(8);
  assert.equal(calls.browseNavigate, 1, 'browser workspace invoked discoveryHub.browse.navigate');
  const readPageBtn = host.querySelectorAll('.fde-browser__tools button').find((b) => b.textContent === 'Read Page');
  assert.ok(readPageBtn, 'Read Page button present');
  readPageBtn.click();
  await flushMicrotasks(8);
  assert.equal(calls.browseCapture, 1, 'browser Read Page invoked discoveryHub.browse.capture');

  // 4.6 Assistant (also verifies leaving browser hides BrowserView!)
  host.querySelector('[data-fde-workspace="assistant"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.browseHide >= 1, 'switching away from browser invoked discoveryHub.browse.hide');
  assert.ok(calls.assistantStatus >= 1, 'assistant workspace invoked discoveryHub.assistantStatus');
  const askInput = host.querySelector('input[aria-label="Ask assistant"]');
  askInput.value = 'Summarize key findings';
  askInput.dispatchEvent({ type: 'input', bubbles: true });
  host.querySelector('form.fde-assistant__form').dispatchEvent({ type: 'submit', bubbles: true });
  await flushMicrotasks(8);
  assert.equal(calls.assistantAsk, 1, 'assistant workspace invoked discoveryHub.ask');

  // 4.7 Downloads
  host.querySelector('[data-fde-workspace="downloads"]').click();
  await flushMicrotasks(8);
  assert.ok(calls.hubDownloads >= 1, 'downloads workspace invoked discoveryHub.downloads');
  const concSelect = host.querySelector('select[aria-label="Parallel download concurrency"]');
  assert.ok(concSelect, 'concurrency selector present in downloads workspace');
  concSelect.value = '6';
  concSelect.dispatchEvent({ type: 'change', bubbles: true });
  await flushMicrotasks(8);
  assert.deepEqual(calls.hubSetConcurrency, [6], 'downloads workspace invoked discoveryHub.setConcurrency');

  mounted.destroy();
});

// ---------------------------------------------------------------------------
// d) Explore Overhaul
// ---------------------------------------------------------------------------
test('Explore overhaul: Spotlight hero, Reading Trail meters, Discipline Explorer, Quick Preview modal & Unified Discovery launch', () => {
  const hubJs = read('renderer/discovery-hub.js');
  const hubCss = read('renderer/discovery-hub.css');

  // JS features
  assert.match(hubJs, /function buildSpotlightCard\(/, 'Spotlight hero card builder exists');
  assert.match(hubJs, /hub-explore-spotlight/, 'Spotlight hero class rendered');
  assert.match(hubJs, /hub-explore__topic-meter/, 'Reading Trail affinity meter rendered');
  assert.match(hubJs, /hub-explore__topic-fill/, 'Reading Trail affinity meter fill rendered');
  assert.match(hubJs, /Explore by Academic Discipline/, 'Discipline Explorer heading exists');
  assert.match(hubJs, /hub-category-card/, 'Discipline Explorer category cards exist');
  assert.match(hubJs, /function openExplorePreviewModal\(/, 'Quick Preview modal builder exists');
  assert.match(hubJs, /hub-explore-modal/, 'Quick Preview modal classes exist');
  assert.match(hubJs, /function openInUnifiedDiscovery\(/, 'Open in Unified Discovery helper exists');
  assert.match(hubJs, /Open in Unified Discovery/, 'Open in Unified Discovery button label exists');
  assert.match(hubJs, /window\.UnifiedDiscovery/, 'references window.UnifiedDiscovery');
  assert.match(hubJs, /openWorkspace/, 'launches UnifiedDiscovery.openWorkspace');

  // CSS rules
  for (const selector of [
    '.hub-explore-spotlight',
    '.hub-explore__topic-meter',
    '.hub-explore__topic-fill',
    '.hub-categories-grid',
    '.hub-category-card',
    '.hub-explore-modal'
  ]) {
    assert.ok(hubCss.includes(selector), `discovery-hub.css styles ${selector}`);
  }
});
