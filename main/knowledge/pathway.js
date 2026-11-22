/* ============================================================================
   Knowledge Evolution: the research path.

   A path answers one question — "in what order should I approach this subject?"
   — and the only honest source for that answer is the curated prerequisite map
   in taxonomy.js. So this module does exactly one thing with the order: it reads
   `prerequisiteOrder()` and renders it. It never re-sorts by document count,
   never guesses a dependency from co-occurrence, and never lets the library
   rearrange the curriculum. If a step looks wrong, the map is wrong and the map
   is the reviewed artifact.

   What the library is allowed to say about a path is narrower than it looks:

     - a step is `covered`, `partial` or `missing` purely by how many documents
       in *this* graph have a `mentions` edge to that subject node;
     - a document "mentions" a subject. It does not teach it, cover it, or
       establish it. The metadata matched; that is all that was observed, and
       the rationale strings say "mention" for that reason;
     - a missing step means no matching document is in this library yet. It is
       not a statement about the reader's knowledge or about the literature,
       which is why every payload ships PATHWAY_CAVEAT.

   Three mechanics worth knowing before reading the code:

   1. **The path is (mostly) the whole transitive closure.** Autonomous Robotics
      has seven curated prerequisites, each of which has its own, so the closure
      is roughly twenty subjects. A caller asking for twelve steps gets the
      first eleven foundations and the target, never a re-ordered selection:
      the *first* foundations are the ones the map puts first, and the target is
      always last so the path never ends on a prerequisite.

   2. **The id is content-addressed from the path, not from the library.** It
      hashes (subjectId, graphId, ordered step ids). Adding a document changes a
      step's state without changing the id, so persisting again updates the row
      the reader is already looking at instead of creating a second one.

   3. **Recommendations are opt-in and never fail the path.** A search provider
      that throws becomes `{ ok: false, error }` on that one step; the path is
      still returned. The network is never on the critical path of generating a
      path.

   Notes and highlights may carry `mentions` edges to a subject (build.js emits
   them, and they are real evidence of study) but they are not documents, so they
   do not move a step's state. Counting them would let a note upgrade a step to
   "partial" with no paper behind it.
   ========================================================================== */

const { PATHWAY_CAVEAT, LIMITS, hashOf, fold, clamp01 } = require('./contracts');
const { SUBJECTS, subjectFor, subjectById, matchSubjects, prerequisiteOrder } = require('./taxonomy');
const { round } = require('./build');

/** Node kinds that count as a document the reader actually has. */
const DOCUMENT_KINDS = new Set(['book', 'paper']);

/** The only edge kind that ties a document to a curated subject. */
const SUBJECT_EDGE = 'mentions';

/** The only edge kind that ties vocabulary together without asserting a relation. */
const ADJACENT_EDGE = 'co-mentioned';

/** Documents behind one step: enough to feel the subject, not a bibliography. */
const DOCUMENT_CAP = 12;

/** Co-mentioned concepts per step: a hint at the vocabulary, not the whole map. */
const CONCEPT_CAP = 8;

/** Suggestions offered when a topic does not resolve. Six fits one chip row. */
const SUGGESTION_CAP = 6;

/** Absent curated prerequisites reported in one payload. */
const MISSING_CONCEPT_CAP = 20;

/** Documents that make a subject covered rather than partial. */
const COVERED_DOCUMENTS = 2;

/** Shortest topic fragment allowed to match inside a subject label. */
const MIN_TOPIC_LENGTH = 3;

/** Steps with documents below this count describe too little to trust. */
const MIN_STEPS_WITH_DOCUMENTS = 3;

/** Default cap; the renderer shows one screenful and truncates after that. */
const DEFAULT_MAX_STEPS = 12;

/**
 * The three states a step can be in, in ascending order of evidence.
 *
 * Exported because the store, the renderer and the IPC layer all validate
 * against the same list; a typo'd state in one of them must not look valid.
 */
const PATHWAY_STATES = Object.freeze(['missing', 'partial', 'covered']);

/** The three states by name, so no comparison depends on list positions. */
const STATE_MISSING = PATHWAY_STATES[0];
const STATE_PARTIAL = PATHWAY_STATES[1];
const STATE_COVERED = PATHWAY_STATES[2];

/**
 * The `knowledge_pathways.confidence` column is REAL: it exists so the pathway
 * list can be ordered and compared. The engine speaks labels, so the mapping is
 * kept here, in one place, rather than letting `Number('high')` become NaN in
 * the store and silently write a null confidence.
 */
