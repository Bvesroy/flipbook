// main/intelligence/metrics.js
//
// The measurable half of the dashboard: totals, timeline, distribution and
// engagement indicators. Every number is derived from rows that exist. Nothing
// here extrapolates a total from a sample, and nothing claims to measure
// comprehension.
'use strict';

const {
  dayKey,
  eachDay,
  addDays,
  startOfDay,
  daysBetween,
  monthKey,
  monthLabel,
  weekKey,
  round,
  clamp01,
  pct,
  slug,
  logNorm,
  parseTime,
  sum
} = require('./util');

const RANGES = {
  '7d': { days: 7, label: 'Last 7 days' },
  '30d': { days: 30, label: 'Last 30 days' },
  '90d': { days: 90, label: 'Last 90 days' },
  '6m': { days: 182, label: 'Last 6 months' },
  '1y': { days: 365, label: 'Last 12 months' },
  all: { days: null, label: 'All time' }
};

function resolveRange(token, { today = new Date(), earliest = null } = {}) {
  const key = RANGES[token] ? token : '90d';
  const spec = RANGES[key];
  const to = dayKey(today);
  let days = spec.days;
  if (!days) {
    const fromDate = earliest ? startOfDay(new Date(earliest)) : addDays(today, -365);
    days = Math.max(1, daysBetween(fromDate, today) + 1);
  }
  const from = dayKey(addDays(new Date(to + 'T12:00:00'), -(days - 1)));
  // All-time has no comparable preceding window: inventing one would require
  // querying years of empty history just to report a zero.
  const prevTo = key === 'all' ? dayKey(addDays(new Date(from + 'T12:00:00'), -1)) : dayKey(addDays(new Date(from + 'T12:00:00'), -1));
  const prevFrom = key === 'all' ? prevTo : dayKey(addDays(new Date(prevTo + 'T12:00:00'), -(days - 1)));
  return {
    key,
    label: spec.label,
    from,
    to,
    days,
    prevFrom,
    prevTo,
    hasComparison: key !== 'all',
    todayKey: to
  };
}

/** Subject filter across every tag a book carries. */
function matchesSubject(model, subject) {
  if (!subject) return true;
  const needle = slug(subject);
  if (!needle) return true;
  const labels = [...model.disciplines, ...model.subtopics, ...model.concepts].map((tag) => slug(tag.label));
  return labels.some((label) => label === needle || (label.length > 3 && label.includes(needle)));
}

function filterModels(models, { subject } = {}) {
  return subject ? models.filter((model) => matchesSubject(model, subject)) : models;
}

function activityInRange(reading, from, to) {
  const out = [];
  for (const entry of reading.daily) {
    if (entry.day >= from && entry.day <= to) out.push(entry);
  }
  return out;
}

function minutesInRange(perBookDay, from, to) {
  let total = 0;
  if (!perBookDay) return 0;
  for (const [, days] of perBookDay) {
    for (const [day, ms] of days) {
      if (day >= from && day <= to) total += Number(ms) || 0;
    }
  }
  return total;
}

function perBookWindow(reading, from, to) {
  const map = new Map();
  if (!reading || !reading.perBookDay) return map;
  for (const [bookId, days] of reading.perBookDay) {
    let ms = 0;
    let daysActive = 0;
    for (const [day, value] of days) {
      if (day >= from && day <= to) {
        ms += Number(value) || 0;
        if (value > 0) daysActive += 1;
      }
    }
    if (ms > 0 || daysActive > 0) map.set(Number(bookId), { minutes: round(ms / 60000, 1), sessions: daysActive });
  }
  return map;
}

