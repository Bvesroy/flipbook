/* ============================================================================
   Knowledge Graph: the vocabulary shared by the projection, the store, the IPC
   adapter and the renderer.

   The one rule this file exists to make mechanical: an edge kind is a *claim*.
   `citation` and `related-research` are not shades of the same thing, and a UI
   that draws them identically would be asserting something the data does not
   say. Every kind therefore carries its origin and its confidence separately,
   and the renderer styles by kind rather than by a single "connected" colour.

   Ten kinds come from the feature spec (same-subject … ai-link). Three more are
   containment facts that would otherwise have to masquerade as one of those ten:
   `in-collection`, `notes-on` and `annotates`. A note belongs to a book; that is
   not a subject relation and calling it one would be a lie the filters repeat.
   ========================================================================== */

/** Node kinds. The spec's nine entity kinds plus `paper` for the catalogue. */
const NODE_KINDS = Object.freeze([
  'paper',
  'book',
  'course',
  'lecture',
  'journal',
  'journal_page',
  'topic',
  'subtopic',
  'concept',
  'author',
  'subject',
  'collection',
  'institution',
  'note',
  'highlight'
]);

/**
 * Edge kinds, with the two facts the UI is not allowed to infer on its own.
 *
 * `directed` decides arrowheads and path semantics: a citation has a direction,
 * a shared keyword does not. `inferred` decides whether a confidence score is
 * mandatory and whether the edge may be hidden as speculation.
 */
const EDGE_KINDS = Object.freeze({
  // --- declared by the user -------------------------------------------------
  'user-link': { directed: false, inferred: false, label: 'Your connection' },

  // --- deterministic, derived from stored metadata -------------------------
  'same-subject': { directed: false, inferred: false, label: 'Same subject' },
  'same-author': { directed: false, inferred: false, label: 'Same author' },
  'authored-by': { directed: true, inferred: false, label: 'Authored by' },
  'shared-keyword': { directed: false, inferred: true, label: 'Shared keyword' },
  'shared-concept': { directed: false, inferred: true, label: 'Shared concept' },
  citation: { directed: true, inferred: false, label: 'Citation' },
  'in-collection': { directed: false, inferred: false, label: 'In collection' },
  'affiliated-with': { directed: false, inferred: false, label: 'Affiliated with' },
  'notes-on': { directed: true, inferred: false, label: 'Note on' },
  annotates: { directed: true, inferred: false, label: 'Highlight in' },

  // --- computed from text or from a model ----------------------------------
  'similar-methodology': { directed: false, inferred: true, label: 'Similar method' },
  'related-research': { directed: false, inferred: true, label: 'Related research' },
  prerequisite: { directed: true, inferred: true, label: 'Prerequisite' },
  'ai-link': { directed: false, inferred: true, label: 'AI suggestion' }
});

const EDGE_KIND_LIST = Object.freeze(Object.keys(EDGE_KINDS));

/** Where an edge came from. Kept separate from `kind` so filtering is honest. */
const EDGE_ORIGINS = Object.freeze({
  metadata: 'metadata',
  text: 'text',
  embedding: 'embedding',
  ai: 'ai',
  user: 'user',
  integration: 'integration'
});

/**
 * Inference floors.
 *
 * A graph where everything is connected to everything carries no information,
 * so every inferred edge has to clear a bar before it is worth drawing. The
 * numbers are deliberately not tunable from the renderer: a view that can lower
 * its own evidence threshold would let a user manufacture a relationship and
 * then believe it.
 */
const FLOOR = Object.freeze({
  sharedKeyword: 0.5,
  sharedConcept: 0.45,
  similarMethodology: 0.4,
  relatedResearch: 0.55,
  // A relationship has to be stated more than once before it is a relationship.
  // Two documents that happen to share a single phrase are neighbours by
  // accident, and the graph is asked to show relationships, not coincidences.
  minSharedTerms: 3,
  // No document may become a hub of inferred edges. A well-connected paper has
  // a dozen real neighbours; a node with forty means the threshold is doing the
  // work that judgement should do.
  maxKeywordEdgesPerDoc: 12,
  maxConceptEdgesPerDoc: 16,
  // A term that appears in more than this share of documents is a domain word,
  // not a distinguishing feature. It still becomes a hub, but it never generates
  // document-to-document pairs on its own.
  genericTermShare: 0.08,
  // Posting-list cap: a term found in more documents than this is treated as
  // generic regardless of library size, so a 20-document library does not get
  // six cliques from the word "model".
  maxPostings: 120
});

/** Shortest evidence string worth storing. An unexplained edge is rejected. */
const MIN_EVIDENCE = 12;

/** Node kinds rendered at each graph mode. `timeline` is a layout, not a filter. */
const MODES = Object.freeze({
  global: {
    label: 'Global',
    hint: 'Everything the library knows about, connected.',
    nodeKinds: NODE_KINDS,
    edgeKinds: EDGE_KIND_LIST
  },
  subject: {
    label: 'Subject',
    hint: 'Documents grouped by subject, topic and subtopic.',
    nodeKinds: ['book', 'paper', 'course', 'subject', 'topic', 'subtopic', 'concept'],
    edgeKinds: ['same-subject', 'shared-concept']
  },
  papers: {
    label: 'Paper to paper',
    hint: 'Citation and similarity between documents.',
    nodeKinds: ['book', 'paper', 'author'],
    edgeKinds: ['citation', 'shared-keyword', 'shared-concept', 'similar-methodology', 'related-research', 'same-author', 'authored-by', 'prerequisite']
  },
  concepts: {
    label: 'Concepts',
    hint: 'The concepts documents share, and what they connect.',
    nodeKinds: ['concept', 'topic', 'subtopic', 'book', 'paper', 'course', 'lecture', 'journal'],
    edgeKinds: ['shared-concept', 'shared-keyword', 'same-subject']
  },
  reading: {
    label: 'Reading history',
    hint: 'What you have read, how far, and what you marked.',
    nodeKinds: ['book', 'paper', 'course', 'lecture', 'journal', 'journal_page', 'note', 'highlight', 'subject', 'topic', 'concept'],
    edgeKinds: ['same-subject', 'shared-concept', 'notes-on', 'annotates', 'user-link']
  },
  authors: {
    label: 'Authors',
    hint: 'Who wrote what, and who writes together.',
    nodeKinds: ['author', 'book', 'paper', 'topic'],
    edgeKinds: ['same-author', 'authored-by', 'same-subject', 'citation']
  },
  timeline: {
    label: 'Timeline',
    hint: 'The same graph laid out by publication year.',
    nodeKinds: NODE_KINDS,
    edgeKinds: EDGE_KIND_LIST
  }
});

/** EPUB/PDF and the rest are still books; the meta says which. */
const DOCUMENT_KINDS = new Set(['book', 'paper']);

/**
 * The revision of the projection rules.
 *
 * The stored graph is keyed by a fingerprint of the library, so a change to how
 * edges are inferred would otherwise keep serving edges drawn under the old
 * rules until someone rebuilt by hand. Bumping this number invalidates the cache
 * the moment the rules change: the graph the reader is shown is then the graph
 * this code would draw.
 */
const PROJECTION_VERSION = 3;

module.exports = {
  NODE_KINDS,
  EDGE_KINDS,
  EDGE_KIND_LIST,
  EDGE_ORIGINS,
  FLOOR,
  MIN_EVIDENCE,
  MODES,
  DOCUMENT_KINDS,
  PROJECTION_VERSION
};