const CONFIDENCE_SCORE = Object.freeze({ low: 0.3, medium: 0.6, high: 0.9 });

/** Ascending string compare, so no ordering depends on insertion order. */
function byString(a, b) {
  return String(a).localeCompare(String(b));
}

/** The slug a subject node stands for; `refId` first, the id as a fallback. */
function slugOf(node) {
  if (!node) return '';
  if (node.refId) return String(node.refId);
  const id = String(node.id || '');
  return id.startsWith('subject:') ? id.slice('subject:'.length) : '';
}

/** The curated label for a slug, falling back to whatever the graph node said. */
function labelFor(slug, node) {
  const curated = subjectById(slug);
  if (curated) return curated.label;
  if (node && node.label) return String(node.label);
  return String(slug);
}

/** The curated discipline for a slug, falling back to the node payload. */
function disciplineOf(slug, node) {
  const curated = subjectById(slug);
  if (curated) return curated.discipline || null;
  if (node && node.payload && node.payload.discipline) return String(node.payload.discipline);
  return null;
}

/** State of one step, from the number of documents that mention it. */
function stateFor(count) {
  if (count <= 0) return STATE_MISSING;
  if (count === 1) return STATE_PARTIAL;
  return STATE_COVERED;
}

/** "1 document" / "3 documents" — the count is the evidence, so it is spelled. */
function documentPhrase(count) {
  return `${count} document${count === 1 ? '' : 's'}`;
}

/** "mentions it" / "mention it", agreeing with `documentPhrase`. */
function mentionPhrase(count) {
  return count === 1 ? 'mentions it' : 'mention it';
}

/** The publication year a document node carries, or `null` when it has none. */
function yearOf(node) {
  const year = node && node.payload ? node.payload.year : null;
  return Number.isFinite(Number(year)) && Number(year) > 0 ? Number(year) : null;
}

/**
 * Read the graph into the four facts a path is built from.
 *
 * Built once per generator because the graph is fixed at construction: a caller
 * that regenerates several paths against one snapshot should not re-walk 120,000
 * edges for each of them (LIMITS.edges is the ceiling this stays inside).
 *
 * @param {object|null} graph - payload from main/knowledge/build.js
 */
function indexGraph(graph) {
  const nodes = new Map();
  for (const node of (graph && Array.isArray(graph.nodes) ? graph.nodes : [])) {
    if (node && node.id) nodes.set(node.id, node);
  }

  const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];

  /** slug -> Map(document id -> strongest mention weight) */
  const documents = new Map();
  /** slug -> subject node, for labels and weight when suggestions are needed */
  const subjectNodes = new Map();
  /** node id -> Set of concept node ids reached by a `co-mentioned` edge */
  const adjacency = new Map();

  for (const node of nodes.values()) {
    if (node.kind === 'subject') {
      const slug = slugOf(node);
      if (slug) subjectNodes.set(slug, node);
    }
  }

  const adjacent = (ownerId, neighbourId) => {
    let set = adjacency.get(ownerId);
    if (!set) {
      set = new Set();
      adjacency.set(ownerId, set);
    }
    set.add(neighbourId);
  };

  for (const edge of edges) {
    if (!edge || !edge.from || !edge.to) continue;
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;

    if (edge.kind === SUBJECT_EDGE) {
      // A note or highlight naming a subject is evidence of interest, not a
      // document, so it never contributes to a step's state.
      if (!DOCUMENT_KINDS.has(from.kind) || to.kind !== 'subject') continue;
      const slug = slugOf(to);
      if (!slug) continue;
      let record = documents.get(slug);
      if (!record) {
        record = new Map();
        documents.set(slug, record);
      }
      // Two mentions of one subject in one book are still one book mentioning
      // it; the strongest edge is that book's weight.
      const weight = clamp01(edge.weight == null ? 0.5 : edge.weight);
      if (weight > (record.get(from.id) || 0)) record.set(from.id, weight);
      if (!subjectNodes.has(slug)) subjectNodes.set(slug, to);
      continue;
    }

    if (edge.kind !== ADJACENT_EDGE) continue;
    // Only concept nodes are vocabulary neighbours. When two curated subjects
    // co-occur the map has already said something stronger and authored about
    // them, and mixing a subject into a step's concept list would render an
    // inference next to a curriculum fact.
    if (from.kind === 'concept') adjacent(to.id, from.id);
    if (to.kind === 'concept') adjacent(from.id, to.id);
  }

  return { nodes, documents, subjectNodes, adjacency };
}

