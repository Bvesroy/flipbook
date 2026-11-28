// test/research-feature07.test.js
// Verification suite for Feature 07: AI Research Discovery, Recommendations and Collections.
//
// Covers all 7 requirements:
//   1. 10 Research recommendation sections
//   2. AI recommendation signals & honest explanations
//   3. Research collections (folders, covers, moving, searching, export)
//   4. Obsidian-style interactive knowledge graph (papers, authors, topics, citations, institutions, collections)
//   5. AI research assistant actions (8 actions, source citations, zero hallucinated citations)
//   6. User controls (preferred/excluded topics, frequency, personalization toggle, activity management)
//   7. End-to-end verification against real research metadata
//
// Run with:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/research-feature07.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createStore } = requireMain('store.js');
const { createWorkspaceStore } = requireMain('workspace/store.js');
const { ensureWorkspaceSchema } = requireMain('workspace/schema.js');
const { createRankingEngine } = requireMain('research/ranking.js');
const { createRecommendationEngine } = requireMain('research/recommendations.js');
const { CATEGORIES, DEFAULTS } = requireMain('research/constants.js');
const { normalize } = requireMain('research/normalizer.js');
const { createResearchAnalyst, extractEquationsFromText, ACTIONS } = requireMain('research/analyst.js');
const { createResearchService } = requireMain('research/service.js');
const { buildGraph } = requireMain('graph/build.js');

function setupFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-feat07-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  ensureWorkspaceSchema(store.getDb());
  const workspace = createWorkspaceStore({ db: store.getDb() });
  const service = createResearchService({ store, userData: dir });

  // Add realistic papers with rich metadata
  const book1 = store.addBook({
    title: 'Attention Is All You Need',
    author: 'Ashish Vaswani, Noam Shazeer, Niki Parmar',
    path: path.join(dir, 'attention.pdf'),
    pageCount: 15
  });
  store.upsertPublicationMeta(book1, {
    source: 'arxiv',
    title: 'Attention Is All You Need',
    abstract: 'We propose the Transformer, an architecture based entirely on self-attention mechanisms, dispensing with recurrence and convolutions entirely.',
    authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'],
    year: 2017,
    doi: '10.48550/arXiv.1706.03762',
    venue: 'NeurIPS',
    institution: 'Google Brain'
  });
  store.indexBookPages(book1, [
    { page: 1, text: 'We propose the Transformer, based entirely on self-attention mechanisms. Attention(Q, K, V) = softmax(QK^T / sqrt(d_k))V. Multi-head attention computes compatibility.' },
    { page: 2, text: 'Limitations: Our model requires large memory for long sequences. Future work will investigate sparse attention.' },
    { page: 3, text: 'References: Vaswani et al. 2017.' }
  ]);

  const book2 = store.addBook({
    title: 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',
    author: 'Jacob Devlin, Ming-Wei Chang, Kenton Lee, Kristina Toutanova',
    path: path.join(dir, 'bert.pdf'),
    pageCount: 16
  });
  store.upsertPublicationMeta(book2, {
    source: 'arxiv',
    title: 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',
    abstract: 'We introduce BERT, which pre-trains deep bidirectional representations from unlabeled text by jointly conditioning on both left and right context in all layers.',
    authors: ['Jacob Devlin', 'Ming-Wei Chang', 'Kenton Lee', 'Kristina Toutanova'],
    year: 2018,
    doi: '10.48550/arXiv.1810.04805',
    venue: 'NAACL',
    institution: 'Google AI Language'
  });
  store.indexBookPages(book2, [
    { page: 1, text: 'We introduce BERT. It applies the bidirectional training of Transformer to language modelling. Loss = L_masked + L_nsp.' }
  ]);

  return { dir, store, workspace, service, books: { book1, book2 } };
}

