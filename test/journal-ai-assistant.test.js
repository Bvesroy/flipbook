'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createJournalStore } = require('../main/journal/store');
const { createJournalAiAssistant, TRANSFORM_ACTIONS } = require('../main/journal/ai-assistant');

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ai-assist-'));
  return { dir, store: createJournalStore({ dir }) };
}

function seedJournals(store) {
  const j1 = store.create({
    title: 'Neural Networks Research',
    pageCount: 3,
    pages: [
      {
        text: [
          { style: 'heading', text: 'Backpropagation Fundamentals' },
          { style: 'body', text: 'Gradient Descent is defined as an iterative optimization algorithm for finding a local minimum of a differentiable function. Backpropagation computes gradients efficiently using the chain rule. #ml #optimization' },
          { style: 'body', text: '- [ ] Implement gradient clipping in training loop\nHow does learning rate scheduling affect convergence?' }
        ]
      },
      {
        text: [
          { style: 'heading', text: 'Attention Mechanisms' },
          { style: 'body', text: 'Self-attention relates different positions of a single sequence in order to compute a representation of the sequence. [[Transformers]] rely on multi-head attention instead of recurrence.' },
          { style: 'body', text: 'TODO: Compare scaled dot-product attention with additive attention.' }
        ]
      },
      {
        text: [
          { style: 'heading', text: 'Training Stability' },
          { style: 'body', text: 'Layer normalization stabilizes hidden state dynamics across deep transformer layers. Warmup steps prevent early divergence.' }
        ]
      }
    ]
  });

  const j2 = store.create({
    title: 'Optimization Notes',
    pageCount: 2,
    pages: [
      {
        text: [
          { style: 'heading', text: 'Gradient Descent Copy' },
          { style: 'body', text: 'Gradient Descent is defined as an iterative optimization algorithm for finding a local minimum of a differentiable function. Backpropagation computes gradients efficiently using the chain rule.' }
        ]
      },
      {
        text: [
          { style: 'heading', text: 'Sourdough Baking' },
          { style: 'body', text: 'Fermentation requires wild yeast, flour, water, and patience at room temperature.' }
        ]
      }
    ]
  });

  return { j1, j2 };
}

