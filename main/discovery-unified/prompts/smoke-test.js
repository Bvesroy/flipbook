'use strict';

/** Plain-node smoke test: `node main/discovery-unified/prompts/smoke-test.js`. */

const assert = require('assert');
const { getPrompt, listPrompts, PROMPT_LIBRARY_VERSION } = require('./index');
const {
  TEMPLATES,
  CONTRACT_MARKER,
  NO_INVENTION,
  EVIDENCE_RULE,
  PROVENANCE_RULE
} = require('./templates');

const checks = [];
function ok(name, fn) { fn(); checks.push(name); }

const SAMPLE = Object.freeze({
  query: 'CRISPR clinical trials',
  hints: 'prefer semantic',
  signals: '{"bm25":0.91}',
  maxExpansions: 2,
  domain: 'biomedicine',
  passage: 'Smith (2019) introduced CRISPR-Cas9 and cited Doudna.',
  relationTypes: 'cites|authored',
  item: '{"title":"Paper A","year":2019}'
});
const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_.-]+)\}\}/g;
const RESIDUAL_RE = /\{\{[A-Za-z0-9_.-]+\}\}/;

function placeholdersIn(text) {
  const out = [];
  let match;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((match = PLACEHOLDER_RE.exec(text)) !== null) {
    if (out.indexOf(match[1]) === -1) out.push(match[1]);
  }
  return out;
}
function allVars(meta) {
  const out = {};
  for (const key of meta.requiredVars.concat(meta.optionalVars)) {
    if (Object.prototype.hasOwnProperty.call(SAMPLE, key)) out[key] = SAMPLE[key];
  }
  return out;
}
function requiredOnlyVars(meta) {
  const out = {};
  for (const key of meta.requiredVars) out[key] = SAMPLE[key];
  return out;
}

const meta = listPrompts();

ok('library exposes the four named templates and a version', () => {
  assert.equal(PROMPT_LIBRARY_VERSION, 1);
  assert.deepEqual(meta.map((m) => m.name), [
    'query-intent', 'concept-expansion', 'relation-extraction', 'recommendation-explanation'
  ]);
  assert.equal(meta.length, Object.keys(TEMPLATES).length);
  for (const m of meta) {
    assert.ok(Number.isInteger(m.version) && m.version > 0);
    assert.ok(typeof m.description === 'string' && m.description.length > 0);
    assert.ok(typeof m.schema === 'string' && m.schema.charAt(0) === '{');
  }
});

ok('templates and metadata are immutable', () => {
  assert.ok(Object.isFrozen(TEMPLATES));
  for (const name of Object.keys(TEMPLATES)) {
    const t = TEMPLATES[name];
    assert.ok(Object.isFrozen(t), name + ' not frozen');
    assert.ok(Object.isFrozen(t.requiredVars) && Object.isFrozen(t.optionalVars));
    assert.strictEqual(typeof t.text, 'string');
  }
  for (const m of meta) {
    assert.ok(Object.isFrozen(m));
    assert.ok(Object.isFrozen(m.requiredVars) && Object.isFrozen(m.optionalVars));
  }
});

ok('getPrompt and listPrompts are deterministic', () => {
  assert.deepEqual(listPrompts(), meta);
  for (const m of meta) {
    const vars = allVars(m);
    assert.strictEqual(getPrompt(m.name, vars), getPrompt(m.name, vars));
    assert.strictEqual(getPrompt(m.name, JSON.parse(JSON.stringify(vars))), getPrompt(m.name, vars));
  }
});

ok('placeholder completeness: every {{var}} is registered and every required var is used', () => {
  for (const name of Object.keys(TEMPLATES)) {
    const t = TEMPLATES[name];
    const used = placeholdersIn(t.text);
    assert.ok(used.length > 0, name + ' has no placeholders');
    const registered = t.requiredVars.concat(t.optionalVars);
    for (const v of used) {
      assert.ok(registered.indexOf(v) !== -1, name + ' has unregistered {{' + v + '}}');
    }
    for (const v of t.requiredVars) {
      assert.ok(used.indexOf(v) !== -1, name + ' required var ' + v + ' is not used');
    }
    for (const v of t.optionalVars) {
      assert.ok(used.indexOf(v) !== -1, name + ' optional var ' + v + ' is not used');
    }
  }
});

ok('filling every var leaves no residual placeholder; optional vars may be omitted', () => {
  for (const m of meta) {
    const filledAll = getPrompt(m.name, allVars(m));
    assert.ok(!RESIDUAL_RE.test(filledAll), m.name + ' left a residual placeholder');
    const filledRequired = getPrompt(m.name, requiredOnlyVars(m));
    assert.ok(!RESIDUAL_RE.test(filledRequired), m.name + ' left a placeholder when optional vars were omitted');
  }
  // An omitted optional var renders as an empty DATA block, not the word "undefined".
  const intentNoHints = getPrompt('query-intent', requiredOnlyVars(meta[0]));
  assert.ok(/<<<BEGIN-HINTS[^\n]*>>>\n\n<<<END-HINTS>>>/.test(intentNoHints));
  assert.ok(!intentNoHints.includes('undefined'));
});

ok('every template states the exact JSON contract, few-shot examples and evidence rules', () => {
  for (const name of Object.keys(TEMPLATES)) {
    const t = TEMPLATES[name];
    assert.ok(t.text.includes(CONTRACT_MARKER), name + ' missing contract marker');
    assert.ok(t.text.includes('Schema: ' + t.schema), name + ' missing exact JSON contract');
    assert.ok(t.text.includes(NO_INVENTION), name + ' missing no-invention rule');
    assert.ok(t.text.includes(EVIDENCE_RULE), name + ' missing evidence-span rule');
    assert.ok(t.text.includes(PROVENANCE_RULE), name + ' missing provenance rule');
    assert.ok(t.text.includes('FEW-SHOT EXAMPLES'), name + ' missing few-shot heading');
    assert.strictEqual((t.text.match(/Output: \{/g) || []).length, 2, name + ' needs exactly two few-shot outputs');
  }
});

ok('required var validation and unknown-template errors are explicit', () => {
  assert.throws(() => getPrompt('query-intent', { hints: 'x' }), /Missing required var\(s\).*query.*signals/);
  assert.throws(() => getPrompt('relation-extraction', { passage: '  ' }), /Missing required var\(s\).*passage/);
  assert.throws(() => getPrompt('does-not-exist', {}), /Unknown prompt template/);
  assert.throws(() => getPrompt('query-intent', null), /Missing required var\(s\)/);
});

ok('substituted DATA cannot forge a placeholder; 0 is a real value', () => {
  const injected = getPrompt('query-intent', {
    query: 'CRISPR {{evil}}', signals: SAMPLE.signals, hints: ''
  });
  assert.ok(!injected.includes('{{evil}}'));
  assert.ok(injected.includes('\uFF5B\uFF5Bevil\uFF5D\uFF5D'));
  const zero = getPrompt('concept-expansion', { query: 'x', maxExpansions: 0 });
  assert.ok(zero.includes('\n0\n'), 'maxExpansions: 0 must not be treated as absent');
});

console.log(JSON.stringify({ ok: true, passed: checks.length, checks }, null, 2));
