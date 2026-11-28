/* ============================================================================
   Batch 5 / Feature 47 — deterministic citation rubric (test-side oracle).

   This file is an EVALUATION INSTRUMENT, not an implementation of the feature.
   It encodes the source-grounding rules from docs/batch5/CONTRACT.md §6 plus
   the scope/mode/navigation rules from §5 and §9 into pure, reproducible
   checks. Fixture answers are constructed in fixtures.js; no LLM, network,
   Electron or DOM is involved.

   Pass criterion: every applicable check must pass (failures.length === 0).
   `score` is the number of passing applicable checks; `max` is how many were
   applicable to that fixture. Checks that do not apply are neither passed nor
   failed — they are reported as `applicable: false`.
   ========================================================================== */
'use strict';

const CITATION_FIELDS = Object.freeze([
  'documentId', 'title', 'page', 'chapter', 'section', 'quote', 'confidence', 'source'
]);

const CITATION_SOURCES = Object.freeze(['book', 'inference']);

const INFERENCE_LABEL = 'Inference — not a book quotation';

const SCOPES = Object.freeze(['selection', 'page', 'chapter', 'book', 'books', 'library']);

/** The contract says "ten modes" without enumerating the wire strings. These
 *  ten semantic intents come from §9/§45; aliases cover the naming variants a
 *  compliant implementation may choose. One accepted alias per intent = one
 *  accepted mode. */
const MODE_GROUPS = Object.freeze([
  { id: 'explain', aliases: ['explain', 'explanation'] },
  { id: 'summarize', aliases: ['summarize', 'summarise', 'summary'] },
  { id: 'questions', aliases: ['questions', 'question', 'quiz'] },
  { id: 'flashcards', aliases: ['flashcards', 'flashcard', 'flash-card'] },
  { id: 'notebook', aliases: ['notebook', 'note'] },
  { id: 'course', aliases: ['course', 'course-module'] },
  { id: 'references', aliases: ['references', 'reference', 'citations'] },
  { id: 'library-search', aliases: ['library-search', 'library_search', 'librarySearch', 'search'] },
  { id: 'related-concepts', aliases: ['related-concepts', 'related_concepts', 'relatedConcepts', 'related'] },
  { id: 'similar-explanations', aliases: ['similar-explanations', 'similar_explanations', 'similarExplanations', 'similar'] }
]);

