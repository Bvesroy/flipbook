/* ============================================================================
   Research Lab: source-grounded paper / book / chapter comparison.

   Extraction approach (deterministic, no model required):

     1. For every requested document id, obtain REAL text and metadata from the
        injected retrieval layer: `documentText` first (whole document, with
        page boundaries), then `searchLibrary` passages when the full text is
        unavailable or sparse, then `searchExternal` records when the id is an
        external paper identifier. No field is ever filled from memory.

     2. Split retrieved text into sentence candidates, retaining the page and
        section heading (chapter) each candidate came from. Score each
        candidate against field-specific textual cues (objectives, hypotheses,
        methodologies, setups, datasets, models, results, metrics, limitations,
        conclusions, citations). Pick the highest-scoring real candidate per
        field; when none clears the threshold, emit `{ value: null, reason }`.

     3. Persist one evidence row per extracted field. `quote` is an exact
        substring of retrieved document text; a source abstract is stored in
        `abstract`, bibliographic metadata in `metadata`/`analysis`. Every
        field therefore carries an evidenceId and a {page, chapter,
        documentId} location that points back to a real source.

     4. Compare the extracted values mechanically (token overlap, method cues,
        directional result cues, years from retrieved metadata) and fold in
        `evidence.conflicts`. Statements are analysis; every observation carries
        the evidence ids it rests on. A result is never invented.

     All public methods are async, return plain cloneable data, and check the
     injected AbortSignal-like object between unit operations.
   ========================================================================== */

'use strict';

const C = require('./contracts');

const MAX_DOCUMENTS = 8;
const MAX_CANDIDATES_PER_DOC = 420;
const MAX_PASSAGES_PER_QUERY = 6;
const MAX_EXTERNAL_RECORDS = 5;
const MAX_EXCERPT = 700;
const MIN_FIELD_SCORE = 2;
const AGREEMENT_AT = 0.55;
const DISAGREEMENT_BELOW = 0.18;
const MAX_OBSERVATIONS_PER_KIND = 12;

/* ------------------------------------------------------------------------- */
/* Field vocabulary                                                           */
/* ------------------------------------------------------------------------- */

