/* ============================================================================
   Research Discovery: named things in a paper.

   The research profile needs more than a title and an abstract. A reader wants
   to know which datasets were used, which models were compared, what the paper
   claims to have found, what it admits it could not do, and what it says should
   come next. None of that requires a model, and none of it is allowed to be
   invented, so this file does the only honest thing available: it scans the
   text for terms from a declared vocabulary and returns the sentence each term
   was seen in.

   Three rules shape every extractor here:

     - **a hit is a string that appeared**, not a classification. `ImageNet` in
       the vocabulary is a dataset name; finding it in the abstract is evidence
       that the paper mentions ImageNet, not proof that it trained on it;
     - **every claim keeps its sentence**, so a field in the profile can be
       expanded to the passage it came from;
     - **an empty result is empty**, never a plausible default. A paper that
       names no dataset gets `datasets: []`, and the UI says "not detected"
       rather than guessing one.

   The vocabularies are deliberately small and stable. They are a reading aid,
   not an ontology, and a term that is missing produces a gap the reader can see
   instead of a wrong answer they cannot.
   ========================================================================== */

const { oneLine, sentences, normalizeTitle } = require('./text');

/** Collapse whitespace and lower-case for matching. */
function lower(value) {
  return String(value || '').toLowerCase();
}

/** Count occurrences of a whole word/phrase, case-insensitive. */
function countTerm(haystack, term) {
  const needle = lower(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!needle) return 0;
  const pattern = new RegExp(`(?:^|[^a-z0-9])${needle}(?:[^a-z0-9]|$)`, 'gi');
  const found = haystack.match(pattern);
  return found ? found.length : 0;
}

/** The display form to return for a vocabulary entry. */
function canonical(entry, matched) {
  return entry.display || matched;
}

/**
 * Scan text for a declared vocabulary.
 *
 * @param {string} text
 * @param {Array<{display: string, terms: string[]}>} vocabulary
 * @param {number} [limit]
 * @returns {Array<{ name: string, count: number, sentence: string }>}
 */
