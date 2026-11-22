/* ============================================================================
   Knowledge Evolution: gaps in the reader's own collection.

   This module analyses the library graph, and the claim it exists to *not* make
   is the reason every string in here is phrased the way it is:

     "Your field is unexplored."

   That sentence is almost always false and it is worse than saying nothing,
   because it is actionable. The truth is almost always one of: the collection is
   small, the reader filed the document under a different subject, or the subject
   was never matched in the metadata. So a gap here is never a claim about the
   literature. It is one of exactly four claims about this library:

     foundation-missing  a subject with 2+ documents in this library has a
                         curated prerequisite that no document here mentions;
     foundation-thin     the same, but the prerequisite is named by 1 document;
     thin-coverage       a subject is named by 1 document while the foundations
                         it is built on are already present, so this is a
                         finishing step and not a hole;
     adjacent-subject    a curated subject that no document here mentions, but
                         which shares 2+ curated prerequisites with subjects
                         that are present — one step from what the reader has.

   Three consequences follow from that framing, and they are structural:

   1. **A covered subject is never a gap.** A subject with 2+ documents cannot
      appear in any of the lists; the counts are computed first and the lists are
      built from them, so this is not a presentation rule that can drift.

   2. **The existence of a document set is the evidence.** Every `why` names the
      subject, the document count behind it and the curated edge that made the
      claim. If a sentence cannot carry a number it is not a gap, it is a guess.

   3. **Small collection, low confidence.** `confidence` drops to 'low' below
      five documents and to 'medium' when one subject holds more than
      `maxShareOfDiscipline` of the library, because a shelf of three books on
      one topic makes everything else look absent.

   What a document's subjects are: `mentions` edges whose target is a `subject`
   node. Notes and highlights carry `mentions` edges too (build.js emits them, and
   they are real evidence of interest) but they are not documents, so counting
   them would raise a subject's document count without a document existing.
   `about-subject` is an inference edge kind and is deliberately not read here:
   an inference is not a bibliography.
   ========================================================================== */

const { LIMITS, GAP_CAVEAT, clamp01 } = require('./contracts');
const { SUBJECTS, subjectById, disciplineLabel } = require('./taxonomy');
const { round } = require('./build');

/** Node kinds that count as a document: an item the reader owns or saved. */
const DOCUMENT_KINDS = new Set(['book', 'paper']);

/** The one edge kind that ties a document to a curated subject. */
const SUBJECT_EDGE = 'mentions';

/** Documents needed before a subject counts as covered. Two is not a coincidence. */
const COVERED_DOCUMENTS = 2;

/** Documents behind a prerequisite that is present but not established. */
const THIN_DOCUMENTS = 1;

/** Share of a subject's curated prerequisites that must be present for thinCoverage. */
const PREREQUISITE_MAJORITY = 0.5;

/** Curated prerequisites an absent subject must share with present ones. */
const ADJACENT_MIN_SHARED = 2;

/** Hard cap on the adjacent list; it is a suggestion, not an inventory. */
const ADJACENT_CAP = 12;

/** Evidence rows per foundation entry, so one payload stays readable. */
const EVIDENCE_CAP = 4;

/** Below this many documents, any distribution is noise. */
const MIN_DOCUMENTS_FOR_CLAIMS = 5;

/** Above these, and with no dominating subject, the counts describe something. */
const MIN_DOCUMENTS_FOR_HIGH = 20;
const MIN_SUBJECTS_FOR_HIGH = 5;

/** Shipped when the library is empty, and shown verbatim. */
const EMPTY_EXPLANATION = 'The library has no documents yet, so there is nothing to analyse.';

/**
 * The four claims this module is allowed to make, in the order a reader should
 * read them: an absent foundation first (it blocks progress), then a thin one,
 * then a subject the reader has barely entered, then a neighbour to consider.
 */
const GAP_KINDS = Object.freeze([
  'foundation-missing',
  'foundation-thin',
  'thin-coverage',
  'adjacent-subject'
]);

/**
 * A document has been read when a page was actually visited.
 *
 * Opening a book is not reading it, and build.js floors every node's weight so
 * weight cannot stand in for this: a never-opened document already carries
 * weight 0.05.
 */
function isRead(node) {
  const metrics = (node && node.metrics) || {};
  const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  return count(metrics.distinctPages) >= 1
    || count(metrics.pageVisits) >= 1
    || count(metrics.notes) >= 1
    || count(metrics.highlights) >= 1
    || metrics.completed === true;
}

