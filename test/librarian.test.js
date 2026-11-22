// test/librarian.test.js
// The research librarian, tested without a network and without a model.
//
// What is being protected here is not "the classifier returns a string". It is
// the contract the whole feature rests on:
//
//   - a proposal is persisted with confidence, evidence, model and timestamp;
//   - nothing is applied to the library until a person accepts it;
//   - a provider failure degrades to local analysis instead of losing the pass;
//   - a quote the document does not contain is never treated as evidence;
//   - the original file is byte-identical after a pass.
//
// Run with: npm run test:librarian
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createStore } = requireMain('store.js');
const { ensureSchema } = requireMain('librarian/schema.js');
const { createRepository } = requireMain('librarian/repository.js');
const { normalizeSettings } = requireMain('librarian/settings.js');
const { createGateway } = requireMain('librarian/gateway.js');
const { normalizeClassification, normalizeMetadata, normalizeRelationships } = requireMain('librarian/validate.js');
const { estimateTokens, recordUsage, usageSummary, checkBudget } = requireMain('librarian/usage.js');
const { findDuplicates } = requireMain('librarian/dedupe.js');
const { computeInterests, engagementFor } = requireMain('librarian/agents/interest.js');
const { createLibrarianService } = requireMain('librarian/service.js');
const { registerLibrarianIpc } = requireMain('librarian/ipc.js');
const { DOC_STATUS, ERROR, LibrarianError } = requireMain('librarian/contracts.js');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-librarian-'));

async function makePdf(dir, name, title, lines) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([480, 640]);
  page.drawText(title, { x: 40, y: 580, size: 14 });
  let y = 550;
  for (const line of lines) {
    page.drawText(line, { x: 40, y, size: 10, maxWidth: 400 });
    y -= 16;
  }
  const file = path.join(dir, `${name}.pdf`);
  fs.writeFileSync(file, await doc.save());
  return file;
}

function harness() {
  const dir = tmpDir();
  const store = createStore(':memory:');
  const db = store.getDb();
  ensureSchema(db);
  const repo = createRepository(db);
  return { dir, store, db, repo };
}

/** A deterministic fake gateway: no network, no model, but the same shape. */
function fakeGateway({ fail = false, vectors = true } = {}) {
  return {
    calls: [],
    async chat(request) {
      this.calls.push({ task: request.task, tier: request.tier });
      if (fail) throw new LibrarianError('no provider', { code: ERROR.NO_PROVIDER });
      const task = request.task;
      let json;
      if (task === 'classification') {
        json = {
          docType: 'paper',
          language: 'en',
          summary: 'The paper studies Kalman filtering and state estimation for autonomous drones using sensor fusion.',
          primarySubject: 'Control Systems',
          primarySubjectConfidence: 0.9,
          secondarySubjects: [{ label: 'Robotics', confidence: 0.7 }],
          methodology: 'Simulation',
          keywords: ['Kalman filter', 'state estimation', 'sensor fusion'],
          concepts: [
            { term: 'Kalman filter', confidence: 0.92, evidenceQuote: 'Kalman filter', page: 1 },
            { term: 'state estimation', confidence: 0.8, evidenceQuote: 'state estimation', page: 1 }
          ],
          tags: [{ name: 'Control Systems', confidence: 0.9 }, { name: 'Robotics', confidence: 0.7 }],
          confidence: 0.88,
          reasoning: 'The excerpts define a Kalman filter and evaluate it on a drone platform.'
        };
      } else if (task === 'metadata') {
        json = {
          title: 'Kalman Filtering for Autonomous Drones',
          authors: ['Ada Lovelace'],
          year: 2021,
          venue: 'Journal of Control',
          doi: '10.1234/abcd.2021.001',
          arxivId: null,
          volume: null,
          pages: null,
          publisher: null,
          abstract: 'We study Kalman filtering and state estimation for autonomous drones.',
          evidence: [{ field: 'title', quote: 'Kalman Filtering for Autonomous Drones', page: 1 }],
          missing: ['volume'],
          confidence: 0.86,
          reasoning: 'Title and author are visible on the first page.'
        };
      } else if (task === 'quality') {
        json = { verdict: 'consistent', adjustedConfidence: 0.86, issues: [], explanation: 'The subject is supported by the document text.' };
      } else if (task === 'relationships') {
        json = { relationships: [], reasoning: 'No candidate had enough evidence.' };
      } else if (task === 'recommendations') {
        json = { recommendations: [] };
      } else if (task === 'interests') {
        json = { primary: [], emerging: [], declining: [], observation: null };
      } else {
        json = {};
      }
      return {
        ok: true,
        cached: false,
        text: JSON.stringify(json),
        json,
        providerId: 'fake',
        model: 'fake-model',
        local: true,
        usage: { promptTokens: 100, completionTokens: 100, totalTokens: 200 },
        costUsd: 0,
        latencyMs: 1
      };
    },
    async embed({ texts }) {
      if (fail) throw new LibrarianError('no provider', { code: ERROR.NO_PROVIDER });
      if (!vectors) throw new LibrarianError('no embedder', { code: ERROR.NO_PROVIDER });
      return {
        ok: true,
        vectors: texts.map((text) => {
          const vector = new Array(8).fill(0);
          for (let i = 0; i < text.length; i += 1) vector[i % 8] += text.charCodeAt(i) % 17;
          const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
          return vector.map((value) => value / norm);
        }),
        model: 'fake-embed',
        providerId: 'fake',
        local: true,
        usage: { promptTokens: estimateTokens(texts.join(' ')) },
        costUsd: 0,
        latencyMs: 1
      };
    }
  };
}

