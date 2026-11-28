const {test} = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const C = require(path.join(ROOT, 'main', 'pk', 'contracts.js'));

test('contracts surface is broad (>=30 exports)', () => {
  const keys = Object.keys(C);
  assert.ok(keys.length >= 30, `expected >=30 exports, got ${keys.length}`);
});

test('CHANNELS has exactly 57 pk: literals', () => {
  const channels = C.CHANNELS;
  assert.ok(channels && typeof channels === 'object' && !Array.isArray(channels), 'CHANNELS missing');
  const keys = Object.keys(channels);
  assert.equal(keys.length, 57, `expected 57 channels, got ${keys.length}`);
  const values = new Set();
  for (const k of keys) {
    assert.equal(typeof channels[k], 'string', `channel ${k} value not a string`);
    assert.ok(channels[k].startsWith('pk:'), `channel ${k} value "${channels[k]}" does not start with pk:`);
    values.add(channels[k]);
  }
  assert.equal(values.size, 57, 'channel values must be unique');
});

test('CAVEATS has 8 non-empty strings', () => {
  const keys = Object.keys(C.CAVEATS);
  assert.equal(keys.length, 8, `expected 8 caveats, got ${keys.length}`);
  for (const k of keys) {
    const v = C.CAVEATS[k];
    assert.equal(typeof v, 'string', `caveat ${k} not a string`);
    assert.ok(v.length > 0, `caveat ${k} is empty`);
  }
});

test('IDEA_STATUSES has 8 entries', () => {
  assert.equal(C.IDEA_STATUSES.length, 8, `expected 8 idea statuses, got ${C.IDEA_STATUSES && C.IDEA_STATUSES.length}`);
});

test('VERDICTS has 7 entries', () => {
  assert.equal(C.VERDICTS.length, 7, `expected 7 verdicts, got ${C.VERDICTS && C.VERDICTS.length}`);
});

test('GAP_KINDS contains library-gap and knowledge-gap', () => {
  const kinds = C.GAP_KINDS;
  assert.ok(Array.isArray(kinds) || (kinds && typeof kinds === 'object'), 'GAP_KINDS missing');
  const list = Array.isArray(kinds) ? kinds : Object.keys(kinds);
  assert.ok(list.includes('library-gap'), 'GAP_KINDS missing library-gap');
  assert.ok(list.includes('knowledge-gap'), 'GAP_KINDS missing knowledge-gap');
});

test('TIMELINE_ACTORS.TIME_BASES has 3 distinct clocks', () => {
  const tb = C.TIMELINE_ACTORS && C.TIMELINE_ACTORS.TIME_BASES;
  assert.ok(tb, 'TIME_BASES missing');
  const list = Array.isArray(tb) ? tb : Object.values(tb);
  assert.equal(new Set(list).size, 3, `expected 3 distinct clocks, got ${new Set(list).size}`);
});

test('pkId is deterministic and pk:-prefixed', () => {
  assert.equal(typeof C.pkId, 'function', 'pkId missing');
  const a = C.pkId('alpha', 'beta', 7);
  const b = C.pkId('alpha', 'beta', 7);
  assert.equal(a, b, 'pkId is not deterministic');
  assert.ok(typeof a === 'string' && a.startsWith('pk:'), `pkId result "${a}" must start with pk:`);
});

test('timestamp returns null for invalid input', () => {
  assert.equal(typeof C.timestamp, 'function', 'timestamp missing');
  assert.equal(C.timestamp('not-a-real-date'), null, 'invalid timestamp must be null');
  assert.equal(C.timestamp(undefined), null, 'undefined timestamp must be null');
  const ok = C.timestamp('2024-01-02T03:04:05.000Z');
  assert.ok(typeof ok === 'string' && ok.length > 0, 'valid timestamp should be a string');
});

test('fold and slugify are stable', () => {
  for (const name of ['fold', 'slugify']) {
    assert.equal(typeof C[name], 'function', `${name} missing`);
    const a = C[name]('  Hello, World!  ');
    const b = C[name]('  Hello, World!  ');
    assert.equal(a, b, `${name} not stable`);
    assert.equal(typeof a, 'string', `${name} must return a string`);
  }
});

test('boundedList caps length', () => {
  assert.equal(typeof C.boundedList, 'function', 'boundedList missing');
  const out = C.boundedList([1, 2, 3, 4, 5, 6, 7, 8], 3);
  assert.ok(Array.isArray(out), 'boundedList must return an array');
  assert.ok(out.length <= 3, `boundedList did not cap at 3 (got ${out.length})`);
  assert.equal(C.boundedList([1, 2], 10).length, 2, 'boundedList should not pad short lists');
});

test('originIsInferred distinguishes ai from user', () => {
  assert.equal(typeof C.originIsInferred, 'function', 'originIsInferred missing');
  assert.equal(C.originIsInferred('ai'), true, 'ai origin should be inferred');
  assert.equal(C.originIsInferred('user'), false, 'user origin should not be inferred');
});

test('confidenceLabel returns {level,score,explanation}', () => {
  assert.equal(typeof C.confidenceLabel, 'function', 'confidenceLabel missing');
  const r = C.confidenceLabel(0.8);
  assert.ok(r && typeof r === 'object' && !Array.isArray(r), 'confidenceLabel must return an object');
  for (const k of ['level', 'score', 'explanation']) {
    assert.ok(Object.prototype.hasOwnProperty.call(r, k), `confidenceLabel missing ${k}`);
    assert.notEqual(r[k], undefined, `confidenceLabel.${k} is undefined`);
  }
});