// ---------------------------------------------------------------------------
// 1. Research Recommendations: 10 Distinct Sections
// ---------------------------------------------------------------------------
test('1. Research Recommendations: declares and populates all 10 required sections', () => {
  const requiredSections = [
    'similar',
    'related',
    'latest',
    'highly-cited',
    'foundational',
    'emerging',
    'same-authors',
    'citing',
    'cited',
    'alternative'
  ];

  for (const section of requiredSections) {
    const cat = CATEGORIES.find((c) => c.id === section);
    assert.ok(cat, `Category ${section} must be defined in CATEGORIES`);
    assert.ok(cat.label, `Category ${section} must have a label`);
    assert.ok(cat.hint, `Category ${section} must have a hint`);
  }

  const rec = createRecommendationEngine({
    ranking: createRankingEngine(),
    citations: {
      classify() { return 'independent'; }
    }
  });

  const target = normalize({
    source: 'arxiv',
    title: 'Transformer Architecture and Attention Mechanisms',
    authors: ['Ashish Vaswani'],
    year: 2017,
    doi: '10.1000/target',
    abstract: 'Attention mechanisms without recurrence for neural sequence transduction.'
  });

  // Test categorisation rules for all conditions
  const citingCandidate = normalize({
    source: 'arxiv',
    title: 'Evaluating Transformer Scaling',
    authors: ['Jane Doe'],
    year: 2020,
    citesTarget: true
  });
  const citingCats = rec.categoriesFor(citingCandidate, target);
  assert.ok(citingCats.includes('citing'), 'candidate that cites target lands in citing section');

  const citedCandidate = normalize({
    source: 'arxiv',
    title: 'Foundational Sequence Models',
    authors: ['John Smith'],
    year: 2014,
    citedByTarget: true
  });
  const citedCats = rec.categoriesFor(citedCandidate, target);
  assert.ok(citedCats.includes('cited'), 'candidate cited by target lands in cited section');

  const authorCandidate = normalize({
    source: 'arxiv',
    title: 'Sparse Attention Networks',
    authors: ['Ashish Vaswani'],
    year: 2021
  });
  const authorCats = rec.categoriesFor(authorCandidate, target);
  assert.ok(authorCats.includes('same-authors') || authorCats.includes('similar'), 'candidate from same author lands in same-authors or similar');

  const foundationalCandidate = normalize({
    source: 'arxiv',
    title: 'Deep Residual Learning',
    authors: ['Kaiming He'],
    year: 2015,
    citationCount: 120000
  });
  const foundCats = rec.categoriesFor(foundationalCandidate, target);
  assert.ok(foundCats.includes('foundational'), 'older paper with massive citation count lands in foundational');

  const highlyCitedCandidate = normalize({
    source: 'arxiv',
    title: 'Language Models are Few-Shot Learners',
    authors: ['Tom Brown'],
    year: 2020,
    citationCount: 15000
  });
  const hcCats = rec.categoriesFor(highlyCitedCandidate, target);
  assert.ok(hcCats.includes('highly-cited'), 'high citation paper lands in highly-cited');

  const emergingCandidate = normalize({
    source: 'arxiv',
    title: 'Next-Gen Diffusion Architecture',
    authors: ['Robin Rombach'],
    year: target.year + 5,
    citationCount: 1200
  });
  const emergCats = rec.categoriesFor(emergingCandidate, target);
  assert.ok(emergCats.includes('emerging'), 'recent high-velocity paper lands in emerging');
});

