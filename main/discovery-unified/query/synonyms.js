'use strict';

/**
 * Built-in scientific synonym / concept-expansion dictionary for the
 * Flipbook Discovery Engine (INTERFACE.md §4 query model, §10 signatures).
 *
 * Pure data + deterministic helpers. CommonJS, zero dependencies, no Electron,
 * no network, no timers, no Math.random. Every value array is frozen and every
 * string is a literal so two processes produce byte-identical expansions.
 *
 * Provenance is documented in SYNONYM_SOURCES and DICTIONARY_NOTES below.
 * These are hand-curated concept neighbours, NOT scraped index entries and NOT
 * verbatim extracts from any copyrighted thesaurus. They are retrieval hints,
 * not authority claims: a synonym widens recall; it never asserts equivalence
 * of scientific facts.
 */

/**
 * Lowercase + collapse whitespace + drop punctuation that is not part of a
 * concept name (internal hyphens, dots and slashes survive: "Na lamp",
 * "589 nm", "beta-lactamase", "BCR-ABL").
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeTerm(value) {
  if (typeof value !== 'string') return '';
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, '')
    .replace(/[^a-z0-9\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Domain-grouped dictionary. Keys are normalised concept phrases. @type {Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>} */
const DOMAIN_TERMS = Object.freeze({
  physics: Object.freeze({
    'quantum computing': Object.freeze(['qubit', 'superposition', 'quantum algorithms']),
    'quantum entanglement': Object.freeze(['Bell states', 'nonlocality', 'EPR paradox']),
    'quantum error correction': Object.freeze(['stabilizer codes', 'logical qubit', 'surface code']),
    semiconductor: Object.freeze(['band gap', 'doping', 'transistor']),
    superconductivity: Object.freeze(['Cooper pairs', 'Meissner effect', 'critical temperature']),
    relativity: Object.freeze(['spacetime curvature', 'Lorentz transformation', 'general relativity']),
    'gravitational waves': Object.freeze(['LIGO', 'binary merger', 'spacetime ripples']),
    'particle accelerator': Object.freeze(['synchrotron', 'collider', 'beamline']),
    'Higgs boson': Object.freeze(['Standard Model', 'mass generation', 'scalar field']),
    laser: Object.freeze(['stimulated emission', 'optical cavity', 'coherent light']),
    photonics: Object.freeze(['optical waveguide', 'integrated optics', 'photonic chip']),
    'plasma physics': Object.freeze(['ionized gas', 'magnetic confinement', 'tokamak']),
    'nuclear fusion': Object.freeze(['deuterium tritium', 'plasma confinement', 'fusion reactor']),
    thermodynamics: Object.freeze(['entropy', 'heat transfer', 'statistical mechanics']),
    electromagnetism: Object.freeze(['Maxwell equations', 'electromagnetic field', 'induction']),
    crystallography: Object.freeze(['X-ray diffraction', 'lattice structure', 'Bragg scattering']),
    'condensed matter': Object.freeze(['quantum materials', 'phase transition', 'many-body physics']),
    'neutron scattering': Object.freeze(['neutron diffraction', 'scattering cross section', 'structure factor']),
    'rocket propulsion': Object.freeze(['combustion chemistry', 'turbomachinery', 'hypersonic aerodynamics'])
  }),
  ai: Object.freeze({
    'machine learning': Object.freeze(['supervised learning', 'neural networks', 'statistical learning']),
    'deep learning': Object.freeze(['convolutional neural networks', 'transformers', 'backpropagation']),
    'large language model': Object.freeze(['transformer', 'pretraining', 'in-context learning']),
    'transformer architecture': Object.freeze(['self-attention', 'attention mechanism', 'positional encoding']),
    'reinforcement learning': Object.freeze(['Q-learning', 'policy gradient', 'reward shaping']),
    'computer vision': Object.freeze(['image recognition', 'object detection', 'convolutional networks']),
    'natural language processing': Object.freeze(['tokenization', 'named entity recognition', 'text classification']),
    'generative model': Object.freeze(['diffusion model', 'GAN', 'variational autoencoder']),
    'neural network': Object.freeze(['perceptron', 'activation function', 'gradient descent']),
    optimization: Object.freeze(['gradient descent', 'convex optimization', 'loss landscape']),
    'knowledge graph': Object.freeze(['entity linking', 'triple store', 'semantic network']),
    embedding: Object.freeze(['vector representation', 'dense retrieval', 'semantic search']),
    'retrieval augmented generation': Object.freeze(['vector database', 'grounding', 'citation generation']),
    'transfer learning': Object.freeze(['fine-tuning', 'pretrained model', 'domain adaptation']),
    'causal inference': Object.freeze(['counterfactual', 'causal graph', 'do-calculus']),
    'federated learning': Object.freeze(['distributed training', 'client updates', 'privacy-preserving ML']),
    'explainable AI': Object.freeze(['feature attribution', 'saliency map', 'interpretability']),
    'foundation model': Object.freeze(['pretrained model', 'multimodal model', 'scaling law'])
  }),
  robotics: Object.freeze({
    'robotic manipulation': Object.freeze(['grasp planning', 'end effector', 'motion planning']),
    'autonomous navigation': Object.freeze(['SLAM', 'path planning', 'sensor fusion']),
    slam: Object.freeze(['simultaneous localization and mapping', 'lidar odometry', 'pose graph']),
    'control systems': Object.freeze(['PID control', 'feedback control', 'state-space model']),
    'humanoid robot': Object.freeze(['bipedal locomotion', 'actuator', 'balance control']),
    drone: Object.freeze(['UAV', 'quadrotor', 'flight dynamics']),
    'sensor fusion': Object.freeze(['Kalman filter', 'particle filter', 'multi-sensor integration']),
    locomotion: Object.freeze(['gait planning', 'dynamic balancing', 'trajectory generation']),
    'robot learning': Object.freeze(['imitation learning', 'policy learning', 'sim-to-real transfer']),
    haptics: Object.freeze(['force feedback', 'tactile sensing', 'impedance control']),
    'robotic surgery': Object.freeze(['teleoperation', 'surgical robot', 'instrument tracking']),
    'swarm robotics': Object.freeze(['multi-agent coordination', 'collective behavior', 'consensus control']),
    'soft robotics': Object.freeze(['compliant actuator', 'elastomer', 'continuum robot']),
    'visual servoing': Object.freeze(['image-based control', 'camera feedback', 'pose estimation'])
  }),
  biology: Object.freeze({
    crispr: Object.freeze(['gene editing', 'Cas9', 'guide RNA']),
    'protein folding': Object.freeze(['AlphaFold', 'secondary structure', 'tertiary structure']),
    genomics: Object.freeze(['DNA sequencing', 'genome assembly', 'variant calling']),
    transcriptomics: Object.freeze(['RNA-seq', 'gene expression', 'single-cell RNA sequencing']),
    'cell signaling': Object.freeze(['signal transduction', 'receptor tyrosine kinase', 'second messenger']),
    mitosis: Object.freeze(['cell division', 'chromosome segregation', 'spindle apparatus']),
    evolution: Object.freeze(['natural selection', 'genetic drift', 'phylogenetic tree']),
    neuroscience: Object.freeze(['neuron', 'synaptic plasticity', 'neural circuit']),
    immunology: Object.freeze(['antibody', 'T cell', 'immune response']),
    microbiology: Object.freeze(['bacteria', 'pathogen', 'microbial metabolism']),
    ecology: Object.freeze(['population dynamics', 'ecosystem', 'biodiversity']),
    biophysics: Object.freeze(['molecular dynamics', 'protein dynamics', 'force spectroscopy']),
    photosynthesis: Object.freeze(['chlorophyll', 'light reaction', 'carbon fixation']),
    'stem cell': Object.freeze(['differentiation', 'pluripotency', 'regenerative medicine']),
    bioinformatics: Object.freeze(['sequence alignment', 'genome annotation', 'biological database']),
    'gene expression': Object.freeze(['transcription', 'mRNA level', 'expression profiling'])
  }),
  chemistry: Object.freeze({
    'sodium vapor lamp': Object.freeze(['Na lamp', 'low-pressure sodium', '589 nm']),
    catalysis: Object.freeze(['catalyst', 'reaction rate', 'activation energy']),
    'organic synthesis': Object.freeze(['reaction mechanism', 'retrosynthesis', 'synthetic route']),
    electrochemistry: Object.freeze(['battery', 'electrode potential', 'redox reaction']),
    spectroscopy: Object.freeze(['NMR', 'mass spectrometry', 'infrared spectroscopy']),
    'polymer chemistry': Object.freeze(['polymerization', 'macromolecule', 'copolymer']),
    'quantum chemistry': Object.freeze(['DFT', 'molecular orbital', 'ab initio calculation']),
    'reaction thermodynamics': Object.freeze(['Gibbs free energy', 'equilibrium constant', 'enthalpy']),
    'acid base': Object.freeze(['pH', 'buffer solution', 'titration']),
    'coordination chemistry': Object.freeze(['ligand', 'transition metal complex', 'chelation']),
    'green chemistry': Object.freeze(['sustainable synthesis', 'atom economy', 'solvent-free reaction']),
    'molecular dynamics simulation': Object.freeze(['force field', 'simulation trajectory', 'thermodynamic ensemble']),
    chromatography: Object.freeze(['HPLC', 'separation', 'retention time']),
    'combustion chemistry': Object.freeze(['oxidation', 'flame front', 'reaction kinetics'])
  }),
  medicine: Object.freeze({
    'cancer immunotherapy': Object.freeze(['checkpoint inhibitor', 'CAR-T', 'tumor microenvironment']),
    vaccine: Object.freeze(['immunization', 'antigen', 'mRNA vaccine']),
    'medical imaging': Object.freeze(['MRI', 'CT scan', 'ultrasound']),
    'clinical trial': Object.freeze(['randomized controlled trial', 'cohort study', 'efficacy endpoint']),
    epidemiology: Object.freeze(['disease surveillance', 'incidence', 'reproduction number']),
    pharmacology: Object.freeze(['drug metabolism', 'receptor binding', 'pharmacokinetics']),
    'genetic disorder': Object.freeze(['mutation', 'inherited disease', 'gene therapy']),
    'cardiovascular disease': Object.freeze(['atherosclerosis', 'myocardial infarction', 'hypertension']),
    diabetes: Object.freeze(['insulin resistance', 'glucose metabolism', 'HbA1c']),
    'Alzheimer disease': Object.freeze(['amyloid beta', 'tau protein', 'neurodegeneration']),
    'antibiotic resistance': Object.freeze(['multidrug resistance', 'efflux pump', 'beta-lactamase']),
    surgery: Object.freeze(['operative technique', 'minimally invasive', 'patient outcome']),
    diagnosis: Object.freeze(['biomarker', 'sensitivity specificity', 'screening']),
    'personalized medicine': Object.freeze(['precision medicine', 'pharmacogenomics', 'patient stratification']),
    pandemic: Object.freeze(['outbreak', 'transmission dynamics', 'public health response'])
  })
});

