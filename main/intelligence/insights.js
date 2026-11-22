// main/intelligence/insights.js
//
// Evidence-first insights.
//
// Two kinds leave this module and they are never mixed in the UI:
//
//   observation  a statement that restates counted data. If it says three
//                disciplines, three disciplines were counted.
//   hypothesis   an inference drawn from that data. It carries a `basis` string
//                and a lower confidence ceiling, because the data supports a
//                reading of the situation, not a fact about the reader.
//
// Every insight carries `evidence[]` entries whose `bookIds` point at real
// `books.id` rows, so the dashboard can open the documents behind a claim. An
// insight that cannot be evidenced is not emitted at all.
'use strict';

const { slug, round, clamp01, pct, logNorm, parseJson } = require('./util');

function ev(label, detail, extra = {}) {
  return Object.assign({ label, detail }, extra);
}

function booksEvidence(title, models, limit = 5) {
  const books = models.slice(0, limit);
  if (!books.length) return null;
  return ev(
    title || 'Documents',
    books.map((b) => b.title).join(' · '),
    { kind: 'books', bookIds: books.map((b) => b.id), count: models.length }
  );
}

function confidence(base, { evidence = 0, minutes = 0, documents = 0 } = {}) {
  return round(
    clamp01(
      base +
      0.12 * logNorm(evidence, 6) +
      0.12 * logNorm(minutes, 120) +
      0.1 * logNorm(documents, 4)
    ),
    3
  );
}

/**
 * @param {object} input
 *   models, interests, totals, engagement, newTopics, reading, range, connections
 */
