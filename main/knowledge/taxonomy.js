/* ============================================================================
   Knowledge Evolution: the curated subject map.

   This file is a *curriculum map*, not a claim about the reader. It exists so
   that three things can be stated honestly:

     - a research path can order prerequisites without inventing them;
     - a gap report can say "this prerequisite is not represented in the papers
       you saved" and point at the edge that made it a prerequisite;
     - the graph can draw a `prerequisite` edge that came from a declared source
       rather than from a similarity score.

   Every edge in here is authored and reviewed. Nothing is generated at runtime.
   A missing prerequisite is a *curated* omission, not evidence about the field,
   which is why the module never derives a prerequisite from co-occurrence.

   Matching a reader's words to an entry is deliberately conservative: an alias
   must appear as a whole phrase after folding case, diacritics and punctuation.
   "AI" does not match inside "said"; "control" does not silently become
   "control theory". When nothing matches, callers get `null` and must say so
   instead of guessing a nearby field.
   ========================================================================== */

const DISCIPLINES = [
  { id: 'mathematics', label: 'Mathematics' },
  { id: 'physics', label: 'Physics' },
  { id: 'chemistry', label: 'Chemistry' },
  { id: 'biology', label: 'Biology' },
  { id: 'medicine', label: 'Medicine' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'computer-science', label: 'Computer Science' },
  { id: 'earth-science', label: 'Earth Science' },
  { id: 'social-science', label: 'Social Science' },
  { id: 'economics', label: 'Economics' },
  { id: 'humanities', label: 'Humanities' }
];

/**
 * One entry per subject.
 *
 * `prerequisites` lists subjects that a reader is normally expected to have met
 * before this one. It is intentionally sparse: only edges the curriculum makes
 * defensible are present, so a path never grows a fabricated dependency just to
 * look thorough.
 */