// ---------------------------------------------------------------- schema ----

test('schema is idempotent and cascades with the book row', () => {
  const { store, db, repo } = harness();
  ensureSchema(db);
  ensureSchema(db);
  const bookId = store.addBook({ title: 'A Book', path: '/tmp/a.pdf' });
  repo.ensureDocument(bookId);
  repo.updateDocument(bookId, { status: DOC_STATUS.ready, primarySubject: 'Control Systems', confidence: 0.8 });
  assert.equal(repo.documentRow(bookId).primarySubject, 'Control Systems');

  store.removeBook(bookId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM librarian_documents WHERE book_id = ?').get(bookId).n, 0);
});

// ------------------------------------------------------------- settings ----

test('settings clamp hostile or stale values to safe ranges', () => {
  const settings = normalizeSettings({
    maxConcurrent: 999,
    reviewThreshold: -4,
    dailyCostBudgetUsd: 'not a number',
    useRemoteProviders: 'yes',
    timeoutMs: 10,
    enabledAgents: { quality: false },
    pricing: { 'model-x': { input: -1, output: 2 }, 'model-y': { input: 1, output: 2 } }
  });
  assert.equal(settings.maxConcurrent, 8);
  assert.equal(settings.reviewThreshold, 0.05);
  assert.equal(settings.dailyCostBudgetUsd, 2);
  assert.equal(settings.useRemoteProviders, false);
  assert.equal(settings.timeoutMs, 3000);
  assert.equal(settings.enabledAgents.quality, false);
  assert.deepEqual(Object.keys(settings.pricing), ['model-y']);
});

// ------------------------------------------------------------ validators ----

test('IPC hands the payload to the service instead of swallowing it', async () => {
  // `guard` already removes the Electron event object. A handler that also
  // declares it shifts every argument by one and silently saves defaults.
  const store = createStore(':memory:');
  const service = createLibrarianService({
    store,
    userData: tmpDir(),
    autoStart: false,
    gateway: fakeGateway()
  });
  const handlers = new Map();
  registerLibrarianIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    service
  });
  const reply = await handlers.get('librarian:settings:update')({}, { reviewThreshold: 0.61 });
  assert.equal(reply.ok, true);
  assert.equal(reply.data.reviewThreshold, 0.61);
  assert.equal(service.getSettings().reviewThreshold, 0.61);
});

test('a quote that is not in the document is not evidence', () => {
  const doc = { segments: [{ page: 3, text: 'We evaluate a Kalman filter on a quadrotor platform using GPS and IMU fusion.' }] };
  const verified = normalizeClassification({
    primarySubject: 'Control Systems',
    primarySubjectConfidence: 0.9,
    confidence: 0.9,
    concepts: [
      { term: 'Kalman filter', confidence: 0.9, evidenceQuote: 'Kalman filter', page: 3 },
      { term: 'Deep reinforcement learning', confidence: 0.9, evidenceQuote: 'deep reinforcement learning', page: 3 }
    ]
  }, doc);
  assert.equal(verified.concepts.length, 2);
  assert.equal(verified.concepts[0].evidenceVerified, true);
  assert.equal(verified.concepts[1].evidenceVerified, false);
  assert.ok(verified.concepts[1].confidence < 0.9, 'an unverified concept is discounted');
  assert.ok(verified.confidence < 0.9, 'document confidence falls with evidence coverage');
});

