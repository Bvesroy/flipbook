/* ============================================================================
   Search Intelligence: query analysis, typo tolerance, suggestions & resolution.

   Handles:
     - Intent & identifier detection (DOI, ISBN, arXiv ID, author, exact title)
     - Typo tolerance via edit distance against academic vocabulary
     - Query expansion for common research acronyms and concepts
     - Related keyword suggestions
     - Autocomplete query suggestions
   ========================================================================== */

const { normalizeDoi, normalizeArxivId, normalizeIsbn } = require('../finder/identifiers');

// Academic vocabulary for typo detection and suggestions
const VOCABULARY = [
  'artificial', 'intelligence',
  'reinforcement', 'learning', 'autonomous', 'navigation', 'optimization',
  'neural', 'network', 'networks', 'convolutional', 'recurrent', 'transformer',
  'attention', 'mechanism', 'architecture', 'architectures', 'solid-state',
  'battery', 'batteries', 'electrolyte', 'propulsion', 'rocket', 'thruster',
  'robotics', 'robotic', 'computer', 'vision', 'representation', 'stochastic',
  'gradient', 'descent', 'backpropagation', 'hyperparameter', 'regularization',
  'generalization', 'classification', 'regression', 'clustering', 'unsupervised',
  'supervised', 'self-supervised', 'contrastive', 'diffusion', 'generative',
  'adversarial', 'quantum', 'computing', 'algorithm', 'algorithms', 'complexity',
  'aerospace', 'aerodynamics', 'combustion', 'energy', 'storage', 'density',
  'nanomaterials', 'graphene', 'semiconductor', 'superconductivity', 'materials',
  'photovoltaic', 'thermodynamics', 'biomechanics', 'bioinformatics', 'genomics',
  'proteomics', 'crispr', 'immunology', 'neuroscience', 'pharmacology',
  'simultaneous', 'localization', 'mapping', 'odometry', 'segmentation',
  'detection', 'deep', 'machine', 'probabilistic', 'bayesian', 'inference',
  'distribution', 'entropy', 'variance', 'benchmark', 'empirical', 'theoretical',
  'multimodal', 'language', 'processing', 'semantics', 'embedding', 'embeddings',
  'topology', 'differential', 'geometry', 'kinematics', 'dynamics', 'actuation'
];

// Curated research acronyms and conceptual expansions
const EXPANSIONS = {
  'rl': { full: 'reinforcement learning', terms: ['q-learning', 'policy gradient', 'actor-critic', 'markov decision process'] },
  'reinforcement learning': { full: 'reinforcement learning', terms: ['q-learning', 'policy gradient', 'actor-critic', 'markov decision process'] },
  'cv': { full: 'computer vision', terms: ['image recognition', 'object detection', 'visual odometry'] },
  'nlp': { full: 'natural language processing', terms: ['language model', 'text classification', 'tokenization'] },
  'llm': { full: 'large language models', terms: ['foundation models', 'transformer', 'prompt engineering'] },
  'gnn': { full: 'graph neural networks', terms: ['node classification', 'graph convolutional network', 'message passing'] },
  'gan': { full: 'generative adversarial networks', terms: ['generator', 'discriminator', 'adversarial training'] },
  'slam': { full: 'simultaneous localization and mapping', terms: ['visual odometry', 'lidar mapping', 'pose graph'] },
  'ssb': { full: 'solid-state battery', terms: ['solid electrolyte', 'lithium metal anode', 'ionic conductivity'] },
  'cnn': { full: 'convolutional neural network', terms: ['feature map', 'convolution kernel', 'image processing'] },
  'dnn': { full: 'deep neural network', terms: ['deep learning', 'multi-layer perceptron', 'backpropagation'] },
  'autonomous navigation': { full: 'autonomous navigation', terms: ['path planning', 'obstacle avoidance', 'reinforcement learning', 'SLAM', 'robotics'] },
  'solid-state battery': { full: 'solid-state battery architectures', terms: ['solid electrolyte', 'lithium metal anode', 'ionic conductivity', 'interfacial resistance'] },
  'neural network optimization': { full: 'neural network optimization', terms: ['stochastic gradient descent', 'adam optimizer', 'learning rate schedule', 'pruning', 'quantization'] },
  'rocket propulsion': { full: 'rocket propulsion systems', terms: ['specific impulse', 'combustion chamber', 'thrust vectoring', 'liquid propellant', 'aerospike'] },
  'computer vision for robotics': { full: 'computer vision for robotics', terms: ['visual SLAM', 'depth estimation', 'semantic segmentation', 'point cloud', 'object pose estimation'] }
};

