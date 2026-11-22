// test/sticky-notes.test.js
// Phase 2 sticky notes: model, persistence and pure helpers.
//
// These run under `npm test` (node --test via Electron's node) and need no DOM.
// Behaviour that only exists in a live renderer is covered by
// test/sticky-notes-ui.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const M = require('../renderer/annotate/model.js');
const Notes = require('../renderer/annotate/notes.js');
const Panel = require('../renderer/annotate/notes-panel.js');
const { loadAnnotations, saveAnnotations } = require('../main/annotations.js');

function rgb(hex) {
  const raw = String(hex).replace('#', '');
  const n = parseInt(raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** sRGB chroma: 0 for grey, 1 for a fully saturated primary. */
function chroma(hex) {
  const { r, g, b } = rgb(hex);
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}

function lightness(hex) {
  const { r, g, b } = rgb(hex);
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
}

function sample(text = '') {
  return M.createStickyNote({
    documentId: 'doc-42',
    page: 3,
    x: 0.2,
    y: 0.25,
    color: '#e1ecf7',
    text
  });
}

test('sticky model: a note carries every field the spec requires', () => {
  const note = M.createStickyNote({
    documentId: 'doc-42',
    page: 3,
    x: 0.2,
    y: 0.25,
    width: 0.3,
    height: 0.18,
    color: '#e4ede1',
    text: 'Hello'
  });

  assert.match(note.id, /^sn_/, 'note id is stable and prefixed');
  assert.equal(note.documentId, 'doc-42');
  assert.equal(note.page, 3);
  assert.equal(note.type, 'sticky');
  assert.equal(note.x, 0.2);
  assert.equal(note.y, 0.25);
  assert.equal(note.width, 0.3);
  assert.equal(note.height, 0.18);
  assert.equal(note.data.text, 'Hello');
  assert.equal(note.color, '#e4ede1');
  assert.equal(note.collapsed, false);
  assert.equal(note.hidden, false);
  assert.equal(note.locked, false);
  assert.ok(note.createdAt > 0);
  assert.ok(note.updatedAt > 0);
});

test('palette: eight pastel paper tones, no neon and no duplicates', () => {
  assert.equal(M.NOTE_COLORS.length, 8);
  const seen = new Set();
  for (const colour of M.NOTE_COLORS) {
    assert.ok(/^#[0-9a-f]{6}$/i.test(colour.value), `${colour.value} is a hex colour`);
    assert.ok(!seen.has(colour.value), `${colour.value} is unique`);
    seen.add(colour.value);

    const c = chroma(colour.value);
    assert.ok(c <= 0.2, `${colour.label} chroma ${c.toFixed(2)} stays muted`);
    assert.ok(lightness(colour.value) >= 0.84, `${colour.label} stays paper-bright`);
    assert.ok(/^#[0-9a-f]{6}$/i.test(colour.ink), `${colour.label} has readable ink`);
    assert.ok(lightness(colour.ink) <= 0.4, `${colour.label} ink is dark enough to read`);
  }

  // Every palette value resolves back to its own entry (id or hex input).
  for (const colour of M.NOTE_COLORS) {
    assert.equal(M.noteColor(colour.value).id, colour.id);
    assert.equal(M.noteColor(colour.id).id, colour.id);
  }
  // Unknown colours collapse to the first paper tone rather than a neon fallback.
  assert.equal(M.noteColor('#ff00ff').id, M.NOTE_COLORS[0].id);
});

test('collapse: changes only the flag, never geometry, text, colour or id', () => {
  const note = sample('collapse me');
  const before = JSON.parse(JSON.stringify(note));

  M.setNoteCollapsed(note, true);
  assert.equal(note.collapsed, true);
  assert.equal(note.id, before.id);
  assert.equal(note.page, before.page);
  assert.equal(note.x, before.x);
  assert.equal(note.y, before.y);
  assert.equal(note.width, before.width);
  assert.equal(note.height, before.height);
  assert.equal(note.color, before.color);
  assert.equal(note.data.text, before.data.text);

  M.setNoteCollapsed(note, false);
  assert.equal(note.collapsed, false);
  assert.deepEqual(
    { x: note.x, y: note.y, width: note.width, height: note.height },
    { x: before.x, y: before.y, width: before.width, height: before.height },
    'expansion restores the exact dimensions'
  );
  assert.equal(note.data.text, before.data.text);
});

test('visibility: hiding an individual note is non-destructive', () => {
  const note = sample('do not lose me');
  const before = JSON.parse(JSON.stringify(note));
  M.setNoteHidden(note, true);

  assert.equal(note.hidden, true);
  assert.equal(note.data.text, before.data.text);
  assert.equal(note.x, before.x);
  assert.equal(note.y, before.y);
  assert.equal(note.width, before.width);
  assert.equal(note.height, before.height);

  assert.equal(M.isNoteVisible(note, { masterVisible: true, allNotesVisible: true }), false);
  M.setNoteHidden(note, false);
  assert.equal(M.isNoteVisible(note, { masterVisible: true, allNotesVisible: true }), true);

  // Master and group toggles never mutate the note.
  assert.equal(M.isNoteVisible(note, { masterVisible: false }), false);
  assert.equal(M.isNoteVisible(note, { allNotesVisible: false }), false);
  assert.equal(note.hidden, false);
  assert.equal(note.data.text, before.data.text);
});

test('geometry: creation clamps to the page and to a readable minimum', () => {
  const offPage = M.createStickyNote({ page: 1, x: 0.95, y: 0.98 });
  assert.ok(offPage.x + offPage.width <= 1.000001, 'note stays inside the right edge');
  assert.ok(offPage.y + offPage.height <= 1.000001, 'note stays inside the bottom edge');

  const tiny = M.clampNoteGeometry(0.1, 0.1, 0.001, 0.001);
  assert.ok(tiny.width >= M.NOTE_DEFAULTS.minWidth);
  assert.ok(tiny.height >= M.NOTE_DEFAULTS.minHeight);

  const negative = M.clampNoteGeometry(-0.5, -0.5, 0.3, 0.2);
  assert.ok(negative.x >= 0 && negative.y >= 0);
});

test('duplicate: new id, offset position, original untouched', () => {
  const note = sample('copy');
  note.locked = true;
  note.collapsed = true;
  const before = JSON.parse(JSON.stringify(note));

  const copy = M.duplicateNote(note);
  assert.notEqual(copy.id, note.id);
  assert.ok(copy.x > note.x);
  assert.equal(copy.data.text, note.data.text);
  assert.equal(copy.color, note.color);
  assert.equal(copy.locked, false, 'a duplicate is not born locked');
  assert.equal(copy.collapsed, false, 'a duplicate is born expanded');
  assert.deepEqual(
    { x: note.x, y: note.y, collapsed: note.collapsed, locked: note.locked, text: note.data.text },
    { x: before.x, y: before.y, collapsed: before.collapsed, locked: before.locked, text: before.data.text }
  );
});

test('overview query: search, colour filter and sort by page or modification', () => {
  const a = M.createStickyNote({ page: 5, x: 0.1, y: 0.1, color: '#f5e3e3', text: 'Chapter summary' });
  const b = M.createStickyNote({ page: 1, x: 0.4, y: 0.4, color: '#e1ecf7', text: 'Question about the method' });
  const c = M.createStickyNote({ page: 2, x: 0.2, y: 0.2, color: '#f5e3e3', text: 'TODO: figures' });
  a.updatedAt = 1000;
  b.updatedAt = 3000;
  c.updatedAt = 2000;

  const all = [a, b, c];
  assert.deepEqual(M.filterStickyNotes(all, { sort: 'page' }).map((n) => n.page), [1, 2, 5]);
  assert.deepEqual(M.filterStickyNotes(all, { sort: 'modified' }).map((n) => n.updatedAt), [3000, 2000, 1000]);
  assert.deepEqual(M.filterStickyNotes(all, { query: 'todo' }).map((n) => n.page), [2]);
  assert.deepEqual(M.filterStickyNotes(all, { query: 'METHOD' }).map((n) => n.page), [1]);
  assert.deepEqual(M.filterStickyNotes(all, { color: '#f5e3e3' }).map((n) => n.page), [2, 5]);
  assert.equal(M.filterStickyNotes(all, { query: 'nothing here' }).length, 0);
  assert.equal(M.filterStickyNotes(all, { color: 'all' }).length, 3);

  assert.equal(M.notePreview('  line one\n\nline two  ', 40), 'line one line two');
  assert.ok(M.notePreview('x'.repeat(200), 40).endsWith('…'));
});

test('legacy Phase 1 pins migrate to readable cards on load', () => {
  const legacy = {
    id: 'an_legacy',
    bookId: 'doc-1',
    page: 7,
    type: 'sticky',
    x: 0.5,
    y: 0.5,
    width: 0.05,
    height: 0.04,
    color: '#ffd60a',
    data: { text: 'old pin', rects: [{ x: 0.5, y: 0.5, w: 0.05, h: 0.04 }] }
  };
  const migrated = M.normalizeAnnotation(legacy, 'doc-1');
  assert.equal(migrated.id, 'an_legacy');
  assert.equal(migrated.documentId, 'doc-1');
  assert.equal(migrated.page, 7);
  assert.ok(migrated.width >= M.NOTE_DEFAULTS.minWidth);
  assert.ok(migrated.height >= M.NOTE_DEFAULTS.minHeight);
  assert.equal(migrated.data.text, 'old pin');
  assert.equal(migrated.collapsed, false);
  assert.equal(migrated.hidden, false);
  assert.equal(M.noteColor(migrated.color).id, M.NOTE_COLORS[0].id, 'neon Phase 1 yellow becomes paper cream');

  // Idempotent: normalizing a migrated note changes nothing.
  const again = M.normalizeAnnotation(JSON.parse(JSON.stringify(migrated)), 'doc-1');
  assert.deepEqual(again, migrated);
});

test('persistence: notes survive a save/load cycle with every Phase 2 field', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-sticky-'));
  try {
    const note = M.createStickyNote({
      documentId: 'book-9',
      page: 12,
      x: 0.31,
      y: 0.44,
      width: 0.28,
      height: 0.21,
      color: '#e8e3f4',
      text: 'persist me',
      collapsed: true,
      hidden: false,
      locked: true
    });
    saveAnnotations('book-9', [note], dir);

    const loaded = loadAnnotations('book-9', dir);
    assert.equal(loaded.length, 1);
    const restored = M.normalizeAnnotation(loaded[0], 'book-9');

    assert.equal(restored.id, note.id);
    assert.equal(restored.documentId, 'book-9');
    assert.equal(restored.page, 12);
    assert.equal(restored.x, note.x);
    assert.equal(restored.y, note.y);
    assert.equal(restored.width, note.width);
    assert.equal(restored.height, note.height);
    assert.equal(restored.color, '#e8e3f4');
    assert.equal(restored.data.text, 'persist me');
    assert.equal(restored.collapsed, true);
    assert.equal(restored.hidden, false);
    assert.equal(restored.locked, true);
    assert.equal(restored.createdAt, note.createdAt);
    assert.equal(restored.updatedAt, note.updatedAt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coordinates: zoom, scrolling and window resize do not move a note', () => {
  const note = sample();
  const rect100 = { left: 40, top: 90, width: 600, height: 800 };
  const screen = M.toScreenPos(note.x, note.y, rect100);
  assert.equal(screen.x, 160);
  assert.equal(screen.y, 290);

  // Zoom 175% and move the page in the viewport.
  const rect175 = { left: 12, top: 24, width: 1050, height: 1400 };
  const zoomed = M.toScreenPos(note.x, note.y, rect175);
  assert.equal(zoomed.x, 12 + 0.2 * 1050);
  assert.equal(zoomed.y, 24 + 0.25 * 1400);

  // Re-normalizing the zoomed screen point returns the stored geometry.
  const renorm = M.toPagePos(zoomed.x, zoomed.y, rect175);
  assert.equal(renorm.x, note.x);
  assert.equal(renorm.y, note.y);
});

test('page attachment: a note belongs to one page and hit-tests only there', () => {
  const note = sample('page three');
  assert.equal(note.page, 3);

  assert.ok(M.hitTestAnnotation(note, note.x + 0.01, note.y + 0.01));
  assert.ok(!M.hitTestAnnotation(note, note.x - 0.1, note.y - 0.1));

  const list = [
    note,
    M.createStickyNote({ page: 1, x: 0.1, y: 0.1, text: 'page one' }),
    M.createStickyNote({ page: 3, x: 0.6, y: 0.6, text: 'also page three' })
  ];
  const pageThree = list.filter((n) => n.page === 3);
  assert.equal(pageThree.length, 2);
  assert.deepEqual(pageThree.map((n) => n.data.text), ['page three', 'also page three']);
});

test('notes module: exposes the Phase 3 surface and pure helpers', () => {
  assert.equal(typeof Notes.StickyNotesLayer, 'function');
  assert.equal(Notes.StickyLayer, Notes.StickyNotesLayer, 'StickyLayer is the documented alias');
  assert.equal(Notes.NOTE_COLORS.length, 8);
  assert.deepEqual(Notes.NOTE_COLORS.map((c) => c.value), M.NOTE_COLORS.map((c) => c.value));
  assert.equal(Notes.DEFAULT_NOTE.width, M.NOTE_DEFAULTS.width);
  assert.equal(Notes.nextColor('#faf3e3'), M.NOTE_COLORS[1].value);
  assert.equal(Notes.nextColor(M.NOTE_COLORS[7].value), M.NOTE_COLORS[0].value);

  const box = Notes.clampGeometry(-1, -1, 0.001, 0.001);
  assert.ok(box.x >= 0 && box.width >= M.NOTE_DEFAULTS.minWidth);
  assert.match(Notes.formatStamp(Date.now()), /\d/);
});

test('overview module: relative timestamps are human and monotonic', () => {
  const now = Date.now();
  assert.equal(Panel.relativeTime(now), 'just now');
  assert.equal(Panel.relativeTime(now - 5 * 60000), '5 min ago');
  assert.equal(Panel.relativeTime(now - 3 * 3600000), '3 h ago');
  assert.equal(Panel.relativeTime(now - 2 * 86400000), '2 d ago');
  assert.equal(typeof Panel.StickyNotesPanel, 'function');
});
