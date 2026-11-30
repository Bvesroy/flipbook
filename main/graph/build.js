/* ============================================================================
   Knowledge Graph: the projection.

   A pure function from library rows to nodes and edges. No database, no
   Electron, no network, no clock — which is what lets the whole projection be
   tested with a literal input object, and what makes the same input always
   produce the same graph.

   What it is allowed to claim:

     metadata      a relation that is written down somewhere. A tag is a tag, a
                   citation is a citation, two papers by the same author share an
                   author. Confidence is 1 because nothing was guessed.
     text          a relation computed from the documents' own words. Every one
                   of these carries the Jaccard value it cleared and the terms it
                   cleared it on, so the inspector can show the reason.
     embedding     a cosine similarity between stored vectors. The model that
                   produced the vectors is named on the edge, because a cosine
                   between two different models is not a number with a meaning.
     ai            proposed by a model and not yet confirmed. Hidden by default.

   What it is not allowed to do: connect two documents because they share a
   generic word. Every term that appears in more than a small share of the
   library becomes a hub instead of a pair, and a pair needs at least two shared
   terms, not one. That single rule is the difference between a knowledge graph
   and a hairball.

   Node identity is stable across rebuilds and is the contract other features
   bind to (see docs/knowledge-graph.md):
     book:<books.id>            paper:<canonical_key>
     author:<slug>              concept:<slug>
     subject:<slug>             topic:<slug>          subtopic:<slug>
     collection:<folders.id>    note:<notes.id>       highlight:<annotations.id>
   ========================================================================== */

const { contentTerms, isContentWord, normalizeTitle } = require('../research/text');
const { normalizeDoi, normalizeArxivId } = require('../finder/identifiers');
const { EDGE_KINDS, FLOOR, MIN_EVIDENCE } = require('./constants');

/**
 * Words that appear in almost every title in a technical library. They are
 * removed from the *keyword* set only; a declared concept called "machine
 * learning" is still a concept, and its specificity comes from being declared.
 */
const GENERIC = new Set([
  'model', 'models', 'method', 'methods', 'approach', 'approaches', 'result', 'results',
  'paper', 'papers', 'study', 'studies', 'analysis', 'system', 'systems', 'data',
  'using', 'use', 'used', 'based', 'novel', 'new', 'propose', 'proposed', 'framework',
  'performance', 'design', 'application', 'applications', 'information', 'problem',
  'process', 'case', 'set', 'review', 'survey', 'research', 'introduction', 'toward',
  'towards', 'via', 'toward', 'overview', 'perspective', 'challenge', 'challenges'
]);

const MAX_PAIRS = 80000;

/** Lowercase, fold diacritics, and reduce punctuation to a single separator. */
function slug(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

/** A label fit for a node: single line, no stray whitespace. */
function labelOf(value, fallback = '') {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return (text || fallback).slice(0, 160);
}

/** Split the several shapes an author list arrives in into individual names. */
function splitAuthors(value) {
  const namesOf = (list) => list
    .map((entry) => {
      if (entry && typeof entry === 'object') return labelOf(entry.name || entry.display_name || entry.displayName);
      return labelOf(entry);
    })
    .filter((name) => name.length >= 2 && name.length <= 120);
  if (Array.isArray(value)) return namesOf(value);
  const text = labelOf(value);
  if (!text) return [];
  if (text.includes(';')) return namesOf(text.split(';'));
  if (/\s+and\s+/i.test(text)) return namesOf(text.split(/\s+and\s+/i));
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  // "Doe, Jane" is one person. "Jane Doe, John Smith" is two. Both are commas.
  if (parts.length >= 2 && parts.every((part) => part.split(/\s+/).length >= 2)) return namesOf(parts);
  if (parts.length >= 3 && parts.every((part) => part.length >= 2)) return namesOf(parts);
  return namesOf([text]);
}

/** Parse a column that may be a JSON array or a delimited string. */
function parseList(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  const text = String(value).trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {
      /* fall through to delimiter parsing */
    }
  }
  return text.split(/[;|]/).map((part) => part.trim()).filter(Boolean);
}

/**
 * True for a term that carries meaning rather than an identifier.
 *
 * A library of scanned or exported files is full of tokens that are names, not
 * concepts: `act-4`, `paper-1`, `24-25`, `score-ii`. Two documents that share
 * one of those are related by how they were filed, not by what they say, and an
 * edge drawn from it is exactly the unexplained connection a knowledge graph is
 * supposed to refuse.
 */
function isInformativeTerm(surface) {
  const token = String(surface || '').toLowerCase();
  if (!token) return false;
  if (/\d/.test(token)) return false;
  if (/-[ivx]{1,4}$/.test(token)) return false;
  return true;
}

/** A term set plus the display label for each stemmed term. */
function termSet(texts, limit = 40) {
  const terms = new Set();
  const labels = new Map();
  for (const text of texts) {
    if (!text) continue;
    for (const [stem, term] of contentTerms(String(text))) {
      if (GENERIC.has(stem) && term.count < 3) continue;
      if (!isInformativeTerm(term.surface)) continue;
      terms.add(stem);
      if (!labels.has(stem) || term.surface.length > labels.get(stem).length) labels.set(stem, term.surface);
      if (terms.size >= limit) return { terms, labels };
    }
  }
  return { terms, labels };
}

/** Methodology is stored as a label, a rule object, or a sentence; all three work. */
function methodText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(methodText).filter(Boolean).join(' ');
  if (typeof value === 'object') {
    return [value.label, value.id, ...(Array.isArray(value.hits) ? value.hits : [])].filter(Boolean).join(' ');
  }
  return '';
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

/**
 * Build the graph.
 *
 * @param {object} input - rows assembled by main/graph/db.js `loadInput`
 * @param {{ paperLimit?: number }} [options]
 * @returns {{ nodes: object[], edges: object[], stats: object, warnings: string[] }}
 */