const FIELDS = Object.freeze([
  {
    id: 'objectives', label: 'Research objectives', query: 'research objective aim hypothesis introduction',
    sections: ['abstract', 'introduction', 'background', 'objective'],
    cues: [/\b(aim|aims|aimed|objective|objectives|goal|goals|purpose|research question)\b/i,
      /\b(this|our) (study|paper|work|research|article) (aims?|seeks?|investigates?|explores?|examines?|presents?|proposes?)\b/i,
      /\b(we (aim|seek|investigate|explore|examine|study|propose|present)|in this (paper|work|study))\b/i]
  },
  {
    id: 'hypotheses', label: 'Hypotheses', query: 'hypothesis assumptions prediction expected',
    sections: ['introduction', 'hypothesis', 'background', 'theory'],
    cues: [/\b(hypothes(?:is|es|ize|ized|izing|ise|ised)|hypothetical)\b/i,
      /\b(null|alternative|working) hypothesis\b/i,
      /\b(we (posit|expect|predict|assume|postulate)|it is (assumed|expected|predicted)|we hypothes)\b/i,
      /\b(assum(?:e|es|ed|ption|ptions) that|predict(?:s|ed|ion)? that)\b/i]
  },
  {
    id: 'methodologies', label: 'Methodologies', query: 'methodology method approach experimental design',
    sections: ['method', 'methods', 'methodology', 'approach', 'implementation'],
    cues: [/\b(method|methods|methodology|methodologies|methodological|approach|technique|protocol|procedure)\b/i,
      /\b(we (use|used|employ|employed|adopt|adopted|apply|applied|conduct|conducted|implement|implemented))\b/i,
      /\b(experimental design|study design|research design|algorithm|framework|pipeline|analysis pipeline)\b/i,
      /\b(simulation|experiment|survey|case study|qualitative|quantitative|observational|randomi[sz]ed|analytic(?:al)?|numerical|interview)\b/i]
  },
  {
    id: 'experimentalSetups', label: 'Experimental setups', query: 'experimental setup apparatus configuration testbed',
    sections: ['experiment', 'experiments', 'setup', 'apparatus', 'method'],
    cues: [/\b(setup|set-up|apparatus|instrument|instrumentation|equipment|testbed|test bed|configuration|platform|environment)\b/i,
      /\b(participants?|subjects?|cohort|calibrat(?:e|ed|ion)|conditions?|trials?|replicates?|parameters?)\b/i,
      /\b(we (conducted|performed|ran|built|configured|deployed)|was (conducted|performed|configured))\b/i]
  },
  {
    id: 'datasets', label: 'Datasets', query: 'dataset corpus benchmark training test data',
    sections: ['data', 'dataset', 'datasets', 'corpus', 'benchmark'],
    cues: [/\b(data ?set|datasets?|corpus|benchmark|training set|test set|validation set|data source)\b/i,
      /\b(sample|samples|cohort|records?|annotations?|database|collection of|instances?|observations?)\b/i,
      /\b(we (collected|gathered|used|obtained|sampled)|was (collected|obtained|sampled))\b/i]
  },
  {
    id: 'mathematicalModels', label: 'Mathematical models', query: 'model equation theorem derivation mathematical formulation',
    sections: ['model', 'models', 'theory', 'theoretical framework', 'formulation'],
    cues: [/\b(model|models|modeled|modelled|modelling|mathematical|theoretical framework)\b/i,
      /\b(equation|equations|formula|formulate|formulation|theorem|derivation|derive|derived)\b/i,
      /\b(loss function|objective function|gradient|parameteri[sz]ation|probability distribution|latent variable)\b/i]
  },
  {
    id: 'results', label: 'Results', query: 'results findings we found demonstrated observed outcome',
    sections: ['result', 'results', 'findings', 'evaluation', 'experiment'],
    cues: [/\b(results?|findings?|outcomes?|we (found|observed|show|showed|demonstrate|demonstrated|report|reported))\b/i,
      /\b(show(?:s|ed|n)? that|demonstrat(?:e|es|ed)|indicat(?:e|es|ed)|reveal(?:s|ed)?|yield(?:s|ed)?)\b/i,
      /\b(achiev(?:e|ed|es|ing)|increased?|decreased?|improved?|reduced?|outperform(?:s|ed)?)\b/i]
  },
  {
    id: 'performanceMetrics', label: 'Performance metrics', query: 'accuracy precision recall f1 auc latency performance metric',
    sections: ['evaluation', 'results', 'performance', 'metric'],
    cues: [/\b(accuracy|precision|recall|f1|f-score|auc|roc|bleu|rouge|rmse|mae|mape|perplexity)\b/i,
      /\b(error rate|speedup|speed-up|throughput|latency|frames per second|fps|metric|metrics|performance)\b/i,
      /\b(\d+(?:\.\d+)?\s*(?:%|percent)|state of the art|baseline|improvement of)\b/i]
  },
  {
    id: 'limitations', label: 'Limitations', query: 'limitations drawbacks caveats future work constraints',
    sections: ['limitation', 'limitations', 'discussion', 'future work'],
    cues: [/\b(limitation|limitations|limited by|drawback|drawbacks|caveat|caveats|weakness|shortcoming)\b/i,
      /\b(future work|remains? (?:open|unclear|unaddressed)|not (?:addressed|covered|examined)|constraint|constraints)\b/i,
      /\b(however,|cannot be|does not (?:apply|generalize)|may not)\b/i]
  },
  {
    id: 'conclusions', label: 'Conclusions', query: 'conclusion we conclude in summary overall therefore',
    sections: ['conclusion', 'conclusions', 'summary', 'discussion'],
    cues: [/\b(conclusion|conclusions|in conclusion|we conclude|conclude(?:s|d)? that)\b/i,
      /\b(in summary|to summarize|overall,|therefore,|thus,|taken together)\b/i,
      /\b(suggest(?:s)? that|imply|implies|indicate(?:s)? that|this (?:study|work|paper) (?:shows|demonstrates|confirms))\b/i]
  },
  {
    id: 'citations', label: 'Citations', query: 'citations references according to et al bibliography',
    sections: ['reference', 'references', 'bibliography', 'citation'],
    cues: [/\b(cite|cited|citation|citations|reference|references|bibliography|according to)\b/i,
      /\bet al\.?\b/i,
      /\[\d+(?:[,\s-]+\d+)*\]/,
      /\((?:[A-Z][A-Za-z'-]+(?:\s+et al\.?)?|et al\.?),\s*(?:19|20)\d{2}[a-z]?\)/]
  }
]);

const FIELD_BY_ID = new Map(FIELDS.map((f) => [f.id, f]));
const FIELD_ALIASES = Object.freeze({
  researchObjectives: 'objectives', objective: 'objectives',
  methodology: 'methodologies', experimentalSetup: 'experimentalSetups',
  dataset: 'datasets', mathematicalModel: 'mathematicalModels',
  metric: 'performanceMetrics', metrics: 'performanceMetrics',
  conclusion: 'conclusions', reference: 'citations'
});

const GROUPED_QUERIES = Object.freeze([
  'research objective aim hypothesis introduction assumptions',
  'methodology experimental setup dataset mathematical model approach',
  'results performance metrics evaluation findings',
  'limitations conclusions citations references future work'
]);

const HEADING_RE = /^\s*(?:\d+(?:\.\d+)*\.?\s*)?(abstract|introduction|background|related work|objective|objectives|hypothesis|hypotheses|method|methods|methodology|methodologies|approach|experimental setup|experiment|experiments|setup|data|dataset|datasets|corpus|benchmark|model|models|theory|theoretical framework|formulation|result|results|findings|evaluation|performance|metrics|analysis|discussion|limitation|limitations|future work|conclusion|conclusions|summary|reference|references|bibliography|acknowledgment|acknowledgments)\s*:?\s*$/i;
const CITE_MARK_RE = /(\[\d+\]|\bet al\.?\b|\((?:19|20)\d{2}\))/i;
const DIRECTION_UP_RE = /\b(increase[sd]?|higher|improve[sd]?|improvement|outperform[sed]*|superior|gain(?:s|ed)?|positive|significant(?:ly)?)\b/i;
const DIRECTION_DOWN_RE = /\b(decrease[sd]?|lower|reduce[sd]?|reduction|worse|negative|not significant|no significant|no (?:difference|effect)|fail(?:ed|s)? to)\b/i;
const COMPARATIVE_RE = /\b(outperform[sed]*|improv(?:e|ed|es|ement)|higher than|lower than|greater than|less than|compared (?:to|with)|surpass(?:ed|es)?|state of the art|baseline|faster|reduced|reduction|gain(?:s|ed)?)\b/i;
const METHOD_CUE_RE = /\b(simulation|simulations|experiment|experiments|experimental|survey|case study|qualitative|quantitative|observational|randomi[sz]ed|analytic(?:al)?|numerical|theoretical|interview|field study|laboratory|machine learning|deep learning|bayesian|statistical)\b/i;
const ASSUMPTION_RE = /\b(assum(?:e|es|ed|ption|ptions)|posit|postulate|predict|expect)\b/i;

/* ------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* ------------------------------------------------------------------------- */

function isAborted(signal) {
  return Boolean(signal && signal.aborted);
}

function cancelledError() {
  const err = new Error('Paper comparison cancelled');
  err.name = 'AbortError';
  err.code = C.FAILURE.CANCELLED;
  return err;
}

function assertLive(signal) {
  if (isAborted(signal)) throw cancelledError();
}

function isCancellation(err, signal) {
  return Boolean(err && (err.code === C.FAILURE.CANCELLED || err.name === 'AbortError' || err.code === 'ABORT_ERR')) || isAborted(signal);
}

function unwrap(value) {
  if (value && typeof value === 'object' && value.ok === true && Object.prototype.hasOwnProperty.call(value, 'data')) {
    return value.data;
  }
  return value;
}

function clean(value) {
  return value == null ? '' : String(value).replace(/\s+/g, ' ').trim();
}

function firstText(...values) {
  for (const value of values) {
    const text = clean(value);
    if (text) return text;
  }
  return null;
}

function cloneable(value) {
  try { return JSON.parse(JSON.stringify(value == null ? null : value)); } catch (_) { return null; }
}

function round(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function normalizeLocation(location, documentId) {
  const loc = location && typeof location === 'object' ? location : {};
  const page = loc.page == null ? null : (Number.isFinite(Number(loc.page)) ? Number(loc.page) : null);
  const chapter = firstText(loc.chapter, loc.section) || null;
  return { page, chapter, documentId: firstText(loc.documentId, documentId) || null };
}

function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  const out = [];
  for (let i = 0; i < pages.length && out.length < 400; i++) {
    const raw = typeof pages[i] === 'string' ? pages[i] : (pages[i] && pages[i].text);
    if (raw == null) continue;
    out.push({ page: Number.isFinite(Number(pages[i] && pages[i].page)) ? Number(pages[i].page) : i + 1, text: String(raw) });
  }
  return out;
}

function excerpt(text) {
  const raw = String(text == null ? '' : text).trim();
  return raw.length > MAX_EXCERPT ? raw.slice(0, MAX_EXCERPT) : raw;
}

function tokenSet(value) {
  return new Set(C.tokenize(value));
}

function similarity(a, b) {
  const A = tokenSet(a);
  const B = tokenSet(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const word of A) if (B.has(word)) shared++;
  return shared / (A.size + B.size - shared);
}

function uniqueStrings(values, limit) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const text = clean(value);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Factory                                                                    */
/* ------------------------------------------------------------------------- */

function createPaperComparison({ store, retrieval, evidence, log } = {}) {
  const emit = (message) => {
    try { if (typeof log === 'function') log(`lab comparison: ${message}`); } catch (_) { /* logging is optional */ }
  };

  // Internal-only lookup tables. Never returned to a caller.
  const targetIndex = new Map();

  /* --------------------------- retrieval plumbing ------------------------ */

  async function callRetrieval(method, args, signal, options) {
    if (!retrieval || typeof retrieval[method] !== 'function') return null;
    assertLive(signal);
    const opts = Object.assign({}, options || {});
    if (signal && opts.signal == null) opts.signal = signal;
    try {
      const value = await retrieval[method](...args, opts);
      assertLive(signal);
      return unwrap(value);
    } catch (err) {
      if (isCancellation(err, signal)) throw cancelledError();
      emit(`${method} failed: ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  function newDocument(documentId) {
    return {
      documentId,
      title: null,
      type: 'unknown',
      source: null,
      sourceType: null,
      url: null,
      doi: null,
      identifier: documentId,
      year: null,
      authors: [],
      candidates: [],
      seen: new Set(),
      errors: []
    };
  }

  function noteError(doc, source, err) {
    doc.errors.push({ documentId: doc.documentId, source, message: clean(err && err.message ? err.message : err) || 'retrieval failed' });
  }

  function addCandidate(doc, text, meta) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return;
    const key = raw.slice(0, 160).toLowerCase();
    if (doc.seen.has(key) || doc.candidates.length >= MAX_CANDIDATES_PER_DOC) return;
    doc.seen.add(key);
    doc.candidates.push(Object.assign({
      text: raw,
      page: null,
      chapter: null,
      source: 'text',
      kind: C.EVIDENCE_KIND.PASSAGE,
      metadata: {}
    }, meta || {}));
  }

  function addTextCandidates(doc, text, meta) {
    let chapter = meta && meta.chapter ? clean(meta.chapter) : null;
    const buffer = [];
    const flush = () => {
      const joined = clean(buffer.join(' '));
      buffer.length = 0;
      if (!joined) return;
      for (const sentence of C.splitSentences(joined)) {
        addCandidate(doc, sentence, Object.assign({}, meta, { chapter }));
      }
    };
    for (const line of String(text == null ? '' : text).split(/\n+/)) {
      const heading = line.trim().match(HEADING_RE);
      if (heading) { flush(); chapter = clean(heading[1]); continue; }
      if (line.trim()) buffer.push(line.trim());
      if (buffer.join(' ').length >= 1200) flush();
    }
    flush();
  }

  function adoptMetadata(doc, meta) {
    if (!meta || typeof meta !== 'object') return;
    const title = firstText(meta.title, meta.bookTitle, meta.paperTitle);
    if (title && !doc.title) doc.title = title;
    if (!doc.year) doc.year = firstText(meta.year, meta.publicationYear, meta.publishedAt) || null;
    if (!doc.url) doc.url = firstText(meta.url, meta.sourceUrl, meta.link) || null;
    if (!doc.doi) doc.doi = firstText(meta.doi, meta.DOI) || null;
    if (!doc.authors.length) doc.authors = uniqueStrings(meta.authors, 8);
    if (!doc.source) doc.source = firstText(meta.source, meta.sourceName, meta.provider) || null;
    if (!doc.type || doc.type === 'unknown') {
      const declared = clean(meta.type || meta.docType || meta.kind).toLowerCase();
      if (/book chapter|chapter/.test(declared)) doc.type = 'chapter';
      else if (/book|monograph/.test(declared)) doc.type = 'book';
      else if (/paper|article|preprint/.test(declared)) doc.type = 'paper';
      else if (meta.chapter || meta.chapterTitle) doc.type = 'chapter';
    }
  }

  function identifierMatches(record, identifier) {
    const needle = clean(identifier).toLowerCase().replace(/^(doi:|arxiv:|url:|isbn:)/, '').replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
    if (!needle) return false;
    const haystacks = [record.id, record.identifier, record.doi, record.url, record.title,
      record.metadata && record.metadata.id, record.metadata && record.metadata.doi,
      record.metadata && record.metadata.identifier].map(clean);
    return haystacks.some((value) => {
      const hay = value.toLowerCase();
      if (!hay) return false;
      return hay.includes(needle) || (needle.length >= 8 && hay.includes(needle.replace(/[^a-z0-9]+/g, '')));
    });
  }

  function metadataLine(doc) {
    const parts = [];
    if (doc.title) parts.push(doc.title);
    if (doc.authors.length) parts.push(doc.authors.join(', '));
    if (doc.year) parts.push(`(${doc.year})`);
    if (doc.doi) parts.push(`DOI: ${doc.doi}`);
    else if (doc.url) parts.push(doc.url);
    if (doc.identifier && !parts.some((part) => part.toLowerCase().includes(clean(doc.identifier).toLowerCase()))) parts.push(doc.identifier);
    return parts.join(' ');
  }

  async function loadDocument(documentId, signal, params) {
    const doc = newDocument(documentId);
    assertLive(signal);

    // 1. Whole-document text (books, chapters and locally indexed papers).
    const textResult = await callRetrieval('documentText', [documentId], signal);
    if (textResult && typeof textResult === 'object') {
      if (!doc.title) doc.title = firstText(textResult.title);
      adoptMetadata(doc, textResult.metadata);
      const pages = normalizePages(textResult.pages);
      if (pages.length) {
        for (const page of pages) {
          assertLive(signal);
          addTextCandidates(doc, page.text, { page: page.page, source: 'document-text' });
        }
      } else if (firstText(textResult.text)) {
        addTextCandidates(doc, textResult.text, { source: 'document-text' });
      }
      doc.sourceType = C.SOURCE_TYPE.LIBRARY;
    }

    // 2. Targeted library passages when the full text is absent or too sparse.
    if (doc.candidates.length < 8) {
      for (const query of GROUPED_QUERIES) {
        assertLive(signal);
        const result = await callRetrieval('searchLibrary', [`${documentId} ${query}`], signal, {
          query: `${documentId} ${query}`,
          documentIds: [documentId],
          limit: MAX_PASSAGES_PER_QUERY
        });
        const passages = extractPassages(result);
        for (const passage of passages) {
          assertLive(signal);
          const loc = normalizeLocation(passage.location || passage, documentId);
          addCandidate(doc, firstText(passage.text, passage.snippet, passage.abstract), {
            page: loc.page, chapter: loc.chapter || firstText(passage.chapter),
            source: 'library-passage', kind: C.EVIDENCE_KIND.PASSAGE,
            sourceId: firstText(passage.documentId, passage.sourceId),
            metadata: passage.metadata && typeof passage.metadata === 'object' ? passage.metadata : {}
          });
          adoptMetadata(doc, passage.metadata);
          if (!doc.title) doc.title = firstText(passage.title);
          if (!doc.url) doc.url = firstText(passage.url, passage.metadata && passage.metadata.url);
          if (!doc.source) doc.source = firstText(passage.source, passage.metadata && passage.metadata.source);
          if (!doc.sourceType) doc.sourceType = C.SOURCE_TYPE.LIBRARY;
          if (loc.chapter && doc.type === 'unknown') doc.type = 'chapter';
        }
        if (!passages.length && result && Array.isArray(result.errors) && result.errors.length) {
          noteError(doc, 'library', result.errors[0]);
        }
      }
    }

    // 3. External records for paper identifiers (DOI, arXiv id, title, URL).
    if (doc.candidates.length < 3) {
      const external = await callRetrieval('searchExternal', [documentId], signal, {
        query: documentId, limit: MAX_EXTERNAL_RECORDS
      });
      const records = extractRecords(external);
      const matched = records.filter((record) => identifierMatches(record, documentId)).slice(0, MAX_EXTERNAL_RECORDS);
      for (const record of matched) {
        assertLive(signal);
        adoptMetadata(doc, record);
        adoptMetadata(doc, record.metadata);
        if (!doc.title) doc.title = firstText(record.title);
        if (!doc.url) doc.url = firstText(record.url);
        if (!doc.doi) doc.doi = firstText(record.doi);
        if (!doc.year) doc.year = firstText(record.year);
        if (!doc.authors.length) doc.authors = uniqueStrings(record.authors, 8);
        if (!doc.source) doc.source = firstText(record.source);
        doc.sourceType = C.SOURCE_TYPE.EXTERNAL;
        if (doc.type === 'unknown') doc.type = /book chapter|chapter/i.test(clean(record.type)) ? 'chapter'
          : /book|monograph/i.test(clean(record.type)) ? 'book' : 'paper';
        addCandidate(doc, firstText(record.abstract), {
          source: 'external-abstract', kind: C.EVIDENCE_KIND.ABSTRACT,
          sourceId: firstText(record.id, record.identifier), metadata: record.metadata || {}
        });
        addCandidate(doc, metadataLine(doc), {
          source: 'metadata', kind: C.EVIDENCE_KIND.METADATA,
          sourceId: firstText(record.id, record.identifier), metadata: record.metadata || {}
        });
      }
      if (!matched.length && records.length) noteError(doc, 'external', 'no external record matched the requested identifier');
      if (external && Array.isArray(external.errors) && external.errors.length) noteError(doc, 'external', external.errors[0]);
    }

    if (!doc.title) doc.title = clean(documentId) || 'Untitled document';
    if (doc.type === 'unknown' && doc.candidates.some((candidate) => candidate.chapter)) doc.type = 'chapter';
    targetIndex.set(doc.documentId, {
      title: doc.title, url: doc.url, source: doc.source, type: doc.type,
      sourceType: doc.sourceType, location: { page: null, chapter: null, documentId: doc.documentId }
    });
    return doc;
  }

  function extractPassages(result) {
    if (Array.isArray(result)) return result;
    if (!result || typeof result !== 'object') return [];
    if (Array.isArray(result.passages)) return result.passages;
    if (Array.isArray(result.results)) return result.results;
    return [];
  }

  function extractRecords(result) {
    if (Array.isArray(result)) return result;
    if (!result || typeof result !== 'object') return [];
    if (Array.isArray(result.records)) return result.records;
    if (Array.isArray(result.results)) return result.results;
    return [];
  }

  /* ------------------------ evidence construction ------------------------ */

  function evidenceFor(doc, field, candidate, evidenceId) {
    const location = normalizeLocation(candidate.location || candidate, doc.documentId);
    const kind = candidate.kind || C.EVIDENCE_KIND.PASSAGE;
    const value = excerpt(candidate.text);
    return {
      id: evidenceId,
      key: C.evidenceKey({ documentId: doc.documentId, quote: candidate.text, field: field.id }),
      kind,
      sourceType: doc.sourceType || C.SOURCE_TYPE.LIBRARY,
      sourceId: candidate.sourceId || doc.documentId,
      documentId: doc.documentId,
      title: doc.title || '',
      year: doc.year,
      url: doc.url,
      doi: doc.doi,
      identifier: doc.identifier,
      location,
      quote: kind === C.EVIDENCE_KIND.PASSAGE ? value : null,
      abstract: kind === C.EVIDENCE_KIND.ABSTRACT ? value : null,
      analysis: `Extracted ${field.label} from retrieved ${candidate.source || 'source'} text; no inference was added to the value.`,
      metadata: Object.assign({ field: field.id, extractionSource: candidate.source },
        candidate.metadata && typeof candidate.metadata === 'object' ? candidate.metadata : {}),
      score: round(candidate.score || 0)
    };
  }

  function storeEvidence(item) {
    if (!store || typeof store.addEvidence !== 'function') return item;
    try {
      const saved = unwrap(store.addEvidence(item));
      return saved && typeof saved === 'object' && saved.id ? Object.assign({}, item, saved) : item;
    } catch (err) {
      emit(`evidence write failed for ${item.id}: ${err && err.message ? err.message : err}`);
      return item;
    }
  }

  async function collectBuilderEvidence(params, docs, signal) {
    if (!evidence || typeof evidence.collect !== 'function') return [];
    assertLive(signal);
    try {
      const result = await evidence.collect({
        sessionId: params.sessionId || null,
        agentId: params.agentId || null,
        question: `Compare: ${docs.map((doc) => doc.documentId).join(', ')}`,
        terms: uniqueStrings(FIELDS.map((field) => field.query), 20),
        documentIds: docs.map((doc) => doc.documentId),
        sources: params.sources || null,
        limit: 24,
        signal
      });
      const payload = unwrap(result) || {};
      const items = Array.isArray(payload) ? payload
        : Array.isArray(payload.evidence) ? payload.evidence : [];
      const byId = new Map(docs.map((doc) => [doc.documentId, doc]));
      for (const item of items) {
        assertLive(signal);
        if (!item || typeof item !== 'object') continue;
        const doc = byId.get(firstText(item.documentId, item.sourceId));
        const text = firstText(item.quote, item.abstract);
        if (doc && text && doc.candidates.length < MAX_CANDIDATES_PER_DOC) {
          addCandidate(doc, text, {
            source: 'evidence-builder',
            kind: item.kind || (item.quote ? C.EVIDENCE_KIND.PASSAGE : C.EVIDENCE_KIND.ABSTRACT),
            sourceId: item.sourceId || doc.documentId,
            location: item.location,
            metadata: item.metadata || {},
            evidenceId: item.id
          });
        }
      }
      return items.filter((item) => item && item.id);
    } catch (err) {
      if (isCancellation(err, signal)) throw cancelledError();
      emit(`evidence collect failed: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  async function builderConflicts(items, signal) {
    if (!evidence || typeof evidence.conflicts !== 'function' || !items.length) return [];
    assertLive(signal);
    try {
      const result = await evidence.conflicts(items);
      const payload = unwrap(result);
      if (Array.isArray(payload)) return payload;
      if (payload && Array.isArray(payload.conflicts)) return payload.conflicts;
      return [];
    } catch (err) {
      if (isCancellation(err, signal)) throw cancelledError();
      emit(`evidence conflicts failed: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  /* --------------------------- field extraction -------------------------- */

  function scoreCandidate(candidate, field) {
    const text = candidate.text;
    if (!text) return 0;
    if (candidate.source === 'metadata') return field.id === 'citations' ? 2 : 0;
    let hits = 0;
    for (const cue of field.cues) if (cue.test(text)) hits++;
    if (!hits) return 0;
    let score = hits * 2;
    const length = text.length;
    if (length >= 30 && length <= 420) score += 2;
    else if (length < 18 || length > 700) score -= 1;
    const chapter = clean(candidate.chapter).toLowerCase();
    if (chapter && field.sections.some((section) => chapter === section || chapter.includes(section))) score += 3;
    if (candidate.source === 'document-text') score += 0.5;
    if (field.id === 'performanceMetrics' && /\d/.test(text)) score += 1;
    if (field.id === 'citations' && CITE_MARK_RE.test(text)) score += 2;
    if (field.id === 'hypotheses' && ASSUMPTION_RE.test(text)) score += 1;
    return score;
  }

  function notFound(doc, reason) {
    return {
      value: null,
      reason,
      evidenceId: null,
      location: { page: null, chapter: null, documentId: doc.documentId },
      source: null
    };
  }

  function extractFields(doc, evidenceById) {
    const extracted = {};
    for (const field of FIELDS) {
      let best = null;
      for (const candidate of doc.candidates) {
        const score = scoreCandidate(candidate, field);
        if (!best || score > best.score) best = { candidate, score };
      }
      if (!best || best.score < MIN_FIELD_SCORE) {
        extracted[field.id] = notFound(doc, doc.candidates.length
          ? 'no retrieved sentence matched this field'
          : 'no retrieved text or metadata was available for this document');
        continue;
      }
      best.candidate.score = best.score;
      const evidenceId = best.candidate.evidenceId || C.id('ev', `${doc.documentId}|${field.id}`);
      const item = storeEvidence(evidenceFor(doc, field, best.candidate, evidenceId));
      evidenceById.set(item.id, { documentId: doc.documentId, field: field.id, item });
      extracted[field.id] = {
        value: excerpt(best.candidate.text),
        evidenceId: item.id,
        location: item.location,
        source: best.candidate.source,
        score: round(best.score),
        citations: [item.id]
      };
    }
    return extracted;
  }

  /* ------------------------------ observations --------------------------- */

  function observation(kind, category, statement, documentIds, citations, extra) {
    return Object.assign({
      id: C.id('obs', `${kind}:${documentIds.join('|')}:${citations.join('|')}`),
      kind,
      category,
      statement: clean(statement),
      documentIds: uniqueStrings(documentIds, 12),
      citations: uniqueStrings(citations, 24),
      evidence: uniqueStrings(citations, 24)
    }, extra || {});
  }

  function valueOf(extracted, documentId, fieldId) {
    const entry = extracted[documentId] && extracted[documentId][fieldId];
    return entry && entry.value ? entry.value : null;
  }

  function evidenceOf(extracted, documentId, fieldId) {
    const entry = extracted[documentId] && extracted[documentId][fieldId];
    return entry && entry.evidenceId ? entry.evidenceId : null;
  }

  function buildObservations(docs, extracted, conflicts, years) {
    const kinds = {
      agreement: [], disagreement: [], 'methodological-difference': [],
      'conflicting-result': [], 'different-assumptions': [], improvement: []
    };
    const push = (kind, category, args, extra) => {
      if (kinds[kind].length >= MAX_OBSERVATIONS_PER_KIND) return;
      kinds[kind].push(observation(kind, category, args.statement, args.documentIds, args.citations, extra));
    };
    const titled = (doc) => doc.title || doc.documentId;

    // Mechanical field-by-field agreement / disagreement from real excerpts.
    for (const field of FIELDS) {
      for (let i = 0; i < docs.length; i++) {
        for (let j = i + 1; j < docs.length; j++) {
          const a = docs[i], b = docs[j];
          const left = valueOf(extracted, a.documentId, field.id);
          const right = valueOf(extracted, b.documentId, field.id);
          if (!left || !right) continue;
          const score = similarity(left, right);
          const citations = [evidenceOf(extracted, a.documentId, field.id), evidenceOf(extracted, b.documentId, field.id)].filter(Boolean);
          const pair = [a.documentId, b.documentId];
          if (score >= AGREEMENT_AT) {
            push('agreement', 'agreement', {
              statement: `The retrieved ${field.label.toLowerCase()} text in ${titled(a)} and ${titled(b)} overlaps substantially (${round(score)} token similarity).`,
              documentIds: pair, citations
            }, { field: field.id, similarity: round(score) });
          } else if (score <= DISAGREEMENT_BELOW) {
            push('disagreement', 'disagreement', {
              statement: `The retrieved ${field.label.toLowerCase()} text in ${titled(a)} and ${titled(b)} shares little wording (${round(score)} token similarity); read both excerpts before treating them as the same claim.`,
              documentIds: pair, citations
            }, { field: field.id, similarity: round(score) });
          }
        }
      }
    }

    // Method differences from deterministic method cues, not from a model.
    for (let i = 0; i < docs.length; i++) {
      for (let j = i + 1; j < docs.length; j++) {
        const a = docs[i], b = docs[j];
        const left = valueOf(extracted, a.documentId, 'methodologies');
        const right = valueOf(extracted, b.documentId, 'methodologies');
        if (!left || !right) continue;
        const cuesA = uniqueStrings(left.match(METHOD_CUE_RE) ? left.match(new RegExp(METHOD_CUE_RE.source, 'gi')) : [], 6);
        const cuesB = uniqueStrings(right.match(METHOD_CUE_RE) ? right.match(new RegExp(METHOD_CUE_RE.source, 'gi')) : [], 6);
        const different = cuesA.filter((cue) => !cuesB.some((other) => other.toLowerCase() === cue.toLowerCase()));
        const otherDifferent = cuesB.filter((cue) => !cuesA.some((other) => other.toLowerCase() === cue.toLowerCase()));
        if (!different.length && !otherDifferent.length) continue;
        const citations = [evidenceOf(extracted, a.documentId, 'methodologies'), evidenceOf(extracted, b.documentId, 'methodologies')].filter(Boolean);
        push('methodological-difference', 'methodologicalDifferences', {
          statement: `Method cues differ: ${titled(a)} mentions ${different.join(', ') || 'no distinct cue'}; ${titled(b)} mentions ${otherDifferent.join(', ') || 'no distinct cue'}.`,
          documentIds: [a.documentId, b.documentId], citations
        }, { cuesA, cuesB });
      }
    }

    // Different assumptions: cue-bearing hypothesis excerpts that do not align.
    for (let i = 0; i < docs.length; i++) {
      for (let j = i + 1; j < docs.length; j++) {
        const a = docs[i], b = docs[j];
        const left = valueOf(extracted, a.documentId, 'hypotheses');
        const right = valueOf(extracted, b.documentId, 'hypotheses');
        if (!left || !right) continue;
        const hasCue = ASSUMPTION_RE.test(left) || ASSUMPTION_RE.test(right);
        const score = similarity(left, right);
        if (!hasCue || score >= AGREEMENT_AT) continue;
        const citations = [evidenceOf(extracted, a.documentId, 'hypotheses'), evidenceOf(extracted, b.documentId, 'hypotheses')].filter(Boolean);
        push('different-assumptions', 'differentAssumptions', {
          statement: `The retrieved hypothesis/assumption excerpts of ${titled(a)} and ${titled(b)} state different premises (${round(score)} token similarity).`,
          documentIds: [a.documentId, b.documentId], citations
        }, { similarity: round(score) });
      }
    }

    // Conflicting results: evidence.conflicts plus opposing directional cues.
    const evidenceIndexFor = (entry, id) => conflictLookup.get(id) || null;
    for (const conflict of conflicts) {
      if (!conflict || typeof conflict !== 'object') continue;
      const ids = Array.isArray(conflict.evidence) ? conflict.evidence : [conflict.a, conflict.b];
      const ends = ids.map((id) => evidenceIndexFor(conflict, id));
      const resolved = ends.filter(Boolean);
      if (resolved.length < 2) continue;
      const first = resolved[0], second = resolved[1];
      if (first.documentId === second.documentId) continue;
      const relevant = ['results', 'performanceMetrics', 'hypotheses', 'conclusions'];
      if (!relevant.includes(first.field) && !relevant.includes(second.field)) continue;
      const citations = ids.filter((id) => typeof id === 'string');
      push('conflicting-result', 'conflictingResults', {
        statement: `Evidence from ${titledById(docs, first.documentId)} (${first.field}) and ${titledById(docs, second.documentId)} (${second.field}) was flagged as conflicting${conflict.reason ? `: ${clean(conflict.reason)}` : '.'}`,
        documentIds: [first.documentId, second.documentId], citations
      }, { source: 'evidence.conflicts', fields: [first.field, second.field] });
    }

    const directionOf = (text) => {
      const negated = /\b(?:not|no|non|without)\s+(?:statistically\s+)?(?:significant|significantly|improvement|increase|difference|effect)\b/i.test(text);
      return { up: DIRECTION_UP_RE.test(text) && !negated, down: DIRECTION_DOWN_RE.test(text) };
    };

    for (let i = 0; i < docs.length; i++) {
      for (let j = i + 1; j < docs.length; j++) {
        const a = docs[i], b = docs[j];
        for (const fieldId of ['results', 'performanceMetrics']) {
          const left = valueOf(extracted, a.documentId, fieldId);
          const right = valueOf(extracted, b.documentId, fieldId);
          if (!left || !right) continue;
          const leftDir = directionOf(left), rightDir = directionOf(right);
          if (!((leftDir.up && rightDir.down) || (leftDir.down && rightDir.up))) continue;
          const citations = [evidenceOf(extracted, a.documentId, fieldId), evidenceOf(extracted, b.documentId, fieldId)].filter(Boolean);
          push('conflicting-result', 'conflictingResults', {
            statement: `Reported directions differ in the retrieved ${FIELD_BY_ID.get(fieldId).label.toLowerCase()} text: ${titled(a)} states "${excerpt(left)}" while ${titled(b)} states "${excerpt(right)}".`,
            documentIds: [a.documentId, b.documentId], citations
          }, { source: 'directional-cues', field: fieldId });
        }
      }
    }

    // Improvements: only when a comparative cue is actually present in retrieved
    // text; earlier work is identified by retrieved year metadata when available.
    for (const doc of docs) {
      for (const fieldId of ['results', 'performanceMetrics']) {
        const value = valueOf(extracted, doc.documentId, fieldId);
        if (!value || !COMPARATIVE_RE.test(value)) continue;
        const ownYear = Number(years.get(doc.documentId));
        const earlier = docs.filter((other) => {
          if (other.documentId === doc.documentId) return false;
          const year = Number(years.get(other.documentId));
          return Number.isFinite(ownYear) && Number.isFinite(year) && year < ownYear;
        });
        const suffix = earlier.length
          ? ` relative to earlier selected work (${earlier.map((other) => titled(other)).join(', ')})`
          : ' relative to prior approaches';
        const citations = [evidenceOf(extracted, doc.documentId, fieldId)].filter(Boolean);
        push('improvement', 'improvements', {
          statement: `${titled(doc)} reports an improvement${suffix}: "${excerpt(value)}".`,
          documentIds: [doc.documentId].concat(earlier.map((other) => other.documentId)), citations
        }, { field: fieldId });
      }
    }

    return {
      observations: Object.keys(kinds).reduce((out, key) => out.concat(kinds[key]), []),
      agreement: kinds.agreement,
      disagreement: kinds.disagreement,
      methodologicalDifferences: kinds['methodological-difference'],
      conflictingResults: kinds['conflicting-result'],
      differentAssumptions: kinds['different-assumptions'],
      improvements: kinds.improvement
    };
  }

  const conflictLookup = new Map();

  function titledById(docs, documentId) {
    const doc = docs.find((item) => item.documentId === documentId);
    return doc ? (doc.title || doc.documentId) : documentId;
  }

  /* --------------------------- table and content ------------------------- */

  function buildTable(docs, extracted) {
    const columns = docs.map((doc) => {
      const target = targetIndex.get(doc.documentId) || {};
      return {
        documentId: doc.documentId,
        title: doc.title,
        type: doc.type,
        source: doc.source || null,
        sourceType: doc.sourceType || null,
        year: doc.year,
        authors: doc.authors.slice(0, 8),
        doi: doc.doi,
        url: doc.url,
        identifier: doc.identifier,
        evidenceCount: FIELDS.filter((field) => valueOf(extracted, doc.documentId, field.id)).length
      };
    });
    const rows = FIELDS.map((field) => ({
      field: field.id,
      label: field.label,
      cells: docs.map((doc) => {
        const entry = extracted[doc.documentId][field.id];
        return {
          documentId: doc.documentId,
          value: entry.value,
          evidenceId: entry.evidenceId,
          location: entry.location,
          reason: entry.reason || null
        };
      })
    }));
    return { columns, rows };
  }

  function renderMarkdown(result) {
    const lines = [
      `# Comparison: ${result.title}`,
      '',
      `Generated ${result.createdAt} from retrieved document text only. Every cell below cites the evidence row that holds the exact retrieved excerpt; a dash means the field was not found in the retrieved text.`,
      '',
      '## Documents'
    ];
    for (const column of result.columns) {
      lines.push(`- ${column.title} (${column.documentId}, ${column.type}${column.year ? `, ${column.year}` : ''})`);
    }
    lines.push('', '## Comparison table', '| Field | ' + result.columns.map((c) => c.title).join(' | ') + ' |',
      '| --- | ' + result.columns.map(() => '---').join(' | ') + ' |');
    for (const row of result.rows) {
      const cells = row.cells.map((cell) => (cell.value ? clean(excerpt(cell.value)).slice(0, 160) : '—'));
      lines.push(`| ${row.label} | ${cells.join(' | ')} |`);
    }
    lines.push('', '## Observations');
    if (!result.observations.length) lines.push('- No relational observation was supported by the retrieved text.');
    for (const item of result.observations) {
      lines.push(`- [${item.kind}] ${item.statement} (evidence: ${item.citations.join(', ') || 'none'})`);
    }
    if (result.errors.length) {
      lines.push('', '## Retrieval errors');
      for (const error of result.errors) lines.push(`- ${error.documentId} / ${error.source}: ${error.message}`);
    }
    lines.push('', '## Caveats', '- Values are excerpts of retrieved text, not model-written summaries.',
      '- Missing fields were not found in the retrieved text; they are not negative findings.',
      '- Observations are deterministic comparisons of those excerpts and may need human review.');
    return lines.join('\n');
  }

  /* ------------------------------ navigation ----------------------------- */

  function openTarget(documentId, location) {
    const idValue = clean(documentId);
    const info = targetIndex.get(idValue) || {};
    const loc = normalizeLocation(location || info.location, idValue);
    return cloneable({
      documentId: idValue,
      channel: 'openDocument',
      ipcChannel: 'document:open',
      url: info.url || null,
      title: info.title || null,
      source: info.source || null,
      type: info.type || 'unknown',
      location: loc,
      payload: {
        id: idValue,
        documentId: idValue,
        url: info.url || null,
        title: info.title || null,
        source: info.source || null,
        page: loc.page,
        chapter: loc.chapter
      },
      found: Boolean(info.title || info.url)
    });
  }

  /* -------------------------------- compare ------------------------------ */

  async function compare(params = {}) {
    const input = params && typeof params === 'object' ? params : {};
    const signal = input.signal || null;
    assertLive(signal);

    const ids = uniqueStrings(input.documentIds || input.documents || input.ids, MAX_DOCUMENTS);
    const createdAt = C.nowIso();
    const generatedId = C.id('comparison', ids.join(','));

    const docs = [];
    for (const documentId of ids) {
      assertLive(signal);
      docs.push(await loadDocument(documentId, signal, input));
    }

    const builderItems = await collectBuilderEvidence(input, docs, signal);
    const evidenceById = new Map();
    for (const item of builderItems) {
      if (item && item.id) evidenceById.set(item.id, { documentId: firstText(item.documentId, item.sourceId), field: null, item });
    }

    conflictLookup.clear();
    const extracted = {};
    for (const doc of docs) {
      assertLive(signal);
      extracted[doc.documentId] = extractFields(doc, evidenceById);
      for (const field of FIELDS) {
        const entry = extracted[doc.documentId][field.id];
        if (entry.evidenceId) conflictLookup.set(entry.evidenceId, { documentId: doc.documentId, field: field.id });
      }
    }

    for (const item of builderItems) {
      if (!item || !item.id || conflictLookup.has(item.id)) continue;
      const documentId = firstText(item.documentId, item.sourceId);
      if (documentId) conflictLookup.set(item.id, { documentId, field: null });
    }

    const allEvidence = Array.from(evidenceById.values()).map((entry) => entry.item);
    const conflicts = await builderConflicts(allEvidence, signal);

    const years = new Map(docs.map((doc) => [doc.documentId, doc.year]));
    const relations = buildObservations(docs, extracted, conflicts, years);
    const { columns, rows } = buildTable(docs, extracted);
    const allErrors = docs.reduce((out, doc) => out.concat(doc.errors), []);
    const evidenceIds = uniqueStrings(
      FIELDS.reduce((out, field) => out.concat(docs.map((doc) => evidenceOf(extracted, doc.documentId, field.id))), []),
      200
    );
    const caveats = [];
    if (!docs.length) caveats.push('no-documents-selected');
    if (!evidenceIds.length) caveats.push('no-retrieved-text');
    if (docs.length < 2) caveats.push('fewer-than-two-documents');
    if (FIELDS.some((field) => docs.some((doc) => !valueOf(extracted, doc.documentId, field.id)))) caveats.push('some-fields-not-retrieved');
    if (allErrors.some((error) => error.source === 'external')) caveats.push('external-retrieval-incomplete');
    if (ids.length < uniqueStrings(input.documentIds || input.documents || input.ids, MAX_DOCUMENTS + 100).length) caveats.push('document-limit-reached');

    const title = clean(input.title) || (docs.length ? `Comparison: ${docs.map((doc) => doc.title).join(' vs ')}` : 'Empty comparison');
    const openTargets = {};
    for (const doc of docs) openTargets[doc.documentId] = openTarget(doc.documentId, null);

    const result = {
      id: generatedId,
      createdAt,
      title,
      format: 'comparison',
      documentIds: ids,
      columns,
      rows,
      extracted,
      observations: relations.observations,
      agreement: relations.agreement,
      disagreement: relations.disagreement,
      methodologicalDifferences: relations.methodologicalDifferences,
      conflictingResults: relations.conflictingResults,
      differentAssumptions: relations.differentAssumptions,
      improvements: relations.improvements,
      openTargets,
      evidence: evidenceIds,
      citations: evidenceIds,
      evidenceItems: allEvidence,
      errors: allErrors,
      caveats,
      offline: allErrors.length > 0,
      extraction: {
        method: 'deterministic-cue-extraction',
        sources: uniqueStrings(docs.map((doc) => doc.sourceType || doc.source).filter(Boolean), 8),
        fields: FIELDS.map((field) => field.id),
        fieldAliases: FIELD_ALIASES,
        note: 'Values are exact excerpts of retrieved text; missing fields carry a reason and no value.'
      }
    };

    assertLive(signal);
    let report = null;
    try {
      if (store && typeof store.createReport === 'function') {
        report = unwrap(store.createReport({
          id: result.id,
          projectId: input.projectId || null,
          sessionId: input.sessionId || null,
          title: result.title,
          format: 'comparison',
          content: renderMarkdown(result),
          payload: cloneable(result)
        }));
      }
    } catch (err) {
      if (isCancellation(err, signal)) throw cancelledError();
      emit(`report write failed: ${err && err.message ? err.message : err}`);
      result.errors.push({ documentId: null, source: 'store', message: clean(err && err.message) || 'report write failed' });
    }

    if (report && typeof report === 'object') {
      result.id = report.id || result.id;
      result.createdAt = report.createdAt || result.createdAt;
      result.updatedAt = report.updatedAt || result.createdAt;
      result.reportId = report.id || result.id;
    } else {
      result.updatedAt = result.createdAt;
      result.reportId = null;
    }
    result.persisted = Boolean(report && report.id);
    result.evidence = uniqueStrings(result.evidence, 200);
    result.citations = result.evidence.slice();

    emit(`compared ${docs.length} document(s), ${result.evidence.length} evidence item(s), ${relations.observations.length} observation(s)`);
    return cloneable(result);
  }

  /* ------------------------------- get / list ---------------------------- */

  async function get(params = {}) {
    const input = params && typeof params === 'object' ? params : {};
    const signal = input.signal || null;
    assertLive(signal);
    const idValue = typeof params === 'string' || typeof params === 'number' ? params : (input.id || input.reportId);
    if (!idValue || !store || typeof store.getReport !== 'function') return null;
    const row = unwrap(store.getReport(idValue));
    if (!row || typeof row !== 'object') return null;
    const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
    return cloneable(Object.assign({}, payload, {
      id: row.id || payload.id,
      reportId: row.id || payload.id,
      createdAt: row.createdAt || payload.createdAt || null,
      updatedAt: row.updatedAt || row.createdAt || null,
      title: row.title || payload.title || 'Untitled comparison',
      format: row.format || 'comparison',
      content: row.content || '',
      evidence: Array.isArray(payload.evidence) ? payload.evidence : [],
      persisted: true
    }));
  }

  async function list(params = {}) {
    const input = params && typeof params === 'object' ? params : {};
    const signal = input.signal || null;
    assertLive(signal);
    if (!store || typeof store.listReports !== 'function') return [];
    const rows = unwrap(store.listReports({
      projectId: input.projectId || null,
      limit: input.limit || 100
    }));
    if (!Array.isArray(rows)) return [];
    return cloneable(rows.filter((row) => row && row.format === 'comparison').map((row) => {
      const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
      return {
        id: row.id,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt || row.createdAt,
        title: row.title || payload.title || 'Untitled comparison',
        format: 'comparison',
        documentIds: Array.isArray(payload.documentIds) ? payload.documentIds : [],
        evidence: Array.isArray(payload.evidence) ? payload.evidence : [],
        citations: Array.isArray(payload.evidence) ? payload.evidence : [],
        observationCount: Array.isArray(payload.observations) ? payload.observations.length : 0,
        offline: Boolean(payload.offline),
        persisted: true
      };
    }));
  }

  return { compare, get, list, openTarget };
}

module.exports = { createPaperComparison, FIELDS, FIELD_IDS: FIELDS.map((field) => field.id), FIELD_ALIASES };