/**
 * The subjects this graph is actually about, strongest first.
 *
 * Suggestions must be words the reader can type back, so they are the labels of
 * subject nodes that exist in the graph. A taxonomy-wide list would suggest
 * subjects this library has never touched, which is a different (and worse)
 * statement than "here is what your collection covers".
 */
function suggestionsFor(index) {
  const entries = [...index.subjectNodes.values()]
    .filter((node) => node && node.label)
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0) || byString(a.id, b.id));
  const labels = [];
  for (const node of entries) {
    const label = String(node.label);
    if (labels.includes(label)) continue;
    labels.push(label);
    if (labels.length >= SUGGESTION_CAP) break;
  }
  return labels;
}

/**
 * The last resort: a topic fragment contained in a curated label.
 *
 * "deep" resolves to Deep Learning, "linear alg" to Linear Algebra. The shortest
 * containing label wins (the most specific one), then the id, so two runs agree.
 * A fragment shorter than MIN_TOPIC_LENGTH is refused: one letter matches half
 * the map and would make the resolver look confident about noise.
 */
function labelMatch(topic) {
  const folded = fold(topic);
  if (folded.length < MIN_TOPIC_LENGTH) return null;
  const candidates = [];
  for (const subject of SUBJECTS) {
    const label = fold(subject.label);
    if (!label || !label.includes(folded)) continue;
    candidates.push({ subject, length: label.length });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.length - b.length || byString(a.subject.id, b.subject.id));
  return candidates[0].subject;
}

/**
 * Resolve a free-text topic to one curated subject.
 *
 * Three steps, most certain first, and no fuzzy distance anywhere:
 *
 *   1. `subjectFor` — the whole string is a label, alias or id;
 *   2. `matchSubjects` — a curated phrase appears as a whole phrase inside the
 *      string ("I want to learn autonomous robotics"), longest phrase first so
 *      the specific subject beats the broader one it contains;
 *   3. a case-insensitive substring of a subject label, for fragments.
 *
 * When none of them lands, the answer is `ok: false` with suggestions. Guessing
 * a neighbouring field is the failure mode this function exists to prevent: a
 * path for the wrong subject is worse than no path, because it looks correct.
 *
 * @param {string} topic
 * @param {{index?: object, graph?: object}} [options]
 * @returns {object} resolution; `ok: false` carries `reason`, `suggestions`
 *          and a `message` the UI may render verbatim
 */
function matchTopic(topic, options = {}) {
  const index = options.index || indexGraph(options.graph || null);
  const text = String(topic == null ? '' : topic).trim();

  if (!text) {
    return {
      ok: false,
      reason: 'unknown-topic',
      topic: '',
      suggestions: suggestionsFor(index),
      message: 'Name a subject before building a path, for example "State Estimation".'
    };
  }

  const exact = subjectFor(text);
  if (exact) {
    return { ok: true, subject: exact, subjectId: exact.id, matched: text, source: 'taxonomy', suggestions: [] };
  }

  const [phrase] = matchSubjects(text, { limit: 1 });
  if (phrase) {
    const subject = subjectById(phrase.id);
    if (subject) {
      return { ok: true, subject, subjectId: subject.id, matched: phrase.matched, source: 'phrase', suggestions: [] };
    }
  }

  const partial = labelMatch(text);
  if (partial) {
    return { ok: true, subject: partial, subjectId: partial.id, matched: fold(partial.label), source: 'label', suggestions: [] };
  }

  return {
    ok: false,
    reason: 'unknown-topic',
    topic: text,
    suggestions: suggestionsFor(index),
    message: `No curated subject matches "${text}". The map holds ${SUBJECTS.length} authored subjects; `
      + 'try one of the suggestions from this library or a broader name.'
  };
}

/** Clamp the requested step count into what one payload may carry. */
function stepLimit(maxSteps) {
  const requested = Number(maxSteps);
  if (!Number.isFinite(requested)) return DEFAULT_MAX_STEPS;
  return Math.min(LIMITS.pathwaySteps, Math.max(1, Math.floor(requested)));
}

