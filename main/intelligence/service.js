// main/intelligence/service.js
//
// Orchestration for the analytics dashboard. One snapshot is built from one
// consistent read of the database and cached briefly, so the ten widgets on the
// dashboard cost one aggregation instead of ten.
//
// Nothing in this service writes library tables. The only writes are quiz rows
// in intelligence_*, performed by quiz.js.
'use strict';

const { ensureIntelligenceSchema } = require('./schema');
const { readingModel, readingSource, dayDetail, hasTable } = require('./reading');
const { buildCatalog, catalogStats, createHighlightReader } = require('./catalog');
const {
  resolveRange,
  totalsFor,
  buildDaily,
  aggregateBuckets,
  subjectTimeline,
  discoverNewTopics,
  buildMilestones,
  engagementFor,
  buildHeatmap,
  filterModels,
  perBookWindow
} = require('./metrics');
const { analyzeInterests, topicDistribution } = require('./interests');
const { buildInsights, summarize } = require('./insights');
const { buildRecommendations } = require('./recommendations');
const quiz = require('./quiz');
const { dayKey, addDays, round, slug } = require('./util');

const CACHE_TTL_MS = 25 * 1000;

function createIntelligenceService({ store, booksDir, log = () => {} } = {}) {
  if (!store || typeof store.getDb !== 'function') throw new Error('intelligence service needs a store with getDb()');
  const db = store.getDb();
  ensureIntelligenceSchema(db, { log });
  const highlightReader = createHighlightReader(booksDir);
  const cache = new Map();
  let lastBuildMs = null;

  function earliestActivity() {
    let row = null;
    try {
      row = db.prepare(`
        SELECT MIN(created_at) AS created, MIN(last_opened_at) AS opened FROM books
      `).get();
    } catch (_) {
      row = null;
    }
    const values = [row && row.created, row && row.opened].filter(Boolean);
    if (!values.length) return null;
    return values.sort()[0];
  }

  function rangeFor(options = {}) {
    return resolveRange(options.range || '90d', { earliest: earliestActivity() });
  }

  function subjectOptions(models) {
    const map = new Map();
    for (const model of models) {
      for (const tag of model.disciplines) {
        const key = slug(tag.label);
        if (!key) continue;
        const entry = map.get(key) || { id: `discipline:${key}`, label: tag.label, documentCount: 0 };
        entry.documentCount += 1;
        map.set(key, entry);
      }
    }
    return [...map.values()].sort((a, b) => b.documentCount - a.documentCount || a.label.localeCompare(b.label));
  }

  function build(options = {}) {
    const started = Date.now();
    const range = rangeFor(options);
    const subject = options.subject && String(options.subject).trim() ? String(options.subject).trim() : null;

    // One authority for the whole snapshot, so the current window, the
    // comparison window and the heatmap cannot come from different stores.
    const source = readingSource(db);
    const reading = readingModel(db, { from: range.from, to: range.to, source });
    const priorReading = readingModel(db, { from: range.prevFrom, to: range.prevTo, source });
    const today = new Date();
    const heatFrom = dayKey(addDays(today, -364));
    // A 12-month window is reused as-is when the selected range already covers it.
    const readingYear = heatFrom >= range.from && dayKey(today) <= range.to
      ? reading
      : readingModel(db, { from: heatFrom, to: dayKey(today), source });

    const allModels = buildCatalog(db, { reading, booksDir, highlightReader });
    const models = filterModels(allModels, { subject });

    const currentByBook = perBookWindow(reading, range.from, range.to);
    const priorByBook = perBookWindow(priorReading, range.prevFrom, range.prevTo);
    const interests = analyzeInterests(models, { currentByBook, priorByBook });
    const totals = totalsFor(models, reading, range, { subject, priorReading, priorRange: {
      from: range.prevFrom,
      to: range.prevTo
    } });
    // totalsFor sums reading minutes from the scoped models, so the prior figure
    // is already comparable with the current one.
    const daily = buildDaily(range, reading, models);
    const newTopics = discoverNewTopics(models, range);
    const engagement = engagementFor(models, reading, totals);
    const quizStats = quiz.quizHistory(db, { limit: 6 });
    const milestones = buildMilestones(models, reading, { quizStats: quizStats.totals });
    const insights = buildInsights({
      models,
      interests,
      totals,
      engagement,
      newTopics,
      reading,
      range
    });
    const recommendations = buildRecommendations({ db, models, interests, totals, insights, range });
    const heatmap = buildHeatmap(readingYear);
    const weekBuckets = aggregateBuckets(daily.slice(-84), 'week');
    const monthBuckets = aggregateBuckets(daily, 'month');
    const subjectsOverTime = subjectTimeline(range, reading, models, interests);

    const catalogInfo = catalogStats(allModels);
    const payload = {
      generatedAt: new Date().toISOString(),
      generatedMs: null,
      range,
      subject,
      subjectOptions: subjectOptions(allModels),
      totals,
      overview: {
        documents: totals.totalDocuments,
        papers: catalogInfo.papers,
        papersRead: totals.papersRead,
        inProgress: totals.inProgress,
        completed: totals.completed,
        readingMinutes: totals.readingMinutes,
        readingHours: totals.readingHours,
        pagesRead: totals.pagesRead,
        consistency: totals.consistency,
        currentStreak: totals.currentStreak,
        longestStreak: totals.longestStreak,
        mostActiveSubjects: totals.mostActiveSubjects,
        sessions: totals.sessions,
        averageSessionMinutes: totals.avgSessionMinutes
      },
      interests,
      topics: topicDistribution(interests),
      timeline: {
        range,
        daily,
        week: weekBuckets,
        month: monthBuckets,
        subjects: subjectsOverTime,
        newTopics,
        milestones,
        heatmap,
        comparison: {
          current: daily.map((d) => ({ day: d.day, minutes: d.minutes })),
          previous: (() => {
            if (!priorReading) return [];
            const map = new Map(priorReading.daily.map((entry) => [entry.day, entry]));
            const days = daily.map((d) => d.day);
            return days.map((day) => {
              const shifted = dayKey(addDays(new Date(day + 'T12:00:00'), -range.days));
              const entry = map.get(shifted);
              return { day, minutes: entry ? round(entry.activeMs / 60000, 1) : 0 };
            });
          })()
        }
      },
      engagement,
      insights,
      insightSummary: summarize(insights),
      recommendations,
      quiz: quizStats,
      sources: {
        reading: totals.readingSource,
        hasReadingTracker: hasTable(db, 'reading_sessions'),
        pagesIndexed: (() => {
          try {
            const row = db.prepare('SELECT COUNT(*) AS n FROM book_page_texts').get();
            return Number(row && row.n) || 0;
          } catch (_) {
            return 0;
          }
        })(),
        documentsAnalyzed: allModels.length,
        model: 'intelligence-rules/1'
      },
      methods: {
        interestWeights: interests.weights,
        interestSignals: interests.methods,
        engagementNote: engagement.disclaimer,
        readingNote: totals.readingSource.label,
        insightRules: 'Observations restate counted data. Hypotheses are inferences and carry a basis line.',
        quizGrounding: 'Questions are extracted from indexed page text, highlights or captured abstracts; every question stores its source sentence and page.'
      }
    };

    payload.generatedMs = Date.now() - started;
    lastBuildMs = payload.generatedMs;
    return payload;
  }

  function snapshot(options = {}) {
    const key = JSON.stringify({ range: options.range || '90d', subject: options.subject || null });
    const cached = cache.get(key);
    if (!options.refresh && cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return { ...cached.value, cached: true };
    }
    const value = build(options);
    if (cache.size > 12) cache.clear();
    cache.set(key, { at: Date.now(), value });
    return { ...value, cached: false };
  }

  function timeline(options = {}) {
    const snap = snapshot(options);
    return snap.timeline;
  }

  function topics(options = {}) {
    const snap = snapshot(options);
    return { topics: snap.topics, interests: snap.interests, range: snap.range, subject: snap.subject };
  }

  function insights(options = {}) {
    const snap = snapshot(options);
    return { insights: snap.insights, summary: snap.insightSummary, range: snap.range, subject: snap.subject };
  }

  function recommendations(options = {}) {
    const snap = snapshot(options);
    return { recommendations: snap.recommendations, range: snap.range, subject: snap.subject };
  }

  function day(date) {
    const key = String(date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error('A day must look like YYYY-MM-DD');
    const rows = dayDetail(db, { day: key });
    const ids = rows.map((row) => row.bookId);
    const titles = new Map();
    if (ids.length) {
      const placeholders = ids.map(() => '?').join(',');
      for (const row of db.prepare(`SELECT id, title FROM books WHERE id IN (${placeholders})`).all(...ids)) {
        titles.set(Number(row.id), row.title);
      }
    }
    return {
      day: key,
      totalMinutes: round(rows.reduce((n, row) => n + row.activeMs, 0) / 60000, 1),
      measured: rows.every((row) => row.measured),
      documents: rows.map((row) => ({
        bookId: row.bookId,
        title: titles.get(row.bookId) || 'Untitled',
        minutes: round((row.activeMs || 0) / 60000, 1),
        sessions: row.sessions,
        pages: row.pages,
        measured: row.measured
      }))
    };
  }

  /**
   * A read-only summary for other feature surfaces (a graph, a report). Node ids
   * are stable strings, so callers bind to them instead of to internal shapes.
   */
  function graphSummary(options = {}) {
    const snap = snapshot(options);
    const conceptNodes = [];
    for (const discipline of snap.topics.disciplines) {
      for (const concept of discipline.subtopics || []) {
        void concept;
      }
      for (const concept of discipline.concepts || []) {
        conceptNodes.push({
          id: concept.id,
          label: concept.label,
          weight: concept.score,
          documentIds: concept.bookIds,
          disciplines: [discipline.id]
        });
      }
    }
    const byId = new Map();
    for (const node of conceptNodes) {
      const existing = byId.get(node.id);
      if (existing) {
        existing.weight += node.weight;
        existing.documentIds = [...new Set([...existing.documentIds, ...node.documentIds])];
        existing.disciplines = [...new Set([...existing.disciplines, ...node.disciplines])];
      } else {
        byId.set(node.id, node);
      }
    }
    return {
      generatedAt: snap.generatedAt,
      nodeIds: {
        book: 'book:<books.id>',
        concept: 'concept:<slug>',
        discipline: 'discipline:<slug>'
      },
      disciplines: snap.interests.disciplines.map((d) => ({
        id: d.id,
        label: d.label,
        weight: d.score,
        documentCount: d.documentCount,
        minutes: d.minutes,
        trend: d.trend,
        confidence: d.confidence
      })),
      concepts: [...byId.values()].sort((a, b) => b.weight - a.weight).slice(0, 80),
      cooccurrence: snap.interests.connections.map((c) => ({
        a: c.a.id,
        b: c.b.id,
        weight: c.strength,
        documentIds: c.bookIds
      })),
      bookWeights: snap.interests.bookWeights
    };
  }

  function quizScope(options = {}) {
    const today = dayKey(new Date());
    const models = buildCatalog(db, {
      reading: readingModel(db, { from: dayKey(addDays(new Date(), -181)), to: today, source: readingSource(db) }),
      booksDir,
      highlightReader
    });
    const selected = quiz.resolveScope(db, models, {
      mode: options.mode || 'mixed',
      bookIds: options.bookIds,
      subject: options.subject,
      folderId: options.folderId,
      highlightReader
    });
    return { models, selected };
  }

  function createQuizRun(options = {}) {
    const { selected } = quizScope(options);
    if (!selected.length) throw new Error('There are no documents in this scope to quiz you on.');
    const books = selected.map((model) => ({ id: model.id, title: model.title, concepts: model.concepts.map((c) => c.label) }));
    const scope = {
      mode: options.mode || 'single',
      bookIds: books.map((b) => b.id),
      subject: options.subject || null,
      folderId: options.folderId == null ? null : Number(options.folderId),
      kinds: Array.isArray(options.kinds) && options.kinds.length ? options.kinds : quiz.KIND_DEFAULT,
      difficulty: options.difficulty || 'medium'
    };
    const created = quiz.createSession(db, {
      mode: scope.mode,
      scope,
      difficulty: scope.difficulty,
      count: options.count || 8,
      adaptive: Boolean(options.adaptive)
    });
    const first = quiz.nextQuestion({ db, sessionId: created.session.id, highlightReader });
    return {
      session: first ? first.session : created.session,
      question: first ? first.question : null,
      sources: selected.map((model) => ({ bookId: model.id, title: model.title, pageCount: model.pageCount }))
    };
  }

  function allModelsForScope(db, ids) {
    if (!ids || !ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    return db.prepare(`SELECT id, title FROM books WHERE id IN (${placeholders})`).all(...ids);
  }

  function quizNext(sessionId) {
    const result = quiz.nextQuestion({ db, sessionId: Number(sessionId), highlightReader });
    if (!result) {
      const state = quiz.getSession(db, Number(sessionId));
      return { session: state, question: null, finished: Boolean(state && state.completedAt) };
    }
    return result;
  }

  function quizAnswer(payload) {
    return quiz.answerQuestion({
      db,
      sessionId: payload.sessionId,
      questionId: payload.questionId,
      response: payload.response,
      selfAssessed: payload.selfAssessed,
      latencyMs: payload.latencyMs
    });
  }

  function exportReport(options = {}) {
    const format = ['json', 'csv', 'markdown'].includes(options.format) ? options.format : 'markdown';
    const snap = snapshot({ ...options, refresh: true });
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      return {
        filename: `flipbook-analytics-${stamp}.json`,
        mime: 'application/json',
        content: JSON.stringify(snap, null, 2)
      };
    }
    if (format === 'csv') {
      const rows = [['date', 'minutes', 'pages', 'sessions', 'documents']];
      for (const day of snap.timeline.daily) {
        rows.push([day.day, day.minutes, day.pages, day.sessions, day.documents]);
      }
      const escape = (value) => {
        const text = String(value == null ? '' : value);
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      return {
        filename: `flipbook-reading-${stamp}.csv`,
        mime: 'text/csv',
        content: rows.map((row) => row.map(escape).join(',')).join('\n')
      };
    }
    const lines = [];
    lines.push(`# Flipbook reading analytics — ${snap.range.label}`);
    lines.push('');
    lines.push(`Generated ${new Date(snap.generatedAt).toLocaleString()}`);
    if (snap.subject) lines.push(`Subject filter: ${snap.subject}`);
    lines.push('');
    lines.push('## Overview');
    lines.push('');
    lines.push('| Metric | Value |');
    lines.push('| --- | --- |');
    lines.push(`| Documents | ${snap.overview.documents} |`);
    lines.push(`| Papers read | ${snap.overview.papersRead} |`);
    lines.push(`| In progress | ${snap.overview.inProgress} |`);
    lines.push(`| Completed | ${snap.overview.completed} |`);
    lines.push(`| Active reading | ${snap.overview.readingHours} h |`);
    lines.push(`| Pages read | ${snap.overview.pagesRead} |`);
    lines.push(`| Consistency | ${snap.overview.consistency}% |`);
    lines.push(`| Current streak | ${snap.overview.currentStreak} days |`);
    lines.push('');
    lines.push(`Reading time source: ${snap.methods.readingNote}`);
    lines.push('');
    lines.push('## Interests');
    lines.push('');
    for (const discipline of snap.interests.primary) {
      lines.push(`- **${discipline.label}** — ${discipline.minutes} min, ${discipline.documentCount} documents, ${discipline.trend}`);
    }
    lines.push('');
    lines.push('## Insights');
    lines.push('');
    for (const insight of snap.insights) {
      lines.push(`### ${insight.kind === 'observation' ? 'Observed' : 'Hypothesis'} — ${insight.title}`);
      lines.push('');
      lines.push(insight.body);
      if (insight.basis) lines.push(`_Basis: ${insight.basis}_`);
      lines.push('');
      lines.push('Evidence:');
      for (const item of insight.evidence) lines.push(`- ${item.label}: ${item.detail}`);
      lines.push('');
    }
    lines.push('## Recommendations');
    lines.push('');
    for (const rec of snap.recommendations) {
      lines.push(`- **${rec.title}** (${rec.kind}) — ${rec.why}`);
    }
    lines.push('');
    lines.push('## Engagement');
    lines.push('');
    for (const metric of snap.engagement.metrics) {
      lines.push(`- ${metric.label}: ${metric.value}${metric.unit} (${metric.definition})`);
    }
    lines.push('');
    lines.push(`> ${snap.engagement.disclaimer}`);
    return {
      filename: `flipbook-analytics-${stamp}.md`,
      mime: 'text/markdown',
      content: lines.join('\n')
    };
  }

  function invalidate() {
    cache.clear();
    quiz.clearPoolCache(db);
  }

  return {
    snapshot,
    timeline,
    topics,
    insights,
    recommendations,
    day,
    graphSummary,
    createQuiz: createQuizRun,
    quizNext,
    quizAnswer,
    quizSession: (id) => quiz.getSession(db, Number(id)),
    quizHistory: (opts) => quiz.quizHistory(db, opts || {}),
    exportReport,
    invalidate,
    stats: () => ({
      cacheEntries: cache.size,
      lastBuildMs,
      hasReadingTracker: hasTable(db, 'reading_sessions'),
      booksDir: Boolean(booksDir)
    })
  };
}

module.exports = { createIntelligenceService };
