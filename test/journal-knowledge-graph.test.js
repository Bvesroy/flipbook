// test/journal-knowledge-graph.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  createJournalKnowledgeGraph,
  extractWikilinks,
  extractHashtags,
  extractConcepts
} = require('../main/journal/knowledge-graph.js');

function createMockJournalStore(initialJournals = []) {
  const map = new Map();
  for (const j of initialJournals) {
    map.set(j.id, structuredClone(j));
  }
  return {
    list() {
      return [...map.values()].map((j) => ({
        id: j.id,
        title: j.title,
        notebookType: j.notebookType || 'standard',
        tags: j.tags || [],
        updatedAt: j.updatedAt
      }));
    },
    get(id) {
      const found = map.get(String(id));
      return found ? structuredClone(found) : null;
    },
    update(id, patch = {}) {
      const cur = map.get(String(id));
      if (!cur) throw new Error('journal not found');
      const next = {
        ...cur,
        ...patch,
        id: cur.id,
        updatedAt: new Date().toISOString()
      };
      map.set(cur.id, structuredClone(next));
      return structuredClone(next);
    }
  };
}

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      author TEXT,
      publisher TEXT,
      published_at TEXT,
      description TEXT,
      subject TEXT,
      category TEXT,
      genre TEXT,
      format TEXT NOT NULL DEFAULT 'pdf',
      page_count INTEGER,
      last_page INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_opened_at TEXT
    );
    CREATE TABLE annotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      page INTEGER NOT NULL,
      type TEXT NOT NULL,
      data_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      page INTEGER,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE research_papers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      canonical_key TEXT NOT NULL UNIQUE,
      doi TEXT,
      arxiv_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      authors TEXT NOT NULL DEFAULT '[]',
      abstract TEXT,
      year INTEGER,
      venue TEXT,
      keywords TEXT NOT NULL DEFAULT '[]',
      concepts TEXT NOT NULL DEFAULT '[]',
      first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.prepare(`
    INSERT INTO books (id, title, author, subject, category, description)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    42,
    'Reinforcement Learning: An Introduction',
    'Sutton & Barto',
    'Machine Learning',
    'Computer Science',
    'Markov decision processes, temporal difference learning, and policy gradient methods.'
  );

  db.prepare(`
    INSERT INTO annotations (book_id, page, type, data_json)
    VALUES (42, 12, 'highlight', '{}')
  `).run();

  db.prepare(`
    INSERT INTO research_papers (canonical_key, doi, title, authors, abstract, year, venue, keywords, concepts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'arxiv:2301.00001',
    '10.1000/rl-paper',
    'Policy Gradient Methods for Temporal Difference Learning',
    JSON.stringify(['Alice Smith', 'Bob Jones']),
    'We study temporal difference learning and policy gradient optimization in continuous control.',
    2023,
    'NeurIPS',
    JSON.stringify(['reinforcement learning', 'policy gradient']),
    JSON.stringify(['temporal difference', 'markov decision process'])
  );

  return db;
}

function sampleJournals() {
  return [
    {
      id: 'j_rl',
      title: 'RL Research Notes',
      notebookType: 'research',
      tags: ['reinforcement-learning', 'research'],
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-05T12:00:00.000Z',
      references: [
        {
          id: 'ref_sutton',
          type: 'book',
          title: 'Reinforcement Learning: An Introduction',
          bookId: 42,
          page: 12,
          createdAt: '2026-11-02T09:00:00.000Z'
        },
        {
          id: 'ref_pg',
          type: 'paper',
          title: 'Policy Gradient Methods',
          doi: '10.1000/rl-paper',
          createdAt: '2026-11-03T09:00:00.000Z'
        }
      ],
      links: [],
      pages: [
        {
          id: 'pg_1',
          number: 1,
          tags: ['policy-gradient'],
          createdAt: '2026-11-01T10:00:00.000Z',
          updatedAt: '2026-11-04T15:00:00.000Z',
          text: [
            { id: 't1', style: 'heading', text: 'Temporal Difference & Policy Gradients' },
            {
              id: 't2',
              style: 'body',
              text: 'Temporal difference learning and policy gradient methods are central to reinforcement learning. Temporal difference learning updates value estimates online. See [[Daily Log#1|Yesterday]] and #mdp #reinforcement-learning. Color #1d2430 is not a tag.',
              sourceRef: {
                type: 'book',
                id: '42',
                page: 12,
                highlightId: 'hl_1',
                quote: 'TD learning is a combination of Monte Carlo and DP.',
                label: 'Sutton & Barto p.12'
              }
            }
          ],
          citations: [{ refId: 'ref_pg', page: 3, quote: 'Policy gradient theorem.' }],
          links: []
        }
      ]
    },
    {
      id: 'j_daily',
      title: 'Daily Log',
      notebookType: 'daily',
      tags: ['daily'],
      createdAt: '2026-11-02T08:00:00.000Z',
      updatedAt: '2026-11-06T08:00:00.000Z',
      references: [],
      links: [],
      pages: [
        {
          id: 'pg_1',
          number: 1,
          date: '2026-11-02',
          tags: ['reinforcement-learning'],
          createdAt: '2026-11-02T08:00:00.000Z',
          updatedAt: '2026-11-02T08:30:00.000Z',
          text: [
            { id: 'd1', style: 'title', text: '2026-11-02 Study Session' },
            {
              id: 'd2',
              style: 'body',
              text: 'Reviewed [[RL Research Notes]] on temporal difference learning and policy gradient optimization #mdp.'
            }
          ],
          citations: [],
          links: []
        }
      ]
    }
  ];
}