test('ai-assistant: transform supports all 8 actions non-destructively in offline fallback', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1 } = seedJournals(store);
    const before = fs.readFileSync(path.join(dir, `${j1.id}.json`), 'utf8');
    const assistant = createJournalAiAssistant({ store, aiService: null });

    for (const action of TRANSFORM_ACTIONS) {
      const res = await assistant.transform({
        journalId: j1.id,
        page: 1,
        text: 'this is   a rough rough note about [[Transformers]] and attention',
        action,
        instruction: action === 'convert' ? 'bullet list' : ''
      });
      assert.equal(res.ok, true);
      assert.equal(res.action, action);
      assert.equal(res.isFallback, true);
      assert.equal(res.model, 'offline-deterministic');
      assert.ok(typeof res.resultText === 'string' && res.resultText.length > 0);
      assert.ok(Array.isArray(res.blocks) && res.blocks.length > 0);
      assert.equal(res.sources.length, 1);
      assert.equal(res.sources[0].journalId, j1.id);
      assert.equal(res.sources[0].page, 1);
      assert.ok(res.createdAt);
    }

    const after = fs.readFileSync(path.join(dir, `${j1.id}.json`), 'utf8');
    assert.equal(after, before, 'transform must never modify the journal file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-assistant: summarizeChapter summarizes page range with page source links', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1 } = seedJournals(store);
    const assistant = createJournalAiAssistant({ store });

    const res = await assistant.summarizeChapter({
      journalId: j1.id,
      startPage: 1,
      endPage: 2
    });
    assert.equal(res.ok, true);
    assert.equal(res.startPage, 1);
    assert.equal(res.endPage, 2);
    assert.ok(res.summary.length > 10);
    assert.ok(res.keyTakeaways.length >= 2);
    assert.ok(res.concepts.length > 0);
    assert.equal(res.sources.length, 2);
    assert.deepEqual(res.sources.map((s) => s.page), [1, 2]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-assistant: extract returns concepts, definitions, questions, actionItems, and tags', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1 } = seedJournals(store);
    const assistant = createJournalAiAssistant({ store });

    const res = await assistant.extract({ journalId: j1.id, page: 1 });
    assert.equal(res.ok, true);
    assert.ok(res.concepts.length > 0);
    assert.ok(res.definitions.some((d) => d.term.includes('Gradient Descent')));
    assert.ok(res.questions.some((q) => q.text.includes('learning rate')));
    assert.ok(res.actionItems.some((a) => a.text.includes('gradient clipping')));
    assert.ok(res.tags.includes('ml'));
    assert.ok(res.tags.includes('optimization'));
    assert.equal(res.sources[0].page, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-assistant: ask grounds answers with exact citations and never fabricates', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1 } = seedJournals(store);
    const assistant = createJournalAiAssistant({ store });

    const pageRes = await assistant.ask({
      journalId: j1.id,
      page: 2,
      scope: 'page',
      question: 'How does self-attention work in Transformers?'
    });
    assert.equal(pageRes.ok, true);
    assert.equal(pageRes.citations.length, 1);
    assert.equal(pageRes.citations[0].journalId, j1.id);
    assert.equal(pageRes.citations[0].page, 2);

    const allRes = await assistant.ask({
      journalId: j1.id,
      scope: 'all',
      question: 'How does sourdough fermentation work?'
    });
    assert.equal(allRes.ok, true);
    assert.ok(allRes.citations.length >= 1);
    assert.equal(allRes.citations[0].title, 'Optimization Notes');
    assert.equal(allRes.citations[0].page, 2);

    const emptyRes = await assistant.ask({
      journalId: j1.id,
      scope: 'notebook',
      question: 'What is the capital of Atlantis in 3025?'
    });
    assert.equal(emptyRes.ok, true);
    assert.deepEqual(emptyRes.citations, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-assistant: semanticSearch, autoTag, detectDuplicates, and generateMindMap', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1, j2 } = seedJournals(store);
    const assistant = createJournalAiAssistant({ store });

    // semanticSearch (keyword fallback)
    const searchRes = await assistant.semanticSearch({ query: 'multi-head attention transformers', limit: 5 });
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.mode, 'keyword');
    assert.ok(searchRes.results.length >= 1);
    assert.equal(searchRes.results[0].journalId, j1.id);
    assert.equal(searchRes.results[0].page, 2);

    // autoTag apply=false vs apply=true
    const tagPreview = await assistant.autoTag({ journalId: j1.id, page: 1, apply: false });
    assert.equal(tagPreview.ok, true);
    assert.equal(tagPreview.applied, false);
    assert.ok(tagPreview.tags.length > 0);
    assert.ok(tagPreview.categories.length > 0);

    const tagApplied = await assistant.autoTag({ journalId: j1.id, page: 1, apply: true });
    assert.equal(tagApplied.applied, true);
    const updatedJ1 = store.get(j1.id);
    assert.ok(Array.isArray(updatedJ1.pages[0].tags) && updatedJ1.pages[0].tags.includes('ml'));

    // detectDuplicates
    const dupRes = await assistant.detectDuplicates({ threshold: 0.45 });
    assert.equal(dupRes.ok, true);
    assert.ok(dupRes.pairs.length >= 1);
    const topPair = dupRes.pairs[0];
    const pairJournals = [topPair.a.journalId, topPair.b.journalId].sort();
    assert.deepEqual(pairJournals, [j1.id, j2.id].sort());
    assert.ok(topPair.similarity >= 0.45);

    // generateMindMap
    const mapRes = await assistant.generateMindMap({ journalId: j1.id });
    assert.equal(mapRes.ok, true);
    assert.equal(mapRes.root.id, 'root');
    assert.ok(mapRes.nodes.length > 1);
    assert.ok(mapRes.edges.length >= 1);
    const nodeIds = new Set(mapRes.nodes.map((n) => n.id));
    for (const edge of mapRes.edges) {
      assert.ok(nodeIds.has(edge.source));
      assert.ok(nodeIds.has(edge.target));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-assistant: reuses configured LLM provider & embedder when available, and respects consent', async () => {
  const { dir, store } = makeTempStore();
  try {
    const { j1 } = seedJournals(store);

    const mockProviders = {
      needsConsent: async () => false,
      resolve: async () => ({
        id: 'mock',
        model: 'mock-gpt',
        chat: async ({ messages }) => {
          const userMsg = messages[messages.length - 1].content;
          if (userMsg.includes('Sources:')) {
            return { text: 'Transformers use multi-head attention [S1].', model: 'mock-gpt' };
          }
          return { text: 'Rewritten cleanly by mock-gpt.', model: 'mock-gpt' };
        }
      }),
      embedder: async () => ({
        id: 'mock-emb',
        model: 'mock-embed-v1',
        provider: {
          embed: async ({ texts }) => ({
            vectors: texts.map((t) => (t.toLowerCase().includes('attention') ? [1, 0] : [0, 1]))
          })
        }
      })
    };

    const assistant = createJournalAiAssistant({ store, providers: mockProviders });

    const tr = await assistant.transform({ journalId: j1.id, page: 1, text: 'hello', action: 'rewrite' });
    assert.equal(tr.isFallback, false);
    assert.equal(tr.model, 'mock-gpt');
    assert.equal(tr.resultText, 'Rewritten cleanly by mock-gpt.');

    const sr = await assistant.semanticSearch({ query: 'attention' });
    assert.equal(sr.mode, 'hybrid');
    assert.ok(sr.results.length > 0);

    const askRes = await assistant.ask({ journalId: j1.id, scope: 'notebook', question: 'What do Transformers use?' });
    assert.equal(askRes.isFallback, false);
    assert.equal(askRes.model, 'mock-gpt');
    assert.equal(askRes.citations.length, 1);

    // Consent required -> falls back safely without calling provider
    let called = false;
    const gatedAssistant = createJournalAiAssistant({
      store,
      providers: {
        needsConsent: async () => true,
        resolve: async () => ({
          chat: async () => {
            called = true;
            return { text: 'should not be called' };
          }
        })
      }
    });
    const gatedRes = await gatedAssistant.transform({ journalId: j1.id, page: 1, text: 'raw text', action: 'rewrite' });
    assert.equal(called, false);
    assert.equal(gatedRes.isFallback, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
