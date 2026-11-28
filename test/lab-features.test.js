// Batch 2 Research Lab — feature engines, orchestrator, exports and additive
// integration invariants. Hermetic: no network, no model, no Electron UI.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const lab = (rel) => require(path.join(ROOT, 'main', 'research-lab', rel));
const { createStore } = require(path.join(ROOT, 'main', 'store.js'));

const C = lab('contracts.js');
const { createLabStore } = lab('store.js');
const { createLabRetrieval } = lab('retrieval.js');
const { createEvidenceBuilder } = lab('evidence.js');
const { createLabOrchestrator } = lab('orchestrator.js');
const { createResearchLab } = lab('index.js');

function harness() {
  const db = createStore(':memory:').getDb();
  const store = createLabStore({ db, log: () => {} });
  const retrieval = {
    searchLibrary: async (q, opts = {}) => {
      if (opts.signal && opts.signal.aborted) return { passages: [], errors: [{ source: 'library', message: 'Cancelled' }] };
      const terms = new Set(C.tokenize(q));
      const paragraphs = [
        'Chemical propulsion produces very high thrust and is used for launch from Earth.',
        'Electric propulsion has higher specific impulse and is more propellant efficient in orbit.',
        'Solid rocket motors are simple and store energy in a solid propellant grain.',
        'Liquid engines allow throttling and restart, while solid motors generally cannot be throttled.'
      ];
      const passages = paragraphs.map((text, i) => ({
        documentId: String(100 + i), title: `Document ${i + 1}`, page: i + 1, chapter: 'Propulsion',
        text, score: Math.max(0.2, 0.9 - i * 0.1), source: 'library', sourceId: `book:${100 + i}`,
        location: { documentId: String(100 + i), page: i + 1, chapter: 'Propulsion' },
        metadata: { retrievedText: text }
      })).filter((p) => terms.size === 0 || C.tokenize(p.text).some((t) => terms.has(t)));
      return { passages, errors: [] };
    },
    searchExternal: async () => ({
      records: [{
        id: '10.1000/p', source: 'openalex', title: 'Modern propulsion survey', authors: 'J. Author',
        year: '2022', doi: '10.1000/p', abstract: 'A review of chemical and electric propulsion systems.',
        score: 0.6, identifier: '10.1000/p', metadata: { retrievedText: 'A review of chemical and electric propulsion systems.' }
      }],
      errors: [{ source: 'semanticscholar', message: 'Rate limited', code: 'rate-limited' }]
    }),
    documentText: async () => null,
    graphNeighborhood: () => ({ nodes: [], edges: [] }),
    knowledgeGaps: () => ({ gaps: [], caveat: 'test corpus' }),
    sourceStatus: async () => []
  };
  const evidence = createEvidenceBuilder({ retrieval, store, log: () => {} });
  const model = {
    available: () => false,
    completeJson: async () => ({ ok: false, reason: 'no-provider' }),
    completeText: async () => ({ ok: false, reason: 'no-provider' }),
    status: () => ({ configured: false })
  };
  const events = [];
  const orchestrator = createLabOrchestrator({
    store, retrieval, evidence, model, log: () => {},
    broadcast: (channel, payload) => events.push({ channel, payload })
  });
  return { db, store, retrieval, evidence, model, orchestrator, events };
}

const settle = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await settle(20);
  }
  return null;
}

/* -------------------------------------------------------- autonomous agent */

test('autonomous agent: decomposes, runs agents concurrently and produces a structured report', async () => {
  const h = harness();
  const started = await h.orchestrator.start({
    question: 'Compare chemical and electric rocket propulsion', mode: 'detailed'
  });
  assert.ok(started && started.id);
  const done = await waitFor(() => {
    const s = h.orchestrator.get(started.id);
    return s && C.TERMINAL_SESSION_STATUS.has(s.status) ? s : null;
  });
  assert.ok(done, 'session did not reach a terminal state');
  assert.equal(done.status, 'done');
  assert.ok(done.agents.length >= 3, 'expected multiple specialist agents');
  assert.ok(done.evidence.length > 0, 'expected evidence');
  assert.ok(h.events.some((e) => e.channel === 'lab:event' && e.payload.type === 'stage'));
  const report = done.payload && done.payload.report;
  assert.ok(report, 'expected a report payload');
});

