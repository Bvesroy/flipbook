// test/kintel-timeline.test.js
// Feature 8 — two timelines, two clocks, one shared database.
//
// The tests below use the real in-memory SQLite schema from main/store.js, the
// real kintel DDL/store and real rows. Nothing is stubbed. They pin the one
// invariant that matters here: a personal event may only carry a timestamp
// written by this machine, and a subject-history event may only carry a curated
// historical date with the precision its record actually has.
//
// Run with the exact command in docs/kintel/CONTRACT.md:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/kintel-timeline.test.js

const { test } = require('node:test');
const assert = require('node:assert');

const { createStore } = require('../main/store.js');
const { ensureKintelSchema } = require('../main/kintel/schema.js');
const { createKintelStore } = require('../main/kintel/store.js');
const contracts = require('../main/kintel/contracts.js');
const { ensureKnowledgeSchema } = require('../main/knowledge/schema.js');
const { createKintelTimeline } = require('../main/kintel/timeline.js');

const BOOK_DATE_1 = '2026-01-05T09:00:00.000Z';
const BOOK_DATE_2 = '2026-06-11T12:00:00.000Z';
const NOTE_DATE = '2026-02-15T15:20:00.000Z';
const CONCEPT_DATE = '2026-02-10T08:00:00.000Z';
const EDGE_DATE = '2026-02-12T11:00:00.000Z';
const READING_DATE = '2026-04-02T10:30:00.000Z';
const KNOWLEDGE_EVENT_DATE = '2026-04-03T16:00:00.000Z';
// A bibliographic year is deliberately present on the book. It must never
// become a personal activity date or leak into a subject-history event.
const PUBLICATION_DATE = '1965-04-01T00:00:00.000Z';

function fresh() {
  const sqlite = createStore(':memory:');
  const db = sqlite.getDb();
  ensureKintelSchema(db);
  ensureKnowledgeSchema(db);
  const store = createKintelStore(db);
  const engine = createKintelTimeline({ db, store, contracts, deps: {}, emit: () => {}, log: () => {} });
  return { sqlite, db, store, engine };
}

