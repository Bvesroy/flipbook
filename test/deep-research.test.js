// test/deep-research.test.js
// The deep-research orchestration engine, tested without a network and without
// a model: the scheduler, the shared workspace, the tool boundary, the model
// contract, verification, scoring, the session store and the full workflow.
//
// What these tests protect:
//   * concurrency is real — the ceiling is observed, not assumed;
//   * an agent cannot overwrite another agent's finding, and every value keeps
//     the agent that produced it;
//   * a paper reaches the collection only after verification, and an
//     unverifiable record is rejected with a reason instead of silently dropped;
//   * a cancelled or interrupted run keeps its partial results;
//   * the web tool refuses any host that is not an allowlisted academic host.
//
// Run with: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createScheduler, backoffDelay } = requireMain('research/agents/scheduler.js');
const { createResearchMemory } = requireMain('research/agents/memory.js');
const { createResearchTools, hostAllowed, parseAllowedUrl, extractPageMetadata, parseRobots, robotsAllowsPath } = requireMain('research/agents/tools.js');
const { createModelRouter, extractJsonObject, validate } = requireMain('research/agents/llm.js');
const { createVerifier, createScorer, titleSimilarity } = requireMain('research/agents/verify.js');
const { createOrchestrator } = requireMain('research/agents/orchestrator.js');
const { createSessionStore } = requireMain('research/agents/session-store.js');
const { resolveLimits, resolveBudgets, queryKey, FAILURE, CEILINGS } = requireMain('research/agents/contracts.js');

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-agents-'));
}

function makePaper(index, over = {}) {
  return {
    title: over.title || `Sparse mixture routing for efficient translation ${index}`,
    authors: over.authors || ['Ada Lovelace', 'Alan Turing'],
    year: over.year || 2018 + (index % 5),
    doi: over.doi === undefined ? `10.1000/paper.${index}` : over.doi,
    abstract: over.abstract || 'Sparse mixture-of-experts routing reduces inference cost in neural machine translation.',
    venue: over.venue || 'Journal of Testing',
    sources: over.sources || ['openalex'],
    citationCount: over.citationCount,
    landingUrl: over.landingUrl || null,
    ...over
  };
}

/** A registry stub: deterministic, tagged, and network-free. */
function fakeRegistry(options = {}) {
  const calls = [];
  const delay = Number(options.delay) || 0;
  const record = (index, source) => ({ ...makePaper(index), source });
  return {
    calls,
    async run(capability, ctx, params = {}, runOptions = {}) {
      calls.push({ capability, params, only: runOptions.only || null });
      if (delay) await tick(delay);
      if (capability === 'search') {
        const index = calls.length;
        const records = [0, 1, 2, 3].map((offset) => record(offset, 'openalex'));
        // One record that no identifier can resolve and only one source ever
        // reports, so the verifier has something real to reject.
        records.push({ ...makePaper(90 + index, { doi: null, arxivId: null }), source: 'openalex' });
        return {
          records,
          requested: 2,
          results: [
            { source: 'openalex', label: 'OpenAlex', ok: true, count: records.length },
            { source: 'arxiv', label: 'arXiv', ok: true, count: 0 }
          ],
          failed: []
        };
      }
      if (capability === 'citations' || capability === 'references') {
        return {
          records: [record(40, 'semanticscholar'), record(41, 'semanticscholar')],
          results: [{ source: 'semanticscholar', ok: true, count: 2 }],
          failed: []
        };
      }
      if (capability === 'byIdentifier') {
        const doi = String(params.doi || '');
        const match = /^10\.1000\/paper\.(\d+)$/.exec(doi);
        if (!match) return { records: [], results: [], failed: [] };
        const index = Number(match[1]);
        return { records: [record(index, 'crossref')], results: [{ source: 'crossref', ok: true, count: 1 }], failed: [] };
      }
      return { records: [], results: [], failed: [] };
    }
  };
}

