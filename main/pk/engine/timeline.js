/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: knowledge evolution timeline.

   This engine is an ORCHESTRATION LAYER. It never builds a second graph, a
   second store or a second RAG pipeline (CONTRACT.md §7 preamble). It merges:

     1. observations derived from the existing knowledge timeline
        (`services.knowledge.timeline` / `services.knowledge.timelinePoint`), and
     2. explicit rows the reader or a sibling engine wrote through
        `store.timeline.add` into `pk_timeline_events`.

   THE THREE CLOCKS ARE NEVER CONFLATED (CONTRACT.md §4, REUSE-MAP Feature 54)
   --------------------------------------------------------------------------
   Every event leaving this engine carries `actor` AND `timeBasis`, each one of
   `external-discovery`, `user-encounter`, `user-authored`:

     - external-discovery — an outside publication/discovery happened; the date
       belongs to the source, not to anything the reader did;
     - user-encounter    — the moment the item first appeared in this app;
     - user-authored     — the reader wrote or decided something.

   `pk_timeline_events` has an `actor` column but no `time_basis` column, so the
   authoritative basis is kept in the JSON `detail` cell (and in `actor`). When
   an older row has neither, the basis is inferred from its kind and the event
   is marked approximate instead of silently claiming a clock.

   No public method throws across IPC (CONTRACT.md §0 rule 8). Absence here is
   reported with a caveat (§0 rule 10): no dated row is not evidence that a
   discovery, a reading session or an idea never happened.
   ========================================================================== */

const defaultContracts = require('../contracts');

const CAVEATS = Object.freeze({
  inferred: 'Events without an explicit time basis are classified by their recorded kind; an external publication date is never shown as the moment you first saw the item.',
  unavailable: 'The existing knowledge timeline is unavailable in this build, so only events recorded here are shown.',
  failed: 'The existing knowledge timeline could not be read for this request; only recorded events are shown.',
  missing: 'Some kinds of activity have no recorded, dated events in this library; absence here is not evidence that they did not happen.',
  noExternal: 'No externally dated discoveries are recorded here; a date from a publication is never treated as a memory of reading it.'
});

/* Aliases accept the renderer's plural words, the contract's DEFAULTS word
   (`month`) and the explicit granularities named in the interface lock. */
const GRANULARITY_ALIASES = Object.freeze({
  day: 'daily', daily: 'daily', date: 'daily',
  week: 'weekly', weekly: 'weekly',
  month: 'monthly', monthly: 'monthly',
  year: 'long-term', yearly: 'long-term', longterm: 'long-term', 'long-term': 'long-term',
  all: 'long-term', none: 'long-term'
});

