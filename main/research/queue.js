/* ============================================================================
   Research Discovery: the reading queue.

   A queue entry is a reference to a catalogue paper plus a snapshot of the
   display fields at save time. The snapshot matters: "save for later" written on
   a recommendation must still render when the API that produced it is offline or
   the row's source record has been superseded. The catalogue row is the source
   of truth for *content*; the snapshot is what the queue row shows.

   Statuses are the reader's own pipeline: to-read → reading → read. 'later' is
   the light-touch archive. Nothing here ever marks a paper read on the user's
   behalf.
   ========================================================================== */

const { QUEUE_STATUSES, QUEUE_STATUS_IDS, DEFAULT_RESULT_LIMIT } = require('./constants');

function snapshotOf(paper) {
  return {
    canonicalKey: paper.canonicalKey,
    title: paper.title,
    authors: (paper.authors || []).slice(0, 12),
    year: paper.year,
    venue: paper.venue || null,
    doi: paper.doi || null,
    arxivId: paper.arxivId || null,
    isOpenAccess: Boolean(paper.isOpenAccess),
    pdfUrl: paper.pdfUrl || null,
    landingUrl: paper.landingUrl || null,
    abstract: paper.abstract ? String(paper.abstract).slice(0, 400) : null,
    relevancePercent: paper.relevance ? paper.relevance.percent : null,
    reasons: paper.relevance ? paper.relevance.reasons.slice(0, 3) : [],
    domains: (paper.domains || []).slice(0, 4)
  };
}

/**
 * @param {object} options
 * @param {object} options.store
 * @param {Function} [options.log]
 */
function createReadingQueue(options = {}) {
  const store = options.store;
  const log = typeof options.log === 'function' ? options.log : () => {};

  // QUEUE_STATUSES is a list of {id,label,terminal} records. Checking membership
  // against the records made every status change fail as 'unknown-status', so the
  // validation set is built from the ids (with a fallback for a bare list).
  const VALID = new Set(QUEUE_STATUS_IDS || QUEUE_STATUSES.map((entry) => (entry && entry.id) || entry));

  /**
   * Add a paper to the queue.
   *
   * Returns `{ ok, existing, entry }`. `existing: true` when the paper is
   * already queued — the caller asks the user whether to keep the old note or
   * replace it rather than silently clobbering a note they may have written.
   */
  function add(paper, context = {}) {
    if (!paper || !paper.canonicalKey) return { ok: false, reason: 'no-key' };
    const previous = store.researchQueueGet(paper.canonicalKey);
    if (previous) {
      log(`queue add for already-queued ${paper.canonicalKey}`);
      return { ok: true, existing: true, entry: { ...previous }, reason: previous.note ? 'kept-note' : 'existing' };
    }

    store.upsertResearchPaper(paper);
    store.upsertResearchQueue({
      canonicalKey: paper.canonicalKey,
      status: context.status || 'to-read',
      priority: Number.isFinite(Number(context.priority)) ? Number(context.priority) : 1,
      note: context.note || null,
      bookId: context.bookId || null,
      snapshot: snapshotOf(paper)
    });
    store.researchLogEvent('queue.add', { canonicalKey: paper.canonicalKey, query: context.reason || null });
    return { ok: true, existing: false, entry: store.researchQueueGet(paper.canonicalKey) };
  }

  /**
   * Add several papers, used by "save these recommendations".
   *
   * Reports per-paper outcomes so the UI can say "6 saved, 2 already there".
   *
   * @param {object[]} papers
   * @param {object} [context]
   */
  function addMany(papers, context = {}) {
    const accepted = [];
    const skipped = [];
    for (const paper of Array.isArray(papers) ? papers : []) {
      const result = add(paper, context);
      if (result.ok && !result.existing) accepted.push(result.entry);
      else skipped.push({ canonicalKey: paper && paper.canonicalKey, reason: (result && result.reason) || 'existing' });
    }
    return { ok: true, added: accepted.length, skipped: skipped.length, accepted, skipped };
  }

  /** Full list, newest first, optionally by status. */
  function list(status = null, limit = 200) {
    return store.researchQueueList(status, limit);
  }

  /**
   * Update status / note / priority.
   *
   * Status transitions are explicit keys, so `status` is validated against
   * QUEUE_STATUSES and never free-form. `note` and `priority` can be updated
   * without touching status.
   */
  function update(canonicalKey, changes = {}) {
    const current = store.researchQueueGet(canonicalKey);
    if (!current) return { ok: false, reason: 'not-in-queue' };
    const status = changes.status || current.status;
    if (!VALID.has(status)) return { ok: false, reason: 'unknown-status' };

    store.upsertResearchQueue({
      canonicalKey,
      status,
      priority: Number.isFinite(Number(changes.priority)) ? Number(changes.priority) : current.priority,
      note: Object.prototype.hasOwnProperty.call(changes, 'note') ? changes.note : current.note,
      snapshot: current.snapshot
    });
    if (changes.status && changes.status !== current.status) {
      store.researchLogEvent('queue.status', { canonicalKey, payload: { from: current.status, to: changes.status } });
    }
    return { ok: true, entry: store.researchQueueGet(canonicalKey) };
  }

  function remove(canonicalKey) {
    const removed = store.researchQueueRemove(canonicalKey);
    if (removed) store.researchLogEvent('queue.remove', { canonicalKey });
    return { ok: true, removed };
  }

  /** The next paper to actually sit down with. */
  function nextUp(limit = 8) {
    const entries = store.researchQueueList('to-read', limit);
    const reading = store.researchQueueList('reading', limit);
    return { next: entries[0] || null, toRead: entries, currentlyReading: reading };
  }

  function stats() {
    const all = store.researchQueueList(null, 500);
    const byStatus = {};
    for (const entry of all) byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
    return { total: all.length, byStatus };
  }

  return { add, addMany, list, update, remove, nextUp, stats, snapshotOf, statuses: () => ([...VALID]) };
}

module.exports = { createReadingQueue, snapshotOf };