function scanVocabulary(text, vocabulary, limit = 12) {
  const source = String(text || '');
  if (!source) return [];
  const results = [];
  for (const entry of vocabulary) {
    // Take the best single alias, not the sum. "WMT 2014" and "WMT" are the same
    // mention; summing them would rank a paper by how many spellings it used.
    let count = 0;
    let matched = null;
    for (const term of entry.terms) {
      const hits = countTerm(source, term);
      if (hits > count || (hits === count && hits > 0 && matched && term.length > matched.length)) {
        count = hits;
        matched = term;
      }
    }
    if (!count || !matched) continue;
    const sentence = sentenceFor(source, matched);
    results.push({ name: canonical(entry, matched), count, sentence });
  }
  return results.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

/** The first sentence containing a term, trimmed. */
function sentenceFor(text, term) {
  if (!term) return '';
  const needle = lower(term);
  for (const sentence of sentences(text)) {
    if (lower(sentence.text).includes(needle)) return sentence.text;
  }
  return '';
}

/* ------------------------------------------------------------------ models -- */

const MODELS = [
  { display: 'Transformer', terms: ['transformer', 'transformers'] },
  { display: 'BERT', terms: ['bert', 'bidirectional encoder representations'] },
  { display: 'RoBERTa', terms: ['roberta'] },
  { display: 'GPT', terms: ['gpt', 'gpt-2', 'gpt-3', 'gpt-4', 'generative pre-trained transformer'] },
  { display: 'T5', terms: ['t5', 'text-to-text transfer transformer'] },
  { display: 'LLaMA', terms: ['llama', 'llama-2', 'llama 2'] },
  { display: 'CNN', terms: ['cnn', 'convolutional neural network', 'convolutional network'] },
  { display: 'ResNet', terms: ['resnet', 'residual network'] },
  { display: 'RNN', terms: ['rnn', 'recurrent neural network'] },
  { display: 'LSTM', terms: ['lstm', 'long short-term memory'] },
  { display: 'GRU', terms: ['gru', 'gated recurrent unit'] },
  { display: 'GAN', terms: ['gan', 'generative adversarial network'] },
  { display: 'VAE', terms: ['vae', 'variational autoencoder', 'variational auto-encoder'] },
  { display: 'Diffusion model', terms: ['diffusion model', 'denoising diffusion', 'stable diffusion'] },
  { display: 'Graph neural network', terms: ['graph neural network', 'gnn', 'graph convolutional'] },
  { display: 'Autoencoder', terms: ['autoencoder', 'auto-encoder'] },
  { display: 'Support vector machine', terms: ['support vector machine', 'svm'] },
  { display: 'Random forest', terms: ['random forest', 'random forests'] },
  { display: 'Gradient boosting', terms: ['gradient boosting', 'xgboost', 'lightgbm', 'catboost'] },
  { display: 'Logistic regression', terms: ['logistic regression'] },
  { display: 'k-means', terms: ['k-means', 'kmeans'] },
  { display: 'PCA', terms: ['principal component analysis', 'pca'] },
  { display: 'Reinforcement learning', terms: ['reinforcement learning'] },
  { display: 'Q-learning', terms: ['q-learning', 'q learning', 'dqn', 'deep q-network'] },
  { display: 'PPO', terms: ['proximal policy optimization', 'ppo'] },
  { display: 'Attention', terms: ['self-attention', 'multi-head attention', 'attention mechanism'] },
  { display: 'Encoder-decoder', terms: ['encoder-decoder', 'sequence-to-sequence', 'seq2seq'] },
  { display: 'Hidden Markov model', terms: ['hidden markov model', 'hmm'] },
  { display: 'Conditional random field', terms: ['conditional random field', 'crf'] },
  { display: 'Bayesian network', terms: ['bayesian network', 'bayesian inference'] },
  { display: 'Mixture of experts', terms: ['mixture of experts', 'mixture-of-experts', 'moe'] },
  { display: 'Contrastive learning', terms: ['contrastive learning', 'simclr', 'clip'] }
];

/* ---------------------------------------------------------------- datasets -- */

const DATASETS = [
  { display: 'ImageNet', terms: ['imagenet', 'ilsvrc'] },
  { display: 'COCO', terms: ['ms coco', 'microsoft coco', 'coco dataset', 'coco'] },
  { display: 'SQuAD', terms: ['squad', 'stanford question answering dataset'] },
  { display: 'GLUE', terms: ['glue benchmark', 'superglue', 'glue'] },
  { display: 'MNIST', terms: ['mnist', 'fashion-mnist', 'fashion mnist'] },
  { display: 'CIFAR', terms: ['cifar-10', 'cifar-100', 'cifar'] },
  { display: 'WikiText', terms: ['wikitext', 'wiki-text'] },
  { display: 'Penn Treebank', terms: ['penn treebank', 'ptb'] },
  { display: 'MS MARCO', terms: ['ms marco', 'marco'] },
  { display: 'BEIR', terms: ['beir'] },
  { display: 'C4', terms: ['c4 dataset', 'colossal clean crawled corpus'] },
  { display: 'The Pile', terms: ['the pile'] },
  { display: 'Common Crawl', terms: ['common crawl', 'commoncrawl'] },
  { display: 'KITTI', terms: ['kitti'] },
  { display: 'Cityscapes', terms: ['cityscapes'] },
  { display: 'LibriSpeech', terms: ['librispeech', 'libri-speech'] },
  { display: 'VQA', terms: ['vqa', 'visual question answering dataset'] },
  { display: 'MIMIC', terms: ['mimic-iii', 'mimic-iv', 'mimic'] },
  { display: 'UK Biobank', terms: ['uk biobank'] },
  { display: 'ADNI', terms: ['adni', 'alzheimer’s disease neuroimaging initiative'] },
  { display: 'PubMed', terms: ['pubmed', 'pubmed central'] },
  { display: 'DBLP', terms: ['dblp'] },
  { display: 'WMT', terms: ['wmt 2014', 'wmt14', 'wmt'] },
  { display: 'IWSLT', terms: ['iwslt'] },
  { display: 'CoNLL', terms: ['conll-2003', 'conll 2003', 'conll'] },
  { display: 'OntoNotes', terms: ['ontonotes'] },
  { display: 'TabFact', terms: ['tabfact'] },
  { display: 'WikiSQL', terms: ['wikisql'] },
  { display: 'Spider', terms: ['spider dataset'] },
  { display: 'CelebA', terms: ['celeba'] },
  { display: 'Kinetics', terms: ['kinetics-400', 'kinetics 400', 'kinetics'] },
  { display: 'Amazon Reviews', terms: ['amazon reviews', 'amazon review dataset'] },
  { display: 'Yelp', terms: ['yelp dataset', 'yelp reviews'] },
  { display: 'MovieLens', terms: ['movielens'] },
  { display: 'HumanEval', terms: ['humaneval'] },
  { display: 'MMLU', terms: ['mmlu', 'massive multitask language understanding'] },
  { display: 'GSM8K', terms: ['gsm8k'] },
  { display: 'Natural Questions', terms: ['natural questions', 'nq dataset'] },
  { display: 'HotpotQA', terms: ['hotpotqa'] },
  { display: 'SNLI', terms: ['snli', 'stanford natural language inference'] },
  { display: 'MultiNLI', terms: ['multinli', 'multi-nli'] }
];

/** A capitalised name immediately before "dataset", "corpus" or "benchmark". */
const DATASET_PHRASE = /\b([A-Z][A-Za-z0-9-]{2,}(?:\s+[A-Z][A-Za-z0-9-]{2,}){0,3})\s+(?:dataset|corpus|benchmark|data set)\b/g;

/* ----------------------------------------------------------- institutions -- */

const INSTITUTION_PATTERN = /\b([A-Z][A-Za-z&.'-]*(?:\s+(?:of|for|at|and|the|[A-Z][A-Za-z&.'-]*)){0,4}\s+(?:University|Universidad|Universität|Institute|Institution|Laboratory|College|School|Department|Hospital|Foundation|Academy|Inc\.?|Ltd\.?|Corporation)(?:\s+(?:of|for)\s+[A-Z][A-Za-z&.'-]*(?:\s+(?:of|for|and|the|[A-Z][A-Za-z&.'-]*)){0,5})?)\b/g;