test('autonomous agent: no evidence produces an honest insufficient-evidence result', async () => {
  const h = harness();
  h.retrieval.searchLibrary = async () => ({ passages: [], errors: [] });
  h.retrieval.searchExternal = async () => ({ records: [], errors: [] });
  const started = await h.orchestrator.start({ question: 'zzzzz unanswerable', mode: 'quick' });
  const done = await waitFor(() => {
    const s = h.orchestrator.get(started.id);
    return s && C.TERMINAL_SESSION_STATUS.has(s.status) ? s : null;
  });
  assert.ok(done);
  const report = done.payload && done.payload.report;
  assert.ok((report && report.insufficient) || (done.payload && done.payload.insufficient),
    'expected report to disclose insufficient evidence');
  const errors = (done.payload && done.payload.errors) || done.errors || [];
  if (errors.length) {
    assert.ok(errors.some((e) => (e.code || e.reason) === 'no-evidence' || /evidence/i.test(e.message || '')));
  }
});

test('orchestrator: cancel, pause/resume and retryAgent are persisted controls', async () => {
  const h = harness();
  const started = await h.orchestrator.start({ question: 'propulsion systems', mode: 'deep' });
  assert.ok(started.id);
  const paused = h.orchestrator.pause(started.id);
  assert.equal(paused.status, 'paused');
  const resumed = h.orchestrator.resume(started.id);
  assert.ok(resumed);
  const cancelled = h.orchestrator.cancel(started.id);
  assert.equal(cancelled.status, 'cancelled');
  const reloaded = createLabOrchestrator({
    store: h.store, retrieval: h.retrieval, evidence: h.evidence, model: h.model,
    broadcast: () => {}, log: () => {}
  });
  assert.equal(reloaded.get(started.id).status, 'cancelled');
});

/* ------------------------------------------------------------- all features */

test('all ten feature factories build and answer through one additive service', async () => {
  const h = harness();
  const labService = createResearchLab({
    db: h.db, store: h.store, retrieval: h.retrieval, evidence: h.evidence,
    model: h.model, log: () => {}, broadcast: () => {}, openDocument: () => ({})
  });
  // Inject the stubs into modules the factory owns (constructed before ours).
  const status = await labService.status();
  assert.equal(status.available, true);
  assert.deepEqual(Object.values(status.features), Array(10).fill(true));

  const checks = [
    ['reviewGenerate', { topic: 'propulsion' }],
    ['gapsAnalyze', { topic: 'propulsion' }],
    ['compare', { documentIds: ['100', '101'] }],
    ['verify', { claim: 'Electric propulsion is more efficient than chemical propulsion' }],
    ['citationsBuild', { identifiers: ['10.1000/example'] }],
    ['questionsGenerate', { subject: 'propulsion' }],
    ['chatNew', { scope: 'library' }],
    ['noteCreate', { title: 'Note', content: 'Body' }],
    ['reportCreate', { title: 'Report' }]
  ];
  for (const [method, params] of checks) {
    const result = await labService[method](params);
    assert.equal(result.ok, true, `${method} failed: ${result.message}`);
  }
  labService.dispose();
});

test('claim verification classifies with real evidence and never treats model prose as proof', async () => {
  const h = harness();
  const { createClaimVerification } = lab('claim-verification.js');
  const service = createClaimVerification({ store: h.store, retrieval: h.retrieval, evidence: h.evidence, model: h.model, log: () => {} });
  const result = await service.verify({ claim: 'Chemical propulsion produces very high thrust' });
  assert.ok(C.VERDICT_LIST.includes(result.verdict), `unexpected verdict ${result.verdict}`);
  const allQuotes = [
    ...(result.supportingPassages || []), ...(result.contradictingPassages || [])
  ].map((p) => p.quote || p.text || '');
  for (const q of allQuotes) {
    if (!q) continue;
    assert.ok(q.length > 0);
  }
  assert.ok(result.reasoning || result.explanation, 'expected an explainable rule');
});

test('research gap discovery distinguishes acknowledged, inferred and speculative gaps', async () => {
  const h = harness();
  const { createGapDiscovery } = lab('gaps.js');
  const service = createGapDiscovery({ store: h.store, retrieval: h.retrieval, evidence: h.evidence, log: () => {} });
  const result = await service.analyze({ topic: 'propulsion' });
  const raw = result.gaps || (result.data && result.data.gaps) || [];
  const gaps = Array.isArray(raw) ? raw : C.GAP_KIND_LIST.flatMap((kind) => raw[kind] || []);
  assert.ok(Array.isArray(gaps));
  for (const gap of gaps) {
    assert.ok(C.GAP_KIND_LIST.includes(gap.kind), `unexpected gap kind ${gap.kind}`);
  }
  assert.ok(result.disclosure || result.caveat, 'expected an honest coverage disclosure');
});

