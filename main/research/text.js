/* ============================================================================
   Research Discovery: reading text without a model.

   Everything downstream — the embedding, the domain classifier, the ranking, the
   gap analyzer — is built out of the primitives in this file, and none of them
   touch the network, load a model, or download a vocabulary. That is a
   constraint, not a shortcut: a recommendation panel that has to fetch a 400 MB
   GGUF before it can say "here are three related papers" is a recommendation
   panel that does not work on a plane.

   The rules that keep it honest:

     - a keyword is a *word that survived* stopwords, length and shape filters —
       not every noun the tokenizer saw;
     - a keyphrase is a run of adjacent keywords that occurred together more than
       once, so "deep reinforcement learning" is one concept and "learning" on
       its own is not a recommendation;
     - a domain is a *rule hit against a published taxonomy*, and the rule that
       fired is returned alongside the score so the UI can say why. Nothing here
       claims to be a trained classifier.

   Stemming is deliberately shallow (a suffix fold, not Porter). It exists so
   "navigating" and "navigation" land in the same bucket for cosine similarity.
   Over-stemming would merge "analysis" and "analysts", which is a worse error
   than missing a plural.
   ========================================================================== */

const STOPWORDS = new Set(`
a about above after again against all also am an and any are aren't as at be
because been before being below between both but by can cannot could couldn't
did didn't do does doesn't doing don't down during each few for from further had
hadn't has hasn't have haven't having he her here hers herself him himself his
how however i if in into is isn't it its itself just let's like may me might
more most much must mustn't my myself no nor not of off on once only or other
ought our ours ourselves out over own same shall she should shouldn't so some
such than that the their theirs them themselves then there these they this those
through to too under until up upon us very was wasn't we were weren't what when
where which while who whom why will with within without won't would wouldn't you
your yours yourself yourselves
paper papers study studies article articles work works result results approach
approaches method methods author authors figure figures table tables section
sections equation equations reference references we our they their it this that
present presents presented propose proposes proposed show shows shown using used
use based new novel however therefore thus moreover furthermore first second
third one two three four five six seven eight nine ten
`.trim().split(/\s+/).filter(Boolean));

/** Suffixes folded away by `stem`. Longest first so `ational` wins over `al`. */
const SUFFIXES = ['ational', 'ization', 'isations', 'izations', 'iveness', 'fulness', 'ousness', 'ativity', 'ability', 'ivities', 'isation', 'ization', 'alities', 'iveness', 'ingly', 'edly', 'ments', 'ment', 'ness', 'ions', 'ion', 'ities', 'ity', 'ives', 'ive', 'ings', 'ing', 'ated', 'ates', 'ate', 'ally', 'al', 'ies', 'ied', 'ied', 'ers', 'er', 'est', 'ed', 'es', 's'];

/**
 * Fold a word to a comparison form.
 *
 * Length-guarded: a suffix is only removed when at least three characters
 * remain, which is what stops "gas" collapsing to "ga" and "process" to "proc".
 *
 * @param {string} word
 * @returns {string}
 */
function stem(word) {
  let w = String(word || '').toLowerCase();
  if (w.length <= 3) return w;
  for (const suffix of SUFFIXES) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix)) {
      w = w.slice(0, w.length - suffix.length);
      break;
    }
  }
  // `studies` -> `studi`, `study` -> `study`. Normalising the trailing y trade
  // closes that gap in both directions.
  if (w.length > 3 && w.endsWith('y')) w = `${w.slice(0, -1)}`;
  return w;
}

/** Split text into lower-cased word tokens, keeping intra-word hyphens. */
function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s]+/)
    .map((token) => token.replace(/^-+|-+$/g, ''))
    .filter((token) => token.length > 1);
}

/** True for a token worth keeping as a keyword. */
function isContentWord(token) {
  if (!token) return false;
  if (token.length < 3) return false;
  if (STOPWORDS.has(token)) return false;
  if (/^\d+$/.test(token)) return false;
  return true;
}

/**
 * The content words of a passage, with their frequencies, keyed by stem.
 *
 * The original spelling is kept as `surface` because a keyword list that reads
 * `reinforc learn` is technically correct and completely useless in a UI.
 *
 * @param {string} text
 * @returns {Map<string, { stem: string, surface: string, count: number }>}
 */