function buildGraph(input = {}, options = {}) {
  const nodes = new Map();
  const edges = new Map();
  const warnings = [];

  const addNode = (id, kind, label, extra = {}) => {
    if (!id) return null;
    const existing = nodes.get(id);
    if (existing) {
      // The first definition wins the label; a later one may enrich metadata.
      if (extra.meta) existing.meta = { ...extra.meta, ...existing.meta };
      return existing;
    }
    const node = {
      id,
      kind,
      label: labelOf(label, id),
      sublabel: extra.sublabel || null,
      ref: extra.ref == null ? null : String(extra.ref),
      degree: 0,
      importance: 0,
      scope_mask: Number.isFinite(extra.scope_mask) ? extra.scope_mask : 0,
      meta: extra.meta || {}
    };
    nodes.set(id, node);
    return node;
  };

  const addEdge = (edge) => {
    const spec = EDGE_KINDS[edge.kind];
    if (!spec) return null;
    if (!edge.from || !edge.to || edge.from === edge.to) return null;
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) return null;
    const confidence = Number.isFinite(Number(edge.confidence)) ? Math.max(0, Math.min(1, Number(edge.confidence))) : 1;
    const evidence = String(edge.evidence || '').trim();
    if (spec.inferred && (!evidence || evidence.length < MIN_EVIDENCE) && edge.origin !== 'user' && edge.origin !== 'ai') {
      warnings.push(`Rejected inferred ${edge.kind} edge without evidence: ${edge.from} → ${edge.to}`);
      return null;
    }
    if (spec.inferred && (confidence <= 0 || confidence > 1)) return null;

    const [from, to] = spec.directed ? [edge.from, edge.to] : [edge.from, edge.to].sort();
    const id = `${from}|${to}|${edge.kind}`;
    const existing = edges.get(id);
    if (existing) {
      // The same pair can be reached twice (a tag and a declared concept, two
      // discovery passes). Keep the strongest claim and the longest evidence.
      if (confidence > existing.confidence) existing.confidence = confidence;
      if (evidence.length > existing.evidence.length) existing.evidence = evidence;
      return existing;
    }
    const record = {
      id,
      from,
      to,
      kind: edge.kind,
      origin: edge.origin || 'metadata',
      confidence,
      evidence,
      directed: Boolean(spec.directed),
      meta: edge.meta || {}
    };
    edges.set(id, record);
    return record;
  };

  // ------------------------------------------------------------------ books --
  const bookById = new Map();
  const ownedKeyToBook = new Map();
  const folderById = new Map((input.folders || []).map((folder) => [Number(folder.id), folder]));
  const folderIsCollection = (folder) => folder && (folder.kind || 'collection') === 'collection';

  // A declared collection is a node even when no book has been filed into it
  // yet: the explorer must be able to show the user's own organisation, and an
  // empty folder is a real thing they can open.
  for (const folder of input.folders || []) {
    if (!folderIsCollection(folder)) continue;
    addNode(`collection:${folder.id}`, 'collection', folder.name || 'Collection', {
      ref: String(folder.id),
      meta: { folderId: Number(folder.id), name: labelOf(folder.name) }
    });
  }

  // Sources disagree on affiliation cardinality: catalogues use a plural list,
  // while a local publication record often carries one `institution` string.
  // Both are declarations, so both become evidence-backed edges.
  const institutionsFor = (record) => [
    ...(Array.isArray(record.institutions) ? record.institutions : []),
    ...(record.institution ? [record.institution] : [])
  ];

  const categoryConcept = (name) => addNode(`concept:${slug(name)}`, 'concept', labelOf(name), {
    meta: { source: 'category' }
  });

  const addSubjectPath = (docId, names, source) => {
    const cleaned = [];
    for (const raw of names) {
      const name = labelOf(raw);
      if (!name) continue;
      if (!cleaned.includes(name)) cleaned.push(name);
    }
    if (!cleaned.length) return;
    if (cleaned.length === 1) {
      const id = `subject:${slug(cleaned[0])}`;
      addNode(id, 'subject', cleaned[0], { meta: { source } });
      addEdge({ from: docId, to: id, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `Subject: ${cleaned[0]} (${source}).` });
      return;
    }
    const subject = cleaned[0];
    const subtopicName = cleaned.length >= 3 ? cleaned[cleaned.length - 1] : cleaned[1];
    const topicName = cleaned[1];
    const subjectId = `subject:${slug(subject)}`;
    const topicId = `topic:${slug(topicName)}`;
    addNode(subjectId, 'subject', subject, { meta: { source } });
    addNode(topicId, 'topic', topicName, { meta: { source, parent: subject } });
    addEdge({ from: docId, to: subjectId, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `Subject: ${subject} (${source}).` });
    addEdge({ from: docId, to: topicId, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `Topic: ${cleaned.slice(0, 2).join(' → ')} (${source}).` });
    if (subtopicName && subtopicName !== topicName) {
      const subtopicId = `subtopic:${slug(subtopicName)}`;
      addNode(subtopicId, 'subtopic', subtopicName, { meta: { source, parent: topicName } });
      addEdge({ from: docId, to: subtopicId, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `Subtopic: ${cleaned.join(' → ')} (${source}).` });
    }
  };

  const addAuthorEdges = (docId, authors, source) => {
    const seen = new Set();
    for (const raw of authors) {
      const name = labelOf(raw);
      if (!name || name.length < 2) continue;
      const id = `author:${slug(name)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      addNode(id, 'author', name, { meta: { source } });
      addEdge({ from: docId, to: id, kind: 'authored-by', origin: 'metadata', confidence: 1, evidence: `Author: ${name} (${source}).` });
    }
  };

  const addConceptEdges = (docId, concepts, source) => {
    const seen = new Set();
    for (const raw of concepts) {
      const name = labelOf(raw);
      if (!name || name.length < 2) continue;
      const id = `concept:${slug(name)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      addNode(id, 'concept', name, { meta: { source } });
      addEdge({ from: docId, to: id, kind: 'shared-concept', origin: 'metadata', confidence: 1, evidence: `Concept "${name}" is declared on this document (${source}).` });
    }
  };

  const docs = [];
  const embeddings = input.embeddings instanceof Map ? input.embeddings : new Map();

  for (const book of input.books || []) {
    const bookId = Number(book.id);
    if (!Number.isFinite(bookId)) continue;
    const id = `book:${bookId}`;
    const scopeMask = Number(input.bookScope && input.bookScope.get(bookId)) || (book.origin === 'remote' || book.source === 'remote' ? 2 : 1);
    const pages = Number(book.page_count) || null;
    const lastPage = Number(book.last_page) || 0;
    const history = (input.historyByBook && input.historyByBook.get(bookId)) || { visits: 0 };
    const notes = (input.notesByBook && input.notesByBook.get(bookId)) || [];
    const annotations = (input.annotationsByBook && input.annotationsByBook.get(bookId)) || [];
    const publication = (input.publicationByBook && input.publicationByBook.get(bookId)) || null;
    const paperMeta = (input.paperMetaByBook && input.paperMetaByBook.get(bookId)) || null;

    const node = addNode(id, 'book', book.title || 'Untitled', {
      ref: String(bookId),
      scope_mask: scopeMask,
      sublabel: labelOf(book.author) || labelOf(book.format || 'pdf').toUpperCase(),
      meta: {
        bookId,
        title: labelOf(book.title),
        author: labelOf(book.author) || null,
        format: book.format || 'pdf',
        origin: book.origin === 'remote' || book.source === 'remote' ? 'cloud' : 'local',
        provider: book.remote_provider || null,
        remoteId: book.remote_id || null,
        cloudAccountId: book.cloud_account_id || null,
        year: Number(publication && publication.year) || null,
        venue: labelOf(publication && publication.venue) || null,
        publisher: labelOf(book.publisher || (publication && publication.publisher)) || null,
        pages,
        lastPage,
        progress: pages ? Math.max(0, Math.min(1, lastPage / pages)) : null,
        favorite: Boolean(book.is_favorite),
        visits: Number(history.visits) || 0,
        noteCount: notes.length,
        highlightCount: annotations.filter((a) => String(a.type || '').includes('highlight')).length,
        addedAt: book.created_at || null,
        lastOpenedAt: book.last_opened_at || null,
        tags: (input.tagsByBook && input.tagsByBook.get(bookId)) || [],
        doi: normalizeDoi((publication && publication.doi) || '') || null,
        arxivId: normalizeArxivId((paperMeta && paperMeta.arxiv_id) || '') || null
      }
    });
    if (!node) continue;
    bookById.set(bookId, node);
    if (node.meta.doi) ownedKeyToBook.set(`doi:${node.meta.doi}`, id);
    if (node.meta.arxivId) ownedKeyToBook.set(`arxiv:${node.meta.arxivId}`, id);

    const authorSource = book.author || (Array.isArray(book.authors) ? book.authors.join('; ') : '');
    addAuthorEdges(id, splitAuthors(authorSource), 'library metadata');

    const tags = (input.tagsByBook && input.tagsByBook.get(bookId)) || [];
    addConceptEdges(id, tags, 'tag');

    // Subject / topic / subtopic: the explicit columns first, then category
    // paths. A path contributes its own hierarchy, not a flat set of labels.
    const subjectFields = [];
    if (book.subject) subjectFields.push(book.subject);
    if (book.category) subjectFields.push(book.category);
    if (book.subcategory) subjectFields.push(book.subcategory);
    if (book.sub_subcategory) subjectFields.push(book.sub_subcategory);
    if (subjectFields.length) addSubjectPath(id, subjectFields, 'library fields');

    for (const category of (input.categoriesByBook && input.categoriesByBook.get(bookId)) || []) {
      if (Array.isArray(category.path) && category.path.length) addSubjectPath(id, category.path, 'category');
      else categoryConcept(category.name);
    }

    if (publication) {
      const subjects = parseList(publication.subjects).map((entry) => labelOf(entry && entry.name ? entry.name : entry));
      for (const subject of subjects) {
        if (!subject) continue;
        const subjectId = `subject:${slug(subject)}`;
        addNode(subjectId, 'subject', subject, { meta: { source: 'publication' } });
        addEdge({ from: id, to: subjectId, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `Publication subject: ${subject}.` });
      }
      const topics = parseList(publication.topics).map((entry) => labelOf(entry && entry.name ? entry.name : entry));
      addConceptEdges(id, topics, 'publication topics');
      if (publication.abstract) {
        node.meta.hasAbstract = true;
        node.meta.abstract = labelOf(publication.abstract);
      }
    }

    if (paperMeta) {
      if (paperMeta.primary_category) addSubjectPath(id, [paperMeta.primary_category], 'arXiv category');
      const categories = parseList(paperMeta.categories).map((entry) => labelOf(entry));
      for (const category of categories.slice(0, 4)) {
        if (!category || category === paperMeta.primary_category) continue;
        const nodeId = `subtopic:${slug(category)}`;
        addNode(nodeId, 'subtopic', category, { meta: { source: 'arxiv' } });
        addEdge({ from: id, to: nodeId, kind: 'same-subject', origin: 'metadata', confidence: 1, evidence: `arXiv cross-list: ${category}.` });
      }
      if (paperMeta.abstract) {
        node.meta.hasAbstract = true;
        if (!node.meta.abstract) node.meta.abstract = labelOf(paperMeta.abstract);
      }
    }

    // Collections are folders of kind 'collection'. A category is not a
    // collection: it is part of subject organisation and already became a hub.
    if (book.folder_id != null) {
      const folder = folderById.get(Number(book.folder_id));
      if (folderIsCollection(folder)) {
        const collectionId = `collection:${folder.id}`;
        addNode(collectionId, 'collection', folder.name || 'Collection', {
          ref: String(folder.id),
          scope_mask: scopeMask,
          meta: { folderId: Number(folder.id), name: labelOf(folder.name) }
        });
        addEdge({ from: id, to: collectionId, kind: 'in-collection', origin: 'metadata', confidence: 1, evidence: `Filed in collection "${labelOf(folder.name)}".` });
      }
    }

    for (const note of notes) {
      const noteId = `note:${note.id}`;
      const excerpt = labelOf(note.content).slice(0, 220);
      addNode(noteId, 'note', excerpt || `Note p.${note.page || '—'}`, {
        ref: String(note.id),
        scope_mask: scopeMask,
        sublabel: `p.${note.page || '—'}`,
        meta: { noteId: Number(note.id), bookId, page: note.page == null ? null : Number(note.page), excerpt, createdAt: note.created_at || null }
      });
      addEdge({ from: noteId, to: id, kind: 'notes-on', origin: 'metadata', confidence: 1, evidence: `Note written on page ${note.page == null ? '—' : note.page} of "${labelOf(book.title)}".` });
    }

    for (const annotation of annotations) {
      const type = String(annotation.type || '');
      if (!type.includes('highlight')) continue;
      let data = {};
      try {
        data = annotation.data_json ? JSON.parse(annotation.data_json) : {};
      } catch (_) {
        data = {};
      }
      const excerpt = labelOf(data.text || data.content || data.note || data.quote || '').slice(0, 220);
      const highlightId = `highlight:${annotation.id}`;
      addNode(highlightId, 'highlight', excerpt || `Highlight p.${annotation.page || '—'}`, {
        ref: String(annotation.id),
        scope_mask: scopeMask,
        sublabel: `p.${annotation.page || '—'}`,
        meta: {
          annotationId: Number(annotation.id),
          bookId,
          page: annotation.page == null ? null : Number(annotation.page),
          excerpt,
          color: labelOf(data.color) || null,
          createdAt: annotation.created_at || null
        }
      });
      addEdge({
        from: highlightId,
        to: id,
        kind: 'annotates',
        origin: 'metadata',
        confidence: 1,
        evidence: `Highlight on page ${annotation.page == null ? '—' : annotation.page} of "${labelOf(book.title)}".`
      });
    }

    const titleTerms = termSet([book.title, book.description], 24);
    const keywordTexts = [book.title, ...(tags || [])];
    const keywordTerms = termSet(keywordTexts, 32);
    const conceptTerms = termSet(tags || [], 32);

    docs.push({
      id,
      node,
      title: labelOf(book.title),
      year: node.meta.year,
      authors: new Set(splitAuthors(book.author).map((name) => `author:${slug(name)}`)),
      keywords: keywordTerms.terms,
      keywordLabels: keywordTerms.labels,
      concepts: conceptTerms.terms,
      conceptLabels: conceptTerms.labels,
      methods: new Set(),
      titleTerms: titleTerms.terms,
      canonicalKeys: []
    });
  }

  // ------------------------------------------------------- catalogue papers --
  // A research paper that corresponds to an owned book is not a second node.
  // Its metadata is attached to the book and its identifier maps to the book id,
  // so a citation cannot point at a phantom duplicate of a document the reader
  // already has.
  const paperNodeById = new Map();
  const paperByKey = new Map();
  const paperRecords = (Array.isArray(input.researchPapers) && input.researchPapers.length)
    ? input.researchPapers
    : (Array.isArray(input.papers) ? input.papers : []);
  for (const paper of paperRecords) {
    if (!paper || !paper.canonicalKey) continue;
    paperByKey.set(paper.canonicalKey, paper);
    const ownedId = ownedKeyToBook.get(paper.canonicalKey)
      || (paper.doi && ownedKeyToBook.get(`doi:${normalizeDoi(paper.doi)}`))
      || (paper.arxivId && ownedKeyToBook.get(`arxiv:${normalizeArxivId(paper.arxivId)}`));
    if (ownedId) {
      paperNodeById.set(paper.canonicalKey, ownedId);
      const owner = nodes.get(ownedId);
      if (owner) {
        owner.meta.canonicalKeys = [...new Set([...(owner.meta.canonicalKeys || []), paper.canonicalKey])];
        if (!owner.meta.abstract && paper.abstract) owner.meta.abstract = labelOf(paper.abstract);
        if (!owner.meta.citationCount && Number(paper.citationCount)) owner.meta.citationCount = Number(paper.citationCount);
        if (!owner.meta.doi && paper.doi) owner.meta.doi = normalizeDoi(paper.doi) || null;
        if (!owner.meta.arxivId && paper.arxivId) owner.meta.arxivId = normalizeArxivId(paper.arxivId) || null;
        if (!owner.meta.year && Number(paper.year)) owner.meta.year = Number(paper.year);
      }
      addAuthorEdges(ownedId, paper.authors || [], 'catalogue record');
      addConceptEdges(ownedId, paper.concepts || [], 'catalogue concept');
      addConceptEdges(ownedId, paper.keywords || [], 'catalogue keyword');
      for (const inst of institutionsFor(paper)) {
        const instName = typeof inst === 'string' ? inst : (inst && inst.name);
        if (instName) {
          const instId = `institution:${slug(instName)}`;
          addNode(instId, 'institution', labelOf(instName), { meta: { source: 'institution' } });
          addEdge({ from: ownedId, to: instId, kind: 'affiliated-with', origin: 'metadata', confidence: 1, evidence: `Affiliated with ${instName}.` });
        }
      }
      const domains = (paper.domains || []).map((domain) => (domain && typeof domain === 'object' ? domain.label || domain.id : domain)).filter(Boolean);
      if (domains.length) addSubjectPath(ownedId, domains, 'catalogue domain');
      const doc = docs.find((entry) => entry.id === ownedId);
      if (doc) {
        doc.canonicalKeys.push(paper.canonicalKey);
        for (const term of termSet([paper.title], 24).terms) doc.keywords.add(term);
        for (const term of termSet(paper.keywords || [], 32).terms) doc.keywords.add(term);
        for (const term of termSet(paper.concepts || [], 32).terms) doc.concepts.add(term);
        for (const term of termSet([paper.abstract], 40).terms) doc.keywords.add(term);
        for (const term of termSet([methodText(paper.methodology)], 24).terms) doc.methods.add(term);
        if (paper.year && !doc.year) doc.year = Number(paper.year);
        if (paper.citationCount && !doc.node.meta.citationCount) doc.node.meta.citationCount = Number(paper.citationCount);
      }
      continue;
    }

    const id = `paper:${paper.canonicalKey}`;
    const node = addNode(id, 'paper', paper.title || paper.canonicalKey, {
      ref: paper.canonicalKey,
      scope_mask: 1,
      sublabel: [paper.venue, paper.year].filter(Boolean).join(' · ') || 'Catalogue paper',
      meta: {
        canonicalKey: paper.canonicalKey,
        title: labelOf(paper.title),
        year: Number(paper.year) || null,
        venue: labelOf(paper.venue) || null,
        doi: normalizeDoi(paper.doi) || null,
        arxivId: normalizeArxivId(paper.arxivId) || null,
        citationCount: paper.citationCount == null ? null : Number(paper.citationCount),
        openAccess: Boolean(paper.isOpenAccess),
        abstract: labelOf(paper.abstract) || null,
        sources: ['catalogue'],
        inQueue: Boolean(input.queueKeys && input.queueKeys.has(paper.canonicalKey))
      }
    });
    if (!node) continue;
    paperNodeById.set(paper.canonicalKey, id);
    addAuthorEdges(id, paper.authors || [], 'catalogue record');
    addConceptEdges(id, paper.concepts || [], 'catalogue concept');
    addConceptEdges(id, paper.keywords || [], 'catalogue keyword');
    for (const inst of institutionsFor(paper)) {
      const instName = typeof inst === 'string' ? inst : (inst && inst.name);
      if (instName) {
        const instId = `institution:${slug(instName)}`;
        addNode(instId, 'institution', labelOf(instName), { meta: { source: 'institution' } });
        addEdge({ from: id, to: instId, kind: 'affiliated-with', origin: 'metadata', confidence: 1, evidence: `Affiliated with ${instName}.` });
      }
    }
    const domains = (paper.domains || []).map((domain) => (domain && typeof domain === 'object' ? domain.label || domain.id : domain)).filter(Boolean);
    if (domains.length) addSubjectPath(id, domains, 'catalogue domain');

    const keywordTerms = termSet([paper.title, ...(paper.keywords || []), paper.abstract], 48);
    docs.push({
      id,
      node,
      title: labelOf(paper.title),
      year: Number(paper.year) || null,
      authors: new Set((paper.authors || []).map((name) => `author:${slug(name && name.name ? name.name : name)}`)),
      keywords: keywordTerms.terms,
      keywordLabels: keywordTerms.labels,
      concepts: termSet(paper.concepts || [], 32).terms,
      conceptLabels: termSet(paper.concepts || [], 32).labels,
      methods: termSet([methodText(paper.methodology)], 24).terms,
      titleTerms: termSet([paper.title], 24).terms,
      canonicalKeys: [paper.canonicalKey],
      embedding: paper.embedding || null
    });
  }

  // ------------------------------------------------------- stored discovery --
  // Edges the discovery engine already computed. Reusing them is the difference
  // between the graph growing with the library and the graph re-deriving what
  // was already known every time it opens.
  let citationEdges = 0;
  for (const edge of input.researchEdges || []) {
    const from = paperNodeById.get(edge.from);
    const to = paperNodeById.get(edge.to);
    if (!from || !to || from === to) continue;
    const strength = Number(edge.strength);
    const confidence = Number.isFinite(strength) && strength > 0 && strength <= 1 ? strength : 1;
    const evidence = labelOf(edge.evidence);

    if (edge.kind === 'cites' || edge.kind === 'cited-by') {
      const [source, target] = edge.kind === 'cites' ? [from, to] : [to, from];
      const added = addEdge({
        from: source,
        to: target,
        kind: 'citation',
        origin: 'metadata',
        confidence: 1,
        evidence: evidence || 'A citation relationship stored by the discovery engine.',
        meta: { sourceKind: edge.kind }
      });
      if (added) citationEdges += 1;
      continue;
    }
    if (edge.kind === 'semantic') {
      addEdge({
        from,
        to,
        kind: 'related-research',
        origin: 'embedding',
        confidence,
        evidence: evidence || `Semantic similarity ${round(confidence * 100, 0)}% recorded by discovery.`,
        meta: { sourceKind: edge.kind }
      });
      continue;
    }
    if (edge.kind === 'shared-reference') {
      addEdge({
        from,
        to,
        kind: 'related-research',
        origin: 'metadata',
        confidence: confidence === 1 ? 0.7 : confidence,
        evidence: evidence || 'Both papers cite the same prior work.',
        meta: { sourceKind: edge.kind }
      });
      continue;
    }
    if (edge.kind === 'methodology') {
      addEdge({
        from,
        to,
        kind: 'similar-methodology',
        origin: 'metadata',
        confidence,
        evidence: evidence || 'Discovery recorded a shared methodology.',
        meta: { sourceKind: edge.kind }
      });
      continue;
    }
    if (edge.kind === 'interdisciplinary') {
      addEdge({
        from,
        to,
        kind: 'shared-concept',
        origin: 'metadata',
        confidence,
        evidence: evidence || 'Discovery recorded an interdisciplinary overlap.',
        meta: { sourceKind: edge.kind }
      });
    }
  }

  // ------------------------------------------------ copies are not neighbours --
  // A library that imported the same document several times otherwise produces
  // n² "shared keyword" edges between copies of one file: every edge is true and
  // every edge is useless, because it says a page resembles itself. Copies are
  // collapsed onto one canonical node before any inferred edge is drawn, so one
  // document contributes one relationship and the graph stops being a hairball
  // of its own duplicates.
  const canonicalOf = new Map(docs.map((doc) => [doc.id, doc.id]));
  const stats = {};
  {
    const signature = (doc) => doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '').replace(/^\d+/, '');
    const bySignature = new Map();
    for (const doc of docs) {
      const key = signature(doc);
      if (key.length < 6) continue;
      const bucket = bySignature.get(key) || [];
      bucket.push(doc);
      bySignature.set(key, bucket);
    }
    const overlap = (one, two) => {
      const a = one.keywords;
      const b = two.keywords;
      if (!a.size || !b.size) return 0;
      let shared = 0;
      for (const term of a) if (b.has(term)) shared += 1;
      return shared / (a.size + b.size - shared);
    };
    for (const bucket of bySignature.values()) {
      if (bucket.length < 2) continue;
      // The oldest row in a name group is the canonical copy; the rest become
      // aliases of it. A near-identical keyword set is required as well, so two
      // different documents that merely share a plain title stay apart.
      bucket.sort((one, two) => String(one.id).localeCompare(String(two.id), undefined, { numeric: true }));
      const canonical = bucket[0];
      const aliases = [];
      for (const doc of bucket.slice(1)) {
        if (overlap(canonical, doc) < 0.9) continue;
        canonicalOf.set(doc.id, canonical.id);
        aliases.push(doc.id);
      }
      if (!aliases.length) continue;
      if (canonical.node && canonical.node.meta) canonical.node.meta.copies = aliases.length + 1;
      stats.duplicateGroups = (stats.duplicateGroups || 0) + 1;
      stats.duplicateCopies = (stats.duplicateCopies || 0) + aliases.length;
    }
  }

  // ------------------------------------------------------ text similarity ---
  const pairLimit = Math.min(
    FLOOR.maxPostings,
    Math.max(3, Math.ceil(docs.length * FLOOR.genericTermShare))
  );

  const pairIndex = (kind, floor, minShared, termField, labelField, origin, label, perDocCap = FLOOR.maxKeywordEdgesPerDoc) => {
    const postings = new Map();
    for (const doc of docs) {
      const terms = doc[termField];
      if (!terms || !terms.size) continue;
      for (const term of terms) {
        const ids = postings.get(term) || [];
        ids.push(doc.id);
        postings.set(term, ids);
      }
    }
    const byId = new Map(docs.map((doc) => [doc.id, doc]));
    const pairs = new Map();
    for (const [term, ids] of postings) {
      if (ids.length < 2 || ids.length > pairLimit) continue;
      for (let i = 0; i < ids.length; i += 1) {
        for (let j = i + 1; j < ids.length; j += 1) {
          const key = ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`;
          const entry = pairs.get(key) || [];
          entry.push(term);
          pairs.set(key, entry);
          if (pairs.size > MAX_PAIRS) break;
        }
        if (pairs.size > MAX_PAIRS) break;
      }
      if (pairs.size > MAX_PAIRS) break;
    }

    // Collect first, draw second. A pair list built term-by-term cannot tell a
    // genuine neighbour from the twelfth strongest coincidence, and the graph
    // then shows a document connected to everything its words touch. Ranking the
    // candidates by how much they actually share, then keeping only the best
    // few per document, is what makes an edge worth drawing.
    const candidates = [];
    for (const [key, shared] of pairs) {
      if (shared.length < minShared) continue;
      const rawA = key.split('|')[0];
      const rawB = key.split('|')[1];
      if (!byId.has(rawA) || !byId.has(rawB)) continue;
      const a = canonicalOf.get(rawA) || rawA;
      const b = canonicalOf.get(rawB) || rawB;
      if (a === b) continue;
      const left = byId.get(a);
      const right = byId.get(b);
      if (!left || !right) continue;
      const leftTerms = left[termField];
      const rightTerms = right[termField];
      const union = new Set([...leftTerms, ...rightTerms]);
      if (!union.size) continue;
      const jaccard = shared.length / union.size;
      if (jaccard < floor) continue;
      candidates.push({ a, b, shared, jaccard, left, right });
    }

    candidates.sort((one, two) => (two.jaccard - one.jaccard) || (two.shared.length - one.shared.length) || String(one.a).localeCompare(String(two.a)));
    const degree = new Map();
    for (const candidate of candidates) {
      const usedA = degree.get(candidate.a) || 0;
      const usedB = degree.get(candidate.b) || 0;
      if (usedA >= perDocCap || usedB >= perDocCap) continue;
      degree.set(candidate.a, usedA + 1);
      degree.set(candidate.b, usedB + 1);
      const { a, b, shared, jaccard, left, right } = candidate;
      const labels = shared
        .map((term) => left[labelField].get(term) || right[labelField].get(term) || term)
        .slice(0, 4);
      addEdge({
        from: a,
        to: b,
        kind,
        origin,
        confidence: round(jaccard),
        evidence: `${shared.length} shared ${label}${shared.length === 1 ? '' : 's'}: ${labels.join(', ')} (Jaccard ${round(jaccard, 2)}).`
      });
    }
  };

  pairIndex('shared-keyword', FLOOR.sharedKeyword, FLOOR.minSharedTerms, 'keywords', 'keywordLabels', 'text', 'keyword', FLOOR.maxKeywordEdgesPerDoc);
  pairIndex('shared-concept', FLOOR.sharedConcept, 2, 'concepts', 'conceptLabels', 'metadata', 'concept', FLOOR.maxConceptEdgesPerDoc);
  pairIndex('similar-methodology', FLOOR.similarMethodology, 2, 'methods', 'keywordLabels', 'text', 'method term', FLOOR.maxKeywordEdgesPerDoc);

  // --------------------------------------------------------- co-authorship --
  // Two documents by the same single author are already connected through the
  // author hub. A direct edge is added only when they share two or more
  // authors, where "these two papers are from the same group" is the useful
  // statement and the hub does not say it.
  const authorPostings = new Map();
  for (const doc of docs) {
    for (const authorId of doc.authors) {
      const ids = authorPostings.get(authorId) || [];
      ids.push(doc.id);
      authorPostings.set(authorId, ids);
    }
  }
  const sharedAuthorCounts = new Map();
  for (const [authorId, ids] of authorPostings) {
    if (ids.length < 2 || ids.length > 400) continue;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`;
        const entry = sharedAuthorCounts.get(key) || { count: 0, names: [] };
        entry.count += 1;
        if (entry.names.length < 3) entry.names.push(nodes.get(authorId).label);
        sharedAuthorCounts.set(key, entry);
      }
    }
  }
  for (const [key, entry] of sharedAuthorCounts) {
    if (entry.count < 2) continue;
    const [a, b] = key.split('|');
    addEdge({
      from: a,
      to: b,
      kind: 'same-author',
      origin: 'metadata',
      confidence: 1,
      evidence: `${entry.count} shared authors: ${entry.names.join(', ')}.`
    });
  }

  // --------------------------------------------------------- embeddings -----
  // Only pairs where both vectors exist and were produced by the same model.
  // The model name is on the edge so the number can be audited later.
  const embeddedDocs = docs.filter((doc) => {
    const vectors = doc.canonicalKeys.map((key) => embeddings.get(key)).filter(Boolean);
    return vectors.length > 0 && Array.isArray(vectors[0].vector);
  }).slice(0, 400);
  for (let i = 0; i < embeddedDocs.length; i += 1) {
    for (let j = i + 1; j < embeddedDocs.length; j += 1) {
      const left = embeddedDocs[i];
      const right = embeddedDocs[j];
      const leftVector = left.canonicalKeys.map((key) => embeddings.get(key)).find((entry) => entry && Array.isArray(entry.vector));
      const rightVector = right.canonicalKeys.map((key) => embeddings.get(key)).find((entry) => entry && Array.isArray(entry.vector));
      if (!leftVector || !rightVector) continue;
      if (leftVector.model && rightVector.model && leftVector.model !== rightVector.model) continue;
      const similarity = cosine(leftVector.vector, rightVector.vector);
      if (similarity < FLOOR.relatedResearch) continue;
      addEdge({
        from: left.id,
        to: right.id,
        kind: 'related-research',
        origin: 'embedding',
        confidence: round(similarity),
        evidence: `Cosine ${round(similarity, 2)} between stored vectors (${leftVector.model || 'unknown model'}).`,
        meta: { model: leftVector.model || null }
      });
    }
  }

  // ---------------------------------------------------------- prerequisite --
  // A citation to earlier work is evidence that the earlier work comes first.
  // It is not proof the author meant it as a prerequisite, so the edge is
  // inferred, carries 0.6, and states the reasoning in its evidence string.
  for (const edge of [...edges.values()]) {
    if (edge.kind !== 'citation' || !edge.directed) continue;
    const cited = nodes.get(edge.to);
    const citing = nodes.get(edge.from);
    if (!cited || !citing) continue;
    const citedYear = Number(cited.meta.year);
    const citingYear = Number(citing.meta.year);
    if (!citedYear || !citingYear || citedYear >= citingYear) continue;
    addEdge({
      from: cited.id,
      to: citing.id,
      kind: 'prerequisite',
      origin: 'metadata',
      confidence: 0.6,
      evidence: `Inferred from citation direction: "${cited.label}" (${citedYear}) is cited by "${citing.label}" (${citingYear}), so it is likely read first.`,
      meta: { basis: 'citation+year', citedYear, citingYear }
    });
  }

  // ------------------------------------------------ journals & academy ------
  const journalNodeById = new Map();
  const journalPageByNum = new Map();
  for (const journal of input.journals || []) {
    if (!journal || !journal.id) continue;
    const journalId = `journal:${journal.id}`;
    journalNodeById.set(String(journal.id), journalId);
    addNode(journalId, 'journal', journal.title || 'Journal', {
      ref: String(journal.id),
      scope_mask: 1,
      sublabel: labelOf(journal.notebookType || 'Journal'),
      meta: {
        journalId: String(journal.id),
        notebookType: journal.notebookType || null,
        updatedAt: journal.updatedAt || journal.updated_at || null
      }
    });
    addConceptEdges(journalId, parseList(journal.tags), 'journal tag');

    const pages = Array.isArray(journal.pages) ? journal.pages : [];
    for (let idx = 0; idx < pages.length; idx += 1) {
      const page = pages[idx];
      if (!page) continue;
      const pageNum = Number(page.pageNumber || page.number || page.index || idx + 1);
      const pageKey = page.id != null ? String(page.id) : String(pageNum);
      const pageId = `journal_page:${journal.id}:${pageKey}`;
      journalPageByNum.set(`${journal.id}:${pageNum}`, pageId);
      const excerpt = labelOf(page.title || page.text || '', `${journal.title || 'Journal'} · p.${pageNum}`).slice(0, 120);
      addNode(pageId, 'journal_page', excerpt, {
        ref: `${journal.id}:${pageNum}`,
        scope_mask: 1,
        sublabel: `p.${pageNum}`,
        meta: {
          journalId: String(journal.id),
          pageId: page.id != null ? String(page.id) : null,
          page: pageNum
        }
      });
      addEdge({
        from: pageId,
        to: journalId,
        kind: 'in-collection',
        origin: 'metadata',
        confidence: 1,
        evidence: `Page ${pageNum} of journal "${labelOf(journal.title, 'Journal')}".`
      });

      const pageLinks = Array.isArray(page.links) ? page.links : (Array.isArray(page.sourceLinks) ? page.sourceLinks : []);
      for (const link of pageLinks) {
        if (!link) continue;
        const targetBookId = link.bookId != null ? Number(link.bookId) : (link.targetType === 'book' ? Number(link.targetId) : null);
        if (targetBookId != null && Number.isFinite(targetBookId) && nodes.has(`book:${targetBookId}`)) {
          addEdge({
            from: pageId,
            to: `book:${targetBookId}`,
            kind: 'user-link',
            origin: 'user',
            confidence: 1,
            evidence: `Journal page ${pageNum} linked to document #${targetBookId}.`,
            meta: { page: link.page != null ? Number(link.page) : null }
          });
        }
        const targetPaper = link.canonicalKey || (link.targetType === 'paper' ? link.targetId : null);
        if (targetPaper && nodes.has(`paper:${targetPaper}`)) {
          addEdge({
            from: pageId,
            to: `paper:${targetPaper}`,
            kind: 'user-link',
            origin: 'user',
            confidence: 1,
            evidence: `Journal page ${pageNum} linked to research paper ${targetPaper}.`
          });
        }
      }
    }
  }

  const courseNodeById = new Map();
  const courseLookup = new Map();
  for (const course of input.academyCourses || []) {
    if (!course || !course.id) continue;
    const courseId = `course:${course.id}`;
    const modules = Array.isArray(course.modules) ? course.modules : parseList(course.modules_json);
    const prerequisites = Array.isArray(course.prerequisites) ? course.prerequisites : parseList(course.prerequisites_json);
    const learningOutcomes = Array.isArray(course.learningOutcomes) ? course.learningOutcomes : parseList(course.learning_outcomes_json);

    addNode(courseId, 'course', course.title || course.code || course.id, {
      ref: String(course.id),
      scope_mask: 1,
      sublabel: [course.code, course.institution].filter(Boolean).join(' · ') || 'Academy Course',
      meta: {
        courseId: String(course.id),
        code: course.code || null,
        category: course.category || null,
        subtopic: course.subtopic || null,
        instructor: course.instructor || null,
        institution: course.institution || null,
        platform: course.platform || null,
        difficulty: course.difficulty || null,
        year: Number(course.year) || null,
        lectureCount: Number(course.lecture_count) || modules.length,
        bookmarked: Boolean(course.is_bookmarked),
        note: course.note || '',
        learningOutcomes,
        prerequisites
      }
    });
    courseNodeById.set(String(course.id), courseId);
    courseLookup.set(String(course.id).toLowerCase(), courseId);
    if (course.code) courseLookup.set(String(course.code).toLowerCase().trim(), courseId);
    if (course.title) courseLookup.set(String(course.title).toLowerCase().trim(), courseId);

    const subjectParts = [course.category, course.subtopic].filter(Boolean);
    if (subjectParts.length) addSubjectPath(courseId, subjectParts, 'academy course');
    if (course.instructor) addAuthorEdges(courseId, splitAuthors(course.instructor), 'academy instructor');
    if (course.institution) {
      const instId = `institution:${slug(course.institution)}`;
      addNode(instId, 'institution', labelOf(course.institution), { scope_mask: 1, meta: { source: 'academy' } });
      addEdge({
        from: courseId,
        to: instId,
        kind: 'affiliated-with',
        origin: 'metadata',
        confidence: 1,
        evidence: `Course offered by ${labelOf(course.institution)}.`
      });
    }

    for (let idx = 0; idx < modules.length; idx += 1) {
      const mod = modules[idx];
      if (!mod) continue;
      const lessonId = mod.id != null ? Number(mod.id) : idx + 1;
      const lectureNodeId = `lecture:${course.id}:${lessonId}`;
      addNode(lectureNodeId, 'lecture', mod.title || `Lecture ${lessonId}`, {
        ref: `${course.id}:${lessonId}`,
        scope_mask: 1,
        sublabel: `${course.code || course.title || 'Course'} · #${lessonId}`,
        meta: {
          courseId: String(course.id),
          lessonId,
          duration: mod.duration || null,
          topic: mod.topic || null,
          youtubeId: mod.youtubeId || null
        }
      });
      addEdge({
        from: lectureNodeId,
        to: courseId,
        kind: 'in-collection',
        origin: 'metadata',
        confidence: 1,
        evidence: `Lecture #${lessonId} in course "${labelOf(course.title)}".`
      });
      if (mod.topic) {
        addConceptEdges(lectureNodeId, [mod.topic], 'lecture topic');
        addConceptEdges(courseId, [mod.topic], 'course module');
      }
    }
  }

  // Course prerequisites (course -> course, or concept -> course)
  for (const course of input.academyCourses || []) {
    if (!course || !course.id) continue;
    const courseId = courseNodeById.get(String(course.id));
    if (!courseId) continue;
    const prerequisites = Array.isArray(course.prerequisites) ? course.prerequisites : parseList(course.prerequisites_json);
    for (const rawPrereq of prerequisites) {
      const prereq = labelOf(rawPrereq);
      if (!prereq) continue;
      const lower = prereq.toLowerCase();
      let matchedCourseId = courseLookup.get(lower) || null;
      if (!matchedCourseId) {
        for (const [key, cid] of courseLookup) {
          if (key.length >= 4 && (lower.includes(key) || key.includes(lower))) {
            matchedCourseId = cid;
            break;
          }
        }
      }
      if (matchedCourseId && matchedCourseId !== courseId) {
        addEdge({
          from: matchedCourseId,
          to: courseId,
          kind: 'prerequisite',
          origin: 'metadata',
          confidence: 0.9,
          evidence: `Course prerequisite: "${prereq}" is required before "${labelOf(course.title)}".`,
          meta: { basis: 'academy-prerequisite' }
        });
      } else {
        const conceptId = `concept:${slug(prereq)}`;
        addNode(conceptId, 'concept', prereq, { meta: { source: 'academy-prerequisite' } });
        addEdge({
          from: conceptId,
          to: courseId,
          kind: 'prerequisite',
          origin: 'metadata',
          confidence: 0.85,
          evidence: `Prerequisite concept "${prereq}" for "${labelOf(course.title)}".`,
          meta: { basis: 'academy-prerequisite-concept' }
        });
      }
    }
  }

  // Explicit Academy cross-app links (academy_course_links)
  for (const link of input.academyCourseLinks || []) {
    if (!link || !link.course_id || !link.target_type || !link.target_id) continue;
    const courseNodeId = `course:${link.course_id}`;
    const lectureNodeId = link.lesson_id != null ? `lecture:${link.course_id}:${link.lesson_id}` : null;
    const sourceId = (lectureNodeId && nodes.has(lectureNodeId)) ? lectureNodeId : courseNodeId;
    if (!nodes.has(sourceId)) continue;

    const targetType = String(link.target_type);
    const targetRaw = String(link.target_id);
    const evidenceText = labelOf(link.label || link.quote || `Linked ${targetType} (${link.relation || 'related'}) from Academy.`);

    if (targetType === 'book') {
      const targetId = `book:${targetRaw}`;
      if (nodes.has(targetId)) {
        addEdge({
          from: sourceId,
          to: targetId,
          kind: 'user-link',
          origin: 'integration',
          confidence: 1,
          evidence: evidenceText,
          meta: { page: link.page != null ? Number(link.page) : null, highlightId: link.highlight_id || null, relation: link.relation || 'related' }
        });
      }
      if (link.highlight_id && nodes.has(`highlight:${link.highlight_id}`)) {
        addEdge({
          from: sourceId,
          to: `highlight:${link.highlight_id}`,
          kind: 'annotates',
          origin: 'integration',
          confidence: 1,
          evidence: evidenceText
        });
      }
    } else if (targetType === 'journal') {
      const pageTarget = link.page != null
        ? (journalPageByNum.get(`${targetRaw}:${link.page}`) || `journal_page:${targetRaw}:${link.page}`)
        : null;
      let targetId = (pageTarget && nodes.has(pageTarget)) ? pageTarget : `journal:${targetRaw}`;
      if (!nodes.has(targetId)) {
        addNode(`journal:${targetRaw}`, 'journal', labelOf(link.label, `Journal ${targetRaw}`), {
          ref: targetRaw,
          scope_mask: 1,
          meta: { journalId: targetRaw }
        });
        targetId = `journal:${targetRaw}`;
      }
      addEdge({
        from: sourceId,
        to: targetId,
        kind: 'user-link',
        origin: 'integration',
        confidence: 1,
        evidence: evidenceText,
        meta: { page: link.page != null ? Number(link.page) : null, relation: link.relation || 'related' }
      });
    } else if (targetType === 'paper') {
      const targetId = `paper:${targetRaw}`;
      if (nodes.has(targetId)) {
        addEdge({
          from: sourceId,
          to: targetId,
          kind: 'related-research',
          origin: 'integration',
          confidence: 1,
          evidence: evidenceText
        });
      }
    } else if (targetType === 'concept') {
      const conceptSlug = slug(targetRaw);
      if (conceptSlug) {
        const targetId = `concept:${conceptSlug}`;
        addNode(targetId, 'concept', labelOf(link.label || targetRaw), { meta: { source: 'academy-link' } });
        addEdge({
          from: sourceId,
          to: targetId,
          kind: 'shared-concept',
          origin: 'integration',
          confidence: 1,
          evidence: evidenceText
        });
      }
    } else if (targetType === 'annotation') {
      const targetId = nodes.has(`highlight:${targetRaw}`)
        ? `highlight:${targetRaw}`
        : (nodes.has(`note:${targetRaw}`) ? `note:${targetRaw}` : null);
      if (targetId) {
        addEdge({
          from: sourceId,
          to: targetId,
          kind: 'annotates',
          origin: 'integration',
          confidence: 1,
          evidence: evidenceText
        });
      }
    }
  }

  // --------------------------------------------------- degree / importance --
  for (const edge of edges.values()) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (from) from.degree += 1;
    if (to) to.degree += 1;
  }

  const rawImportance = new Map();
  let maxRaw = 0;
  for (const node of nodes.values()) {
    const degreeScore = Math.log1p(node.degree) * 0.55;
    const citations = Math.log1p(Math.max(0, Number(node.meta.citationCount) || 0)) * 0.3;
    const visits = Math.min(2, (Number(node.meta.visits) || 0) / 5);
    const progress = Number.isFinite(Number(node.meta.progress)) ? Number(node.meta.progress) : 0;
    const engagement = Math.min(1.5, (Number(node.meta.noteCount) || 0) * 0.3 + (Number(node.meta.highlightCount) || 0) * 0.15);
    const queue = node.kind === 'paper' && node.meta.inQueue ? 0.4 : 0;
    const raw = 0.6 + degreeScore + citations + visits + progress + engagement + queue;
    rawImportance.set(node.id, raw);
    if (raw > maxRaw) maxRaw = raw;
  }
  for (const node of nodes.values()) {
    node.importance = maxRaw > 0 ? round(rawImportance.get(node.id) / maxRaw, 4) : 0.5;
  }

  // ------------------------------------------------------------ scope mask --
  // A hub is visible in a scope when at least one document in that scope points
  // at it. Starting from the documents and propagating is the only way a subject
  // hub made entirely of cloud documents stays out of the offline graph.
  const scopeById = new Map();
  for (const node of nodes.values()) {
    scopeById.set(node.id, node.kind === 'book' || node.kind === 'note' || node.kind === 'highlight' || node.kind === 'collection' || node.kind === 'institution' || node.kind === 'course' || node.kind === 'lecture' || node.kind === 'journal' || node.kind === 'journal_page'
      ? node.scope_mask
      : node.kind === 'paper'
        ? 1
        : 0);
  }
  let changed = true;
  let guard = 0;
  while (changed && guard < 6) {
    changed = false;
    guard += 1;
    for (const edge of edges.values()) {
      const fromMask = scopeById.get(edge.from) || 0;
      const toMask = scopeById.get(edge.to) || 0;
      if (fromMask === 3 && toMask === 3) continue;
      const combined = fromMask | toMask;
      if (toMask !== combined) {
        scopeById.set(edge.to, combined);
        changed = true;
      }
      if (fromMask !== combined) {
        scopeById.set(edge.from, combined);
        changed = true;
      }
    }
  }
  for (const node of nodes.values()) {
    const mask = scopeById.get(node.id) || 0;
    node.scope_mask = mask === 0 ? 3 : mask;
  }

  // ------------------------------------------------------------- clusters ---
  const parent = new Map();
  const find = (id) => {
    let cursor = id;
    while (parent.get(cursor) !== cursor) {
      parent.set(cursor, parent.get(parent.get(cursor)));
      cursor = parent.get(cursor);
    }
    return cursor;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    parent.set(rootB, rootA);
  };
  for (const node of nodes.values()) parent.set(node.id, node.id);
  for (const edge of edges.values()) {
    if (parent.has(edge.from) && parent.has(edge.to)) union(edge.from, edge.to);
  }
  const clusterMembers = new Map();
  for (const node of nodes.values()) {
    const root = find(node.id);
    const entry = clusterMembers.get(root) || [];
    entry.push(node);
    clusterMembers.set(root, entry);
  }
  const clusters = [];
  for (const members of clusterMembers.values()) {
    if (members.length < 3) continue;
    const sorted = [...members].sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id));
    const label = sorted[0].label;
    const dominant = new Map();
    for (const member of members) dominant.set(member.kind, (dominant.get(member.kind) || 0) + 1);
    const topKind = [...dominant.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const id = `c${clusters.length}`;
    clusters.push({
      id,
      label,
      size: members.length,
      topKind,
      sample: sorted.slice(0, 5).map((node) => ({ id: node.id, label: node.label, kind: node.kind })),
      documentCount: members.filter((node) => node.kind === 'book' || node.kind === 'paper').length
    });
    for (const member of members) member.meta.cluster = id;
  }

  // --------------------------------------------------------------- output ---
  const nodeList = [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id));
  const edgeList = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));
  const nodeKinds = {};
  for (const node of nodeList) nodeKinds[node.kind] = (nodeKinds[node.kind] || 0) + 1;
  const edgeKinds = {};
  for (const edge of edgeList) edgeKinds[edge.kind] = (edgeKinds[edge.kind] || 0) + 1;

  return {
    nodes: nodeList,
    edges: edgeList,
    clusters: clusters.sort((a, b) => b.size - a.size),
    stats: {
      nodes: nodeList.length,
      edges: edgeList.length,
      documents: nodeList.filter((node) => node.kind === 'book' || node.kind === 'paper').length,
      notes: nodeKinds.note || 0,
      highlights: nodeKinds.highlight || 0,
      citationEdges,
      isolated: nodeList.filter((node) => node.degree === 0).length,
      nodeKinds,
      edgeKinds,
      duplicateGroups: stats.duplicateGroups || 0,
      duplicateCopies: stats.duplicateCopies || 0,
      paperLimit: Number(options.paperLimit) || null
    },
    warnings: warnings.slice(0, 50)
  };
}

module.exports = { buildGraph, slug, splitAuthors, cosine };