// Domain mapping for related keyword generation
const DOMAIN_KEYWORDS = {
  'artificial intelligence': ['deep learning', 'neural networks', 'reinforcement learning', 'machine learning', 'transformers', 'computer vision', 'natural language processing'],
  'robotics': ['autonomous navigation', 'SLAM', 'kinematics', 'motion planning', 'control systems', 'sensors', 'manipulation'],
  'energy': ['solid-state battery', 'energy storage', 'solar cells', 'photovoltaics', 'fuel cells', 'supercapacitors', 'electrochemical'],
  'aerospace': ['rocket propulsion', 'aerodynamics', 'orbital mechanics', 'propellants', 'avionics', 'spacecraft', 'hypersonic'],
  'physics': ['quantum computing', 'superconductivity', 'particle physics', 'optics', 'thermodynamics', 'condensed matter', 'plasma physics'],
  'biology': ['genomics', 'CRISPR', 'molecular biology', 'bioinformatics', 'neuroscience', 'protein folding', 'immunology']
};

/** Calculate Levenshtein distance between two strings */
function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = i;
    for (let j = 1; j <= b.length; j += 1) {
      const val = a[i - 1] === b[j - 1] ? row[j - 1] : Math.min(row[j - 1], prev, row[j]) + 1;
      row[j - 1] = prev;
      prev = val;
    }
    row[b.length] = prev;
  }
  return row[b.length];
}

/** Check query for typos and suggest corrections */
function checkTypos(query) {
  if (!query || typeof query !== 'string') return null;
  const rawWords = query.trim().split(/\s+/);
  if (!rawWords.length) return null;

  let hasCorrection = false;
  const correctedWords = rawWords.map((word) => {
    const cleanWord = word.toLowerCase().replace(/[^a-z-]/g, '');
    if (cleanWord.length < 4) return word;
    if (VOCABULARY.includes(cleanWord)) return word;

    let bestMatch = null;
    let bestDist = Infinity;
    const maxAllowedDist = cleanWord.length > 7 ? 2 : 1;

    for (const term of VOCABULARY) {
      if (Math.abs(term.length - cleanWord.length) > maxAllowedDist) continue;
      const dist = levenshtein(cleanWord, term);
      if (dist <= maxAllowedDist && dist < bestDist) {
        bestDist = dist;
        bestMatch = term;
      }
    }

    if (bestMatch && bestDist <= maxAllowedDist) {
      hasCorrection = true;
      return bestMatch;
    }
    return word;
  });

  if (!hasCorrection) return null;
  const correctedQuery = correctedWords.join(' ');
  return {
    originalQuery: query,
    correctedQuery,
    didYouMean: correctedQuery
  };
}

/** Parse query string to detect structured intents or identifiers */
function parseQuery(query) {
  const text = String(query || '').trim();
  if (!text) {
    return { type: 'empty', raw: '', clean: '', identifier: null };
  }

  // 1. DOI detection
  const doiMatch = text.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/i) || text.match(/doi\.org\/(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/i);
  if (doiMatch) {
    const doi = normalizeDoi(doiMatch[1]);
    if (doi) {
      return {
        type: 'doi',
        identifier: doi,
        raw: text,
        clean: doi,
        isIdentifier: true
      };
    }
  }

  // 2. ISBN detection
  const isbnMatch = text.match(/\b(?:ISBN(?:-1[03])?:?\s*)?((?:97[89][-\s]?)?\d{1,5}[-\s]?\d+[-\s]?\d+[-\s]?[\dX])\b/i);
  if (isbnMatch) {
    const isbn = normalizeIsbn(isbnMatch[1]);
    if (isbn && isbn.length >= 10) {
      return {
        type: 'isbn',
        identifier: isbn,
        raw: text,
        clean: isbn,
        isIdentifier: true
      };
    }
  }

  // 3. arXiv ID detection
  const arxivMatch = text.match(/\b(?:arxiv(?:\.org\/(?:abs|pdf)\/)?:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})\b/i);
  if (arxivMatch) {
    const arxivId = normalizeArxivId(arxivMatch[1]);
    if (arxivId) {
      return {
        type: 'arxiv',
        identifier: arxivId,
        raw: text,
        clean: arxivId,
        isIdentifier: true
      };
    }
  }

  // 4. Author query prefix
  const authorMatch = text.match(/^(?:author|au):\s*(?:"([^"]+)"|([^\s]+(?:\s+[^\s]+)*))$/i);
  if (authorMatch) {
    const author = (authorMatch[1] || authorMatch[2] || '').trim();
    return {
      type: 'author',
      author,
      raw: text,
      clean: author,
      isIdentifier: false
    };
  }

  // 5. Title query prefix
  const titleMatch = text.match(/^(?:title|ti):\s*(?:"([^"]+)"|(.+))$/i);
  if (titleMatch) {
    const title = (titleMatch[1] || titleMatch[2] || '').trim();
    return {
      type: 'title',
      title,
      raw: text,
      clean: title,
      isIdentifier: false
    };
  }

  // 6. Quoted exact title
  if (/^"[^"]{4,}"$/.test(text)) {
    const exact = text.slice(1, -1).trim();
    return {
      type: 'exact-title',
      title: exact,
      raw: text,
      clean: exact,
      isIdentifier: false
    };
  }

  // 7. General natural language or keyword query
  return {
    type: 'natural',
    raw: text,
    clean: text,
    isIdentifier: false
  };
}