const SUBJECTS = [
  // ------------------------------------------------------------ foundations --
  { id: 'mathematical-notation', label: 'Mathematical Notation', discipline: 'mathematics', prerequisites: [] },
  { id: 'calculus', label: 'Calculus', discipline: 'mathematics', aliases: ['differential calculus', 'integral calculus', 'real analysis'], prerequisites: ['mathematical-notation'] },
  { id: 'linear-algebra', label: 'Linear Algebra', discipline: 'mathematics', aliases: ['matrix algebra', 'vectors and matrices'], prerequisites: ['mathematical-notation'] },
  { id: 'geometry', label: 'Geometry', discipline: 'mathematics', aliases: ['euclidean geometry', 'differential geometry'], prerequisites: ['linear-algebra'] },
  { id: 'discrete-mathematics', label: 'Discrete Mathematics', discipline: 'mathematics', aliases: ['combinatorics', 'logic'], prerequisites: ['mathematical-notation'] },
  { id: 'probability', label: 'Probability', discipline: 'mathematics', aliases: ['probability theory', 'stochastic processes'], prerequisites: ['calculus'] },
  { id: 'statistics', label: 'Statistics', discipline: 'mathematics', aliases: ['statistical inference', 'bayesian statistics'], prerequisites: ['probability'] },
  { id: 'optimization', label: 'Optimization', discipline: 'mathematics', aliases: ['mathematical optimization', 'convex optimization', 'linear programming'], prerequisites: ['calculus', 'linear-algebra'] },
  { id: 'numerical-methods', label: 'Numerical Methods', discipline: 'mathematics', aliases: ['numerical analysis', 'scientific computing'], prerequisites: ['calculus', 'linear-algebra'] },
  { id: 'differential-equations', label: 'Differential Equations', discipline: 'mathematics', aliases: ['ordinary differential equations', 'partial differential equations', 'odes', 'pdes'], prerequisites: ['calculus'] },
  { id: 'graph-theory', label: 'Graph Theory', discipline: 'mathematics', aliases: ['network theory'], prerequisites: ['discrete-mathematics'] },
  { id: 'topology', label: 'Topology', discipline: 'mathematics', prerequisites: ['geometry', 'discrete-mathematics'] },
  { id: 'information-theory', label: 'Information Theory', discipline: 'mathematics', aliases: ['entropy', 'coding theory'], prerequisites: ['probability'] },

  // ----------------------------------------------------------------- physics --
  { id: 'classical-mechanics', label: 'Classical Mechanics', discipline: 'physics', aliases: ['newtonian mechanics', 'lagrangian mechanics', 'hamiltonian mechanics'], prerequisites: ['calculus', 'linear-algebra'] },
  { id: 'electromagnetism', label: 'Electromagnetism', discipline: 'physics', aliases: ['electrodynamics', 'maxwell equations'], prerequisites: ['calculus', 'differential-equations'] },
  { id: 'thermodynamics', label: 'Thermodynamics', discipline: 'physics', aliases: ['statistical mechanics'], prerequisites: ['calculus', 'classical-mechanics'] },
  { id: 'quantum-mechanics', label: 'Quantum Mechanics', discipline: 'physics', aliases: ['quantum theory'], prerequisites: ['linear-algebra', 'calculus', 'differential-equations'] },
  { id: 'fluid-dynamics', label: 'Fluid Dynamics', discipline: 'physics', aliases: ['fluid mechanics', 'aerodynamics'], prerequisites: ['differential-equations', 'classical-mechanics'] },
  { id: 'optics', label: 'Optics', discipline: 'physics', aliases: ['photonics'], prerequisites: ['electromagnetism'] },
  { id: 'condensed-matter', label: 'Condensed Matter Physics', discipline: 'physics', aliases: ['solid state physics'], prerequisites: ['quantum-mechanics', 'thermodynamics'] },
  { id: 'computational-physics', label: 'Computational Physics', discipline: 'physics', aliases: ['scientific simulation'], prerequisites: ['numerical-methods', 'classical-mechanics', 'programming'] },

  // --------------------------------------------------------- computer science --
  { id: 'programming', label: 'Programming', discipline: 'computer-science', aliases: ['software development', 'coding'], prerequisites: [] },
  { id: 'data-structures', label: 'Data Structures', discipline: 'computer-science', prerequisites: ['programming', 'discrete-mathematics'] },
  { id: 'algorithms', label: 'Algorithms', discipline: 'computer-science', aliases: ['algorithm design', 'computational complexity'], prerequisites: ['data-structures', 'discrete-mathematics'] },
  { id: 'operating-systems', label: 'Operating Systems', discipline: 'computer-science', prerequisites: ['data-structures'] },
  { id: 'networking', label: 'Computer Networking', discipline: 'computer-science', aliases: ['network protocols'], prerequisites: ['operating-systems'] },
  { id: 'databases', label: 'Databases', discipline: 'computer-science', aliases: ['database systems', 'data management'], prerequisites: ['data-structures'] },
  { id: 'distributed-systems', label: 'Distributed Systems', discipline: 'computer-science', prerequisites: ['algorithms', 'networking'] },
  { id: 'cryptography', label: 'Cryptography', discipline: 'computer-science', aliases: ['security protocols'], prerequisites: ['discrete-mathematics', 'probability', 'algorithms'] },
  { id: 'computer-graphics', label: 'Computer Graphics', discipline: 'computer-science', aliases: ['rendering'], prerequisites: ['linear-algebra', 'geometry', 'programming'] },
  { id: 'compilers', label: 'Compilers', discipline: 'computer-science', aliases: ['programming languages'], prerequisites: ['algorithms', 'data-structures'] },
  { id: 'human-computer-interaction', label: 'Human-Computer Interaction', discipline: 'computer-science', aliases: ['hci', 'interaction design'], prerequisites: ['design-methods', 'psychology'] },
  { id: 'design-methods', label: 'Design Methods', discipline: 'engineering', aliases: ['design research', 'user research'], prerequisites: [] },

  // ------------------------------------------------------ artificial intelligence --
  { id: 'machine-learning', label: 'Machine Learning', discipline: 'computer-science', aliases: ['ml', 'statistical learning'], prerequisites: ['linear-algebra', 'probability', 'optimization', 'statistics'] },
  { id: 'neural-networks', label: 'Neural Networks', discipline: 'computer-science', aliases: ['artificial neural networks', 'ann'], prerequisites: ['machine-learning', 'optimization'] },
  { id: 'deep-learning', label: 'Deep Learning', discipline: 'computer-science', aliases: ['deep neural networks'], prerequisites: ['neural-networks', 'optimization'] },
  { id: 'computer-vision', label: 'Computer Vision', discipline: 'computer-science', aliases: ['vision', 'image understanding'], prerequisites: ['linear-algebra', 'signal-processing', 'machine-learning', 'optimization'] },
  { id: 'natural-language-processing', label: 'Natural Language Processing', discipline: 'computer-science', aliases: ['nlp', 'language models', 'computational linguistics'], prerequisites: ['deep-learning', 'probability', 'linguistics'] },
  { id: 'reinforcement-learning', label: 'Reinforcement Learning', discipline: 'computer-science', aliases: ['rl', 'markov decision processes'], prerequisites: ['machine-learning', 'probability', 'optimization', 'control-theory'] },
  { id: 'representation-learning', label: 'Representation Learning', discipline: 'computer-science', aliases: ['embeddings', 'self-supervised learning'], prerequisites: ['deep-learning', 'statistics'] },
  { id: 'generative-models', label: 'Generative Models', discipline: 'computer-science', aliases: ['generative ai', 'diffusion models', 'variational autoencoders'], prerequisites: ['deep-learning', 'probability', 'information-theory'] },
  { id: 'graph-neural-networks', label: 'Graph Neural Networks', discipline: 'computer-science', aliases: ['gnn', 'geometric deep learning'], prerequisites: ['deep-learning', 'graph-theory'] },
  { id: 'ai-safety', label: 'AI Safety', discipline: 'computer-science', aliases: ['alignment', 'ai alignment'], prerequisites: ['machine-learning', 'statistics'] },
  { id: 'causal-inference', label: 'Causal Inference', discipline: 'mathematics', aliases: ['causality', 'causal models'], prerequisites: ['probability', 'statistics'] },

  // --------------------------------------------------------- signals and control --
  { id: 'signal-processing', label: 'Signal Processing', discipline: 'engineering', aliases: ['dsp', 'digital signal processing', 'filtering'], prerequisites: ['calculus', 'linear-algebra', 'differential-equations'] },
  { id: 'control-theory', label: 'Control Theory', discipline: 'engineering', aliases: ['control systems', 'feedback control', 'cybernetics'], prerequisites: ['linear-algebra', 'differential-equations', 'signal-processing'] },
  { id: 'state-estimation', label: 'State Estimation', discipline: 'engineering', aliases: ['kalman filter', 'kalman filtering', 'bayesian filtering', 'particle filter'], prerequisites: ['probability', 'linear-algebra', 'control-theory'] },
  { id: 'sensor-fusion', label: 'Sensor Fusion', discipline: 'engineering', aliases: ['multi-sensor fusion', 'inertial navigation'], prerequisites: ['state-estimation', 'signal-processing', 'probability'] },
  { id: 'trajectory-optimization', label: 'Trajectory Optimization', discipline: 'engineering', aliases: ['motion planning optimization', 'optimal control'], prerequisites: ['optimization', 'control-theory', 'numerical-methods'] },
  { id: 'embedded-systems', label: 'Embedded Systems', discipline: 'engineering', aliases: ['firmware', 'real-time systems'], prerequisites: ['programming', 'operating-systems'] },
  { id: 'mechatronics', label: 'Mechatronics', discipline: 'engineering', aliases: ['electromechanical systems'], prerequisites: ['embedded-systems', 'control-theory', 'classical-mechanics'] },
  { id: 'power-systems', label: 'Power Systems', discipline: 'engineering', aliases: ['power grids'], prerequisites: ['energy-systems', 'control-theory', 'optimization'] },
  { id: 'energy-systems', label: 'Energy Systems', discipline: 'engineering', aliases: ['renewable energy'], prerequisites: ['thermodynamics', 'electromagnetism'] },
  { id: 'manufacturing', label: 'Manufacturing', discipline: 'engineering', aliases: ['production engineering', 'additive manufacturing'], prerequisites: ['mechatronics', 'operations-research'] },

  // ---------------------------------------------------------------- robotics --
  { id: 'robot-kinematics', label: 'Robot Kinematics', discipline: 'engineering', aliases: ['kinematics', 'forward kinematics', 'inverse kinematics', 'robot dynamics'], prerequisites: ['linear-algebra', 'classical-mechanics', 'geometry'] },
  { id: 'robotics', label: 'Robotics', discipline: 'engineering', aliases: ['robot systems'], prerequisites: ['robot-kinematics', 'control-theory'] },
  { id: 'path-planning', label: 'Path Planning', discipline: 'engineering', aliases: ['motion planning', 'route planning'], prerequisites: ['algorithms', 'robotics', 'optimization'] },
  { id: 'slam', label: 'Simultaneous Localization and Mapping', discipline: 'engineering', aliases: ['slam', 'localization and mapping', 'visual odometry'], prerequisites: ['state-estimation', 'computer-vision', 'sensor-fusion', 'optimization'] },
  { id: 'autonomous-navigation', label: 'Autonomous Navigation', discipline: 'engineering', aliases: ['autonomous driving', 'self-driving', 'navigation'], prerequisites: ['path-planning', 'slam', 'control-theory', 'computer-vision'] },
  { id: 'autonomous-robotics', label: 'Autonomous Robotics', discipline: 'engineering', aliases: ['autonomous drones', 'autonomous vehicles', 'mobile robots', 'uav', 'drones', 'quadrotors'], prerequisites: ['robotics', 'control-theory', 'state-estimation', 'sensor-fusion', 'computer-vision', 'trajectory-optimization', 'robot-kinematics'] },
  { id: 'multi-agent-systems', label: 'Multi-Agent Systems', discipline: 'computer-science', aliases: ['swarm robotics', 'multi-robot systems'], prerequisites: ['distributed-systems', 'control-theory', 'reinforcement-learning'] },
  { id: 'humanoid-robotics', label: 'Humanoid Robotics', discipline: 'engineering', aliases: ['legged robots', 'bipedal locomotion'], prerequisites: ['robot-kinematics', 'control-theory', 'trajectory-optimization', 'reinforcement-learning'] },

  // ------------------------------------------------------------- aerospace --
  { id: 'orbital-mechanics', label: 'Orbital Mechanics', discipline: 'engineering', aliases: ['astrodynamics', 'spacecraft dynamics'], prerequisites: ['classical-mechanics', 'differential-equations'] },
  { id: 'aerospace-engineering', label: 'Aerospace Engineering', discipline: 'engineering', aliases: ['aeronautics', 'astronautics', 'spacecraft'], prerequisites: ['classical-mechanics', 'fluid-dynamics', 'control-theory', 'numerical-methods'] },
  { id: 'flight-dynamics', label: 'Flight Dynamics', discipline: 'engineering', aliases: ['flight control', 'aircraft dynamics'], prerequisites: ['aerospace-engineering', 'control-theory', 'state-estimation'] },
  { id: 'propulsion', label: 'Propulsion', discipline: 'engineering', aliases: ['rocket propulsion', 'jet engines'], prerequisites: ['thermodynamics', 'fluid-dynamics'] },
  { id: 'satellite-systems', label: 'Satellite Systems', discipline: 'engineering', aliases: ['space systems', 'spacecraft systems'], prerequisites: ['orbital-mechanics', 'control-theory', 'signal-processing'] },
  { id: 'remote-sensing', label: 'Remote Sensing', discipline: 'earth-science', aliases: ['earth observation', 'satellite imagery'], prerequisites: ['signal-processing', 'optics', 'computer-vision'] },
  { id: 'geospatial-analysis', label: 'Geospatial Analysis', discipline: 'earth-science', aliases: ['gis', 'spatial analysis'], prerequisites: ['statistics', 'programming', 'remote-sensing'] },

  // ------------------------------------------------------- life and earth --
  { id: 'chemistry', label: 'Chemistry', discipline: 'chemistry', aliases: ['general chemistry'], prerequisites: [] },
  { id: 'organic-chemistry', label: 'Organic Chemistry', discipline: 'chemistry', prerequisites: ['chemistry'] },
  { id: 'electrochemistry', label: 'Electrochemistry', discipline: 'chemistry', aliases: ['batteries'], prerequisites: ['chemistry', 'thermodynamics'] },
  { id: 'biochemistry', label: 'Biochemistry', discipline: 'biology', aliases: ['molecular biology', 'molecular-biology'], prerequisites: ['organic-chemistry'] },
  { id: 'genetics', label: 'Genetics', discipline: 'biology', aliases: ['genomics'], prerequisites: ['biochemistry', 'statistics'] },
  { id: 'cell-biology', label: 'Cell Biology', discipline: 'biology', prerequisites: ['biochemistry'] },
  { id: 'systems-biology', label: 'Systems Biology', discipline: 'biology', prerequisites: ['cell-biology', 'differential-equations', 'statistics'] },
  { id: 'neuroscience', label: 'Neuroscience', discipline: 'biology', aliases: ['computational neuroscience', 'brain science'], prerequisites: ['cell-biology', 'signal-processing', 'statistics'] },
  { id: 'psychology', label: 'Psychology', discipline: 'social-science', aliases: ['cognitive psychology'], prerequisites: ['statistics'] },
  { id: 'cognitive-science', label: 'Cognitive Science', discipline: 'social-science', prerequisites: ['neuroscience', 'psychology', 'linguistics'] },
  { id: 'linguistics', label: 'Linguistics', discipline: 'humanities', aliases: ['syntax', 'semantics', 'phonology'], prerequisites: ['discrete-mathematics'] },
  { id: 'epidemiology', label: 'Epidemiology', discipline: 'medicine', aliases: ['public health'], prerequisites: ['statistics', 'biology'] },
  { id: 'bioinformatics', label: 'Bioinformatics', discipline: 'biology', aliases: ['computational biology'], prerequisites: ['statistics', 'algorithms', 'biochemistry'] },
  { id: 'ecology', label: 'Ecology', discipline: 'biology', aliases: ['ecosystem science'], prerequisites: ['biology', 'statistics', 'differential-equations'] },
  { id: 'climate-science', label: 'Climate Science', discipline: 'earth-science', aliases: ['climate modeling', 'atmospheric science'], prerequisites: ['fluid-dynamics', 'thermodynamics', 'statistics'] },
  { id: 'materials-science', label: 'Materials Science', discipline: 'engineering', aliases: ['nanomaterials'], prerequisites: ['thermodynamics', 'quantum-mechanics', 'chemistry'] },

  // ------------------------------------------------ economics and operations --
  { id: 'economics', label: 'Economics', discipline: 'economics', aliases: ['microeconomics', 'macroeconomics'], prerequisites: ['statistics', 'optimization'] },
  { id: 'econometrics', label: 'Econometrics', discipline: 'economics', prerequisites: ['statistics', 'economics'] },
  { id: 'game-theory', label: 'Game Theory', discipline: 'economics', prerequisites: ['probability', 'optimization'] },
  { id: 'operations-research', label: 'Operations Research', discipline: 'engineering', aliases: ['operations management', 'or'], prerequisites: ['optimization', 'probability', 'algorithms'] },
  { id: 'supply-chain', label: 'Supply Chain Management', discipline: 'engineering', aliases: ['logistics'], prerequisites: ['operations-research', 'economics'] },
  { id: 'finance', label: 'Finance', discipline: 'economics', aliases: ['financial engineering', 'quantitative finance'], prerequisites: ['statistics', 'economics', 'optimization'] },
  { id: 'urban-planning', label: 'Urban Planning', discipline: 'social-science', aliases: ['urban science', 'city planning'], prerequisites: ['geospatial-analysis', 'economics'] },

  // ------------------------------------------------------------ computing edges --
  { id: 'quantum-computing', label: 'Quantum Computing', discipline: 'computer-science', aliases: ['quantum information'], prerequisites: ['quantum-mechanics', 'linear-algebra', 'algorithms'] },
  { id: 'computer-architecture', label: 'Computer Architecture', discipline: 'computer-science', aliases: ['hardware design'], prerequisites: ['operating-systems', 'discrete-mathematics'] },
  { id: 'parallel-computing', label: 'Parallel Computing', discipline: 'computer-science', aliases: ['gpu computing', 'high performance computing', 'hpc'], prerequisites: ['algorithms', 'computer-architecture'] },
  { id: 'computer-aided-design', label: 'Computer-Aided Design', discipline: 'engineering', aliases: ['cad', 'computational design'], prerequisites: ['geometry', 'programming'] }
];