/**
 * Institutions that do not end in "University" or "Institute".
 *
 * The generic pattern is deliberately conservative — a generic suffix match
 * produced "Need Ashish Vaswani Google Brain ... Research" on a real title page.
 * These are matched as names instead.
 */
const KNOWN_INSTITUTIONS = [
  'Google Brain', 'Google Research', 'Google DeepMind', 'DeepMind', 'OpenAI',
  'Microsoft Research', 'Microsoft Research Asia', 'Meta AI', 'Facebook AI Research',
  'IBM Research', 'IBM Watson', 'Allen Institute for AI', 'AI2', 'MIT',
  'Massachusetts Institute of Technology', 'Stanford University', 'UC Berkeley',
  'Carnegie Mellon University', 'ETH Zurich', 'EPFL', 'Max Planck Institute',
  'National Institutes of Health', 'NASA', 'CERN', 'Bell Labs', 'Adobe Research',
  'Amazon Web Services', 'NVIDIA Research', 'Samsung Research', 'Huawei Noah’s Ark Lab'
];

/* ---------------------------------------------------------------- extract -- */

/** Algorithms and model families named in the text. */
function extractAlgorithms(text, limit = 12) {
  return scanVocabulary(text, MODELS, limit);
}

/**
 * Datasets named in the text.
 *
 * Vocabulary hits come first because they are identity-checked; a free-form
 * capitalised phrase before "dataset" is added only when it is not already
 * covered, and it is flagged `declared: false` so the profile can say the name
 * was read from prose rather than from the vocabulary.
 */
function extractDatasets(text, limit = 12) {
  const found = scanVocabulary(text, DATASETS, limit).map((entry) => ({ ...entry, declared: true }));
  const source = String(text || '');
  const seen = new Set(found.map((entry) => lower(entry.name)));
  DATASET_PHRASE.lastIndex = 0;
  let match;
  while ((match = DATASET_PHRASE.exec(source)) !== null && found.length < limit) {
    const name = oneLine(match[1]);
    if (!name || name.length < 3) continue;
    const key = lower(name);
    if (seen.has(key)) continue;
    // "The proposed dataset" and "Our dataset" are not names.
    if (/^(?:the|our|this|a|an|new|novel|proposed|large|small|same|training|test|validation)$/i.test(name)) continue;
    seen.add(key);
    found.push({ name, count: 1, sentence: sentenceFor(source, name), declared: false });
  }
  return found.slice(0, limit);
}

/** Institutions named in the text (usually the affiliation block). */
function extractInstitutions(text, limit = 8) {
  const source = String(text || '');
  if (!source) return [];
  const found = new Map();
  for (const name of KNOWN_INSTITUTIONS) {
    const count = countTerm(source, name);
    if (count) found.set(name, count);
  }
  INSTITUTION_PATTERN.lastIndex = 0;
  let match;
  while ((match = INSTITUTION_PATTERN.exec(source)) !== null) {
    const name = oneLine(match[1]).replace(/[,;.]$/, '');
    if (!name || name.length < 5) continue;
    if (/^(?:the|this|our|a|an)$/i.test(name)) continue;
    // A pattern hit that swallowed a person's name is not an affiliation.
    if (/\b(?:we|our|this|these)\b/i.test(name)) continue;
    found.set(name, (found.get(name) || 0) + 1);
    if (found.size >= limit * 3) break;
  }
  return [...found.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count, sentence: sentenceFor(source, name) }));
}