/** Seed real library rows with explicit, known timestamps. */
function seedLibrary(fx) {
  const { db } = fx;
  db.prepare('INSERT INTO library_state (key, value) VALUES (?, ?)')
    .run('kintel.timeline.fixture', 'seeded');
  db.prepare('INSERT INTO books (id, title, author, path, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(1, 'Attention Is All You Need', 'Vaswani', '/books/attention.pdf', BOOK_DATE_1, PUBLICATION_DATE);
  db.prepare('INSERT INTO books (id, title, author, path, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(2, 'Denoising Diffusion Probabilistic Models', 'Ho', '/books/diffusion.pdf', BOOK_DATE_2, null);
  db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
    .run(1, 3, 'Self-attention replaces recurrence entirely.', NOTE_DATE);
  db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)')
    .run(1, 12, '2026-04-02T10:00:00.000Z', READING_DATE);
  db.prepare('INSERT INTO knowledge_events (kind, node_id, payload_json, created_at) VALUES (?, ?, ?, ?)')
    .run('refresh', 'subject:transformers', JSON.stringify({ reason: 'manual' }), KNOWLEDGE_EVENT_DATE);

  assert.equal(fx.store.upsertConcept({
    slug: 'transformers',
    label: 'Transformers',
    kind: 'concept',
    bookId: '1',
    source: 'local-extract',
    confidence: 0.6,
    evidence: [{ kind: 'quote', text: 'self-attention' }]
  }).ok, true);
  db.prepare('UPDATE ki_concepts SET created_at = ? WHERE slug = ?').run(CONCEPT_DATE, 'transformers');

  assert.equal(fx.store.upsertEdge({
    id: 'edge-transformers-attention',
    fromId: 'concept:transformers',
    toId: 'concept:attention',
    kind: 'related',
    origin: 'derived',
    confidence: 0.5,
    evidence: [{ kind: 'shared-book', ref: '1' }]
  }).ok, true);
  db.prepare('UPDATE ki_edges SET created_at = ? WHERE id = ?').run(EDGE_DATE, 'edge-transformers-attention');
}

/** Curated subject-history rows plus one personal-scope row that must be ignored. */
function seedSubjectEvents(fx) {
  const { store } = fx;
  const good = [
    store.addEvent({
      scope: 'subject_history',
      kind: 'publication',
      refId: 'concept:transformers',
      label: 'Transformers introduced in the attention paper',
      historicalDate: '2017',
      datePrecision: 'year',
      source: 'subject-history',
      evidence: [{ kind: 'curated-record', ref: 'subject:transformers', field: 'introduced' }]
    }),
    store.addEvent({
      scope: 'subject_history',
      kind: 'milestone',
      refId: 'book:1',
      label: 'Transformers paper submitted',
      historicalDate: '2017-06-12',
      datePrecision: 'day',
      source: 'subject-history',
      evidence: [{ kind: 'curated-record', ref: 'arXiv:1706.03762', field: 'submitted' }]
    }),
    store.addEvent({
      scope: 'subject_history',
      kind: 'milestone',
      refId: 'book:2',
      label: 'Diffusion models popularised',
      historicalDate: '2020-06',
      datePrecision: 'month',
      source: 'subject-history',
      evidence: [{ kind: 'curated-record', ref: 'subject:diffusion-models', field: 'milestone' }]
    }),
    store.addEvent({
      scope: 'subject_history',
      kind: 'milestone',
      refId: 'book:2',
      label: 'Diffusion models denoising improved',
      historicalDate: '2020-09',
      datePrecision: 'month',
      source: 'subject-history',
      evidence: [{ kind: 'curated-record', ref: 'subject:diffusion-models', field: 'milestone' }]
    })
  ];
  for (const entry of good) assert.equal(entry.ok, true);

  // Unreliable dates and a personal-scope event with a subject-sounding label.
  // None of them may appear in a historical series.
  const personalEvent = store.addEvent({
    scope: 'personal',
    kind: 'subject-exploration',
    refId: 'book:1',
    label: 'Transformers opened this afternoon',
    occurredAt: '2026-05-01T09:00:00.000Z',
    source: 'reading',
    evidence: [{ kind: 'reading_history.recorded_at', ref: '1' }]
  });
  assert.equal(personalEvent.ok, true);
  assert.equal(store.addEvent({
    scope: 'subject_history',
    kind: 'claim',
    refId: 'concept:transformers',
    label: 'Transformers rumour',
    historicalDate: '1953',
    datePrecision: 'unknown',
    source: 'subject-history',
    evidence: []
  }).ok, true);
  assert.equal(store.addEvent({
    scope: 'subject_history',
    kind: 'claim',
    refId: 'concept:transformers',
    label: 'Transformers bad month',
    historicalDate: '2017-13',
    datePrecision: 'month',
    source: 'subject-history',
    evidence: []
  }).ok, true);
  assert.equal(store.addEvent({
    scope: 'subject_history',
    kind: 'claim',
    refId: 'concept:transformers',
    label: 'Transformers bad day',
    historicalDate: '2017-02-30',
    datePrecision: 'day',
    source: 'subject-history',
    evidence: []
  }).ok, true);

  return { personalEventId: personalEvent.id };
}

function seeded() {
  const fx = fresh();
  seedLibrary(fx);
  const ids = seedSubjectEvents(fx);
  return { ...fx, ...ids };
}

// ------------------------------------------------------------- personal ----

test('personal merges real local activity and never carries a historical date', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const result = fx.engine.personal();
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'personal');
  assert.equal(result.dateBasis, 'local-activity');
  assert.equal(result.caveat, contracts.CAVEATS.timeline);
  assert.ok(Array.isArray(result.events) && result.events.length >= 7);

  const kinds = new Set(result.events.map((event) => event.kind));
  for (const kind of ['book-import', 'concept-discovery', 'note-created', 'connection-created', 'subject-exploration']) {
    assert.ok(kinds.has(kind), `missing personal source ${kind}`);
  }

  for (const event of result.events) {
    for (const field of ['id', 'kind', 'label', 'date', 'refId', 'evidence', 'source']) {
      assert.ok(Object.prototype.hasOwnProperty.call(event, field), `missing ${field}`);
    }
    assert.equal(event.scope, 'personal');
    assert.ok(!('historicalDate' in event), 'no historical date on a personal event');
    assert.ok(!('datePrecision' in event), 'no historical precision on a personal event');
    assert.match(event.date, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(event.evidence.length > 0, 'evidence names the row it came from');
    assert.ok(event.refId && typeof event.refId === 'string');
  }

  const dates = result.events.map((event) => event.date);
  for (const local of [BOOK_DATE_1, BOOK_DATE_2, NOTE_DATE, CONCEPT_DATE, EDGE_DATE, READING_DATE, KNOWLEDGE_EVENT_DATE]) {
    assert.ok(dates.includes(local), `missing real local timestamp ${local}`);
  }
  assert.ok(!dates.includes(PUBLICATION_DATE), 'publication year is not an activity date');
  assert.ok(!dates.includes('2017-06-12'), 'curated historical date is not an activity date');
  assert.ok(!result.events.some((event) => event.id === fx.personalEventId), 'ki_events are not a personal source');
});

