// main/intelligence/interests.js
//
// Turns reading behaviour into a defensible interest model.
//
// The rule this file exists to enforce: opening a document is not interest.
// The dominant terms are sustained active minutes, coming back to the same
// document, and leaving marks on it (highlights, notes, annotations). A single
// open contributes at most 8% of a document's weight, so a library that has been
// skimmed cannot outrank one that has been read.
'use strict';

const { slug, logNorm, clamp01, round, percentile } = require('./util');

const WEIGHTS = {
  sustained: 0.4,
  revisit: 0.16,
  annotation: 0.14,
  pages: 0.12,
  completion: 0.1,
  opens: 0.08
};

/**
 * Weight one document, 0..1.
 * p90 of the visible library sets the "serious reading" scale, so the model
 * adapts to the reader instead of assuming a fixed number of minutes.
 */
function documentWeight(model, scale) {
  const sustained = logNorm(model.minutes, scale.minutes);
  const revisit = logNorm(model.revisits, 4);
  const annotation = logNorm(model.annotationCount + model.highlights, 6);
  const pages = logNorm(model.distinctPages, scale.pages);
  const completion = model.completed ? 1 : clamp01(model.progress);
  const opens = logNorm(model.opens, 6);
  const weight = clamp01(
    WEIGHTS.sustained * sustained +
    WEIGHTS.revisit * revisit +
    WEIGHTS.annotation * annotation +
    WEIGHTS.pages * pages +
    WEIGHTS.completion * completion +
    WEIGHTS.opens * opens
  );
  return {
    weight,
    parts: { sustained, revisit, annotation, pages, completion, opens }
  };
}

/** How much evidence supports an interest claim. Opening alone stays low. */
function documentConfidence(model) {
  return clamp01(
    0.2 +
    0.2 * logNorm(model.minutes, 60) +
    0.2 * logNorm(model.sessions, 4) +
    0.15 * logNorm(model.annotationCount + model.highlights, 5) +
    0.15 * (model.completed ? 1 : 0) +
    0.1 * logNorm(model.distinctPages, 60)
  );
}

function trendFor(recentMinutes, priorMinutes, recentDocs, priorDocs) {
  const recent = Number(recentMinutes) || 0;
  const prior = Number(priorMinutes) || 0;
  if (recent >= 10 && recent >= Math.max(prior * 1.6, prior + 5)) return 'emerging';
  if (recent >= 5 && prior === 0 && recentDocs > 0) return 'emerging';
  if (recentDocs >= 2 && priorDocs === 0 && recent >= 2) return 'emerging';
  if (prior >= 10 && prior >= Math.max(recent * 1.6, recent + 5)) return 'declining';
  if (prior >= 5 && recent === 0) return 'declining';
  return 'stable';
}

function makeTopic(kind, label, source) {
  const clean = String(label || '').trim();
  return {
    kind,
    id: `${kind}:${slug(clean)}`,
    slug: slug(clean),
    label: clean,
    source: source || null,
    score: 0,
    minutes: 0,
    minutesRecent: 0,
    minutesPrior: 0,
    sessions: 0,
    documentCount: 0,
    annotationCount: 0,
    highlights: 0,
    revisits: 0,
    completedCount: 0,
    confidence: 0,
    trend: 'stable',
    bookIds: new Set(),
    sources: new Set()
  };
}

function bump(map, kind, tag, book, contribution, confidence, priorMinutes, recentMinutes, docsPrior) {
  const key = slug(tag.label);
  if (!key) return null;
  const id = `${kind}:${key}`;
  let topic = map.get(id);
  if (!topic) {
    topic = makeTopic(kind, tag.label, tag.source);
    map.set(id, topic);
  }
  topic.score += contribution;
  topic.minutes += book.minutes / Math.max(1, book.disciplines.length);
  topic.minutesRecent += Number(recentMinutes) || 0;
  topic.minutesPrior += Number(priorMinutes) || 0;
  topic.sessions += book.sessions;
  topic.annotationCount += book.annotationCount;
  topic.highlights += book.highlights;
  topic.revisits += book.revisits;
  if (book.completed) topic.completedCount += 1;
  topic.confidence = Math.max(topic.confidence, confidence);
  topic.bookIds.add(book.id);
  if (tag.source) topic.sources.add(tag.source);
  if (docsPrior) topic.docsPrior = (topic.docsPrior || 0) + 1;
  return topic;
}

/** A book's weight is shared by its disciplines, so one multi-tag book does not count three times. */
function contributionShare(book) {
  return 1 / Math.max(1, book.disciplines.length);
}

