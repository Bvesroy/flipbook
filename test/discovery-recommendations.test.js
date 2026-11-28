'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildProfile,
  rankItems,
  queryFromProfile
} = require('../renderer/discovery-recommendations');

test('recommendation profile combines reading, saved, search and browsing signals', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const profile = buildProfile({
    searches: [{ query: 'quantum error correction', timestamp: now }],
    saved: [{ title: 'Quantum circuits', subjects: ['quantum computing'], savedAt: now }],
    reading: [{
      title: 'Surface code methods', subject: 'Quantum Information', category: 'Physics',
      totalActiveMs: 600000, sessionCount: 4, lastReadAt: new Date(now).toISOString()
    }],
    browsing: [{ query: 'surface code lattice', timestamp: now }]
  }, now);

  assert.ok(profile.topics.some((topic) => topic.term === 'quantum'));
  assert.ok(profile.topics.some((topic) => topic.term === 'surface'));
  assert.ok(queryFromProfile(profile).includes('quantum'));
  assert.ok(profile.signalCount >= 4);
});

test('rankItems favors topic overlap and keeps novelty results distinct', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const profile = buildProfile({
    reading: [{ title: 'Graph neural networks', subject: 'Machine learning', totalActiveMs: 900000, sessionCount: 3, lastReadAt: new Date(now).toISOString() }]
  }, now);
  const papers = [
    { id: 'related', title: 'Graph neural networks for scientific discovery', published: '2026-11-20' },
    { id: 'unrelated', title: 'Deep ocean currents and climate systems', published: '2026-11-27' },
    { id: 'adjacent', title: 'Knowledge graphs for scientific literature', published: '2026-11-18' }
  ];

  const related = rankItems(papers, profile, { mode: 'interest', now });
  const beyond = rankItems(papers, profile, { mode: 'novelty', now });

  assert.equal(related[0].id, 'related');
  assert.equal(beyond[0].id, 'unrelated');
  assert.notEqual(related[0].id, beyond[0].id);
});

test('a cold-start profile does not invent a personalized query', () => {
  const profile = buildProfile({}, Date.parse('2026-11-28T12:00:00Z'));
  assert.deepEqual(profile.topics, []);
  assert.equal(queryFromProfile(profile), '');
});

test('common prose words do not outrank subject terms', () => {
  const profile = buildProfile({
    reading: [{ title: 'The Science and Art of Learning', subject: 'How You Learn' }]
  }, Date.parse('2026-11-28T12:00:00Z'));
  const terms = profile.topics.map((topic) => topic.term);

  assert.ok(terms.includes('science'));
  assert.ok(!terms.some((term) => ['and', 'how', 'the', 'you'].includes(term)));
});