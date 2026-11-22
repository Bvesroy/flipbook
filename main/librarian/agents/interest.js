/* ============================================================================
   Research Librarian: the research-interest agent.

   Interests are inferred from *engagement*, not from imports. Opening a paper
   once is not an interest; returning to it, annotating it, finishing it and
   reading in the same subject repeatedly is. The weights below are intentionally
   boring and inspectable, and every interest row keeps the evidence that
   produced it so the dashboard can explain itself.

   Trend compares the recent half of the window with the earlier half. A subject
   that appears for the first time this month is "emerging"; one that was heavy
   and has gone quiet is "declining". Neither is a judgement about the reader —
   the wording in the interface stays descriptive.

   The optional model pass only writes a short observation. It never changes the
   weights, and it is never asked to infer personal traits from reading material.
   ========================================================================== */

const { interestMessages } = require('../prompts');
const { normalizeInterests } = require('../validate');
const { ERROR, LIMITS, PROMPT_VERSION } = require('../contracts');

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgoIso(days, now) {
  return new Date(now - days * DAY_MS).toISOString();
}

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function engagementFor(db, book, { windowStart, now }) {
  const id = book.id || book.bookId;

  // Feature 05 owns reading analytics. `reading_history` is a navigation log,
  // not a measure of reading: an accidental open and an hour with a paper look
  // identical there. Prefer the durable document aggregate, and fall back to
  // the navigation log only for a library that predates the tracker.
  let activeMs = 0;
  let sessionCount = 0;
  let lastRead = null;
  let progressPercent = null;
  let hasAnalytics = false;
  try {
    const row = db.prepare(`
      SELECT total_active_ms, session_count, last_read_at, progress_percent
      FROM reading_document_stats WHERE book_id = ?
    `).get(id);
    if (row) {
      hasAnalytics = true;
      activeMs = Math.max(0, Number(row.total_active_ms) || 0);
      sessionCount = Math.max(0, Number(row.session_count) || 0);
      lastRead = row.last_read_at || null;
      progressPercent = Number.isFinite(Number(row.progress_percent)) ? Number(row.progress_percent) / 100 : null;
    }
  } catch (err) {
    hasAnalytics = false;
  }

  let opens = sessionCount;
  let lastOpen = lastRead;
  if (!hasAnalytics) {
    // Legacy path. This is the only place the librarian reads a navigation log,
    // and it is used only when no analytics row exists for the book.
    try {
      const rows = db.prepare('SELECT recorded_at FROM reading_history WHERE book_id = ? AND recorded_at >= ?').all(id, windowStart);
      opens = rows.length;
      lastOpen = rows.length ? rows[rows.length - 1].recorded_at : null;
    } catch (err) {
      opens = 0;
    }
    const lastOpened = book.last_opened_at || book.lastOpenedAt || null;
    if (!opens && lastOpened) {
      if (lastOpened >= windowStart) {
        opens = 1;
        lastOpen = lastOpened;
      }
    }
  }
  let annotations = 0;
  let notes = 0;
  try {
    annotations = db.prepare('SELECT COUNT(*) AS n FROM annotations WHERE book_id = ?').get(id).n;
  } catch (err) {
    annotations = 0;
  }
  try {
    notes = db.prepare('SELECT COUNT(*) AS n FROM notes WHERE book_id = ? AND created_at >= ?').get(id, windowStart).n;
  } catch (err) {
    notes = 0;
  }
  if (lastOpen) {
    const parsed = Date.parse(lastOpen);
    if (Number.isFinite(parsed)) lastOpen = new Date(parsed).toISOString();
  }
  const pages = Number(book.page_count || book.pageCount) || 0;
  const page = Number(book.last_page || book.lastPage) || 0;
  const progress = progressPercent !== null
    ? clamp01(progressPercent)
    : pages > 0 ? clamp01(page / pages) : 0;
  const ageDays = lastOpen ? (now - Date.parse(lastOpen)) / DAY_MS : null;
  const recency = ageDays === null ? 0 : Math.max(0, 1 - ageDays / 60);
  const activeMinutes = activeMs / 60000;

  // Time at the desk is the strongest honest signal we have. Navigation opens
  // stay in the formula only for libraries without analytics rows.
  const engagement = hasAnalytics
    ? clamp01(
      0.24 * Math.min(1, Math.log1p(activeMinutes) / Math.log(31))
      + 0.16 * Math.min(1, Math.log1p(sessionCount) / Math.log(6))
      + 0.24 * Math.min(1, annotations / 5)
      + 0.12 * Math.min(1, notes / 3)
      + 0.16 * progress
      + 0.08 * recency
    )
    : clamp01(
      0.3 * Math.min(1, Math.log1p(opens) / Math.log(6))
      + 0.28 * Math.min(1, annotations / 5)
      + 0.12 * Math.min(1, notes / 3)
      + 0.2 * progress
      + 0.1 * recency
    );
  return { opens, annotations, notes, progress, recency, engagement, lastOpen, activeMinutes, hasAnalytics };
}