function fakeResearch(overrides = {}) {
  return {
    async profileFor() {
      return {
        ok: true,
        title: 'Sparse Mixture Routing for Efficient Neural Machine Translation',
        abstract: 'We propose sparse mixture-of-experts routing to reduce inference cost in neural machine translation. Limitations: evaluation is limited to English-German and the routing is not learned end to end.',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        year: 2019,
        doi: '10.1000/anchor',
        keywords: ['mixture of experts', 'neural machine translation', 'routing', 'efficiency'],
        limitations: ['Evaluation is limited to English-German.', 'Routing is not learned end to end.'],
        futureDirections: ['Extend routing to multilingual translation.', 'Learn the routing jointly.'],
        algorithms: ['mixture-of-experts', 'transformer'],
        datasets: ['WMT14'],
        terminology: ['sparse routing', 'expert capacity'],
        methodology: { id: 'experimental', label: 'Empirical evaluation' },
        domains: ['cs.CL'],
        domain: 'cs.CL',
        venue: null,
        anchorKey: 'doi:10.1000/anchor',
        missing: []
      };
    },
    async status() {
      return { ok: true, settings: {} };
    },
    _internals: { registry: fakeRegistry() },
    ...overrides
  };
}

function memoryStore() {
  const sessions = new Map();
  return {
    sessions,
    save(session) { sessions.set(session.id, session); return session; },
    get(id) { return sessions.get(String(id)) || null; },
    list() { return [...sessions.values()]; },
    remove(id) { return sessions.delete(String(id)); },
    latestForBook: () => null,
    filePath: () => '/dev/null',
    error: () => null
  };
}

function noProvider() {
  return {
    resolve: async () => {
      const err = new Error('Flipbook AI is not available in this session.');
      err.code = 'no-provider';
      throw err;
    }
  };
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 20 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the research session');
    await tick(intervalMs);
  }
}

function paperAt(index, source = 'crossref') {
  return {
    ...makePaper(index),
    title: `Sparse mixture routing for efficient translation ${index}`,
    authors: ['Ada Lovelace'],
    year: 2018 + (index % 5),
    doi: `10.1000/paper.${index}`,
    source
  };
}

// --------------------------------------------------------------- contracts --

test('contracts: limits are clamped, never taken past the ceiling', () => {
  const limits = resolveLimits({ concurrency: 99, maxPapers: 100000, maxRounds: 50, timeBudgetMs: 1 });
  assert.equal(limits.concurrency, CEILINGS.concurrency);
  assert.equal(limits.maxPapers, CEILINGS.papers);
  assert.equal(limits.maxRounds, CEILINGS.rounds);
  assert.ok(limits.timeBudgetMs >= 20000);

  const budgets = resolveBudgets({ ms: 10, llmCalls: 999, tokens: 10 ** 9, queries: 999 });
  assert.ok(budgets.ms >= 5000);
  assert.equal(budgets.llmCalls, CEILINGS.llmCallsPerAgent);
  assert.equal(budgets.queries, CEILINGS.queriesPerAgent);
});

test('contracts: two spellings of the same query collapse to one key', () => {
  assert.equal(queryKey('Neural Machine  Translation?'), queryKey('translation neural machine'));
  assert.notEqual(queryKey('embedding'), queryKey('embeddings'));
});

test('contracts: backoff grows with attempts and stays capped', () => {
  const small = backoffDelay(100, 1);
  assert.ok(small >= 0 && small <= 100);
  assert.ok(backoffDelay(100, 4) <= 800);
  assert.ok(backoffDelay(100, 40) <= 30000);
});

// --------------------------------------------------------------- scheduler --

test('scheduler: the concurrency ceiling is real, and priority decides the order', async () => {
  const started = [];
  let active = 0;
  let peak = 0;
  const scheduler = createScheduler({ concurrency: 2 });
  const order = [];
  for (let i = 0; i < 6; i += 1) {
    scheduler.enqueue({
      id: `t${i}`,
      priority: i === 4 ? 10 : 0,
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(i);
        await tick(15);
        active -= 1;
        return i;
      }
    });
  }
  scheduler.start();
  await scheduler.idle();
  assert.ok(peak <= 2, `peak concurrency was ${peak}`);
  assert.ok(peak >= 2, 'the scheduler should run two tasks at once');
  assert.equal(order[0], 4, 'the high-priority task runs first');
  assert.equal(scheduler.stats().done, 6);
});

test('scheduler: a retryable failure is retried with backoff and can succeed', async () => {
  const scheduler = createScheduler({ concurrency: 1 });
  let attempts = 0;
  const events = [];
  scheduler.onEvent = null;
  scheduler.enqueue({
    id: 'retry',
    retries: 2,
    backoffMs: 10,
    run: async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('flaky');
        err.code = FAILURE.NETWORK;
        err.retryable = true;
        throw err;
      }
      return 'ok';
    }
  });
  scheduler.start();
  await scheduler.idle();
  assert.equal(attempts, 3);
  assert.equal(scheduler.task('retry').result, 'ok');
  assert.equal(scheduler.task('retry').state, 'done');
});