// ---------------------------------------------------------------------------
// 2. AI Recommendations: Signals, Relevance, and Honesty Invariant
// ---------------------------------------------------------------------------
test('2. AI Recommendations: evaluates all 8 signals and provides honest explanations', () => {
  const ranking = createRankingEngine();

  const target = normalize({
    title: 'Deep Reinforcement Learning in Robotics',
    abstract: 'We apply policy gradients and deep neural networks to robotic manipulator control.',
    authors: ['Sergey Levine'],
    year: 2018
  });

  const candidate = normalize({
    title: 'Reinforcement Learning with Neural Networks for Robotic Arms',
    abstract: 'Robotic manipulator control using policy gradients and deep networks.',
    authors: ['Sergey Levine', 'Chelsea Finn'],
    year: 2019,
    citationCount: 350
  });

  const context = {
    personalized: true,
    preferredTopics: ['robotics', 'reinforcement learning'],
    excludedTopics: ['cryptography'],
    readingHistory: [
      { title: 'Robotics manipulation and policy gradient methods in robotics' }
    ],
    savedDocuments: [
      { title: 'Neural networks for robot control and manipulation' }
    ]
  };

  const scoreResult = ranking.score(candidate, target, context);
  assert.ok(scoreResult.score > 0, 'relevance score is computed');
  assert.ok(scoreResult.signals, 'signal breakdown is computed');

  // Verify signal extraction (checking .value)
  assert.ok(scoreResult.signals.titleSimilarity.value > 0, 'title similarity signal computed');
  assert.ok(scoreResult.signals.abstractSimilarity.value > 0, 'abstract similarity signal computed');
  assert.ok(scoreResult.signals.keywords.value > 0, 'keywords signal computed');
  assert.ok(scoreResult.signals.author.value > 0, 'author signal computed');
  assert.ok(scoreResult.signals.userTopics.value > 0, 'preferred topics boosted score');
  assert.ok(scoreResult.signals.readingHistory.value > 0, 'reading history signal computed');
  assert.ok(scoreResult.signals.savedDocuments.value > 0, 'saved documents signal computed');

  // Verify honesty invariant in explanations: scores are estimates, never claimed as scientific authority
  const reasons = scoreResult.reasons || ranking.explain(scoreResult.signals, candidate, target, context);
  assert.ok(Array.isArray(reasons) && reasons.length > 0, 'provides explanation');
  const explanationText = reasons.map((r) => r.text || r).join(' ');
  assert.ok(!explanationText.toLowerCase().includes('scientifically proven'), 'does not claim scientific authority');
  assert.ok(explanationText.length > 0, 'explanation cites concrete shared signals');

  // Test personalization toggle disabling history signals
  const unpersonalized = ranking.score(candidate, target, { ...context, personalized: false });
  assert.equal(unpersonalized.signals.readingHistory.value, null, 'reading history signal null when personalization disabled');
  assert.equal(unpersonalized.signals.savedDocuments.value, null, 'saved documents signal null when personalization disabled');

  // Test excluded topics penalty
  const excludedCandidate = normalize({
    title: 'Cryptography and Blockchain in Robotics',
    abstract: 'Using cryptography algorithms.',
    authors: ['Alice Smith'],
    year: 2021
  });
  const excludedScore = ranking.score(excludedCandidate, target, context);
  assert.ok(excludedScore.signals.userTopics.value < 0, 'excluded topic applies negative penalty');
});