/** Ascending string compare, used everywhere so no ordering depends on insertion. */
function byString(a, b) {
  return String(a).localeCompare(String(b));
}

/** The curated label for a slug, falling back to whatever the graph node said. */
function labelFor(slug, node) {
  const curated = subjectById(slug);
  if (curated) return curated.label;
  if (node && node.label) return String(node.label);
  return String(slug);
}

/** The curated discipline for a slug, falling back to the node payload. */
function disciplineFor(slug, node) {
  const curated = subjectById(slug);
  if (curated) return curated.discipline;
  if (node && node.payload && node.payload.discipline) return String(node.payload.discipline);
  return null;
}

/**
 * Read the graph into the two facts this analysis is built from: the documents,
 * and how many documents name each subject.
 *
 * Nothing is inferred here. A subject's document set is the set of book/paper
 * nodes that have a `mentions` edge to that subject node, and a document with no
 * subject edges is still a document (it counts in the denominator of every
 * share, or the shares would pretend the library is smaller than it is).
 *
 * @param {object|null} graph - payload from main/knowledge/build.js
 * @returns {{
 *   documents: Map<string, object>,
 *   subjectDocuments: Map<string, Map<string, number>>,
 *   subjectNodes: Map<string, object>,
 *   subjectFirstSeen: Map<string, string>,
 *   concepts: number,
 *   edges: number
 * }}
 */
function collectEvidence(graph) {
  const nodes = new Map();
  for (const node of (graph && Array.isArray(graph.nodes) ? graph.nodes : [])) {
    if (node && node.id) nodes.set(node.id, node);
  }

  const documents = new Map();
  let concepts = 0;
  for (const node of nodes.values()) {
    if (DOCUMENT_KINDS.has(node.kind)) {
      documents.set(node.id, {
        id: node.id,
        title: node.label || String(node.id),
        // A missing weight is the floor build.js uses, not 0: the document exists.
        weight: clamp01(node.weight == null ? 0.05 : node.weight),
        firstSeenAt: node.firstSeenAt || null,
        read: isRead(node)
      });
    } else if (node.kind === 'concept') {
      concepts += 1;
    }
  }

  const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  const subjectDocuments = new Map();
  const subjectNodes = new Map();
  const subjectFirstSeen = new Map();

  for (const edge of edges) {
    if (!edge || edge.kind !== SUBJECT_EDGE) continue;
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    // A note and a highlight can name a subject. They are evidence that the
    // reader is studying it, but they are not documents, so they are skipped
    // rather than inflating a document count.
    if (!DOCUMENT_KINDS.has(from.kind)) continue;
    if (to.kind !== 'subject') continue;

    const slug = to.refId ? String(to.refId) : String(to.id).slice('subject:'.length);
    if (!slug) continue;

    let mentions = subjectDocuments.get(slug);
    if (!mentions) {
      mentions = new Map();
      subjectDocuments.set(slug, mentions);
    }
    subjectNodes.set(slug, to);

    // The strongest edge from one document is that document's weight: two
    // mentions in one book are still one book mentioning the subject.
    const weight = clamp01(edge.weight == null ? 0.5 : edge.weight);
    if (weight > (mentions.get(from.id) || 0)) mentions.set(from.id, weight);

    const at = edge.firstSeenAt || edge.at || from.firstSeenAt || to.firstSeenAt || null;
    if (at) {
      const previous = subjectFirstSeen.get(slug);
      // ISO strings compare correctly as strings, and `timestamp` already
      // normalised them upstream when they were built.
      if (!previous || at < previous) subjectFirstSeen.set(slug, at);
    }
  }

  // A subject node can carry a date even when its mentions have none.
  for (const [slug, node] of subjectNodes) {
    if (subjectFirstSeen.has(slug) || !node.firstSeenAt) continue;
    subjectFirstSeen.set(slug, node.firstSeenAt);
  }

  return { documents, subjectDocuments, subjectNodes, subjectFirstSeen, concepts, edges: edges.length };
}

/**
 * Distinct documents per discipline.
 *
 * A document that mentions two engineering subjects is one engineering document,
 * which is why the document ids are carried through instead of summed: summing
 * per-subject counts would double it and make the discipline look better covered
 * than it is.
 *
 * @param {Array<{slug: string, label?: string, discipline?: string, documentIds?: Set<string>|string[], documents?: number}>} subjects
 * @returns {Array<{id: string, label: string, documents: number, subjects: number}>}
 */
