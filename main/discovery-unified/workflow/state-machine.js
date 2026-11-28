'use strict';

/**
 * Explicit finite state machine for federated search.
 *
 * createSearchWorkflow({onEvent}) -> {
 *   start(query, ctx), transition(event, payload), state(),
 *   checkpoint(), restore(cp), cancel()
 * }
 *
 * Happy path:  idle -> understanding -> dispatching -> streaming -> ranking -> done
 * Branches:    any active state -> cancelled | failed | error   (terminal)
 *              terminal -> idle via RESET                       (reuse)
 *
 * Contract rules enforced here:
 *   - Only transitions listed in TRANSITIONS are legal; anything else is
 *     rejected WITHOUT mutating state.
 *   - Every legal transition emits one `transition` event with an ISO `at`.
 *     Every rejected transition emits one `transition-rejected` event.
 *   - `checkpoint()` is JSON-serializable; `restore(cp)` is a faithful, silent
 *     reconstruction (no event, no history mutation) so state() is equal
 *     before checkpoint and after restore of the JSON round-trip.
 *   - Injected functions/AbortSignals never enter state. Callers re-supply ctx.
 *
 * Pure CommonJS, zero dependencies, no Electron APIs, plain-node testable.
 */

const STATES = Object.freeze({
  IDLE: 'idle',
  UNDERSTANDING: 'understanding',
  DISPATCHING: 'dispatching',
  STREAMING: 'streaming',
  RANKING: 'ranking',
  DONE: 'done',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  ERROR: 'error'
});

const EVENTS = Object.freeze({
  START: 'START',
  UNDERSTOOD: 'UNDERSTOOD',
  DISPATCHED: 'DISPATCHED',
  RESULT: 'RESULT',
  STREAM_DONE: 'STREAM_DONE',
  RANKED: 'RANKED',
  CANCEL: 'CANCEL',
  FAIL: 'FAIL',
  ERROR: 'ERROR',
  RESET: 'RESET'
});

const TRANSITIONS = Object.freeze({
  idle: Object.freeze({ START: STATES.UNDERSTANDING, ERROR: STATES.ERROR }),
  understanding: Object.freeze({
    UNDERSTOOD: STATES.DISPATCHING, CANCEL: STATES.CANCELLED,
    FAIL: STATES.FAILED, ERROR: STATES.ERROR
  }),
  dispatching: Object.freeze({
    DISPATCHED: STATES.STREAMING, CANCEL: STATES.CANCELLED,
    FAIL: STATES.FAILED, ERROR: STATES.ERROR
  }),
  streaming: Object.freeze({
    RESULT: STATES.STREAMING, STREAM_DONE: STATES.RANKING,
    CANCEL: STATES.CANCELLED, FAIL: STATES.FAILED, ERROR: STATES.ERROR
  }),
  ranking: Object.freeze({
    RANKED: STATES.DONE, CANCEL: STATES.CANCELLED,
    FAIL: STATES.FAILED, ERROR: STATES.ERROR
  }),
  done: Object.freeze({ RESET: STATES.IDLE }),
  cancelled: Object.freeze({ RESET: STATES.IDLE }),
  failed: Object.freeze({ RESET: STATES.IDLE }),
  error: Object.freeze({ RESET: STATES.IDLE })
});

const TERMINAL_STATES = Object.freeze([
  STATES.DONE, STATES.CANCELLED, STATES.FAILED, STATES.ERROR
]);

const CHECKPOINT_VERSION = 1;

function isTerminal(status) {
  return TERMINAL_STATES.indexOf(status) !== -1;
}