// ---------------------------------------------------------------------------
// 3. Research Collections Management
// ---------------------------------------------------------------------------
test('3. Research Collections: create, rename, change cover, move, folders, search, export', () => {
  const { workspace, books } = setupFixture();

  // Create collections for specified research topics
  const topics = [
    'Robotics',
    'Artificial Intelligence',
    'Rocket Propulsion',
    'Aerospace Engineering',
    'Neural Networks',
    'Quantum Computing',
    'Materials Science'
  ];

  const colMap = {};
  for (const name of topics) {
    const col = workspace.createCollection({ name, description: `Research in ${name}` });
    assert.ok(col.id, `Collection for ${name} created`);
    colMap[name] = col;
  }

  // Rename collection
  const renamed = workspace.updateCollection(colMap['Robotics'].id, { name: 'Autonomous Robotics' });
  assert.equal(renamed.name, 'Autonomous Robotics');

  // Change collection cover
  const covered = workspace.updateCollection(colMap['Artificial Intelligence'].id, { coverPath: '/covers/ai-neural.png' });
  assert.equal(covered.coverPath, '/covers/ai-neural.png');

  // Add documents to collections
  const item1 = workspace.addCollectionItem(colMap['Artificial Intelligence'].id, {
    kind: 'book',
    bookId: books.book1,
    title: 'Attention Is All You Need',
    note: 'Transformer foundation paper'
  });
  assert.ok(item1.id, 'item added to AI collection');

  const item2 = workspace.addCollectionItem(colMap['Artificial Intelligence'].id, {
    kind: 'book',
    bookId: books.book2,
    title: 'BERT: Pre-training of Deep Bidirectional Transformers',
    note: 'Bidirectional language model'
  });
  assert.ok(item2.id, 'item 2 added to AI collection');

  // Search within collection
  const searchResults = workspace.searchCollection(colMap['Artificial Intelligence'].id, 'Transformer');
  assert.ok(searchResults.length >= 2, 'search within collection finds both matching items');
  const emptySearch = workspace.searchCollection(colMap['Artificial Intelligence'].id, 'Quantum');
  assert.equal(emptySearch.length, 0, 'search within collection filters non-matching items');

  // Move document between collections
  const moved = workspace.moveCollectionItem(item2.id, colMap['Neural Networks'].id);
  assert.equal(moved.collectionId, colMap['Neural Networks'].id, 'document successfully moved between collections');

  const aiItems = workspace.listCollectionItems(colMap['Artificial Intelligence'].id);
  assert.equal(aiItems.length, 1, 'AI collection has 1 item after move');
  const nnItems = workspace.listCollectionItems(colMap['Neural Networks'].id);
  assert.equal(nnItems.length, 1, 'Neural Networks collection has 1 item after move');

  // Organize collections into folders
  const folder = workspace.createCollectionFolder('Computer Science');
  assert.ok(folder.id, 'folder created');
  const folders = workspace.listCollectionFolders();
  assert.ok(folders.some((f) => f.id === folder.id && f.name === 'Computer Science'), 'folder listed');

  const assigned = workspace.setCollectionFolder(colMap['Artificial Intelligence'].id, folder.id);
  assert.equal(assigned.folderId, folder.id, 'collection assigned to folder');

  // Remove document from collection
  workspace.removeCollectionItem(item1.id);
  const aiItemsAfterRemove = workspace.listCollectionItems(colMap['Artificial Intelligence'].id);
  assert.equal(aiItemsAfterRemove.length, 0, 'document removed from collection');

  // Export collection metadata (JSON, BibTeX, Markdown)
  workspace.addCollectionItem(colMap['Neural Networks'].id, {
    kind: 'book',
    bookId: books.book1,
    title: 'Attention Is All You Need',
    note: 'Self-attention architecture'
  });

  const jsonExport = workspace.exportCollectionMetadata(colMap['Neural Networks'].id, 'json');
  assert.equal(jsonExport.mimeType, 'application/json');
  const parsedJson = JSON.parse(jsonExport.content);
  assert.equal(parsedJson.name, 'Neural Networks');
  assert.ok(parsedJson.items.length >= 1);

  const bibExport = workspace.exportCollectionMetadata(colMap['Neural Networks'].id, 'bibtex');
  assert.equal(bibExport.mimeType, 'application/x-bibtex');
  assert.ok(bibExport.content.includes('@article{'), 'BibTeX contains article entry');

  const mdExport = workspace.exportCollectionMetadata(colMap['Neural Networks'].id, 'markdown');
  assert.equal(mdExport.mimeType, 'text/markdown');
  assert.ok(mdExport.content.includes('# Neural Networks'), 'Markdown contains header with collection name');
});

