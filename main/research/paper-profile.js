/* ============================================================================
   Research Discovery: the paper's research profile.

   Before any agent searches for related work, the open document has to be
   understood well enough to search *for the right thing*. This file turns the
   metadata the app already resolved plus the text the indexer already extracted
   into one structured profile:

     title · abstract · authors · year · DOI · domain · core problem ·
     methodology · algorithms and models · datasets · key findings ·
     limitations · future directions · important references · terminology

   It is deterministic. No model is called, nothing is uploaded, and the same PDF
   on the same machine produces the same profile. That is a product decision, not
   a limitation: a panel that has to reach a provider before it can say what the
   paper is about does not work offline, cannot be tested, and cannot explain
   itself.

   Every field carries the sentence it came from where a sentence exists, and
   every field says whether it came from metadata, from the PDF text, or was not
   found. `missing` is a first-class result: a reader can see that a dataset was
   never named instead of being shown a plausible one.
   ========================================================================== */

const { classifyDomains, classifyMethodology, keyphrases, keywords, oneLine, truncate } = require('./text');
const {
  extractAlgorithms,
  extractDatasets,
  extractInstitutions,
  extractProblem,
  extractFindings,
  extractFutureDirections,
  extractLimitations,
  extractReferences,
  mergeNames
} = require('./entities');

/** How much text is read for the profile, and how much of it is scanned. */
const HEAD_PAGES = 4;
const TAIL_PAGES = 5;
const MAX_ANALYSIS_CHARS = 320 * 1000;

const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:a-z0-9]+\b/i;

function normPages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages
    .map((page) => {
      if (typeof page === 'string') return { page: null, text: oneLine(page) };
      if (!page || typeof page.text !== 'string') return null;
      return { page: Number.isFinite(Number(page.page)) ? Number(page.page) : null, text: page.text };
    })
    .filter((page) => page && page.text.trim());
}

/** Join pages with a visible boundary so headings do not merge across pages. */
function joinPages(list) {
  return list.map((page) => page.text).join('\n\n').replace(/\u0000/g, ' ');
}

/**
 * Read the abstract from the first pages.
 *
 * The heading is the reliable part; the end is not, because PDF text flattening
 * removes the blank line that usually terminates an abstract. We therefore stop
 * at the next recognised heading and fall back to a bounded window.
 */
function detectAbstract(headText) {
  const source = String(headText || '');
  const match = /\babstract\b[\s:.—-]*([\s\S]{120,4200})/i.exec(source);
  if (!match) return null;
  let body = match[1];
  const stop = /\b(?:1[.\s]*)?(?:introduction|keywords?|index terms|background|related work|1\s+introduction)\b/i.exec(body);
  if (stop && stop.index > 120) body = body.slice(0, stop.index);
  body = oneLine(body);
  return body.length >= 120 ? truncate(body, 2200) : null;
}

/** The title as printed on the first page, when metadata has none. */
function detectTitle(headText) {
  for (const sentence of String(headText || '').split(/(?<=[.!?])\s+|\n+/)) {
    const line = oneLine(sentence);
    if (line.length < 12 || line.length > 240) continue;
    if (/^(?:arxiv|preprint|doi|http|www\.|proceedings|journal|volume|vol\.|submitted|accepted)\b/i.test(line)) continue;
    if (/^\d+$/.test(line)) continue;
    return line.replace(/[.,;:]$/, '');
  }
  return null;
}

/** A plausible author list from the head of the first page. */
function detectAuthors(headText, title) {
  const source = String(headText || '');
  const start = title ? source.indexOf(title) : 0;
  if (start < 0) return [];
  const window = source.slice(start + (title ? title.length : 0), start + (title ? title.length : 0) + 700);
  const cut = window.split(/\babstract\b|\bintroduction\b/i)[0];
  const pieces = cut.split(/,|;|\band\b|\n/).map((piece) => oneLine(piece)).filter(Boolean);
  const names = [];
  for (const piece of pieces) {
    const clean = piece.replace(/[\d*†‡§¶]+/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 3 || clean.length > 70) continue;
    if (!/^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]*){1,3}$/.test(clean)) continue;
    if (/university|institute|department|laboratory|school|college|research/i.test(clean)) continue;
    names.push(clean);
    if (names.length >= 12) break;
  }
  return names;
}