/** Documents that mention one subject, strongest mention first. */
function documentsFor(index, slug) {
  const record = index.documents.get(slug);
  if (!record) return [];
  return [...record.entries()]
    .sort((a, b) => b[1] - a[1] || byString(a[0], b[0]))
    .slice(0, DOCUMENT_CAP)
    .map(([id, weight]) => {
      const node = index.nodes.get(id);
      return {
        id,
        title: (node && node.label) || id,
        kind: (node && node.kind) || 'book',
        year: yearOf(node),
        // The mention edge already folds in how much the document has been read
        // (build.js scales it by the document weight), so ranking by it ranks by
        // "a book you have read mentions this subject" rather than by title.
        weight: round(weight)
      };
    });
}

/** Concept neighbours of one subject node, most-mentioned first. */
function conceptsFor(index, slug) {
  const subjectNode = index.subjectNodes.get(slug);
  if (!subjectNode) return [];
  const neighbours = index.adjacency.get(subjectNode.id);
  if (!neighbours || !neighbours.size) return [];
  const rows = [];
  for (const id of neighbours) {
    const node = index.nodes.get(id);
    if (!node || node.kind !== 'concept') continue;
    const metrics = node.metrics || {};
    rows.push({
      id: node.id,
      label: node.label || String(node.refId || id),
      kind: 'concept',
      // The counts come from the builder, never recomputed here: the graph is the
      // single place that decided how many documents mention a concept.
      mentions: Number(metrics.mentions) || 0,
      documents: Number(metrics.documents) || 0
    });
  }
  return rows
    .sort((a, b) => b.mentions - a.mentions || b.documents - a.documents || byString(a.id, b.id))
    .slice(0, CONCEPT_CAP);
}

/** Coverage counts over the returned steps. */
function coverageOf(steps) {
  const coverage = { covered: 0, partial: 0, missing: 0, total: steps.length };
  for (const step of steps) {
    if (step.state === STATE_COVERED) coverage.covered += 1;
    else if (step.state === STATE_PARTIAL) coverage.partial += 1;
    else coverage.missing += 1;
  }
  return coverage;
}

/**
 * Confidence in the path *as a description of this library*.
 *
 * 'high' needs every step established by two or more documents, which is the
 * only case where nothing in the payload is a guess about the collection.
 * Below three documented steps the path is mostly empty shelves, so it is 'low'
 * no matter how tidy the ordering is. The order itself is curated and never
 * affects this number — a curated path is not more or less true because a
 * library is small.
 */
function confidenceOf(steps) {
  const documented = steps.filter((step) => step.documents.length > 0).length;
  const established = steps.length > 0 && steps.every((step) => step.documents.length >= COVERED_DOCUMENTS);
  if (established) return 'high';
  if (documented < MIN_STEPS_WITH_DOCUMENTS) return 'low';
  return 'medium';
}

/** The content-addressed id: same subject, graph and step order -> same row. */
function pathwayId(subjectId, graphId, stepIds) {
  return `pathway_${hashOf({ subjectId, graphId: graphId || null, steps: stepIds }).slice(0, 24)}`;
}

/**
 * The sentence that explains why this path exists, stored with the row.
 *
 * It names the curated basis (the map and the step order) and the library's
 * contribution (the state counts) separately, because those are the two
 * different things a saved path is made of and a reader reading it back a month
 * later needs to tell them apart.
 */
function pathwayRationale(result) {
  const { subject, steps, coverage } = result;
  const discipline = subject.discipline ? ` in ${subject.discipline}` : '';
  const parts = [
    `Ordered by the curated prerequisite map for ${subject.label}${discipline}: ${steps.length} step`
      + `${steps.length === 1 ? '' : 's'}, target last.`,
    `${coverage.covered} covered, ${coverage.partial} partial and ${coverage.missing} with no matching document`
      + ' in this library at the time the path was generated.'
  ];
  if (result.truncated) parts.push('Shortened to the requested step limit; deeper foundations were dropped.');
  if (result.graphId) parts.push(`Generated against graph ${result.graphId}.`);
  return parts.join(' ');
}

/**
 * Build a path generator bound to one graph.
 *
 * @param {object} options
 * @param {object|null} options.graph - payload from main/knowledge/build.js
 * @param {Function|null} [options.recommend] - `({ topic, subjectId }) => Promise<object>`
 * @param {Function} [options.log]
 * @returns {{ generate: Function, persist: Function, withRecommendations: Function }}
 */