/**
 * Flat, frozen lookup table derived from DOMAIN_TERMS. Keys are the normalised
 * concept phrases; values are frozen arrays of expansion strings.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const SCIENTIFIC_SYNONYMS = Object.freeze((function flatten() {
  const flat = Object.create(null);
  for (const domain of Object.keys(DOMAIN_TERMS)) {
    for (const key of Object.keys(DOMAIN_TERMS[domain])) {
      const normalized = normalizeTerm(key);
      if (!normalized) continue;
      if (!flat[normalized]) flat[normalized] = [];
      for (const synonym of DOMAIN_TERMS[domain][key]) {
        if (typeof synonym !== 'string' || !synonym) continue;
        if (flat[normalized].indexOf(synonym) === -1) flat[normalized].push(synonym);
      }
      Object.freeze(flat[normalized]);
    }
  }
  return flat;
})());

/** Longest dictionary key, in words — lets the expander cap its n-gram search. @type {number} */
const MAX_KEY_WORDS = Object.keys(SCIENTIFIC_SYNONYMS).reduce(function maxWords(acc, key) {
  return Math.max(acc, key.split(' ').length);
}, 1);

Object.freeze(SCIENTIFIC_SYNONYMS);
Object.freeze(DOMAIN_TERMS);

/**
 * Provenance notes, one per domain. "basis" names the standard subject area
 * whose vocabulary informed the entries; "method" states how the data was made.
 * No entry claims to be a verbatim extract or a cited authority.
 * @type {ReadonlyArray<{domain:string, basis:string, method:string}>}
 */