/** Total, cycle-safe projection onto JSON data types. Never throws. */
function jsonSafe(value, seen) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') return undefined;
  seen = seen || new WeakSet();
  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const out = value.map(function (v) { return jsonSafe(v, seen); });
    seen.delete(value);
    return out;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return null;
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value)) {
      const v = jsonSafe(value[key], seen);
      if (v !== undefined) out[key] = v;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

function createSearchWorkflow(options) {
  const opts = options || {};
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
  const clock = typeof opts.now === 'function' ? opts.now : function () { return new Date().toISOString(); };
  const maxHistory = Number.isInteger(opts.maxHistory) && opts.maxHistory > 0 ? opts.maxHistory : 200;

  let status = STATES.IDLE;
  let query = null;
  let context = {};
  let startedAt = null;
  let updatedAt = null;
  let finishedAt = null;
  let eventCount = 0;
  let resultCount = 0;
  let history = [];

  /** Listener faults are isolated so one bad subscriber cannot corrupt state. */
  function emit(event) {
    if (!event.at) event.at = clock();
    if (onEvent) { try { onEvent(event); } catch (_) { /* isolated */ } }
    return event;
  }

  function snapshot() {
    return {
      status: status,
      query: jsonSafe(query),
      context: jsonSafe(context),
      startedAt: startedAt,
      updatedAt: updatedAt,
      finishedAt: finishedAt,
      eventCount: eventCount,
      resultCount: resultCount,
      history: history.map(function (h) {
        return { event: h.event, from: h.from, to: h.to, at: h.at };
      })
    };
  }

  function normalizeEvent(event, payload) {
    if (event !== null && typeof event === 'object') {
      const rest = Object.assign({}, event);
      delete rest.type;
      const extra = (payload !== null && typeof payload === 'object') ? payload : {};
      return { name: String(event.type === undefined ? '' : event.type), data: Object.assign(rest, extra) };
    }
    let data = {};
    if (payload !== null && typeof payload === 'object') data = payload;
    else if (typeof payload === 'number') data = { count: payload };
    return { name: String(event === undefined ? '' : event), data: data };
  }

  function applyPayload(name, data, at, next) {
    if (name === EVENTS.START) {
      query = jsonSafe(data.query === undefined ? null : data.query);
      context = jsonSafe(data.context === undefined || data.context === null ? {} : data.context);
      startedAt = at;
      finishedAt = null;
      resultCount = 0;
    } else if (name === EVENTS.RESET) {
      query = null;
      context = {};
      startedAt = null;
      finishedAt = null;
      resultCount = 0;
    } else if (name === EVENTS.RESULT) {
      const n = Number(data.count);
      resultCount += Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
    }
    if (isTerminal(next)) finishedAt = at;
  }

  function transition(event, payload) {
    const normalized = normalizeEvent(event, payload);
    const name = normalized.name;
    const from = status;
    const next = TRANSITIONS[from] ? TRANSITIONS[from][name] : undefined;
    const at = clock();

    if (!next) {
      emit({
        type: 'transition-rejected', event: name, from: from, to: from,
        reason: 'ILLEGAL_TRANSITION', at: at
      });
      return { ok: false, reason: 'ILLEGAL_TRANSITION', from: from, to: from, event: name, at: at };
    }

    status = next;
    updatedAt = at;
    eventCount += 1;
    history.push({ event: name, from: from, to: next, at: at });
    if (history.length > maxHistory) history = history.slice(-maxHistory);
    applyPayload(name, normalized.data, at, next);

    emit({ type: 'transition', event: name, from: from, to: next, at: at, state: snapshot() });
    return { ok: true, from: from, to: next, event: name, at: at };
  }

  function start(q, ctx) {
    // ctx is projected to JSON-safe data; a live AbortSignal never enters state.
    return transition({ type: EVENTS.START, query: q, context: ctx });
  }

  function cancel() {
    if (status === STATES.CANCELLED) {
      return { ok: true, noop: true, from: status, to: status, event: EVENTS.CANCEL, at: clock() };
    }
    return transition(EVENTS.CANCEL);
  }

  function checkpoint() {
    return { version: CHECKPOINT_VERSION, snapshot: snapshot() };
  }

  /** Silent, faithful reconstruction: emits nothing, preserves all timestamps. */
  function restore(cp) {
    if (!cp || cp.version !== CHECKPOINT_VERSION || !cp.snapshot ||
        typeof cp.snapshot !== 'object') {
      return { ok: false, reason: 'INVALID_CHECKPOINT' };
    }
    const s = jsonSafe(cp.snapshot);
    if (!s || typeof s.status !== 'string' || !Object.prototype.hasOwnProperty.call(TRANSITIONS, s.status)) {
      return { ok: false, reason: 'INVALID_CHECKPOINT' };
    }
    const num = function (v, fallback) { return Number.isFinite(v) ? v : fallback; };
    status = s.status;
    query = s.query === undefined ? null : s.query;
    context = (s.context === undefined || s.context === null) ? {} : s.context;
    startedAt = s.startedAt === undefined ? null : s.startedAt;
    updatedAt = s.updatedAt === undefined ? null : s.updatedAt;
    finishedAt = s.finishedAt === undefined ? null : s.finishedAt;
    eventCount = num(s.eventCount, 0);
    resultCount = num(s.resultCount, 0);
    history = Array.isArray(s.history)
      ? s.history.filter(function (h) { return h && typeof h === 'object'; }).map(function (h) {
          return { event: h.event, from: h.from, to: h.to, at: h.at };
        })
      : [];
    return { ok: true, to: status };
  }

  return {
    start: start,
    transition: transition,
    state: snapshot,
    checkpoint: checkpoint,
    restore: restore,
    cancel: cancel
  };
}

module.exports = {
  createSearchWorkflow: createSearchWorkflow,
  STATES: STATES,
  EVENTS: EVENTS,
  TRANSITIONS: TRANSITIONS,
  TERMINAL_STATES: TERMINAL_STATES,
  CHECKPOINT_VERSION: CHECKPOINT_VERSION
};