test('scheduler: a timeout aborts the task and a terminal failure is not retried', async () => {
  const scheduler = createScheduler({ concurrency: 2 });
  let aborted = false;
  scheduler.enqueue({
    id: 'slow',
    timeoutMs: 30,
    retries: 0,
    run: (signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
    })
  });
  let attempts = 0;
  scheduler.enqueue({
    id: 'auth',
    retries: 3,
    run: async () => {
      attempts += 1;
      const err = new Error('bad key');
      err.code = 'auth';
      err.retryable = false;
      throw err;
    }
  });
  scheduler.start();
  await scheduler.idle();
  assert.equal(aborted, true);
  assert.equal(scheduler.task('slow').error, FAILURE.TIMEOUT);
  assert.equal(attempts, 1, 'a non-retryable failure is attempted once');
});

test('scheduler: pause stops new work, resume finishes it, cancel settles every task', async () => {
  const scheduler = createScheduler({ concurrency: 1 });
  const done = [];
  for (let i = 0; i < 3; i += 1) {
    scheduler.enqueue({ id: `p${i}`, run: async () => { done.push(i); await tick(5); } });
  }
  scheduler.start();
  scheduler.pause();
  await tick(30);
  assert.ok(done.length < 3, 'paused scheduler should not have finished everything');
  scheduler.resume();
  await scheduler.idle();
  assert.equal(done.length, 3);

  const second = createScheduler({ concurrency: 2 });
  second.enqueue({ id: 'a', run: () => new Promise(() => {}) });
  second.enqueue({ id: 'b', run: () => new Promise(() => {}) });
  second.start();
  await tick(5);
  second.cancelAll('test cancel');
  assert.equal(second.stats().cancelled, 2);
});

// ------------------------------------------------------------------ memory --

test('memory: a second submission merges into empty fields and never overwrites', () => {
  const memory = createResearchMemory({ limits: { maxPapers: 50 } });
  const first = memory.submitPaper('agent-a', {
    title: 'A paper about routing', doi: '10.1/x', year: 2020, sources: ['openalex']
  }, { source: 'openalex' });
  assert.equal(first.status, 'added');

  const second = memory.submitPaper('agent-b', {
    title: 'A DIFFERENT title', doi: '10.1/x', year: 2020, abstract: 'An abstract from a second index.', sources: ['crossref']
  }, { source: 'crossref' });
  assert.equal(second.status, 'conflict');

  const entry = memory.get(first.key);
  assert.equal(entry.paper.title, 'A paper about routing', 'the first non-empty value is kept');
  assert.equal(entry.paper.abstract, 'An abstract from a second index.', 'a blank field is filled');
  assert.equal(entry.fieldSources.title.agentId, 'agent-a');
  assert.equal(entry.conflicts.length, 1);
  assert.equal(entry.conflicts[0].agentId, 'agent-b');
  assert.equal(entry.conflicts[0].seen, 'A DIFFERENT title');
  assert.equal(entry.submissions.length, 2);
});

test('memory: one DOI and its arXiv preprint are one work, and a query is claimed once', () => {
  const memory = createResearchMemory({ limits: { maxPapers: 50 } });
  memory.submitPaper('a', { title: 'Same work', doi: '10.1/z', sources: ['crossref'] }, { source: 'crossref' });
  const merged = memory.submitPaper('b', { title: 'Same work', doi: '10.1/z', arxivId: '2101.00001', sources: ['arxiv'] }, { source: 'arxiv' });
  assert.equal(merged.status, 'merged');
  assert.equal(memory.counts().discovered, 1);

  const claim = memory.claimQuery('a', 'Sparse routing for translation');
  assert.equal(claim.claimed, true);
  const duplicate = memory.claimQuery('b', 'sparse routing for translation');
  assert.equal(duplicate.claimed, false);
  assert.equal(duplicate.entry.agentId, 'a');
});