function coverageByDiscipline(subjects) {
  const groups = new Map();

  for (const subject of Array.isArray(subjects) ? subjects : []) {
    if (!subject) continue;
    const id = subject.discipline ? String(subject.discipline) : 'unclassified';
    let entry = groups.get(id);
    if (!entry) {
      entry = {
        id,
        label: id === 'unclassified' ? 'Unclassified' : (disciplineLabel(id) || id),
        documents: 0,
        subjects: 0,
        ids: new Set(),
        // Counts from a caller that only supplied a number cannot be deduplicated;
        // they are added separately so the fallback is visible in the numbers.
        unshared: 0
      };
      groups.set(id, entry);
    }
    entry.subjects += 1;

    const ids = subject.documentIds;
    const iterable = ids && typeof ids[Symbol.iterator] === 'function' ? ids : null;
    if (iterable) {
      for (const documentId of iterable) entry.ids.add(String(documentId));
    } else {
      entry.unshared += Number.isFinite(Number(subject.documents)) ? Number(subject.documents) : 0;
    }
  }

  return [...groups.values()]
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      documents: entry.ids.size + entry.unshared,
      subjects: entry.subjects
    }))
    .sort((a, b) => b.documents - a.documents || b.subjects - a.subjects || byString(a.id, b.id));
}

/** One evidence row in the shape the payload documents. */
function evidenceRow(document, note) {
  return { documentId: document.id, title: document.title, note };
}

/** Documents of a subject, strongest first, capped. */
function topDocuments(record, documents, cap) {
  if (!record) return [];
  return [...record.mentions.entries()]
    .sort((a, b) => b[1] - a[1] || byString(a[0], b[0]))
    .slice(0, cap)
    .map(([documentId]) => documents.get(documentId))
    .filter(Boolean);
}

/**
 * Foundations: curated prerequisites of covered subjects that this library does
 * not establish.
 *
 * Only *direct* curated prerequisites are walked. Walking the whole transitive
 * closure would let this module claim that three robotics books imply a missing
 * book on mathematical notation — a distance the curated map never asserted and
 * a claim the reader cannot act on. One step is the map's own claim.
 *
 * @param {object[]} present - subject records sorted documents desc, weight desc, slug
 * @param {Map<string, object>} bySubject - slug -> present record
 * @param {Map<string, object>} documents
 * @param {number} limit
 */