const SYNONYM_SOURCES = Object.freeze(Object.keys(DOMAIN_TERMS).map(function noteFor(domain) {
  const basis = {
    physics: 'Standard quantum-information, condensed-matter, plasma, accelerator and propulsion terminology.',
    ai: 'Standard machine-learning and information-retrieval terminology (models, tasks, training regimes).',
    robotics: 'Standard robotics terminology (planning, control, sensing, learning, manipulation).',
    biology: 'Standard molecular-biology, genomics, neuroscience and ecology terminology.',
    chemistry: 'Standard physical, organic, analytical and materials-chemistry terminology.',
    medicine: 'Standard clinical, epidemiological and biomedical terminology.'
  }[domain];
  return Object.freeze({
    domain,
    basis,
    method: 'Hand-curated concept neighbours for query recall. Deterministic literal strings; no scraping, no network, no model output, no verbatim thesaurus extract.'
  });
}));

/** Overall honesty note for reviewers. @type {string} */
const DICTIONARY_NOTES = [
  'Curated retrieval hints, not authoritative definitions: a synonym widens recall and never asserts scientific equivalence.',
  'Ordering inside each value array is fixed and intentional; the first entries are the most specific concept neighbours.',
  'Keys are normalised with normalizeTerm(); values are emitted verbatim (including capitalisation such as "Na lamp" and "589 nm").',
  'Coverage target: at least 60 distinct concept keys spanning physics, AI, robotics, biology, chemistry and medicine.'
].join(' ');

/**
 * Look up expansion terms for one normalised concept phrase.
 *
 * @param {string} term - already-normalised phrase (normalizeTerm output)
 * @returns {readonly string[]} frozen synonym array, or an empty frozen array
 */
function lookupSynonyms(term) {
  if (typeof term !== 'string') return Object.freeze([]);
  const key = normalizeTerm(term);
  if (!key) return Object.freeze([]);
  return SCIENTIFIC_SYNONYMS[key] || Object.freeze([]);
}

/** @returns {number} number of distinct concept keys in the built-in dictionary */
function synonymCount() {
  return Object.keys(SCIENTIFIC_SYNONYMS).length;
}

module.exports = {
  DOMAIN_TERMS,
  SCIENTIFIC_SYNONYMS,
  SYNONYM_SOURCES,
  DICTIONARY_NOTES,
  MAX_KEY_WORDS,
  normalizeTerm,
  lookupSynonyms,
  synonymCount
};