/** The most plausible publication year in the first pages. */
function detectYear(headText, fallback) {
  if (Number.isFinite(Number(fallback))) return Number(fallback);
  const now = new Date().getUTCFullYear();
  const found = String(headText || '').match(/\b(19\d{2}|20\d{2})\b/g) || [];
  const plausible = found
    .map(Number)
    .filter((year) => year >= 1900 && year <= now + 1)
    .sort((a, b) => b - a);
  return plausible.length ? plausible[0] : null;
}

function detectDoi(headText, fallback) {
  if (fallback) return String(fallback);
  const match = String(headText || '').match(DOI_PATTERN);
  return match ? match[0].replace(/[.,;]$/, '') : null;
}

function domainList(anchor, text) {
  const declared = Array.isArray(anchor.domains) ? anchor.domains : [];
  const mapped = declared
    .map((entry) => (typeof entry === 'string' ? { id: entry, label: entry.replace(/-/g, ' '), score: null } : entry))
    .filter((entry) => entry && entry.id);
  if (mapped.length) return mapped.slice(0, 5);
  return classifyDomains(text).slice(0, 4).map((entry) => ({ id: entry.id, label: entry.label, score: entry.score }));
}

function methodologyOf(anchor, text) {
  const declared = anchor.methodology;
  if (declared && declared.id) return { id: declared.id, label: declared.label || declared.id, evidence: null };
  const found = classifyMethodology(text);
  return found && found.id ? { id: found.id, label: found.label || found.id, evidence: null } : null;
}

/** Attach the sentence a methodology label was inferred from, when there is one. */
function methodologyEvidence(text, methodology) {
  if (!methodology || !methodology.id) return '';
  const cues = {
    'controlled-experiment': /\b(?:randomi[sz]ed|controlled experiment|treatment group|control group|ablation)\b/i,
    'empirical-benchmark': /\b(?:benchmark|evaluate|experiment|baseline|dataset)\b/i,
    simulation: /\b(?:simulat|synthetic|monte carlo)\b/i,
    theoretical: /\b(?:theorem|proof|lemma|bound|analytical model)\b/i,
    survey: /\b(?:survey|review|literature)\b/i,
    'field-study': /\b(?:field study|participants|interview|observational)\b/i,
    'case-study': /\b(?:case study|case report)\b/i,
    systems: /\b(?:system|implementation|prototype|architecture)\b/i
  };
  const pattern = cues[methodology.id];
  if (!pattern) return '';
  for (const sentence of String(text || '').split(/(?<=[.!?])\s+/)) {
    if (sentence.length >= 40 && pattern.test(sentence)) return oneLine(sentence);
  }
  return '';
}