function contentTerms(text) {
  const terms = new Map();
  for (const token of tokenize(text)) {
    if (!isContentWord(token)) continue;
    const key = stem(token);
    const existing = terms.get(key);
    if (existing) {
      existing.count += 1;
      // Prefer the longest observed surface form: it is usually the one the
      // author actually meant ("optimisation" over "optimise").
      if (token.length > existing.surface.length) existing.surface = token;
    } else {
      terms.set(key, { stem: key, surface: token, count: 1 });
    }
  }
  return terms;
}

/** The `n` most frequent content words of a passage, most frequent first. */
function keywords(text, n = 12) {
  return [...contentTerms(text).values()]
    .sort((a, b) => (b.count - a.count) || a.surface.localeCompare(b.surface))
    .slice(0, Math.max(0, n))
    .map((term) => term.surface);
}

/**
 * Extract adjacent keyphrases: runs of 2–3 content words that recur.
 *
 * A run that appears once is an accident of phrasing; a run that appears twice
 * is a term of art. The threshold is the whole filter.
 *
 * @param {string} text
 * @param {{ minCount?: number, maxTerms?: number }} [options]
 * @returns {Array<{ phrase: string, count: number }>}
 */
function keyphrases(text, options = {}) {
  const minCount = Number.isFinite(options.minCount) ? options.minCount : 2;
  const maxTerms = Number.isFinite(options.maxTerms) ? options.maxTerms : 18;
  const tokens = tokenize(text);
  const counts = new Map();

  for (let size = 2; size <= 3; size += 1) {
    for (let i = 0; i + size <= tokens.length; i += 1) {
      const window = tokens.slice(i, i + size);
      // A phrase may not begin or end on a stopword, and must be all content.
      if (!window.every(isContentWord)) continue;
      const phrase = window.join(' ');
      counts.set(phrase, (counts.get(phrase) || 0) + 1);
    }
  }

  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    // Longer phrases win ties: "visual inertial odometry" is a better term than
    // "inertial odometry" even when they occur the same number of times.
    .sort((a, b) => (b[1] - a[1]) || (b[0].split(' ').length - a[0].split(' ').length) || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, maxTerms))
    .map(([phrase, count]) => ({ phrase, count }));
}

/**
 * Normalise a title for identity comparison.
 *
 * Deliberately aggressive: case, diacritics, punctuation, a leading article and
 * a subtitle after a colon all collapse, because `Attention Is All You Need` and
 * `Attention is all you need.` are the same paper and a deduplicator that misses
 * that shows the reader the same work twice.
 *
 * @param {string} title
 * @returns {string}
 */
