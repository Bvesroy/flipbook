/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: two distinct timelines.

   This engine deliberately keeps two clocks apart:

     personal        timestamps written by this machine when the reader added a
                     book, wrote a note, discovered a concept, made a connection
                     or explored a subject. `date` is a local activity instant.

     subject_history curated historical dates stored as ki_events rows with an
                     explicit scope. `historicalDate` is a claim about the past
                     and always carries the precision of the curated record.

   A personal event never carries a historical date and a subject-history event
   never carries a local activity date. The two series are built from different
   tables by different collectors, so neither can leak into the other. Dates are
   never inferred: a year-only record stays a year, and an event without a
   trustworthy dated row is omitted rather than assigned a guessed year.
   ========================================================================== */

const DEFAULT_CONTRACTS = require('./contracts');

const SCOPE_PERSONAL = 'personal';
const SCOPE_SUBJECT = 'subject_history';
const PRECISIONS = new Set(['year', 'month', 'day']);

/** Clip a label without inventing text the row did not contain. */
function clip(value, max = 80) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function createKintelTimeline(context = {}) {
  const input = context && typeof context === 'object' ? context : {};
  const db = input.db && typeof input.db.prepare === 'function' ? input.db : null;
  const store = input.store && typeof input.store.listEvents === 'function' ? input.store : null;
  const contracts = input.contracts || DEFAULT_CONTRACTS;
  const log = (message) => {
    if (typeof input.log !== 'function') return;
    try { input.log(message); } catch (_) { /* diagnostics never break a read */ }
  };

  const timestamp = typeof contracts.timestamp === 'function' ? contracts.timestamp : (value) => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  };
  const monthKey = typeof contracts.monthKey === 'function' ? contracts.monthKey : (value) => {
    const iso = timestamp(value);
    return iso ? iso.slice(0, 7) : null;
  };
  const fold = typeof contracts.fold === 'function' ? contracts.fold : (value) => String(value || '').toLowerCase().trim();
  const slugify = typeof contracts.slugify === 'function' ? contracts.slugify : (value) => fold(value).replace(/\s+/g, '-');
  const limits = contracts.LIMITS || DEFAULT_CONTRACTS.LIMITS;
  const cap = Number.isFinite(Number(limits.timelineEvents)) && Number(limits.timelineEvents) > 0
    ? Math.floor(Number(limits.timelineEvents))
    : DEFAULT_CONTRACTS.LIMITS.timelineEvents;

  function bound(limit) {
    const value = Number(limit);
    if (!Number.isFinite(value) || value <= 0) return cap;
    return Math.max(1, Math.min(cap, Math.floor(value)));
  }

  function caveat() {
    return (contracts.CAVEATS && contracts.CAVEATS.timeline) || DEFAULT_CONTRACTS.CAVEATS.timeline;
  }

  /** Every payload names its scope and its clock, even on a failure path. */
  function envelope(scope, basis, extra) {
    return {
      ok: true,
      scope,
      dateBasis: basis,
      events: [],
      buckets: [],
      caveat: caveat(),
      ...(extra || {})
    };
  }

  function tableExists(name) {
    if (!db) return false;
    try {
      return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(String(name)));
    } catch (err) {
      log(`kintel timeline: could not probe ${name}: ${err && err.message ? err.message : err}`);
      return false;
    }
  }

  /** Read one bounded, optional table. A missing or broken table is not an error. */
  function rows(sql, params = []) {
    if (!db) return [];
    try {
      return db.prepare(sql).all(...params);
    } catch (err) {
      log(`kintel timeline: read failed: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  function evidence(kind, ref, date) {
    return [{ kind, ref: String(ref), value: date }];
  }

  // ------------------------------------------------------------- bucketing --

  /**
   * Continuous buckets from the earliest to the newest event key.
   *
   * `monthsBetween` owns the walk, so the timeline and the rest of the app use
   * the same definition of a month. A range longer than the contract cap keeps
   * the newest months: a chart of the last 240 months is useful, one that ends
   * twenty years ago is not. Empty months are returned explicitly so a gap in
   * the record is never drawn as a gap in the reader's activity.
   */
  function continuousBuckets(events, keyOf, granularity, limit) {
    const grouped = new Map();
    const keys = [];
    for (const event of events) {
      const key = keyOf(event);
      if (!key) continue;
      if (!grouped.has(key)) {
        grouped.set(key, []);
        keys.push(key);
      }
      grouped.get(key).push(event);
    }
    if (!keys.length) return [];
    keys.sort();

    const anchor = (key) => (granularity === 'year' ? `${key.slice(0, 4)}-01` : key);
    const monthList = typeof contracts.monthsBetween === 'function'
      ? contracts.monthsBetween(anchor(keys[0]), anchor(keys[keys.length - 1]))
      : [];
    let periods = granularity === 'year'
      ? monthList.filter((month) => month.endsWith('-01')).map((month) => month.slice(0, 4))
      : monthList;
    if (!periods.length) periods = keys.slice();
    if (periods.length > limit) periods = periods.slice(-limit);

    return periods.map((period) => {
      const members = grouped.get(period) || [];
      return { period, count: members.length, events: members, empty: members.length === 0 };
    });
  }

  // -------------------------------------------------------- personal series --

  /** Library rows that say when something was added or written on this machine. */
  function collectPersonal(limit) {
    const events = [];

    if (tableExists('books')) {
      for (const row of rows(
        'SELECT id, title, created_at FROM books WHERE created_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.created_at);
        if (!date) continue;
        events.push({
          id: `book-import:book:${row.id}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'book-import',
          label: String(row.title || `Book ${row.id}`),
          date,
          refId: `book:${row.id}`,
          evidence: evidence('books.created_at', row.id, date),
          source: 'library'
        });
      }
    }

    if (tableExists('ki_concepts')) {
      for (const row of rows(
        'SELECT slug, label, created_at FROM ki_concepts WHERE created_at IS NOT NULL ORDER BY created_at DESC, slug ASC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.created_at);
        if (!date) continue;
        events.push({
          id: `concept-discovery:concept:${row.slug}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'concept-discovery',
          label: `Concept discovered: ${clip(row.label || row.slug)}`,
          date,
          refId: `concept:${row.slug}`,
          evidence: evidence('ki_concepts.created_at', row.slug, date),
          source: 'local-extract'
        });
      }
    }

    if (tableExists('notes')) {
      for (const row of rows(
        'SELECT id, book_id, content, created_at FROM notes WHERE created_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.created_at);
        if (!date) continue;
        events.push({
          id: `note-created:note:${row.id}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'note-created',
          label: `Note: ${clip(row.content)}`,
          date,
          refId: `note:${row.id}`,
          evidence: evidence('notes.created_at', row.id, date),
          source: 'user'
        });
      }
    }

    if (tableExists('ki_edges')) {
      for (const row of rows(
        'SELECT id, from_id, to_id, kind, created_at FROM ki_edges WHERE created_at IS NOT NULL ORDER BY created_at DESC, id ASC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.created_at);
        if (!date) continue;
        events.push({
          id: `connection-created:edge:${row.id}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'connection-created',
          label: `Connection ${String(row.kind || 'related')}: ${row.from_id} → ${row.to_id}`,
          date,
          refId: `edge:${row.id}`,
          evidence: evidence('ki_edges.created_at', row.id, date),
          source: 'derived'
        });
      }
    }

    if (tableExists('knowledge_events')) {
      for (const row of rows(
        'SELECT id, kind, node_id, created_at FROM knowledge_events WHERE created_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.created_at);
        if (!date) continue;
        events.push({
          id: `subject-exploration:knowledge-event:${row.id}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'subject-exploration',
          label: `Subject exploration: ${String(row.kind || 'event')}`,
          date,
          refId: row.node_id == null ? `knowledge-event:${row.id}` : String(row.node_id),
          evidence: evidence('knowledge_events.created_at', row.id, date),
          source: 'reading'
        });
      }
    }

    if (tableExists('reading_history')) {
      for (const row of rows(
        'SELECT id, book_id, recorded_at, session_started_at FROM reading_history ORDER BY recorded_at DESC, id DESC LIMIT ?',
        [limit]
      )) {
        const date = timestamp(row.recorded_at || row.session_started_at);
        if (!date) continue;
        events.push({
          id: `subject-exploration:reading:${row.id}:${date}`,
          scope: SCOPE_PERSONAL,
          kind: 'subject-exploration',
          label: `Reading activity on book ${row.book_id}`,
          date,
          refId: `book:${row.book_id}`,
          evidence: evidence('reading_history.recorded_at', row.id, date),
          source: 'reading'
        });
      }
    }

    // A stable order, a stable tie-break and a hard cap. The id also dedupes a
    // row that would otherwise be emitted twice by overlapping sources.
    const seen = new Set();
    const unique = [];
    for (const event of events) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      unique.push(event);
    }
    unique.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
    return { events: unique.slice(0, limit), gathered: unique.length };
  }

  function personal(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const result = envelope(SCOPE_PERSONAL, 'local-activity');
    if (!db) return { ...result, ok: false, reason: 'no-database' };

    try {
      const limit = bound(opts.limit);
      const kinds = Array.isArray(opts.kinds) && opts.kinds.length ? new Set(opts.kinds.map(String)) : null;
      let collected;
      try {
        collected = collectPersonal(limit);
      } catch (err) {
        log(`kintel timeline: personal collection failed: ${err && err.message ? err.message : err}`);
        return { ...result, ok: false, reason: 'personal-unreadable', limit };
      }
      const filtered = kinds
        ? collected.events.filter((event) => kinds.has(event.kind))
        : collected.events;
      const events = filtered.slice(0, limit);
      const buckets = continuousBuckets(events, (event) => monthKey(event.date), 'month', limit);
      return {
        ...result,
        events,
        buckets,
        limit,
        truncated: collected.gathered > events.length,
        counts: {
          events: events.length,
          buckets: buckets.length,
          sources: [...new Set(events.map((event) => event.source))].sort()
        }
      };
    } catch (err) {
      log(`kintel timeline: personal failed: ${err && err.message ? err.message : err}`);
      return { ...result, ok: false, reason: 'personal-error', error: String(err && err.message || err) };
    }
  }

  // ---------------------------------------------------- subject history ----

  function normaliseSubject(subject, options = {}) {
    const raw = subject == null && options && options.subject != null ? options.subject : subject;
    if (raw == null) return null;
    const value = typeof raw === 'object'
      ? (raw.slug || raw.label || raw.id || '')
      : raw;
    const label = String(value == null ? '' : value).trim();
    if (!label) return null;
    return { label, slug: slugify(label), folded: fold(label) };
  }

  /**
   * Accept only a date whose text matches its declared precision.
   * `new Date('1953')` would silently become 1953-01-01; here a year stays a
   * year and a malformed month is rejected, never repaired.
   */
  function trustworthyDate(value, precision) {
    const text = String(value == null ? '' : value).trim();
    if (precision === 'year') return /^\d{4}$/.test(text) ? text : null;
    if (precision === 'month') return /^\d{4}-(0[1-9]|1[0-2])$/.test(text) ? text : null;
    const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(text);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
    return text;
  }

  function matchesSubject(row, target) {
    if (fold(row.label || '').includes(target.folded)) return true;
    const ref = String(row.refId || '');
    const at = ref.indexOf(':');
    const value = at > 0 ? ref.slice(at + 1) : ref;
    const refFolded = fold(value);
    return Boolean(refFolded) && refFolded.includes(target.folded);
  }

  /** Can the refId actually open a row? Reported, never assumed. */
  function navigable(refId) {
    if (refId == null || refId === '') return false;
    const text = String(refId);
    const at = text.indexOf(':');
    const kind = at > 0 ? text.slice(0, at) : 'book';
    const ref = at > 0 ? text.slice(at + 1) : text;
    try {
      if (kind === 'book') {
        return Boolean(db && db.prepare('SELECT 1 FROM books WHERE id = ?').get(Number(ref) || ref));
      }
      if (kind === 'concept' || kind === 'subject') {
        return Boolean(store && typeof store.getConcept === 'function' && store.getConcept(ref));
      }
      if (kind === 'paper') {
        return Boolean(db && db.prepare('SELECT 1 FROM research_papers WHERE canonical_key = ?').get(ref));
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /** One granularity for the whole series: a year-only claim never gains a month. */
  function subjectBuckets(events, limit) {
    const yearSeries = events.some((event) => event.datePrecision === 'year');
    const keyOf = (event) => (yearSeries
      ? event.historicalDate.slice(0, 4)
      : monthKey(`${event.historicalDate}${event.datePrecision === 'month' ? '-01' : ''}`));
    return continuousBuckets(events, keyOf, yearSeries ? 'year' : 'month', limit);
  }

  function subjectHistory(subject, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const result = envelope(SCOPE_SUBJECT, 'curated-historical');
    if (!store) return { ...result, ok: false, reason: 'no-store' };

    const target = normaliseSubject(subject, opts);
    if (!target) return { ...result, ok: false, reason: 'missing-subject' };

    try {
      const limit = bound(opts.limit);
      // Ask for more rows than we will return because subject filtering and
      // precision validation happen here. The store's own cap still applies.
      let rowsFromStore;
      try {
        // Read more than the caller's cap so `truncated` is a measured fact,
        // not a flag that can never become true. Both numbers stay bounded.
        rowsFromStore = store.listEvents({ scope: SCOPE_SUBJECT, limit: Math.min(500, cap) });
      } catch (err) {
        log(`kintel timeline: subject events unreadable: ${err && err.message ? err.message : err}`);
        return { ...result, ok: false, reason: 'events-unreadable', subject: target, limit };
      }

      const dated = [];
      const seen = new Set();
      for (const row of rowsFromStore || []) {
        // Scope is rechecked here even though the store filters it: only a
        // subject_history row can ever enter a historical series.
        if (!row || row.scope !== SCOPE_SUBJECT) continue;
        if (!matchesSubject(row, target)) continue;
        const precision = String(row.datePrecision || 'unknown');
        if (!PRECISIONS.has(precision)) continue;
        const historicalDate = trustworthyDate(row.historicalDate, precision);
        if (!historicalDate) continue;
        const id = row.id == null
          ? `subject:${target.slug}:${historicalDate}:${precision}`
          : String(row.id);
        if (seen.has(id)) continue;
        seen.add(id);
        const refId = row.refId == null ? null : String(row.refId);
        dated.push({
          id,
          scope: SCOPE_SUBJECT,
          kind: String(row.kind || 'historical-event'),
          label: String(row.label || ''),
          historicalDate,
          datePrecision: precision,
          refId,
          navigable: navigable(refId),
          source: String(row.source || 'subject-history'),
          evidence: Array.isArray(row.evidence) ? row.evidence : []
        });
      }

      dated.sort((a, b) => a.historicalDate.localeCompare(b.historicalDate)
        || a.datePrecision.localeCompare(b.datePrecision)
        || a.id.localeCompare(b.id));
      const events = dated.slice(0, limit);
      const buckets = subjectBuckets(events, limit);
      const final = {
        ...result,
        subject: target,
        events,
        buckets,
        limit,
        truncated: dated.length > events.length,
        counts: { events: events.length, buckets: buckets.length }
      };
      if (!events.length) {
        final.reason = 'no-dated-events';
        final.emptyReason = 'no-dated-events';
      }
      return final;
    } catch (err) {
      log(`kintel timeline: subjectHistory failed: ${err && err.message ? err.message : err}`);
      return { ...result, ok: false, reason: 'subject-error', error: String(err && err.message || err) };
    }
  }

  return { personal, subjectHistory };
}

module.exports = { createKintelTimeline };