function buildInsights({ models, interests, totals, engagement, newTopics, reading, range }) {
  const out = [];
  const top = interests.disciplines[0] || null;
  const scopedRead = models.filter((m) => m.minutes > 0 || m.annotationCount + m.highlights > 0);

  // --- Observation: where the time actually went ---------------------------
  if (top && totals.readingMinutes > 0) {
    const disciplineBooks = models.filter((m) => m.disciplines.some((d) => slug(d.label) === top.slug));
    const evidence = [
      ev('Reading time', `${round(top.minutes, 1)} minutes attributed to ${top.label}`, { kind: 'metric', value: top.minutes, unit: 'minutes' }),
      ev('Share of period', `${top.weightPercent}% of weighted interest`, { kind: 'metric', value: top.weightPercent, unit: '%' }),
      ev('Engagement', `${top.sessions} sessions · ${top.annotationCount} annotations · ${top.completedCount} finished`, { kind: 'metric' })
    ];
    const books = booksEvidence('Documents behind this', disciplineBooks, 5);
    if (books) evidence.push(books);
    out.push({
      id: 'observation:dominant-subject',
      kind: 'observation',
      category: 'interest',
      title: `${top.label} is your most active subject in this period`,
      body: `${pct(top.minutes, totals.readingMinutes)}% of your recorded reading time went to ${top.label}, across ${top.documentCount} ${top.documentCount === 1 ? 'document' : 'documents'} and ${top.sessions} reading ${top.sessions === 1 ? 'session' : 'sessions'}.`,
      confidence: confidence(0.55, { evidence: evidence.length, minutes: top.minutes, documents: top.documentCount }),
      period: range.label,
      evidence,
      actions: [{ type: 'topic', label: `Open ${top.label}`, payload: { topicId: top.id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: emerging interests -------------------------------------
  for (const topic of interests.emerging.slice(0, 2)) {
    if (topic.minutes < 5) continue;
    const books = models.filter((m) => m.disciplines.some((d) => slug(d.label) === topic.slug));
    const evidence = [
      ev('Recent reading', `${topic.minutesRecent} minutes in this period`, { kind: 'metric', value: topic.minutesRecent, unit: 'minutes' }),
      ev('Previous period', topic.minutesPrior > 0 ? `${topic.minutesPrior} minutes` : 'No recorded reading time', { kind: 'metric', value: topic.minutesPrior, unit: 'minutes' }),
      booksEvidence('Documents read', books, 4)
    ].filter(Boolean);
    out.push({
      id: `observation:emerging:${topic.slug}`,
      kind: 'observation',
      category: 'interest',
      title: `${topic.label} is emerging in your recent reading`,
      body: `You recorded ${topic.minutesRecent} minutes on ${topic.label} in this period${topic.minutesPrior > 0 ? `, against ${topic.minutesPrior} minutes in the previous period` : ', where the previous period had no recorded reading time'}. That is ${topic.documentCount} ${topic.documentCount === 1 ? 'document' : 'documents'}.`,
      confidence: confidence(0.5, { evidence: evidence.length, minutes: topic.minutesRecent, documents: topic.documentCount }),
      period: range.label,
      evidence,
      actions: [{ type: 'topic', label: `Open ${topic.label}`, payload: { topicId: topic.id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Hypothesis: a direction the data suggests --------------------------
  const emergingLabels = interests.emerging.map((t) => t.label);
  const primaryLabels = interests.primary.map((t) => t.label);
  if (emergingLabels.length >= 2 && primaryLabels.length >= 1) {
    const evidence = [
      ev('Primary interest', primaryLabels.slice(0, 3).join(' · '), { kind: 'topics' }),
      ev('Emerging interests', emergingLabels.slice(0, 3).join(' · '), { kind: 'topics' }),
      ev('Supporting activity', `${round(totals.readingMinutes, 1)} minutes of active reading in ${range.label.toLowerCase()}`, { kind: 'metric' })
    ];
    out.push({
      id: 'hypothesis:direction',
      kind: 'hypothesis',
      category: 'interest',
      title: `Your reading may be moving toward ${emergingLabels.slice(0, 2).join(' and ')}`,
      body: `Two interests are rising at the same time: ${emergingLabels.slice(0, 3).join(', ')}. Read together with your established work in ${primaryLabels[0]}, that pattern is consistent with a shift in direction. This is an inference from activity, not a statement about what you know.`,
      basis: 'Recent versus previous reading minutes, and which documents those minutes belong to.',
      confidence: confidence(0.34, { evidence: 3, minutes: totals.readingMinutes, documents: totals.documentsWithReading }),
      period: range.label,
      evidence,
      actions: [{ type: 'topic', label: 'Review the evidence', payload: { topicId: interests.emerging[0].id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: declining interest ------------------------------------
  for (const topic of interests.declining.slice(0, 1)) {
    if (topic.minutesPrior < 10) continue;
    const books = models.filter((m) => m.disciplines.some((d) => slug(d.label) === topic.slug));
    out.push({
      id: `observation:declining:${topic.slug}`,
      kind: 'observation',
      category: 'interest',
      title: `${topic.label} activity is down in this period`,
      body: `You recorded ${topic.minutesRecent} minutes on ${topic.label} in this period and ${topic.minutesPrior} minutes in the previous one. Documents are still in your library; they simply saw less activity.`,
      confidence: confidence(0.5, { evidence: 2, minutes: topic.minutesPrior, documents: topic.documentCount }),
      period: range.label,
      evidence: [
        ev('Recent reading', `${topic.minutesRecent} minutes`, { kind: 'metric' }),
        ev('Prior reading', `${topic.minutesPrior} minutes`, { kind: 'metric' }),
        booksEvidence('Documents in this subject', books, 4)
      ].filter(Boolean),
      actions: [{ type: 'topic', label: `Open ${topic.label}`, payload: { topicId: topic.id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: interdisciplinary structure ---------------------------
  if (interests.interdisciplinary.isInterdisciplinary) {
    const connections = interests.connections.slice(0, 3);
    out.push({
      id: 'observation:interdisciplinary',
      kind: 'observation',
      category: 'connection',
      title: `Your reading spans ${interests.disciplines.length} connected research disciplines`,
      body: `Your library contains documents in ${interests.disciplines.length} disciplines, with ${interests.connections.length} evidenced connections between them${connections.length ? `. The strongest is ${connections[0].a.label} ↔ ${connections[0].b.label}, sharing ${connections[0].sharedConcepts} concepts` : ''}.`,
      confidence: confidence(0.6, { evidence: connections.length, minutes: totals.readingMinutes, documents: totals.documents }),
      period: range.label,
      evidence: connections.map((c) => ev(
        'Shared ground',
        `${c.a.label} ↔ ${c.b.label}: ${c.sharedConcepts} shared concepts, ${c.sharedBooks} shared documents`,
        { kind: 'connection', bookIds: c.bookIds, concepts: c.concepts }
      )),
      actions: [{ type: 'topic', label: 'Inspect topics', payload: { topicId: interests.disciplines[0].id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: recurring concept without a dedicated document --------
  const dedicated = new Set();
  for (const book of models) {
    for (const tag of [...book.disciplines, ...book.subtopics]) dedicated.add(slug(tag.label));
  }
  const uncovered = interests.frequentConcepts
    .filter((concept) => concept.documentCount >= 3 && !dedicated.has(concept.slug))
    .slice(0, 2);
  for (const concept of uncovered) {
    const books = models.filter((m) => m.id != null && concept.documentIds.includes(m.id));
    out.push({
      id: `observation:recurring:${concept.slug}`,
      kind: 'observation',
      category: 'gap',
      title: `${concept.label} recurs across ${concept.documentCount} documents but has no dedicated document`,
      body: `${concept.label} appears in the metadata of ${concept.documentCount} documents in your library. None of them is filed under it as a primary subject, so the concept is being met inside other work rather than studied directly.`,
      confidence: confidence(0.55, { evidence: 2, minutes: concept.minutes, documents: concept.documentCount }),
      period: range.label,
      evidence: [
        ev('Coverage', `${concept.documentCount} documents`, { kind: 'metric', value: concept.documentCount }),
        booksEvidence('Where it appears', books, 4)
      ].filter(Boolean),
      actions: [{ type: 'library', label: `Search “${concept.label}”`, payload: { query: concept.label } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Hypothesis: foundational gap --------------------------------------
  const citationGap = foundationalGap(models, interests);
  if (citationGap) out.push(citationGap);

  // --- Observation: engagement shape -------------------------------------
  const markings = models.reduce((n, m) => n + m.highlights + m.annotationCount, 0);
  const mostAnnotated = models
    .filter((m) => m.highlights + m.annotationCount > 0)
    .sort((a, b) => b.highlights + b.annotationCount - (a.highlights + a.annotationCount))[0];
  if (mostAnnotated && markings >= 5) {
    out.push({
      id: 'observation:annotation-focus',
      kind: 'observation',
      category: 'habit',
      title: `Most of your annotations are in one document`,
      body: `${mostAnnotated.highlights + mostAnnotated.annotationCount} of your ${markings} highlights and notes (${pct(mostAnnotated.highlights + mostAnnotated.annotationCount, markings)}%) are in “${mostAnnotated.title}”.`,
      confidence: confidence(0.6, { evidence: 1, minutes: mostAnnotated.minutes, documents: 1 }),
      period: range.label,
      evidence: [
        ev('Annotations', `${mostAnnotated.highlights + mostAnnotated.annotationCount} marks`, { kind: 'metric', bookIds: [mostAnnotated.id] }),
        ev('Reading time', `${mostAnnotated.minutes} minutes`, { kind: 'metric', bookIds: [mostAnnotated.id] }),
        ev('Progress', `${Math.round(mostAnnotated.progress * 100)}%`, { kind: 'metric', bookIds: [mostAnnotated.id] })
      ],
      actions: [{ type: 'book', label: 'Open document', payload: { bookId: mostAnnotated.id } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: habit shift ------------------------------------------
  const priorMinutes = totals.prior ? totals.prior.readingMinutes : 0;
  if (priorMinutes >= 20 && totals.readingMinutes > 0) {
    const delta = totals.prior.deltaPercent;
    if (delta != null && Math.abs(delta) >= 25) {
      const direction = delta > 0 ? 'increased' : 'decreased';
      out.push({
        id: 'observation:habit-shift',
        kind: 'observation',
        category: 'habit',
        title: `Reading time has ${direction} compared with the previous period`,
        body: `You recorded ${round(totals.readingMinutes, 1)} minutes in this period against ${round(priorMinutes, 1)} minutes in the preceding ${range.days} days: ${Math.abs(delta)}% ${direction === 'increased' ? 'more' : 'less'}.`,
        confidence: confidence(0.6, { evidence: 2, minutes: totals.readingMinutes }),
        period: range.label,
        evidence: [
          ev('This period', `${round(totals.readingMinutes, 1)} minutes across ${totals.activeDays} active days`, { kind: 'metric' }),
          ev('Previous period', `${round(priorMinutes, 1)} minutes`, { kind: 'metric' }),
          ev('Source', totals.readingSource.label, { kind: 'method' })
        ],
        actions: [],
        generatedBy: 'intelligence-rules/1'
      });
    }
  }

  // --- Observation: breadth gained ---------------------------------------
  if (newTopics.length >= 3) {
    out.push({
      id: 'observation:new-topics',
      kind: 'observation',
      category: 'connection',
      title: `${newTopics.length} subjects entered your library in this period`,
      body: `New documents introduced ${newTopics.slice(0, 4).map((t) => t.label).join(', ')}${newTopics.length > 4 ? ` and ${newTopics.length - 4} more` : ''}. This counts subjects that were not present in your library before ${range.from}.`,
      confidence: confidence(0.55, { evidence: newTopics.length, minutes: totals.readingMinutes, documents: newTopics.length }),
      period: range.label,
      evidence: newTopics.slice(0, 6).map((topic) => ev(
        topic.label,
        `First document: ${topic.firstBookTitle} (${topic.date})`,
        { kind: 'topic', bookIds: topic.bookIds.slice(0, 5) }
      )),
      actions: [{ type: 'library', label: 'Browse new documents', payload: { sort: 'created_at' } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  // --- Observation: completion gap ---------------------------------------
  if (totals.opened >= 5 && engagement.metrics[0].value < 35) {
    out.push({
      id: 'observation:completion-gap',
      kind: 'observation',
      category: 'habit',
      title: 'Many documents are started but few are finished',
      body: `${totals.inProgress} documents are in progress and ${totals.completed} are finished. Completion is ${engagement.metrics[0].value}% of opened documents in this library.`,
      confidence: confidence(0.55, { evidence: 2, documents: totals.opened }),
      period: range.label,
      evidence: [
        ev('In progress', String(totals.inProgress), { kind: 'metric' }),
        ev('Completed', String(totals.completed), { kind: 'metric' }),
        booksEvidence('Recently opened, unfinished', models.filter((m) => m.opened && !m.completed), 4)
      ].filter(Boolean),
      actions: [{ type: 'library', label: 'Show documents in progress', payload: { filter: 'inprogress' } }],
      generatedBy: 'intelligence-rules/1'
    });
  }

  return out.sort((a, b) => (a.kind === b.kind ? b.confidence - a.confidence : a.kind === 'observation' ? -1 : 1));
}

/**
 * A citation-shaped foundation gap, only when the metadata actually supports it.
 *
 * It needs papers whose references were captured. Without them, nothing is
 * emitted: "you have not read the foundational work" is not a claim that can be
 * made from a lack of files.
 */
function foundationalGap(models, interests) {
  const readPapers = models.filter((m) => m.isPaper && (m.minutes > 0 || m.sessions > 0) && Array.isArray(m.researchReferences) && m.researchReferences.length);
  if (readPapers.length < 2) return null;
  const libraryTitles = new Set(models.map((m) => String(m.title || '').toLowerCase()));
  const counts = new Map();
  for (const paper of readPapers) {
    const seenInThisPaper = new Set();
    for (const reference of paper.researchReferences) {
      const title = typeof reference === 'string' ? reference : reference && (reference.title || reference.name);
      if (!title) continue;
      const key = String(title).trim();
      if (key.length < 8 || libraryTitles.has(key.toLowerCase())) continue;
      if (seenInThisPaper.has(key)) continue;
      seenInThisPaper.add(key);
      const entry = counts.get(key) || { title: key, citedBy: [], count: 0 };
      entry.citedBy.push(paper.id);
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  const missing = [...counts.values()].filter((entry) => entry.count >= 2).sort((a, b) => b.count - a.count).slice(0, 5);
  if (!missing.length) return null;
  const discipline = interests.primary[0] ? interests.primary[0].label : 'your field';
  return {
    id: 'hypothesis:foundation-gap',
    kind: 'hypothesis',
    category: 'gap',
    title: `You may be missing foundational work in ${discipline}`,
    body: `${missing.length} references are cited by more than one paper you have read but are not in your library. That is consistent with reading current work without its foundations; it is not proof, because a reference can be background rather than prerequisite.`,
    basis: 'Reference lists captured for papers you have read, matched against your library titles.',
    confidence: 0.38,
    period: null,
    evidence: [
      ev('Most-cited missing references', missing.slice(0, 4).map((m) => m.title).join(' · '), {
        kind: 'references',
        bookIds: [...new Set(missing.flatMap((m) => m.citedBy))].slice(0, 6)
      }),
      ev('Papers read with captured references', String(readPapers.length), { kind: 'metric' })
    ],
    actions: [{ type: 'library', label: `Search ${discipline}`, payload: { query: discipline } }],
    generatedBy: 'intelligence-rules/1'
  };
}

/** A compact form for the dashboard header: the strongest observation and hypothesis. */
function summarize(insights) {
  return {
    observations: insights.filter((i) => i.kind === 'observation').length,
    hypotheses: insights.filter((i) => i.kind === 'hypothesis').length,
    lead: insights[0] || null
  };
}

module.exports = { buildInsights, summarize, foundationalGap };
