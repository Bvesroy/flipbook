'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createJournalStore } = require('../main/journal/store.js');
const { createJournalResearch, CITATION_STYLES } = require('../main/journal/research.js');
const { createJournalDaily } = require('../main/journal/daily.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-jrd-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function createResearchEnv(t, { db = null } = {}) {
  const dir = makeTempDir(t);
  const store = createJournalStore({ dir });
  const research = createJournalResearch({ journalStore: store, db });
  return { dir, store, research };
}

function createDailyEnv(t) {
  const dir = makeTempDir(t);
  const store = createJournalStore({ dir });
  const daily = createJournalDaily({ journalStore: store });
  return { dir, store, daily };
}

function createLibraryDb(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());

  db.exec(`
    CREATE TABLE books (
      id TEXT PRIMARY KEY,
      title TEXT,
      author TEXT,
      path TEXT,
      page_count INTEGER,
      format TEXT,
      publisher TEXT,
      published_at TEXT,
      last_opened_at TEXT,
      modified_at TEXT,
      created_at TEXT
    );
    CREATE TABLE annotations (
      id TEXT PRIMARY KEY,
      book_id TEXT,
      page INTEGER,
      type TEXT,
      data_json TEXT,
      created_at TEXT
    );
    CREATE TABLE research_papers (
      id INTEGER PRIMARY KEY,
      canonical_key TEXT,
      doi TEXT,
      arxiv_id TEXT,
      title TEXT,
      authors TEXT,
      abstract TEXT,
      year INTEGER,
      venue TEXT,
      publisher TEXT,
      pdf_url TEXT,
      landing_url TEXT
    );
  `);

  db.prepare(`
    INSERT INTO books (id, title, author, path, page_count, format, publisher, published_at, last_opened_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'bk-1',
    'Designing Data-Intensive Applications',
    'Martin Kleppmann',
    '/library/ddia.pdf',
    616,
    'pdf',
    "O'Reilly Media",
    '2017-03-16',
    '2026-11-10T10:00:00Z',
    '2026-11-01T10:00:00Z'
  );

  db.prepare(`
    INSERT INTO books (id, title, author, path, page_count, format, publisher, published_at, last_opened_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'bk-2',
    'Structure and Interpretation of Computer Programs',
    'Harold Abelson; Gerald Jay Sussman',
    '/library/sicp.pdf',
    657,
    'pdf',
    'MIT Press',
    '1996',
    '2026-11-09T10:00:00Z',
    '2026-11-01T10:00:00Z'
  );

  db.prepare(`
    INSERT INTO annotations (id, book_id, page, type, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    'ann-1',
    'bk-1',
    42,
    'highlight',
    JSON.stringify({ text: 'Reliability means continuing to work correctly even when things go wrong.', note: 'Core definition' }),
    '2026-11-10T12:00:00Z'
  );

  db.prepare(`
    INSERT INTO annotations (id, book_id, page, type, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    'ann-bad',
    'bk-2',
    12,
    'note',
    '{not-valid-json',
    '2026-11-08T12:00:00Z'
  );

  db.prepare(`
    INSERT INTO research_papers (id, canonical_key, doi, arxiv_id, title, authors, abstract, year, venue, publisher, pdf_url, landing_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    1,
    'paper:attention-2017',
    '10.5555/3295222.3295349',
    '1706.03762',
    'Attention Is All You Need',
    JSON.stringify(['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar']),
    'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
    2017,
    'NeurIPS',
    'Curran Associates',
    'https://arxiv.org/pdf/1706.03762.pdf',
    'https://arxiv.org/abs/1706.03762'
  );

  return db;
}

// ============================================================================
// 1. Research Workspace (createJournalResearch)
// ============================================================================

test('research: addReference and removeReference persist across store reload', (t) => {
  const { dir, store, research } = createResearchEnv(t);
  const journal = store.create({ title: 'Distributed Systems Notes' });

  const added = research.addReference({
    journalId: journal.id,
    reference: {
      id: 'ref-lamport',
      type: 'article',
      title: 'Time, Clocks, and the Ordering of Events in a Distributed System',
      authors: ['Leslie Lamport'],
      year: 1978,
      venue: 'Communications of the ACM',
      doi: '10.1145/359545.359563'
    }
  });

  assert.equal(added.ok, true);
  assert.equal(added.reference.id, 'ref-lamport');
  assert.equal(added.references.length, 1);

  // Update same reference id in place
  const updated = research.addReference({
    journalId: journal.id,
    reference: {
      id: 'ref-lamport',
      type: 'article',
      title: 'Time, Clocks, and the Ordering of Events in a Distributed System',
      authors: 'Leslie Lamport',
      year: '1978',
      venue: 'Communications of the ACM',
      page: 558,
      doi: '10.1145/359545.359563'
    }
  });
  assert.equal(updated.references.length, 1);
  assert.equal(updated.reference.page, 558);

  // Reload from disk via a fresh store instance
  const reloadedStore = createJournalStore({ dir });
  const reloadedJournal = reloadedStore.get(journal.id);
  assert.equal(reloadedJournal.references.length, 1);
  assert.equal(reloadedJournal.references[0].title, 'Time, Clocks, and the Ordering of Events in a Distributed System');
  assert.equal(reloadedJournal.references[0].page, 558);

  const reloadedResearch = createJournalResearch({ journalStore: reloadedStore });
  const missingRemove = reloadedResearch.removeReference({ journalId: journal.id, refId: 'does-not-exist' });
  assert.equal(missingRemove.ok, true);
  assert.equal(missingRemove.removed, false);
  assert.equal(missingRemove.references.length, 1);

  const removed = reloadedResearch.removeReference({ journalId: journal.id, refId: 'ref-lamport' });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);
  assert.equal(removed.references.length, 0);

  // Verify removal persists on another store instance
  const thirdStore = createJournalStore({ dir });
  assert.equal(thirdStore.get(journal.id).references.length, 0);
});

test('research: formatCitation supports all 5 styles and generateBibliography formats all entries', (t) => {
  const { store, research } = createResearchEnv(t);
  assert.deepEqual(CITATION_STYLES, ['apa', 'ieee', 'mla', 'bibtex', 'ris']);

  const articleRef = {
    id: 'ref-1',
    type: 'article',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'],
    year: 2017,
    venue: 'NeurIPS',
    page: 5998,
    doi: '10.5555/3295222.3295349'
  };

  const apa = research.formatCitation({ reference: articleRef, style: 'apa' });
  assert.equal(apa.style, 'apa');
  assert.match(apa.text, /^Vaswani, A\., Shazeer, N\., & Parmar, N\. \(2017\)\. Attention Is All You Need\. NeurIPS\. p\. 5998\. https:\/\/doi\.org\/10\.5555\/3295222\.3295349$/);

  const ieee = research.formatCitation({ reference: articleRef, style: 'ieee', index: 1 });
  assert.equal(ieee.style, 'ieee');
  assert.match(ieee.text, /^\[1\] A\. Vaswani, N\. Shazeer, and N\. Parmar, "Attention Is All You Need", NeurIPS, p\. 5998, 2017\. doi: 10\.5555\/3295222\.3295349\.$/);

  const mla = research.formatCitation({ reference: articleRef, style: 'mla' });
  assert.equal(mla.style, 'mla');
  assert.match(mla.text, /^Vaswani, Ashish, et al\. "Attention Is All You Need\." NeurIPS, 2017, p\. 5998\. https:\/\/doi\.org\/10\.5555\/3295222\.3295349\.$/);

  const bibtex = research.formatCitation({ reference: articleRef, style: 'bibtex' });
  assert.equal(bibtex.style, 'bibtex');
  assert.match(bibtex.text, /^@article\{vaswani2017attention,/);
  assert.ok(bibtex.text.includes('author = {Ashish Vaswani and Noam Shazeer and Niki Parmar}'));
  assert.ok(bibtex.text.includes('title = {Attention Is All You Need}'));
  assert.ok(bibtex.text.includes('journal = {NeurIPS}'));
  assert.ok(bibtex.text.includes('year = {2017}'));
  assert.ok(bibtex.text.includes('pages = {5998}'));
  assert.ok(bibtex.text.includes('doi = {10.5555/3295222.3295349}'));

  const ris = research.formatCitation({ reference: articleRef, style: 'ris' });
  assert.equal(ris.style, 'ris');
  assert.ok(ris.text.startsWith('TY  - JOUR\n'));
  assert.ok(ris.text.includes('TI  - Attention Is All You Need\n'));
  assert.ok(ris.text.includes('AU  - Ashish Vaswani\n'));
  assert.ok(ris.text.includes('PY  - 2017\n'));
  assert.ok(ris.text.includes('JO  - NeurIPS\n'));
  assert.ok(ris.text.includes('SP  - 5998\n'));
  assert.ok(ris.text.includes('DO  - 10.5555/3295222.3295349\n'));
  assert.ok(ris.text.endsWith('\nER  - '));

  // Book + Web entry in generateBibliography
  const journal = store.create({ title: 'Reading List' });
  research.addReference({ journalId: journal.id, reference: articleRef });
  research.addReference({
    journalId: journal.id,
    reference: {
      id: 'ref-2',
      type: 'book',
      title: 'Designing Data-Intensive Applications',
      authors: ['Kleppmann, Martin'],
      year: 2017,
      venue: "O'Reilly Media"
    }
  });

  const bibIeee = research.generateBibliography({ journalId: journal.id, style: 'ieee' });
  assert.equal(bibIeee.ok, true);
  assert.equal(bibIeee.count, 2);
  assert.equal(bibIeee.entries.length, 2);
  assert.ok(bibIeee.entries[0].text.startsWith('[1] '));
  assert.ok(bibIeee.entries[1].text.startsWith('[2] M. Kleppmann, Designing Data-Intensive Applications'));
  assert.equal(bibIeee.text, bibIeee.entries.map((e) => e.text).join('\n\n'));

  assert.throws(
    () => research.formatCitation({ reference: articleRef, style: 'chicago' }),
    /unsupported citation style/
  );
  assert.throws(
    () => research.generateBibliography({ journalId: journal.id, style: 'harvard' }),
    /unsupported citation style/
  );
});

test('research: rejects empty or invalid references and never fabricates missing fields', (t) => {
  const { store, research } = createResearchEnv(t);
  const journal = store.create({ title: 'Strict Citations' });

  const invalidInputs = [
    undefined,
    null,
    'not an object',
    {},
    { authors: ['Jane Doe'], year: 2024 },
    { title: '   ', doi: '', url: '  ', quote: '' }
  ];

  for (const bad of invalidInputs) {
    assert.throws(() => research.formatCitation({ reference: bad }), /reference/);
    assert.throws(() => research.addReference({ journalId: journal.id, reference: bad }), /reference/);
  }

  assert.equal(store.get(journal.id).references.length, 0);

  // Valid minimal reference (title only): does not invent authors, year, venue, or doi
  const minimal = research.formatCitation({
    reference: { title: 'Untitled Field Notes' },
    style: 'apa'
  });
  assert.equal(minimal.text, '(n.d.). Untitled Field Notes.');
  assert.deepEqual(minimal.reference.authors, []);
  assert.equal(minimal.reference.year, null);
  assert.equal(minimal.reference.doi, '');
});

test('research: linkPdfPassage creates reference, page link, citation, and quote/note blocks with sourceRef', (t) => {
  const db = createLibraryDb(t);
  const { dir, store, research } = createResearchEnv(t, { db });
  const journal = store.create({ title: 'Systems Reading' });

  const res = research.linkPdfPassage({
    journalId: journal.id,
    page: 1,
    bookId: 'bk-1',
    bookPage: 42,
    highlightId: 'ann-1',
    quote: 'Reliability means continuing to work correctly even when things go wrong.',
    note: 'Important distinction between faults and failures.'
  });

  assert.equal(res.ok, true);
  assert.equal(res.reference.type, 'book');
  assert.equal(res.reference.bookId, 'bk-1');
  assert.equal(res.reference.title, 'Designing Data-Intensive Applications');
  assert.deepEqual(res.reference.authors, ['Martin Kleppmann']);
  assert.equal(res.reference.year, 2017);
  assert.equal(res.reference.venue, "O'Reilly Media");

  assert.equal(res.link.targetType, 'book');
  assert.equal(res.link.targetId, 'book:bk-1');
  assert.equal(res.link.page, 42);
  assert.equal(res.link.relation, 'quotes');
  assert.equal(res.link.highlightId, 'ann-1');
  assert.equal(res.link.label, 'Designing Data-Intensive Applications (p. 42)');

  assert.equal(res.page.citations.length, 1);
  assert.deepEqual(res.page.citations[0], {
    refId: res.reference.id,
    page: 42,
    quote: 'Reliability means continuing to work correctly even when things go wrong.',
    highlightId: 'ann-1'
  });

  assert.equal(res.addedBlocks.length, 2);
  const [quoteBlock, noteBlock] = res.addedBlocks;
  assert.equal(quoteBlock.style, 'quote');
  assert.equal(quoteBlock.text, 'Reliability means continuing to work correctly even when things go wrong.');
  assert.equal(noteBlock.style, 'body');
  assert.equal(noteBlock.text, 'Important distinction between faults and failures.');

  for (const block of [quoteBlock, noteBlock]) {
    assert.deepEqual(block.sourceRef, {
      type: 'book',
      id: 'bk-1',
      page: 42,
      highlightId: 'ann-1',
      quote: 'Reliability means continuing to work correctly even when things go wrong.',
      label: 'Designing Data-Intensive Applications (p. 42)'
    });
  }

  // Linking another passage from the same book reuses the existing book reference
  const second = research.linkPdfPassage({
    journalId: journal.id,
    page: 1,
    bookId: 'bk-1',
    bookPage: 43,
    note: 'Follow-up note'
  });
  assert.equal(second.reference.id, res.reference.id);
  assert.equal(second.link.relation, 'references');

  const reloaded = createJournalStore({ dir }).get(journal.id);
  assert.equal(reloaded.references.length, 1);
  assert.equal(reloaded.pages[0].links.length, 2);
  assert.equal(reloaded.pages[0].citations.length, 2);
  assert.equal(reloaded.pages[0].text.length, 3);

  assert.throws(
    () => research.linkPdfPassage({ journalId: journal.id, page: 99, bookId: 'bk-1' }),
    /page out of range/
  );
});

test('research: listLibrarySources handles db=null and queries books, annotations, and research_papers', (t) => {
  const { research: noDbResearch } = createResearchEnv(t, { db: null });
  assert.deepEqual(noDbResearch.listLibrarySources(), []);
  assert.deepEqual(noDbResearch.listLibrarySources({ query: 'anything' }), []);

  const db = createLibraryDb(t);
  const { research } = createResearchEnv(t, { db });

  const all = research.listLibrarySources();
  assert.equal(all.length, 5); // 2 books + 2 annotations + 1 research_paper

  const bookItem = all.find((item) => item.sourceType === 'book' && item.id === 'bk-1');
  assert.ok(bookItem);
  assert.equal(bookItem.title, 'Designing Data-Intensive Applications');
  assert.deepEqual(bookItem.authors, ['Martin Kleppmann']);
  assert.equal(bookItem.year, 2017);

  const highlightItem = all.find((item) => item.sourceType === 'highlight' && item.id === 'ann-1');
  assert.ok(highlightItem);
  assert.equal(highlightItem.bookId, 'bk-1');
  assert.equal(highlightItem.bookTitle, 'Designing Data-Intensive Applications');
  assert.equal(highlightItem.page, 42);
  assert.equal(highlightItem.note, 'Core definition');

  const paperItem = all.find((item) => item.sourceType === 'paper');
  assert.ok(paperItem);
  assert.equal(paperItem.paperKey, 'paper:attention-2017');
  assert.deepEqual(paperItem.authors, ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar']);
  assert.equal(paperItem.doi, '10.5555/3295222.3295349');

  // Query filter across tables
  const attention = research.listLibrarySources({ query: 'attention' });
  assert.equal(attention.length, 1);
  assert.equal(attention[0].sourceType, 'paper');

  const reliability = research.listLibrarySources({ query: 'reliability' });
  assert.equal(reliability.length, 1);
  assert.equal(reliability[0].sourceType, 'highlight');

  const limited = research.listLibrarySources({ limit: 2 });
  assert.equal(limited.length, 2);
});

// ============================================================================
// 2. Daily Journal (createJournalDaily)
// ============================================================================

test('daily: getDailyEntry creates daily journal and dated pages with reflection and timestamped entry', (t) => {
  const { dir, daily } = createDailyEnv(t);

  const first = daily.getDailyEntry({ date: '2026-11-20' });
  assert.equal(first.ok, true);
  assert.equal(first.date, '2026-11-20');
  assert.equal(first.journal.notebookType, 'daily');
  assert.equal(first.page.date, '2026-11-20');
  assert.equal(first.page.number, 1);

  assert.equal(first.page.text.length, 3);
  assert.equal(first.page.text[0].style, 'heading');
  assert.equal(first.page.text[0].text, 'Daily Entry — 2026-11-20');
  assert.equal(first.page.text[1].style, 'callout');
  assert.match(first.page.text[1].text, /Reflection:/);
  assert.equal(first.page.text[2].style, 'body');
  assert.match(first.page.text[2].text, /^\[\d{2}:\d{2}\] /);

  // Calling again for the same date returns the same page without duplicating
  const repeat = daily.getDailyEntry({ date: '2026-11-20' });
  assert.equal(repeat.journal.id, first.journal.id);
  assert.equal(repeat.journal.pages.length, 1);
  assert.equal(repeat.page.number, 1);

  // Different date appends a new dated page to the existing daily journal
  const nextDay = daily.getDailyEntry({ date: '2026-11-21' });
  assert.equal(nextDay.journal.id, first.journal.id);
  assert.equal(nextDay.journal.pages.length, 2);
  assert.equal(nextDay.page.number, 2);
  assert.equal(nextDay.page.date, '2026-11-21');

  // Persists across store reload
  const reloaded = createJournalStore({ dir }).get(first.journal.id);
  assert.equal(reloaded.notebookType, 'daily');
  assert.equal(reloaded.pages.length, 2);
  assert.equal(reloaded.pages[0].date, '2026-11-20');
  assert.equal(reloaded.pages[1].date, '2026-11-21');

  assert.throws(() => daily.getDailyEntry({ date: 'not-a-date' }), /Invalid date format/);
});

test('daily: getCalendar returns month summary with taskCount, doneCount, and habitCount', (t) => {
  const { daily } = createDailyEnv(t);

  const d1 = daily.getDailyEntry({ date: '2026-11-05' });
  const t1 = daily.addTask({ journalId: d1.journal.id, page: d1.page.number, text: 'Write tests' });
  daily.addTask({ journalId: d1.journal.id, page: d1.page.number, text: 'Review PR' });
  daily.toggleTask({ journalId: d1.journal.id, page: d1.page.number, taskId: t1.task.id });
  daily.trackHabit({ journalId: d1.journal.id, page: d1.page.number, name: 'Read 30m', date: '2026-11-05' });

  const d2 = daily.getDailyEntry({ date: '2026-11-12' });
  daily.addTask({ journalId: d2.journal.id, page: d2.page.number, text: 'Ship release' });

  // Different month should be excluded
  daily.getDailyEntry({ date: '2026-12-01' });

  const nov = daily.getCalendar({ year: 2026, month: 11 });
  assert.equal(nov.ok, true);
  assert.equal(nov.year, 2026);
  assert.equal(nov.month, 11);
  assert.equal(nov.days.length, 2);

  assert.equal(nov.days[0].date, '2026-11-05');
  assert.equal(nov.days[0].hasEntry, true);
  assert.equal(nov.days[0].taskCount, 2);
  assert.equal(nov.days[0].doneCount, 1);
  assert.equal(nov.days[0].habitCount, 1);

  assert.equal(nov.days[1].date, '2026-11-12');
  assert.equal(nov.days[1].taskCount, 1);
  assert.equal(nov.days[1].doneCount, 0);
  assert.equal(nov.days[1].habitCount, 0);

  assert.throws(() => daily.getCalendar({ year: 2026, month: 13 }), /Invalid month/);
});

test('daily: addTask and toggleTask persist completion and completedAt timestamp', (t) => {
  const { dir, daily } = createDailyEnv(t);
  const { journal, page } = daily.getDailyEntry({ date: '2026-11-20' });

  const created = daily.addTask({
    journalId: journal.id,
    page: page.number,
    text: 'Benchmark query planner',
    priority: 'high',
    dueDate: '2026-11-22'
  });

  assert.equal(created.ok, true);
  assert.equal(created.task.done, false);
  assert.equal(created.task.completedAt, null);
  assert.equal(created.task.priority, 'high');
  assert.equal(created.task.dueDate, '2026-11-22');

  const doneRes = daily.toggleTask({
    journalId: journal.id,
    page: page.number,
    taskId: created.task.id
  });
  assert.equal(doneRes.task.done, true);
  assert.ok(typeof doneRes.task.completedAt === 'string' && !Number.isNaN(Date.parse(doneRes.task.completedAt)));

  // Verify persisted on disk
  const reloadedPage = createJournalStore({ dir }).get(journal.id).pages[0];
  assert.equal(reloadedPage.tasks[0].done, true);
  assert.equal(reloadedPage.tasks[0].completedAt, doneRes.task.completedAt);

  // Toggle back to incomplete clears completedAt
  const undoneRes = daily.toggleTask({
    journalId: journal.id,
    page: page.number,
    taskId: created.task.id
  });
  assert.equal(undoneRes.task.done, false);
  assert.equal(undoneRes.task.completedAt, null);

  assert.throws(() => daily.addTask({ journalId: journal.id, page: page.number, text: '   ' }), /task text is required/);
});

test('daily: addGoal and updateGoal persist progress and auto-done', (t) => {
  const { dir, daily } = createDailyEnv(t);
  const { journal, page } = daily.getDailyEntry({ date: '2026-11-20' });

  const added = daily.addGoal({
    journalId: journal.id,
    page: page.number,
    title: 'Read papers',
    target: 5,
    unit: 'papers'
  });
  assert.equal(added.ok, true);
  assert.equal(added.goal.progress, 0);
  assert.equal(added.goal.target, 5);
  assert.equal(added.goal.done, false);

  const partial = daily.updateGoal({
    journalId: journal.id,
    page: page.number,
    goalId: added.goal.id,
    progress: 3
  });
  assert.equal(partial.goal.progress, 3);
  assert.equal(partial.goal.done, false);

  const completed = daily.updateGoal({
    journalId: journal.id,
    page: page.number,
    goalId: added.goal.id,
    progress: 5
  });
  assert.equal(completed.goal.progress, 5);
  assert.equal(completed.goal.done, true);

  // Negative progress clamps to 0 and resets auto-done
  const clamped = daily.updateGoal({
    journalId: journal.id,
    page: page.number,
    goalId: added.goal.id,
    progress: -2
  });
  assert.equal(clamped.goal.progress, 0);
  assert.equal(clamped.goal.done, false);

  // Explicit done override persists
  const forced = daily.updateGoal({
    journalId: journal.id,
    page: page.number,
    goalId: added.goal.id,
    progress: 2,
    done: true
  });
  assert.equal(forced.goal.progress, 2);
  assert.equal(forced.goal.done, true);

  const reloadedPage = createJournalStore({ dir }).get(journal.id).pages[0];
  assert.equal(reloadedPage.goals[0].progress, 2);
  assert.equal(reloadedPage.goals[0].done, true);
});

test('daily: trackHabit computes consecutive day streaks accurately', (t) => {
  const { dir, daily } = createDailyEnv(t);
  const { journal, page } = daily.getDailyEntry({ date: '2026-11-01' });

  // 3 consecutive days: Nov 1, Nov 2, Nov 3 -> streak 3
  const h1 = daily.trackHabit({ journalId: journal.id, page: page.number, name: 'Deep Work', date: '2026-11-01' });
  assert.equal(h1.habit.streak, 1);

  const h2 = daily.trackHabit({ journalId: journal.id, page: page.number, habitId: h1.habit.id, date: '2026-11-02' });
  assert.equal(h2.habit.streak, 2);

  const h3 = daily.trackHabit({ journalId: journal.id, page: page.number, habitId: h1.habit.id, date: '2026-11-03' });
  assert.equal(h3.habit.streak, 3);

  // Earlier isolated date (Oct 29) does not break or inflate the latest streak
  const hEarlier = daily.trackHabit({ journalId: journal.id, page: page.number, habitId: h1.habit.id, date: '2026-10-29' });
  assert.equal(hEarlier.habit.streak, 3);

  // Adding Nov 5 (skipping Nov 4) starts a new streak of 1 from the latest date
  const hGap = daily.trackHabit({ journalId: journal.id, page: page.number, habitId: h1.habit.id, date: '2026-11-05' });
  assert.equal(hGap.habit.streak, 1);

  // Removing Nov 5 restores the Nov 1..3 streak of 3
  const hUnmark = daily.trackHabit({
    journalId: journal.id,
    page: page.number,
    habitId: h1.habit.id,
    date: '2026-11-05',
    completed: false
  });
  assert.equal(hUnmark.habit.streak, 3);
  assert.deepEqual(hUnmark.habit.completedDates, ['2026-10-29', '2026-11-01', '2026-11-02', '2026-11-03']);

  const reloadedHabit = createJournalStore({ dir }).get(journal.id).pages[0].habits[0];
  assert.equal(reloadedHabit.streak, 3);
});

test('daily: searchHistory filters across daily entries, tasks, habits, and date ranges', (t) => {
  const { store, daily } = createDailyEnv(t);

  const d1 = daily.getDailyEntry({ date: '2026-11-10' });
  store.updatePage(d1.journal.id, d1.page.number, {
    text: [
      ...d1.page.text,
      { id: 'txt-custom-1', style: 'body', text: 'Studied consensus algorithms today.', timestamp: '2026-11-10T18:00:00Z' }
    ]
  });
  daily.addTask({ journalId: d1.journal.id, page: d1.page.number, text: 'Implement consensus prototype' });
  daily.trackHabit({ journalId: d1.journal.id, page: d1.page.number, name: 'Consensus reading', date: '2026-11-10' });

  const d2 = daily.getDailyEntry({ date: '2026-11-20' });
  daily.addTask({ journalId: d2.journal.id, page: d2.page.number, text: 'Refactor consensus tests' });
  daily.addGoal({ journalId: d2.journal.id, page: d2.page.number, title: 'Consensus benchmark', target: 2, unit: 'runs' });

  // Query across all types
  const allConsensus = daily.searchHistory({ query: 'consensus' });
  assert.equal(allConsensus.ok, true);
  const types = new Set(allConsensus.results.map((r) => r.type));
  assert.deepEqual(types, new Set(['entry', 'task', 'habit', 'goal']));
  assert.equal(allConsensus.results.length, 5);

  // Date range filter
  const nov15To25 = daily.searchHistory({ query: 'consensus', from: '2026-11-15', to: '2026-11-25' });
  assert.equal(nov15To25.results.length, 2);
  assert.ok(nov15To25.results.every((r) => r.date === '2026-11-20'));

  // onlyTasks filter
  const tasksOnly = daily.searchHistory({ query: 'consensus', onlyTasks: true });
  assert.equal(tasksOnly.results.length, 2);
  assert.ok(tasksOnly.results.every((r) => r.type === 'task'));

  // onlyHabits filter
  const habitsOnly = daily.searchHistory({ query: 'consensus', onlyHabits: true });
  assert.equal(habitsOnly.results.length, 1);
  assert.equal(habitsOnly.results[0].type, 'habit');
  assert.equal(habitsOnly.results[0].name, 'Consensus reading');
});
