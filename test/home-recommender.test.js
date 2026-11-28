const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  computeLocalRecommendations,
  getHomeRecommendations,
  clearRecommendationCache
} = require('../main/home-recommender');
const { createGeminiProvider } = require('../main/ai/providers/gemini');
const { createStore } = require('../main/store');

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

test('computeLocalRecommendations prioritizes active engaged reading over stale or accidental opens in recentlyRead', () => {
  const snapshot = {
    books: [
      {
        id: 1,
        title: 'Accidental Open',
        author: 'Someone',
        format: 'pdf',
        page_count: 300,
        last_page: 0,
        last_opened_at: isoDaysAgo(0.05),
        open_count: 1,
        reading_time_ms: 1000
      },
      {
        id: 2,
        title: 'Deep Active Reading',
        author: 'Jane Doe',
        format: 'epub',
        page_count: 240,
        last_page: 96,
        last_opened_at: isoDaysAgo(0.5),
        open_count: 6,
        reading_time_ms: 45 * 60 * 1000
      },
      {
        id: 3,
        title: 'Stale Old Book',
        author: 'Old Author',
        format: 'pdf',
        page_count: 180,
        last_page: 25,
        last_opened_at: isoDaysAgo(45),
        open_count: 2,
        reading_time_ms: 10 * 60 * 1000
      }
    ]
  };

  const result = computeLocalRecommendations(snapshot, { limit: 5 });
  assert.ok(result.recentlyRead.length >= 2);
  assert.equal(result.recentlyRead[0].id, 2, 'Active engaged reading should rank first in recentlyRead');
  const accidentalIdx = result.recentlyRead.findIndex((b) => b.id === 1);
  const deepIdx = result.recentlyRead.findIndex((b) => b.id === 2);
  assert.ok(deepIdx >= 0);
  if (accidentalIdx >= 0) {
    assert.ok(deepIdx < accidentalIdx, 'Engaged session must outrank 1-second accidental open');
  }
});

test('computeLocalRecommendations boosts books matching high-engagement tags, collections, authors, and keywords', () => {
  const aiTag = { id: 10, name: 'AI Systems', color: 'indigo', icon: 'brain' };
  const cookTag = { id: 11, name: 'Cooking', color: 'amber', icon: 'flame' };

  const snapshot = {
    books: [
      // Seed engaged book establishing user interests
      {
        id: 1,
        title: 'Neural Networks and Transformer Architectures',
        author: 'Dr. Elena Vance',
        format: 'pdf',
        page_count: 320,
        last_page: 180,
        last_opened_at: isoDaysAgo(1),
        added_at: isoDaysAgo(20),
        open_count: 8,
        reading_time_ms: 90 * 60 * 1000,
        favorite: true
      },
      // Strong unread candidate matching tag, collection, author, and keywords
      {
        id: 2,
        title: 'Transformer Inference and Neural Scaling',
        author: 'Dr. Elena Vance',
        format: 'epub',
        page_count: 260,
        last_page: 0,
        last_opened_at: null,
        added_at: isoDaysAgo(2),
        open_count: 0,
        reading_time_ms: 0,
        favorite: false
      },
      // Unrelated candidate
      {
        id: 3,
        title: 'Sourdough Baking Essentials',
        author: 'Chef Marco',
        format: 'pdf',
        page_count: 150,
        last_page: 0,
        last_opened_at: null,
        added_at: isoDaysAgo(60),
        open_count: 0,
        reading_time_ms: 0,
        favorite: false
      }
    ],
    tagsByBookId: {
      1: [aiTag],
      2: [aiTag],
      3: [cookTag]
    },
    collections: [{ id: 1, name: 'ML Research' }, { id: 2, name: 'Kitchen' }],
    collectionsByBookId: {
      1: [{ id: 1, name: 'ML Research' }],
      2: [{ id: 1, name: 'ML Research' }],
      3: [{ id: 2, name: 'Kitchen' }]
    }
  };

  const result = computeLocalRecommendations(snapshot, { limit: 10 });
  assert.ok(result.interestProfile.topTags.some((t) => t.name === 'AI Systems'));
  assert.ok(result.interestProfile.topAuthors.some((a) => a.name === 'Dr. Elena Vance'));

  const rec2 = result.recommended.find((b) => b.id === 2);
  const rec3 = result.recommended.find((b) => b.id === 3);
  assert.ok(rec2, 'Matching unread book should appear in recommended');
  assert.ok(rec3, 'Unrelated book should still have a candidate entry');
  assert.ok(rec2.score > rec3.score, `Expected matching book score (${rec2.score}) > unrelated (${rec3.score})`);
  assert.ok(Array.isArray(rec2.reasons) && rec2.reasons.length > 0, 'Recommended book should include human-readable reasons');
});