test('memory: gaps are de-duplicated, and the ledger keeps every author', () => {
  const memory = createResearchMemory({ limits: { maxPapers: 50 } });
  assert.ok(memory.submitGap('a', { text: 'Evaluation is limited to English-German.' }));
  assert.equal(memory.submitGap('b', { text: 'evaluation is limited to english-german' }), null);
  assert.equal(memory.gaps().length, 1);
  assert.equal(memory.gaps()[0].agentId, 'a');
  assert.ok(memory.events().some((event) => event.type === 'gap' && event.agentId === 'a'));
});

// ------------------------------------------------------------------- tools --

test('tools: the same search is asked once, and every record keeps its source', async () => {
  const registry = fakeRegistry();
  const research = { status: async () => ({ ok: true, settings: {} }), _internals: { registry } };
  const memory = createResearchMemory({ limits: { maxPapers: 80 } });
  const tools = createResearchTools({ research, memory, secretsProvider: async () => ({}) });

  const first = await tools.search({ query: 'sparse mixture routing' });
  const second = await tools.search({ query: 'Routing mixture sparse' });
  assert.equal(registry.calls.filter((call) => call.capability === 'search').length, 1);
  assert.equal(first.papers.length, second.papers.length);
  assert.ok(first.papers.every((paper) => paper.sources.length > 0));
  assert.equal(tools.stats().memoHits, 1);
  // The shared workspace knows the query produced results, so another agent can
  // reuse it instead of asking the same question again.
  assert.ok(memory.queries().every((entry) => entry.results > 0));
});

test('tools: the web tool refuses anything that is not an allowlisted academic host', () => {
  assert.equal(hostAllowed('arxiv.org'), true);
  assert.equal(hostAllowed('www.csail.mit.edu'), true);
  assert.equal(hostAllowed('127.0.0.1'), false);
  assert.equal(hostAllowed('localhost'), false);
  assert.equal(hostAllowed('example.com'), false);
  assert.equal(parseAllowedUrl('http://arxiv.org/abs/1'), null, 'http is refused by default');
  assert.ok(parseAllowedUrl('https://arxiv.org/abs/1'));
  assert.equal(parseAllowedUrl('https://user:pass@arxiv.org/abs/1'), null);
  assert.equal(parseAllowedUrl('https://127.0.0.1/abs/1'), null);
  assert.equal(parseAllowedUrl('https://example.com/paper'), null);
});

test('tools: robots.txt is parsed, and the longest matching rule decides', () => {
  const wildcard = parseRobots([
    '# a comment',
    'User-agent: *',
    'Disallow: /abs/',
    'Allow: /abs/open',
    'Disallow: /*/private$'
  ].join('\n'));
  assert.equal(wildcard.length, 1);
  assert.deepEqual(wildcard[0].agents, ['*']);
  assert.equal(robotsAllowsPath(wildcard, '/abs/1234'), false);
  assert.equal(robotsAllowsPath(wildcard, '/abs/open/42'), true, 'the longer Allow wins');
  assert.equal(robotsAllowsPath(wildcard, '/x/private'), false, 'the $ anchor is honoured');
  assert.equal(robotsAllowsPath(wildcard, '/x/private/1'), true, 'the $ anchor stops at the path end');
  assert.equal(robotsAllowsPath(wildcard, '/pdf/1'), true, 'no rule means allowed');

  // Consecutive user-agent lines share a group, and a group naming our agent
  // replaces the wildcard group rather than adding to it.
  const specific = parseRobots([
    'User-agent: *',
    'Disallow: /abs/',
    'User-agent: FlipBook',
    'Disallow: /everything'
  ].join('\n'));
  assert.equal(specific.length, 2);
  assert.deepEqual(specific[1].agents, ['flipbook']);
  assert.equal(robotsAllowsPath(specific, '/abs/1234'), true, 'our own group replaces the wildcard group');
  assert.equal(robotsAllowsPath(specific, '/everything/1'), false);

  assert.equal(robotsAllowsPath([{ agents: ['*'], rules: [{ allow: true, path: '/a' }, { allow: false, path: '/a' }] }], '/a'), true, 'an Allow wins a tie');
  assert.equal(robotsAllowsPath([{ agents: ['*'], rules: [] }], '/anything'), true);
  assert.equal(robotsAllowsPath([], '/anything'), true);
});