test('metadata refuses an invalid DOI and proposes only real changes', () => {
  const doc = { segments: [{ page: 1, text: 'Title: A Study of Things. Published 2020.' }] };
  const result = normalizeMetadata({
    title: 'A Study of Things',
    authors: ['Ada Lovelace'],
    year: 2020,
    doi: 'not-a-doi',
    evidence: [{ field: 'title', quote: 'A Study of Things', page: 1 }],
    confidence: 0.9
  }, doc, { title: 'A Study of Things', authors: ['Ada Lovelace'], year: 2020, doi: null });
  assert.equal(result.proposed.doi, null);
  assert.deepEqual(result.changedFields, []);
  assert.ok(result.confidence < 0.9, 'evidence coverage caps extraction confidence');
});

test('relationship normalisation drops unknown candidates and kinds', () => {
  const doc = { segments: [{ page: 1, text: 'Both papers use a Kalman filter for state estimation.' }] };
  const edges = normalizeRelationships({
    relationships: [
      { candidate: 'book:2', kind: 'shared-concept', confidence: 0.7, explanation: 'Shared concept', evidenceQuote: 'Kalman filter', page: 1 },
      { candidate: 'book:999', kind: 'shared-concept', confidence: 0.9 },
      { candidate: 'book:2', kind: 'made-up-kind', confidence: 0.9 }
    ]
  }, ['book:2'], { doc });
  assert.equal(edges.length, 1);
  assert.equal(edges[0].candidate, 'book:2');
  assert.equal(edges[0].evidenceVerified, true);
});

// ----------------------------------------------------------------- usage ----

test('usage ledger records cost, tokens and today’s budget', () => {
  const { db } = harness();
  recordUsage(db, { task: 'classification', provider: 'local', model: 'm', promptTokens: 10, completionTokens: 5, costUsd: 0, latencyMs: 20 });
  recordUsage(db, { task: 'classification', provider: 'remote', model: 'x', promptTokens: 100, completionTokens: 50, costUsd: 0.002, latencyMs: 200 });
  const summary = usageSummary(db, { days: 1 });
  assert.equal(summary.calls, 2);
  assert.equal(summary.totalTokens, 165);
  assert.ok(summary.costUsd > 0);
  const settings = normalizeSettings({ dailyTokenBudget: 100, dailyCostBudgetUsd: 10 });
  const budget = checkBudget(db, settings);
  assert.equal(budget.allowed, false);
  assert.equal(budget.reason, 'token-budget');
});

// --------------------------------------------------------------- gateway ----

function gatewayHarness(providers, aiOverrides = {}) {
  const { db } = harness();
  const settings = normalizeSettings({ retries: 0, useRemoteProviders: true, requireConsent: false, dailyTokenBudget: 0, dailyCostBudgetUsd: 0, ...(aiOverrides.settings || {}) });
  const ai = {
    activeProviderId: aiOverrides.activeProviderId || Object.keys(providers)[0],
    consent: aiOverrides.consent || {},
    providers: Object.fromEntries(Object.entries(providers).map(([id, provider]) => [id, {
      kind: provider.kind || 'openai',
      label: id,
      baseUrl: provider.baseUrl || 'http://127.0.0.1:1234',
      model: 'fake',
      embedModel: 'fake-embed',
      enabled: true,
      needsKey: false
    }]))
  };
  const manager = {
    async resolve(id) {
      const provider = providers[id];
      if (!provider) throw Object.assign(new Error('unknown provider'), { code: 'not_configured' });
      return provider;
    }
  };
  const gateway = createGateway({
    db,
    providerManager: manager,
    getSettings: () => settings,
    getAiSettings: () => ai
  });
  return { gateway, db, settings, ai };
}