test('extractors: wikilinks, hashtags, and concepts', () => {
  const wl = extractWikilinks('See [[RL Research Notes#2|Ch 2]] and [[Control Theory]].');
  assert.equal(wl.length, 2);
  assert.deepEqual(wl[0], {
    raw: '[[RL Research Notes#2|Ch 2]]',
    target: 'RL Research Notes',
    targetPage: 2,
    label: 'Ch 2'
  });
  assert.equal(wl[1].target, 'Control Theory');
  assert.equal(wl[1].targetPage, null);

  const tags = extractHashtags('Hello #machine-learning #1d2430 #fff #ai_notes');
  assert.deepEqual(tags, ['machine-learning', 'ai_notes']);

  const concepts = extractConcepts(
    'Temporal difference learning and policy gradient methods. Temporal difference learning is key in reinforcement learning.'
  );
  assert.ok(concepts.length > 0);
  assert.ok(concepts.some((c) => c.slug.includes('temporal-difference')));
});

test('buildGraph: works without SQLite (db = null) and with SQLite', () => {
  const store = createMockJournalStore(sampleJournals());
  const kgNoDb = createJournalKnowledgeGraph({ journalStore: store, db: null });
  const graphNoDb = kgNoDb.buildGraph();

  assert.equal(graphNoDb.ok, true);
  assert.ok(graphNoDb.stats.journals === 2);
  assert.ok(graphNoDb.stats.pages === 2);
  assert.ok(graphNoDb.stats.concepts > 0);
  assert.ok(graphNoDb.edges.some((e) => e.type === 'wikilink'));
  assert.ok(graphNoDb.edges.some((e) => e.type === 'tagged'));
  assert.ok(graphNoDb.edges.some((e) => e.type === 'mentions_concept'));
  assert.ok(graphNoDb.edges.some((e) => e.type === 'links_to_pdf'));
  assert.ok(graphNoDb.edges.some((e) => e.type === 'cites'));

  // Every node has navigation metadata fields
  for (const node of graphNoDb.nodes) {
    assert.ok('journalId' in node);
    assert.ok('page' in node);
    assert.ok('bookId' in node);
    assert.ok('paperKey' in node);
  }

  // With SQLite
  const db = createTestDb();
  const kgWithDb = createJournalKnowledgeGraph({ journalStore: store, db });
  const graphWithDb = kgWithDb.buildGraph();
  assert.ok(graphWithDb.nodes.some((n) => n.type === 'book' && n.bookId === 42));
  assert.ok(graphWithDb.nodes.some((n) => n.type === 'paper' && n.paperKey === 'arxiv:2301.00001'));

  // Respect includeBooks/includePapers/includeConcepts=false and limit
  const minimal = kgWithDb.buildGraph({ includeBooks: false, includePapers: false, includeConcepts: false, limit: 3 });
  assert.ok(minimal.nodes.length <= 3);
  assert.equal(minimal.stats.books, 0);
  assert.equal(minimal.stats.papers, 0);
  assert.equal(minimal.stats.concepts, 0);
  db.close();
});

