/* Batch 3 — integration and strict feature-preservation checks. */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('main process registers all 72 learn3 channels in a separate namespace', () => {
  const { CHANNELS, registerLearn3Ipc } = require(path.join(ROOT, 'main', 'learn', 'batch3', 'ipc.js'));
  assert.equal(CHANNELS.length, 72);
  const registered = [];
  registerLearn3Ipc({
    ipcMain: { handle: (channel) => registered.push(channel) },
    service3: new Proxy({}, { get: () => () => ({}) })
  });
  assert.equal(registered.length, 72);
  assert.ok(registered.every((c) => c.startsWith('learn3:')));
  assert.ok(!registered.some((c) => c.startsWith('learn:')));
});

test('IPC errors preserve their code and mutations broadcast learn3:changed', async () => {
  const { registerLearn3Ipc } = require(path.join(ROOT, 'main', 'learn', 'batch3', 'ipc.js'));
  const handlers = {};
  const events = [];
  registerLearn3Ipc({
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    service3: { dashboard: () => ({ ok: true }), settings: { update: () => ({ ok: true }) }, courses: { generate: () => { const e = new Error('no source'); e.code = 'NO_SOURCE'; throw e; } } },
    broadcast: (channel, payload) => events.push([channel, payload])
  });
  assert.deepStrictEqual(await handlers['learn3:dashboard']({}), { ok: true });
  await assert.rejects(() => handlers['learn3:courses:generate']({}), (e) => e.code === 'NO_SOURCE');
  await handlers['learn3:settings:update']({}, null);
  assert.equal(events[0][0], 'learn3:changed');
});

test('preload exposes a learn3 bridge without touching the learn bridge', () => {
  const src = read('preload.js');
  assert.match(src, /const call3 =/);
  assert.match(src, /learn3: \(\(\) =>/);
  assert.match(src, /learn3:changed/);
  for (const group of ['courses', 'concepts', 'grounding', 'recall', 'review', 'exam', 'tutor', 'visualize', 'formula', 'roadmap', 'analytics']) {
    assert.ok(src.includes(`learn3:${group}:`) || src.includes(`'learn3:${group}`), `bridge group ${group}`);
  }
  assert.match(src, /learn: \{/);
});

test('renderer mounts the advanced surface inside the existing Learn view', () => {
  const view = read('renderer/learn/learn-view.js');
  const index = read('renderer/index.html');
  assert.match(view, /surface === 'batch3'/);
  assert.match(view, /window\.Learn3\.mount\(host\)/);
  assert.match(index, /learn\/batch3\/learn3\.css/);
  assert.match(index, /learn\/batch3\/learn3\.js/);
  assert.ok(index.indexOf('learn/batch3/learn3.js') < index.indexOf('src="app.js"'));
});

test('strict preservation: Leon Vasari, PanelUI, settings and page-flip are intact', () => {
  const index = read('renderer/index.html');
  assert.match(index, /leon-vasari-effects\.css/);
  assert.match(index, /leon-vasari-effects\.js/);
  assert.match(index, /panelui-components\.css/);
  assert.match(index, /panelui\.js/);
  const pane = read('renderer/tabs/document-pane.js');
  assert.match(pane, /PageFlip|page-flip|flip/);
  for (const f of ['renderer/leon-vasari-effects.css', 'renderer/leon-vasari-effects.js',
    'renderer/panelui-components.css', 'renderer/panelui.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
  }
});

test('additive schema never modifies an existing table', () => {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO books VALUES (1, 'Kept');");
  const before = db.prepare("SELECT sql FROM sqlite_master WHERE name='books'").get().sql;
  B3_SCHEMA(db);
  const after = db.prepare("SELECT sql FROM sqlite_master WHERE name='books'").get().sql;
  assert.equal(after, before);
  assert.equal(db.prepare('SELECT title FROM books').get().title, 'Kept');
  db.close();
});
function B3_SCHEMA(db) {
  const { ensureBatch3Schema } = require(path.join(ROOT, 'main', 'learn', 'batch3', 'schema.js'));
  ensureBatch3Schema(db);
}

test('all engine modules load and expose their factories', () => {
  const dir = path.join(ROOT, 'main', 'learn', 'batch3');
  const expected = {
    'course-builder.js': 'createCourseBuilderEngine', 'adaptive.js': 'createAdaptiveEngine',
    'tutor.js': 'createTutorEngine', 'mastery.js': 'createMasteryEngine',
    'recall.js': 'createRecallEngine', 'spaced.js': 'createSpacedEngine',
    'exam.js': 'createExamEngine', 'visualizer.js': 'createVisualizerEngine',
    'formula.js': 'createFormulaEngine', 'roadmap.js': 'createRoadmapEngine'
  };
  for (const [file, name] of Object.entries(expected)) {
    const mod = require(path.join(dir, file));
    assert.equal(typeof mod[name], 'function', `${file} exports ${name}`);
  }
});

test('documentation deliverables exist', () => {
  for (const f of [
    'docs/learn-batch3/00-MASTER-PLAN.md', 'docs/learn-batch3/ARCHITECTURE.md',
    'docs/learn-batch3/API.md', 'docs/learn-batch3/adr-01-grounding.md',
    'docs/learn-batch3/adr-02-additive-schema.md', 'docs/learn-batch3/adr-03-scheduling.md',
    'docs/learn-batch3/adr-04-assessment-honesty.md'
  ]) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
});
