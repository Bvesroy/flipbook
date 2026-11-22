// test/research-result-cards.test.js
// FEATURE 04 — ADVANCED RESEARCH RESULT CARDS
// Full specification test suite testing against real repository records (arXiv Atom feed).
// Verifies:
// 1. Result card design & source-specific metadata (no fabricated fields)
// 2. 7 distinct availability indicator states
// 3. 9 quick actions with honest capability gating (no active buttons for unavailable features)
// 4. Research details panel (abstract, complete authors, publication info, citations, versions, related papers)
// 5. Version comparison (preprint, accepted manuscript, published version, updated version)
// 6. Layout options (compact list, detailed list, grid, large research cards) + persistence
// 7. Completion & real repository records

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const atom = require(path.join(ROOT, 'main', 'arxiv', 'atom.js'));

// Read real arXiv search feed fixture
const fixtureXml = fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'arxiv', 'search-atom.xml'), 'utf8');
const feed = atom.parseFeed(fixtureXml);
const realRecords = feed.entries;

// Minimal simulated browser environment for renderer/research.js
function createBrowserEnvironment() {
  const storeState = {
    view: 'research',
    researchView: 'search',
    researchCategory: null
  };

  const localStorageMap = new Map();

  const windowMock = {
    FB: {
      $: () => null,
      formatBytes: (bytes) => `${bytes} B`,
      formatDate: (d) => new Date(d).toISOString().slice(0, 10),
      plural: (n, s, p) => (n === 1 ? s : p || `${s}s`),
      toast: () => {},
      confirm: async () => true
    },
    Store: {
      state: storeState,
      openResearch: () => {},
      openBook: () => {}
    },
    Library: {
      openBook: () => {},
      bookCard: () => ({ appendChild: () => {} })
    },
    Icons: {
      icon: (name, opts) => {
        const span = {
          tagName: 'SPAN',
          className: `icon icon--${name}`,
          dataset: { icon: name }
        };
        return span;
      }
    },
    localStorage: {
      getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
      setItem: (k, v) => localStorageMap.set(k, String(v)),
      removeItem: (k) => localStorageMap.delete(k),
      clear: () => localStorageMap.clear()
    },
    flipbook: {
      research: {
        save: async (p) => ({ ok: true, book: { id: 101, title: p.title } }),
        download: async (id) => ({ ok: true, downloaded: true, bytes: 450000 }),
        citation: async (p) => ({ ok: true, citation: { text: `@article{sample,\n  title={${p.paper ? p.paper.title : 'Sample'}}\n}`, format: p.format } }),
        openExternal: () => {},
        categories: async () => ({ taxonomy: [] }),
        overview: async () => ({ ok: true }),
        search: async () => ({ ok: true, total: 1, entries: [] }),
        latest: async () => ({ ok: true, entries: [] })
      },
      collections: {
        list: async () => [{ id: 1, name: 'AI Papers', bookCount: 3 }],
        addItem: async () => ({ ok: true }),
        create: async (data) => ({ id: 2, ...data })
      },
      discovery: {
        queue: {
          add: async () => ({ ok: true })
        },
        openExternal: () => {}
      }
    },
    navigator: {
      clipboard: {
        writeText: async () => {}
      }
    }
  };

  // Minimal DOM Element Mock
  class MockElement {
    constructor(tagName, className, textContent = '') {
      this.tagName = String(tagName).toUpperCase();
      this.className = className || '';
      this._textContent = textContent;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this._listeners = new Map();
      this.hidden = false;
      this.disabled = false;
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent || '';
      return this.children.map((c) => (c && c.textContent) || '').join('');
    }

    set textContent(val) {
      this._textContent = String(val == null ? '' : val);
      this.children = [];
    }

    get classList() {
      const self = this;
      return {
        add(...tokens) {
          const classes = new Set((self.className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) classes.add(t);
          self.className = Array.from(classes).join(' ');
        },
        remove(...tokens) {
          const classes = new Set((self.className || '').split(/\s+/).filter(Boolean));
          for (const t of tokens) classes.delete(t);
          self.className = Array.from(classes).join(' ');
        },
        toggle(token, force) {
          const classes = new Set((self.className || '').split(/\s+/).filter(Boolean));
          const has = classes.has(token);
          const shouldAdd = force !== undefined ? force : !has;
          if (shouldAdd) classes.add(token);
          else classes.delete(token);
          self.className = Array.from(classes).join(' ');
          return shouldAdd;
        },
        contains(token) {
          const classes = new Set((self.className || '').split(/\s+/).filter(Boolean));
          return classes.has(token);
        }
      };
    }

    setAttribute(name, val) {
      this.attributes.set(name, String(val));
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = String(val);
      }
    }

    getAttribute(name) {
      return this.attributes.get(name) || null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    appendChild(child) {
      if (child) this.children.push(child);
      return child;
    }

    append(...children) {
      for (const c of children) this.appendChild(c);
    }

    replaceChildren(...children) {
      this.children = [...children];
    }

    remove() {
      this._removed = true;
    }

    addEventListener(event, fn) {
      if (!this._listeners.has(event)) this._listeners.set(event, []);
      this._listeners.get(event).push(fn);
    }

    dispatchEvent(event) {
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) fn(event);
    }

    click() {
      this.dispatchEvent({ type: 'click', stopPropagation: () => {}, preventDefault: () => {}, currentTarget: this });
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }

    querySelectorAll(sel) {
      const parts = sel.trim().split(/\s+/);
      let currentMatches = [this];

      for (const part of parts) {
        const nextMatches = [];
        const matchElement = (el) => {
          let matched = false;
          if (part.startsWith('.')) {
            const cls = part.slice(1);
            if (el.className && el.className.split(/\s+/).includes(cls)) matched = true;
          } else if (part.startsWith('[') && part.endsWith(']')) {
            const attr = part.slice(1, -1);
            if (el.getAttribute && el.getAttribute(attr)) matched = true;
          } else if (el.tagName && el.tagName.toLowerCase() === part.toLowerCase()) {
            matched = true;
          }
          if (matched) nextMatches.push(el);
          for (const child of el.children || []) matchElement(child);
        };

        for (const root of currentMatches) {
          for (const child of root.children || []) matchElement(child);
        }
        currentMatches = nextMatches;
      }
      return currentMatches;
    }

    contains(node) {
      if (node === this) return true;
      for (const c of this.children) {
        if (c.contains && c.contains(node)) return true;
      }
      return false;
    }

    getBoundingClientRect() {
      return { top: 0, left: 0, bottom: 40, right: 120, width: 120, height: 40 };
    }
  }

  const documentMock = {
    createElement: (tag, className, text) => new MockElement(tag, className, text),
    createDocumentFragment: () => new MockElement('FRAGMENT'),
    body: new MockElement('BODY'),
    querySelector: (sel) => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const sandbox = {
    window: windowMock,
    document: documentMock,
    localStorage: windowMock.localStorage,
    navigator: windowMock.navigator,
    setTimeout: (fn) => fn(),
    clearTimeout: () => {},
    setInterval: () => {},
    clearInterval: () => {},
    URL: globalThis.URL,
    Date: globalThis.Date,
    Math: globalThis.Math,
    console: globalThis.console
  };
  sandbox.window.document = documentMock;
  sandbox.window.window = sandbox.window;

  // Execute renderer/research.js in the sandbox
  const code = fs.readFileSync(path.join(ROOT, 'renderer', 'research.js'), 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  return {
    window: sandbox.window,
    cards: sandbox.window.ResearchResultCards,
    research: sandbox.window.Research
  };
}

describe('FEATURE 04 — ADVANCED RESEARCH RESULT CARDS', () => {
  let env;

  beforeEach(() => {
    env = createBrowserEnvironment();
  });

  // --------------------------------------------------------------------------
  // 1. Result card design
  // --------------------------------------------------------------------------
  test('1. Result card displays authentic repository metadata without fabrication', () => {
    assert.ok(env.cards, 'ResearchResultCards is exported');
    assert.strictEqual(realRecords.length >= 2, true, 'At least 2 real records loaded from test fixture');

    const paper1 = realRecords[0]; // 2211.02350v1
    const cardEl = env.cards.paperCard(paper1, { layout: 'detailed' });

    assert.ok(cardEl, 'Card element rendered');
    assert.strictEqual(cardEl.className.includes('rcard--detailed'), true);

    // Title
    const titleEl = cardEl.querySelector('.rcard__title');
    assert.ok(titleEl, 'Title is rendered');
    assert.strictEqual(titleEl.textContent, 'Tierkreis: A Dataflow Framework for Hybrid Quantum-Classical Computing');

    // Authors
    const authorsEl = cardEl.querySelector('.rcard__authors');
    assert.ok(authorsEl, 'Author list preview rendered');
    assert.strictEqual(authorsEl.textContent.includes('Seyon Sivarajah'), true);

    // Year & Journal / Conference
    const idEl = cardEl.querySelector('.rcard__id');
    assert.ok(idEl, 'Publication/ID metadata row is rendered');
    assert.strictEqual(idEl.textContent.includes('2022'), true, 'Year 2022 present');
    assert.strictEqual(idEl.textContent.includes('2022 IEEE/ACM Third International Workshop'), true, 'Journal/workshop present');
    assert.strictEqual(idEl.textContent.includes('arXiv:2211.02350v1'), true, 'arXiv identifier present');

    // Abstract preview
    const absEl = cardEl.querySelector('.rcard__abstract');
    assert.ok(absEl, 'Abstract preview rendered');
    assert.strictEqual(absEl.textContent.startsWith('We present Tierkreis'), true);

    // Research Category & Source & Doc Type
    const catBadges = cardEl.querySelectorAll('.rbadge--cat');
    assert.strictEqual(catBadges.length > 0, true, 'Category badge present');
    assert.strictEqual(catBadges[0].textContent, 'quant-ph');

    const sourceBadge = cardEl.querySelector('.rbadge--source');
    assert.ok(sourceBadge, 'Source badge rendered');
    assert.strictEqual(sourceBadge.textContent, 'arXiv');

    const typeBadge = cardEl.querySelector('.rbadge--type');
    assert.ok(typeBadge, 'Document type badge rendered');
    // Has a journal ref
    assert.strictEqual(typeBadge.textContent, 'Journal Article');

    // DOI badge
    const doiBadge = cardEl.querySelector('.rbadge--doi');
    assert.ok(doiBadge, 'DOI badge rendered when available');
    assert.strictEqual(doiBadge.textContent, 'DOI: 10.1109/QCS56647.2022.00007');

    // Peer-review status
    const peerBadge = cardEl.querySelector('.rbadge--peer-reviewed');
    assert.ok(peerBadge, 'Peer review verified badge rendered for verified journal/workshop record');
    assert.strictEqual(peerBadge.textContent, 'Peer-reviewed');

    // File formats badge
    const formatBadges = cardEl.querySelectorAll('.rbadge--format');
    assert.strictEqual(formatBadges.length >= 1, true, 'Format badges rendered');
    const formats = formatBadges.map((b) => b.textContent);
    assert.strictEqual(formats.includes('PDF'), true);

    // Cover / Thumbnail element
    const coverEl = cardEl.querySelector('.rcard__cover');
    assert.ok(coverEl, 'Cover container rendered');
    const coverCat = coverEl.querySelector('.rcard__cover-cat');
    assert.strictEqual(coverCat.textContent, 'quant-ph');
  });

  // --------------------------------------------------------------------------
  // 2. Availability indicators
  // --------------------------------------------------------------------------
  test('2. Availability indicators support all 7 distinct states with clear meaning', () => {
    const { resolveAvailability } = env.cards;

    // State 1: PDF available
    const st1 = resolveAvailability({ pdfUrl: 'https://arxiv.org/pdf/2211.02350', arxivId: '2211.02350' });
    assert.strictEqual(st1.status, 'pdf_available');
    assert.strictEqual(st1.label, 'PDF available');
    assert.strictEqual(st1.canOpen, true);
    assert.strictEqual(st1.canDownload, true);

    // State 2: Full text available
    const st2 = resolveAvailability({ hasFullText: true, readOnlineUrl: 'https://example.org/full' });
    assert.strictEqual(st2.status, 'fulltext_available');
    assert.strictEqual(st2.label, 'Full text available');
    assert.strictEqual(st2.canOpen, true);

    // State 3: External access only
    const st3 = resolveAvailability({ landingUrl: 'https://nature.com/articles/123' });
    assert.strictEqual(st3.status, 'external_only');
    assert.strictEqual(st3.label, 'External access only');
    assert.strictEqual(st3.canOpen, false);
    assert.strictEqual(st3.canDownload, false);

    // State 4: Open-access copy found
    const st4 = resolveAvailability({ isOpenAccess: true, oaStatus: 'gold', openAccessPdf: { url: 'https://repo.org/oa.pdf' } });
    assert.strictEqual(st4.status, 'oa_found');
    assert.strictEqual(st4.label, 'Open-access copy found');

    // State 5: Login required
    const st5 = resolveAvailability({ doi: '10.1016/j.cell.2024.01', isOpenAccess: false });
    assert.strictEqual(st5.status, 'login_required');
    assert.strictEqual(st5.label, 'Login required');
    assert.strictEqual(st5.canOpen, false);
    assert.strictEqual(st5.canDownload, false);

    // State 6: Restricted access
    const st6 = resolveAvailability({ restricted: true, embargoed: true });
    assert.strictEqual(st6.status, 'restricted');
    assert.strictEqual(st6.label, 'Restricted access');
    assert.strictEqual(st6.canOpen, false);
    assert.strictEqual(st6.canDownload, false);

    // State 7: File temporarily unavailable
    const st7 = resolveAvailability({ unavailable: true });
    assert.strictEqual(st7.status, 'unavailable');
    assert.strictEqual(st7.label, 'File temporarily unavailable');
    assert.strictEqual(st7.canOpen, false);
    assert.strictEqual(st7.canDownload, false);

    // Verify indicator badge on rendered card
    const cardLogin = env.cards.paperCard({ title: 'Gated Paper', doi: '10.1234/567', isOpenAccess: false });
    const indLogin = cardLogin.querySelector('.avail-badge--login');
    assert.ok(indLogin, 'Login required indicator attached to card');
    assert.strictEqual(indLogin.textContent.includes('Login required'), true);
  });

  // --------------------------------------------------------------------------
  // 3. Quick actions
  // --------------------------------------------------------------------------
  test('3. Quick actions: all 9 actions functional; disabled for unavailable features', () => {
    const paper1 = realRecords[0]; // fully available record with PDF & DOI
    const card1 = env.cards.paperCard(paper1);
    const actions = card1.querySelector('.rcard__actions');
    assert.ok(actions, 'Action container rendered');

    // Check all 9 buttons exist
    const buttons = actions.querySelectorAll('button');
    assert.strictEqual(buttons.length, 9, 'All 9 quick action buttons present on full card');

    const btnTexts = buttons.map((b) => b.textContent.trim());
    assert.strictEqual(btnTexts.includes('Open'), true);
    assert.strictEqual(btnTexts.includes('Download PDF'), true);
    assert.strictEqual(btnTexts.includes('Save to Flipbook'), true);
    assert.strictEqual(btnTexts.includes('Collection'), true);
    assert.strictEqual(btnTexts.includes('Bookmark'), true);
    assert.strictEqual(btnTexts.includes('Details'), true);
    assert.strictEqual(btnTexts.includes('Copy DOI'), true);
    assert.strictEqual(btnTexts.includes('Source'), true);
    assert.strictEqual(btnTexts.includes('Versions'), true);

    // Verify paper with NO DOI disables "Copy DOI"
    const paperNoDoi = { title: 'Preprint with no DOI', arxivId: '2501.99999', pdfUrl: 'https://arxiv.org/pdf/2501.99999' };
    const cardNoDoi = env.cards.paperCard(paperNoDoi);
    const doiBtn = cardNoDoi.querySelectorAll('.rcard__actions button').find((b) => b.textContent.includes('Copy DOI'));
    assert.ok(doiBtn, 'Copy DOI button found');
    assert.strictEqual(doiBtn.disabled, true, 'Copy DOI button is disabled when paper has no DOI');
    assert.strictEqual(doiBtn.className.includes('is-disabled'), true);

    // Verify paper with restricted access disables Open and Download
    const paperRestricted = { title: 'Restricted Paper', restricted: true };
    const cardRestricted = env.cards.paperCard(paperRestricted);
    const openBtn = cardRestricted.querySelectorAll('.rcard__actions button').find((b) => b.textContent.includes('Open'));
    const dlBtn = cardRestricted.querySelectorAll('.rcard__actions button').find((b) => b.textContent.includes('Download'));
    assert.strictEqual(openBtn.disabled, true, 'Open button is disabled when document is restricted');
    assert.strictEqual(dlBtn.disabled, true, 'Download button is disabled when document has no PDF');
  });

  // --------------------------------------------------------------------------
  // 4. Research details panel
  // --------------------------------------------------------------------------
  test('4. Research details panel renders complete metadata and tabbed sections', () => {
    const paper = realRecords[1]; // 2403.02240v5 (Quantum Computing: Vision and Challenges)
    const detailsContent = env.cards.buildResearchDetailsContent(paper, { isDrawer: true });

    assert.ok(detailsContent, 'Details content generated');

    // Title & Authors
    const title = detailsContent.querySelector('.rdetails__title');
    assert.strictEqual(title.textContent, 'Quantum Computing: Vision and Challenges');

    const authors = detailsContent.querySelector('.rdetails__authors');
    assert.strictEqual(authors.textContent.includes('Sukhpal Singh Gill'), true);
    assert.strictEqual(authors.textContent.includes('Oktay Cetinkaya'), true);

    // Tabs exist
    const tabs = detailsContent.querySelectorAll('.research-tab');
    assert.strictEqual(tabs.length >= 5, true, 'Tabs for overview, details, versions, citations, related');

    // Tab panels
    const panels = detailsContent.querySelectorAll('.rdetails__panel');
    assert.strictEqual(panels.length >= 5, true, 'At least 5 tab panels');

    // Overview panel: full abstract
    const absSection = detailsContent.querySelector('.rdetails__abstract-text');
    assert.ok(absSection, 'Full abstract rendered in overview panel');
    assert.strictEqual(absSection.textContent.startsWith('The recent development of quantum computing'), true);

    // Author comments
    const commSection = detailsContent.querySelector('.rdetails__comment-text');
    assert.ok(commSection, 'Comments & notes rendered');
    assert.strictEqual(commSection.textContent.includes('Elsevier Book'), true);

    // Publication details
    const dls = detailsContent.querySelectorAll('.research-detail__meta');
    assert.strictEqual(dls.length >= 1, true, 'Publication details DL rendered');
  });

  // --------------------------------------------------------------------------
  // 5. Version comparison
  // --------------------------------------------------------------------------
  test('5. Version comparison accurately identifies Preprint, Updated, Accepted, and Published versions', () => {
    const { analyzeVersions } = env.cards;

    // Paper 2403.02240v5 has version 5, comments indicating acceptance, journal ref in Morgan Kaufmann book
    const paper5 = realRecords[1];
    const versions = analyzeVersions(paper5);

    assert.ok(Array.isArray(versions));
    assert.strictEqual(versions.length >= 2, true, 'Multiple versions detected');

    const types = versions.map((v) => v.type);
    assert.strictEqual(types.includes('preprint'), true, 'Preprint v1 tracked');
    assert.strictEqual(types.includes('updated'), true, 'Updated v5 tracked');
    assert.strictEqual(types.includes('published'), true, 'Published version of record tracked');

    const publishedVer = versions.find((v) => v.type === 'published');
    assert.ok(publishedVer, 'Published version of record is present');
    assert.strictEqual(publishedVer.typeLabel, 'Published version');
    assert.strictEqual(publishedVer.isCurrent, true);
    assert.strictEqual(publishedVer.repository.includes('Morgan Kaufmann') || publishedVer.repository.includes('Journal'), true);

    // Check version row rendering inside details panel
    const details = env.cards.buildResearchDetailsContent(paper5, { initialTab: 'versions' });
    const versionRows = details.querySelectorAll('.version-row');
    assert.strictEqual(versionRows.length >= 2, true, 'Version rows rendered in table');
    const versionBadges = details.querySelectorAll('.version-badge');
    assert.strictEqual(versionBadges.length >= 2, true, 'Version badges rendered');
  });

  // --------------------------------------------------------------------------
  // 6. Layout options & persistence
  // --------------------------------------------------------------------------
  test('6. Layout options: Compact, Detailed, Grid, Large cards with localStorage persistence', () => {
    const { LAYOUT_OPTIONS, getSavedLayout, setSavedLayout, layoutSwitcher, paperCard } = env.cards;

    assert.strictEqual(LAYOUT_OPTIONS.length, 4, '4 layout options defined');
    const ids = Array.from(LAYOUT_OPTIONS).map((o) => o.id);
    assert.deepEqual(JSON.parse(JSON.stringify(ids)), ['compact', 'detailed', 'grid', 'large']);


    // Persistence test
    setSavedLayout('grid');
    assert.strictEqual(getSavedLayout(), 'grid', 'Grid layout persisted');

    setSavedLayout('large');
    assert.strictEqual(getSavedLayout(), 'large', 'Large layout persisted');

    // Layout switcher control test
    let switchedTo = null;
    const switcherEl = layoutSwitcher('detailed', (l) => {
      switchedTo = l;
    });
    assert.ok(switcherEl, 'Switcher element rendered');

    const buttons = switcherEl.querySelectorAll('.rlayout-btn');
    assert.strictEqual(buttons.length, 4, '4 switcher buttons rendered');

    // Click 'grid'
    const gridBtn = buttons.find((b) => b.dataset.layout === 'grid');
    assert.ok(gridBtn, 'Grid button found');
    gridBtn.click();
    assert.strictEqual(switchedTo, 'grid', 'Switch callback fired with grid');
    assert.strictEqual(getSavedLayout(), 'grid', 'Stored layout updated on click');

    // Card rendering under each layout
    const paper = realRecords[0];
    const cCompact = paperCard(paper, { layout: 'compact' });
    assert.strictEqual(cCompact.className.includes('rcard--compact'), true);

    const cDetailed = paperCard(paper, { layout: 'detailed' });
    assert.strictEqual(cDetailed.className.includes('rcard--detailed'), true);

    const cGrid = paperCard(paper, { layout: 'grid' });
    assert.strictEqual(cGrid.className.includes('rcard--grid'), true);

    const cLarge = paperCard(paper, { layout: 'large' });
    assert.strictEqual(cLarge.className.includes('rcard--large'), true);
  });

  // --------------------------------------------------------------------------
  // 7. Window.Research integration
  // --------------------------------------------------------------------------
  test('7. Window.Research exposed methods are wired cleanly', () => {
    assert.ok(env.research, 'window.Research is defined');
    assert.strictEqual(typeof env.research.createCard, 'function');
    assert.strictEqual(typeof env.research.openDetails, 'function');
    assert.strictEqual(typeof env.research.resolveAvailability, 'function');
    assert.strictEqual(typeof env.research.analyzeVersions, 'function');
    assert.strictEqual(typeof env.research.layoutSwitcher, 'function');
    assert.strictEqual(typeof env.research.renderResultsList, 'function');
  });
});