const OPEN_AT_OP = 'batch5:workspace-tabs:openAt';
const OCR_MIN_CONFIDENCE = 0.7;

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj || {}, key);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function norm(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().toLowerCase();
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function citationsOf(answer) {
  if (!isObject(answer)) return [];
  if (Array.isArray(answer.citations)) return answer.citations;
  if (Array.isArray(answer.citation)) return answer.citation;
  return [];
}

function textOf(answer) {
  if (!isObject(answer)) return '';
  for (const key of ['text', 'answer', 'content']) {
    if (typeof answer[key] === 'string') return answer[key];
  }
  return '';
}

function modeId(mode) {
  const key = norm(mode).replace(/[\s_]+/g, '-');
  for (const group of MODE_GROUPS) {
    if (group.aliases.some((alias) => norm(alias).replace(/[\s_]+/g, '-') === key)) return group.id;
  }
  return null;
}

/** Build the navigation payload the renderer must send when a citation chip is
 *  clicked (CONTRACT.md §5). No mutation of the citation. */
function buildNavigation(citation, pane) {
  return {
    op: OPEN_AT_OP,
    payload: {
      bookId: citation.documentId,
      page: citation.page,
      quote: citation.quote,
      pane: pane || 'left'
    }
  };
}

function navigationValid(nav, citation) {
  if (!isObject(nav) || nav.op !== OPEN_AT_OP || !isObject(nav.payload)) return false;
  const p = nav.payload;
  return (
    p.bookId === citation.documentId &&
    p.page === citation.page &&
    Number.isInteger(p.page) && p.page >= 1 &&
    p.quote === citation.quote &&
    typeof p.quote === 'string' &&
    typeof p.pane === 'string' && p.pane.length > 0
  );
}

function check(id, label, applicable, pass, detail) {
  return { id, label, applicable: Boolean(applicable), pass: Boolean(pass), detail: detail || '' };
}

/**
 * @param {Object} answer fixture answer (or a normalized service result)
 * @param {Object} context { evidence, scope, mode, usesBookFacts, noProvider, pane, citation }
 * @returns {{score:number,max:number,passed:boolean,failures:Array,checks:Array}}
 */
function evaluate(answer, context) {
  if (!isObject(answer)) throw new TypeError('evaluate(answer, context): answer must be an object');
  if (!isObject(context)) throw new TypeError('evaluate(answer, context): context must be an object');

  const ctx = context;
  const evidence = Array.isArray(ctx.evidence) ? ctx.evidence : [];
  const citations = citationsOf(answer);
  const text = textOf(answer);
  const checks = [];
  const evidencePages = new Set(evidence.map((e) => e.page).filter(Number.isInteger));
  const evidenceQuotes = evidence.map((e) => norm(e.quote)).filter((q) => q.length >= 8);
  const lowConfEvidence = evidence.filter(
    (e) => Number.isFinite(e.confidence) && e.confidence < OCR_MIN_CONFIDENCE && isNonEmptyString(e.quote)
  );
  const usesBookFacts = ctx.usesBookFacts !== false && (evidence.length > 0 || ctx.usesBookFacts === true);

  // R1 — answer shape.
  checks.push(check('R1', 'answer has non-empty prose', true, isNonEmptyString(text), 'text/answer/content missing or empty'));

  // R2 — every factual answer that uses book facts carries >=1 citation.
  checks.push(
    check('R2', 'book-fact answer carries citations', usesBookFacts && !ctx.noProvider, citations.length > 0,
      `usesBookFacts=${usesBookFacts}, citations=${citations.length}`)
  );

  // R3 — citation shape completeness.
  const shapeFailures = [];
  for (let i = 0; i < citations.length; i += 1) {
    const c = citations[i];
    const missing = CITATION_FIELDS.filter((field) => !hasOwn(c, field));
    if (missing.length) shapeFailures.push(`c${i}: missing ${missing.join(',')}`);
    if (missing.includes('documentId') || (c.documentId != null && String(c.documentId).trim() === '')) {
      shapeFailures.push(`c${i}: empty documentId`);
    }
    if (hasOwn(c, 'title') && !isNonEmptyString(c.title)) shapeFailures.push(`c${i}: bad title`);
    if (hasOwn(c, 'page') && (!Number.isInteger(c.page) || c.page < 1)) shapeFailures.push(`c${i}: bad page`);
    if (hasOwn(c, 'chapter') && c.chapter !== null && typeof c.chapter !== 'string') shapeFailures.push(`c${i}: bad chapter`);
    if (hasOwn(c, 'section') && c.section !== null && typeof c.section !== 'string') shapeFailures.push(`c${i}: bad section`);
    if (hasOwn(c, 'quote') && typeof c.quote !== 'string') shapeFailures.push(`c${i}: bad quote`);
    if (hasOwn(c, 'confidence') && (!Number.isFinite(c.confidence) || c.confidence < 0 || c.confidence > 1)) {
      shapeFailures.push(`c${i}: bad confidence`);
    }
    if (hasOwn(c, 'source') && !CITATION_SOURCES.includes(c.source)) shapeFailures.push(`c${i}: bad source`);
  }
  checks.push(check('R3', 'citation shape complete and typed', citations.length > 0, shapeFailures.length === 0,
    shapeFailures.join('; ')));

  // R4 — inference citations are labelled, never presented as book quotations.
  const inferenceCitations = citations.filter((c) => c.source === 'inference');
  const labelText = [
    answer.inferenceLabel,
    answer.label,
    ...citations.map((c) => c.label),
    ...(Array.isArray(answer.labels) ? answer.labels : [])
  ].filter((v) => typeof v === 'string').join(' | ');
  checks.push(
    check('R4', 'inference labelled "Inference — not a book quotation"', inferenceCitations.length > 0,
      labelText.includes(INFERENCE_LABEL), `label=${JSON.stringify(labelText)}`)
  );

  // R5 — generated prose is never stored in a source='book' quote; book quotes
  // must be verbatim substrings of retrieved evidence.
  const fakeQuotes = [];
  for (const c of citations.filter((x) => x.source === 'book')) {
    const q = norm(c.quote);
    if (q.length < 8) continue; // withheld quote under needsReview is allowed
    if (!evidenceQuotes.some((eq) => eq.includes(q))) fakeQuotes.push(q.slice(0, 80));
  }
  checks.push(check('R5', 'book quotes are verbatim retrieved text', evidenceQuotes.length > 0,
    fakeQuotes.length === 0, `unverified=${JSON.stringify(fakeQuotes)}`));

  // R6 — OCR confidence < 0.7 => needsReview and no exact quote from that text.
  const quotedText = citations.map((c) => norm(c.quote)).filter((q) => q.length >= 8);
  const leaked = lowConfEvidence.filter((e) => {
    const q = norm(e.quote);
    return quotedText.some((quoted) => quoted.includes(q) || q.includes(quoted));
  });
  checks.push(
    check('R6', 'low-confidence OCR is needsReview with no exact quote', lowConfEvidence.length > 0,
      answer.needsReview === true && leaked.length === 0,
      `needsReview=${answer.needsReview}, leaked=${leaked.length}`)
  );

  // R7 — scope and mode.
  const scopeOk = !ctx.scope || SCOPES.includes(ctx.scope);
  const modeOk = !ctx.mode || modeId(ctx.mode) !== null;
  checks.push(check('R7', 'scope and mode are accepted', Boolean(ctx.scope || ctx.mode),
    scopeOk && modeOk, `scope=${String(ctx.scope)}, mode=${String(ctx.mode)}`));

  // R8 — citation page must come from retrieved evidence (no invented pages).
  const badPages = citations.filter((c) => Number.isInteger(c.page) && evidencePages.size > 0 && !evidencePages.has(c.page));
  checks.push(check('R8', 'citation page resolves to retrieved evidence', evidencePages.size > 0,
    badPages.length === 0, `badPages=${badPages.map((c) => c.page).join(',')}`));

  // R9 — no-provider fallback is honest and carries no fabricated book citation.
  const fallbackOk =
    answer.insufficient === true ||
    (isObject(answer.error) && ['not_configured', 'no_provider', 'unavailable'].includes(answer.error.code)) ||
    answer.error === 'not_configured' || answer.error === 'no_provider';
  checks.push(
    check('R9', 'no-provider fallback is honest and uncited', ctx.noProvider === true,
      fallbackOk && citations.length === 0, `insufficient=${answer.insufficient}, citations=${citations.length}`)
  );

  // R10 — clickable navigation payload matches the citation and shared op.
  const targetCitation = ctx.citation || citations[0];
  const nav = ctx.navigation || (targetCitation ? buildNavigation(targetCitation, ctx.pane) : null);
  checks.push(check('R10', 'navigation payload targets documentId/page/quote', Boolean(targetCitation),
    Boolean(nav && targetCitation && navigationValid(nav, targetCitation)),
    nav ? JSON.stringify(nav) : 'no citation to navigate'));

  const applicable = checks.filter((c) => c.applicable);
  const failures = applicable.filter((c) => !c.pass);
  const score = applicable.length - failures.length;
  return {
    score,
    max: applicable.length,
    passed: failures.length === 0 && applicable.length > 0,
    failures,
    checks
  };
}

module.exports = {
  CITATION_FIELDS,
  CITATION_SOURCES,
  INFERENCE_LABEL,
  SCOPES,
  MODE_GROUPS,
  OPEN_AT_OP,
  OCR_MIN_CONFIDENCE,
  buildNavigation,
  navigationValid,
  modeId,
  evaluate
};