function buildFoundations(present, bySubject, documents, limit) {
  const covered = present.filter((record) => record.mentions.size >= COVERED_DOCUMENTS);
  const merged = new Map();

  for (const coveredSubject of covered) {
    const curated = subjectById(coveredSubject.slug);
    if (!curated) continue;
    const prerequisites = [...(curated.prerequisites || [])].sort(byString);

    for (const prerequisiteId of prerequisites) {
      const prerequisite = subjectById(prerequisiteId);
      if (!prerequisite) continue;
      const recorded = bySubject.get(prerequisiteId);
      const documentCount = recorded ? recorded.mentions.size : 0;
      // Covered prerequisites are not gaps. This is the structural guarantee that
      // a subject with 2+ documents can never be reported as missing or thin.
      if (documentCount >= COVERED_DOCUMENTS) continue;

      const state = documentCount === 0 ? 'missing' : 'thin';
      const coveredCount = coveredSubject.mentions.size;
      const why = state === 'missing'
        ? `${coveredCount} documents in this library cover ${coveredSubject.label}, and the curated map lists `
          + `${prerequisite.label} as a prerequisite; no document here mentions ${prerequisite.label}.`
        : `${coveredCount} documents in this library cover ${coveredSubject.label}, and the curated map lists `
          + `${prerequisite.label} as a prerequisite; only ${documentCount} document here mentions `
          + `${prerequisite.label}.`;

      const existing = merged.get(prerequisiteId);
      if (existing) {
        // One prerequisite can block several covered subjects. The entry is
        // merged rather than repeated, and every covered subject is kept in
        // `prerequisitesOf` so the reader can see the whole fan-in.
        if (!existing.prerequisitesOf.some((entry) => entry.slug === coveredSubject.slug)) {
          existing.prerequisitesOf.push({
            slug: coveredSubject.slug,
            label: coveredSubject.label,
            documents: coveredCount
          });
        }
        existing.whyParts.push(why);
        // The state is a function of the prerequisite's own document count, so a
        // merge cannot disagree about it; the thinner value would win anyway.
        existing.state = existing.documents === 0 ? 'missing' : 'thin';
        if (existing.evidence.length < EVIDENCE_CAP) {
          for (const document of topDocuments(coveredSubject, documents, EVIDENCE_CAP)) {
            if (existing.evidence.length >= EVIDENCE_CAP) break;
            if (existing.evidence.some((row) => row.documentId === document.id)) continue;
            existing.evidence.push(evidenceRow(
              document,
              `Covers ${coveredSubject.label}, which the curated map places after ${prerequisite.label}.`
            ));
          }
        }
        continue;
      }

      const evidence = [];
      // For a thin prerequisite the one document that mentions it is the direct
      // evidence of the claim, so it leads.
      if (state === 'thin' && recorded) {
        for (const document of topDocuments(recorded, documents, 1)) {
          evidence.push(evidenceRow(document, `The only document in this library that mentions ${prerequisite.label}.`));
        }
      }
      for (const document of topDocuments(coveredSubject, documents, EVIDENCE_CAP)) {
        if (evidence.length >= EVIDENCE_CAP) break;
        evidence.push(evidenceRow(
          document,
          `Covers ${coveredSubject.label}, which the curated map places after ${prerequisite.label}.`
        ));
      }

      merged.set(prerequisiteId, {
        subjectSlug: prerequisiteId,
        label: prerequisite.label,
        discipline: prerequisite.discipline || null,
        documents: documentCount,
        state,
        prerequisitesOf: [{ slug: coveredSubject.slug, label: coveredSubject.label, documents: coveredCount }],
        whyParts: [why],
        evidence
      });
    }
  }

  // Order: the subjects with the most documents first (the reader's centre of
  // gravity), then the prerequisite id, so two runs agree byte for byte.
  const entries = [...merged.values()];
  entries.sort((a, b) => {
    const aTop = a.prerequisitesOf[0];
    const bTop = b.prerequisitesOf[0];
    return (bTop.documents - aTop.documents)
      || byString(a.subjectSlug, b.subjectSlug);
  });

  return entries.slice(0, limit).map((entry) => ({
    subjectSlug: entry.subjectSlug,
    label: entry.label,
    discipline: entry.discipline,
    documents: entry.documents,
    state: entry.state,
    prerequisitesOf: entry.prerequisitesOf.sort((a, b) => b.documents - a.documents || byString(a.slug, b.slug)),
    why: entry.whyParts.join(' '),
    evidence: entry.evidence.slice(0, EVIDENCE_CAP)
  }));
}

/**
 * Thin coverage: a subject with exactly one document whose own foundations are
 * already here.
 *
 * The prerequisite test is what separates "the next step" from "a shelf with one
 * book on it". A subject whose prerequisites are absent is not thin coverage —
 * it is an absent foundation, and reporting it twice would bury the real one.
 * A subject the curated map gives no prerequisites (Program a subject's
 * prerequisiteless entries, e.g. Programming) passes the test vacuously: there is
 * nothing unmet, so the single document really is all there is.
 *
 * @param {object[]} present
 * @param {Map<string, object>} bySubject
 * @param {Map<string, object>} documents
 * @param {number} limit
 */
function buildThinCoverage(present, bySubject, documents, limit) {
  const entries = [];

  for (const record of present) {
    if (record.mentions.size !== THIN_DOCUMENTS) continue;
    const curated = subjectById(record.slug);
    const prerequisites = curated ? (curated.prerequisites || []) : [];
    const coveredPrerequisites = prerequisites.filter((id) => {
      const dependency = bySubject.get(id);
      return Boolean(dependency) && dependency.mentions.size >= COVERED_DOCUMENTS;
    });
    const share = prerequisites.length ? coveredPrerequisites.length / prerequisites.length : 1;
    // Strictly below the majority share: a subject with foundations half built
    // is not the same claim as one whose foundations are in place.
    if (share < PREREQUISITE_MAJORITY) continue;

    const [onlyDocument] = topDocuments(record, documents, 1);
    const why = prerequisites.length
      ? `${coveredPrerequisites.length} of the ${prerequisites.length} curated prerequisites of ${record.label} already have `
        + `${COVERED_DOCUMENTS} or more documents in this library, while ${record.label} itself appears in only `
        + `${record.mentions.size}.`
      : `The curated map lists no prerequisite for ${record.label}, so ${record.mentions.size} document here is the `
        + 'whole of this subject in the collection.';

    entries.push({
      slug: record.slug,
      label: record.label,
      discipline: record.discipline,
      documents: record.mentions.size,
      why,
      exampleDocument: onlyDocument ? { documentId: onlyDocument.id, title: onlyDocument.title } : null,
      coverageRatio: share
    });
  }

  // Best-founded first: the subject closest to being a finishing step leads.
  entries.sort((a, b) => b.coverageRatio - a.coverageRatio
    || a.documents - b.documents
    || byString(a.slug, b.slug));

  return entries.slice(0, limit).map(({ coverageRatio, ...entry }) => entry);
}