test('getBacklinks: returns incoming and outgoing links with exact source metadata', () => {
  const store = createMockJournalStore(sampleJournals());
  const kg = createJournalKnowledgeGraph({ journalStore: store });

  const bookBacklinks = kg.getBacklinks({ targetType: 'book', targetId: '42', page: 12 });
  assert.equal(bookBacklinks.ok, true);
  assert.equal(bookBacklinks.incoming.length, 1);
  assert.equal(bookBacklinks.incoming[0].journalId, 'j_rl');
  assert.equal(bookBacklinks.incoming[0].page, 1);
  assert.equal(bookBacklinks.incoming[0].relation, 'sourceRef');

  const journalBacklinks = kg.getBacklinks({ targetType: 'journal', targetId: 'j_rl' });
  assert.ok(journalBacklinks.incoming.some((i) => i.journalId === 'j_daily' && i.relation === 'wikilink'));
  assert.ok(journalBacklinks.outgoing.length >= 3);
});

test('getRelated: finds related journal pages, books, and papers', () => {
  const store = createMockJournalStore(sampleJournals());
  const db = createTestDb();
  const kg = createJournalKnowledgeGraph({ journalStore: store, db });

  const related = kg.getRelated({ journalId: 'j_rl', page: 1, limit: 10 });
  assert.equal(related.ok, true);
  assert.ok(related.items.some((item) => item.type === 'journal_page' && item.journalId === 'j_daily'));
  assert.ok(related.items.some((item) => item.type === 'book' && item.bookId === 42));
  assert.ok(related.items.some((item) => item.type === 'paper' && item.paperKey === 'arxiv:2301.00001'));
  db.close();
});

test('getTimeline: returns chronological events and filters by date range', () => {
  const store = createMockJournalStore(sampleJournals());
  const kg = createJournalKnowledgeGraph({ journalStore: store });

  const full = kg.getTimeline();
  assert.equal(full.ok, true);
  assert.ok(full.events.some((e) => e.type === 'journal_created'));
  assert.ok(full.events.some((e) => e.type === 'page_updated'));
  assert.ok(full.events.some((e) => e.type === 'daily_entry'));
  assert.ok(full.events.some((e) => e.type === 'reference_linked'));

  for (let i = 1; i < full.events.length; i += 1) {
    assert.ok(full.events[i - 1].at <= full.events[i].at, 'events must be sorted chronologically');
  }

  const filtered = kg.getTimeline({ from: '2026-11-03', to: '2026-11-05' });
  assert.ok(filtered.events.every((e) => e.day >= '2026-11-03' && e.day <= '2026-11-05'));
});

test('getSmartCollections: groups by notebookType, tags, concepts, and recent research', () => {
  const store = createMockJournalStore(sampleJournals());
  const kg = createJournalKnowledgeGraph({ journalStore: store });

  const res = kg.getSmartCollections();
  assert.equal(res.ok, true);
  assert.ok(res.collections.some((c) => c.kind === 'notebook_type' && c.title === 'Research Notebooks'));
  assert.ok(res.collections.some((c) => c.kind === 'notebook_type' && c.title === 'Daily Journals'));
  assert.ok(res.collections.some((c) => c.kind === 'recent_research'));
  assert.ok(res.collections.some((c) => c.kind === 'tag' && c.tags.includes('reinforcement-learning')));
  assert.ok(res.collections.some((c) => c.kind === 'concept_cluster'));
});

test('linkSource: persists explicit outgoing link on journal and page via journalStore', () => {
  const store = createMockJournalStore(sampleJournals());
  const kg = createJournalKnowledgeGraph({ journalStore: store });

  const res = kg.linkSource({
    journalId: 'j_daily',
    page: 1,
    targetType: 'book',
    targetId: '42',
    targetPage: 15,
    label: 'Sutton Ch 2',
    relation: 'references',
    quote: 'Action-value methods',
    highlightId: 'hl_99'
  });

  assert.equal(res.ok, true);
  assert.equal(res.link.targetType, 'book');
  assert.equal(res.link.targetId, '42');
  assert.equal(res.link.page, 15);

  const updated = store.get('j_daily');
  assert.equal(updated.links.length, 1);
  assert.equal(updated.pages[0].links.length, 1);
  assert.equal(updated.pages[0].links[0].highlightId, 'hl_99');

  // Deduplicates identical link
  kg.linkSource({
    journalId: 'j_daily',
    page: 1,
    targetType: 'book',
    targetId: '42',
    targetPage: 15,
    label: 'Sutton Ch 2',
    relation: 'references',
    quote: 'Action-value methods',
    highlightId: 'hl_99'
  });
  const afterDup = store.get('j_daily');
  assert.equal(afterDup.pages[0].links.length, 1);
});