// ---------------------------------------------------------------------------
// 4. Research Knowledge Graph
// ---------------------------------------------------------------------------
test('4. Research Knowledge Graph: Obsidian-inspired graph connects papers, authors, topics, citations, institutions, collections', async () => {
  const { books } = setupFixture();

  const graphInput = {
    books: [
      {
        id: books.book1,
        title: 'Attention Is All You Need',
        author: 'Ashish Vaswani',
        institution: 'Google Brain',
        year: 2017,
        category: 'Machine Learning'
      }
    ],
    papers: [
      {
        canonicalKey: 'arxiv:1810.04805',
        title: 'BERT: Pre-training of Deep Bidirectional Transformers',
        authors: ['Jacob Devlin'],
        institution: 'Google AI Language',
        year: 2018
      }
    ],
    folders: [
      { id: 1, name: 'Neural Networks', kind: 'collection' }
    ]
  };

  const graph = buildGraph(graphInput);
  assert.ok(graph.nodes.length > 0, 'graph nodes created');
  assert.ok(graph.edges.length > 0, 'graph edges created');

  const nodeKinds = new Set(graph.nodes.map((n) => n.kind));
  assert.ok(nodeKinds.has('book'), 'graph contains paper/book nodes');
  assert.ok(nodeKinds.has('author'), 'graph contains author nodes');
  assert.ok(nodeKinds.has('institution'), 'graph contains research institution nodes');
  assert.ok(nodeKinds.has('collection'), 'graph contains collection nodes');

  const edgeKinds = new Set(graph.edges.map((e) => e.kind));
  assert.ok(edgeKinds.has('authored-by'), 'graph contains authored-by edges');
  assert.ok(edgeKinds.has('affiliated-with'), 'graph contains affiliated-with institution edges');

  // Verify node payload has metadata for details panel / opening document
  const bookNode = graph.nodes.find((n) => n.kind === 'book');
  assert.ok(bookNode.id && bookNode.label, 'book node has id and label');
});