test('createGeminiProvider converts messages to Gemini REST format, parses response, and redacts API key on error', async () => {
  const calls = [];
  const secretKey = 'AIzaSyTestSecretKey12345';

  const provider = createGeminiProvider({
    apiKey: secretKey,
    model: 'gemini-2.5-flash',
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const payload = {
        candidates: [
          { content: { parts: [{ text: '{"picks":[{"id":2,"boost":20,"reason":"Matches your AI focus"}]}' }] } }
        ],
        usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15, totalTokenCount: 40 }
      };
      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      };
    }
  });

  const res = await provider.chat({
    messages: [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Recommend books.' }
    ]
  });

  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes(':generateContent?key=' + encodeURIComponent(secretKey)));
  assert.deepEqual(calls[0].body.systemInstruction, { parts: [{ text: 'Be concise.' }] });
  assert.deepEqual(calls[0].body.contents, [{ role: 'user', parts: [{ text: 'Recommend books.' }] }]);
  assert.ok(res.text.includes('"picks"'));
  assert.equal(res.usage.totalTokens, 40);

  // Error redaction check
  const failingProvider = createGeminiProvider({
    apiKey: secretKey,
    fetchImpl: async () => {
      const payload = { error: { message: `Invalid key ${secretKey}` } };
      return {
        ok: false,
        status: 403,
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      };
    }
  });

  await assert.rejects(
    () => failingProvider.chat({ messages: [{ role: 'user', content: 'Hi' }] }),
    (err) => {
      assert.ok(!String(err.message).includes(secretKey), 'API key must be redacted from error message');
      return true;
    }
  );
});

test('getHomeRecommendations integrates Gemini reranking with mocked fetchImpl and falls back gracefully when unconfigured or failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-rec-'));
  const dbPath = path.join(dir, 'library.db');
  const store = createStore(dbPath);

  try {
    clearRecommendationCache();
    const b1 = store.addBook({ title: 'Deep Learning Foundations', author: 'Ian Goodfellow', path: '/dl.pdf', pageCount: 400, sizeBytes: 2000 });
    const b2 = store.addBook({ title: 'Designing Data-Intensive Applications', author: 'Martin Kleppmann', path: '/ddia.pdf', pageCount: 550, sizeBytes: 3000 });
    const b3 = store.addBook({ title: 'Gardening Basics', author: 'Sam Green', path: '/garden.pdf', pageCount: 120, sizeBytes: 1000 });

    const tagAi = store.createTag({ name: 'AI', color: 'indigo', icon: 'brain' });
    const tagSys = store.createTag({ name: 'Systems', color: 'emerald', icon: 'cpu' });
    store.setBookTags(b1, [tagAi.id]);
    store.setBookTags(b2, [tagSys.id]);

    // Simulate active reading on b1
    store.toggleFavorite(b1);
    store.updateBook(b1, {
      last_opened_at: isoDaysAgo(0.2),
      last_page: 120
    });

    // 1. No AI manager / key absent -> graceful local-algorithm fallback
    const localResult = await getHomeRecommendations({ store, aiManager: null, forceRefresh: true });
    assert.equal(localResult.ok, true);
    assert.equal(localResult.engine.mode, 'local-algorithm');
    assert.equal(localResult.engine.geminiConfigured, false);
    assert.ok(localResult.recentlyRead.some((b) => b.id === b1));
    assert.ok(localResult.recommended.length >= 2);

    // 2. Mocked Gemini provider returning JSON picks
    clearRecommendationCache();
    const geminiProvider = createGeminiProvider({
      apiKey: 'mock-gemini-key',
      model: 'gemini-2.5-flash',
      fetchImpl: async () => {
        const payload = {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      picks: [
                        { id: b2, boost: 25, reason: 'Pairs systems rigor with your ML reading' },
                        { id: b3, boost: -15, reason: 'Off-topic relative to your technical focus' }
                      ]
                    })
                  }
                ]
              }
            }
          ]
        };
        return {
          ok: true,
          status: 200,
          json: async () => payload,
          text: async () => JSON.stringify(payload)
        };
      }
    });

    const mockAiManager = {
      async list() {
        return [{ id: 'gemini', kind: 'gemini', enabled: true, configured: true, model: 'gemini-2.5-flash', needsKey: true }];
      },
      async resolve(id) {
        assert.equal(id, 'gemini');
        return geminiProvider;
      }
    };

    const geminiResult = await getHomeRecommendations({ store, aiManager: mockAiManager, forceRefresh: true });
    assert.equal(geminiResult.ok, true);
    assert.equal(geminiResult.engine.mode, 'gemini');
    assert.equal(geminiResult.engine.geminiConfigured, true);
    assert.equal(geminiResult.engine.model, 'gemini-2.5-flash');
    const pickedB2 = geminiResult.recommended.find((b) => b.id === b2);
    assert.ok(pickedB2);
    assert.ok(pickedB2.reasons.includes('Pairs systems rigor with your ML reading'));

    // 3. Gemini API failure -> graceful fallback to local-algorithm
    clearRecommendationCache();
    const failingGemini = createGeminiProvider({
      apiKey: 'mock-gemini-key',
      fetchImpl: async () => {
        const payload = { error: { message: 'Service unavailable' } };
        return {
          ok: false,
          status: 503,
          json: async () => payload,
          text: async () => JSON.stringify(payload)
        };
      }
    });
    const failingAiManager = {
      async list() {
        return [{ id: 'gemini', kind: 'gemini', enabled: true, configured: true, model: 'gemini-2.5-flash', needsKey: true }];
      },
      async resolve() {
        return failingGemini;
      }
    };

    const fallbackResult = await getHomeRecommendations({ store, aiManager: failingAiManager, forceRefresh: true });
    assert.equal(fallbackResult.ok, true);
    assert.equal(fallbackResult.engine.mode, 'local-algorithm');
    assert.equal(fallbackResult.engine.geminiConfigured, true);
    assert.ok(fallbackResult.recommended.length >= 2);
  } finally {
    clearRecommendationCache();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