function finalizeTopic(topic, totalScore) {
  const share = totalScore > 0 ? topic.score / totalScore : 0;
  return {
    id: topic.id,
    kind: topic.kind,
    slug: topic.slug,
    label: topic.label,
    source: topic.source,
    sources: [...topic.sources],
    score: round(topic.score, 4),
    share: round(share, 4),
    weightPercent: round(share * 100, 1),
    minutes: round(topic.minutes, 1),
    minutesRecent: round(topic.minutesRecent, 1),
    minutesPrior: round(topic.minutesPrior, 1),
    sessions: topic.sessions,
    documentCount: topic.bookIds.size,
    annotationCount: topic.annotationCount,
    highlights: topic.highlights,
    revisits: topic.revisits,
    completedCount: topic.completedCount,
    confidence: round(topic.confidence, 3),
    trend: topic.trend,
    bookIds: [...topic.bookIds]
  };
}

/**
 * @param {object[]} models book models from catalog.js (already filtered if needed)
 * @param {object} context
 *   scale: {minutes, pages} p90 references
 *   priorByBook: Map<bookId, {minutes, sessions}>
 *   currentByBook: Map<bookId, {minutes, sessions}>
 */
function analyzeInterests(models, { priorByBook = new Map(), currentByBook = new Map() } = {}) {
  const minuteValues = models.map((m) => m.minutes).filter((n) => n > 0);
  const pageValues = models.map((m) => m.distinctPages).filter((n) => n > 0);
  const scale = {
    minutes: Math.max(20, percentile(minuteValues, 0.9) || 0),
    pages: Math.max(20, percentile(pageValues, 0.9) || 0)
  };

  // If the preceding window is empty there is no baseline to rise above, so a
  // topic is new rather than emerging. Without this every topic in a fresh
  // library claims to be rising at once.
  const priorActive = [...priorByBook.values()].some((entry) => (Number(entry.minutes) || 0) > 0);
  const trendOf = (recent, prior, docs, docsPrior) => {
    const trend = trendFor(recent, prior, docs, docsPrior);
    return !priorActive && trend === 'emerging' ? 'new' : trend;
  };

  const disciplines = new Map();
  const subtopics = new Map();
  const concepts = new Map();
  const scored = [];

  for (const book of models) {
    const { weight } = documentWeight(book, scale);
    const confidence = documentConfidence(book);
    const current = currentByBook.get(book.id) || { minutes: book.minutes };
    const prior = priorByBook.get(book.id) || { minutes: 0 };
    scored.push({ book, weight, confidence, currentMinutes: current.minutes || 0, priorMinutes: prior.minutes || 0 });

    const perDiscipline = book.disciplines.length || 1;
    const docsPrior = prior.minutes > 0;
    for (const tag of book.disciplines) {
      const topic = bump(
        disciplines,
        'discipline',
        tag,
        book,
        weight / perDiscipline,
        confidence,
        prior.minutes / perDiscipline,
        current.minutes / perDiscipline,
        docsPrior
      );
      if (!topic) continue;
      for (const sub of book.subtopics) {
        const key = `${topic.slug}|${slug(sub.label)}`;
        let child = subtopics.get(key);
        if (!child) {
          child = makeTopic('subtopic', sub.label, sub.source);
          child.parentSlug = topic.slug;
          child.parentId = topic.id;
          subtopics.set(key, child);
        }
        child.score += weight / perDiscipline / Math.max(1, book.subtopics.length);
        child.minutes += book.minutes / perDiscipline / Math.max(1, book.subtopics.length);
        child.minutesRecent += current.minutes / perDiscipline / Math.max(1, book.subtopics.length);
        child.minutesPrior += prior.minutes / perDiscipline / Math.max(1, book.subtopics.length);
        child.sessions += book.sessions;
        child.annotationCount += book.annotationCount;
        child.highlights += book.highlights;
        child.revisits += book.revisits;
        if (book.completed) child.completedCount += 1;
        child.confidence = Math.max(child.confidence, confidence);
        child.bookIds.add(book.id);
        for (const concept of book.concepts) {
          const ckey = `${topic.slug}|${slug(concept.label)}`;
          let c = concepts.get(ckey);
          if (!c) {
            c = makeTopic('concept', concept.label, concept.source);
            c.parentSlug = topic.slug;
            c.parentId = topic.id;
            c.subtopicSlug = child.slug;
            concepts.set(ckey, c);
          }
          c.score += weight / perDiscipline / Math.max(1, book.concepts.length) * 0.8;
          c.minutes += book.minutes / perDiscipline / Math.max(1, book.concepts.length);
          c.bookIds.add(book.id);
          c.confidence = Math.max(c.confidence, confidence * 0.95);
          c.sessions += book.sessions;
        }
      }
      // Concepts without a subtopic are still part of the discipline.
      if (!book.subtopics.length) {
        for (const concept of book.concepts) {
          const ckey = `${topic.slug}|${slug(concept.label)}`;
          let c = concepts.get(ckey);
          if (!c) {
            c = makeTopic('concept', concept.label, concept.source);
            c.parentSlug = topic.slug;
            c.parentId = topic.id;
            concepts.set(ckey, c);
          }
          c.score += weight / perDiscipline / Math.max(1, book.concepts.length) * 0.8;
          c.minutes += book.minutes / perDiscipline / Math.max(1, book.concepts.length);
          c.bookIds.add(book.id);
          c.confidence = Math.max(c.confidence, confidence * 0.95);
          c.sessions += book.sessions;
        }
      }
    }
  }

  const totalScore = [...disciplines.values()].reduce((n, t) => n + t.score, 0) || 1;

  const disciplineList = [...disciplines.values()]
    .map((topic) => {
      const recentDocs = topic.bookIds.size;
      const priorDocs = topic.docsPrior || 0;
      topic.trend = trendOf(topic.minutesRecent, topic.minutesPrior, recentDocs, priorDocs);
      const final = finalizeTopic(topic, totalScore);
      final.subtopics = [...subtopics.values()]
        .filter((child) => child.parentSlug === topic.slug)
        .map((child) => {
          child.trend = trendOf(child.minutesRecent, child.minutesPrior, child.bookIds.size, 0);
          return finalizeTopic(child, totalScore);
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);
      final.concepts = [...concepts.values()]
        .filter((child) => child.parentSlug === topic.slug)
        .map((child) => {
          child.trend = 'stable';
          return finalizeTopic(child, totalScore);
        })
        .sort((a, b) => b.score - a.score || b.documentCount - a.documentCount)
        .slice(0, 20);
      return final;
    })
    .sort((a, b) => b.score - a.score);

  const totalMinutes = models.reduce((n, m) => n + m.minutes, 0);
  const confidenceFor = (topic) => {
    if (!topic) return 0;
    const mass = clamp01(topic.minutes / Math.max(60, totalMinutes * 0.15));
    return round(clamp01(0.35 * mass + 0.35 * topic.confidence + 0.2 * logNorm(topic.documentCount, 4) + 0.1 * logNorm(topic.annotationCount, 6)), 3);
  };

  const primary = disciplineList.filter((d) => d.documentCount > 0).slice(0, 3).map((d) => ({ ...d, confidence: confidenceFor(d) }));
  const primaryIds = new Set(primary.map((d) => d.id));
  const secondary = disciplineList.filter((d) => !primaryIds.has(d.id)).slice(0, 5).map((d) => ({ ...d, confidence: confidenceFor(d) }));
  const emerging = disciplineList.filter((d) => d.trend === 'emerging').slice(0, 5);
  const declining = disciplineList.filter((d) => d.trend === 'declining').slice(0, 5);

  const conceptCounts = new Map();
  for (const book of models) {
    for (const concept of book.concepts) {
      const key = slug(concept.label);
      if (!key) continue;
      let entry = conceptCounts.get(key);
      if (!entry) {
        entry = { id: `concept:${key}`, slug: key, label: concept.label, documentIds: new Set(), disciplines: new Set(), minutes: 0 };
        conceptCounts.set(key, entry);
      }
      entry.documentIds.add(book.id);
      entry.minutes += book.minutes / Math.max(1, book.concepts.length);
      for (const d of book.disciplines) entry.disciplines.add(d.label);
    }
  }
  const frequentConcepts = [...conceptCounts.values()]
    .filter((entry) => entry.documentIds.size >= 2)
    .map((entry) => ({
      id: entry.id,
      slug: entry.slug,
      label: entry.label,
      documentCount: entry.documentIds.size,
      documentIds: [...entry.documentIds],
      disciplines: [...entry.disciplines],
      minutes: round(entry.minutes, 1)
    }))
    .sort((a, b) => b.documentCount - a.documentCount || b.minutes - a.minutes)
    .slice(0, 24);

  // Interdisciplinary structure: disciplines that share books or concepts.
  const pairMap = new Map();
  const conceptDisciplines = new Map();
  for (const book of models) {
    for (const label of new Set(book.disciplines.map((d) => d.label))) {
      const s = slug(label);
      if (!s) continue;
      for (const concept of book.concepts) {
        const key = slug(concept.label);
        if (!key) continue;
        if (!conceptDisciplines.has(key)) conceptDisciplines.set(key, new Set());
        conceptDisciplines.get(key).add(s);
      }
    }
    const labels = [...new Set(book.disciplines.map((d) => slug(d.label)))];
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const pair = [labels[i], labels[j]].sort();
        const key = pair.join('|');
        const entry = pairMap.get(key) || { a: pair[0], b: pair[1], sharedBooks: new Set(), sharedConcepts: new Set() };
        entry.sharedBooks.add(book.id);
        pairMap.set(key, entry);
      }
    }
  }
  for (const [concept, set] of conceptDisciplines) {
    const list = [...set];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = [list[i], list[j]].sort();
        const key = pair.join('|');
        const entry = pairMap.get(key) || { a: pair[0], b: pair[1], sharedBooks: new Set(), sharedConcepts: new Set() };
        entry.sharedConcepts.add(concept);
        pairMap.set(key, entry);
      }
    }
  }
  const labelBySlug = new Map(disciplineList.map((d) => [d.slug, d.label]));
  const connections = [...pairMap.values()]
    .map((entry) => ({
      a: { id: `discipline:${entry.a}`, slug: entry.a, label: labelBySlug.get(entry.a) || entry.a },
      b: { id: `discipline:${entry.b}`, slug: entry.b, label: labelBySlug.get(entry.b) || entry.b },
      sharedBooks: entry.sharedBooks.size,
      sharedConcepts: entry.sharedConcepts.size,
      bookIds: [...entry.sharedBooks],
      concepts: [...entry.sharedConcepts].slice(0, 8),
      strength: round(entry.sharedBooks.size + entry.sharedConcepts.size * 0.5, 2)
    }))
    .filter((entry) => entry.strength >= 1)
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 20);

  return {
    scale,
    weights: WEIGHTS,
    methods: {
      sustained: 'Active reading minutes',
      revisit: 'Sessions beyond the first',
      annotation: 'Highlights, notes and annotations',
      pages: 'Distinct pages settled on',
      completion: 'Finishing the document',
      opens: 'Opening the document (capped at 8%)'
    },
    primary,
    secondary,
    emerging,
    declining,
    disciplines: disciplineList,
    frequentConcepts,
    connections,
    interdisciplinary: {
      disciplineCount: disciplineList.length,
      connectedPairs: connections.length,
      isInterdisciplinary: disciplineList.length >= 3 && connections.some((c) => c.sharedConcepts >= 2 || c.sharedBooks >= 2)
    },
    bookWeights: scored.map((entry) => ({
      bookId: entry.book.id,
      title: entry.book.title,
      weight: round(entry.weight, 4),
      confidence: round(entry.confidence, 3),
      minutes: entry.book.minutes,
      sessions: entry.book.sessions,
      annotations: entry.book.annotationCount + entry.book.highlights,
      highlights: entry.book.highlights,
      completed: entry.book.completed,
      disciplines: entry.book.disciplines.map((d) => d.label),
      trend: trendFor(entry.currentMinutes, entry.priorMinutes, entry.book.opened ? 1 : 0, entry.priorMinutes > 0 ? 1 : 0)
    }))
  };
}