test('personal buckets are continuous months, bounded, and mark empty months', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const result = fx.engine.personal({ limit: 3 });
  assert.equal(result.ok, true);
  assert.equal(result.limit, 3);
  assert.ok(result.events.length <= 3);
  assert.ok(result.buckets.length <= 3);
  assert.equal(result.truncated, true);

  const months = result.buckets.map((bucket) => bucket.period);
  assert.deepEqual(months, contracts.monthsBetween(months[0], months[months.length - 1]));
  assert.deepEqual(months, ['2026-04', '2026-05', '2026-06']);
  assert.equal(result.buckets.find((bucket) => bucket.period === '2026-05').empty, true);

  const full = fx.engine.personal();
  assert.ok(full.events.length <= contracts.LIMITS.timelineEvents);
  assert.ok(full.buckets.length <= contracts.LIMITS.timelineEvents);
});

test('a large library stays inside the contract cap', (t) => {
  const fx = fresh();
  t.after(() => fx.sqlite.close());
  seedLibrary(fx);
  for (let i = 0; i < 300; i += 1) {
    fx.db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
      .run(1, i + 1, `Reading note number ${i}`, new Date(Date.UTC(2026, 0, 1 + i)).toISOString());
  }
  const result = fx.engine.personal();
  assert.equal(result.ok, true);
  assert.ok(result.events.length <= contracts.LIMITS.timelineEvents);
  assert.ok(result.buckets.length <= contracts.LIMITS.timelineEvents);
  assert.equal(result.truncated, true);
});

// ------------------------------------------------------- subject history ---

test('subjectHistory reads only reliable curated dates with declared precision', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const result = fx.engine.subjectHistory('Transformers');
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'subject_history');
  assert.equal(result.dateBasis, 'curated-historical');
  assert.equal(result.caveat, contracts.CAVEATS.timeline);
  assert.equal(result.subject.slug, 'transformers');
  assert.deepEqual(result.events.map((event) => event.historicalDate), ['2017', '2017-06-12']);

  for (const event of result.events) {
    assert.equal(event.scope, 'subject_history');
    assert.ok(!('date' in event), 'no local activity date on a historical event');
    assert.ok(!('occurredAt' in event), 'no personal timestamp on a historical event');
    for (const field of ['id', 'historicalDate', 'datePrecision', 'refId', 'source', 'evidence']) {
      assert.ok(Object.prototype.hasOwnProperty.call(event, field), `missing ${field}`);
    }
    assert.ok(['year', 'month', 'day'].includes(event.datePrecision));
    if (event.datePrecision === 'year') assert.match(event.historicalDate, /^\d{4}$/);
    if (event.datePrecision === 'day') assert.match(event.historicalDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Array.isArray(event.evidence));
    assert.ok(event.source && typeof event.source === 'string');
  }
  const labels = result.events.map((event) => event.label);
  assert.ok(!labels.includes('Transformers rumour'), 'unknown precision is not a date');
  assert.ok(!labels.some((label) => label.includes('bad month')), 'month 13 is not a date');
  assert.ok(!labels.some((label) => label.includes('bad day')), 'February 30 is not a date');
  assert.ok(!result.events.some((event) => event.id === fx.personalEventId), 'personal ki_event is not subject history');
});

test('subject-history refIds navigate to real concepts or books', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  for (const subject of ['Transformers', 'Diffusion models']) {
    const result = fx.engine.subjectHistory(subject);
    assert.equal(result.ok, true);
    assert.ok(result.events.length > 0, `${subject} should have curated dates`);
    for (const event of result.events) {
      assert.equal(event.navigable, true, `${event.refId} must resolve`);
      const at = event.refId.indexOf(':');
      const kind = at > 0 ? event.refId.slice(0, at) : 'book';
      const ref = at > 0 ? event.refId.slice(at + 1) : event.refId;
      if (kind === 'concept' || kind === 'subject') {
        assert.ok(fx.store.getConcept(ref), `concept ${ref} exists`);
      } else if (kind === 'book') {
        assert.ok(fx.db.prepare('SELECT 1 FROM books WHERE id = ?').get(Number(ref)), `book ${ref} exists`);
      } else {
        assert.fail(`unexpected refId ${event.refId}`);
      }
    }
  }
});

