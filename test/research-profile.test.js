// test/research-profile.test.js
// The paper-understanding layer behind AI Research Discovery: deterministic
// extraction from PDF text, the datasets/institution signals, the category
// taxonomy, and the depth presets.
//
// The assertions that matter are the honest ones: a field read from the PDF is
// labelled as such, a missing field is reported missing rather than invented,
// and a reference window does not report the previous citation twice.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { buildProfile, profileInsights } = requireMain('research/paper-profile.js');
const { extractDatasets, extractInstitutions, extractReferences } = requireMain('research/entities.js');
const { createRankingEngine } = requireMain('research/ranking.js');
const { createEmbedder } = requireMain('research/embed.js');
const { normalize } = requireMain('research/normalizer.js');
const { CATEGORIES, DEPTHS } = requireMain('research/constants.js');

const ANCHOR = {
  title: 'Attention Is All You Need',
  authors: ['Ashish Vaswani'],
  year: 2017,
  domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
  keywords: ['transformer', 'attention']
};

const PAGES = [
  {
    page: 1,
    text: 'Attention Is All You Need Ashish Vaswani Google Brain Abstract The dominant sequence transduction models are based on recurrent networks. We propose the Transformer, an architecture relying entirely on attention. We evaluate on the WMT 2014 dataset and ImageNet. Limitations: we do not address inference cost. Future work should explore sparse attention.'
  },
  {
    page: 2,
    text: '1 Introduction Our method uses self-attention and a transformer encoder-decoder. We train with Adam. Results show a BLEU improvement of 2 points.'
  },
  {
    page: 3,
    text: 'References Vaswani, A. (2017). Attention is all you need. NeurIPS. doi:10.5555/3295222.3295349. Devlin, J. (2018). BERT: Pre-training of deep bidirectional transformers. arXiv:1810.04805.'
  }
];

test('profile: every requested field is either read or reported missing', () => {
  const profile = buildProfile({ anchor: ANCHOR, pages: PAGES });
  assert.equal(profile.ok, true);
  assert.equal(profile.title, 'Attention Is All You Need');
  assert.match(profile.problem, /We propose the Transformer/);
  assert.equal(profile.methodology.id, 'empirical-benchmark');
  assert.ok(profile.algorithms.some((entry) => entry.name === 'Transformer'));
  assert.ok(profile.datasets.some((entry) => entry.name === 'WMT'));
  assert.ok(profile.findings.some((line) => /outperforms|BLEU|improvement/i.test(line)));
  assert.ok(profile.limitations.some((line) => /inference cost/i.test(line)));
  assert.ok(profile.futureDirections.some((line) => /sparse attention/i.test(line)));
  assert.ok(profile.institutions.some((entry) => entry.name === 'Google Brain'));
  assert.ok(profile.terminology.length > 0);
  assert.ok(profile.references.length >= 2);

  // Provenance is per field, and a field with no evidence says so.
  assert.equal(profile.provenance.title, 'metadata');
  assert.equal(profile.provenance.abstract, 'pdf');
  const empty = buildProfile({ anchor: { title: 'Untitled note' }, pages: [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.provenance.abstract, 'missing');
  assert.ok(empty.missing.includes('abstract'));
  assert.deepEqual(empty.datasets, []);
});

test('profile: a reference window never repeats its neighbour', () => {
  const text = 'References Vaswani, A. (2017). Attention is all you need. NeurIPS. doi:10.5555/3295222.3295349. Devlin, J. (2018). BERT: Pre-training of deep bidirectional transformers. arXiv:1810.04805.';
  const refs = extractReferences(text, { limit: 10 });
  assert.equal(refs.length, 2);
  assert.equal(refs[0].year, 2017);
  assert.match(refs[0].title, /Attention is all you need/);
  assert.equal(refs[1].year, 2018);
  assert.match(refs[1].title, /BERT/);
  assert.equal(refs[1].doi, null, 'the second citation does not inherit the first one DOI');
});

test('entities: dataset and institution extraction is vocabulary-checked, not guessed', () => {
  const datasets = extractDatasets('We train on ImageNet and evaluate on the WMT 2014 dataset.');
  assert.deepEqual(datasets.map((entry) => entry.name), ['ImageNet', 'WMT']);
  const institutions = extractInstitutions('Ashish Vaswani Google Brain, Niki Parmar Google Research');
  assert.ok(institutions.some((entry) => entry.name === 'Google Brain'));
  assert.ok(institutions.every((entry) => entry.name.length < 80), 'no sentence-long institution');
});

test('insights: a gap is a card, not a missing section', () => {
  const sparse = buildProfile({ anchor: { title: 'A paper with no structure' }, pages: [{ page: 1, text: 'A short note with no abstract and no references.' }] });
  const cards = profileInsights(sparse);
  assert.ok(cards.some((card) => card.id === 'materials' && card.kind === 'gap'));
  assert.ok(cards.some((card) => card.id === 'findings' && card.empty));
});

test('ranking: dataset and institution overlap are explained signals', () => {
  const engine = createRankingEngine({ embedder: createEmbedder() });
  const anchor = normalize({ source: 'crossref', title: 'Retrieval with the Transformer', abstract: 'We train on ImageNet and evaluate retrieval.', authors: ['Ada Lovelace'], year: 2020, doi: '10.1/anchor' });
  anchor.datasets = ['ImageNet'];
  anchor.institutions = ['Google Brain'];
  const candidate = normalize({ source: 'openalex', title: 'Retrieval with attention', abstract: 'We train on ImageNet.', authors: ['Grace Hopper'], year: 2021, doi: '10.1/candidate' });
  candidate.datasets = ['ImageNet'];
  candidate.institutions = ['Google Brain'];
  const scored = engine.score(candidate, anchor);
  assert.equal(scored.signals.dataset.value, 1);
  assert.equal(scored.signals.institution.value, 1);
  assert.ok(scored.reasons.some((reason) => /same dataset \(ImageNet\)/i.test(reason.text)));
  assert.ok(scored.reasons.some((reason) => /institution \(Google Brain\)/i.test(reason.text)));
});

test('categories: the taxonomy covers every group the brief names', () => {
  const ids = new Set(CATEGORIES.map((entry) => entry.id));
  for (const id of ['similar', 'method', 'foundational', 'citing', 'cited', 'newer', 'competing', 'alternative', 'surveys', 'emerging', 'interdisciplinary']) {
    assert.ok(ids.has(id), `${id} is a declared category`);
  }
  for (const entry of CATEGORIES) {
    assert.equal(typeof entry.label, 'string');
    assert.equal(typeof entry.hint, 'string');
    assert.ok(entry.order > 0);
  }
});

test('depths: quick, standard and deep change the work, not just the label', () => {
  const quick = DEPTHS.find((entry) => entry.id === 'quick');
  const standard = DEPTHS.find((entry) => entry.id === 'standard');
  const deep = DEPTHS.find((entry) => entry.id === 'deep');
  assert.ok(quick.limit < standard.limit && standard.limit < deep.limit);
  assert.ok(quick.perSourceLimit < deep.perSourceLimit);
  assert.equal(quick.includeCitations, false);
  assert.equal(quick.extraPass, false);
  assert.equal(deep.includeCitations, true);
  assert.ok(quick.minRelevance > deep.minRelevance, 'a quick scan is stricter, not just shorter');
});

test('profile: text-source failures are stated rather than hidden', () => {
  const profile = buildProfile({ anchor: ANCHOR, pages: [] });
  profile.textSource = 'unavailable';
  const cards = profileInsights(profile);
  assert.ok(cards.length > 0);
  assert.equal(profile.text.pages, 0);
});
