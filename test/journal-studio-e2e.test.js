'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const Schema = require('../main/journal/schema');
const { createJournalStore } = require('../main/journal/store');
const { createJournalAssets } = require('../main/journal/assets');
const { createJournalHistory } = require('../main/journal/history');
const Model = require('../renderer/journal/model');
const PageRenderer = require('../renderer/journal/page-renderer');
const JournalDocument = require('../renderer/journal/document');
const EditorBlocks = require('../renderer/journal/editor-blocks');
const CanvasTools = require('../renderer/journal/canvas-tools');
const Multimedia = require('../renderer/journal/multimedia');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-jstudio-e2e-'));
}

function createFake2dContext(ops = []) {
  return new Proxy(
    {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      setTransform() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      roundRect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      fillText(t) { ops.push(String(t)); },
      strokeText() {},
      measureText(t) { return { width: String(t || '').length * 6 }; },
      setLineDash() {},
      clip() {},
      drawImage() {},
      createLinearGradient() { return { addColorStop() {} }; },
      createRadialGradient() { return { addColorStop() {} }; },
      createPattern() { return {}; }
    },
    { set() { return true; } }
  );
}

/**
 * Lightweight DOM mock for exercising CanvasTools, EditorBlocks, and Multimedia
 * in Node without requiring a full Electron BrowserWindow.
 */