/**
 * Adjacent: a curated subject no document here mentions, but which shares 2+
 * curated prerequisites with subjects that are present.
 *
 * The two-prerequisite floor is the whole point. One shared prerequisite is
 * nearly universal (most subjects in the map sit downstream of linear algebra),
 * so a single shared edge would suggest half the curriculum and the list would be
 * noise. Two means the reader is one authored step away in the map's own terms,
 * and `why` names the bridge subjects with their document counts so the reader
 * can check the reasoning instead of trusting it.
 *
 * @param {object[]} present
 * @param {Map<string, object>} bySubject
 * @param {number} cap
 */
function buildAdjacent(present, bySubject, cap) {
  const presentSlugs = new Set(present.map((record) => record.slug));
  const entries = [];

  for (const candidate of SUBJECTS) {
    // Present means the collection already has it; that is not a suggestion.
    if (presentSlugs.has(candidate.id)) continue;
    const candidatePrerequisites = new Set(candidate.prerequisites || []);
    if (!candidatePrerequisites.size) continue;

    const bridges = [];
    const shared = new Map();
    for (const record of present) {
      const curated = subjectById(record.slug);
      if (!curated) continue;
      const overlap = (curated.prerequisites || []).filter((id) => candidatePrerequisites.has(id));
      if (!overlap.length) continue;
      bridges.push({ slug: record.slug, label: record.label, documents: record.mentions.size });
      for (const id of overlap) {
        if (shared.has(id)) continue;
        const subject = subjectById(id);
        shared.set(id, { slug: id, label: subject ? subject.label : id });
      }
    }
    if (!bridges.length) continue;
    if (shared.size < ADJACENT_MIN_SHARED) continue;

    bridges.sort((a, b) => b.documents - a.documents || byString(a.slug, b.slug));
    const sharedPrerequisites = [...shared.values()].sort((a, b) => byString(a.slug, b.slug));
    const bridgeDetail = bridges
      .map((bridge) => `${bridge.label} (${bridge.documents} document${bridge.documents === 1 ? '' : 's'})`)
      .join(', ');
    const why = `${candidate.label} shares ${sharedPrerequisites.length} curated prerequisites `
      + `(${sharedPrerequisites.map((entry) => entry.label.toLowerCase()).join(', ')}) with ${bridgeDetail} in this `
      + `library, and no document here mentions ${candidate.label}.`;

    entries.push({
      slug: candidate.id,
      label: candidate.label,
      discipline: candidate.discipline || null,
      documents: 0,
      why,
      sharedPrerequisites,
      coveredBy: bridges.map((bridge) => ({ slug: bridge.slug, label: bridge.label })),
      bridgeDocuments: bridges.reduce((sum, bridge) => sum + bridge.documents, 0)
    });
  }

  entries.sort((a, b) => b.sharedPrerequisites.length - a.sharedPrerequisites.length
    || b.bridgeDocuments - a.bridgeDocuments
    || byString(a.slug, b.slug));

  return entries.slice(0, cap).map(({ bridgeDocuments, ...entry }) => entry);
}

/**
 * Confidence in the counts, not in the literature.
 *
 * 'high' requires a library big enough for absence to mean something (20+
 * documents over 5+ subjects) *and* no single subject holding more than
 * `maxShareOfDiscipline` of it, because a shelf that is 90% one topic cannot
 * support a statement about the topics it lacks.
 */