/** Get query expansion terms */
function expandQuery(query) {
  if (!query || typeof query !== 'string') return [];
  const lower = query.toLowerCase().trim();
  const expansions = [];

  // Exact matching
  if (EXPANSIONS[lower]) {
    expansions.push(...EXPANSIONS[lower].terms);
    if (EXPANSIONS[lower].full !== lower) {
      expansions.push(EXPANSIONS[lower].full);
    }
  }

  // Word-level matching
  const words = lower.split(/\s+/);
  for (const word of words) {
    if (EXPANSIONS[word]) {
      expansions.push(EXPANSIONS[word].full);
      expansions.push(...EXPANSIONS[word].terms.slice(0, 2));
    }
  }

  return [...new Set(expansions)].slice(0, 6);
}

/** Get related keyword suggestions for a query */
function getRelatedKeywords(query) {
  if (!query || typeof query !== 'string') return [];
  const lower = query.toLowerCase().trim();
  const related = new Set();

  // Match known expansions
  for (const [key, val] of Object.entries(EXPANSIONS)) {
    if (lower.includes(key) || key.includes(lower)) {
      val.terms.forEach((t) => related.add(t));
      if (val.full !== lower) related.add(val.full);
    }
  }

  // Match domain keywords
  for (const [domain, keywords] of Object.entries(DOMAIN_KEYWORDS)) {
    if (lower.includes(domain)) {
      keywords.forEach((k) => related.add(k));
    }
    for (const kw of keywords) {
      if (lower.includes(kw)) {
        keywords.forEach((k) => related.add(k));
        break;
      }
    }
  }

  related.delete(lower);
  return [...related].slice(0, 8);
}

/** Get query autocompletion suggestions */
function getSuggestions(query, history = []) {
  if (!query || typeof query !== 'string') return [];
  const text = query.trim().toLowerCase();
  if (text.length < 2) return [];

  const results = [];

  // Check history first
  if (Array.isArray(history)) {
    for (const item of history) {
      const q = typeof item === 'string' ? item : (item && item.query);
      if (q && q.toLowerCase().includes(text) && q.toLowerCase() !== text) {
        if (!results.includes(q)) results.push(q);
      }
    }
  }

  // Check expansions
  for (const [key, val] of Object.entries(EXPANSIONS)) {
    if (key.startsWith(text) && !results.includes(key)) {
      results.push(key);
    }
    if (val.full.toLowerCase().startsWith(text) && !results.includes(val.full)) {
      results.push(val.full);
    }
    for (const term of val.terms) {
      if (term.toLowerCase().startsWith(text) && !results.includes(term)) {
        results.push(term);
      }
    }
  }

  // Check vocabulary
  for (const word of VOCABULARY) {
    if (word.startsWith(text) && !results.includes(word)) {
      results.push(word);
    }
  }

  return results.slice(0, 8);
}

module.exports = {
  VOCABULARY,
  EXPANSIONS,
  levenshtein,
  checkTypos,
  parseQuery,
  expandQuery,
  getRelatedKeywords,
  getSuggestions
};
