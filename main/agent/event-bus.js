/**
 * main/agent/event-bus.js
 *
 * The agent-visible event stream.
 *
 * A tool call is a request/response; an event is everything that happens on its
 * own — an import finishing, an index run completing, a download failing. An
 * agent that has to poll the whole library to notice those is an agent burning
 * context. So every mutation in the gateway emits an event, events carry a
 * monotonic `seq`, and a subscriber that reconnects with `since: lastSeq` is
 * handed exactly what it missed.
 *
 * History is a bounded ring in memory plus an append-only JSONL file, so a
 * restart does not renumber the stream and a client that was away for a day can
 * still ask what happened.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_HISTORY = 5000;
const MAX_TAIL_BYTES = 4 * 1024 * 1024;

/** Does an event match a subscription filter? */
function matches(filter, event) {
  if (!filter) return true;
  if (Array.isArray(filter.types) && filter.types.length) {
    const hit = filter.types.some((type) => (type.endsWith('*') ? event.type.startsWith(type.slice(0, -1)) : event.type === type));
    if (!hit) return false;
  }
  if (filter.taskId && event.taskId !== filter.taskId) return false;
  if (filter.sessionId && event.sessionId !== filter.sessionId) return false;
  if (filter.source && event.source !== filter.source) return false;
  return true;
}

/**
 * @param {object} options
 * @param {string} options.dir         directory the event log is written to
 * @param {number} [options.maxHistory]
 * @param {(msg: string) => void} [options.log]
 */
function createEventBus({ dir, maxHistory = DEFAULT_HISTORY, log = () => {}, persist = true } = {}) {
  const file = path.join(dir, 'events.jsonl');
  const ring = [];
  let seq = 0;
  const subscribers = new Set();
  let closed = false;

  // A restart must not restart the numbering: read the tail, take the highest
  // seq, and keep the events an agent could still legitimately ask for.
  function load() {
    if (!persist) return;
    let text = '';
    try {
      const stat = fs.statSync(file);
      const start = Math.max(0, stat.size - MAX_TAIL_BYTES);
      const fd = fs.openSync(file, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - start);
        fs.readSync(fd, buffer, 0, buffer.length, start);
        text = buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[agent] event log unreadable: ${err.message}`);
      return;
    }
    const lines = text.split('\n');
    // The first line is probably a partial record when we started mid-file.
    const start = start0(text, lines);
    for (let i = start; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        if (!event || typeof event.seq !== 'number') continue;
        seq = Math.max(seq, event.seq);
        ring.push(event);
      } catch (_) {
        /* a torn final line is expected after a crash */
      }
    }
    while (ring.length > maxHistory) ring.shift();
  }

  function start0(text, lines) {
    // When the read began at byte 0 there is no partial head to drop.
    return text.length && lines.length && !text.startsWith('{') ? 1 : 0;
  }

  function append(event) {
    if (!persist) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(event)}\n`, 'utf8');
    } catch (err) {
      log(`[agent] could not persist event ${event.eventId}: ${err.message}`);
    }
  }

  load();

  /** Record one event and hand it to every matching subscriber. */
  function emit(type, payload = null, meta = {}) {
    if (closed) return null;
    seq += 1;
    const event = {
      eventId: `evt_${seq}`,
      seq,
      type: String(type),
      ts: new Date().toISOString(),
      taskId: meta.taskId || null,
      sessionId: meta.sessionId || null,
      source: meta.source || 'gateway',
      payload: payload == null ? null : payload
    };
    ring.push(event);
    while (ring.length > maxHistory) ring.shift();
    append(event);
    for (const sub of subscribers) {
      if (!matches(sub.filter, event)) continue;
      try {
        sub.onEvent(event);
      } catch (err) {
        log(`[agent] subscriber threw on ${event.type}: ${err.message}`);
      }
    }
    return event;
  }

  /**
   * Subscribe. `since` replays history first, which is what makes a reconnecting
   * agent's cursor meaningful.
   *
   * @returns {{ id: string, unsubscribe: () => void }}
   */
  function subscribe(filter = null, onEvent = () => {}, { since = null } = {}) {
    const sub = { id: `sub_${subscribers.size + 1}_${seq}`, filter, onEvent };
    subscribers.add(sub);
    if (since != null) {
      for (const event of history({ since, limit: maxHistory })) {
        if (matches(filter, event)) {
          try {
            onEvent(event);
          } catch (err) {
            log(`[agent] replay subscriber threw: ${err.message}`);
          }
        }
      }
    }
    return {
      id: sub.id,
      unsubscribe: () => {
        subscribers.delete(sub);
      }
    };
  }

  /** Events after `since`, oldest first. Used for missed-event recovery. */
  function history({ since = 0, limit = 200, filter = null, types = null } = {}) {
    const from = Number(since) || 0;
    const effective = types ? { ...(filter || {}), types } : filter;
    const out = [];
    for (const event of ring) {
      if (event.seq <= from) continue;
      if (!matches(effective, event)) continue;
      out.push(event);
      if (out.length >= Math.max(1, Number(limit) || 200)) break;
    }
    return out;
  }

  function lastSeq() {
    return seq;
  }

  function stats() {
    return {
      seq,
      retained: ring.length,
      maxHistory,
      subscribers: subscribers.size,
      persisted: persist,
      file: persist ? file : null,
      oldestRetained: ring.length ? ring[0].seq : null
    };
  }

  /** Resolve on the next event matching `predicate`; used by long-running ops. */
  function waitFor(type, { predicate = null, timeoutMs = 30000 } = {}) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const sub = subscribe({ types: [type] }, (event) => {
        if (predicate && !predicate(event)) return;
        cleanup();
        resolve(event);
      });
      const cleanup = () => {
        sub.unsubscribe();
        if (timer) clearTimeout(timer);
      };
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out waiting for ${type}`));
      }, Math.max(1, timeoutMs));
      if (timer.unref) timer.unref();
    });
  }

  function close() {
    closed = true;
    subscribers.clear();
  }

  return { emit, subscribe, history, lastSeq, stats, waitFor, close, file, matches };
}

module.exports = { createEventBus, matches, DEFAULT_HISTORY };