function confidenceFor({ documents, subjects, topShare, maxShareOfDiscipline }) {
  if (documents < MIN_DOCUMENTS_FOR_CLAIMS) return 'low';
  if (documents >= MIN_DOCUMENTS_FOR_HIGH
    && subjects >= MIN_SUBJECTS_FOR_HIGH
    && topShare <= maxShareOfDiscipline) return 'high';
  return 'medium';
}

/**
 * Analyse the gaps in this library.
 *
 * @param {object|null} graph - payload from main/knowledge/build.js
 * @param {object} [options]
 * @param {number} [options.limit=LIMITS.gapCandidates] - per-list cap
 * @param {number} [options.maxShareOfDiscipline=0.8] - share of the library one
 *        subject may hold before the claim set drops to 'medium' confidence
 * @returns {object} the gap payload; never throws, and an empty library returns
 *          the empty shape with an explanation rather than an error
 */
function analyzeGaps(graph, options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0
    ? Math.floor(options.limit)
    : LIMITS.gapCandidates;
  const maxShareOfDiscipline = Number.isFinite(options.maxShareOfDiscipline)
    && options.maxShareOfDiscipline > 0
    && options.maxShareOfDiscipline <= 1
    ? options.maxShareOfDiscipline
    : 0.8;

  const evidence = collectEvidence(graph);
  const documents = evidence.documents;
  const documentCount = documents.size;

  const basis = {
    documents: documentCount,
    subjects: evidence.subjectDocuments.size,
    concepts: evidence.concepts,
    edges: evidence.edges,
    asOf: (graph && graph.asOf) || null
  };

  if (!documentCount) {
    // Not "no gaps found": nothing has been collected yet, and those are
    // different statements. The explanation is carried so the UI says which.
    return {
      ok: true,
      basis,
      subjects: [],
      foundations: [],
      thinCoverage: [],
      adjacent: [],
      coverage: { documents: 0, read: 0, subjects: [], disciplines: [] },
      caveat: GAP_CAVEAT,
      confidence: 'low',
      explanation: EMPTY_EXPLANATION
    };
  }

  // ---- present subjects ---------------------------------------------------
  const present = [];
  for (const [slug, mentions] of evidence.subjectDocuments) {
    const node = evidence.subjectNodes.get(slug) || null;
    let weight = 0;
    for (const value of mentions.values()) weight += value;
    present.push({
      slug,
      label: labelFor(slug, node),
      discipline: disciplineFor(slug, node),
      // Kept as the map so per-document weights survive into the ordered lists.
      mentions,
      weight: round(clamp01(weight)),
      firstSeenAt: evidence.subjectFirstSeen.get(slug) || null
    });
  }
  present.sort((a, b) => b.mentions.size - a.mentions.size
    || b.weight - a.weight
    || byString(a.slug, b.slug));

  const bySubject = new Map(present.map((record) => [record.slug, record]));

  let read = 0;
  for (const document of documents.values()) if (document.read) read += 1;

  const subjects = present.map((record) => ({
    slug: record.slug,
    label: record.label,
    discipline: record.discipline,
    documents: record.mentions.size,
    weight: record.weight,
    // Share is of the whole library, including documents that name no subject.
    share: round(clamp01(record.mentions.size / documentCount)),
    firstSeenAt: record.firstSeenAt
  }));

  const coverage = {
    documents: documentCount,
    read,
    subjects: subjects.map((entry) => ({
      slug: entry.slug,
      label: entry.label,
      documents: entry.documents,
      share: entry.share
    })),
    disciplines: coverageByDiscipline(present.map((record) => ({
      slug: record.slug,
      label: record.label,
      discipline: record.discipline,
      documentIds: new Set(record.mentions.keys())
    })))
  };

  const topShare = present.length ? present[0].mentions.size / documentCount : 0;

  return {
    ok: true,
    basis,
    subjects: subjects.slice(0, limit),
    foundations: buildFoundations(present, bySubject, documents, limit),
    thinCoverage: buildThinCoverage(present, bySubject, documents, limit),
    // The adjacent list has its own ceiling: it is a suggestion list, and 40
    // neighbours of one subject is not a suggestion, it is the whole map.
    adjacent: buildAdjacent(present, bySubject, Math.min(limit, ADJACENT_CAP)),
    coverage,
    caveat: GAP_CAVEAT,
    confidence: confidenceFor({
      documents: documentCount,
      subjects: present.length,
      topShare,
      maxShareOfDiscipline
    })
  };
}

module.exports = { analyzeGaps, GAP_KINDS, coverageByDiscipline };