test('tools: a robots.txt Disallow stops the page request, and the file is read once per host', async () => {
  const calls = [];
  const http = {
    async getText(url) {
      calls.push(url);
      if (url.endsWith('/robots.txt')) {
        return { ok: true, status: 200, headers: { 'content-type': 'text/plain' }, text: 'User-agent: *\nDisallow: /abs/\nAllow: /abs/open\n' };
      }
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'text/html' },
        text: '<html><head><meta name="citation_title" content="A Readable Title"></head></html>'
      };
    }
  };
  const research = { status: async () => ({ ok: true, settings: {} }), _internals: { registry: fakeRegistry() } };
  const tools = createResearchTools({ research, http, secretsProvider: async () => ({}) });

  const blocked = await tools.webMetadata({ url: 'https://arxiv.org/abs/1234' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'robots');
  assert.ok(!calls.some((url) => url.includes('/abs/1234')), 'the page is never fetched');
  assert.equal(tools.stats().robotsBlocked, 1);

  const allowed = await tools.webMetadata({ url: 'https://arxiv.org/abs/open/42' });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.title, 'A Readable Title');
  assert.equal(calls.filter((url) => url.endsWith('/robots.txt')).length, 1, 'one robots.txt read per origin');
});

test('tools: citation metadata is read from highwire tags, not guessed', () => {
  const html = `
      <meta name="citation_title" content="A Verified Title">
      <meta name="citation_doi" content="10.1000/verified">
      <meta name="citation_publication_date" content="2021/05/01">
      <meta name="citation_author" content="Grace Hopper">
      <meta name="citation_author" content="Alan Turing">
      <meta name="citation_journal_title" content="Journal of Verification">
    </head><body><script>ignore()</script><p>Body text</p></body></html>`;
  const meta = extractPageMetadata(html, 'https://example.edu/paper');
  assert.equal(meta.title, 'A Verified Title');
  assert.equal(meta.doi, '10.1000/verified');
  assert.equal(meta.year, 2021);
  assert.deepEqual(meta.authors, ['Grace Hopper', 'Alan Turing']);
  assert.equal(meta.venue, 'Journal of Verification');
  assert.ok(!meta.text.includes('ignore()'), 'scripts are stripped');
});

// --------------------------------------------------------------------- llm --

test('llm: JSON is recovered from fences and prose, and schema violations are reported', () => {
  const fenced = 'Here you go:\n```json\n{"queries": ["a b", "c d"]}\n```\nDone.';
  assert.deepEqual(extractJsonObject(fenced), { queries: ['a b', 'c d'] });
  assert.deepEqual(extractJsonObject('prefix {"a": {"b": 1}} suffix'), { a: { b: 1 } });
  assert.equal(extractJsonObject('no json here'), null);

  const schema = {
    type: 'object',
    required: ['queries'],
    properties: {
      queries: { type: 'array', items: { type: 'string', maxLength: 20 }, maxItems: 3 },
      confidence: { type: 'number' }
    }
  };
  const ok = validate({ queries: ['one', 'two', 'three', 'four'], extra: 'dropped' }, schema);
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.value.queries.length, 3);
  assert.equal('extra' in ok.value, false);

  const bad = validate({ queries: 'not an array' }, schema);
  assert.ok(bad.errors.length > 0);
});

test('llm: a model router refuses to call anything when no provider exists', async () => {
  const router = createModelRouter({ providers: noProvider() });
  const status = await router.status();
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'no-provider');
  const result = await router.complete({
    system: 'x',
    user: 'y',
    schema: { type: 'object', properties: {} }
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, FAILURE.NO_PROVIDER);
});

