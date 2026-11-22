/* ============================================================================
   Knowledge Evolution: the research profile.

   A description of stored activity, not an assessment of a person. The
   distinction is enforced by the weights and by what the module refuses to do.

   What moves a subject's weight (and why):

     active minutes           a session that lasted is the strongest single signal
     distinct pages read      coverage, not just presence
     revisits                 a page returned to is a page that mattered
     annotations, notes       the reader chose to write something down
     highlights               a passage worth keeping
     completed                reaching the end is its own evidence
     an open                  worth nothing here; opening a PDF is not reading it

   An interest therefore cannot be manufactured by opening forty papers. It is
   earned by time, revisits and writing.

   Trends compare the recent third of the observed window with the third before
   it, using evidence dates. When there is not enough dated evidence the trend is
   `steady` with a stated reason, never a fabricated "emerging".

   Every correction is an override row (`pin`, `hide`, `rename`). The inferred
   values are always recomputed from evidence; an override is applied on top and
   is removable, so the profile is never edited in place.
   ========================================================================== */

const { clamp01, timestamp, monthKey, monthsBetween } = require('./contracts');
const { subjectById, disciplineLabel } = require('./taxonomy');

const DEFAULT_MONTHS = 12;

/** Engagement that belongs to one document, from its graph metrics. */
function documentEngagement(node) {
  const metrics = (node && node.metrics) || {};
  const minutes = Number(metrics.minutes) || 0;
  const distinctPages = Number(metrics.distinctPages) || 0;
  const revisits = Number(metrics.revisits) || 0;
  const annotations = Number(metrics.annotations) || 0;
  const notes = Number(metrics.notes) || 0;
  const highlights = Number(metrics.highlights) || 0;
  const completed = metrics.completed ? 1 : 0;
  return (
    minutes
    + distinctPages * 1.2
    + revisits * 1.5
    + annotations * 3
    + notes * 4
    + highlights * 2.5
    + completed * 5
  );
}

/** Nodes reachable from a subject through `mentions` edges. */
function documentsForSubject(graph, subjectNode, byId) {
  const documents = new Set();
  for (const edge of graph.edges || []) {
    if (edge.kind !== 'mentions' || edge.to !== subjectNode) continue;
    const node = byId.get(edge.from);
    if (!node) continue;
    if (node.kind === 'book' || node.kind === 'paper' || node.kind === 'note' || node.kind === 'highlight') {
      documents.add(node);
    }
  }
  return [...documents];
}

/** Compare the recent third of the window with the third before it. */
function trendOf(months) {
  const filled = months.filter((entry) => entry.weight > 0).length;
  if (!months.length || filled === 0) {
    return { trend: 'steady', reason: 'No dated activity yet, so no trend is claimed.' };
  }
  const windowSize = Math.max(1, Math.ceil(months.length / 3));
  const recent = months.slice(-windowSize);
  const previous = months.slice(-windowSize * 2, -windowSize);
  const sum = (list) => list.reduce((total, entry) => total + entry.weight, 0);
  const recentSum = sum(recent);
  const previousSum = sum(previous);
  if (previousSum <= 0 && recentSum > 0) {
    return { trend: 'emerging', reason: `First activity in the most recent ${windowSize} month${windowSize === 1 ? '' : 's'}.` };
  }
  if (previousSum > 0 && recentSum <= previousSum * 0.35) {
    return { trend: 'declining', reason: `Recent evidence is ${Math.round((recentSum / previousSum) * 100)}% of the previous period.` };
  }
  if (previousSum > 0 && recentSum > previousSum * 1.35) {
    return { trend: 'rising', reason: 'Recent evidence is higher than in the previous period.' };
  }
  return { trend: 'steady', reason: 'No material change between the two periods.' };
}

/** The month keys of the observed window, oldest first. */
function windowMonths(now, months) {
  const start = new Date(new Date(now).getTime() - months * 31 * 24 * 3600 * 1000).toISOString();
  return monthsBetween(monthKey(start), monthKey(now));
}