/** Flat topic rows for the distribution charts. */
function topicDistribution(interests) {
  const disciplines = interests.disciplines.map((d) => ({
    id: d.id,
    label: d.label,
    score: d.score,
    share: d.share,
    minutes: d.minutes,
    documentCount: d.documentCount,
    sessions: d.sessions,
    revisits: d.revisits,
    annotationCount: d.annotationCount,
    highlights: d.highlights,
    completedCount: d.completedCount,
    trend: d.trend,
    confidence: d.confidence,
    bookIds: d.bookIds,
    subtopics: d.subtopics.map((s) => ({
      id: s.id,
      label: s.label,
      score: s.score,
      share: s.share,
      minutes: s.minutes,
      documentCount: s.documentCount,
      sessions: s.sessions,
      revisits: s.revisits,
      annotationCount: s.annotationCount,
      highlights: s.highlights,
      completedCount: s.completedCount,
      trend: s.trend,
      confidence: s.confidence,
      bookIds: s.bookIds,
      concepts: s.concepts || []
    }))
  }));
  return {
    total: disciplines.reduce((n, d) => n + d.score, 0),
    disciplines,
    concepts: interests.frequentConcepts
  };
}

module.exports = {
  analyzeInterests,
  topicDistribution,
  documentWeight,
  documentConfidence,
  trendFor,
  WEIGHTS
};