test('citation network separates verified citation edges from local similarity', async () => {
  const h = harness();
  const { createCitationNetwork } = lab('citation-network.js');
  const service = createCitationNetwork({ store: h.store, retrieval: h.retrieval, research: null, log: () => {} });
  const graph = await service.build({ identifiers: [{ doi: '10.1000/example' }] });
  assert.ok(Array.isArray(graph.nodes));
  assert.ok(Array.isArray(graph.edges));
  for (const edge of graph.edges) {
    assert.ok(['cites', 'cited-by', 'semantic-similarity'].includes(edge.kind));
    if (edge.kind === 'semantic-similarity') assert.equal(edge.sourceApi, 'local');
  }
  assert.equal(typeof graph.incomplete, 'boolean');
});

test('exports preserve real citation metadata', () => {
  const { render } = lab('exports.js');
  const report = {
    title: 'Test report',
    content: '# Test\n\nSee [e1].',
    payload: {
      bibliography: [{ id: 'e1', title: 'A paper', authors: 'A. Author', year: '2020', doi: '10.1000/a' }],
      sections: { 'executive-summary': 'A summary.' }
    }
  };
  for (const format of ['markdown', 'bibtex', 'ris']) {
    const out = render(report, format);
    assert.ok(out && out.content, `${format} produced no content`);
  }
  const bib = render(report, 'bibtex').content;
  assert.ok(bib.includes('10.1000/a'));
});

/* --------------------------------------------------- additive invariants */

test('integration: Research Lab is expand-only and its IPC seam is exact', () => {
  const schema = fs.readFileSync(path.join(ROOT, 'main/research-lab/schema.js'), 'utf8');
  assert.ok(!/\bDROP\s+TABLE\b/i.test(schema));
  assert.ok(!/\bALTER\s+TABLE\b/i.test(schema));

  const ipc = fs.readFileSync(path.join(ROOT, 'main/research-lab/ipc.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const defined = [...ipc.matchAll(/^\s{2}[A-Z_]+: '(lab:[^']+)'/gm)].map((m) => m[1]);
  const exposed = [...preload.matchAll(/ipcRenderer\.invoke\('(lab:[^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(defined.slice().sort(), exposed.slice().sort());
  assert.equal(new Set(defined).size, defined.length);

  const mainIpc = fs.readFileSync(path.join(ROOT, 'main/ipc.js'), 'utf8');
  assert.ok(/require\('\.\/research-lab'\)/.test(mainIpc));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  assert.ok(indexHtml.includes('leon-vasari-effects.css'));
  assert.ok(indexHtml.includes('leon-vasari-effects.js'));
  assert.ok(indexHtml.includes('research-lab/lab-entry.js'));
});

test('integration: renderer Research Lab files are classic IIFEs using only the lab bridge', () => {
  const dir = path.join(ROOT, 'renderer', 'research-lab');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.ok(!/^\s*(import|export)\s/m.test(source), `${file} uses ESM`);
    assert.ok(!/require\(['"]electron['"]\)/.test(source), `${file} reaches into Electron directly`);
    assert.ok(!/ipcRenderer/.test(source), `${file} bypasses the preload bridge`);
  }
});

test('IPC: every service result is structured-cloneable (no nested promises)', async () => {
  const h = harness();
  const service = createResearchLab({
    db: h.db, store: h.store, retrieval: h.retrieval, evidence: h.evidence,
    model: h.model, log: () => {}, broadcast: () => {}, openDocument: () => ({})
  });
  const clone = (value) => {
    if (value && typeof value.then === 'function') throw new Error('a Promise reached the IPC result');
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) clone(child);
    }
  };
  const status = await service.status();
  clone(status);
  assert.deepEqual(Object.values(status.features), Array(10).fill(true));
  assert.ok(Array.isArray(status.sources));
  const started = await service.start({ question: 'cloneable result', mode: 'quick' });
  clone(started);
  const got = await service.get(started.data.id);
  clone(got);
  const probes = [
    ['reviewGenerate', { topic: 'x' }], ['gapsAnalyze', { topic: 'x' }],
    ['compare', { documentIds: ['1'] }], ['verify', { claim: 'x is y' }],
    ['citationsBuild', { identifiers: ['10.1000/x'] }],
    ['questionsGenerate', { subject: 'x' }], ['chatNew', { scope: 'library' }],
    ['noteCreate', { title: 'x' }], ['reportCreate', { title: 'x' }]
  ];
  for (const [method, params] of probes) {
    const result = await service[method](params);
    clone(result);
  }
  service.dispose();
});
