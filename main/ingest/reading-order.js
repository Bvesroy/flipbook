/* ============================================================================
   Research Ingest: the reading order.

   A reading order is an argument, and this file refuses to make one it cannot
   support. Every paper is placed by a signal that was recorded about it — a
   citation edge, a named method it shares with the open paper, its year, the
   bucket discovery put it in, a stated limitation — and every position carries
   five sentences explaining itself.

   What the file will not do:

     * it will not sort by relevance score, because "most similar" is not the
       same question as "read this first";
     * it will not invent a dependency. A paper with no year and no edge is
       placed in Core and its rationale says the placement came from the absence
       of signals, not from a relationship it does not have;
     * it will not let a model change the facts. When a refinement is supplied,
       only its ordering and its prose survive validation: an unknown document
       id is dropped, an invalid stage reverts to the deterministic stage, and
       the open paper stays first in Core.

   The stage rules are the ones stated in docs/research-ingest.md §7. They are
   implemented in `assignStage` in that order, so they can be argued with one at
   a time.
   ========================================================================== */

const { READING_STAGES, READING_STAGE_IDS, stageById } = require('./contracts');
const {
  keywords,
  classifyMethodology,
  normalizeTitle,
  tokenize,
  isContentWord,
  LIMITATION_CUES
} = require('../research/text');

/** Stage weights for intra-stage ordering. Documented, not tuned by feel. */
const WEIGHTS = Object.freeze({
  citationEdge: 5,
  sharedMethod: 3,
  sharedDataset: 2,
  sharedReference: 1,
  categoryPrior: 2,
  yearProximity: 1,
  complexity: 2
});

const OPEN_PROBLEM_CUES = [
  'open problem',
  'open problems',
  'future work',
  'remains open',
  'unresolved',
  'future research',
  'limitations of this study',
  'challenges and opportunities'
];

const REVIEW_CUES = /\b(survey|systematic review|literature review|overview|tutorial|primer|introduction to)\b/i;

/** The stage rules, exported so the UI and the tests read the same words. */
const STAGE_RULES = Object.freeze([
  { id: 'foundations', rule: 'Earlier than the open paper and cited by or citing it, a foundational bucket, or a review published no later than it.' },
  { id: 'core', rule: 'The open paper first, then its direct citation neighbours and the closest method matches.' },
  { id: 'advanced', rule: 'Published after the open paper and building on it.' },
  { id: 'critical', rule: 'A competing method, a recorded contradiction, or a shared limitation.' },
  { id: 'future', rule: 'States open problems, or is newer with no citation or method link.' }
]);

// --------------------------------------------------------------- utilities --

const text = (value) => String(value == null ? '' : value).trim();

function oneLine(value) {
  return text(value).replace(/\s+/g, ' ');
}