/** Kind → clock for legacy rows that carry no explicit time basis. */
const KIND_BASIS = Object.freeze({
  discovered: 'external-discovery',
  encountered: 'user-encounter',
  read: 'user-encounter',
  authored: 'user-authored',
  annotated: 'user-authored',
  'idea-captured': 'user-authored',
  'idea-progressed': 'user-authored',
  'project-started': 'user-authored',
  'project-milestone': 'user-authored',
  'claim-recorded': 'user-authored',
  'connection-found': 'user-authored',
  'profile-updated': 'user-authored'
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toList(value) {
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

function asString(value, fallback = '') {
  return value === undefined || value === null ? fallback : String(value);
}

/**
 * ISO week key `YYYY-Www` (Monday-based, ISO-8601 week numbering). contracts.js
 * supplies `dayKey` and `monthKey`; it has no week helper, so this is the only
 * locally defined bucket rule and it is derived from the same parsed instant.
 */
function weekKey(value, timestamp) {
  const iso = timestamp(value);
  if (!iso) return null;
  const date = new Date(iso);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const isoDay = target.getUTCDay() || 7; // Sunday (0) becomes 7
  target.setUTCDate(target.getUTCDate() + 4 - isoDay); // Thursday of this week
  const year = target.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((target.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${String(year).padStart(4, '0')}-W${String(week).padStart(2, '0')}`;
}

function granularityOf(value, fallback) {
  const key = String(value === undefined || value === null || value === '' ? fallback : value).toLowerCase();
  return GRANULARITY_ALIASES[key] || (GRANULARITY_ALIASES[String(fallback).toLowerCase()] || 'monthly');
}

/**
 * @param {object} ctx — { store, contracts, services, log }
 * @returns {{ createTimelineEngine: Function }} (factory shape required by §4)
 */
function createTimelineEngine(ctx = {}) {
  const supplied = isObject(ctx.contracts) ? ctx.contracts : {};
  const pick = (name) => (typeof supplied[name] === 'function' ? supplied[name] : defaultContracts[name]);

  const timestamp = pick('timestamp');
  const dayKey = pick('dayKey');
  const monthKey = pick('monthKey');
  const fold = pick('fold');
  const pkId = pick('pkId');
  const stableStringify = pick('stableStringify');
  const sanitizeText = pick('sanitizeText');
  const boundedList = pick('boundedList');
  const ok = pick('ok');
  const fail = pick('fail');

  const LIMITS = { ...defaultContracts.LIMITS, ...(isObject(supplied.LIMITS) ? supplied.LIMITS : {}) };
  const DEFAULTS = { ...defaultContracts.DEFAULTS, ...(isObject(supplied.DEFAULTS) ? supplied.DEFAULTS : {}) };
  const TIME_BASES = Array.isArray(supplied.TIME_BASES) ? supplied.TIME_BASES
    : Array.isArray(supplied.TIMELINE_ACTORS) ? supplied.TIMELINE_ACTORS
      : defaultContracts.TIMELINE_ACTORS;
  const TIMELINE_KINDS = Array.isArray(supplied.TIMELINE_KINDS) ? supplied.TIMELINE_KINDS
    : defaultContracts.TIMELINE_KINDS;

  const rawLog = typeof ctx.log === 'function' ? ctx.log : () => {};
  function log(message) {
    try { rawLog(`[pk:timeline] ${message}`); } catch (_) { /* logging must not break a read */ }
  }

  const store = isObject(ctx.store) ? ctx.store : {};
  const services = isObject(ctx.services) ? ctx.services : {};
  const knowledge = isObject(services.knowledge) ? services.knowledge : null;

  const EVENT_CAP = Number.isFinite(LIMITS.timelineEvents) && LIMITS.timelineEvents > 0
    ? Math.max(1, Math.floor(LIMITS.timelineEvents)) : 20000;
  const POINT_CAP = Number.isFinite(LIMITS.timelinePoints) && LIMITS.timelinePoints > 0
    ? Math.max(1, Math.floor(LIMITS.timelinePoints)) : 240;
  // The store clamps its own read ceiling; asking for the contract maximum is
  // still correct because the engine reports truncation from what it received.
  const readLimit = Math.min(EVENT_CAP, 10000);

  function isTimeBasis(value) {
    return TIME_BASES.indexOf(value) >= 0;
  }

  function inferTimeBasis(kind) {
    return KIND_BASIS[String(kind || '')] || 'user-authored';
  }

  /** A clock is never invented: it is explicit, or it is marked inferred. */
  function normaliseEvent(row, caveats) {
    const detail = isObject(row.detail) ? row.detail : {};
    const actorIn = asString(row.actor);
    const explicit = isTimeBasis(detail.timeBasis) ? detail.timeBasis
      : isTimeBasis(actorIn) ? actorIn : null;
    const inferred = !explicit;
    const timeBasis = explicit || inferTimeBasis(row.kind);
    if (inferred && caveats && caveats.indexOf(CAVEATS.inferred) < 0) caveats.push(CAVEATS.inferred);

    const ts = timestamp(row.ts);
    return {
      id: asString(row.id, pkId('kevent', stableStringify([row.kind, row.subject, row.ts, row.ref]))),
      ts,
      kind: asString(row.kind, 'authored'),
      // Both fields carry one of TIME_BASES; the original generic actor, when
      // there was one, survives in detail for provenance.
      actor: isTimeBasis(actorIn) ? actorIn : timeBasis,
      timeBasis,
      subject: asString(row.subject),
      ref: row.ref === undefined ? null : row.ref,
      bookId: row.bookId === undefined ? (row.book_id === undefined ? null : row.book_id) : row.bookId,
      label: asString(row.label),
      detail: {
        ...detail,
        timeBasis,
        ...(inferred ? { timeBasisInferred: true, originalActor: actorIn || null } : {})
      },
      source: asString(row.source, 'pk_timeline_events'),
      approximate: Boolean(detail.approximate) || inferred
    };
  }

  /**
   * Convert the existing knowledge timeline's monthly series into events. Only
   * rows the service actually produced are emitted: `newDocuments` carries a
   * real `firstSeenAt`, `newSubjects` carries a month bucket. Both are
   * user-encounter observations — never an external publication date.
   */
  function seriesToEvents(series, caveats) {
    const out = [];
    for (const point of boundedList(series, POINT_CAP)) {
      if (!isObject(point)) continue;
      const month = asString(point.month, monthKey(point.asOf) || null);
      const asOf = timestamp(point.asOf);

      for (const doc of boundedList(point.newDocuments, 200)) {
        if (!isObject(doc)) continue;
        // The document's own first-seen instant is the honest clock. When the
        // service only knows the month, the bucket boundary is marked approximate.
        const ts = timestamp(doc.firstSeenAt) || asOf;
        if (!ts) continue;
        const id = asString(doc.id);
        const isPaper = id.indexOf('paper:') === 0;
        out.push({
          id: pkId('kevent', stableStringify(['document', month, id, doc.firstSeenAt || null])),
          ts,
          kind: 'encountered',
          actor: 'user-encounter',
          timeBasis: 'user-encounter',
          subject: asString(doc.label, id),
          ref: id || null,
          bookId: id.indexOf('book:') === 0 ? id.slice(5) : null,
          label: `${isPaper ? 'Paper' : 'Book'} first seen in library`,
          detail: {
            timeBasis: 'user-encounter',
            source: 'knowledge.timeline',
            month,
            basis: asString(point.basis, null),
            firstSeenAt: doc.firstSeenAt || null,
            approximate: !doc.firstSeenAt
          },
          source: 'knowledge.timeline',
          approximate: !doc.firstSeenAt
        });
      }

      for (const subject of boundedList(point.newSubjects, 200)) {
        if (!isObject(subject)) continue;
        const slug = asString(subject.slug);
        if (!slug) continue;
        out.push({
          id: pkId('kevent', stableStringify(['subject', month, slug])),
          ts: asOf,
          kind: 'discovered',
          actor: 'user-encounter',
          timeBasis: 'user-encounter',
          subject: asString(subject.label, slug),
          ref: `subject:${slug}`,
          bookId: null,
          label: 'Concept first appeared in library',
          detail: {
            timeBasis: 'user-encounter',
            source: 'knowledge.timeline',
            month,
            basis: asString(point.basis, null),
            documents: Number(subject.documents) || 0,
            approximate: true
          },
          source: 'knowledge.timeline',
          approximate: true
        });
      }
    }
    return out;
  }

  /** Number of months the knowledge service should reconstruct for a range. */
  function monthsFor(from, to) {
    if (from && to) {
      const a = new Date(from);
      const b = new Date(to);
      const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + 1;
      if (months > 0) return Math.min(POINT_CAP, months);
    }
    const configured = Number(DEFAULTS.timelineMonths);
    return Math.min(POINT_CAP, Number.isFinite(configured) && configured > 0 ? configured : 36);
  }

  /** Resolve a project parameter to the set of ids that scope the timeline. */
  function projectIds(project) {
    if (project === undefined || project === null || project === '') return null;
    const ids = new Set();
    const projects = isObject(store.projects) ? store.projects : null;
    let id = null;
    if (isObject(project)) {
      id = project.id || project.projectId || project.project_id || null;
    } else {
      id = asString(project);
      if (projects && typeof projects.get === 'function') {
        const found = projects.get(id);
        if (isObject(found) && found.ok !== false && found.id) id = asString(found.id);
      }
      if (projects && typeof projects.list === 'function') {
        const rows = projects.list({ where: { title: id }, limit: 5 });
        if (Array.isArray(rows) && rows.length && rows[0].id) id = asString(rows[0].id);
      }
    }
    if (id) ids.add(id);
    if (projects && id && typeof projects.refsFor === 'function') {
      const refs = projects.refsFor(id);
      for (const ref of boundedList(refs, EVENT_CAP)) {
        if (isObject(ref) && ref.ref_id) ids.add(asString(ref.ref_id));
      }
    }
    // A plain string with no matching project row is still a useful ref filter.
    if (!ids.size && !isObject(project)) ids.add(asString(project));
    return ids.size ? ids : null;
  }

  function matchesScope(event, subjectNeedles, ids) {
    if (subjectNeedles.length) {
      const haystack = [event.subject, event.label, event.ref]
        .filter((value) => value !== null && value !== undefined)
        .map((value) => fold(value));
      if (!subjectNeedles.some((needle) => haystack.some((text) => text.indexOf(needle) >= 0))) return false;
    }
    if (ids) {
      const candidates = [event.ref, event.subject, event.bookId, event.ref ? `book:${event.bookId}` : null]
        .filter((value) => value !== null && value !== undefined)
        .map(asString);
      if (event.detail && event.detail.projectId) candidates.push(asString(event.detail.projectId));
      if (event.detail && Array.isArray(event.detail.projects)) {
        for (const item of event.detail.projects) candidates.push(asString(item));
      }
      if (!candidates.some((candidate) => ids.has(candidate) || ids.has(String(candidate).replace(/^book:/, '')))) return false;
    }
    return true;
  }

  /** Shared collector behind `get`, `point` and `range`. */
  function collectEvents(params) {
    const input = isObject(params) ? params : {};
    const caveats = [];
    const from = timestamp(input.from);
    const to = timestamp(input.to);
    const subjectNeedles = toList(input.subject !== undefined ? input.subject : input.subjects)
      .map((value) => fold(value)).filter(Boolean);
    const ids = projectIds(input.project !== undefined ? input.project : input.projects);

    // (1) Existing knowledge service — the source of dated library observations.
    let knowledgeEvents = [];
    if (knowledge && typeof knowledge.timeline === 'function') {
      try {
        const result = knowledge.timeline({
          months: monthsFor(from, to),
          ...(from ? { from } : {}),
          ...(to ? { to } : {})
        });
        if (result && result.ok !== false) {
          if (typeof result.caveat === 'string' && result.caveat) caveats.push(result.caveat);
          knowledgeEvents = seriesToEvents(result.series, caveats);
        } else {
          caveats.push(CAVEATS.failed);
          log('knowledge.timeline returned no result');
        }
      } catch (error) {
        caveats.push(CAVEATS.failed);
        log(`knowledge.timeline failed: ${error && error.message ? error.message : error}`);
      }
    } else {
      caveats.push(CAVEATS.unavailable);
    }

    // (2) Explicitly recorded events in the one shared SQLite handle.
    let recorded = [];
    if (store.timeline && typeof store.timeline.list === 'function') {
      try {
        const rows = store.timeline.list({ order: 'ts ASC, id ASC', limit: readLimit });
        if (Array.isArray(rows)) recorded = rows.map((row) => normaliseEvent(row, caveats));
        else if (rows && rows.ok === false) {
          caveats.push(`Recorded timeline events could not be read: ${rows.message}`);
        }
      } catch (error) {
        caveats.push('Recorded timeline events could not be read for this request.');
        log(`store.timeline.list failed: ${error && error.message ? error.message : error}`);
      }
    }

    // Explicit rows win over a derived observation of the same fact.
    const explicitKeys = new Set(recorded.map((event) =>
      `${event.kind}|${asString(event.ref)}|${asString(event.ts)}|${event.timeBasis}`));
    const merged = [];
    for (const event of [...recorded, ...knowledgeEvents]) {
      const key = `${event.kind}|${asString(event.ref)}|${asString(event.ts)}|${event.timeBasis}`;
      if (event.source === 'knowledge.timeline' && explicitKeys.has(key)) continue;
      if (from && (!event.ts || event.ts < from)) continue;
      if (to && (!event.ts || event.ts > to)) continue;
      if (!matchesScope(event, subjectNeedles, ids)) continue;
      merged.push(event);
    }
    merged.sort((a, b) => {
      if (a.ts && b.ts && a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
      if (!a.ts && b.ts) return 1;
      if (a.ts && !b.ts) return -1;
      return asString(a.id).localeCompare(asString(b.id));
    });

    const requested = Number(input.limit);
    const ceiling = Number.isFinite(requested) && requested > 0
      ? Math.min(EVENT_CAP, Math.floor(requested)) : EVENT_CAP;
    const truncated = merged.length > ceiling;
    const events = boundedList(merged, ceiling);

    const kindsPresent = new Set(events.map((event) => event.kind));
    if (!events.some((event) => event.timeBasis === 'external-discovery')) caveats.push(CAVEATS.noExternal);
    if (!kindsPresent.size) caveats.push(CAVEATS.missing);

    return { events, caveats, truncated, from, to };
  }

  function bucketFor(event, granularity) {
    switch (granularity) {
      case 'daily': return dayKey(event.ts);
      case 'weekly': return weekKey(event.ts, timestamp);
      case 'long-term': return event.ts ? asString(event.ts).slice(0, 4) || null : null;
      case 'monthly':
      default: return monthKey(event.ts);
    }
  }

  function safeGuard(name, handler) {
    return function guarded(params) {
      try {
        return handler(isObject(params) ? params : {});
      } catch (error) {
        log(`${name} failed: ${error && error.message ? error.message : error}`);
        return fail(error, `${name}-failed`);
      }
    };
  }

  /* ------------------------------------------------------------------- get */

  const get = safeGuard('get', (params) => {
    const granularity = granularityOf(params.granularity || params.bucket, DEFAULTS.timelineGranularity);
    const collected = collectEvents(params);
    const events = collected.events.map((event) => ({ ...event, bucket: bucketFor(event, granularity) }));
    return ok({
      events,
      granularity,
      from: collected.from || null,
      to: collected.to || null,
      count: events.length,
      truncated: collected.truncated,
      caveat: collected.caveats.join(' '),
      caveats: collected.caveats
    });
  });

  /* ----------------------------------------------------------------- point */

  const point = safeGuard('point', (params) => {
    const at = timestamp(params.at !== undefined ? params.at : (params.asOf !== undefined ? params.asOf : params.ts));
    if (!at) return fail('A valid `at` timestamp is required to revisit a point.', 'invalid-at');
    const caveats = [];

    let snapshot = null;
    let graph = null;
    if (knowledge && typeof knowledge.timelinePoint === 'function') {
      try {
        const result = knowledge.timelinePoint({
          ...(params.snapshotId ? { snapshotId: params.snapshotId } : {}),
          asOf: at,
          ...(params.month ? { month: params.month } : {})
        });
        if (result && result.ok !== false) {
          snapshot = result.snapshot || null;
          graph = result.graph || null;
          if (typeof result.message === 'string' && result.message) caveats.push(result.message);
        } else {
          caveats.push('No stored knowledge snapshot exists at that point; only recorded events are shown.');
        }
      } catch (error) {
        caveats.push('The stored knowledge snapshot could not be read at that point.');
        log(`knowledge.timelinePoint failed: ${error && error.message ? error.message : error}`);
      }
    } else {
      caveats.push('Knowledge snapshots are unavailable in this build; only recorded events are shown.');
    }

    // Everything recorded up to — and never after — the requested instant.
    const collected = collectEvents({ ...params, from: undefined, to: at });
    caveats.push(...collected.caveats.filter((item) => caveats.indexOf(item) < 0));
    return ok({
      at,
      events: collected.events,
      snapshot,
      graph,
      count: collected.events.length,
      truncated: collected.truncated,
      caveat: caveats.join(' '),
      caveats
    });
  });

  /* ---------------------------------------------------------------- record */

  const record = safeGuard('record', (params) => {
    const basisInput = params.timeBasis !== undefined ? params.timeBasis : params.actor;
    const detailInput = isObject(params.detail) ? params.detail : {};
    const timeBasis = isTimeBasis(basisInput) ? basisInput
      : isTimeBasis(detailInput.timeBasis) ? detailInput.timeBasis
        : isTimeBasis(params.actor) ? params.actor : null;
    if (!timeBasis) {
      return fail(`timeBasis must be one of ${TIME_BASES.join(', ')}.`, 'invalid-time-basis');
    }

    const subject = sanitizeText(params.subject !== undefined ? params.subject : params.label, 200);
    if (!subject) return fail('A non-empty `subject` is required.', 'missing-subject');

    const kindInput = params.kind === undefined || params.kind === null || params.kind === ''
      ? (timeBasis === 'external-discovery' ? 'discovered'
        : timeBasis === 'user-encounter' ? 'encountered' : 'authored')
      : asString(params.kind);
    const kind = sanitizeText(kindInput, 60) || 'authored';

    const ts = timestamp(params.ts !== undefined ? params.ts
      : (params.occurredAt !== undefined ? params.occurredAt : params.at))
      || new Date().toISOString();

    // Bounded, sanitised detail. `timeBasis` is repeated here because the
    // SQLite table's whitelist has no time_basis column: detail is the durable
    // copy, actor is the indexed copy, and neither can drift from the other.
    const detail = { ...detailInput, timeBasis };
    for (const [key, value] of Object.entries(detail)) {
      if (typeof value === 'string') detail[key] = sanitizeText(value, 2000);
      else if (Array.isArray(value)) detail[key] = boundedList(value, 50);
      else if (isObject(value)) detail[key] = sanitizeText(stableStringify(value), 2000);
    }

    if (!store.timeline || typeof store.timeline.add !== 'function') {
      return fail('The timeline store is unavailable in this build.', 'unavailable');
    }
    try {
      const added = store.timeline.add({
        ts,
        kind,
        subject,
        ref: params.ref === undefined ? null : params.ref,
        book_id: params.bookId === undefined
          ? (params.book_id === undefined ? null : params.book_id) : params.bookId,
        actor: timeBasis,
        timeBasis, // harmless on the real store (dropped by the column whitelist)
        label: sanitizeText(params.label !== undefined ? params.label : subject, 200),
        detail
      });
      if (!added || added.ok === false) return added;
      return ok({
        id: added.id,
        ts,
        kind,
        subject,
        actor: timeBasis,
        timeBasis,
        event: added.event || added.timelineEvent || added.timeline_event || null
      });
    } catch (error) {
      return fail(error, 'record-failed');
    }
  });

  /* ----------------------------------------------------------------- range */

  const range = safeGuard('range', (params) => {
    const granularity = granularityOf(params.granularity || params.bucket || params.unit, 'month');
    const collected = collectEvents(params); // day / week / month buckets
    const buckets = [];
    const index = new Map();
    for (const event of collected.events) {
      const key = bucketFor(event, granularity);
      if (!key) continue;
      let bucket = index.get(key);
      if (!bucket) {
        bucket = {
          key,
          label: key,
          count: 0,
          start: event.ts || null,
          end: event.ts || null,
          events: [],
          byTimeBasis: {
            'external-discovery': 0,
            'user-encounter': 0,
            'user-authored': 0
          },
          byKind: {}
        };
        index.set(key, bucket);
        buckets.push(bucket);
      }
      bucket.count += 1;
      if (event.ts && (!bucket.start || event.ts < bucket.start)) bucket.start = event.ts;
      if (event.ts && (!bucket.end || event.ts > bucket.end)) bucket.end = event.ts;
      if (bucket.byTimeBasis[event.timeBasis] !== undefined) bucket.byTimeBasis[event.timeBasis] += 1;
      bucket.byKind[event.kind] = (bucket.byKind[event.kind] || 0) + 1;
      bucket.events.push(event);
    }

    const truncated = collected.truncated || buckets.length > POINT_CAP;
    const kept = boundedList(buckets, POINT_CAP);
    for (const bucket of kept) bucket.events = boundedList(bucket.events, 200);
    kept.sort((a, b) => asString(a.key).localeCompare(asString(b.key)));

    const caveats = collected.caveats.slice();
    return ok({
      buckets: kept,
      points: kept,
      granularity,
      from: collected.from || null,
      to: collected.to || null,
      count: kept.reduce((total, bucket) => total + bucket.count, 0),
      truncated,
      caveat: caveats.join(' '),
      caveats
    });
  });

  return { get, point, record, range };
}

module.exports = { createTimelineEngine };