function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(a|an|the|on|of|for|in|to|and)\b/g, ' ')
    .split(/[:.]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/** Collapse whitespace and strip control characters. */
function oneLine(value) {
  return String(value || '').replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

/** Truncate at a word boundary, appending an ellipsis only when cut. */
function truncate(text, max = 400) {
  const clean = oneLine(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,.;:\-]$/, '')}…`;
}

/** Jaccard overlap of two token sets, in [0,1]. */
function jaccard(a, b) {
  const setA = a instanceof Set ? a : new Set(a || []);
  const setB = b instanceof Set ? b : new Set(b || []);
  if (!setA.size && !setB.size) return 0;
  let shared = 0;
  for (const value of setA) if (setB.has(value)) shared += 1;
  return shared / (setA.size + setB.size - shared);
}

/**
 * The domain taxonomy.
 *
 * Each entry is a rule over *stemmed* terms, so a paper says "robotics" and a
 * paper says "robotic" both hit. `weight` ranks specificity: a paper that
 * mentions transformers and robotics is a robotics paper, not an NLP paper,
 * because the taxonomy is scored, not first-match.
 *
 * These cover the disciplines the connected sources actually index. A domain is
 * a starting point for a query, never a verdict about the paper.
 */
const DOMAINS = [
  {
    id: 'machine-learning',
    label: 'Machine Learning',
    weight: 3,
    terms: ['learn', 'neural', 'network', 'train', 'model', 'gradient', 'loss', 'optim', 'regular', 'overfit', 'generaliz', 'backpropagat', 'attention', 'transform', 'embed', 'represent', 'classif', 'regress', 'supervis', 'unsupervis', 'selfsupervis', 'fine tun', 'foundation model', 'large language']
  },
  {
    id: 'computer-vision',
    label: 'Computer Vision',
    weight: 3,
    terms: ['vision', 'imag', 'pixel', 'convolut', 'detect', 'segment', 'recognit', 'camera', 'video', 'optical flow', 'depth', 'lidar', 'point cloud', 'photogrammetr', 'visual odometr', 'slam', 'render', 'diffus model']
  },
  {
    id: 'robotics',
    label: 'Robotics',
    weight: 4,
    terms: ['robot', 'manipulat', 'actuat', 'kinemat', 'end effector', 'grasp', 'locomot', 'drone', 'uav', 'autonom', 'navigation', 'path plan', 'motion plan', 'teleoperat', 'swarm', 'control system', 'servo']
  },
  {
    id: 'nlp',
    label: 'Natural Language Processing',
    weight: 3,
    terms: ['languag', 'linguist', 'semant', 'synta', 'corpu', 'corpora', 'translat', 'pars', 'tokeniz', 'sentiment', 'question answer', 'summariz', 'dialog', 'speech', 'phonem', 'morpholog', 'entity recognit', 'instruction tun']
  },
  {
    id: 'reinforcement-learning',
    label: 'Reinforcement Learning',
    weight: 4,
    terms: ['reinforc', 'reward', 'polici', 'agent', 'markov', 'q learn', 'actor critic', 'explor exploit', 'bellman', 'value function', 'monte carlo', 'imitation learn', 'bandit']
  },
  {
    id: 'control-systems',
    label: 'Control Systems',
    weight: 3,
    terms: ['control', 'stabil', 'feedback', 'pid', 'lyapunov', 'observ', 'estimator', 'kalman', 'trajector', 'state space', 'actuat', 'dynamic model', 'model predict control']
  },
  {
    id: 'signal-processing',
    label: 'Signal Processing',
    weight: 2,
    terms: ['signal', 'filter', 'fourier', 'spectr', 'frequenc', 'sampl', 'modul', 'nois', 'convolution', 'wavelet', 'compression', 'sensor fus', 'beamform']
  },
  {
    id: 'physics',
    label: 'Physics & Astronomy',
    weight: 3,
    terms: ['physic', 'quantum', 'particl', 'astro', 'galax', 'cosmolog', 'stellar', 'relativ', 'thermodynamic', 'optic', 'photon', 'plasma', 'gravit', 'spectroscop', 'dark matter', 'neutrino']
  },
  {
    id: 'biology',
    label: 'Biology & Life Sciences',
    weight: 3,
    terms: ['biolog', 'cell', 'genom', 'protein', 'gene', 'neuron', 'organism', 'molecular', 'biochem', 'microb', 'ecolog', 'evolut', 'transcriptom', 'crispr', 'enzym', 'species']
  },
  {
    id: 'medicine',
    label: 'Medicine & Clinical Research',
    weight: 3,
    terms: ['clinic', 'patient', 'diagnos', 'treatment', 'therap', 'medic', 'surger', 'drug', 'trial', 'cohort', 'epidemiolog', 'oncolog', 'cardiolog', 'radiolog', 'prognos', 'randomiz']
  },
  {
    id: 'mathematics',
    label: 'Mathematics',
    weight: 2,
    terms: ['theorem', 'lemma', 'proof', 'algebra', 'topolog', 'geometr', 'analysi', 'probabilit', 'statistic', 'optimiz', 'numerical', 'convex', 'manifold', 'differential equation']
  },
  {
    id: 'materials',
    label: 'Materials Science',
    weight: 3,
    terms: ['materi', 'alloy', 'crystal', 'lattice', 'composit', 'polymer', 'nanomateri', 'semiconductor', 'thin film', 'microstructur', 'corrosion', 'ceramic']
  },
  {
    id: 'energy',
    label: 'Energy & Power Systems',
    weight: 3,
    terms: ['energi', 'batteri', 'photovolta', 'grid', 'turbin', 'renewabl', 'solar', 'wind power', 'fuel cell', 'therm', 'efficienc', 'power system']
  },
  {
    id: 'climate',
    label: 'Earth & Climate Science',
    weight: 3,
    terms: ['climat', 'atmospher', 'ocean', 'geolog', 'seismic', 'hydrolog', 'weather', 'carbon emiss', 'glaci', 'ecosystem', 'remote sens', 'geograph']
  },
  {
    id: 'social-science',
    label: 'Social Sciences',
    weight: 2,
    terms: ['social', 'econom', 'polit', 'sociolog', 'psycholog', 'behavi', 'survey', 'ethnograph', 'policy', 'institution', 'inequal', 'labor market', 'cognit']
  },
  {
    id: 'engineering',
    label: 'Engineering',
    weight: 2,
    terms: ['engineer', 'design', 'manufactur', 'structural', 'mechanic', 'thermal', 'aerodynam', 'fluid dynamic', 'cad', 'toleranc', 'fatigu', 'vibrat']
  },
  {
    id: 'systems',
    label: 'Computer Systems',
    weight: 3,
    terms: ['system', 'distribut', 'storage', 'kernel', 'compil', 'schedul', 'virtualiz', 'contain', 'fault toler', 'network protocol', 'throughput', 'latenc', 'gpu', 'parallel comput', 'databas']
  },
  {
    id: 'security',
    label: 'Security & Privacy',
    weight: 3,
    terms: ['secur', 'privaci', 'attack', 'vulnerab', 'cryptograph', 'encrypt', 'authentic', 'malware', 'intrus', 'adversari', 'differenc privaci', 'side channel', 'firewall']
  },
  {
    id: 'hci',
    label: 'Human-Computer Interaction',
    weight: 2,
    terms: ['human comput', 'interfac', 'usabl', 'user studi', 'accessib', 'interact design', 'cognit load', 'gestur', 'wearabl', 'augment real', 'virtual real']
  },
  {
    id: 'interdisciplinary',
    label: 'Interdisciplinary Methods',
    weight: 2,
    terms: ['interdisciplinar', 'multidisciplinar', 'sensor fus', 'bioinformat', 'computational biolog', 'neuroimag', 'econometr', 'physic inform', 'geoinform', 'system biolog']
  }
];

/** Pre-stemmed domain rules, built once. */
const DOMAIN_RULES = DOMAINS.map((domain) => ({
  ...domain,
  stems: domain.terms.map((term) => term.split(/\s+/).map(stem).join(' '))
}));

/**
 * Score a document against the taxonomy.
 *
 * Returns every domain with a non-zero score, highest first. `hits` names the
 * matched terms so the caller can show *why* a domain was chosen rather than
 * asserting it — this is the difference between a rule and a guess.
 *
 * @param {string} text
 * @returns {Array<{ id: string, label: string, domain: string, score: number, hits: string[] }>}
 */
function classifyDomains(text) {
  const terms = contentTerms(text);
  const halted = tokenize(text).join(' ');
  const scored = [];

  for (const rule of DOMAIN_RULES) {
    const hits = [];
    let score = 0;
    for (let i = 0; i < rule.stems.length; i += 1) {
      const pattern = rule.stems[i];
      if (!pattern) continue;
      const matched = pattern.includes(' ')
        ? halted.includes(pattern)
        : terms.has(pattern);
      if (!matched) continue;
      const frequency = pattern.includes(' ') ? 1 : terms.get(pattern).count;
      hits.push(rule.terms[i]);
      score += frequency;
    }
    if (!hits.length) continue;
    // A domain that fires on many distinct terms is more likely to be the real
    // subject than one that fires many times on a single repeated word.
    scored.push({
      id: rule.id,
      label: rule.label,
      domain: rule.label,
      score: Number((score * rule.weight * (1 + Math.log(1 + hits.length))).toFixed(3)),
      hits
    });
  }

  return scored.sort((a, b) => b.score - a.score);
}

const METHODOLOGY_RULES = [
  { id: 'empirical-benchmark', label: 'Empirical benchmark comparison', terms: ['benchmark', 'dataset', 'baselin', 'state of the art', 'leaderboard', 'ablati'] },
  { id: 'controlled-experiment', label: 'Controlled experiment', terms: ['experiment', 'control group', 'trial', 'randomiz', 'placebo', 'treatment group'] },
  { id: 'simulation', label: 'Simulation study', terms: ['simulat', 'synthetic data', 'numerical experiment', 'monte carlo', 'gazebo', 'matlab'] },
  { id: 'field-study', label: 'Field or observational study', terms: ['field studi', 'observational', 'cohort', 'longitudin', 'ethnograph', 'survey'] },
  { id: 'theoretical', label: 'Theoretical analysis', terms: ['theorem', 'proof', 'bound', 'convergenc', 'formal analysi', 'lemma', 'derivat'] },
  { id: 'survey', label: 'Survey or literature review', terms: ['survey', 'review', 'taxonom', 'systematic literatur', 'meta analysi'] },
  { id: 'case-study', label: 'Case study', terms: ['case studi', 'qualit', 'interview', 'grounded theory'] },
  { id: 'systems', label: 'Systems implementation', terms: ['implement', 'prototyp', 'architecture', 'throughput', 'deploy', 'real time system'] }
];

/**
 * Name the methodology a paper appears to use.
 *
 * A label, plus the phrases that produced it. When nothing fires the answer is
 * `null` — "unknown methodology" is a truthful state and a UI that invents
 * "experimental" for a proof-heavy paper is worse than one that says nothing.
 *
 * @param {string} text
 * @returns {{ id: string, label: string, hits: string[] } | null}
 */
function classifyMethodology(text) {
  const halted = tokenize(text).join(' ');
  const scored = METHODOLOGY_RULES.map((rule) => {
    const hits = rule.terms.filter((term) => halted.includes(term));
    return { id: rule.id, label: rule.label, hits, score: hits.length };
  }).filter((entry) => entry.score > 0);
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0];
}

/** Hedging and limitation vocabulary, used by the gap analyzer. */
const LIMITATION_CUES = [
  'limitation', 'limitations', 'drawback', 'shortcoming', 'weakness', 'fails to',
  'does not', 'cannot', 'unable to', 'remains', 'future work', 'further research',
  'open question', 'unresolved', 'not addressed', 'restricted to', 'only considers',
  'assumes that', 'may not generalize', 'may not generalise', 'sensitive to',
  'computationally expensive', 'requires large', 'trade off', 'tradeoff', 'bottleneck',
  'degrad', 'brittle', 'poorly understood', 'lack of', 'insufficient'
];

/**
 * Split a passage into sentences, keeping their offsets.
 *
 * Offsets matter: a research gap must be attributable to a passage, and a
 * passage the reader cannot jump to is not evidence.
 *
 * @param {string} text
 * @returns {Array<{ text: string, start: number, end: number }>}
 */
function sentences(text) {
  const source = String(text || '');
  const out = [];
  const pattern = /[^.!?\n]+[.!?]*/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const raw = match[0].trim();
    if (raw.length < 12) continue;
    const start = match.index + match[0].indexOf(raw);
    out.push({ text: oneLine(raw), start, end: start + raw.length });
  }
  return out;
}

/**
 * Sentences that read as limitations or open problems.
 *
 * @param {string} text
 * @param {number} [limit]
 * @returns {Array<{ text: string, cues: string[], start: number }>}
 */
function limitationPassages(text, limit = 12) {
  const found = [];
  for (const sentence of sentences(text)) {
    const lower = sentence.text.toLowerCase();
    const cues = LIMITATION_CUES.filter((cue) => lower.includes(cue));
    if (!cues.length) continue;
    found.push({ text: sentence.text, cues, start: sentence.start });
    if (found.length >= limit) break;
  }
  return found;
}

module.exports = {
  STOPWORDS,
  stem,
  tokenize,
  isContentWord,
  contentTerms,
  keywords,
  keyphrases,
  normalizeTitle,
  oneLine,
  truncate,
  jaccard,
  DOMAINS,
  classifyDomains,
  classifyMethodology,
  METHODOLOGY_RULES,
  LIMITATION_CUES,
  sentences,
  limitationPassages
};