test('subject buckets follow the curated granularity and fill gaps', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const months = fx.engine.subjectHistory('Diffusion models');
  assert.equal(months.ok, true);
  assert.ok(months.events.every((event) => event.datePrecision === 'month'));
  const periods = months.buckets.map((bucket) => bucket.period);
  assert.deepEqual(periods, contracts.monthsBetween('2020-06', '2020-09'));
  assert.equal(months.buckets.find((bucket) => bucket.period === '2020-07').empty, true);

  // A year-only event forces a year series; it never gains an invented month.
  const years = fx.engine.subjectHistory('Transformers');
  assert.ok(years.events.some((event) => event.datePrecision === 'year'));
  assert.ok(years.buckets.every((bucket) => /^\d{4}$/.test(bucket.period)));
  assert.deepEqual(years.buckets.map((bucket) => bucket.period), ['2017']);
  assert.ok(years.buckets.length <= contracts.LIMITS.timelineEvents);
});

test('an undated subject is honestly empty with a reason and the caveat', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const result = fx.engine.subjectHistory('A subject nobody curated');
  assert.equal(result.ok, true);
  assert.equal(result.scope, 'subject_history');
  assert.equal(result.dateBasis, 'curated-historical');
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.buckets, []);
  assert.equal(result.reason, 'no-dated-events');
  assert.equal(result.emptyReason, 'no-dated-events');
  assert.equal(result.caveat, contracts.CAVEATS.timeline);
});

test('the two scopes never share an event id, a date, or a clock', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const personal = fx.engine.personal();
  const subject = fx.engine.subjectHistory('Transformers');
  const personalIds = new Set(personal.events.map((event) => event.id));
  const personalDates = new Set(personal.events.map((event) => event.date));

  for (const event of subject.events) {
    assert.equal(personalIds.has(event.id), false, 'no shared event id');
    assert.equal(personalDates.has(event.historicalDate), false, 'no shared date value');
    assert.equal(event.dateBasis, undefined, 'no dateBasis on an event');
  }
  for (const event of personal.events) {
    assert.equal(subject.events.some((entry) => entry.id === event.id), false);
    assert.ok(!event.label.includes('2017'), 'no historical year in a personal label');
  }
  assert.notEqual(personal.dateBasis, subject.dateBasis);
  assert.equal(personal.scope, 'personal');
  assert.equal(subject.scope, 'subject_history');
});

// ---------------------------------------------------------- degradation ----

test('missing dependencies and missing optional tables degrade without throwing', (t) => {
  const fx = seeded();
  t.after(() => fx.sqlite.close());

  const noStore = createKintelTimeline({ db: fx.db, store: null, contracts, deps: null, log: () => {} });
  const subject = noStore.subjectHistory('Transformers');
  assert.equal(subject.ok, false);
  assert.equal(subject.scope, 'subject_history');
  assert.deepEqual(subject.events, []);
  assert.ok(subject.reason);
  assert.ok(subject.caveat);

  const noDb = createKintelTimeline({ db: null, store: fx.store, contracts, deps: null, log: () => {} });
  const personal = noDb.personal();
  assert.equal(personal.ok, false);
  assert.equal(personal.scope, 'personal');
  assert.deepEqual(personal.events, []);
  assert.deepEqual(personal.buckets, []);
  assert.ok(personal.reason);
  assert.ok(personal.caveat);

  const bare = createStore(':memory:');
  t.after(() => bare.close());
  const bareDb = bare.getDb();
  ensureKintelSchema(bareDb);
  const bareEngine = createKintelTimeline({
    db: bareDb,
    store: createKintelStore(bareDb),
    contracts,
    deps: null,
    log: () => {}
  });
  const empty = bareEngine.personal();
  assert.equal(empty.ok, true, 'a missing knowledge_events table is not an error');
  assert.deepEqual(empty.events, []);
  assert.deepEqual(empty.buckets, []);
  assert.equal(empty.caveat, contracts.CAVEATS.timeline);
});

test('subjectHistory bounds its output to the contract limit', (t) => {
  const fx = fresh();
  t.after(() => fx.sqlite.close());
  seedLibrary(fx);
  for (let i = 0; i < 300; i += 1) {
    fx.store.addEvent({
      scope: 'subject_history',
      kind: 'milestone',
      refId: 'concept:transformers',
      label: `Transformers milestone ${i}`,
      historicalDate: '2017',
      datePrecision: 'year',
      source: 'subject-history',
      evidence: [{ kind: 'curated-record', ref: `record-${i}` }]
    });
  }
  const result = fx.engine.subjectHistory('Transformers', { limit: 5 });
  assert.equal(result.ok, true);
  assert.equal(result.events.length, 5);
  assert.ok(result.buckets.length <= 5);
  assert.equal(result.limit, 5);
  assert.equal(result.truncated, true);
});