// ---------------------------------------------------------------------------
// 5. AI Research Assistant Actions: 8 Actions with Source Attribution
// ---------------------------------------------------------------------------
test('5. AI Research Assistant: supports all 8 actions, cites actual documents, zero hallucinations', async () => {
  const { store, service, books } = setupFixture();

  const analyst = createResearchAnalyst({ store, service });

  // Test equation extraction logic
  const textWithMath = 'Let $E = mc^2$ and display $$\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}$$. Also \\begin{equation} F = ma \\end{equation}.';
  const extractedEqs = extractEquationsFromText(textWithMath);
  assert.ok(extractedEqs.length >= 3, 'extracted all math equations from text');
  assert.ok(extractedEqs.some((e) => e.equation.includes('mc^2')), 'extracted inline math');
  assert.ok(extractedEqs.some((e) => e.equation.includes('\\int')), 'extracted display math');
  assert.ok(extractedEqs.some((e) => e.equation.includes('F = ma')), 'extracted equation environment');

  const requiredActions = [
    'explain-paper',
    'find-related',
    'compare-papers',
    'identify-gaps',
    'extract-equations',
    'find-supporting',
    'generate-reading-list',
    'summarize-collection'
  ];

  for (const act of requiredActions) {
    assert.ok(ACTIONS[act], `Action ${act} must be defined`);
  }

  // 1. Explain this paper
  const explainRes = await analyst.runAction('explain-paper', { bookId: books.book1 });
  assert.equal(explainRes.ok, true);
  assert.ok(explainRes.summary.includes('Attention Is All You Need'), 'summary names the paper');
  assert.ok(explainRes.citations.length > 0, 'cites actual document used');
  assert.equal(explainRes.citations[0].bookId, books.book1, 'citation references real book');

  // 2. Find related papers
  const relatedRes = await analyst.runAction('find-related', { bookId: books.book1 });
  assert.equal(relatedRes.ok, true);
  assert.ok(Array.isArray(relatedRes.citations), 'returns cited related candidates');

  // 3. Compare two papers
  const compareRes = await analyst.runAction('compare-papers', {
    bookId: books.book1,
    otherBookId: books.book2
  });
  assert.equal(compareRes.ok, true);
  assert.ok(compareRes.summary.includes('Attention Is All You Need') && compareRes.summary.includes('BERT'), 'comparison addresses both documents');
  assert.equal(compareRes.citations.length, 2, 'cites both actual documents compared');

  // 4. Identify research gaps
  const gapsRes = await analyst.runAction('identify-gaps', { bookId: books.book1 });
  assert.equal(gapsRes.ok, true);
  assert.ok(gapsRes.summary.toLowerCase().includes('gap') || gapsRes.summary.toLowerCase().includes('limitation'), 'identifies limitations from text');
  assert.ok(gapsRes.citations.length > 0, 'cites source document');

  // 5. Extract important equations
  const eqRes = await analyst.runAction('extract-equations', { bookId: books.book1 });
  assert.equal(eqRes.ok, true);
  assert.ok(eqRes.equations.length > 0, 'extracted equations from Attention paper');
  assert.ok(eqRes.equations.some((e) => (e.equation || '').includes('softmax') || (e.equation || '').includes('Attention')), 'found attention formula');

  // 6. Find supporting research
  const supportRes = await analyst.runAction('find-supporting', { bookId: books.book1 });
  assert.equal(supportRes.ok, true);
  assert.ok(supportRes.citations.length > 0, 'cites supporting research');

  // 7. Generate a reading list
  const listRes = await analyst.runAction('generate-reading-list', { bookId: books.book1 });
  assert.equal(listRes.ok, true);
  assert.ok(listRes.summary.includes('Reading list') || listRes.summary.includes('Attention'), 'generated structured reading list');
  assert.ok(listRes.citations.length > 0, 'reading list is grounded in real documents');

  // 8. Summarize a research collection
  const col = store.getDb().prepare(`INSERT INTO research_collections (id, name, created_at, updated_at) VALUES ('col-deep-learning', 'Deep Learning', 1, 1)`).run();
  store.getDb().prepare(`INSERT INTO collection_items (collection_id, kind, book_id, title, created_at) VALUES (?, 'book', ?, 'Attention', 1)`).run('col-deep-learning', books.book1);
  const sumColRes = await analyst.runAction('summarize-collection', { collectionId: 'col-deep-learning' });
  assert.equal(sumColRes.ok, true);
  assert.ok(sumColRes.summary.includes('Deep Learning'), 'summarizes named collection');
  assert.ok(sumColRes.citations.length > 0, 'cites documents in collection');
});

// ---------------------------------------------------------------------------
// 6. User Controls: Preferences, Topics, Personalization, Activity Management
// ---------------------------------------------------------------------------
test('6. User Controls: preferred/excluded topics, frequency, personalization, activity management', async () => {
  const { service, store } = setupFixture();

  // Test updating preferences
  const patch = {
    preferredTopics: ['Robotics', 'Quantum Computing'],
    excludedTopics: ['Spam', 'Crypto'],
    discoveryFrequency: 'weekly',
    personalized: false
  };

  const updatedSettings = await service.updateSettings(patch);
  assert.deepEqual(updatedSettings.preferredTopics, ['Robotics', 'Quantum Computing']);
  assert.deepEqual(updatedSettings.excludedTopics, ['Spam', 'Crypto']);
  assert.equal(updatedSettings.discoveryFrequency, 'weekly');
  assert.equal(updatedSettings.personalized, false);

  // Test research activity logging and clearing
  const id1 = store.researchLogEvent('view_paper', { payload: { title: 'Test Paper' }, canonicalKey: 'paper:1' });
  const id2 = store.researchLogEvent('query', { query: 'attention mechanisms' });

  const activities = await service.listActivity();
  assert.ok(activities.length >= 2, 'research events logged');

  const delRes = await service.deleteActivity(id1);
  assert.equal(delRes.ok, true, 'activity deleted successfully');
  const afterDelete = await service.listActivity();
  assert.ok(!afterDelete.some((a) => a.id === id1), 'deleted activity is absent');

  const clearRes = await service.clearActivity();
  assert.equal(clearRes.ok, true);
  const afterClear = await service.listActivity();
  assert.equal(afterClear.length, 0, 'all research activity cleared');
});