test('llm: a schema mismatch is retried once, and the repaired answer is returned', async () => {
  const answers = [
    'not json at all',
    '{"queries": ["sparse mixtures", "moe routing"]}'
  ];
  let calls = 0;
  const router = createModelRouter({
    providers: {
      resolve: async () => ({
        id: 'fake',
        model: 'fake-1',
        chat: async () => ({ text: answers[Math.min(calls++, answers.length - 1)], model: 'fake-1' })
      })
    }
  });
  const result = await router.complete({
    system: 'x',
    user: 'y',
    schema: {
      type: 'object',
      required: ['queries'],
      properties: { queries: { type: 'array', items: { type: 'string' } } }
    }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.queries, ['sparse mixtures', 'moe routing']);
  assert.equal(result.repaired, true);
  assert.equal(calls, 2);
});

test('llm: the session budget is checked before a call is made', async () => {
  let calls = 0;
  const router = createModelRouter({
    providers: { resolve: async () => ({ id: 'f', model: 'f', chat: async () => { calls += 1; return { text: '{}' }; } }) },
    budget: { tokens: 0, calls: 0 }
  });
  const result = await router.complete({ system: 'x', user: 'y', schema: { type: 'object', properties: {} } });
  assert.equal(result.ok, false);
  assert.equal(result.reason, FAILURE.BUDGET);
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------- verifier --

test('verifier: an identifier that resolves to a different work is a metadata conflict', async () => {
  const memory = createResearchMemory({ limits: { maxPapers: 20 } });
  const tools = { byIdentifier: async () => ({ paper: { title: 'A completely unrelated study of seaweed', year: 2021 } }) };
  const verifier = createVerifier({ tools, memory });
  const { key } = memory.submitPaper('a', { title: 'Sparse routing for translation', doi: '10.1/x', year: 2020 }, { source: 'crossref' });
  const verdict = await verifier.verify(key, {
    byIdentifier: async () => tools.byIdentifier()
  });
  assert.equal(verdict.status, 'unverified');
  assert.ok(verdict.reasons.includes('metadata-conflict'));
  assert.equal(memory.get(key).verification.status, 'unverified');
});

test('verifier: resolved identifier verifies; two agreeing sources corroborate; one source does not', async () => {
  const memory = createResearchMemory({ limits: { maxPapers: 20 } });
  const verifier = createVerifier({ tools: {}, memory });

  const verified = memory.submitPaper('a', paperAt(3));
  const resolved = await verifier.verify(verified.key, {
    byIdentifier: async () => ({ paper: { title: 'Sparse mixture routing for efficient translation 3', year: 2021 } })
  });
  assert.equal(resolved.status, 'verified');
  assert.equal(resolved.confidence, 1);

  const corroborated = memory.submitPaper('a', { ...makePaper(7), doi: null, arxivId: null });
  memory.submitPaper('b', { ...makePaper(7), doi: null, arxivId: null }, { source: 'doaj' });
  const second = await verifier.verify(corroborated.key, {
    byIdentifier: async () => ({ paper: null })
  });
  assert.equal(second.status, 'corroborated');

  const single = memory.submitPaper('a', { ...makePaper(8), doi: null, arxivId: null });
  const third = await verifier.verify(single.key, { byIdentifier: async () => ({ paper: null }) });
  assert.equal(third.status, 'unverified');
  assert.ok(third.reasons.includes('single-source'));
});

test('verifier: duplicate records under different keys collapse to the one with an identifier', () => {
  const memory = createResearchMemory({ limits: { maxPapers: 40 } });
  const withDoi = memory.submitPaper('a', { title: 'One work', doi: '10.1/d1', sources: ['crossref'] }, { source: 'crossref' });
  // A title-only record with a different key: canonicalKeyFor keys by title when
  // there is no identifier, so this is a genuine second row.
  const withoutDoi = memory.submitPaper('b', { title: 'One work', authors: ['Ada Lovelace'], year: 2021, sources: ['web'] }, { source: 'web' });
  const verifier = createVerifier({ tools: {}, memory });
  const duplicates = verifier.dedupe(memory.list());
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].survivor, withDoi.key);
  assert.equal(memory.get(withoutDoi.key).duplicateOf, withDoi.key);
});

test('scorer: reasons name evidence, and a missing signal is absent rather than zero', () => {
  const embedder = requireMain('research/embed.js').createEmbedder();
  const scorer = createScorer({ embedder });
  const profile = {
    title: 'Sparse Mixture Routing for Efficient Neural Machine Translation',
    abstract: 'Sparse mixture-of-experts routing reduces inference cost in neural machine translation.',
    authors: ['Ada Lovelace'],
    year: 2019,
    keywords: ['mixture of experts', 'routing', 'translation']
  };
  const entry = {
    key: 'doi:10.1/a',
    paper: {
      title: 'Sparse mixture-of-experts routing for machine translation',
      abstract: 'We study routing in mixture-of-experts translation models.',
      authors: ['Ada Lovelace'],
      year: 2021,
      keywords: ['mixture of experts'],
      sources: ['openalex']
    },
    submissions: [{ agentId: 'a', source: 'openalex' }],
    verification: { status: 'verified', confidence: 1 }
  };
  const scored = scorer.score(entry, {
    profile,
    anchorEmbedding: scorer.anchorEmbedding(profile),
    anchorTokens: new Set('sparse mixture routing translation machine'.split(' '))
  });
  assert.ok(scored.score > 0);
  assert.ok(scored.reasons.length > 0);
  assert.ok(!('citation' in scored.signals), 'no citation edge means no citation signal');

  const weak = { ...entry, verification: { status: 'unverified', confidence: 0.2 }, paper: { ...entry.paper, title: 'Unrelated seaweed biochemistry', abstract: null, keywords: [] } };
  const weakScore = scorer.score(weak, {
    profile,
    anchorEmbedding: scorer.anchorEmbedding(profile),
    anchorTokens: new Set('sparse mixture routing translation'.split(' '))
  });
  assert.ok(weakScore.score < scored.score);
});

// ------------------------------------------------------------- session store --

test('session-store: a session survives a reload, and a corrupt file is replaced safely', () => {
  const dir = tmpDir();
  const store = createSessionStore({ userData: dir });
  store.save({ id: 'dr-1-abc', bookId: 1, title: 'Saved', status: 'done', createdAt: '2026-01-01T00:00:00.000Z', agents: [], evidence: { papers: [] } });
  const reopened = createSessionStore({ userData: dir });
  assert.equal(reopened.get('dr-1-abc').title, 'Saved');
  assert.equal(reopened.list().length, 1);

  const file = reopened.filePath();
  fs.writeFileSync(file, '{ this is not json');
  const recovered = createSessionStore({ userData: dir });
  assert.equal(recovered.list().length, 0, 'a corrupt file is reported and replaced, not crashed on');
  recovered.save({ id: 'dr-2-def', bookId: 2, title: 'After recovery', status: 'done', createdAt: '2026-01-02T00:00:00.000Z', agents: [] });
  assert.equal(createSessionStore({ userData: dir }).get('dr-2-def').title, 'After recovery');
});

// --------------------------------------------------------------- workflow --

function buildOrchestrator({ options = {}, registry = fakeRegistry(), research = null } = {}) {
  const service = research || fakeResearch();
  service._internals = { registry };
  const store = memoryStore();
  const events = [];
  const orchestrator = createOrchestrator({
    research: service,
    providers: noProvider(),
    store,
    broadcast: (channel, payload) => events.push({ channel, payload })
  });
  return { orchestrator, store, events, registry };
}

test('workflow: one click runs the agents concurrently and delivers only verified papers', async () => {
  const { orchestrator, store, events, registry } = buildOrchestrator();
  const started = await orchestrator.start({ bookId: 7, options: { concurrency: 3, maxRounds: 1, timeBudgetMs: 60000, maxWebPages: 0 } });
  assert.equal(started.ok, true);
  const state = await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && ['done', 'error', 'cancelled'].includes(current.session.status) ? current.session : null;
  });

  assert.equal(state.status, 'done');
  assert.ok(state.agents.length >= 10, 'the ten standing agents all ran');
  assert.ok(registry.calls.some((call) => call.capability === 'citations'));
  assert.ok(registry.calls.some((call) => call.capability === 'byIdentifier'), 'the verifier really looked identifiers up');

  // The collection contains only verified/corroborated records.
  assert.ok(state.results.papers.length > 0);
  for (const paper of state.results.papers) {
    assert.ok(['verified', 'corroborated'].includes(paper.confidence.status), `${paper.title} was ${paper.confidence.status}`);
    assert.ok(paper.reasons.length > 0, 'every delivered paper carries a reason');
    assert.ok(paper.sources.length > 0, 'every delivered paper names a source');
  }
  // The unverifiable record is rejected with a reason, not silently dropped.
  const rejects = state.results.rejected;
  assert.ok(rejects.length > 0);
  assert.ok(rejects.every((item) => item.reason));

  assert.ok(state.counters.duplicatesRemoved >= 0);
  assert.ok(state.counters.sourcesSearched >= 1);
  assert.ok(store.sessions.size >= 1, 'the session was persisted before it finished');
  assert.ok(events.some((event) => event.payload && event.payload.type === 'done'));
});