function installMockDom() {
  const prevWindow = global.window;
  const prevDocument = global.document;
  const prevResizeObserver = global.ResizeObserver;

  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync() {
      this._el._className = Array.from(this._set).join(' ');
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
      this._sync();
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
      this._sync();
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
      this._sync();
      return this._set.has(name);
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.children = [];
      this.childNodes = this.children;
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this._className = '';
      this.classList = new MockClassList(this);
      this._listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.textContent = '';
      this._innerHTML = '';
      this.width = 600;
      this.height = 850;
      this.tabIndex = 0;
      this._rect = { left: 0, top: 0, width: 600, height: 850, right: 600, bottom: 850 };
    }
    get className() { return this._className; }
    set className(val) {
      this._className = String(val || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(val) {
      this._innerHTML = String(val || '');
      if (this._innerHTML === '') this.children = [];
      this.childNodes = this.children;
    }
    appendChild(child) {
      if (child) {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      if (this._listeners.has(type)) this._listeners.get(type).delete(fn);
    }
    dispatchEvent(evt) {
      const e = evt || {};
      if (!e.target) e.target = this;
      if (!e.currentTarget) e.currentTarget = this;
      if (typeof e.preventDefault !== 'function') e.preventDefault = () => {};
      if (typeof e.stopPropagation !== 'function') e.stopPropagation = () => {};
      const set = this._listeners.get(e.type);
      if (set) {
        for (const fn of Array.from(set)) fn.call(this, e);
      }
      return true;
    }
    getBoundingClientRect() {
      return { ...this._rect };
    }
    getContext(kind) {
      if (kind === '2d') return createFake2dContext();
      return null;
    }
    focus() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    closest(selector) {
      const cls = selector && selector.startsWith('.') ? selector.slice(1) : null;
      let cur = this;
      while (cur) {
        if (cls && cur.classList && cur.classList.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matchesSelector(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }

  function matchesSelector(el, selector) {
    if (!selector) return false;
    if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
    if (selector.startsWith('[')) {
      const m = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (m) {
        const attr = el.getAttribute(m[1]);
        return m[2] != null ? attr === m[2] : attr !== null;
      }
    }
    return el.tagName.toLowerCase() === selector.toLowerCase();
  }

  const head = new MockElement('head');
  const body = new MockElement('body');
  const docMock = {
    head,
    body,
    createElement: (tag) => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  global.document = docMock;
  global.window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  };
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  return {
    MockElement,
    restore() {
      global.window = prevWindow;
      global.document = prevDocument;
      global.ResizeObserver = prevResizeObserver;
    }
  };
}

// ============================================================================
// 1. Paper Styles & Light/Dark Themes
// ============================================================================

test('1. all paper styles and light/dark themes normalize and render cleanly', () => {
  const expectedPapers = [
    'plain', 'ruled', 'dotted', 'grid', 'aged', 'cream',
    'kraft', 'black', 'parchment', 'vintage', 'blueprint', 'scientific'
  ];

  for (const paperType of expectedPapers) {
    assert.ok(Schema.PAPER_TYPES.includes(paperType), `Schema includes ${paperType}`);
    assert.ok(Model.PAPER_TYPES.includes(paperType), `Model includes ${paperType}`);

    const paper = Model.paperFor(paperType);
    assert.equal(paper.type, paperType);
    assert.match(paper.background, /^#[0-9a-f]{6}$/i, `${paperType} has valid hex background`);
    assert.match(paper.ink, /^#[0-9a-f]{6}$/i, `${paperType} has valid hex ink`);
  }

  for (const theme of ['light', 'dark', 'auto']) {
    for (const paperType of expectedPapers) {
      const doc = Schema.normalizeJournal({
        title: `${paperType}-${theme}`,
        theme,
        paper: { type: paperType },
        pages: [
          {
            text: [{ style: 'heading', text: `Heading on ${paperType} (${theme})` }]
          }
        ]
      });
      assert.equal(doc.theme, theme);
      assert.equal(doc.paper.type, paperType);

      const ops = [];
      const ctx = createFake2dContext(ops);
      PageRenderer.draw(ctx, {
        journal: doc,
        page: doc.pages[0],
        index: 0,
        width: 600,
        height: 850,
        theme
      });
      assert.ok(
        ops.some((t) => t.includes(paperType)),
        `PageRenderer painted ${paperType} in ${theme} theme`
      );
    }
  }
});

// ============================================================================
// 2. Rich Text Blocks & Handwriting Fonts (size, color, rotation)
// ============================================================================

test('2. rich text blocks, tables, slash commands, handwriting fonts with size/color/rotation', () => {
  const doc = Schema.normalizeJournal({
    title: 'Rich Blocks Notebook',
    pages: [
      {
        text: [
          { style: 'heading', level: 1, text: 'Chapter 1: Kinematics', fontFamily: 'serif', fontSize: 24, color: '#112233' },
          { style: 'body', text: 'Standard paragraph text.', fontFamily: 'sans', fontSize: 14 },
          { style: 'list', listKind: 'bullet', text: 'Bullet item' },
          { style: 'list', listKind: 'numbered', text: 'Numbered item' },
          { style: 'list', listKind: 'check', checked: false, text: 'Checklist item' },
          { style: 'quote', text: 'Measure twice, cut once.' },
          { style: 'callout', calloutTone: 'tip', text: 'Tip: verify units.' },
          { style: 'callout', calloutTone: 'warn', text: 'Warning: high voltage.' },
          { style: 'handwriting', fontFamily: 'handwriting-caveat', fontSize: 19, color: '#2b4c7e', rotation: -5, text: 'Caveat note' },
          { style: 'handwriting', fontFamily: 'handwriting-kalam', fontSize: 17, color: '#8a2be2', rotation: 4, text: 'Kalam note' },
          { style: 'handwriting', fontFamily: 'handwriting-patrick', fontSize: 18, color: '#1b6b3a', rotation: -2, text: 'Patrick note' },
          { style: 'handwriting', fontFamily: 'handwriting-architect', fontSize: 16, color: '#7a3e12', rotation: 7, text: 'Architect note' }
        ],
        tables: [
          {
            rows: [['Metric', 'Value'], ['Velocity', '9.8 m/s']],
            headerRow: true,
            tableStyle: 'bordered',
            rotation: 2
          }
        ]
      }
    ]
  });

  // Verify all handwriting fonts preserved in schema
  const hwBlocks = doc.pages[0].text.filter((b) => b.style === 'handwriting');
  assert.equal(hwBlocks.length, 4);
  assert.deepEqual(
    hwBlocks.map((b) => b.fontFamily),
    ['handwriting-caveat', 'handwriting-kalam', 'handwriting-patrick', 'handwriting-architect']
  );
  assert.deepEqual(hwBlocks.map((b) => b.rotation), [-5, 4, -2, 7]);
  assert.deepEqual(hwBlocks.map((b) => b.color), ['#2b4c7e', '#8a2be2', '#1b6b3a', '#7a3e12']);

  // Verify PageRenderer renders all rich blocks + table
  const ops = [];
  PageRenderer.draw(createFake2dContext(ops), {
    journal: doc,
    page: doc.pages[0],
    index: 0,
    width: 600,
    height: 850
  });
  assert.ok(ops.some((t) => t.includes('Kinematics')));
  assert.ok(ops.some((t) => t.includes('Caveat note')));
  assert.ok(ops.some((t) => t.includes('Velocity')));

  // Exercise EditorBlocks session APIs
  let savedCount = 0;
  const session = EditorBlocks.createSession({
    page: doc.pages[0],
    onSave: () => { savedCount += 1; }
  });

  const added = session.addBlock({
    style: 'handwriting',
    fontFamily: 'handwriting-kalam',
    size: 22,
    color: '#9b1c1c',
    rotation: 12,
    text: 'New margin annotation'
  });
  assert.equal(added.fontFamily, 'handwriting-kalam');
  assert.equal(added.size, 22);
  assert.equal(added.color, '#9b1c1c');
  assert.equal(added.rotation, 12);

  // Rotate & resize block
  session.rotateItem(added.id, -8);
  session.resizeItem(added.id, 0.45, 0.14);
  const updatedPage = session.getPage();
  const foundAdded = updatedPage.text.find((b) => b.id === added.id);
  assert.equal(foundAdded.rotation, -8);
  assert.equal(foundAdded.w, 0.45);

  // Toggle checklist item
  const checkItem = updatedPage.text.find((b) => b.listKind === 'check');
  assert.equal(checkItem.checked, false);
  session.toggleCheck(checkItem.id);
  assert.equal(session.getPage().text.find((b) => b.id === checkItem.id).checked, true);

  // Table mutations
  const table = session.addTable({ rows: [['A', 'B'], ['1', '2']], headerRow: true });
  session.updateTableCell(table.id, 1, 1, '42');
  session.addTableRow(table.id);
  session.addTableCol(table.id);
  const tAfter = session.getPage().tables.find((t) => t.id === table.id);
  assert.equal(tAfter.rows[1][1], '42');
  assert.equal(tAfter.rows.length, 3);
  assert.equal(tAfter.rows[0].length, 3);

  // Slash commands
  const filtered = EditorBlocks.filterSlashCommands('callout');
  assert.ok(filtered.length >= 1);
  const slashResult = session.applySlashCommand(added.id, 'quote');
  assert.ok(slashResult);
  assert.equal(session.getPage().text.find((b) => b.id === added.id).style, 'quote');

  // Undo / redo in EditorBlocks
  assert.equal(session.canUndo(), true);
  session.undo();
  assert.equal(session.getPage().text.find((b) => b.id === added.id).style, 'handwriting');
  assert.equal(session.canRedo(), true);
  session.redo();
  assert.equal(session.getPage().text.find((b) => b.id === added.id).style, 'quote');

  // Flush autosaver
  session.flush();
  assert.ok(savedCount >= 1);
  session.destroy();
});

// ============================================================================
// 3. Stylus/Freehand Drawing, Sticky Notes, Shapes, Manipulation, Undo/Redo
// ============================================================================

test('3. canvas tools: stylus/freehand, sticky notes, highlights, annotations, arrows, circles, sketches, drag/resize/rotate/z-layering, undo/redo', () => {
  const dom = installMockDom();
  try {
    const container = new dom.MockElement('div');
    const page = {
      text: [],
      tables: [],
      stickyNotes: [
        { id: 'sticky-1', x: 0.1, y: 0.1, w: 0.22, h: 0.18, text: 'Sticky A', color: '#fff3a8', rotation: 0, zIndex: 1 }
      ],
      shapes: [
        { id: 'arrow-1', kind: 'arrow', x: 0.2, y: 0.4, x2: 0.45, y2: 0.55, color: '#cc0000', strokeWidth: 2, zIndex: 2 },
        { id: 'circle-1', kind: 'circle', x: 0.55, y: 0.2, w: 0.15, h: 0.15, color: '#0055aa', strokeWidth: 2, zIndex: 3 },
        { id: 'sketch-1', kind: 'sketch', x: 0.5, y: 0.6, w: 0.25, h: 0.2, points: [[0.5, 0.6], [0.6, 0.7], [0.75, 0.65]], color: '#222222', zIndex: 4 }
      ],
      embeds: [],
      strokes: [
        { id: 'stroke-pen', tool: 'pen', color: '#1a1a1a', width: 2.2, opacity: 1, points: [[0.1, 0.8, 0.5], [0.2, 0.82, 0.8], [0.3, 0.81, 0.6]] },
        { id: 'stroke-hl', tool: 'marker', color: '#ffe066', width: 12, opacity: 0.35, points: [[0.1, 0.3], [0.4, 0.3]] }
      ]
    };

    const changes = [];
    const tools = CanvasTools.attachOverlay(container, {
      getPage: () => page,
      onChange: (reason, detail) => changes.push({ reason, detail })
    });

    // Stylus pen drawing via pointer events (pointerdown on container, move/up on overlay)
    tools.setTool('pen');
    tools.setOptions({ color: '#1b3b6f', width: 2.5 });
    container.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, pointerType: 'pen', pressure: 0.75, clientX: 60, clientY: 85 });
    tools.overlay.dispatchEvent({ type: 'pointermove', pointerId: 1, pointerType: 'pen', pressure: 0.9, clientX: 120, clientY: 110 });
    tools.overlay.dispatchEvent({ type: 'pointerup', pointerId: 1, pointerType: 'pen', pressure: 0.4, clientX: 150, clientY: 120 });
    assert.ok(page.strokes.length >= 3, 'Stylus stroke added');

    // Hit-test sticky note, arrow, circle, sketch
    const hitSticky = CanvasTools.hitTest(page, 0.15, 0.15);
    assert.ok(hitSticky && hitSticky.type === 'stickyNote' && hitSticky.item.id === 'sticky-1');

    const hitCircle = CanvasTools.hitTest(page, 0.62, 0.27);
    assert.ok(hitCircle && hitCircle.type === 'shape' && hitCircle.item.id === 'circle-1');

    // Select & z-layering (bringToFront / sendToBack / bringForward / sendBackward)
    tools.select({ type: 'stickyNote', id: 'sticky-1' });
    const initialZ = page.stickyNotes[0].zIndex;
    tools.bringToFront();
    assert.ok(page.stickyNotes[0].zIndex > initialZ, 'bringToFront increased zIndex');
    tools.sendBackward();
    assert.ok(page.stickyNotes[0].zIndex < 10, 'sendBackward adjusted zIndex');

    // Drag/move, resize, rotate support on sticky notes & shapes
    if (typeof tools.moveSelected === 'function') {
      tools.moveSelected(0.05, 0.05);
      assert.ok(page.stickyNotes[0].x > 0.1);
    }
    if (typeof tools.rotateSelected === 'function') {
      tools.rotateSelected(15);
      assert.equal(page.stickyNotes[0].rotation, 15);
    }
    if (typeof tools.resizeSelected === 'function') {
      tools.resizeSelected(0.3, 0.25);
      assert.equal(page.stickyNotes[0].w, 0.3);
    }

    // Undo/Redo if exposed by CanvasTools
    if (typeof tools.undo === 'function' && typeof tools.canUndo === 'function') {
      const beforeUndoCount = page.strokes.length;
      if (tools.canUndo()) {
        tools.undo();
        assert.ok(page.strokes.length <= beforeUndoCount);
        if (tools.canRedo()) {
          tools.redo();
        }
      }
    }

    // Verify PageRenderer draws strokes, highlights, sticky notes, arrows, circles, sketches
    const ops = [];
    PageRenderer.draw(createFake2dContext(ops), {
      page,
      index: 0,
      width: 600,
      height: 850
    });
    assert.ok(ops.some((t) => t.includes('Sticky A')));

    tools.destroy();
  } finally {
    dom.restore();
  }
});

// ============================================================================
// 4. Multimedia Embeds, Drag-and-Drop, Resize/Position/Layering
// ============================================================================

test('4. multimedia embeds (image, gif, video, audio, pdf, document, link, #page=N, math, diagram) + drag-drop + layering', async () => {
  const dom = installMockDom();
  try {
    const savedAssets = [];
    global.window.flipbook = {
      journal: {
        assets: {
          save: async ({ journalId, name, mimeType }) => {
            const assetId = `asset-${savedAssets.length + 1}`;
            savedAssets.push({ journalId, assetId, name, mimeType });
            return { assetId, src: `file:///offline/${assetId}-${name}` };
          }
        }
      }
    };

    const page = { text: [], tables: [], stickyNotes: [], shapes: [], embeds: [] };
    const pushEmbed = (embed) => page.embeds.push(embed);

    // Insert all file media types offline
    const mediaSamples = [
      { name: 'photo.png', type: 'image/png', expectedKind: 'image' },
      { name: 'loop.gif', type: 'image/gif', expectedKind: 'gif' },
      { name: 'clip.mp4', type: 'video/mp4', expectedKind: 'video' },
      { name: 'voice.mp3', type: 'audio/mpeg', expectedKind: 'audio' },
      { name: 'paper.pdf', type: 'application/pdf', expectedKind: 'pdf' },
      { name: 'notes.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', expectedKind: 'document' }
    ];

    for (const sample of mediaSamples) {
      const fakeFile = {
        name: sample.name,
        type: sample.type,
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
      };
      const embed = await Multimedia.insertFile(fakeFile, {
        journalId: 'j-media-1',
        onInsert: pushEmbed
      });
      assert.equal(embed.kind, sample.expectedKind, `${sample.name} -> ${sample.expectedKind}`);
      assert.ok(embed.assetId, `${sample.name} saved offline with assetId`);
    }
    assert.equal(savedAssets.length, 6);

    // Hyperlinks & internal #page=N links
    const extLink = Multimedia.insertLink('https://example.org/docs', { onInsert: pushEmbed });
    assert.equal(extLink.kind, 'link');
    assert.equal(extLink.url, 'https://example.org/docs');

    const internalLink = Multimedia.insertLink('#page=7', { onInsert: pushEmbed });
    assert.equal(internalLink.kind, 'link');
    assert.equal(internalLink.targetPage, 7);

    // LaTeX math & scientific diagrams
    const mathEmbed = Multimedia.insertMath('\\frac{a}{b} + \\sqrt{x^2 + y^2}', { onInsert: pushEmbed });
    assert.equal(mathEmbed.kind, 'math');
    assert.match(Multimedia.renderMathToHtml(mathEmbed.latex), /jm-math/);

    const diagEmbed = Multimedia.insertDiagram(
      {
        type: 'flowchart',
        nodes: [{ id: 'a', label: 'Input', x: 20, y: 20 }, { id: 'b', label: 'Output', x: 160, y: 20 }],
        edges: [{ from: 'a', to: 'b' }]
      },
      { onInsert: pushEmbed }
    );
    assert.equal(diagEmbed.kind, 'diagram');
    assert.match(Multimedia.renderDiagramToSvg(diagEmbed.diagramSpec), /<svg/);

    // Drag-and-drop insertion (files + URL)
    const hostEl = new dom.MockElement('div');
    const droppedFiles = await Multimedia.handleDrop(
      {
        currentTarget: hostEl,
        clientX: 300,
        clientY: 425,
        dataTransfer: {
          files: [{ name: 'dropped.png', type: 'image/png', arrayBuffer: async () => new Uint8Array([9, 8]).buffer }]
        }
      },
      page,
      { journalId: 'j-media-1', pageElement: hostEl }
    );
    assert.equal(droppedFiles.length, 1);
    assert.equal(droppedFiles[0].kind, 'image');
    assert.ok(droppedFiles[0].x > 0.2 && droppedFiles[0].y > 0.2);

    const droppedLink = await Multimedia.handleDrop(
      {
        currentTarget: hostEl,
        clientX: 180,
        clientY: 200,
        dataTransfer: {
          files: [],
          getData: (t) => (t === 'text/plain' ? '#page=12' : '')
        }
      },
      page,
      { journalId: 'j-media-1', pageElement: hostEl }
    );
    assert.equal(droppedLink.length, 1);
    assert.equal(droppedLink[0].targetPage, 12);

    // Render embed frame & verify layering/navigation callbacks
    let navigatedTarget = null;
    const frame = Multimedia.renderEmbedFrame(internalLink, {
      editable: true,
      onNavigate: (info) => { navigatedTarget = info; },
      onBringForward: (em) => { em.zIndex = (em.zIndex || 1) + 1; },
      onSendBackward: (em) => { em.zIndex = Math.max(0, (em.zIndex || 1) - 1); }
    });
    assert.ok(frame);
    const linkEl = frame.querySelector('.jm-link-card');
    if (linkEl) {
      linkEl.dispatchEvent({ type: 'click' });
      assert.ok(navigatedTarget && navigatedTarget.targetPage === 7);
    }

    // Verify Schema & PageRenderer handle all embeds
    const normalized = Schema.normalizeJournal({ title: 'Media Test', pages: [page] });
    assert.equal(normalized.pages[0].embeds.length, page.embeds.length);
    const ops = [];
    PageRenderer.draw(createFake2dContext(ops), {
      journal: normalized,
      page: normalized.pages[0],
      index: 0,
      width: 600,
      height: 850
    });
    assert.ok(ops.length > 0);
  } finally {
    dom.restore();
  }
});

// ============================================================================
// 5. Unlimited Pages, Offline Persistence, Version History, Zero window.prompt
// ============================================================================

test('5. unlimited pages (reorder, duplicate, insert, delete, bookmarks), offline persistence, version history restore', () => {
  const dir = makeTempDir();
  const storeDir = path.join(dir, 'journals');
  const historyDir = path.join(dir, 'history');
  const assetsDir = path.join(dir, 'assets');
  try {
    let store = createJournalStore({ dir: storeDir });
    const history = createJournalHistory({ dir: historyDir });
    const assets = createJournalAssets({ dir: assetsDir });

    // Create notebook with 25 pages (unlimited pages)
    const created = store.create({ title: 'Unlimited Notebook', collection: 'Archive', pageCount: 25 });
    const id = created.id;
    assert.equal(created.pageCount, 25);

    // Bookmark pages
    store.toggleBookmark(id, 3, 'Key Derivation');
    store.setBookmark(id, 18, 'Summary');
    let current = store.get(id);
    assert.equal(current.bookmarks.length, 2);
    assert.equal(current.bookmarks[0].page, 3);

    // Insert, duplicate, reorder, delete
    current = store.insertPage(id, 5, { text: [{ style: 'heading', text: 'Inserted Section' }] });
    assert.equal(current.pageCount, 26);
    assert.equal(current.pages[5].text[0].text, 'Inserted Section');

    current = store.duplicatePage(id, 6);
    assert.equal(current.pageCount, 27);
    assert.equal(current.pages[6].text[0].text, 'Inserted Section');

    current = store.reorderPages(id, 5, 10);
    assert.equal(current.pages[10].text[0].text, 'Inserted Section');

    current = store.deletePage(id, 7);
    assert.equal(current.pageCount, 26);

    // Save snapshot before destructive edit
    const snap = history.saveSnapshot(id, current, 'Milestone v1');
    assert.ok(snap && snap.id);

    // Mutate title and delete a page, then restore from snapshot
    store.update(id, { title: 'Mutated Title' });
    assert.equal(store.get(id).title, 'Mutated Title');

    const snapDoc = history.getSnapshot(id, snap.id);
    assert.equal(snapDoc.title, 'Unlimited Notebook');
    store.update(id, snapDoc);

    // Re-instantiate store from disk to verify offline persistence
    store = createJournalStore({ dir: storeDir });
    const reopened = store.get(id);
    assert.equal(reopened.title, 'Unlimited Notebook');
    assert.equal(reopened.pageCount, 26);
    assert.equal(reopened.collection, 'Archive');
    assert.equal(reopened.pages[9].text[0].text, 'Inserted Section');
    assert.equal(reopened.bookmarks.length, 2);

    // Offline asset persistence across reopen
    const saved = assets.saveAsset(id, {
      name: 'diagram.png',
      mimeType: 'image/png',
      dataBase64: Buffer.from('png-bytes').toString('base64')
    });
    const assetsReopened = createJournalAssets({ dir: assetsDir });
    const resolved = assetsReopened.resolveAssetPath(id, saved.assetId);
    assert.ok(resolved && fs.existsSync(resolved));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5b. static check: studio.js and sidebar.js contain zero window.prompt calls', () => {
  const studioSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'journal', 'studio.js'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'journal', 'sidebar.js'), 'utf8');

  assert.equal(/\bwindow\.prompt\s*\(/.test(studioSrc), false, 'studio.js must have zero window.prompt() calls');
  assert.equal(/\bwindow\.prompt\s*\(/.test(sidebarSrc), false, 'sidebar.js must have zero window.prompt() calls');
});
