'use strict';

// Typed event emitter. createBus() -> { emit(event, payload), on(type, fn), off(type, fn), clear() }
// Listener faults are isolated so one bad subscriber cannot break a search broadcast.

function createBus() {
  const listeners = new Map();

  function off(type, fn) {
    if (fn === undefined) { listeners.delete(type); return; }
    const set = listeners.get(type);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) listeners.delete(type);
  }

  function on(type, fn) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    let set = listeners.get(type);
    if (!set) { set = new Set(); listeners.set(type, set); }
    set.add(fn);
    let active = true;
    return function unsubscribe() {
      if (!active) return;
      active = false;
      off(type, fn);
    };
  }

  function emit(event, payload) {
    const isObject = event !== null && typeof event === 'object';
    const type = isObject ? event.type : event;
    const data = isObject && payload === undefined ? event : payload;
    const set = listeners.get(type);
    if (!set || set.size === 0) return 0;
    let count = 0;
    // Snapshot: a listener may subscribe or unsubscribe during dispatch.
    for (const fn of Array.from(set)) {
      count++;
      try { fn(data, event); } catch (_) { /* listener isolation */ }
    }
    return count;
  }

  function clear() { listeners.clear(); }

  return { emit, on, off, clear };
}

module.exports = { createBus };