/**
 * Recompute interest rows.
 *
 * @param {object} options
 * @param {object} options.db
 * @param {object[]} options.documents rows from librarian_documents joined with books
 * @param {number} [options.windowDays]
 * @param {number} [options.now]
 */
function computeInterests({ db, documents = [], windowDays = LIMITS.interestWindowDays, now = Date.now() } = {}) {
  const windowStart = daysAgoIso(windowDays, now);
  const midpoint = daysAgoIso(windowDays / 2, now);
  const bySubject = new Map();

  const touch = (label, kind) => {
    const key = `${kind}|${String(label).toLowerCase()}`;
    if (!bySubject.has(key)) {
      bySubject.set(key, {
        label,
        kind,
        weight: 0,
        recent: 0,
        earlier: 0,
        documentCount: 0,
        engagement: 0,
        evidence: [],
        lastDocumentedAt: null
      });
    }
    return bySubject.get(key);
  };

  for (const doc of documents) {
    const subject = doc.primarySubject;
    if (!subject) continue;
    const book = doc.book || doc;
    const signal = engagementFor(db, book, { windowStart, now });
    if (signal.engagement <= 0) continue;
    const confidence = Math.max(0.2, Number(doc.confidence) || 0.4);
    const contribution = signal.engagement * confidence;

    const entry = touch(subject, 'subject');
    entry.documentCount += 1;
    entry.engagement += signal.engagement;
    entry.weight += contribution;
    if (signal.lastOpen && signal.lastOpen >= midpoint) entry.recent += contribution;
    else entry.earlier += contribution;
    if (!entry.lastDocumentedAt || (doc.processedAt && doc.processedAt > entry.lastDocumentedAt)) {
      entry.lastDocumentedAt = doc.processedAt || entry.lastDocumentedAt;
    }
    if (entry.evidence.length < 6) {
      entry.evidence.push({
        bookId: doc.bookId,
        title: doc.title,
        opens: signal.opens,
        activeMinutes: Number(signal.activeMinutes.toFixed(1)),
        source: signal.hasAnalytics ? 'reading_document_stats' : 'reading_history',
        annotations: signal.annotations,
        notes: signal.notes,
        progress: Number(signal.progress.toFixed(2)),
        engagement: Number(signal.engagement.toFixed(2))
      });
    }

    // A secondary subject contributes less: the document is *about* its primary
    // subject, and a passing mention should not become a research interest.
    for (const secondary of doc.secondarySubjects || []) {
      const label = secondary && (secondary.label || secondary);
      if (!label) continue;
      const sub = touch(label, 'subject');
      sub.documentCount += 1;
      sub.engagement += signal.engagement * 0.4;
      sub.weight += contribution * 0.4;
      if (signal.lastOpen && signal.lastOpen >= midpoint) sub.recent += contribution * 0.4;
      else sub.earlier += contribution * 0.4;
    }
  }

  const total = [...bySubject.values()].reduce((sum, entry) => sum + entry.weight, 0) || 1;
  const results = [];
  for (const entry of bySubject.values()) {
    const weight = Math.min(1, entry.weight / Math.max(1, Math.sqrt(total)));
    if (weight < 0.08) continue;
    const recent = entry.recent;
    const earlier = entry.earlier;
    let trend = 'steady';
    if (recent > 0.05 && earlier < 0.03) trend = 'emerging';
    else if (recent > earlier * 1.5 && recent - earlier > 0.03) trend = 'rising';
    else if (earlier > recent * 1.5 && earlier - recent > 0.03) trend = 'declining';
    results.push({
      label: entry.label,
      kind: entry.kind,
      weight: Number(weight.toFixed(4)),
      trend,
      documentCount: entry.documentCount,
      engagement: Number(entry.engagement.toFixed(3)),
      evidence: entry.evidence,
      lastDocumentedAt: entry.lastDocumentedAt
    });
  }
  return results.sort((a, b) => b.weight - a.weight).slice(0, 24);
}

