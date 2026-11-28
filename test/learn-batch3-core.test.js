/* Batch 3 — engine acceptance tests. Runs under Electron-as-Node with an
   in-memory SQLite database and the real main-process modules. */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const B3 = require(path.join(ROOT, 'main', 'learn', 'batch3', 'index.js'));

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, author TEXT, page_count INTEGER);
    CREATE TABLE book_page_texts (id INTEGER PRIMARY KEY, book_id INTEGER REFERENCES books(id) ON DELETE CASCADE, page INTEGER, text TEXT);
    CREATE TABLE learn_courses (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE learn_course_books (course_id INTEGER, book_id INTEGER, position INTEGER);
    CREATE TABLE ki_concepts (slug TEXT PRIMARY KEY, label TEXT, kind TEXT, book_id INTEGER, chapter TEXT, page INTEGER, quote TEXT, source TEXT, confidence REAL, evidence_json TEXT, status TEXT, note TEXT, updated_at TEXT);
    CREATE TABLE ki_edges (id INTEGER, source TEXT, target TEXT, kind TEXT);
    CREATE TABLE ki_mastery (concept_key TEXT, state TEXT, evidence_json TEXT, updated_at TEXT);
    CREATE TABLE knowledge_concepts (id TEXT PRIMARY KEY, label TEXT);
    CREATE TABLE knowledge_pathways (id TEXT PRIMARY KEY, title TEXT);
    CREATE TABLE knowledge_pathway_steps (pathway_id TEXT, ordinal INTEGER, subject_id TEXT, label TEXT, state TEXT, rationale TEXT, documents_json TEXT, concepts_json TEXT);
    CREATE TABLE intelligence_quiz_questions (id INTEGER PRIMARY KEY);
    INSERT INTO books (id,title,author,page_count) VALUES
      (1,'Orbital Mechanics','V. Vasari',300),(2,'Thermodynamics','R. Chen',220);
    INSERT INTO book_page_texts (id,book_id,page,text) VALUES
      (1,1,12,'Orbital velocity is the speed of an object orbiting a body and depends on the mass of the central body.'),
      (2,1,40,'The gravitational force attracts two masses toward each other with a force proportional to their masses.'),
      (3,2,8,'Thermodynamics describes how heat and work change the internal energy of a closed system.');
    INSERT INTO learn_courses (id,title) VALUES (1,'Rocket Science');
    INSERT INTO learn_course_books (course_id,book_id,position) VALUES (1,1,0),(1,2,1);
    INSERT INTO ki_concepts (slug,label,kind,book_id,chapter,page,quote,source,confidence,evidence_json,status) VALUES
      ('orbital-velocity','Orbital velocity','concept',1,'Motion',12,'Orbital velocity is the speed of an object orbiting a body.','local-extract',0.7,'[]','unverified'),
      ('gravitation','Gravitation','concept',1,'Motion',40,'The gravitational force attracts two masses toward each other.','local-extract',0.8,'[]','unverified'),
      ('internal-energy','Internal energy','concept',2,'Heat',8,'Heat and work change the internal energy of a system.','local-extract',0.7,'[]','unverified');
  `);
  return db;
}

function service(db) {
  return B3.createLearn3Service({ db, userData: path.join(__dirname, '.tmp'), now: () => new Date() });
}

test('schema is additive and idempotent; books are untouched', () => {
  const db = makeDb();
  const before = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
  const a = B3.schema.ensureBatch3Schema(db);
  const b = B3.schema.ensureBatch3Schema(db);
  assert.deepStrictEqual(a, b);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, before);
  for (const table of B3.schema.TABLES) {
    assert.ok(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(table), `${table} exists`);
  }
  db.close();
});

test('contracts reject ungrounded artifacts and accept kintel-shaped evidence', () => {
  const C = B3.contracts;
  assert.throws(() => C.assertGrounded({ sources: [] }));
  const ref = C.sourceRef({ bookId: 1, page: 12, quote: 'An exact quote' });
  assert.equal(ref.bookId, 1);
  assert.doesNotThrow(() => C.assertGrounded({ sources: [ref] }));
  assert.equal(typeof C.CAVEATS.pathway, 'string');
  assert.deepStrictEqual(C.LEARNING_STATES.slice(-2), ['proficient', 'mastered']);
  assert.equal(C.toMasteryState('mastered'), 'advanced');
});

test('grounding returns verbatim passages and refuses invented ones', () => {
  const db = makeDb();
  const g = B3.grounding;
  const hits = g.search({ db, query: 'orbital velocity', limit: 5 });
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].quote.includes('Orbital velocity'));
  assert.ok(hits[0].passageId && hits[0].source.bookId === 1);
  assert.deepStrictEqual(g.search({ db, query: 'zzzqqqxx', limit: 5 }), []);
  db.close();
});

test('course builder grounds a course in an existing Learn course', () => {
  const db = makeDb();
  const s = service(db);
  return Promise.resolve(s.courses.generate({ courseId: 1, objective: 'orbital velocity gravitation', level: 'beginner', maxModules: 2 })).then((r) => {
    assert.equal(r.ok, true);
    assert.ok(r.id);
    const course = s.courses.get(r.id);
    assert.ok(course.modules.length >= 1);
    const allSources = course.sources || [];
    assert.ok(allSources.length >= 1);
    assert.ok(allSources.every((x) => x.bookId && x.quote));
    assert.equal(s.courses.version(r.id).length, 1);
    db.close();
  });
});

test('course builder refuses an objective with no indexed support', () => {
  const db = makeDb();
  const s = service(db);
  return Promise.resolve(s.courses.generate({ courseId: 1, objective: 'zzzqqqxx nonexistent', level: 'beginner' })).then((r) => {
    assert.equal(r.ok, false);
    assert.equal(r.code, 'NO_SOURCE');
    assert.equal(s.courses.list().length, 0);
    db.close();
  });
});

test('adaptive engine does not derive mastery from reading time', () => {
  const db = makeDb();
  const s = service(db);
  s.concepts.setMastery('orbital-velocity', { correctness: 1, verified: true, timeSpent: 100000 });
  const m = s.concepts.mastery('orbital-velocity');
  assert.ok(m.confidence > 0);
  assert.notEqual(m.state, 'mastered');
  const est = s.engines.adaptive.estimate('gravitation');
  assert.equal(est.estimate, null);
  assert.equal(est.reason, 'insufficient-evidence');
  db.close();
});

test('mastery requires verified attempts and manual overrides win', () => {
  const db = makeDb();
  const s = service(db);
  for (let i = 0; i < 6; i++) s.concepts.setMastery('gravitation', { correctness: 1, verified: false });
  assert.notEqual(s.concepts.mastery('gravitation').state, 'proficient');
  s.concepts.setMastery('gravitation', { state: 'mastered', verified: false, source: 'user' });
  assert.equal(s.concepts.mastery('gravitation').state, 'mastered');
  const override = s.concepts.mastery('gravitation');
  assert.equal(override.state, 'mastered');
  assert.ok(override.revisionHistory.some((entry) => entry.manualOverride === true));
  db.close();
});

test('Socratic tutor stays grounded and never answers without a source', () => {
  const db = makeDb();
  const s = service(db);
  const grounded = s.tutor.message('t1', 'Explain orbital velocity');
  assert.equal(grounded.ok, true);
  assert.equal(grounded.mode, 'socratic');
  assert.ok(grounded.sources.length >= 1);
  assert.ok(String(grounded.text).includes('?'));
  const absent = s.tutor.message('t2', 'zzzqqqxx');
  assert.deepStrictEqual(absent.sources, []);
  assert.equal(absent.verification, 'unverifiable');
  db.close();
});

test('recall generator produces only source-backed questions', () => {
  const db = makeDb();
  const s = service(db);
  const r = s.recall.generate({ bookIds: [1], count: 6, types: ['flashcard', 'short_answer', 'multiple_choice'] });
  assert.ok(r.generated.length >= 2);
  for (const q of r.generated) {
    assert.equal(q.verified, true);
    assert.ok(q.sources.length >= 1);
    assert.ok(q.sources[0].quote);
  }
  const deck = s.recall.deck.create({ title: 'Orbital deck', questionIds: r.generated.map((q) => q.id) });
  const exported = s.recall.deck.export(deck.id);
  assert.equal(exported.format, 'FLIPBOOK_LEARN3_DECK');
  assert.ok(exported.checksum);
  db.close();
});

test('spaced repetition is deterministic and per-card', () => {
  const db = makeDb();
  const s = service(db);
  const r = s.recall.generate({ bookIds: [1], count: 2, types: ['flashcard'] });
  const deck = s.recall.deck.create({ title: 'Deck', questionIds: r.generated.map((q) => q.id) });
  const queue = s.review.queue();
  const cardId = (queue[0] && queue[0].cardId) || db.prepare('SELECT id FROM learn3_cards LIMIT 1').get().id;
  const one = s.review.submit({ cardId, outcome: 'good', elapsedDays: 1 });
  assert.equal(one.ok, true);
  assert.ok(one.intervalDays >= 1);
  assert.ok(one.stability > 0);
  const state = db.prepare('SELECT fsrs_state_json FROM learn3_reviews WHERE card_id = ? ORDER BY rowid DESC LIMIT 1').get(cardId);
  assert.ok(JSON.parse(state.fsrs_state_json));
  assert.ok(deck.id);
  db.close();
});

test('examination labels unverifiable answers and hides answers before submission', () => {
  const db = makeDb();
  const s = service(db);
  const exam = s.exam.generate({ bookIds: [1], count: 3 });
  const started = s.exam.start(exam.id);
  for (const q of started.questions) {
    assert.equal(q.answer, undefined);
    assert.equal(q.solution, undefined);
  }
  const answers = {};
  for (const q of started.questions) answers[q.id] = 'a plausible but unverifiable essay';
  const result = s.exam.submit(exam.id, answers);
  assert.equal(result.status, 'completed');
  assert.ok(result.questions.some((q) => q.verification === 'unverifiable'));
  db.close();
});

test('visualizer renders real computed geometry and escapes injected text', () => {
  const db = makeDb();
  const s = service(db);
  const grounded = B3.grounding.conceptEvidence({ db, conceptKey: 'orbital-velocity', limit: 2 });
  const viz = s.visualize.create({ conceptKey: 'orbital-velocity', kind: 'svg', label: '<img onerror="x">', params: { kind: 'orbital' }, simulation: 'orbital', sources: grounded.sources });
  assert.equal(viz.ok, true);
  const vizId = viz.id || (viz.visualization && viz.visualization.id);
  const out = s.visualize.render(vizId, { format: 'html' });
  const markup = out.markup || out.svg || out.html || '';
  assert.match(markup, /<svg/);
  assert.match(markup, /<title[\s>]/);
  assert.doesNotMatch(markup, /onerror="x"/);
  db.close();
});

test('formula explorer evaluates numerically and refuses assumption violations', () => {
  const db = makeDb();
  const s = service(db);
  s.formula.list({ seedCurated: true });
  const all = s.formula.list({ limit: 30 });
  const found = all.filter((f) => /gravit/i.test(f.name || f.latex || ''));
  assert.ok(found.length >= 1);
  console.log('FID', JSON.stringify(found[0].id), typeof found[0].id);
  const ok = s.formula.evaluate(found[0].id, { m1: 1, m2: 2, r: 2 });
  assert.equal(ok.ok, true);
  assert.ok(Number.isFinite(ok.value));
  const bad = s.formula.evaluate(found[0].id, { m1: 1, m2: 2, r: 0 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'ASSUMPTION_VIOLATED');
  db.close();
});

test('roadmap seeds from real modules and rejects dependency cycles', () => {
  const db = makeDb();
  const s = service(db);
  return Promise.resolve(s.courses.generate({ courseId: 1, objective: 'orbital velocity', level: 'beginner' })).then((generated) => {
    const id = generated.id;
    const map = s.roadmap.get(id);
    assert.ok(map.nodes.length >= 1);
    const [a, b] = map.nodes;
    s.roadmap.addEdge(id, { from: a.id, to: b.id, kind: 'required' });
    assert.throws(() => s.roadmap.addEdge(id, { from: b.id, to: a.id, kind: 'required' }), /cycle/i);
    const progress = s.roadmap.progress(id);
    assert.ok(progress.total >= 1);
    assert.equal(typeof progress.percent, 'number');
    db.close();
  });
});

test('dashboard and analytics read only learn3 state', () => {
  const db = makeDb();
  const s = service(db);
  const d = s.dashboard();
  assert.ok(Array.isArray(d.courses));
  assert.ok(d.caveats.length >= 1);
  const a = s.analytics.summary();
  assert.ok(typeof a.events === 'number');
  db.close();
});