function totalsFor(models, reading, range, { subject = null, priorReading = null, priorRange = null } = {}) {
  const scoped = models;
  const opened = scoped.filter((b) => b.opened);
  const completed = scoped.filter((b) => b.completed);
  const inProgress = scoped.filter((b) => b.opened && !b.completed);
  const papers = scoped.filter((b) => b.isPaper);
  const papersRead = papers.filter((b) => b.opened && (b.minutes > 0 || b.sessions > 0));
  const docsWithReading = scoped.filter((b) => b.minutes > 0);
  const minutes = scoped.reduce((n, b) => n + b.minutes, 0);
  const pages = scoped.reduce((n, b) => n + b.distinctPages, 0);
  const activeDays = reading ? reading.daily.filter((d) => d.activeMs > 0).length : 0;
  const windowDays = range.days || Math.max(1, daysBetween(new Date(range.from + 'T12:00:00'), new Date(range.to + 'T12:00:00')) + 1);
  const consistency = round(clamp01(activeDays / windowDays) * 100, 1);

  const priorMinutes = priorReading ? scoped.reduce((n, b) => {
    const days = priorReading.perBookDay && priorReading.perBookDay.get(b.id);
    if (!days) return n;
    let ms = 0;
    for (const [day, value] of days) {
      if (day >= priorRange.from && day <= priorRange.to) ms += Number(value) || 0;
    }
    return n + ms / 60000;
  }, 0) : 0;

  const disciplineMinutes = new Map();
  for (const book of scoped) {
    const share = book.minutes / Math.max(1, book.disciplines.length);
    for (const discipline of book.disciplines) {
      const label = discipline.label;
      disciplineMinutes.set(label, (disciplineMinutes.get(label) || 0) + share);
    }
  }
  const mostActive = [...disciplineMinutes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label, value]) => ({ label, id: `discipline:${slug(label)}`, minutes: round(value, 1) }));

  return {
    range,
    subject,
    documents: scoped.length,
    totalDocuments: scoped.length,
    papers: papers.length,
    papersRead: papersRead.length,
    opened: opened.length,
    inProgress: inProgress.length,
    completed: completed.length,
    unread: scoped.length - opened.length,
    readingMinutes: round(minutes, 1),
    readingHours: round(minutes / 60, 2),
    pagesRead: pages,
    activeDays,
    windowDays,
    consistency,
    currentStreak: reading ? reading.streak.current : 0,
    longestStreak: reading ? reading.streak.longest : 0,
    avgSessionMinutes: reading ? round((reading.avgSessionMs || 0) / 60000, 1) : 0,
    sessions: reading ? reading.sessionCount : 0,
    documentsWithReading: docsWithReading.length,
    mostActiveSubjects: mostActive,
    prior: {
      range: priorRange,
      readingMinutes: round(priorMinutes, 1),
      readingHours: round(priorMinutes / 60, 2),
      deltaMinutes: round(minutes - priorMinutes, 1),
      deltaPercent: priorMinutes > 0 ? round(((minutes - priorMinutes) / priorMinutes) * 100, 1) : null
    },
    readingSource: reading
      ? { source: reading.source, measured: reading.measured, label: reading.label }
      : { source: 'none', measured: false, label: 'No reading activity recorded yet' }
  };
}

function buildDaily(range, reading, models) {
  const byBookDay = new Map();
  for (const model of models) {
    const days = reading && reading.perBookDay ? reading.perBookDay.get(model.id) : null;
    if (!days) continue;
    for (const [day, ms] of days) {
      if (day < range.from || day > range.to) continue;
      if (!byBookDay.has(day)) byBookDay.set(day, new Set());
      if (ms > 0) byBookDay.get(day).add(model.id);
    }
  }
  const map = new Map((reading ? reading.daily : []).map((entry) => [entry.day, entry]));
  return eachDay(new Date(range.from + 'T12:00:00'), new Date(range.to + 'T12:00:00')).map((day) => {
    const entry = map.get(day) || { day, activeMs: 0, idleMs: 0, sessions: 0, pages: 0, documents: [] };
    const modelsThatDay = byBookDay.get(day);
    return {
      day,
      minutes: round((entry.activeMs || 0) / 60000, 1),
      activeMs: entry.activeMs || 0,
      sessions: entry.sessions || 0,
      pages: entry.pages || 0,
      documents: modelsThatDay ? modelsThatDay.size : (entry.documents || []).length,
      documentIds: modelsThatDay ? [...modelsThatDay] : entry.documents || []
    };
  });
}