function persistInterests(db, interests, { now = Date.now() } = {}) {
  const stamp = new Date(now).toISOString();
  const upsert = db.prepare(`
    INSERT INTO librarian_interests (label, kind, weight, trend, evidence, document_count, engagement, last_documented_at, updated_at)
    VALUES (@label, @kind, @weight, @trend, @evidence, @documentCount, @engagement, @lastDocumentedAt, @updatedAt)
    ON CONFLICT(label) DO UPDATE SET
      kind = excluded.kind,
      weight = excluded.weight,
      trend = excluded.trend,
      evidence = excluded.evidence,
      document_count = excluded.document_count,
      engagement = excluded.engagement,
      last_documented_at = excluded.last_documented_at,
      updated_at = excluded.updated_at
  `);
  const run = db.transaction((rows) => {
    for (const row of rows) {
      upsert.run({
        label: row.label,
        kind: row.kind,
        weight: row.weight,
        trend: row.trend,
        evidence: JSON.stringify(row.evidence || []),
        documentCount: row.documentCount,
        engagement: row.engagement,
        lastDocumentedAt: row.lastDocumentedAt,
        updatedAt: stamp
      });
    }
    const keep = rows.map((row) => row.label);
    if (keep.length) {
      const placeholders = keep.map(() => '?').join(', ');
      db.prepare(`DELETE FROM librarian_interests WHERE label NOT IN (${placeholders})`).run(...keep);
    } else {
      db.prepare('DELETE FROM librarian_interests').run();
    }
  });
  run(interests);
  return interests.length;
}

function profileForPrompt(interests) {
  return {
    window: 'recent reading activity, weighted by sustained engagement',
    subjects: interests.slice(0, 12).map((entry) => ({
      label: entry.label,
      trend: entry.trend,
      weight: entry.weight,
      documents: entry.documentCount,
      engagement: entry.engagement
    }))
  };
}

function createInterestAgent({ gateway, getSettings, logger = () => {} } = {}) {
  async function run({ db, documents, signal = null, now = Date.now(), allowModel = true } = {}) {
    const settings = getSettings();
    const interests = computeInterests({ db, documents, windowDays: LIMITS.interestWindowDays, now });
    let observation = null;
    let provider = 'local';
    let model = 'rules';
    if (allowModel && settings.enabledAgents.interest && interests.length >= 2) {
      try {
        const result = await gateway.chat({
          task: 'interests',
          tier: 'deep',
          messages: interestMessages(profileForPrompt(interests)),
          signal,
          contentHash: `${interests.map((entry) => entry.label).join('|')}`,
          json: true,
          maxTokens: 700,
          cacheOptions: { schema: 'interests-v1', labels: interests.map((entry) => entry.label) }
        });
        const normalized = normalizeInterests(result.json);
        observation = normalized;
        provider = result.providerId;
        model = result.model;
      } catch (err) {
        if (err && err.code === ERROR.CANCELLED) throw err;
        logger(`interest narrative skipped: ${err && err.message}`);
      }
    }
    persistInterests(db, interests, { now });
    return {
      interests,
      observation,
      provider,
      model,
      promptVersion: PROMPT_VERSION,
      computedAt: new Date(now).toISOString()
    };
  }

  return { run, computeInterests };
}

module.exports = { createInterestAgent, computeInterests, persistInterests, engagementFor, profileForPrompt };