test('workflow: agents run at the same time, not one after another', async () => {
  let active = 0;
  let peak = 0;
  const registry = fakeRegistry({ delay: 25 });
  const wrapped = {
    async run(...args) {
      active += 1;
      peak = Math.max(peak, active);
      try {
        return await registry.run(...args);
      } finally {
        active -= 1;
      }
    }
  };
  const { orchestrator } = buildOrchestrator({ registry: wrapped });
  const started = await orchestrator.start({ bookId: 9, options: { concurrency: 4, maxRounds: 1, timeBudgetMs: 60000, maxWebPages: 0 } });
  await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && ['done', 'error', 'cancelled'].includes(current.session.status);
  });
  assert.ok(peak >= 2, `peak simultaneous source fan-outs was ${peak}`);
  assert.ok(peak <= 4, `peak ${peak} exceeded the configured concurrency`);
});

test('workflow: follow-up agents are spawned for directions the first wave did not cover', async () => {
  const { orchestrator } = buildOrchestrator();
  const started = await orchestrator.start({ bookId: 11, options: { concurrency: 4, maxRounds: 2, timeBudgetMs: 60000, maxWebPages: 0 } });
  const state = await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && current.session.status === 'done' ? current.session : null;
  });
  const dynamic = state.agents.filter((agent) => agent.dynamic);
  assert.ok(dynamic.length >= 1, 'a stated gap or an uncovered subtopic should spawn an agent');
  assert.ok(dynamic.every((agent) => agent.parentId === null || typeof agent.parentId === 'string'));
});

