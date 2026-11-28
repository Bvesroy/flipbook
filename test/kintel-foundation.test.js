/* Batch 1 — Knowledge Intelligence Foundation.
   Real in-memory SQLite, real seeded documents, real engine calls. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const { createKintelService } = require(path.join(ROOT, 'main', 'kintel'));
const { ensureKnowledgeSchema } = require(path.join(ROOT, 'main', 'knowledge', 'schema.js'));
const { KINTEL_CHANNELS } = require(path.join(ROOT, 'main', 'kintel', 'ipc.js'));

const ROCKET_TEXT = 'Solid rocket propulsion uses a composite solid propellant of ammonium perchlorate and hydroxyl terminated polybutadiene (HTPB). The burning rate follows the Saint-Robert law. Chamber pressure and grain geometry determine thrust. The nozzle throat sets the expansion ratio. Specific impulse is measured in a static motor firing. Internal ballistics uses the ideal gas law and conservation of mass. NASA and AIAA publish strand burner test data.';
const ASTRO_TEXT = 'Introduction to astrophysics: cosmology, dark matter, dark energy and general relativity. Stellar physics and astronomy describe the observable universe.';
const GR_TEXT = 'General Relativity by Einstein: gravitational waves, spacetime curvature and the equivalence principle. Cosmology uses general relativity.';
const COSMO_TEXT = 'Cosmology: the expanding universe, dark matter and cosmic microwave background. General relativity provides the framework.';

function fixture(t) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_state (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY, title TEXT, author TEXT, subject TEXT,
      category TEXT, tags TEXT, description TEXT, created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, book_id INTEGER, page INTEGER, content TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS annotations (id INTEGER PRIMARY KEY, book_id INTEGER, page INTEGER, content TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS reading_history (id INTEGER PRIMARY KEY, book_id INTEGER, minutes REAL, visits INTEGER, recorded_at TEXT);
    CREATE TABLE IF NOT EXISTS book_page_texts (book_id INTEGER, page INTEGER, text TEXT);
    CREATE TABLE IF NOT EXISTS document_links (from_book_id INTEGER, to_book_id INTEGER, kind TEXT, source TEXT, explanation TEXT, evidence_json TEXT, confidence REAL);
    CREATE TABLE IF NOT EXISTS research_edges (from_key TEXT, to_key TEXT, kind TEXT, strength REAL, evidence TEXT);
  `);
  ensureKnowledgeSchema(db);

  db.prepare('INSERT INTO books (id,title,author,subject,category,tags,description,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(1, 'Introduction to Astrophysics', 'Smith', 'astrophysics', 'science', 'cosmology,dark matter', ASTRO_TEXT.slice(0, 120), '2026-01-05T10:00:00Z');
  db.prepare('INSERT INTO books (id,title,author,subject,category,tags,description,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(2, 'General Relativity', 'Einstein', 'physics', 'science', 'relativity,cosmology', GR_TEXT.slice(0, 120), '2026-02-11T10:00:00Z');
  db.prepare('INSERT INTO books (id,title,author,subject,category,tags,description,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(3, 'Cosmology', 'Smith', 'astrophysics', 'science', 'dark energy,general relativity', COSMO_TEXT.slice(0, 120), '2026-03-01T10:00:00Z');
  db.prepare('INSERT INTO books (id,title,author,subject,category,tags,description,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(4, 'Solid Rocket Propulsion', 'Sutton', 'propulsion', 'engineering', 'rockets,combustion', ROCKET_TEXT.slice(0, 120), '2026-04-02T10:00:00Z');
  db.prepare('INSERT INTO notes (id,book_id,page,content,created_at) VALUES (?,?,?,?,?)')
    .run(1, 4, 3, 'Chamber pressure and grain geometry determine thrust.', '2026-04-04T10:00:00Z');
  db.prepare('INSERT INTO annotations (id,book_id,page,content,created_at) VALUES (?,?,?,?,?)')
    .run(1, 4, 7, 'Specific impulse in a static motor firing.', '2026-04-05T10:00:00Z');
  db.prepare('INSERT INTO reading_history (id,book_id,minutes,visits,recorded_at) VALUES (?,?,?,?,?)')
    .run(1, 4, 240, 12, '2026-04-06T10:00:00Z');
  db.prepare('INSERT INTO book_page_texts (book_id,page,text) VALUES (?,?,?)')
    .run(4, 3, 'Chamber pressure and grain geometry determine thrust and specific impulse.');
  db.prepare(`INSERT INTO document_links (from_book_id,to_book_id,kind,source,explanation,evidence_json,confidence)
    VALUES (?,?,?,?,?,?,?)`)
    .run(2, 3, 'cites', 'manual', 'Cosmology cites general relativity.', JSON.stringify([{ page: 4, text: 'general relativity' }]), 0.9);
  db.prepare('INSERT INTO research_edges (from_key,to_key,kind,strength,evidence) VALUES (?,?,?,?,?)')
    .run('book:2', 'book:3', 'cites', 0.95, JSON.stringify([{ field: 'references', value: 'Cosmology' }]));

  const events = [];
  const searchService = {
    search(query, filters, options) {
      const needle = String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const tokens = needle.split(' ').filter((token) => token.length > 3);
      const results = db.prepare('SELECT id,title,subject,category,tags,description FROM books').all()
        .map((row) => {
          const hay = `${row.title} ${row.subject} ${row.category} ${row.tags} ${row.description}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
          const matchedTerms = tokens.filter((token) => hay.includes(token));
          const score = matchedTerms.length / Math.max(1, tokens.length);
          return {
            id: `book:${row.id}`, type: 'book', title: row.title, snippet: row.description,
            score: Number(Math.min(1, score).toFixed(4)), matchedTerms,
            concepts: matchedTerms.slice(0, 3),
            breakdown: { title: matchedTerms.length ? 2 : 0, body: matchedTerms.length * 0.5 }
          };
        })
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, (options && options.limit) || 50);
      return { results, total: results.length };
    },
    suggest(prefix) {
      const value = String(prefix || '').toLowerCase();
      return db.prepare('SELECT title FROM books').all().map((row) => row.title).filter((title) => title.toLowerCase().includes(value));
    },
    related() { return [{ title: 'Plasma physics', kind: 'topic', score: 0.6, novelty: 0.7 }]; },
    integrity() { return { ok: true }; }
  };
  const knowledgeService = {
    gaps() { return { caveat: 'Collection-level gap analysis.', subjects: [] }; },
    map() { return { nodes: [], edges: [] }; }
  };
  const intelligenceService = {
    recommendations() {
      return {
        recommendations: [
          { id: 4, title: 'Solid Rocket Propulsion', source: 'shared-concept', why: 'Shares propulsion concepts.', concepts: ['propulsion'], evidence: [{ bookId: 4, field: 'subject' }], score: 0.8 },
          { id: 2, title: 'General Relativity', kind: 'book', source: 'citation', evidence: [] }
        ]
      };
    }
  };

  const service = createKintelService({
    db, search: searchService, knowledge: knowledgeService,
    intelligence: intelligenceService, intelligenceService,
    emit: (event) => events.push(event), log: () => {}
  });
  if (t && typeof t.after === 'function') t.after(() => db.close());
  return { db, service, events };
}

test('all nine engines load and degrade honestly without dependencies', () => {
  const status = fixture().service.status();
  assert.equal(status.ok, true);
  assert.equal(status.loadedCount, 9);
  const bare = createKintelService({ db: (() => { const db = new Database(':memory:'); db.exec('CREATE TABLE library_state(key TEXT PRIMARY KEY,value TEXT)'); return db; })(), log: () => {} });
  assert.equal(bare.status().loadedCount, 9);
  const result = bare.search('rocket');
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'search-unavailable');
  assert.deepEqual(result.results, []);
});

test('feature 1+2: hybrid search explains matches and interprets natural language', () => {
  const { service, events } = fixture();
  const interpreted = service.interpret('Find books that explain solid rocket propulsion from basic chemistry');
  assert.equal(interpreted.ok, true);
  assert.equal(interpreted.intent, 'find');
  assert.ok(Array.isArray(interpreted.expandedTerms));
  assert.ok(interpreted.multilingual.foldedDiacritics === true);
  assert.ok(typeof interpreted.caveat === 'string');

  const comparison = service.interpret('Compare general relativity and cosmology');
  assert.equal(comparison.intent, 'compare');
  const question = service.interpret('What is dark matter?');
  assert.equal(question.intent, 'explain');

  const result = service.search('solid rocket propulsion chamber pressure');
  assert.equal(result.ok, true);
  assert.ok(result.results.length > 0);
  for (const row of result.results) {
    assert.ok(Array.isArray(row.why) && row.why.length > 0);
    assert.ok(row.why.every((reason) => typeof reason === 'string'));
    assert.ok(row.breakdown, 'real engine breakdown must be preserved');
    assert.equal(typeof row.score, 'number');
    assert.ok(row.score >= 0 && row.score <= 1);
  }
  const explanation = service.explain(result.results[0]);
  assert.equal(explanation.ok, true);
  assert.ok(explanation.why.length > 0);
  assert.ok(events.some((event) => event.type === 'search:interpreted'));

  const history = service.searchHistory();
  assert.equal(history.ok, true);
  assert.ok(history.items.length >= 1);
  assert.equal(service.saveSearch({ name: 'rocket', query: 'solid rocket propulsion' }).ok, true);
  assert.ok(service.savedSearches().items.length === 1);
  const suggestions = service.suggest('rocket');
  assert.equal(suggestions.ok, true);
  assert.ok(suggestions.items.length > 0);
  assert.ok(suggestions.items.every((item) => item.source));
});

test('feature 4: extraction emits verbatim, unverified concepts with real pages', () => {
  const { service } = fixture();
  const result = service.extract({
    bookId: 4,
    text: ROCKET_TEXT,
    chapter: 'Propellants',
    pages: [{ page: 3, text: 'The burning rate follows the Saint-Robert law. Chamber pressure and grain geometry determine thrust.' }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.unverified, true);
  assert.ok(result.concepts.length > 0);
  for (const concept of result.concepts) {
    assert.equal(concept.status, 'unverified');
    assert.equal(concept.source, 'local-extract');
    assert.ok(concept.confidence <= 0.7);
    assert.ok(ROCKET_TEXT.includes(concept.evidence[0].quote), 'quote must be verbatim');
    if (concept.evidence[0].page !== null) assert.ok([3].includes(concept.evidence[0].page));
  }
  assert.ok(result.concepts.some((item) => item.kind === 'technical-term'));
  assert.ok(result.edges.length > 0);
  const status = service.extractionStatus(4);
  assert.equal(status.ok, true);
  assert.ok(status.concepts.total > 0);
  const slug = result.concepts[0].slug;
  const reviewed = service.reviewConcept(slug, { status: 'confirmed' });
  assert.equal(reviewed.ok, true);
  assert.equal(service.concepts.get(slug).concept.status, 'confirmed');
});

test('feature 5: connected knowledge uses real links and never invents page refs', () => {
  const { service } = fixture();
  service.extract({ bookId: 4, text: ROCKET_TEXT, pages: [{ page: 3, text: ROCKET_TEXT }] });
  const result = service.connected('book:4', {});
  assert.equal(result.ok, true);
  assert.ok(result.connections.length > 0);
  for (const connection of result.connections) {
    assert.ok(connection.targetId);
    assert.ok(Array.isArray(connection.why) && connection.why.length > 0);
    assert.ok(Array.isArray(connection.evidence));
    assert.ok(typeof connection.confidence === 'number');
    for (const evidence of connection.evidence) {
      if (evidence.page != null) assert.ok(Number.isInteger(evidence.page), 'page refs must be real integers');
    }
  }
  assert.equal(service.addConnection({ fromId: 'book:1', toId: 'book:4', kind: 'shared-concept', explanation: 'User link', evidence: [] }).ok, true);
  const links = service.listConnections({ fromId: 'book:1' });
  assert.ok(links.items.some((edge) => edge.origin === 'user'));
  const id = links.items.find((edge) => edge.origin === 'user').id;
  assert.equal(service.removeConnection(id).ok, true);
  assert.equal(service.removeConnection('derived|x|y').ok, false);
});

test('feature 6: gaps distinguish exposure from mastery', () => {
  const { service } = fixture();
  const before = service.detectGaps('solid rocket propulsion');
  assert.equal(before.ok, true);
  assert.ok(before.unexplored.length > 0, 'opening a book must not create mastery');
  assert.equal(service.setMastery('propulsion', 'covered', [{ basis: 'explicit-user-state' }]).ok, true);
  const after = service.detectGaps('solid rocket propulsion');
  assert.ok(after.covered.some((entry) => entry.id === 'propulsion'));
  assert.ok(!after.unexplored.some((entry) => entry.id === 'propulsion'));
  assert.ok(Array.isArray(after.recommendedBooks));
  for (const book of after.recommendedBooks) {
    assert.ok(book.id != null && book.title);
    assert.ok(book.why.length > 0);
  }
  assert.ok(before.caveat.length > 0);
});

test('feature 7: serendipity is novel and honours negative feedback', () => {
  const { service } = fixture();
  const first = service.discover({});
  assert.equal(first.ok, true);
  assert.ok(first.items.length > 0);
  for (const item of first.items) {
    assert.ok(item.why.length > 0);
    assert.ok(typeof item.novelty === 'number' && item.novelty >= 0 && item.novelty <= 1);
    assert.ok(typeof item.whyUnexpected === 'string');
    assert.ok(Array.isArray(item.books));
    assert.equal(item.status, 'suggestion');
  }
  const hidden = first.items[0];
  assert.equal(service.recordFeedback({ itemId: hidden.id, itemType: 'subject', action: 'not-interested' }).ok, true);
  const second = service.discover({});
  assert.ok(!second.items.some((item) => item.id === hidden.id));
  assert.ok(second.suppressedCount >= 1);
});

test('feature 8: personal and subject-history timelines stay separate', () => {
  const { service } = fixture();
  service.store.addEvent({ scope: 'subject_history', kind: 'theory', label: 'General relativity', historicalDate: '1915', datePrecision: 'year', source: 'curated', evidence: [{ basis: 'historical-record' }] });
  const personal = service.personalTimeline({});
  assert.equal(personal.ok, true);
  assert.equal(personal.scope, 'personal');
  assert.ok(personal.events.length > 0);
  assert.ok(personal.events.every((event) => !event.historicalDate));
  const history = service.subjectHistory('general relativity', {});
  assert.equal(history.ok, true);
  assert.equal(history.scope, 'subject_history');
  assert.ok(history.events.length > 0);
  assert.ok(history.events.every((event) => event.historicalDate && event.datePrecision));
  assert.ok(history.events.every((event) => !event.occurredAt));
});

test('feature 9: dependencies expose alternatives and detect cycles', () => {
  const { service } = fixture();
  const paths = service.alternativePaths('rocket propulsion', {});
  assert.equal(paths.ok, true);
  assert.ok(Array.isArray(paths.paths));
  assert.ok(paths.paths.length > 0);
  for (const item of paths.paths) {
    assert.ok(item.steps.length > 0);
    assert.ok(item.steps.every((step) => step.label && Array.isArray(step.books)));
  }
  const clean = service.validateDependencies({});
  assert.equal(clean.ok, true);
  assert.ok(Array.isArray(clean.cycles));
  assert.equal(service.addDependency({ fromId: 'fluid-dynamics', toId: 'calculus', kind: 'prerequisite', explanation: 'cycle probe', evidence: [] }).ok, true);
  const after = service.validateDependencies({});
  assert.ok(after.cycles.length >= 1);
});

test('feature 10: recommendations carry explanations and no authoritative AI claims', () => {
  const { service } = fixture();
  const result = service.recommend({});
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 2);
  for (const item of result.items) {
    assert.ok(Array.isArray(item.why) && item.why.length > 0);
    assert.ok(Array.isArray(item.evidence));
    assert.ok(typeof item.caveat === 'string' && item.caveat.length > 0);
    assert.equal(item.aiUsed, false);
    assert.ok(item.confidence <= (item.evidence.length ? 0.8 : 0.4));
    assert.ok(Array.isArray(item.prerequisites));
    assert.ok(item.difficulty === null || item.difficulty.basis === 'curated-taxonomy');
    assert.ok(item.projectRelevance === null);
  }
  assert.ok(result.items.some((item) => item.relatedBooks.length > 0));
  assert.ok(typeof result.diversity === 'number');
});

test('jobs are resumable, bounded, cancellable and report progress', async () => {
  const { service, events } = fixture();
  const jobService = service._engines.get('jobs');
  let attempts = 0;
  jobService.registerHandler('flaky', async () => {
    attempts += 1;
    if (attempts < 2) throw new Error('transient');
    return { done: true };
  });
  assert.equal(service.jobs.enqueue({ key: 'flaky-1', kind: 'flaky' }).ok, true);
  const first = await service.jobs.runPending({});
  assert.equal(first.ok, true);
  const afterFirst = service.jobs.status();
  assert.equal(afterFirst.ok, true);
  const flaky = afterFirst.jobs.find((job) => job.key === 'flaky-1');
  assert.ok(flaky);
  assert.ok(flaky.attempts >= 1);

  const cancelled = service.jobs.cancel('never-running');
  assert.equal(cancelled.ok, false);
  assert.ok(events.some((event) => event.type === 'jobs:progress' || event.type === 'jobs:event'));
});

test('IPC channel names match the preload bridge surface', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'main', 'ipc.js'), 'utf8');
  const kintelIpc = fs.readFileSync(path.join(ROOT, 'main', 'kintel', 'ipc.js'), 'utf8');
  assert.ok(main.includes("require('./kintel')"));
  assert.ok(main.includes('registerKintelIpc(() => kintelService)'));
  assert.ok(preload.includes('kintel: {'));
  assert.ok(KINTEL_CHANNELS.includes('kintel:search:query'));
  assert.ok(KINTEL_CHANNELS.includes('kintel:serendipity:feedback'));
  assert.ok(KINTEL_CHANNELS.includes('kintel:timeline:subject'));
  for (const channel of KINTEL_CHANNELS) assert.ok(kintelIpc.includes(`'${channel}'`), `missing handler for ${channel}`);
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes('kintel/kintel.css'));
  assert.ok(html.includes('kintel/kintel.js'));
  assert.ok(html.includes('leon-vasari-effects.css'));
  assert.ok(html.includes('leon-vasari-effects.js'));
});