function uniqueStrings(list, limit = 8) {
  const out = [];
  const seen = new Set();
  for (const value of list || []) {
    const text = oneLine(value);
    if (!text) continue;
    const key = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Build the structured profile.
 *
 * @param {object} options
 * @param {object} options.anchor  - the normalised paper from service.anchorFor()
 * @param {Array<{page:number,text:string}>} [options.pages] - extracted page text
 * @param {object} [options.book]  - the library row, for a title fallback
 * @returns {object}
 */
function buildProfile({ anchor = {}, pages = [], book = null } = {}) {
  const list = normPages(pages);
  const head = joinPages(list.filter((page) => page.page == null || page.page <= HEAD_PAGES));
  const tail = joinPages(list.slice(-TAIL_PAGES));
  const full = joinPages(list).slice(0, MAX_ANALYSIS_CHARS);
  const analysis = [head, full].filter(Boolean).join('\n\n').slice(0, MAX_ANALYSIS_CHARS);

  const title = oneLine(anchor.title) || detectTitle(head) || oneLine(book && book.title) || null;
  const abstract = oneLine(anchor.abstract) || detectAbstract(head);
  const authors = (anchor.authors && anchor.authors.length ? anchor.authors : detectAuthors(head, title)).filter(Boolean);
  const year = detectYear(head, anchor.year);
  const doi = detectDoi(head, anchor.doi);
  const domains = domainList(anchor, [title, abstract, head].filter(Boolean).join(' '));
  const methodology = methodologyOf(anchor, [title, abstract, head].filter(Boolean).join(' '));
  if (methodology) methodology.evidence = methodologyEvidence(analysis, methodology);

  const claimCorpus = [abstract, tail].filter(Boolean).join('\n\n');
  const problem = extractProblem([abstract, head].filter(Boolean).join('\n\n'), 1)[0] || null;
  const findings = extractFindings(claimCorpus, 6);
  const limitations = uniqueStrings([
    ...(Array.isArray(anchor.limitations) ? anchor.limitations : []),
    ...extractLimitations(claimCorpus, 5)
  ], 6);
  const futureDirections = extractFutureDirections([abstract, tail].filter(Boolean).join('\n\n'), 5);
  const algorithms = extractAlgorithms([abstract, full].filter(Boolean).join(' '), 12);
  const datasets = extractDatasets([abstract, full].filter(Boolean).join(' '), 12);
  const institutions = mergeNames(
    (anchor.institutions || []).map((entry) => (typeof entry === 'string' ? { name: entry, count: 1 } : entry)),
    extractInstitutions(head, 8)
  ).slice(0, 8);
  // The reference section is not always in the last pages: appendices follow it
  // in many papers. Find the heading in the whole text and read forward from
  // there, so a 15-page paper whose bibliography starts on page 10 still yields
  // its references.
  const headingAt = full.search(/\b(?:references|bibliography|works cited)\b/i);
  const referenceCorpus = headingAt >= 0 ? full.slice(headingAt, headingAt + 90000) : (tail || full.slice(-24000));
  const references = extractReferences(referenceCorpus, { limit: 30 });

  const phraseCounts = keyphrases([abstract, full].filter(Boolean).join(' '), { maxTerms: 20 });
  // Reference furniture is not terminology. "arxiv preprint arxiv" is what a
  // bibliography looks like to a phrase counter, not a concept from the paper.
  const terminologyNoise = /\b(?:arxiv|preprint|doi|https?|www|et al|vol\.?|pp\.?|proceedings|conference|journal|figure|table)\b/i;
  const terms = uniqueStrings([
    ...phraseCounts.map((entry) => entry.phrase),
    ...keywords([abstract, full].filter(Boolean).join(' '), 14)
  ].filter((term) => {
    if (terminologyNoise.test(term)) return false;
    // Table and tokenizer debris repeats a word ("pad pad", "eos", "unk").
    const words = term.split(/\s+/);
    if (new Set(words).size < words.length) return false;
    return !/\b(?:pad|eos|bos|unk)\b/i.test(term);
  }), 20);
  // "neural machine" is the front half of "neural machine translation", not a
  // second concept. Keep the longer phrase and drop the prefix.
  const terminology = terms
    .filter((term) => !terms.some((other) => other !== term && other.startsWith(`${term} `)))
    .slice(0, 14);

  const fromText = (value) => (value && (!Array.isArray(value) || value.length) ? 'pdf' : 'missing');
  const provenance = {
    title: anchor.title ? 'metadata' : (title ? 'pdf' : 'missing'),
    abstract: anchor.abstract ? 'metadata' : (abstract ? 'pdf' : 'missing'),
    authors: anchor.authors && anchor.authors.length ? 'metadata' : (authors.length ? 'pdf' : 'missing'),
    year: anchor.year ? 'metadata' : (year ? 'pdf' : 'missing'),
    doi: anchor.doi ? 'metadata' : (doi ? 'pdf' : 'missing'),
    domain: domains.length ? (anchor.domains && anchor.domains.length ? 'metadata' : 'inferred') : 'missing',
    problem: fromText(problem),
    methodology: methodology ? (anchor.methodology && anchor.methodology.id ? 'metadata' : 'inferred') : 'missing',
    algorithms: fromText(algorithms),
    datasets: fromText(datasets),
    findings: fromText(findings),
    limitations: fromText(limitations),
    futureDirections: fromText(futureDirections),
    references: fromText(references),
    terminology: fromText(terminology),
    institutions: institutions.length ? (anchor.institutions && anchor.institutions.length ? 'metadata' : 'pdf') : 'missing'
  };
  const missing = Object.entries(provenance).filter(([, value]) => value === 'missing').map(([key]) => key);

  return {
    ok: Boolean(title),
    title: title || null,
    abstract: abstract || null,
    authors,
    year,
    doi,
    arxivId: anchor.arxivId || null,
    venue: anchor.venue || null,
    publisher: anchor.publisher || null,
    kind: anchor.kind || 'paper',
    domain: domains[0] || null,
    domains,
    problem,
    methodology,
    algorithms,
    datasets,
    findings,
    limitations,
    futureDirections,
    references,
    terminology,
    institutions,
    keywords: uniqueStrings([...(anchor.keywords || []), ...terminology], 16),
    provenance,
    missing,
    text: {
      pages: list.length,
      chars: full.length,
      headPages: Math.min(HEAD_PAGES, list.length),
      tailPages: Math.min(TAIL_PAGES, list.length)
    },
    generatedAt: new Date().toISOString()
  };
}

/**
 * Turn a profile into short, checkable insight cards for the panel.
 *
 * Nothing here is an opinion. Each card either quotes a passage the paper
 * contains or counts something that was detected. A section with no evidence
 * becomes an `insight-gap` card, because "not stated in the extracted text" is
 * information the reader needs and a silent omission is not.
 */
function profileInsights(profile) {
  if (!profile || !profile.ok) return [];
  const cards = [];
  const add = (id, kind, title, body, options = {}) => {
    cards.push({
      id,
      kind,
      title,
      body: body || null,
      items: options.items || null,
      cues: options.cues || null,
      empty: options.empty || false
    });
  };

  if (profile.problem) {
    add('problem', 'claim', 'Research problem', profile.problem, { cues: ['stated in the paper'] });
  }
  if (profile.methodology && profile.methodology.id) {
    add('method', 'fact', 'Methodology', profile.methodology.evidence || profile.methodology.label, {
      cues: [profile.methodology.label]
    });
  }
  if (profile.algorithms.length || profile.datasets.length) {
    const items = [
      ...profile.algorithms.slice(0, 6).map((entry) => `Model: ${entry.name}`),
      ...profile.datasets.slice(0, 6).map((entry) => `Dataset: ${entry.name}`)
    ];
    add('materials', 'fact', 'Models and datasets named', null, { items, cues: ['detected in the text'] });
  } else {
    add('materials', 'gap', 'Models and datasets', 'No model family or dataset name was detected in the extracted text.', { empty: true });
  }
  if (profile.findings.length) {
    add('findings', 'claim', 'Key findings', null, { items: profile.findings.slice(0, 4), cues: ['quoted from the paper'] });
  } else {
    add('findings', 'gap', 'Key findings', 'No finding sentence was detected. The paper may report results in tables rather than prose.', { empty: true });
  }
  if (profile.limitations.length) {
    add('limitations', 'claim', 'Limitations', null, { items: profile.limitations.slice(0, 4), cues: ['quoted from the paper'] });
  } else {
    add('limitations', 'gap', 'Limitations', 'The extracted text does not state a limitation.', { empty: true });
  }
  if (profile.futureDirections.length) {
    add('future', 'claim', 'Future directions', null, { items: profile.futureDirections.slice(0, 4), cues: ['quoted from the paper'] });
  } else {
    add('future', 'gap', 'Future directions', 'No future-work sentence was detected.', { empty: true });
  }
  if (profile.references.length) {
    add('references', 'fact', 'References detected', null, {
      items: profile.references.slice(0, 6).map((entry) => entry.title || entry.raw),
      cues: [`${profile.references.length} reference${profile.references.length === 1 ? '' : 's'} parsed from the reference section`]
    });
  }
  return cards;
}

module.exports = { buildProfile, profileInsights, detectAbstract, detectTitle, detectYear };