test('workflow: cancelling keeps the partial collection and marks the session cancelled', async () => {
  const registry = fakeRegistry({ delay: 60 });
  const { orchestrator, store } = buildOrchestrator({ registry });
  const started = await orchestrator.start({ bookId: 13, options: { concurrency: 2, maxRounds: 2, timeBudgetMs: 60000, maxWebPages: 0 } });
  await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && (current.session.status === 'researching' || current.session.status === 'verifying');
  });
  orchestrator.cancel(started.sessionId);
  const state = await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && current.session.status === 'cancelled' ? current.session : null;
  });
  assert.equal(state.status, 'cancelled');
  assert.equal(state.partial, true);
  assert.ok(Array.isArray(state.results.papers), 'partial results are kept, not discarded');
  const persisted = store.get(started.sessionId);
  assert.ok(persisted);
  assert.ok('evidence' in persisted);
});

test('workflow: pause stops the wave and resume finishes it', async () => {
  const registry = fakeRegistry({ delay: 30 });
  const { orchestrator } = buildOrchestrator({ registry });
  const started = await orchestrator.start({ bookId: 15, options: { concurrency: 2, maxRounds: 1, timeBudgetMs: 60000, maxWebPages: 0 } });
  await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && current.session.status === 'researching';
  });
  const paused = orchestrator.pause(started.sessionId);
  assert.equal(paused.ok, true);
  assert.equal(orchestrator.session(started.sessionId).session.status, 'paused');
  const resumed = orchestrator.resumeRun(started.sessionId);
  assert.equal(resumed.ok, true);
  const state = await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && ['done', 'error'].includes(current.session.status) ? current.session : null;
  }, { timeoutMs: 30000 });
  assert.equal(state.status, 'done');
});

test('workflow: a persisted finished session can be reopened through the same interface', async () => {
  const { orchestrator, store } = buildOrchestrator();
  const started = await orchestrator.start({ bookId: 17, options: { concurrency: 3, maxRounds: 1, timeBudgetMs: 60000, maxWebPages: 0 } });
  const state = await waitFor(() => {
    const current = orchestrator.session(started.sessionId);
    return current.ok && current.session.status === 'done' ? current.session : null;
  });
  const saved = store.get(started.sessionId);
  assert.ok(saved);
  assert.equal(saved.results.papers.length, state.results.papers.length);
  assert.ok(saved.evidence.papers.length >= state.results.papers.length);

  // A fresh orchestrator (as after a restart) reads it back.
  const reopened = createOrchestrator({ research: fakeResearch(), providers: noProvider(), store });
  const read = reopened.session(started.sessionId);
  assert.equal(read.ok, true);
  assert.equal(read.session.title, state.title);
  assert.equal(read.session.results.papers.length, state.results.papers.length);

  const inspect = reopened.inspect(started.sessionId, { agentId: 'semantic-discovery' });
  assert.equal(inspect.ok, true);
  assert.ok(Array.isArray(inspect.papers));
});