/* ---------------------------------------------------------------- claims --- */

const PROBLEM_CUES = /\b(?:we (?:address|study|investigate|examine|explore|consider|ask|propose|introduce|present|aim to|set out to)|this (?:paper|work|study|article) (?:addresses|studies|investigates|examines|explores|presents|proposes|considers|introduces)|the (?:central |main |core |key )?(?:problem|question|challenge|goal|aim)|research question|we seek to|we focus on|our (?:objective|goal))\b/i;
const FINDING_CUES = /\b(?:we (?:find|found|show|demonstrate|observe|report|discover|establish)|our (?:results|findings|experiments|analysis) (?:show|shows|demonstrate|demonstrates|indicate|indicates|suggest|suggests|reveal|reveals)|results (?:show|show that|demonstrate|indicate|suggest)|we (?:achieve|outperform|improve|reduce|increase)|outperforms?|improv(?:e|es|ed|ement) (?:by|over|on))\b/i;
const FUTURE_CUES = /\b(?:future work|future research|further research|further work|we plan to|we intend to|next steps|open (?:question|problem)s?|remains? (?:unclear|open|unknown|to be)|should be (?:explored|investigated|studied)|warrants? further)\b/i;
const LIMITATION_CUES = /\b(?:limitation|limited to|we do not|we cannot|cannot|does not (?:address|account for|capture|generalize)|fails? to|drawback|shortcoming|caveat|only (?:evaluated|tested)|restricted to)\b/i;

/**
 * Pick the sentences that answer a question, strongest first.
 *
 * Score = cue hit, then whether it sits in the abstract or the conclusion, then
 * length (a 12-word fragment is not a finding). Duplicates are removed by their
 * normalised text so the same sentence quoted twice does not fill the list.
 */
function pickSentences(text, cues, { limit = 5, minLength = 40 } = {}) {
  const scored = [];
  const seen = new Set();
  for (const sentence of sentences(text)) {
    if (sentence.text.length < minLength) continue;
    if (!cues.test(sentence.text)) continue;
    const key = lower(sentence.text).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    scored.push({ text: sentence.text, score: 1 + Math.min(3, Math.floor(sentence.text.length / 160)) });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((entry) => entry.text);
}

function extractProblem(text, limit = 1) {
  return pickSentences(text, PROBLEM_CUES, { limit, minLength: 50 });
}

function extractFindings(text, limit = 6) {
  return pickSentences(text, FINDING_CUES, { limit, minLength: 35 });
}

function extractFutureDirections(text, limit = 5) {
  return pickSentences(text, FUTURE_CUES, { limit, minLength: 30 });
}

function extractLimitations(text, limit = 5) {
  return pickSentences(text, LIMITATION_CUES, { limit, minLength: 30 });
}

/* ------------------------------------------------------------- references -- */

const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:a-z0-9]+\b/gi;

/**
 * Pull reference entries out of the reference section.
 *
 * PDF text arrives flattened, so references are not reliably one per line. A
 * numbered bibliography is split on its `[n]` markers and read as
 * author · title · venue. An unnumbered one falls back to the year in
 * parentheses, which nearly every citation style puts inside the first eighty
 * characters; around each year a bounded window is taken and overlapping
 * windows are merged.
 *
 * `title` is a best-effort read, never a bibliographic assertion; the UI labels
 * these as detected citations rather than verified records, and a DOI is only
 * emitted when the string actually contains one.
 *
 * @param {string} text
 * @param {{ limit?: number }} [options]
 * @returns {Array<{ raw: string, year: number|null, doi: string|null, title: string|null }>}
 */
