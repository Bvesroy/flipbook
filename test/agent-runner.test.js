const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const {
  detectAgents,
  saveAgentConfig,
  heuristicCategorize,
  applyCategorizationProposal,
  cancelOrganizeSession
} = require('../main/agent-runner.js');
const { sanitizeText } = require('../main/doc-extractor.js');

test('sanitizeText neutralizes control chars and collapses spaces', () => {
  const dirty = 'Hello\x00World\tThis   is \x1B[31mA Test\x1B[0m\r\n';
  const clean = sanitizeText(dirty);
  assert.equal(clean, 'Hello World This is [31mA Test [0m');
});

test('detectAgents discovers configured and standard CLIs', () => {
  const store = createStore(':memory:');
  const agents = detectAgents(store);
  assert.ok(Array.isArray(agents));
  assert.ok(agents.length >= 3);

  const opencode = agents.find((a) => a.id === 'opencode');
  const pi = agents.find((a) => a.id === 'pi');
  const centenary = agents.find((a) => a.id === 'centenary');

  assert.ok(opencode, 'OpenCode agent preset should exist');
  assert.ok(pi, 'Pi agent preset should exist');
  assert.ok(centenary, 'Centenary agent preset should exist');

  // Verify custom config saving and detection
  saveAgentConfig(store, {
    centenary: {
      customPath: '/usr/local/bin/nonexistent-centenary',
      name: 'Custom Centenary'
    }
  });

  const updated = detectAgents(store);
  const updatedCentenary = updated.find((a) => a.id === 'centenary');
  assert.equal(updatedCentenary.name, 'Custom Centenary');
  assert.equal(updatedCentenary.executablePath, '/usr/local/bin/nonexistent-centenary');
  assert.equal(updatedCentenary.isAvailable, false);
});

test('heuristicCategorize structures topics, subtopics, and tags', () => {
  const docs = [
    {
      id: 1,
      title: 'Quantum Field Theory in a Nutshell',
      author: 'A. Zee',
      description: 'An introduction to quantum mechanics, relativity and field theory.',
      existingTags: []
    },
    {
      id: 2,
      title: 'Introduction to Algorithms and Data Structures',
      author: 'Cormen et al.',
      description: 'Comprehensive textbook on computer science and algorithms.',
      existingTags: []
    },
    {
      id: 3,
      title: 'Molecular Biology of the Cell',
      author: 'Bruce Alberts',
      description: 'Cell biology, genetics, and molecular biochemistry.',
      existingTags: []
    }
  ];

  const result = heuristicCategorize(docs);
  assert.ok(result.categories.length > 0);
  assert.equal(result.assignments.length, 3);

  // Doc 1 (Quantum) should have Science > Physics
  const doc1 = result.assignments.find((a) => a.bookId === 1);
  assert.ok(doc1);
  assert.ok(doc1.categoryPaths.some((p) => p[0] === 'Science' && p[1] === 'Physics'));
  assert.ok(doc1.tags.includes('physics'));

  // Doc 2 (Algorithms) should have Technology & Computing > Computer Science
  const doc2 = result.assignments.find((a) => a.bookId === 2);
  assert.ok(doc2);
  assert.ok(doc2.categoryPaths.some((p) => p[0] === 'Technology & Computing' && p[1] === 'Computer Science'));

  // Doc 3 (Biology) should have Science > Biology
  const doc3 = result.assignments.find((a) => a.bookId === 3);
  assert.ok(doc3);
  assert.ok(doc3.categoryPaths.some((p) => p[0] === 'Science' && p[1] === 'Biology'));
});

test('applyCategorizationProposal creates hierarchy and persists assignments', () => {
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'Quantum Mechanics Vol 1', path: '/qm.pdf' });
  const b2 = store.addBook({ title: 'Calculus Made Easy', path: '/calc.pdf' });

  const proposal = {
    categories: [
      { path: ['Science'] },
      { path: ['Science', 'Physics'] },
      { path: ['Science', 'Physics', 'Quantum Mechanics'] },
      { path: ['Mathematics'] },
      { path: ['Mathematics', 'Calculus'] }
    ],
    assignments: [
      {
        bookId: b1,
        categoryPaths: [
          ['Science', 'Physics', 'Quantum Mechanics']
        ],
        tags: ['physics', 'quantum', 'mechanics']
      },
      {
        bookId: b2,
        categoryPaths: [
          ['Mathematics', 'Calculus']
        ],
        tags: ['math', 'calculus', 'textbook']
      }
    ]
  };

  const outcome = applyCategorizationProposal(store, proposal);
  assert.equal(outcome.success, true);
  assert.equal(outcome.assignedDocumentsCount, 2);

  // Verify tree
  const tree = store.listCategoryTree({ includeCounts: true });
  const science = tree.find((t) => t.name === 'Science');
  assert.ok(science);
  assert.equal(science.documentCount, 1);
  assert.equal(science.children[0].name, 'Physics');
  assert.equal(science.children[0].children[0].name, 'Quantum Mechanics');
  assert.equal(science.children[0].children[0].documentCount, 1);

  // Verify tags
  const tags1 = store.listBookTags(b1);
  assert.ok(tags1.includes('quantum'));
  assert.ok(tags1.includes('physics'));
});

test('cancelOrganizeSession handles non-existent or completed sessions gracefully', () => {
  const res = cancelOrganizeSession('non-existent-id');
  assert.equal(res, false);
});
