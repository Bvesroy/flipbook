// Phase timings and byte counters for one cloud document.
//
// The point of keeping these separate is that "opening a cloud PDF is slow" is
// four different measurements, and collapsing them hides which one is broken:
//
//   open        - resolving the descriptor (cache lookup, or probe round trip)
//   firstPage   - bytes and time until page 1 can be rasterised
//   bytes       - how much of the document actually crossed the network
//   cache       - how much was served from disk instead of the network
//
// Nothing here is a heuristic: every number is either a wall-clock interval or a
// count of bytes handed in by the transport.

function createStreamMetrics({ label = '', now = () => Date.now() } = {}) {
  const startedAt = now();
  const marks = Object.create(null);
  const counters = Object.create(null);
  const durations = Object.create(null);

  function mark(name) {
    if (marks[name] == null) marks[name] = now() - startedAt;
    return marks[name];
  }

  function count(name, amount = 1) {
    counters[name] = (counters[name] || 0) + amount;
    return counters[name];
  }

  function time(name, ms) {
    const entry = durations[name] || (durations[name] = { count: 0, total: 0, min: Infinity, max: 0 });
    entry.count++;
    entry.total += ms;
    entry.min = Math.min(entry.min, ms);
    entry.max = Math.max(entry.max, ms);
    return entry;
  }

  function snapshot(extra = {}) {
    const ms = now() - startedAt;
    return {
      label,
      elapsedMs: ms,
      marks: { ...marks },
      counters: { ...counters },
      timings: Object.fromEntries(
        Object.entries(durations).map(([k, v]) => [k, { ...v, avg: v.count ? v.total / v.count : 0 }])
      ),
      ...extra
    };
  }

  return { mark, count, time, snapshot, marks, counters, durations, startedAt };
}

module.exports = { createStreamMetrics };