/**
 * Build the profile.
 *
 * @param {object} graph
 * @param {object} [options]
 * @param {object[]} [options.overrides]
 * @param {string|null} [options.resetAt]
 * @param {string} [options.now]
 * @param {number} [options.months]
 */
function buildIdentity(graph, options = {}) {
  const byId = new Map((graph.nodes || []).map((node) => [node.id, node]));
  const overrides = Array.isArray(options.overrides) ? options.overrides : [];
  const months = Math.max(3, Number(options.months) || DEFAULT_MONTHS);
  const now = timestamp(options.now) || new Date().toISOString();
  const pins = new Set(overrides.filter((entry) => entry.action === 'pin').map((entry) => entry.subjectSlug));
  const hidden = new Set(overrides.filter((entry) => entry.action === 'hide').map((entry) => entry.subjectSlug));
  const renamed = new Map(overrides.filter((entry) => entry.action === 'rename').map((entry) => [entry.subjectSlug, entry.label]));

  const documents = (graph.nodes || []).filter((node) => node.kind === 'book' || node.kind === 'paper');
  const subjects = (graph.nodes || []).filter((node) => node.kind === 'subject');
  const concepts = (graph.nodes || []).filter((node) => node.kind === 'concept');
  const monthKeys = windowMonths(now, months);

  // ------------------------------------------------------------- subjects --

  const subjectRows = [];
  for (const subject of subjects) {
    const related = documentsForSubject(graph, subject.id, byId);
    if (!related.length) continue;

    let engagement = 0;
    let minutes = 0;
    let pages = 0;
    let annotations = 0;
    let notes = 0;
    let highlights = 0;
    const evidence = [];
    const monthWeights = new Map();

    for (const node of related) {
      const score = documentEngagement(node);
      const metrics = node.metrics || {};
      engagement += score;
      minutes += Number(metrics.minutes) || 0;
      pages += Number(metrics.distinctPages) || 0;
      annotations += Number(metrics.annotations) || 0;
      notes += Number(metrics.notes) || 0;
      highlights += Number(metrics.highlights) || 0;
      const at = node.lastActivityAt || node.firstSeenAt;
      if (at) {
        const month = monthKey(at);
        if (month) monthWeights.set(month, (monthWeights.get(month) || 0) + Math.max(1, score));
      }
      if (evidence.length < 6 && score > 0) {
        evidence.push({ documentId: node.id, title: node.label, weight: Math.round(score * 10) / 10, at });
      }
    }

    const series = monthKeys.map((month) => ({ month, weight: Math.round((monthWeights.get(month) || 0) * 10) / 10 }));
    const trend = trendOf(series);
    const firstSeenAt = related.reduce((earliest, node) => {
      const at = node.firstSeenAt;
      if (!at) return earliest;
      return !earliest || at < earliest ? at : earliest;
    }, null);
    const lastActivityAt = related.reduce((latest, node) => {
      const at = node.lastActivityAt || node.firstSeenAt;
      if (!at) return latest;
      return !latest || at > latest ? at : latest;
    }, null);

    // `refId` is the contract, but a node built by an older snapshot may only
    // carry its `subject:<slug>` id; deriving the slug from the id keeps such a
    // node addressable instead of producing a profile entry with no key.
    const slug = subject.refId || String(subject.id || '').replace(/^subject:/, '');
    subjectRows.push({
      slug,
      label: renamed.get(slug) || subject.label,
      discipline: (subject.payload && subject.payload.discipline) || null,
      disciplineName: subject.payload && subject.payload.discipline ? disciplineLabel(subject.payload.discipline) : null,
      weight: Math.round(engagement * 10) / 10,
      documents: related.length,
      minutes: Math.round(minutes * 10) / 10,
      distinctPages: pages,
      annotations,
      notes,
      highlights,
      firstSeenAt,
      lastActivityAt,
      trend: trend.trend,
      trendReason: trend.reason,
      evidence,
      pinned: pins.has(slug),
      series
    });
  }

  const visible = subjectRows.filter((row) => (!hidden.has(row.slug) || row.pinned) && row.weight > 0);
  const totalWeight = visible.reduce((sum, row) => sum + row.weight, 0);
  for (const row of visible) row.share = totalWeight > 0 ? row.weight / totalWeight : 0;
  visible.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || b.weight - a.weight || b.documents - a.documents || a.slug.localeCompare(b.slug));

  // ------------------------------------------------------------ diversity --

  let entropy = 0;
  if (totalWeight > 0 && visible.length > 1) {
    for (const row of visible) {
      const share = row.weight / totalWeight;
      if (share > 0) entropy -= share * Math.log(share);
    }
    entropy /= Math.log(visible.length);
  }
  const disciplines = new Set(visible.map((row) => row.discipline).filter(Boolean));
  const diversity = {
    subjects: visible.length,
    disciplines: disciplines.size,
    entropy: Math.round(clamp01(entropy) * 100),
    label: visible.length === 0 ? 'empty' : entropy >= 0.72 ? 'interdisciplinary' : entropy >= 0.45 ? 'broad' : 'focused'
  };

  // -------------------------------------------------------------- reading --

  const hasActivity = (node) => {
    const metrics = node.metrics || {};
    return Number(metrics.opens) > 0 || Number(metrics.distinctPages) > 0 || Number(metrics.minutes) > 0;
  };
  const depth = {
    documents: documents.length,
    read: documents.filter(hasActivity).length,
    inProgress: documents.filter((node) => {
      const metrics = node.metrics || {};
      const pageCount = node.payload && node.payload.pageCount;
      const lastPage = node.payload && node.payload.lastPage;
      return Boolean(pageCount && lastPage && lastPage > 0 && lastPage < pageCount * 0.95);
    }).length,
    unread: documents.filter((node) => !hasActivity(node)).length,
    sustained: documents.filter((node) => {
      const metrics = node.metrics || {};
      return Number(metrics.minutes) >= 10 || Number(metrics.distinctPages) >= 10;
    }).length,
    minutes: Math.round(documents.reduce((sum, node) => sum + (Number((node.metrics || {}).minutes) || 0), 0)),
    pages: documents.reduce((sum, node) => sum + (Number((node.metrics || {}).distinctPages) || 0), 0),
    averageCompletion: 0
  };
  const completions = documents
    .map((node) => {
      const pageCount = node.payload && node.payload.pageCount;
      const lastPage = node.payload && node.payload.lastPage;
      if (!pageCount || !lastPage) return null;
      return clamp01(lastPage / pageCount);
    })
    .filter((value) => value != null);
  depth.averageCompletion = completions.length
    ? Math.round((completions.reduce((sum, value) => sum + value, 0) / completions.length) * 100)
    : 0;

  // ------------------------------------------------------- interdisciplinary --

  const mentionTargets = new Map();
  for (const edge of graph.edges || []) {
    if (edge.kind !== 'mentions') continue;
    if (!mentionTargets.has(edge.from)) mentionTargets.set(edge.from, []);
    const target = byId.get(edge.to);
    if (target && target.kind === 'subject') mentionTargets.get(edge.from).push(edge.to);
  }
  const pairCounts = new Map();
  for (const document of documents) {
    const unique = [...new Set(mentionTargets.get(document.id) || [])].sort();
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        const key = `${unique[i]}|${unique[j]}`;
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
    }
  }
  const interdisciplinary = [...pairCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([key, count]) => {
      const [left, right] = key.split('|');
      return {
        a: { id: left, label: (byId.get(left) || {}).label || left },
        b: { id: right, label: (byId.get(right) || {}).label || right },
        documents: count
      };
    });

  const connectedConcepts = concepts
    .slice()
    .sort((a, b) => (b.degree || 0) - (a.degree || 0) || a.id.localeCompare(b.id))
    .slice(0, 20)
    .map((node) => ({
      id: node.id,
      label: node.label,
      degree: node.degree || 0,
      documents: (node.metrics || {}).documents || 0,
      weight: node.weight || 0
    }));

  // -------------------------------------------------------------- timeline --

  const timeline = monthKeys.map((month) => {
    const entries = visible
      .map((row) => ({ slug: row.slug, label: row.label, weight: row.series.find((point) => point.month === month).weight }))
      .filter((entry) => entry.weight > 0)
      .sort((a, b) => b.weight - a.weight || a.slug.localeCompare(b.slug))
      .slice(0, 8);
    return { month, total: entries.reduce((sum, entry) => sum + entry.weight, 0), subjects: entries };
  });

  const documentWeights = documents
    .map((node) => ({
      id: node.id,
      label: node.label,
      weight: Math.round(documentEngagement(node) * 10) / 10,
      minutes: Math.round(Number((node.metrics || {}).minutes) || 0),
      completed: Boolean((node.metrics || {}).completed)
    }))
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
    .slice(0, 40);

  return {
    // An empty profile is a fact the UI has to state, not a panel that renders
    // nothing: every other surface distinguishes "no data" from "no activity".
    empty: visible.length === 0 && documents.length === 0,
    subjects: visible.slice(0, 40).map((row) => ({
      slug: row.slug,
      label: row.label,
      discipline: row.discipline,
      disciplineLabel: row.disciplineName,
      weight: row.weight,
      share: Math.round(row.share * 1000) / 1000,
      documents: row.documents,
      minutes: row.minutes,
      distinctPages: row.distinctPages,
      annotations: row.annotations,
      notes: row.notes,
      highlights: row.highlights,
      firstSeenAt: row.firstSeenAt,
      lastActivityAt: row.lastActivityAt,
      trend: row.trend,
      trendReason: row.trendReason,
      pinned: row.pinned,
      evidence: row.evidence
    })),
    diversity,
    emerging: visible.filter((row) => row.trend === 'emerging').slice(0, 8)
      .map((row) => ({ slug: row.slug, label: row.label, weight: row.weight, trendReason: row.trendReason })),
    declining: visible.filter((row) => row.trend === 'declining').slice(0, 8)
      .map((row) => ({ slug: row.slug, label: row.label, weight: row.weight, trendReason: row.trendReason })),
    connectedConcepts,
    readingDepth: depth,
    interdisciplinary,
    timeline,
    documentWeights,
    overrides: {
      pinned: [...pins].map((subjectSlug) => ({ subjectSlug, label: (subjectById(subjectSlug) || {}).label || subjectSlug })),
      hidden: [...hidden].map((subjectSlug) => ({ subjectSlug, label: (subjectById(subjectSlug) || {}).label || subjectSlug })),
      renamed: [...renamed.entries()].map(([subjectSlug, label]) => ({ subjectSlug, label }))
    },
    coverage: { documents: documents.length, subjects: visible.length, disciplines: disciplines.size },
    confidence: visible.length >= 5 && documents.length >= 5 ? 'high' : visible.length >= 2 ? 'medium' : 'low',
    observedWindow: { months, from: monthKeys[0] || null, to: monthKeys[monthKeys.length - 1] || null },
    generatedAt: now,
    resetAt: options.resetAt || null
  };
}

/** Apply the parts of an override set that filter or rename, without evidence. */
function applyOverrides(identity, overrides) {
  if (!identity) return identity;
  const hidden = new Set((overrides || []).filter((entry) => entry.action === 'hide').map((entry) => entry.subjectSlug));
  const renamed = new Map((overrides || []).filter((entry) => entry.action === 'rename').map((entry) => [entry.subjectSlug, entry.label]));
  return {
    ...identity,
    subjects: (identity.subjects || [])
      .filter((subject) => !hidden.has(subject.slug))
      .map((subject) => ({ ...subject, label: renamed.get(subject.slug) || subject.label }))
  };
}

module.exports = { buildIdentity, applyOverrides, documentEngagement, trendOf, IDENTITY_MONTHS: DEFAULT_MONTHS };