test('gateway falls back to the next provider on a retryable failure', async () => {
  const attempts = [];
  const { gateway } = gatewayHarness({
    a: { async chat() { attempts.push('a'); throw Object.assign(new Error('busy'), { code: 'provider_http', retryable: true }); } },
    b: { async chat() { attempts.push('b'); return { text: '{"ok":true}', usage: { prompt_tokens: 5, completion_tokens: 2 }, model: 'fake-model' }; } }
  }, { activeProviderId: 'a' });
  const result = await gateway.chat({ task: 'classification', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(result.ok, true);
  assert.deepEqual(attempts, ['a', 'b']);
  assert.equal(result.json.ok, true);
  assert.equal(result.usage.totalTokens, 7);
});

test('gateway obeys the remote-consent gate', async () => {
  let called = false;
  const { gateway } = gatewayHarness({
    remote: { kind: 'openai', baseUrl: 'https://api.example.com/v1', async chat() { called = true; return { text: '{}' }; } },
    local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', async chat() { return { text: '{"ok":1}' }; } }
  }, { activeProviderId: 'remote', settings: { useRemoteProviders: false, requireConsent: true } });
  const result = await gateway.chat({ task: 'metadata', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(called, false, 'a remote endpoint without consent is never called');
  assert.equal(result.providerId, 'local');
});

test('gateway times out one provider and falls through to another', async () => {
  const { gateway } = gatewayHarness({
    slow: { async chat({ signal }) { return new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { code: 'provider_timeout' }))); }); } },
    fast: { async chat() { return { text: '{"ok":2}' }; } }
  }, { activeProviderId: 'slow' });
  const started = Date.now();
  const result = await gateway.chat({ task: 'quality', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 60 });
  assert.equal(result.providerId, 'fast');
  assert.ok(Date.now() - started < 2000);
});

test('gateway refuses to exceed the daily token budget before calling out', async () => {
  const { db, gateway } = gatewayHarness({ a: { async chat() { throw new Error('should not be called'); } } });
  recordUsage(db, { task: 'classification', provider: 'a', model: 'fake', totalTokens: 5000, costUsd: 0 });
  const settings = normalizeSettings({ dailyTokenBudget: 100, retries: 0, requireConsent: false });
  const gatewayWithBudget = createGateway({
    db,
    providerManager: { resolve: async () => ({ async chat() { throw new Error('should not be called'); } }) },
    getSettings: () => settings,
    getAiSettings: () => ({ activeProviderId: 'a', consent: {}, providers: { a: { kind: 'ollama', label: 'a', baseUrl: 'http://127.0.0.1:1', model: 'm', enabled: true } } })
  });
  await assert.rejects(
    () => gatewayWithBudget.chat({ task: 'classification', messages: [{ role: 'user', content: 'hello' }] }),
    (err) => err.code === ERROR.BUDGET
  );
});

// -------------------------------------------------------------- pipeline ----

test('a pass persists proposals, never touches the PDF, and waits for review', async () => {
  const { dir, store, db, repo } = harness();
  const file = await makePdf(dir, 'control', 'Kalman Filtering for Autonomous Drones', [
    'Abstract',
    'We study Kalman filter and state estimation for autonomous drones.',
    'Sensor fusion combines GPS and inertial measurement data.',
    'Ada Lovelace'
  ]);
  const before = fs.readFileSync(file);
  const bookId = store.addBook({ title: 'control', path: file, pageCount: 1 });
  const service = createLibrarianService({
    store,
    userData: dir,
    autoStart: false,
    gateway: fakeGateway()
  });
  const report = await service.analyze(bookId);
  assert.ok([DOC_STATUS.ready, DOC_STATUS.needsReview].includes(report.status));
  assert.equal(fs.readFileSync(file).equals(before), true, 'the PDF is byte-identical after a pass');

  const document = repo.documentRow(bookId);
  assert.equal(document.primarySubject, 'Control Systems');
  assert.ok(document.confidence > 0.5);
  assert.equal(document.provider, 'fake');
  assert.equal(document.model, 'fake-model');
  assert.ok(document.processedAt);

  const decisions = repo.listDecisions({ bookId, status: 'pending' });
  const kinds = new Set(decisions.map((decision) => decision.kind));
  for (const kind of ['classification', 'tag', 'concept', 'category', 'metadata']) {
    assert.ok(kinds.has(kind), `a ${kind} proposal is persisted`);
  }
  const classification = decisions.find((decision) => decision.kind === 'classification');
  assert.ok(classification.confidence > 0 && classification.explanation);
  assert.ok(classification.evidence.length > 0, 'verified quotes are stored as evidence');
  assert.ok(classification.provider === 'fake' && classification.promptVersion);

  // Nothing was applied.
  assert.deepEqual(store.listBookTags(bookId), []);
  assert.equal(store.getBook(bookId).title, 'control');
  service.stop();
});

