'use strict';

// Local-only, content-free telemetry engine.
// Guarantees: never throws; every public method returns {ok:true,...} or
// {ok:false,code,message}. No network transport. No content is ever recorded.

const KEY = 'pk.telemetry.events';
const MAX = 500;
const MAX_STRING = 64;
const MAX_COUNT_KEYS = 32;
const PRIVACY_KEY = 'pk.privacy.settings';
const PRIVACY_NOTE =
  'Local-only, content-free telemetry. No network transport. Disabled unless the user opts in.';

// Known feature names. Acceptance is "in this list OR any short string",
// so this is documentation/consistency guidance, not a hard allowlist.
const FEATURES = [
  'capture',
  'review',
  'organize',
  'search',
  'export',
  'import',
  'settings',
  'navigation',
  'render',
  'sync',
  'backup',
  'format'
];

const RECORDED_FIELDS = ['feature', 'action', 'ok', 'duration_ms', 'counts', 'at'];
const EXCLUDED_FIELDS = [
  'content',
  'notes',
  'passages',
  'queries',
  'document titles',
  'document ids',
  'personal attributes'
];

// Defensive contract load: fall back to local ok/fail if unavailable.
let contractOk = null;
let contractFail = null;
try {
  // eslint-disable-next-line global-require
  const contracts = require('../contracts');
  if (contracts && typeof contracts === 'object') {
    if (typeof contracts.ok === 'function') contractOk = contracts.ok;
    if (typeof contracts.fail === 'function') contractFail = contracts.fail;
  }
} catch (err) {
  contractOk = null;
  contractFail = null;
}

function ok(extra) {
  try {
    if (contractOk) {
      const result = contractOk(extra || {});
      if (result && typeof result === 'object' && result.ok === true) return result;
    }
  } catch (err) {
    /* fall through to local shape */
  }
  return Object.assign({ ok: true }, extra || {});
}

function fail(code, message) {
  const c = code || 'telemetry-error';
  const m = message || 'Telemetry error';
  try {
    if (contractFail) {
      const result = contractFail(c, m);
      if (result && typeof result === 'object' && result.ok === false) return result;
    }
  } catch (err) {
    /* fall through to local shape */
  }
  return { ok: false, code: c, message: m };
}

function isShortString(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_STRING;
}

// Only plain, non-negative, finite numeric values keyed by short strings
// are kept. Nested objects, arrays, and strings are dropped so that no
// note/passage/query/title content can hide inside "counts".
function plainCountsOnly(value) {
  const out = {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out;
  let keys;
  try {
    keys = Object.keys(value);
  } catch (err) {
    return out;
  }
  for (const key of keys.slice(0, MAX_COUNT_KEYS)) {
    if (key.length > MAX_STRING) continue;
    let val;
    try {
      val = value[key];
    } catch (err) {
      continue;
    }
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) out[key] = val;
  }
  return out;
}

function medianOf(numbers) {
  if (!numbers.length) return 0;
  const sorted = numbers.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
  return sorted[mid];
}

function buildSummary(events) {
  const byFeature = {};
  let errors = 0;
  const durations = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || typeof event !== 'object') continue;
    const feature = typeof event.feature === 'string' ? event.feature : 'unknown';
    if (!Object.prototype.hasOwnProperty.call(byFeature, feature)) {
      byFeature[feature] = { count: 0, errors: 0 };
    }
    byFeature[feature].count += 1;
    if (event.ok === false) {
      errors += 1;
      byFeature[feature].errors += 1;
    }
    if (typeof event.duration_ms === 'number' && Number.isFinite(event.duration_ms)) {
      durations.push(event.duration_ms);
    }
  }
  return {
    total: events.length,
    errors,
    byFeature,
    medianDurationMs: medianOf(durations)
  };
}

function createTelemetryEngine(context) {
  const ctx = context || {};

  function readEvents() {
    try {
      if (!ctx.store || typeof ctx.store.getState !== 'function') return [];
      const raw = ctx.store.getState(KEY, []);
      return Array.isArray(raw) ? raw.slice(-MAX) : [];
    } catch (err) {
      return [];
    }
  }

  function writeEvents(list) {
    try {
      if (!ctx.store || typeof ctx.store.setState !== 'function') return false;
      ctx.store.setState(KEY, list);
      return true;
    } catch (err) {
      return false;
    }
  }

  function analyticsEnabled() {
    try {
      if (!ctx.settings || typeof ctx.settings.get !== 'function') return false;
      const settings = ctx.settings.get(PRIVACY_KEY, { analyticsEnabled: false });
      return !!(settings && settings.analyticsEnabled === true);
    } catch (err) {
      return false;
    }
  }

  function record(p) {
    try {
      const params = p || {};

      // Default-denied: record nothing unless the user explicitly opted in.
      if (!analyticsEnabled()) return ok({ recorded: false, reason: 'analytics-disabled' });

      if (!isShortString(params.feature)) {
        return fail('invalid-feature', 'feature must be a short string');
      }
      if (!isShortString(params.action)) {
        return fail('invalid-action', 'action must be a short string');
      }
      if (typeof params.ok !== 'boolean') {
        return fail('invalid-ok', 'ok must be a boolean');
      }
      if (typeof params.duration_ms !== 'number' ||
          !Number.isFinite(params.duration_ms) ||
          params.duration_ms < 0) {
        return fail('invalid-duration', 'duration_ms must be a finite number >= 0');
      }

      // Only allowlisted fields are constructed; content fields are never read.
      const event = {
        feature: params.feature,
        action: params.action,
        ok: params.ok,
        duration_ms: params.duration_ms,
        counts: plainCountsOnly(params.counts),
        at: new Date().toISOString()
      };

      const bounded = readEvents().slice(-(MAX - 1));
      bounded.push(event);
      const list = bounded.length > MAX ? bounded.slice(-MAX) : bounded;
      writeEvents(list);

      // Deliberately no ctx.emit('pk:event', ...) — never emit on record.
      return ok({ recorded: true, count: list.length });
    } catch (err) {
      return fail('record-failed', err && err.message ? err.message : 'Unable to record telemetry');
    }
  }

  function report(p) {
    try {
      const events = readEvents();
      const summary = buildSummary(events);
      return ok({ events, summary, privacyNote: PRIVACY_NOTE });
    } catch (err) {
      return fail('report-failed', err && err.message ? err.message : 'Unable to build telemetry report');
    }
  }

  function describe() {
    return ok({
      recordedFields: RECORDED_FIELDS.slice(),
      excludedFields: EXCLUDED_FIELDS.slice(),
      key: KEY,
      max: MAX,
      privacyNote: PRIVACY_NOTE
    });
  }

  return { record, report, describe };
}

module.exports = { createTelemetryEngine };
