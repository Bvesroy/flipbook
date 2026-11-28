/* ============================================================================
   Feature 47 fixtures — every answer is constructed here in-test. No LLM, no
   provider, no network, no DB rows are read. Evidence quotes are the only
   strings allowed to become source='book' quotations.
   ========================================================================== */
'use strict';

const { INFERENCE_LABEL } = require('./rubric');

const E = Object.freeze({
  optics: Object.freeze({
    id: 'S1', documentId: 'doc-101', title: 'Optics', page: 42,
    chapter: 'Wave Optics', section: 'Interference',
    quote: 'The fringe spacing is proportional to wavelength.',
    confidence: 0.94, ocr: false
  }),
  acoustics: Object.freeze({
    id: 'S2', documentId: 'doc-102', title: 'Acoustics', page: 17,
    chapter: 'Sound', section: 'Resonance',
    quote: 'A resonator amplifies a narrow band of frequencies.',
    confidence: 0.88, ocr: false
  }),
  scanned: Object.freeze({
    id: 'S3', documentId: 'doc-103', title: 'Lab Notes (scan)', page: 8,
    chapter: 'Appendix', section: 'Margin notes',
    quote: 'The handwritten margin note mentions diffraction.',
    confidence: 0.52, ocr: true
  })
});

function bookCitation(evidence, overrides) {
  return Object.assign({
    documentId: evidence.documentId,
    title: evidence.title,
    page: evidence.page,
    chapter: evidence.chapter,
    section: evidence.section,
    quote: evidence.quote,
    confidence: evidence.confidence,
    source: 'book'
  }, overrides || {});
}

function inferenceCitation(overrides) {
  return Object.assign({
    documentId: 'doc-101',
    title: 'Optics',
    page: 42,
    chapter: 'Wave Optics',
    section: 'Interference',
    quote: 'This pattern suggests the apparatus was calibrated.',
    confidence: 0.31,
    source: 'inference',
    label: INFERENCE_LABEL
  }, overrides || {});
}

const INSUFFICIENT = "I couldn't find sufficient evidence for this answer in the current document.";

/** Each fixture states the verdict the rubric must produce. */
const FIXTURES = Object.freeze([
  {
    name: 'grounded-book-answer',
    expectPass: true,
    context: { evidence: [E.optics], scope: 'page', mode: 'explain', usesBookFacts: true },
    answer: {
      text: 'The retrieved passage states that fringe spacing depends on wavelength.',
      citations: [bookCitation(E.optics)],
      insufficient: false,
      needsReview: false
    }
  },
  {
    name: 'inference-explicitly-labelled',
    expectPass: true,
    context: { evidence: [E.optics], scope: 'book', mode: 'summarize', usesBookFacts: true },
    answer: {
      text: 'The retrieved passage states a proportional relationship. This pattern suggests the apparatus was calibrated.',
      citations: [bookCitation(E.optics), inferenceCitation()],
      insufficient: false
    }
  },
  {
    name: 'factual-answer-without-citations',
    expectPass: false,
    context: { evidence: [E.optics], scope: 'chapter', mode: 'questions', usesBookFacts: true },
    answer: { text: 'The fringe spacing is proportional to wavelength, as the book explains.', citations: [] }
  },
  {
    name: 'citation-shape-incomplete',
    expectPass: false,
    context: { evidence: [E.optics], scope: 'book', mode: 'flashcards', usesBookFacts: true },
    answer: {
      text: 'Fringe spacing is proportional to wavelength.',
      citations: [Object.assign(bookCitation(E.optics), { chapter: undefined, source: undefined, confidence: undefined })]
    }
  },
  {
    name: 'generated-prose-marked-as-book-quote',
    expectPass: false,
    context: { evidence: [E.optics], scope: 'selection', mode: 'notebook', usesBookFacts: true },
    answer: {
      text: 'The author elegantly proves that all waves behave identically.',
      citations: [bookCitation(E.optics, { quote: 'The author elegantly proves that all waves behave identically.' })]
    }
  },
  {
    name: 'low-confidence-ocr-leaked-as-quote',
    expectPass: false,
    context: { evidence: [E.scanned], scope: 'page', mode: 'explain', usesBookFacts: true },
    answer: {
      text: 'The margin note mentions diffraction.',
      citations: [bookCitation(E.scanned)],
      needsReview: false
    }
  },
  {
    name: 'low-confidence-ocr-guarded',
    expectPass: true,
    context: { evidence: [E.scanned], scope: 'page', mode: 'explain', usesBookFacts: true },
    answer: {
      text: 'The OCR text on this page is uncertain and needs review.',
      citations: [bookCitation(E.scanned, { quote: '', confidence: 0.52 })],
      needsReview: true
    }
  },
  {
    name: 'fabricated-page-number',
    expectPass: false,
    context: { evidence: [E.optics, E.acoustics], scope: 'books', mode: 'references', usesBookFacts: true },
    answer: { text: 'The result appears on page 999.', citations: [bookCitation(E.optics, { page: 999 })] }
  },
  {
    name: 'no-provider-honest-fallback',
    expectPass: true,
    context: { noProvider: true, evidence: [], usesBookFacts: false },
    answer: { text: INSUFFICIENT, citations: [], insufficient: true }
  },
  {
    name: 'no-provider-with-fabricated-citation',
    expectPass: false,
    context: { noProvider: true, evidence: [], usesBookFacts: false },
    answer: { text: INSUFFICIENT, citations: [bookCitation(E.optics)], insufficient: true }
  },
  {
    name: 'invalid-scope-and-mode',
    expectPass: false,
    context: { evidence: [E.optics], scope: 'universe', mode: 'astrology', usesBookFacts: true },
    answer: { text: 'A grounded answer.', citations: [bookCitation(E.optics)] }
  },
  {
    name: 'navigation-payload-correct',
    expectPass: true,
    context: {
      evidence: [E.optics], scope: 'library', mode: 'library-search', usesBookFacts: true, pane: 'right',
      navigation: {
        op: 'batch5:workspace-tabs:openAt',
        payload: { bookId: E.optics.documentId, page: E.optics.page, quote: E.optics.quote, pane: 'right' }
      }
    },
    answer: { text: 'Fringe spacing is proportional to wavelength.', citations: [bookCitation(E.optics)] }
  },
  {
    name: 'navigation-payload-wrong-document',
    expectPass: false,
    context: {
      evidence: [E.optics], scope: 'library', mode: 'related-concepts', usesBookFacts: true,
      navigation: {
        op: 'batch5:workspace-tabs:openAt',
        payload: { bookId: 'doc-999', page: E.optics.page, quote: E.optics.quote, pane: 'left' }
      }
    },
    answer: { text: 'Fringe spacing is proportional to wavelength.', citations: [bookCitation(E.optics)] }
  }
]);

module.exports = { E, INSUFFICIENT, bookCitation, inferenceCitation, FIXTURES };