test('accepting a tag or metadata proposal is what writes it', async () => {
  const { dir, store, repo } = harness();
  const file = await makePdf(dir, 'accept', 'Kalman Filtering for Autonomous Drones', [
    'Abstract',
    'We study Kalman filter and state estimation for autonomous drones.',
    'Ada Lovelace'
  ]);
  const bookId = store.addBook({ title: 'accept', path: file });
  const service = createLibrarianService({ store, userData: dir, autoStart: false, gateway: fakeGateway() });
  await service.analyze(bookId);

  const decisions = repo.listDecisions({ bookId, status: 'pending' });
  const tagDecision = decisions.find((decision) => decision.kind === 'tag');
  const metadataDecision = decisions.find((decision) => decision.kind === 'metadata');
  assert.ok(tagDecision && metadataDecision);

  const acceptedTag = service.resolveDecision({ id: tagDecision.id, action: 'accept' });
  assert.ok(acceptedTag.applied.includes('Control Systems'));
  assert.ok(store.listBookTags(bookId).includes('Control Systems'));

  const acceptedMetadata = service.resolveDecision({ id: metadataDecision.id, action: 'accept' });
  assert.ok(acceptedMetadata.applied.includes('title'));
  assert.equal(store.getBook(bookId).title, 'Kalman Filtering for Autonomous Drones');
  assert.equal(store.getBook(bookId).author, 'Ada Lovelace');

  // A reviewed proposal cannot be reviewed twice.
  assert.throws(
    () => service.resolveDecision({ id: tagDecision.id, action: 'reject' }),
    (err) => err.code === ERROR.INVALID
  );
  service.stop();
});

test('editing a classification replaces the record and clears review state', async () => {
  const { dir, store, repo } = harness();
  const file = await makePdf(dir, 'edit', 'Kalman Filtering for Autonomous Drones', ['Abstract', 'Kalman filter and state estimation for drones.']);
  const bookId = store.addBook({ title: 'edit', path: file });
  const service = createLibrarianService({ store, userData: dir, autoStart: false, gateway: fakeGateway() });
  await service.analyze(bookId);
  const classification = repo.listDecisions({ bookId, status: 'pending' }).find((decision) => decision.kind === 'classification');
  const result = service.resolveDecision({
    id: classification.id,
    action: 'edit',
    patch: { primarySubject: 'Robotics', summary: 'Corrected by the reader.' }
  });
  assert.equal(result.decision.status, 'edited');
  assert.equal(result.decision.confidence, 1);
  const document = repo.documentRow(bookId);
  assert.equal(document.primarySubject, 'Robotics');
  assert.equal(document.summary, 'Corrected by the reader.');
  service.stop();
});

test('a provider failure degrades to local analysis, not to a lost pass', async () => {
  const { dir, store, repo } = harness();
  const file = await makePdf(dir, 'offline', 'Linear Algebra and Geometry', ['Matrices, vector spaces, eigenvalues and topology.']);
  const bookId = store.addBook({ title: 'offline', path: file });
  const service = createLibrarianService({ store, userData: dir, autoStart: false, gateway: fakeGateway({ fail: true }) });
  const report = await service.analyze(bookId);
  assert.ok([DOC_STATUS.ready, DOC_STATUS.needsReview].includes(report.status));
  const document = repo.documentRow(bookId);
  assert.equal(document.provider, 'local');
  assert.equal(document.model, 'heuristic');
  assert.ok(document.primarySubject, 'local terminology analysis still produces a subject');
  assert.ok(document.confidence <= 0.62, 'heuristic confidence stays below the high band');
  service.stop();
});

test('an unreadable local file is skipped with a reason, not retried forever', async () => {
  const { store, repo } = harness();
  const bookId = store.addBook({ title: 'missing', path: path.join(os.tmpdir(), 'does-not-exist-999.pdf') });
  const service = createLibrarianService({ store, userData: tmpDir(), autoStart: false, gateway: fakeGateway() });
  const report = await service.analyze(bookId);
  assert.equal(report.status, DOC_STATUS.skipped);
  assert.match(report.message, /missing|no text|read/i);
  assert.equal(repo.documentRow(bookId).status, DOC_STATUS.skipped);
  service.stop();
});