/** Alias index built once; keys are folded phrases. */
const ALIAS_INDEX = new Map();
const SUBJECT_INDEX = new Map();

for (const subject of SUBJECTS) {
  SUBJECT_INDEX.set(subject.id, subject);
  const phrases = [subject.label, subject.id, ...(subject.aliases || [])];
  for (const phrase of phrases) {
    const key = fold(phrase);
    if (!key) continue;
    // A later entry never steals an earlier phrase; first author wins so the
    // map is stable if two entries ever share an alias by mistake.
    if (!ALIAS_INDEX.has(key)) ALIAS_INDEX.set(key, subject.id);
  }
}

/** Fold text for matching: lowercase, diacritics stripped, punctuation spaces. */
function fold(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The longest alias first, so "autonomous robotics" beats "robotics". */
const ALIAS_PHRASES = [...ALIAS_INDEX.keys()].sort((a, b) => b.length - a.length);

/** Word count per alias, used to avoid matching inside a longer phrase wrongly. */
function containsPhrase(haystack, phrase) {
  if (!phrase || !haystack) return false;
  const padded = ` ${haystack} `;
  return padded.includes(` ${phrase} `);
}

/**
 * Find every curated subject mentioned in a piece of text.
 *
 * @param {string} text
 * @param {{limit?: number}} [options]
 * @returns {Array<{ id: string, label: string, discipline: string, matched: string }>}
 */
function matchSubjects(text, options = {}) {
  const folded = fold(text);
  if (!folded) return [];
  const limit = Number.isFinite(options.limit) ? options.limit : 24;
  const found = new Map();
  for (const phrase of ALIAS_PHRASES) {
    if (!containsPhrase(folded, phrase)) continue;
    const id = ALIAS_INDEX.get(phrase);
    const subject = SUBJECT_INDEX.get(id);
    if (!subject) continue;
    const previous = found.get(id);
    // Keep the longest phrase as the explanation for the match.
    if (!previous || phrase.length > previous.matched.length) {
      found.set(id, { id, label: subject.label, discipline: subject.discipline, matched: phrase });
    }
    if (found.size >= limit) break;
  }
  return [...found.values()];
}

/** Resolve one exact label, alias or id. Returns `null` when unknown. */
function subjectFor(value) {
  const key = fold(value);
  if (!key) return null;
  const id = ALIAS_INDEX.get(key);
  return id ? SUBJECT_INDEX.get(id) : null;
}

function subjectById(id) {
  return SUBJECT_INDEX.get(String(id || '')) || null;
}

/**
 * Topological order of the prerequisites of a subject, foundations first.
 *
 * Cycles cannot happen in the curated data, but the walk is defensive: a cycle
 * is reported as `{ cycle: [...] }` instead of recursing forever.
 *
 * @param {string} id
 * @param {{includeSelf?: boolean}} [options]
 */
function prerequisiteOrder(id, options = {}) {
  const root = SUBJECT_INDEX.get(String(id || ''));
  if (!root) return { ok: false, reason: 'unknown-subject', order: [], cycle: null };
  const order = [];
  const state = new Map(); // id -> 'visiting' | 'done'
  const stack = [];

  function visit(current) {
    const mark = state.get(current.id);
    if (mark === 'done') return null;
    if (mark === 'visiting') {
      const at = stack.indexOf(current.id);
      return stack.slice(at >= 0 ? at : 0);
    }
    state.set(current.id, 'visiting');
    stack.push(current.id);
    for (const prerequisiteId of current.prerequisites || []) {
      const prerequisite = SUBJECT_INDEX.get(prerequisiteId);
      if (!prerequisite) continue;
      const cycle = visit(prerequisite);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(current.id, 'done');
    order.push(current);
    return null;
  }

  const cycle = visit(root);
  if (cycle) return { ok: false, reason: 'cycle', order: [], cycle };
  const result = options.includeSelf === false ? order.filter((entry) => entry.id !== root.id) : order;
  return { ok: true, order: result, cycle: null };
}

/** Every curated edge, as graph data. Sorted so a build is deterministic. */
function prerequisiteEdges() {
  const edges = [];
  for (const subject of SUBJECTS) {
    for (const prerequisite of subject.prerequisites) {
      if (!SUBJECT_INDEX.has(prerequisite)) continue; // authoring guard
      edges.push({ from: prerequisite, to: subject.id });
    }
  }
  return edges.sort((a, b) => `${a.from}->${a.to}`.localeCompare(`${b.from}->${b.to}`));
}

function disciplineLabel(id) {
  const found = DISCIPLINES.find((entry) => entry.id === id);
  return found ? found.label : String(id || '');
}

module.exports = {
  DISCIPLINES,
  SUBJECTS,
  fold,
  matchSubjects,
  subjectFor,
  subjectById,
  prerequisiteOrder,
  prerequisiteEdges,
  disciplineLabel
};