function aggregateBuckets(daily, period) {
  const map = new Map();
  for (const entry of daily) {
    const date = new Date(entry.day + 'T12:00:00');
    const key = period === 'month' ? monthKey(date) : period === 'week' ? weekKey(date) : entry.day;
    if (!key) continue;
    const bucket = map.get(key) || { key, minutes: 0, pages: 0, documents: new Set(), sessions: 0 };
    bucket.minutes += entry.minutes;
    bucket.pages += entry.pages;
    bucket.sessions += entry.sessions;
    for (const id of entry.documentIds) bucket.documents.add(id);
    map.set(key, bucket);
  }
  return [...map.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((bucket) => ({
      key: bucket.key,
      label: period === 'month' ? monthLabel(bucket.key) : bucket.key,
      minutes: round(bucket.minutes, 1),
      hours: round(bucket.minutes / 60, 2),
      pages: bucket.pages,
      sessions: bucket.sessions,
      documents: bucket.documents.size
    }));
}

function subjectTimeline(range, reading, models, interests) {
  const top = interests.disciplines.slice(0, 6);
  if (!top.length) return { buckets: [], series: [] };
  const period = range.days > 120 ? 'month' : range.days > 31 ? 'week' : 'day';
  const totals = new Map();
  for (const model of models) {
    const days = reading && reading.perBookDay ? reading.perBookDay.get(model.id) : null;
    if (!days) continue;
    const share = 1 / Math.max(1, model.disciplines.length);
    for (const [day, ms] of days) {
      if (day < range.from || day > range.to || !ms) continue;
      const date = new Date(day + 'T12:00:00');
      const key = period === 'month' ? monthKey(date) : period === 'week' ? weekKey(date) : day;
      for (const discipline of model.disciplines) {
        const id = `discipline:${slug(discipline.label)}`;
        if (!top.some((t) => t.id === id)) continue;
        if (!totals.has(key)) totals.set(key, new Map());
        const bucket = totals.get(key);
        bucket.set(id, (bucket.get(id) || 0) + ((Number(ms) || 0) / 60000) * share);
      }
    }
  }
  const buckets = [...totals.keys()].sort();
  const series = top.map((discipline) => ({
    id: discipline.id,
    label: discipline.label,
    values: buckets.map((key) => round(totals.get(key).get(discipline.id) || 0, 1))
  }));
  return {
    period,
    buckets: buckets.map((key) => ({
      key,
      label: period === 'month' ? monthLabel(key) : period === 'week' ? key : key.slice(5)
    })),
    series
  };
}

function discoverNewTopics(models, range) {
  const found = new Map();
  function touch(kind, label, book) {
    if (!label) return;
    const id = `${kind}:${slug(label)}`;
    const date = book.createdAt ? dayKey(book.createdAt) : null;
    if (!date || date < range.from || date > range.to) return;
    const entry = found.get(id) || {
      id,
      kind,
      label,
      date,
      documentCount: 0,
      bookIds: [],
      firstBookId: book.id,
      firstBookTitle: book.title
    };
    entry.documentCount += 1;
    entry.bookIds.push(book.id);
    if (date < entry.date) {
      entry.date = date;
      entry.firstBookId = book.id;
      entry.firstBookTitle = book.title;
    }
    found.set(id, entry);
  }
  for (const book of models) {
    for (const discipline of book.disciplines) touch('discipline', discipline.label, book);
    for (const subtopic of book.subtopics) touch('subtopic', subtopic.label, book);
  }
  return [...found.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 24);
}

function buildMilestones(models, reading, { quizStats = null } = {}) {
  const out = [];
  const completed = models.filter((b) => b.completed && b.lastReadAt).sort((a, b) => String(a.lastReadAt).localeCompare(String(b.lastReadAt)));
  const thresholds = [1, 5, 10, 25, 50, 100, 250];
  for (const threshold of thresholds) {
    if (completed.length < threshold) break;
    const at = completed[threshold - 1];
    out.push({
      id: `completed:${threshold}`,
      kind: 'completed',
      label: threshold === 1 ? 'First document finished' : `${threshold} documents finished`,
      date: dayKey(at.lastReadAt),
      bookId: at.id,
      evidence: `${at.title} · ${at.pageCount} pages`
    });
  }
  const activeDays = reading ? reading.daily.filter((d) => d.activeMs > 0) : [];
  if (activeDays.length) {
    out.push({
      id: 'first-session',
      kind: 'session',
      label: 'Reading activity in this window',
      date: activeDays[0].day,
      bookId: null,
      evidence: `${activeDays.length} active days recorded`
    });
  }
  // Cumulative hours across the window only: claiming an all-time hour mark
  // from one window's data would be a fabricated date.
  const totalMinutes = reading ? reading.activeMs / 60000 : 0;
  for (const hours of [1, 10, 25, 50, 100]) {
    if (totalMinutes < hours * 60) break;
    let accumulated = 0;
    let date = null;
    for (const entry of reading.daily) {
      accumulated += entry.activeMs / 60000;
      if (accumulated >= hours * 60) {
        date = entry.day;
        break;
      }
    }
    if (date) {
      out.push({
        id: `hours:${hours}`,
        kind: 'hours',
        label: `${hours} ${hours === 1 ? 'hour' : 'hours'} of reading`,
        date,
        bookId: null,
        evidence: 'Cumulative active reading time in this window'
      });
    }
  }
  if (reading && reading.streak.longest >= 3) {
    out.push({
      id: 'streak',
      kind: 'streak',
      label: `${reading.streak.longest}-day reading streak`,
      date: reading.daily.filter((d) => d.activeMs > 0).slice(-1)[0].day,
      bookId: null,
      evidence: 'Consecutive days with recorded reading activity'
    });
  }
  const annotated = models.filter((b) => b.highlights > 0).sort((a, b) => String(a.lastReadAt || '').localeCompare(String(b.lastReadAt || '')));
  if (annotated.length) {
    const first = annotated[0];
    out.push({
      id: 'first-highlight',
      kind: 'highlight',
      label: 'First highlight',
      date: dayKey(first.lastReadAt || first.createdAt),
      bookId: first.id,
      evidence: first.title
    });
  }
  if (quizStats && quizStats.sessions > 0) {
    out.push({
      id: 'first-quiz',
      kind: 'quiz',
      label: 'First quiz completed',
      date: quizStats.firstAt ? dayKey(quizStats.firstAt) : null,
      bookId: null,
      evidence: `${quizStats.sessions} quiz ${quizStats.sessions === 1 ? 'session' : 'sessions'} recorded`
    });
  }
  return out
    .filter((entry) => entry.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 16);
}

/**
 * Engagement indicators. Each is a behavioural proxy computed from a stated
 * numerator and denominator. None of them is presented as comprehension.
 */
function engagementFor(models, reading, totals) {
  const opened = models.filter((b) => b.opened);
  const read = models.filter((b) => b.minutes > 0);
  const revisited = read.filter((b) => b.sessions >= 2);
  const annotated = read.filter((b) => b.annotationCount + b.highlights > 0);
  const completed = models.filter((b) => b.completed);
  const totalHighlights = models.reduce((n, b) => n + b.highlights + b.annotationCount, 0);
  const pagesRead = totals.pagesRead || 0;

  const conceptTotal = new Set();
  const conceptEngaged = new Set();
  for (const book of models) {
    // Subtopics are concepts too; a library tagged only with publication topics
    // would otherwise report zero coverage even when every document was read.
    for (const concept of [...book.subtopics, ...book.concepts]) {
      const key = slug(concept.label);
      if (!key) continue;
      conceptTotal.add(key);
      if (book.minutes > 0 || book.annotationCount + book.highlights > 0) conceptEngaged.add(key);
    }
  }

  const deepMinutes = models.filter((b) => b.minutes >= 15).reduce((n, b) => n + b.minutes, 0);
  const totalMinutes = models.reduce((n, b) => n + b.minutes, 0);

  const metrics = [
    {
      id: 'completion',
      label: 'Completion',
      value: pct(completed.length, opened.length),
      unit: '%',
      numerator: completed.length,
      denominator: opened.length,
      definition: 'Documents finished ÷ documents opened',
      note: 'A finished document is one whose last page is at or past 98% of its page count.'
    },
    {
      id: 'revisit',
      label: 'Return rate',
      value: pct(revisited.length, read.length),
      unit: '%',
      numerator: revisited.length,
      denominator: read.length,
      definition: 'Documents read in 2+ sessions ÷ documents with measured reading',
      note: 'A second session is the clearest signal that a document was worth going back to.'
    },
    {
      id: 'annotation',
      label: 'Annotation rate',
      value: pct(annotated.length, read.length),
      unit: '%',
      numerator: annotated.length,
      denominator: read.length,
      definition: 'Documents with highlights or notes ÷ documents with measured reading',
      note: 'Marks left in a document, regardless of how long it was open.'
    },
    {
      id: 'highlightDensity',
      label: 'Highlight density',
      value: pagesRead > 0 ? round((totalHighlights / pagesRead) * 100, 2) : 0,
      unit: '/100 pages',
      numerator: totalHighlights,
      denominator: pagesRead,
      definition: 'Highlights and notes ÷ pages read × 100',
      note: 'Density is a style signal, not a quality score: some readers annotate heavily and some do not annotate at all.'
    },
    {
      id: 'conceptCoverage',
      label: 'Concept coverage',
      value: pct(conceptEngaged.size, conceptTotal.size),
      unit: '%',
      numerator: conceptEngaged.size,
      denominator: conceptTotal.size,
      definition: 'Concepts and subtopics present in documents you actually read or annotated ÷ all concepts in your library',
      note: 'Measures breadth of engagement with the concepts your library contains.'
    },
    {
      id: 'consistency',
      label: 'Consistency',
      value: totals.consistency,
      unit: '%',
      numerator: totals.activeDays,
      denominator: totals.windowDays,
      definition: 'Days with reading activity ÷ days in the selected period',
      note: 'A habit measure. It says nothing about what was understood.'
    },
    {
      id: 'deepReading',
      label: 'Deep-reading share',
      value: pct(deepMinutes, totalMinutes),
      unit: '%',
      numerator: round(deepMinutes, 1),
      denominator: round(totalMinutes, 1),
      definition: 'Minutes in documents read for 15+ minutes ÷ all active minutes',
      note: 'Separates sustained work from brief checks.'
    },
    {
      id: 'focus',
      label: 'Focus',
      value: totals.mostActiveSubjects.length
        ? round((totals.mostActiveSubjects[0].minutes / Math.max(1, totals.readingMinutes)) * 100, 1)
        : 0,
      unit: '%',
      numerator: totals.mostActiveSubjects.length ? totals.mostActiveSubjects[0].minutes : 0,
      denominator: totals.readingMinutes,
      definition: 'Minutes in your most-read subject ÷ all active minutes',
      note: 'High focus is not automatically good; it describes concentration, not depth.'
    }
  ];

  const values = metrics.filter((m) => m.denominator > 0).map((m) => clamp01(m.value / 100));
  return {
    metrics,
    composite: values.length ? round((sum(values) / values.length) * 100, 1) : 0,
    disclaimer:
      'These indicators describe recorded behaviour in Flipbook: what was opened, for how long, how often, and what was marked. They do not measure comprehension, retention or understanding.'
  };
}

function buildHeatmap(reading, { today = new Date(), days = 365 } = {}) {
  const window = eachDay(addDays(today, -(days - 1)), today);
  const map = new Map((reading ? reading.daily : []).map((entry) => [entry.day, entry]));
  const rows = window.map((day) => {
    const entry = map.get(day) || { activeMs: 0, pages: 0, sessions: 0 };
    return { day, minutes: round((entry.activeMs || 0) / 60000, 1), pages: entry.pages || 0, sessions: entry.sessions || 0 };
  });
  const nonZero = rows.map((r) => r.minutes).filter((n) => n > 0).sort((a, b) => a - b);
  const q = (p) => (nonZero.length ? nonZero[Math.min(nonZero.length - 1, Math.floor(p * nonZero.length))] : 0);
  const thresholds = [q(0.25) || 5, q(0.5) || 15, q(0.75) || 30, q(0.9) || 60];
  for (const row of rows) {
    row.level = row.minutes <= 0 ? 0 : row.minutes <= thresholds[0] ? 1 : row.minutes <= thresholds[1] ? 2 : row.minutes <= thresholds[2] ? 3 : 4;
  }
  return {
    from: window[0],
    to: window[window.length - 1],
    days: rows,
    thresholds: thresholds.map((n) => round(n, 1)),
    maxMinutes: rows.reduce((n, r) => Math.max(n, r.minutes), 0)
  };
}

function newDocumentsIn(models, range) {
  return models.filter((model) => {
    const day = model.createdAt ? dayKey(model.createdAt) : null;
    return day && day >= range.from && day <= range.to;
  });
}

module.exports = {
  RANGES,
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
  matchesSubject,
  newDocumentsIn,
  perBookWindow,
  minutesInRange,
  activityInRange
};