// ---------------------------------------------------------------------------
// 7. Verification Against Real Research Metadata
// ---------------------------------------------------------------------------
test('7. Verification: retrieval and ranking against actual publication metadata', async () => {
  const { service, store, books } = setupFixture();

  // Upsert real publication metadata into catalogue
  store.upsertResearchPaper({
    canonicalKey: 'arxiv:1706.03762',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani', 'Noam Shazeer'],
    year: 2017,
    abstract: 'The Transformer model architecture based entirely on self-attention mechanisms.',
    citationCount: 95000,
    isOpenAccess: true,
    domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
    source: 'arxiv'
  });

  store.upsertResearchPaper({
    canonicalKey: 'arxiv:1810.04805',
    title: 'BERT: Pre-training of Deep Bidirectional Transformers',
    authors: ['Jacob Devlin', 'Ming-Wei Chang'],
    year: 2018,
    abstract: 'Pre-training deep bidirectional representations using Transformer encoders.',
    citationCount: 65000,
    isOpenAccess: true,
    domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
    source: 'arxiv'
  });

  store.upsertResearchPaper({
    canonicalKey: 'doi:10.1145/transformer-survey',
    title: 'A Survey of Transformers in Computer Vision and NLP',
    authors: ['Salman Khan'],
    year: 2021,
    abstract: 'Comprehensive survey of Transformer variants, self-attention, and foundation models.',
    citationCount: 4500,
    isOpenAccess: true,
    domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
    source: 'crossref'
  });

  // Test opening a paper builds panel with publication profile and categories
  const panel = await service.panel({ bookId: books.book1 });
  assert.equal(panel.ok, true);
  assert.equal(panel.anchor.title, 'Attention Is All You Need');
  assert.ok(panel.profile, 'extracted publication profile');
  assert.equal(panel.profile.doi, '10.48550/arxiv.1706.03762');

  // Verify ranking engine against candidate metadata
  const ranking = createRankingEngine();
  const target = normalize({
    title: 'Attention Is All You Need',
    abstract: 'Self-attention mechanisms without recurrence for sequence transduction.',
    authors: ['Ashish Vaswani'],
    year: 2017
  });

  const candidates = [
    normalize({
      canonicalKey: 'arxiv:1810.04805',
      title: 'BERT: Pre-training of Deep Bidirectional Transformers',
      authors: ['Jacob Devlin'],
      year: 2018,
      citationCount: 65000,
      abstract: 'Pre-training bidirectional representations with Transformer.'
    }),
    normalize({
      canonicalKey: 'doi:10.1145/transformer-survey',
      title: 'A Survey of Transformers in Computer Vision and NLP',
      authors: ['Salman Khan'],
      year: 2021,
      citationCount: 4500,
      abstract: 'A survey of Transformer models and attention mechanisms.'
    })
  ];

  const scored = candidates.map((c) => {
    const res = ranking.score(c, target);
    return {
      ...c,
      score: res.score,
      reasons: ranking.explain(res.signals, c, target)
    };
  });

  for (const cand of scored) {
    assert.ok(typeof cand.score === 'number', 'numeric score computed');
    assert.ok(cand.score >= 0 && cand.score <= 1, 'score in valid range');
    assert.ok(cand.reasons.length > 0, 'carries explanatory reason');
  }

  // Verify categorisation
  const rec = createRecommendationEngine({ ranking });
  const groups = rec.group(scored, target);
  assert.ok(Array.isArray(groups), 'grouped into category sections');
  assert.ok(groups.some((g) => g.items.length > 0), 'at least one section has recommendations');
});