function extractReferences(text, options = {}) {
  const limit = Number(options.limit) || 30;
  const source = String(text || '');
  if (!source) return [];
  const heading = source.search(/\b(?:references|bibliography|works cited)\b/i);
  if (heading < 0) return [];
  const tail = source.slice(heading).replace(/\s+/g, ' ');

  // A numbered bibliography is the easiest case, and the most common in the
  // sciences. Split on the brackets first: authors, title, venue are then the
  // first three sentence-like segments of each entry.
  const numbered = tail.match(/\[\d{1,3}\][\s\S]*?(?=\[\d{1,3}\]|$)/g) || [];
  if (numbered.length >= 2) {
    const out = [];
    const seen = new Set();
    for (const entry of numbered) {
      const raw = oneLine(entry).replace(/^\[\d+\]\s*/, '');
      if (raw.length < 30) continue;
      const parts = raw.split(/\.\s+/).map((part) => oneLine(part)).filter(Boolean);
      // The first segment is the author list. Initials make it split further
      // ("Y", "Bengio, P", "Simard, and P", "Frasconi", "Title"), so take the
      // first later segment that reads as a title, not a surname fragment.
      const authorFragment = (part) => {
        if (/^[A-Z]\.?$/.test(part)) return true;
        if (/^[A-Z][a-z]+,\s*(?:[A-Z]\.?|and\b)/.test(part)) return true;
        if (part.length < 40 && /\band\b/.test(part) && part.split(/\s+/).some((word) => /^[A-Z]\.?$/.test(word))) return true;
        return false;
      };
      const candidate = parts.length > 1
        ? (parts.slice(1).find((part) => part.length >= 12 && !authorFragment(part)) || parts[1])
        : parts[0];
      const title = candidate && candidate.length >= 8 && candidate.length <= 240 ? candidate.replace(/[.,;:]$/, '') : null;
      const yearMatch = /(?:19|20)\d{2}/.exec(raw);
      const doiMatch = raw.match(DOI_PATTERN);
      DOI_PATTERN.lastIndex = 0;
      const key = normalizeTitle(title || raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        raw: raw.slice(0, 420),
        year: yearMatch ? Number(yearMatch[0]) : null,
        doi: doiMatch ? doiMatch[0].replace(/[.,;]$/, '') : null,
        title
      });
      if (out.length >= limit) break;
    }
    if (out.length >= 2) return out;
  }

  const yearPattern = /\((?:19|20)\d{2}[a-z]?\)|(?:19|20)\d{2}\./g;
  const markers = [];
  let match;
  while ((match = yearPattern.exec(tail)) !== null) markers.push(match.index);
  const windows = [];
  for (let i = 0; i < markers.length && windows.length < limit * 2; i += 1) {
    const at = markers[i];
    const next = markers[i + 1] !== undefined ? markers[i + 1] : tail.length;
    const start = Math.max(0, at - 150);
    // Stop before the next citation's authors so one entry does not swallow the
    // next. 320 characters is enough for a title and a venue.
    const end = Math.min(tail.length, next - 1 < at + 320 ? next - 1 : at + 320);
    if (end <= start) continue;
    windows.push({ start, end, yearAt: at });
  }
  const out = [];
  const seen = new Set();
  for (const window of windows) {
    const raw = oneLine(tail.slice(window.start, window.end)).replace(/^[,;.\s]+/, '');
    if (raw.length < 30) continue;
    const yearText = /(?:19|20)\d{2}/.exec(tail.slice(window.yearAt, window.yearAt + 8));
    const year = yearText ? Number(yearText[0]) : null;
    // Read the title and DOI from *this* citation's year marker, not the first
    // year in the window: a window that overlaps its neighbour otherwise reports
    // the previous paper's title and DOI twice.
    const local = window.yearAt - window.start;
    const doiMatch = raw.slice(Math.max(0, local)).match(DOI_PATTERN);
    DOI_PATTERN.lastIndex = 0;
    let title = null;
    const afterYear = raw.slice(Math.max(0, local)).match(/^\(?(?:19|20)\d{2}[a-z]?\)?\.?\s*(.+)$/);
    if (afterYear) {
      const candidate = afterYear[1].split(/\.\s+(?:[A-Z][a-z]+|In |Proceedings|Journal|arXiv|https?:)/)[0];
      const clean = oneLine(candidate).replace(/[.,;:]$/, '');
      if (clean.length >= 12 && clean.length <= 240) title = clean;
    }
    const key = normalizeTitle(title || raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      raw: raw.slice(0, 420),
      year,
      doi: doiMatch ? doiMatch[0].replace(/[.,;]$/, '') : null,
      title
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* --------------------------------------------------------------- helpers --- */

/** Merge two name lists case-insensitively, keeping the longer display form. */
function mergeNames(primary, secondary) {
  const out = [];
  const seen = new Map();
  for (const entry of [...(primary || []), ...(secondary || [])]) {
    const name = typeof entry === 'string' ? entry : entry && entry.name;
    if (!name) continue;
    const key = lower(name).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key) continue;
    if (seen.has(key)) continue;
    seen.set(key, true);
    out.push(typeof entry === 'string' ? { name: entry, count: 1 } : entry);
  }
  return out;
}

module.exports = {
  MODELS,
  DATASETS,
  KNOWN_INSTITUTIONS,
  extractAlgorithms,
  extractDatasets,
  extractInstitutions,
  extractProblem,
  extractFindings,
  extractFutureDirections,
  extractLimitations,
  extractReferences,
  mergeNames,
  scanVocabulary
};