test('the graph bridge speaks the installed graph API, not a private one', async () => {
  const runtime = requireMain('graph/runtime.js');
  const calls = [];
  runtime.setGraphService({
    suggest: (payload) => { calls.push(['suggest', payload]); return { ok: true, id: 'k1' }; },
    link: (payload) => { calls.push(['link', payload]); return { ok: true, id: 'k1' }; }
  });
  try {
    const { createGraphBridge } = requireMain('librarian/graph-bridge.js');
    const bridge = createGraphBridge();
    const edge = {
      fromKey: 'book:1', toKey: 'concept:kalman-filter', kind: 'shared-concept',
      confidence: 0.62, explanation: 'Both discuss the filter.', model: 'rules',
      evidence: [{ quote: 'Kalman filter' }]
    };
    const suggested = await bridge.suggest([edge]);
    assert.equal(suggested.suggested, 1);
    const linked = await bridge.link(edge);
    assert.equal(linked.ok, true);
    assert.deepEqual(calls.map((call) => call[0]), ['suggest', 'link']);
    assert.equal(calls[0][1].from, 'book:1');
    assert.equal(calls[0][1].to, 'concept:kalman-filter');
    assert.equal(calls[0][1].evidence.includes('Kalman filter'), true);
  } finally {
    runtime.resetGraphService();
  }
});

test('custom edges and category merges are user actions with a record', async () => {
  const { dir, store, db, repo } = harness();
  const a = store.addBook({ title: 'A', path: path.join(dir, 'a.pdf') });
  const b = store.addBook({ title: 'B', path: path.join(dir, 'b.pdf') });
  const service = createLibrarianService({ store, userData: dir, autoStart: false, gateway: fakeGateway() });
  const created = await service.createEdge({ fromBookId: a, toBookId: b, kind: 'shared-concept', note: 'Both discuss filtering.' });
  assert.equal(created.edge.status, 'accepted');
  assert.equal(created.edge.source, 'user');
  assert.equal(repo.listEdges({ fromKey: `book:${a}` }).length, 1);

  const from = store.addCategory({ name: 'Control', isUserCreated: 0, source: 'ai' });
  const to = store.addCategory({ name: 'Control Systems', isUserCreated: 0, source: 'ai' });
  store.addBookToCategory(a, from.id);
  const merged = service.mergeCategories({ fromId: from.id, toId: to.id });
  assert.equal(merged.merged.to.id, to.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_categories WHERE book_id = ? AND category_id = ?').get(a, to.id).n, 1);
  assert.equal(store.getCategory(from.id), undefined);
  service.stop();
});

// --------------------------------------------------------------- dedupe ----

test('duplicate proposals require an identifier or corroborated title', () => {
  const target = { bookId: 1, title: 'Deep Learning', authors: ['Ada Lovelace'], year: 2020, doi: '10.1000/xyz', metadata: {} };
  const sameDoi = { bookId: 2, title: 'Deep Learning (preprint)', authors: [], year: 2019, doi: 'https://doi.org/10.1000/XYZ', metadata: {} };
  const sameTitleNoAuthor = { bookId: 3, title: 'Deep Learning', authors: ['Grace Hopper'], year: 2020, metadata: {} };
  const different = { bookId: 4, title: 'Deep Learning', authors: ['Someone Else'], year: 1998, metadata: {} };
  const results = findDuplicates(target, [sameDoi, sameTitleNoAuthor, different], { threshold: 0.99 });
  assert.equal(results[0].candidate, 'book:2');
  assert.equal(results[0].sameWork, true);
  assert.equal(results[0].confidence, 1);
  assert.ok(!results.some((entry) => entry.candidate === 'book:4' && entry.sameWork));
});

// -------------------------------------------------------------- interests ----

test('interests weight sustained engagement and report trend honestly', () => {
  const { store, db, repo } = harness();
  const a = store.addBook({ title: 'Drones', path: '/tmp/a.pdf', pageCount: 10 });
  const b = store.addBook({ title: 'Biology', path: '/tmp/b.pdf', pageCount: 10 });
  repo.ensureDocument(a);
  repo.ensureDocument(b);
  repo.updateDocument(a, { status: 'ready', primarySubject: 'Control Systems', confidence: 0.9 });
  repo.updateDocument(b, { status: 'ready', primarySubject: 'Biology', confidence: 0.9 });
  const now = Date.now();
  const recent = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  const earlier = new Date(now - 100 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)').run(a, 5, recent, recent);
  db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)').run(a, 7, recent, recent);
  db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)').run(b, 3, earlier, earlier);

  const documents = repo.allDocuments();
  const interests = computeInterests({ db, documents, now, windowDays: 120 });
  const control = interests.find((entry) => entry.label === 'Control Systems');
  const biology = interests.find((entry) => entry.label === 'Biology');
  assert.ok(control, 'an actively read subject is an interest');
  assert.ok(['emerging', 'rising'].includes(control.trend));
  assert.ok(biology, 'a previously read subject remains listed');
  assert.equal(biology.trend, 'declining');
  assert.ok(control.weight >= biology.weight);
});
