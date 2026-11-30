'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-jstudio-'));
}

test('schema & model: new paper styles, handwriting fonts, tables, stickyNotes, shapes, embeds, collections', () => {
  for (const paperType of ['parchment', 'vintage', 'blueprint', 'scientific', 'ruled', 'dotted', 'grid']) {
    const p = Model.paperFor(paperType);
    assert.equal(p.type, paperType);
    assert.ok(p.background.startsWith('#'));
  }

  const doc = Schema.normalizeJournal({
    title: 'Research Notebook',
    collection: 'Physics',
    tags: ['quantum', 'notes'],
    theme: 'dark',
    paper: { type: 'scientific' },
    pages: [
      {
        text: [
          { style: 'handwriting', fontFamily: 'handwriting-caveat', text: 'Field observation', rotation: -3, zIndex: 12 },
          { style: 'callout', calloutTone: 'tip', text: 'Check boundary conditions' },
          { style: 'list', listKind: 'check', checked: true, text: 'Verify integral' }
        ],
        tables: [{ rows: [['x', 'y'], ['1', '2']], headerRow: true }],
        stickyNotes: [{ text: 'Remember units!', color: '#fff3a8', rotation: 4 }],
        shapes: [{ kind: 'arrow', x: 0.1, y: 0.2, x2: 0.4, y2: 0.5, color: '#cc0000' }],
        embeds: [{ kind: 'math', latex: 'E = mc^2' }, { kind: 'link', title: 'Page 2', targetPage: 2 }]
      }
    ]
  });

  assert.equal(doc.collection, 'Physics');
  assert.equal(doc.theme, 'dark');
  assert.equal(doc.paper.type, 'scientific');
  assert.equal(doc.pages[0].text[0].fontFamily, 'handwriting-caveat');
  assert.equal(doc.pages[0].text[0].rotation, -3);
  assert.equal(doc.pages[0].text[1].calloutTone, 'tip');
  assert.equal(doc.pages[0].text[2].checked, true);
  assert.equal(doc.pages[0].tables.length, 1);
  assert.equal(doc.pages[0].stickyNotes.length, 1);
  assert.equal(doc.pages[0].shapes.length, 1);
  assert.equal(doc.pages[0].embeds.length, 2);

  // PageRenderer paints without DOM errors
  const ops = [];
  const fakeCtx = new Proxy(
    {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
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
      fillText(t) { ops.push(t); },
      strokeText() {},
      measureText(t) { return { width: String(t || '').length * 6 }; },
      setLineDash() {},
      clip() {},
      createLinearGradient() { return { addColorStop() {} }; },
      createRadialGradient() { return { addColorStop() {} }; }
    },
    { set() { return true; } }
  );
  PageRenderer.draw(fakeCtx, { page: doc.pages[0], index: 0, width: 600, height: 850 });
  assert.ok(ops.length > 0, 'PageRenderer drew text onto the page');

  const jdoc = JournalDocument.create(doc);
  const hits = jdoc.search('Remember');
  assert.equal(hits.length, 1, 'JournalDocument search indexes stickyNotes');
});

test('store, assets & history: offline assets, snapshots, page reorder/duplicate/insert/delete, collections', () => {
  const dir = makeTempDir();
  try {
    const store = createJournalStore({ dir });
    const assets = createJournalAssets({ dir });
    const history = createJournalHistory({ dir });

    const created = store.create({ title: 'Lab Log', collection: 'Biology', pageCount: 3 });
    const id = created.id;
    assert.equal(created.collection, 'Biology');

    // Insert, duplicate, reorder, delete page
    const afterInsert = store.insertPage(id, 1, { text: [{ style: 'heading', text: 'Inserted Page' }] });
    assert.equal(afterInsert.pageCount, 4);
    assert.equal(afterInsert.pages[1].text[0].text, 'Inserted Page');

    const afterDup = store.duplicatePage(id, 2);
    assert.equal(afterDup.pageCount, 5);
    assert.equal(afterDup.pages[2].text[0].text, 'Inserted Page');

    const afterReorder = store.reorderPages(id, 1, 3);
    assert.equal(afterReorder.pages[3].text[0].text, 'Inserted Page');

    const afterDelete = store.deletePage(id, 4);
    assert.equal(afterDelete.pageCount, 4);

    // Collection update
    const moved = store.setCollection(id, 'Chemistry');
    assert.equal(moved.collection, 'Chemistry');
    assert.ok(store.listCollections().includes('Chemistry'));

    // Offline asset save & resolve
    const savedAsset = assets.saveAsset(id, {
      name: 'sample.png',
      mimeType: 'image/png',
      dataBase64: Buffer.from('fake-png-data').toString('base64')
    });
    assert.ok(savedAsset.assetId);
    const resolved = assets.resolveAssetPath(id, savedAsset.assetId);
    assert.ok(resolved && fs.existsSync(resolved));

    // Version history save, list, restore
    const snap = history.saveSnapshot(id, afterDelete, 'Before edit');
    assert.ok(snap && snap.id);
    const snaps = history.listSnapshots(id);
    assert.equal(snaps.length, 1);
    const loadedSnap = history.getSnapshot(id, snap.id);
    assert.equal(loadedSnap.title, 'Lab Log');

    // Cleanup on remove
    assets.deleteJournalAssets(id);
    history.deleteJournalHistory(id);
    assert.equal(assets.resolveAssetPath(id, savedAsset.assetId), null);
    assert.equal(history.listSnapshots(id).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('editor-blocks, canvas-tools & multimedia: undo/redo, hitTest, offline LaTeX & SVG diagrams', () => {
  const initial = { text: [{ id: 'b1', style: 'body', text: 'First' }], tables: [], stickyNotes: [], shapes: [], embeds: [] };
  const hist = EditorBlocks.createHistory(initial);
  hist.push({ ...initial, text: [{ id: 'b1', style: 'body', text: 'Second' }] });
  assert.equal(hist.canUndo(), true);
  const undone = hist.undo();
  assert.equal(undone.text[0].text, 'First');
  const redone = hist.redo();
  assert.equal(redone.text[0].text, 'Second');

  const page = {
    text: [{ id: 't1', x: 0.1, y: 0.1, w: 0.5, h: 0.1, text: 'Hello' }],
    stickyNotes: [{ id: 's1', x: 0.6, y: 0.6, w: 0.2, h: 0.2, text: 'Note' }],
    tables: [],
    shapes: [],
    embeds: []
  };
  const hit = CanvasTools.hitTest(page, 0.65, 0.65);
  assert.ok(hit && hit.type === 'stickyNote' && hit.item.id === 's1');

  const mathHtml = Multimedia.renderMathToHtml('\\frac{a}{b} + \\sqrt{x}');
  assert.match(mathHtml, /jm-math/);
  const svg = Multimedia.renderDiagramToSvg({
    type: 'flowchart',
    nodes: [{ id: '1', label: 'Start', x: 20, y: 20 }, { id: '2', label: 'End', x: 140, y: 20 }],
    edges: [{ from: '1', to: '2' }]
  });
  assert.match(svg, /<svg/);
  assert.match(svg, /Start/);
});
