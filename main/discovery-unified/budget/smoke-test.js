'use strict';

/** Plain-node smoke test: `node main/discovery-unified/budget/smoke-test.js`. */

const assert = require('assert');
const {
  createBudget, createDesktopBudget, BudgetExceeded, BUDGET_ERROR_CODES,
  DESKTOP, withOverrides, resolveKey, isBudgetExceeded
} = require('./index');

const checks = [];
function ok(name, fn) { fn(); checks.push(name); }

ok('per-source reservation and release', () => {
  const b = createBudget({ limits: { perSourceRequests: 2, fanout: 25, apiCalls: 25 } });
  assert.equal(b.reserve('source:arxiv', 1), 1);
  assert.equal(b.reserve('source:arxiv', 1), 0);
  assert.equal(b.remaining('source:arxiv'), 0);
  assert.equal(b.remaining('source:openalex'), 2); // independent pool
  assert.equal(b.release('source:arxiv', 1), 1);
  assert.equal(b.reserve('source:arxiv', 1), 0);
});

ok('per-source cap is fail-closed and carries a code', () => {
  const b = createBudget({ limits: { perSourceRequests: 1 } });
  b.reserve('arxiv', 1); // bare source id maps to per-source pool
  let caught = null;
  try { b.reserve('arxiv', 1); } catch (err) { caught = err; }
  assert.ok(caught instanceof BudgetExceeded);
  assert.ok(isBudgetExceeded(caught));
  assert.equal(caught.code, BUDGET_ERROR_CODES.BUDGET_EXCEEDED);
  assert.equal(caught.dimension, 'sourceRequests');
  assert.equal(caught.limit, 1);
  assert.equal(caught.requested, 1);
  assert.equal(caught.remaining, 0);
  assert.equal(b.remaining('arxiv'), 0); // rejected reservation consumed nothing
});

ok('global pools: fanout, apiCalls, results, graphNodes, embeddingTokens', () => {
  const b = createBudget({ limits: {
    perSourceRequests: 3, fanout: 2, apiCalls: 3, results: 5, graphNodes: 4, embeddingTokens: 10
  } });
  b.reserve('fanout', 1);
  b.reserve('fanout', 1);
  assert.throws(() => b.reserve('fanout', 1), (e) => e.code === 'BUDGET_EXCEEDED');
  b.reserve('apiCalls', 3);
  assert.throws(() => b.reserve('apiCalls', 1), (e) => e.code === 'BUDGET_EXCEEDED');
  b.reserve('results', 5);
  assert.throws(() => b.reserve('results', 1), (e) => e.code === 'BUDGET_EXCEEDED');
  b.reserve('graphNodes', 4);
  assert.throws(() => b.reserve('graphNodes', 1), (e) => e.code === 'BUDGET_EXCEEDED');
  b.reserve('embedding.tokens', 10); // alias
  assert.throws(() => b.reserve('embeddingTokens', 1), (e) => e.code === 'BUDGET_EXCEEDED');
});

ok('snapshot is a fresh deep copy and reset restores state', () => {
  const b = createBudget({ limits: { perSourceRequests: 2, results: 10 } });
  b.reserve('source:arxiv', 1);
  b.reserve('results', 4);
  const snap = b.snapshot();
  assert.equal(snap.version, 1);
  assert.equal(snap.buckets['source:arxiv'].remaining, 1);
  assert.equal(snap.buckets.results.remaining, 6);
  assert.equal(snap.totals.reserved, 5);
  snap.buckets.results.remaining = 999; // cannot mutate internals
  assert.equal(b.remaining('results'), 6);
  const reset = b.reset();
  assert.equal(reset.keys, 0);
  assert.equal(b.remaining('results'), 10);
  assert.equal(b.remaining('source:arxiv'), 2);
});

ok('signal-aware overrun: aborted signal yields ABORTED', () => {
  const controller = new AbortController();
  const b = createBudget({ limits: { results: 10 }, signal: controller.signal });
  controller.abort();
  let caught = null;
  try { b.reserve('results', 1); } catch (err) { caught = err; }
  assert.equal(caught.code, BUDGET_ERROR_CODES.ABORTED);
  assert.equal(b.snapshot().signalAborted, true);
  assert.equal(b.snapshot().totals.aborts, 1);
  assert.equal(b.remaining('results'), 10);
  // explicit per-call signal override
  const other = new AbortController();
  other.abort();
  assert.throws(() => b.reserve('results', 1, { signal: other.signal }),
    (e) => e.code === 'ABORTED');
});

ok('reserveMany is atomic; reserveSource reserves three pools', () => {
  const b = createBudget({ limits: { perSourceRequests: 1, fanout: 1, apiCalls: 2 } });
  const plans = b.reserveSource('arxiv');
  assert.equal(plans.length, 3);
  assert.equal(b.remaining('source:arxiv'), 0);
  assert.equal(b.remaining('fanout'), 0);
  assert.equal(b.remaining('apiCalls'), 1);
  const before = b.snapshot().totals.reserved;
  assert.throws(() => b.reserveMany([['apiCalls', 1], ['fanout', 1]]),
    (e) => e.code === 'BUDGET_EXCEEDED');
  assert.equal(b.snapshot().totals.reserved, before); // nothing charged on failure
});

ok('key explosion is bounded', () => {
  const b = createBudget({ limits: { perSourceRequests: 1, maxKeys: 2 } });
  b.reserve('source:a', 1);
  b.reserve('source:b', 1);
  assert.throws(() => b.reserve('source:c', 1),
    (e) => e.code === BUDGET_ERROR_CODES.TOO_MANY_KEYS);
});

ok('presets are tuned for desktop and overridable', () => {
  assert.equal(DESKTOP.fanout, 25);
  assert.equal(DESKTOP.perSourceRequests, 1);
  assert.equal(DESKTOP.apiCalls, 25);
  assert.equal(DESKTOP.timeoutMs, 8000);
  assert.equal(DESKTOP.results, 500);
  assert.equal(DESKTOP.graphNodes, 400);
  assert.equal(withOverrides('desktop', { results: 12 }).results, 12);
  assert.equal(withOverrides('desktop', { results: 12 }).fanout, 25);
  const b = createDesktopBudget();
  assert.equal(b.remaining('apiCalls'), 25);
  assert.equal(b.remaining('graphNodes'), 400);
  assert.equal(resolveKey('requests:arxiv', DESKTOP).bucket, 'source:arxiv');
});

console.log(JSON.stringify({ ok: true, passed: checks.length, checks }, null, 2));