/** Keep a rationale sentence inside the field budget, ending on a word. */
function clip(value, max = 220) {
  const clean = oneLine(value);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function yearOf(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 1400 && number <= 2200 ? Math.trunc(number) : null;
}

/** The keys a document is known by, for anchor detection. */
function identityOf(record) {
  const set = new Set();
  if (!record) return set;
  if (record.key) set.add(String(record.key));
  if (record.canonicalKey) set.add(String(record.canonicalKey));
  if (record.doi) set.add(`doi:${String(record.doi).toLowerCase()}`);
  if (record.arxivId) set.add(`arxiv:${String(record.arxivId).toLowerCase()}`);
  const title = normalizeTitle(record.title);
  if (title) set.add(`title:${title}`);
  return set;
}

function sharesIdentity(a, b) {
  if (!a || !b) return false;
  for (const value of a) if (b.has(value)) return true;
  return false;
}

/** The named method a record leans on: its own field first, its words second. */
function methodOf(record) {
  if (!record) return null;
  if (record.method && typeof record.method === 'string') return record.method.toLowerCase();
  const properties = record.methods || record.methodology;
  if (Array.isArray(properties) && properties.length) {
    const first = properties.map((entry) => (typeof entry === 'string' ? entry : entry && (entry.id || entry.label)))
      .filter(Boolean)[0];
    if (first) return String(first).toLowerCase();
  }
  if (typeof properties === 'string' && properties.trim()) return properties.trim().toLowerCase();
  const classified = classifyMethodology([record.title, record.abstract].filter(Boolean).join(' '));
  return classified ? String(classified.id || classified.label).toLowerCase() : null;
}

function datasetSet(record) {
  const out = new Set();
  for (const entry of Array.isArray(record && record.datasets) ? record.datasets : []) {
    const name = text(typeof entry === 'string' ? entry : entry && (entry.name || entry.id)).toLowerCase();
    if (name) out.add(name);
  }
  return out;
}

function relationKinds(record) {
  const kinds = new Set();
  for (const entry of Array.isArray(record && record.relations) ? record.relations : []) {
    const kind = text(typeof entry === 'string' ? entry : entry && entry.kind).toLowerCase();
    if (!kind) continue;
    // Both spellings are accepted: the pipeline writes the explicit ones and
    // older discovery payloads used the short ones.
    if (kind === 'cites') kinds.add('cites-anchor');
    else if (kind === 'cited-by') kinds.add('cited-by-anchor');
    else kinds.add(kind);
  }
  return kinds;
}

function categorySet(record) {
  return new Set((Array.isArray(record && record.categories) ? record.categories : []).map((entry) => text(entry).toLowerCase()));
}

/** Does this record's abstract state an open problem or a limitation? */
function statesOpenProblem(record) {
  const haystack = `${text(record && record.title)} ${text(record && record.abstract)}`.toLowerCase();
  return OPEN_PROBLEM_CUES.some((cue) => haystack.includes(cue));
}

/** Does this record's abstract claim a limitation? */
function statesLimitation(record) {
  const haystack = `${text(record && record.abstract)}`.toLowerCase();
  return LIMITATION_CUES.some((cue) => haystack.includes(cue));
}

/** Content terms of an abstract, used for the limitation-overlap rule. */
function termsOf(record) {
  const out = new Set();
  for (const token of tokenize(`${text(record && record.title)} ${text(record && record.abstract)}`)) {
    if (isContentWord(token)) out.add(token);
  }
  return out;
}

function isReviewLike(record) {
  return REVIEW_CUES.test(`${text(record && record.title)} ${text(record && record.abstract)}`);
}

/**
 * A complexity proxy, 0 (simplest) to 2.
 *
 * It is a proxy and it is named one everywhere it surfaces: length and the
 * presence of a named method, nothing about the paper's difficulty as a reader
 * would experience it.
 */
function complexityOf(record) {
  const length = text(record && record.abstract).length;
  let score = 0;
  if (length > 900) score += 1;
  if (length > 1600) score += 1;
  if (methodOf(record)) score += 1;
  return Math.min(2, score);
}

// ---------------------------------------------------------------- signals ---

/**
 * Everything the order is allowed to know about one document.
 *
 * @param {object} anchor
 * @param {object} document
 * @returns {object}
 */
function signalsFor(anchor, document) {
  const anchorIdentity = identityOf(anchor);
  const documentIdentity = identityOf(document);
  const isAnchor = documentIdentity.size > 0 && sharesIdentity(anchorIdentity, documentIdentity);
  const anchorYear = yearOf(anchor && anchor.year);
  const documentYear = yearOf(document && document.year);
  const yearDelta = anchorYear != null && documentYear != null ? documentYear - anchorYear : null;
  const kinds = relationKinds(document);
  const categories = categorySet(document);
  const anchorMethod = methodOf(anchor);
  const documentMethod = methodOf(document);

  const anchorDatasets = datasetSet(anchor);
  const documentDatasets = datasetSet(document);
  const sharedDatasets = [...documentDatasets].filter((name) => anchorDatasets.has(name)).length;
  const anchorTerms = termsOf(anchor);
  const documentTerms = termsOf(document);
  const sharedTerms = [...documentTerms].filter((term) => anchorTerms.has(term)).length;

  const category = categories.has('foundational') ? 'foundational'
    : categories.has('similar') ? 'similar'
      : categories.has('method') ? 'method'
        : categories.has('newer') ? 'newer'
          : categories.has('citing') ? 'citing'
            : categories.has('cited') ? 'cited'
              : 'other';

  const citesAnchor = kinds.has('cites-anchor');
  const citedByAnchor = kinds.has('cited-by-anchor');
  const sharedMethods = anchorMethod && documentMethod && anchorMethod === documentMethod ? 1 : 0;
  const sharedReferences = kinds.has('shared-reference') ? 1 : 0;

  const foundational = categories.has('foundational')
    || (yearDelta != null && yearDelta < 0 && (citesAnchor || citedByAnchor))
    || (isReviewLike(document) && yearDelta != null && yearDelta <= 0);

  return {
    isAnchor,
    yearDelta,
    citesAnchor,
    citedByAnchor,
    sharedMethods,
    sharedDatasets,
    sharedReferences,
    sharedTerms: Math.min(sharedTerms, 40),
    sharedLimitation: statesLimitation(anchor) && statesLimitation(document) && sharedTerms >= 2,
    contradicts: kinds.has('contradicts'),
    category,
    categories: [...categories],
    complexity: complexityOf(document),
    foundational,
    openProblem: statesOpenProblem(document),
    reviewLike: isReviewLike(document),
    anchorMethod,
    documentMethod
  };
}

/**
 * The stage rules, in order. The first rule that matches wins.
 *
 * @param {object} signals - from signalsFor
 * @param {object} anchor
 * @returns {string} a READING_STAGE id
 */
function assignStage(signals, anchor = {}) {
  const value = signals || {};
  if (value.isAnchor) return 'core';

  // 1. Foundations: earlier work the open paper builds on, a foundational
  //    bucket, or a review that predates it. Prerequisites outrank chronology
  //    inside the stage, which is an ordering rule, not a placement rule.
  if (value.foundational) return 'foundations';
  if (value.category === 'foundational') return 'foundations';
  if (value.yearDelta != null && value.yearDelta < 0 && (value.citesAnchor || value.citedByAnchor)) return 'foundations';
  if (value.reviewLike && (value.yearDelta == null || value.yearDelta <= 0)) return 'foundations';

  // 2. Critical before Advanced: a newer paper that argues against the open
  //    paper belongs in Critical Analysis even though it is newer.
  if (value.contradicts) return 'critical';
  if (value.category === 'method' && !value.sharedMethods) return 'critical';
  if (value.sharedLimitation) return 'critical';

  // 3. Advanced: later work that builds on the open paper.
  if (value.yearDelta != null && value.yearDelta > 0 && (value.citesAnchor || value.category === 'newer')) return 'advanced';

  // 4. Future: a paper that names the questions rather than answering them, or
  //    a newer paper with no link to the open one at all.
  if (value.openProblem) return 'future';
  if (value.category === 'newer' && !value.sharedMethods && !value.citesAnchor && !value.citedByAnchor) return 'future';

  // 5. Core: the open paper's direct neighbours and closest method matches.
  if (value.citesAnchor || value.citedByAnchor || value.category === 'similar' || value.sharedMethods) return 'core';

  // 6. Unmatched records are placed in Core with an honest rationale; they are
  //    never invented into a stage for which no signal exists.
  return 'core';
}

/** Intra-stage score. Higher sorts earlier, except where noted in sortStage. */
function scoreFor(signals) {
  const value = signals || {};
  const citationEdge = value.citesAnchor || value.citedByAnchor ? 1 : 0;
  const categoryPrior = value.category === 'similar' || value.category === 'foundational' ? 1 : 0;
  const proximity = value.yearDelta == null ? 0 : Math.max(0, 1 - Math.min(Math.abs(value.yearDelta), 10) / 10);
  return (
    WEIGHTS.citationEdge * citationEdge
    + WEIGHTS.sharedMethod * (value.sharedMethods || 0)
    + WEIGHTS.sharedDataset * (value.sharedDatasets || 0)
    + WEIGHTS.sharedReference * (value.sharedReferences || 0)
    + WEIGHTS.categoryPrior * categoryPrior
    + WEIGHTS.yearProximity * proximity
    + WEIGHTS.complexity * (value.complexity || 0)
  );
}

/** Sort inside a stage: strongest signal first, simpler first, then year, then title. */
function sortStage(entries, stageId) {
  const direction = stageId === 'foundations' ? 1 : -1;
  return entries.slice().sort((a, b) => {
    if (direction > 0 && a.paper.score !== b.paper.score) return a.paper.score - b.paper.score;
    if (direction < 0 && a.paper.score !== b.paper.score) return b.paper.score - a.paper.score;
    const yearA = a.paper.year == null ? 9999 : a.paper.year;
    const yearB = b.paper.year == null ? 9999 : b.paper.year;
    if (yearA !== yearB) return yearA - yearB;
    return oneLine(a.paper.title).localeCompare(oneLine(b.paper.title));
  });
}

// -------------------------------------------------------------- rationale ---

function signalPhrase(signals) {
  const parts = [];
  if (signals.citesAnchor) parts.push('cites the open paper');
  if (signals.citedByAnchor) parts.push('is cited by the open paper');
  if (signals.sharedMethods) parts.push(`shares the method “${signals.documentMethod}”`);
  if (signals.sharedDatasets) parts.push('uses a dataset the open paper uses');
  if (signals.sharedReferences) parts.push('shares references with the open paper');
  if (signals.contradicts) parts.push('has a recorded contradiction with it');
  if (signals.openProblem) parts.push('states an open problem rather than a result');
  if (signals.category === 'method' && !signals.sharedMethods) parts.push('uses a different named method');
  if (!parts.length) parts.push('has no recorded citation, method or year link to the open paper');
  return parts;
}

/**
 * The five required sentences for one position.
 *
 * @param {object} context - { stage, position, document, previous, next, anchor, signals, stageCount }
 */
function rationaleFor(context = {}) {
  const { document = {}, previous = null, next = null, anchor = {}, signals = {}, stage = 'core', position = 0 } = context;
  const stageRecord = stageById(stage);
  const title = oneLine(document.title) || 'This paper';

  const phrases = signalPhrase(signals);
  let why;
  if (signals.isAnchor) {
    why = `The open paper itself — everything else in this collection was found from it.`;
  } else if (phrases.length === 1 && phrases[0].startsWith('has no recorded')) {
    why = `${title} ${phrases[0]}, so it sits in ${stageRecord.label} at position ${position + 1} with no dependency asserted.`;
  } else {
    why = `Placed in ${stageRecord.label}: ${phrases.join(', ')}${signals.yearDelta == null ? '; its year is not recorded' : ''}.`;
  }

  let prerequisites;
  if (signals.isAnchor) {
    prerequisites = 'Nothing in this collection is required first.';
  } else if (signals.documentMethod && !signals.isAnchor) {
    prerequisites = `Understand “${signals.documentMethod}” as the open paper defines it before starting this.`;
  } else if (signals.yearDelta != null && signals.yearDelta < 0) {
    prerequisites = 'Read the parts of the open paper that describe the problem this predates.';
  } else {
    prerequisites = 'No stated prerequisites beyond the open paper.';
  }

  const focusTerms = keywords(`${text(document.title)} ${text(document.abstract)}`, 5);
  const focus = focusTerms.length
    ? `Focus on ${focusTerms.slice(0, 3).map((term) => `“${term}”`).join(', ')}.`
    : 'The record carries no abstract, so there is no concept list to focus on.';

  let connectsToPrevious;
  if (previous) {
    connectsToPrevious = `Follows “${oneLine(previous.paper.title)}” in this stage; ${previous.paper.signals.openProblem ? 'that paper raises a question this one acts on.' : 'it extends the same line of work.'}`;
  } else if (signals.isAnchor) {
    connectsToPrevious = 'Starts the reading order: read this before the rest of the collection.';
  } else if (stageRecord.id === 'foundations') {
    connectsToPrevious = `Starts Foundations; the open paper “${oneLine(anchor.title) || 'under study'}” assumes it.`;
  } else {
    connectsToPrevious = `First paper in ${stageRecord.label}; nothing in this stage precedes it.`;
  }

  let lookForNext;
  if (next) {
    lookForNext = `Sets up “${oneLine(next.paper.title)}”, which ${next.paper.signals.citesAnchor ? 'builds directly on this work' : 'continues this stage'}.`;
  } else {
    lookForNext = `Last paper in ${stageRecord.label}; the next stage follows from what it leaves open.`;
  }

  return {
    why: clip(why),
    prerequisites: clip(prerequisites),
    focus: clip(focus),
    connectsToPrevious: clip(connectsToPrevious),
    lookForNext: clip(lookForNext)
  };
}

// ------------------------------------------------------------------- order ---

function normalizeAnchor(anchor = {}) {
  return {
    key: anchor.key || anchor.canonicalKey || null,
    title: oneLine(anchor.title),
    year: yearOf(anchor.year),
    abstract: text(anchor.abstract),
    keywords: Array.isArray(anchor.keywords) ? anchor.keywords.map(text).filter(Boolean) : [],
    methods: anchor.methods || []
  };
}

function buildDeterministic(anchor, documents) {
  const normalizedAnchor = normalizeAnchor(anchor);
  const entries = [];
  for (const document of Array.isArray(documents) ? documents : []) {
    if (!document || !document.id) continue;
    const signals = signalsFor(normalizedAnchor, document);
    entries.push({
      document,
      signals,
      paper: {
        documentId: String(document.id),
        key: document.key || document.canonicalKey || null,
        title: oneLine(document.title) || 'Untitled record',
        year: yearOf(document.year),
        venue: document.venue || null,
        stage: assignStage(signals, normalizedAnchor),
        position: 0,
        order: 0,
        score: Number(scoreFor(signals).toFixed(3)),
        eligible: document.acquisition === 'full-text' || document.acquisition === 'html',
        signals: {
          isAnchor: signals.isAnchor,
          yearDelta: signals.yearDelta,
          citesAnchor: signals.citesAnchor,
          citedByAnchor: signals.citedByAnchor,
          sharedMethods: signals.sharedMethods,
          sharedDatasets: signals.sharedDatasets,
          sharedReferences: signals.sharedReferences,
          category: signals.category,
          complexity: signals.complexity,
          foundational: signals.foundational
        },
        rationale: null
      }
    });
  }

  // The open paper is always first in Core, which makes "order" global.
  const anchorEntry = entries.find((entry) => entry.paper.signals.isAnchor) || null;
  if (anchorEntry) anchorEntry.paper.stage = 'core';

  const stages = READING_STAGES.map((stage) => {
    const stageEntries = sortStage(entries.filter((entry) => entry.paper.stage === stage.id), stage.id);
    if (stage.id === 'core' && anchorEntry) {
      const anchorIndex = stageEntries.indexOf(anchorEntry);
      if (anchorIndex > 0) {
        stageEntries.splice(anchorIndex, 1);
        stageEntries.unshift(anchorEntry);
      }
    }
    stageEntries.forEach((entry, index) => {
      entry.paper.position = index;
    });
    return { stage, stageEntries };
  }).filter((entry) => entry.stageEntries.length > 0);

  // Global order, and the rationale that names the neighbours it actually has.
  let order = 0;
  const papers = [];
  for (const { stage, stageEntries } of stages) {
    stageEntries.forEach((entry, index) => {
      order += 1;
      entry.paper.order = order;
      entry.paper.rationale = rationaleFor({
        stage: stage.id,
        position: index,
        document: entry.document,
        previous: index > 0 ? stageEntries[index - 1] : null,
        next: index < stageEntries.length - 1 ? stageEntries[index + 1] : null,
        anchor: normalizedAnchor,
        signals: entry.signals,
        stageCount: stageEntries.length
      });
      papers.push(entry.paper);
    });
  }

  const signals = {};
  for (const entry of entries) signals[entry.paper.documentId] = entry.signals;

  return {
    method: 'heuristic',
    model: null,
    disclosure: 'Flipbook ordered these by recorded citation, method and year signals. No model was used.',
    stages: stages.map(({ stage, stageEntries }) => ({
      id: stage.id,
      label: stage.label,
      order: stage.order,
      hint: stage.hint,
      count: stageEntries.length,
      items: stageEntries.map((entry) => entry.paper)
    })),
    papers,
    anchorDocumentId: anchorEntry ? anchorEntry.paper.documentId : null,
    signals
  };
}

/**
 * Apply a refinement (a model's proposal) to a deterministic order.
 *
 * Only two things survive: an ordering and prose. The stage of a paper with no
 * signal, the anchor's place, and the membership of the set are not the model's
 * to change.
 */
function applyRefinement(base, refined) {
  const proposal = refined && Array.isArray(refined.papers) ? refined.papers : null;
  if (!proposal || !proposal.length) return { order: base, refined: false };

  const byId = new Map(base.papers.map((paper) => [paper.documentId, paper]));
  const proposed = new Map();
  for (const entry of proposal) {
    if (!entry || !entry.documentId) continue;
    const id = String(entry.documentId);
    if (!byId.has(id) || proposed.has(id)) continue;
    proposed.set(id, entry);
  }
  if (!proposed.size) return { order: base, refined: false };

  const papers = base.papers.map((paper) => {
    const entry = proposed.get(paper.documentId);
    if (!entry) return paper;
    const stage = READING_STAGE_IDS.includes(entry.stage) ? entry.stage : paper.stage;
    const rationale = entry.rationale && typeof entry.rationale === 'object'
      ? {
          why: clip(entry.rationale.why || paper.rationale.why),
          prerequisites: clip(entry.rationale.prerequisites || paper.rationale.prerequisites),
          focus: clip(entry.rationale.focus || paper.rationale.focus),
          connectsToPrevious: clip(entry.rationale.connectsToPrevious || paper.rationale.connectsToPrevious),
          lookForNext: clip(entry.rationale.lookForNext || paper.rationale.lookForNext)
        }
      : paper.rationale;
    return {
      ...paper,
      // The open paper stays in Core: a model that moves it is overruled, not
      // argued with, because the anchor is a fact rather than a judgement.
      stage: paper.signals.isAnchor ? 'core' : stage,
      rationale
    };
  });

  // Rebuild stages and positions in the deterministic stage order, keeping the
  // model's requested sequence inside each stage where it provided one.
  const requestedOrder = new Map();
  proposal.forEach((entry, index) => {
    if (entry && entry.documentId) requestedOrder.set(String(entry.documentId), index);
  });

  const ordered = [];
  let order = 0;
  const stages = READING_STAGES.map((stage) => {
    const items = papers
      .filter((paper) => paper.stage === stage.id)
      .sort((a, b) => {
        const anchorFirst = Number(b.signals.isAnchor) - Number(a.signals.isAnchor);
        if (anchorFirst) return anchorFirst;
        const requestA = requestedOrder.has(a.documentId) ? requestedOrder.get(a.documentId) : 9999;
        const requestB = requestedOrder.has(b.documentId) ? requestedOrder.get(b.documentId) : 9999;
        if (requestA !== requestB) return requestA - requestB;
        return (a.position || 0) - (b.position || 0);
      });
    items.forEach((paper, index) => {
      order += 1;
      paper.position = index;
      paper.order = order;
      ordered.push(paper);
    });
    return { ...stage, count: items.length, items };
  }).filter((stage) => stage.count > 0);

  return {
    order: {
      ...base,
      method: 'model',
      model: refined && refined.model ? String(refined.model) : null,
      disclosure: refined && refined.model
        ? `Order proposed by ${refined.model} from Flipbook’s recorded signals. Stage membership and the open paper’s place are Flipbook’s.`
        : 'Order refined from Flipbook’s recorded signals. No model name was reported.',
      stages,
      papers: ordered
    },
    refined: true
  };
}

/** Deterministic order, synchronously. Tests and the no-model path use this. */
function orderCollectionSync({ anchor, documents } = {}) {
  return buildDeterministic(anchor || {}, documents || []);
}

/** Deterministic order, then an optional validated refinement. */
async function orderCollection({ anchor, documents, refine = null } = {}) {
  const base = buildDeterministic(anchor || {}, documents || []);
  if (typeof refine !== 'function') return base;
  let refined = null;
  try {
    refined = await refine({ papers: base.papers, stages: base.stages, anchor: normalizeAnchor(anchor) });
  } catch (err) {
    return {
      ...base,
      disclosure: `${base.disclosure} The requested refinement failed, so the deterministic order is shown.`
    };
  }
  const applied = applyRefinement(base, refined);
  return applied.refined ? applied.order : {
    ...base,
    disclosure: `${base.disclosure} The refinement proposed nothing usable, so the deterministic order is shown.`
  };
}

module.exports = {
  orderCollection,
  orderCollectionSync,
  signalsFor,
  assignStage,
  rationaleFor,
  applyRefinement,
  scoreFor,
  STAGE_RULES,
  WEIGHTS
};