function createPathwayGenerator(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const recommend = typeof options.recommend === 'function' ? options.recommend : null;
  const index = indexGraph(options.graph || null);
  const graphId = options.graph && options.graph.id ? String(options.graph.id) : null;

  /**
   * Generate the path for one topic.
   *
   * @param {object} request
   * @param {string} request.topic
   * @param {number} [request.maxSteps=12]
   * @param {boolean} [request.includeOptional=false] - accepted for the caller's
   *        shape; the curated map marks no prerequisite as optional, so it
   *        cannot add a step without inventing one. See the note in the body.
   * @returns {object} the path payload, or `{ ok: false, reason, suggestions, message }`
   */
  function generate(request = {}) {
    const maxSteps = stepLimit(request.maxSteps == null ? DEFAULT_MAX_STEPS : request.maxSteps);
    // `request.includeOptional` is carried because the IPC surface carries it.
    // The curated map lists required prerequisites and marks none optional, so
    // there is nothing to admit: acting on the flag would mean adding a subject
    // the map never ordered, which is the fabrication this module refuses.

    const match = matchTopic(request.topic, { index });
    if (!match.ok) {
      return {
        ok: false,
        reason: match.reason,
        topic: match.topic,
        suggestions: match.suggestions,
        message: match.message,
        graphId
      };
    }

    const subject = match.subject;
    const order = prerequisiteOrder(subject.id);
    if (!order.ok) {
      // Unreachable with the authored map (it is acyclic by review) but a cycle
      // must not become a half-built path: the target alone is still honest.
      log(`pathway order unavailable for ${subject.id}: ${order.reason}`);
    }
    const curated = order.ok && order.order.length ? order.order.slice() : [subject];
    // The target closes the path even if the map (or a future edit) failed to
    // place it last, so no caller can render a path that ends on a foundation.
    if (curated[curated.length - 1].id !== subject.id) {
      const at = curated.findIndex((entry) => entry.id === subject.id);
      if (at >= 0) curated.splice(at, 1);
      curated.push(subject);
    }

    // Truncation keeps the FIRST foundations — the ones the map puts first are
    // the ones the map says come first — and always the target.
    const foundations = curated.slice(0, -1);
    const kept = foundations.slice(0, Math.max(0, maxSteps - 1)).concat(curated[curated.length - 1]);
    const truncated = kept.length < curated.length;

    const steps = kept.map((entry, position) => {
      const slug = entry.id;
      const node = index.subjectNodes.get(slug) || null;
      const isTarget = slug === subject.id;
      const documents = documentsFor(index, slug);
      const count = documents.length;
      const rationale = isTarget
        ? `Target subject; ${documentPhrase(count)} in this library ${mentionPhrase(count)}.`
        : `Prerequisite of ${subject.label} in the curated subject map; ${documentPhrase(count)} in this library `
          + `${mentionPhrase(count)}.`;
      return {
        ordinal: position + 1,
        subjectId: slug,
        label: labelFor(slug, node),
        discipline: disciplineOf(slug, node),
        state: stateFor(count),
        documents,
        concepts: conceptsFor(index, slug),
        rationale
      };
    });

    const stepIds = new Set(steps.map((step) => step.subjectId));
    const coverage = coverageOf(steps);

    const missingPapers = steps
      .filter((step) => step.documents.length === 0)
      .map((step) => ({
        subjectId: step.subjectId,
        label: step.label,
        documents: 0,
        why: step.subjectId === subject.id
          ? `${step.label} is the target of this path and is ordered by the curated map; no document in this library `
            + `mentions ${step.label} yet.`
          : `${step.label} is a curated prerequisite of ${subject.label}; no document in this library mentions `
            + `${step.label} yet.`
      }));

    // Curated prerequisites that are not represented in the graph at all.
    //
    // A subject with no documents but a subject node (a note or highlight named
    // it) is *not* this case: the graph knows it, the library just has no paper.
    // Only a subject the graph has never heard of is reported here, and a subject
    // already returned as a step is left out because `missingPapers` above already
    // makes that claim with the step's own count. Two lists on one panel naming
    // the same subject twice would read as two findings.
    const missingConcepts = [];
    for (const entry of foundations) {
      if (stepIds.has(entry.id)) continue;
      if (index.subjectNodes.has(entry.id)) continue;
      const label = labelFor(entry.id, null);
      missingConcepts.push({
        subjectId: entry.id,
        label,
        why: `No node in this graph represents ${label}, and the curated map lists it as a prerequisite of `
          + `${subject.label}; nothing in this library mentions it at all.`
      });
      if (missingConcepts.length >= MISSING_CONCEPT_CAP) break;
    }

    return {
      ok: true,
      id: pathwayId(subject.id, graphId, steps.map((step) => step.subjectId)),
      topic: String(request.topic == null ? '' : request.topic).trim(),
      subjectId: subject.id,
      subject: {
        id: subject.id,
        label: subject.label,
        discipline: subject.discipline || null
      },
      steps,
      missingPapers,
      missingConcepts,
      coverage,
      confidence: confidenceOf(steps),
      truncated,
      graphId,
      caveat: PATHWAY_CAVEAT
    };
  }

  /**
   * Write the path through the store.
   *
   * The id is content-addressed, so saving the same subject against the same
   * graph twice updates one row (states, documents, rationale) rather than
   * appending a second history entry the reader cannot tell apart.
   *
   * @param {object} store - createKnowledgeStore() handle
   * @param {object} result - a payload from generate() that was `ok`
   * @returns {string} the pathway id
   */
  function persist(store, result) {
    if (!store || typeof store.savePathway !== 'function') {
      throw new Error('persist needs a knowledge store');
    }
    if (!result || !result.ok || !result.id) {
      throw new Error('persist needs a generated pathway');
    }
    // The step table is keyed by (pathway_id, ordinal). A payload without
    // ordinals would collide every step on 0 and fail as a constraint error, so
    // it is refused here where the message can say what is wrong.
    if (!result.steps || !result.steps.every((step) => Number.isFinite(Number(step.ordinal)))) {
      throw new Error('persist needs an ordinal on every step');
    }
    const score = CONFIDENCE_SCORE[result.confidence];
    return store.savePathway({
      id: result.id,
      topic: result.topic,
      subjectId: result.subjectId,
      graphId: result.graphId,
      confidence: score == null ? null : score,
      rationale: pathwayRationale(result),
      // Only the fields the store's step table has. Anything else would be
      // dropped there anyway, and a step that claims a column it does not have is
      // a bug waiting for the next reader.
      steps: result.steps.map((step) => ({
        ordinal: step.ordinal,
        subjectId: step.subjectId,
        label: step.label,
        state: step.state,
        rationale: step.rationale,
        documents: step.documents,
        concepts: step.concepts
      }))
    });
  }

  /**
   * Attach reading suggestions to the steps this library cannot fill.
   *
   * Only `missing` steps are asked about: a partial or covered step already has
   * the reader's own documents, and suggesting more of a subject they own is not
   * a gap. `limit` bounds how many steps are enriched, because each one is a
   * provider round trip; the calls are sequential so the order of the payload
   * never depends on which request returned first.
   *
   * A provider that throws becomes `{ ok: false, error }` on that step. The
   * recommendation step can never reject the path: the curated order is the
   * product, the suggestions are an extra.
   *
   * @param {object} result - payload from generate()
   * @param {{limit?: number}} [settings]
   * @returns {Promise<object>} a new payload; the input is not mutated
   */
  async function withRecommendations(result, settings = {}) {
    const requested = Number(settings.limit);
    const limit = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 3;
    if (!result || !result.ok) return result;
    if (!recommend) return Object.assign({}, result, { recommendationsAvailable: false });

    const steps = [];
    let asked = 0;
    for (const step of result.steps || []) {
      if (step.state !== STATE_MISSING || asked >= limit) {
        steps.push(step);
        continue;
      }
      asked += 1;
      let recommendations;
      try {
        recommendations = await recommend({ topic: step.label, subjectId: step.subjectId });
        if (!recommendations || typeof recommendations !== 'object') {
          // A provider that resolves to nothing is a failure of that step, not a
          // reason to return a half-attached payload with `undefined` in it.
          recommendations = { ok: false, error: 'the recommendation provider returned nothing' };
        }
      } catch (err) {
        recommendations = { ok: false, error: (err && err.message) || String(err) };
        log(`pathway recommendation failed for ${step.subjectId}: ${recommendations.error}`);
      }
      steps.push(Object.assign({}, step, { recommendations }));
    }

    return Object.assign({}, result, { steps, recommendationsAvailable: true });
  }

  return { generate, persist, withRecommendations };
}

module.exports = {
  createPathwayGenerator,
  PATHWAY_STATES,
  matchTopic
};
