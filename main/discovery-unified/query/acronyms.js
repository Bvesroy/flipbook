'use strict';

/**
 * Curated, bounded acronym / abbreviation expansion for the Flipbook
 * Discovery Engine query-understanding subsystem.
 *
 * Pure CommonJS: frozen literal data, no Electron, no network, no timers, no
 * randomness. Identical text always yields identical, ordered expansions.
 * The map is deliberately small and weighted toward science and engineering
 * so it can be shipped offline as a deterministic recall aid — it is not a
 * general-purpose abbreviation corpus.
 */

/** Hard cap on acronym expansions emitted for one text. @type {number} */
const MAX_ACRONYM_EXPANSIONS = 8;

/**
 * Domain-grouped, hand-curated acronym map. Keys are the uppercase surface
 * form; values are ordered full forms (most common first). Every value array
 * is frozen. @type {Readonly<Record<string, readonly string[]>>}
 */
const ACRONYM_MAP = Object.freeze({
  // Physics / space / propulsion
  SRM: Object.freeze(['solid rocket motor']),
  CFD: Object.freeze(['computational fluid dynamics']),
  GR: Object.freeze(['general relativity']),
  QM: Object.freeze(['quantum mechanics']),
  QFT: Object.freeze(['quantum field theory']),
  QED: Object.freeze(['quantum electrodynamics']),
  QCD: Object.freeze(['quantum chromodynamics']),
  LIGO: Object.freeze(['laser interferometer gravitational-wave observatory']),
  CERN: Object.freeze(['European Organization for Nuclear Research']),
  NASA: Object.freeze(['National Aeronautics and Space Administration']),
  LEO: Object.freeze(['low Earth orbit']),
  GTO: Object.freeze(['geostationary transfer orbit']),
  ISP: Object.freeze(['specific impulse']),
  LOX: Object.freeze(['liquid oxygen']),
  TPS: Object.freeze(['thermal protection system']),
  LES: Object.freeze(['large eddy simulation']),
  DNS: Object.freeze(['direct numerical simulation']),
  AMR: Object.freeze(['adaptive mesh refinement']),
  EOS: Object.freeze(['equation of state']),
  FWHM: Object.freeze(['full width at half maximum']),
  SNR: Object.freeze(['signal to noise ratio']),

  // Mathematics / computation
  ODE: Object.freeze(['ordinary differential equation']),
  PDE: Object.freeze(['partial differential equation']),
  FEM: Object.freeze(['finite element method']),
  MCMC: Object.freeze(['Markov chain Monte Carlo']),
  SVD: Object.freeze(['singular value decomposition']),
  PCA: Object.freeze(['principal component analysis']),
  HPC: Object.freeze(['high performance computing']),
  GPU: Object.freeze(['graphics processing unit']),
  CPU: Object.freeze(['central processing unit']),
  FPGA: Object.freeze(['field programmable gate array']),
  MEMS: Object.freeze(['microelectromechanical systems']),
  RF: Object.freeze(['radio frequency']),
  THz: Object.freeze(['terahertz radiation']),
  UV: Object.freeze(['ultraviolet']),
  IR: Object.freeze(['infrared']),

  // AI / ML / robotics
  AI: Object.freeze(['artificial intelligence']),
  ML: Object.freeze(['machine learning']),
  LLM: Object.freeze(['large language model']),
  NLP: Object.freeze(['natural language processing']),
  CV: Object.freeze(['computer vision']),
  RL: Object.freeze(['reinforcement learning']),
  ANN: Object.freeze(['artificial neural network']),
  CNN: Object.freeze(['convolutional neural network']),
  RNN: Object.freeze(['recurrent neural network']),
  GAN: Object.freeze(['generative adversarial network']),
  RAG: Object.freeze(['retrieval augmented generation']),
  SLAM: Object.freeze(['simultaneous localization and mapping']),
  PID: Object.freeze(['proportional integral derivative control']),
  UAV: Object.freeze(['unmanned aerial vehicle']),
  LIDAR: Object.freeze(['light detection and ranging']),

  // Chemistry / materials
  DFT: Object.freeze(['density functional theory', 'discrete Fourier transform']),
  NMR: Object.freeze(['nuclear magnetic resonance']),
  HPLC: Object.freeze(['high performance liquid chromatography']),
  GC: Object.freeze(['gas chromatography']),
  SEM: Object.freeze(['scanning electron microscopy']),
  TEM: Object.freeze(['transmission electron microscopy']),
  XRD: Object.freeze(['X-ray diffraction']),

  // Biology / medicine
  DNA: Object.freeze(['deoxyribonucleic acid']),
  RNA: Object.freeze(['ribonucleic acid']),
  MRNA: Object.freeze(['messenger RNA']),
  CRISPR: Object.freeze(['clustered regularly interspaced short palindromic repeats']),
  PCR: Object.freeze(['polymerase chain reaction']),
  ATP: Object.freeze(['adenosine triphosphate']),
  MRI: Object.freeze(['magnetic resonance imaging']),
  CT: Object.freeze(['computed tomography']),
  PET: Object.freeze(['positron emission tomography']),
  EEG: Object.freeze(['electroencephalography']),
  ECG: Object.freeze(['electrocardiography'])
});

/** Provenance note, kept with the data for reviewers. @type {Readonly<{basis:string, method:string}>} */
const ACRONYM_SOURCES = Object.freeze({
  basis: 'Standard acronyms used in physics, aerospace, mathematics, computing, chemistry and biomedicine.',
  method: 'Hand-curated literal full forms for offline query recall; no scraping, no network, no model output.'
});

/**
 * Case-insensitive dedupe that keeps first occurrence.
 * @param {Array<string>} list
 * @returns {string[]}
 */
function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Find known acronyms in text and return explainable records. Surface tokens
 * are matched case-insensitively ("srm" expands like "SRM") and the record's
 * `term` is the canonical uppercase form.
 *
 * @param {unknown} text
 * @param {{max?:number}=} options - `max` overrides the per-text expansion cap
 * @returns {Array<{source:'acronym', term:string, expansion:string}>}
 */
function findAcronyms(text, options) {
  const cfg = options && typeof options === 'object' ? options : {};
  let max = Number(cfg.max);
  if (!Number.isFinite(max)) max = MAX_ACRONYM_EXPANSIONS;
  max = Math.max(0, Math.floor(max));

  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  const tokens = raw.match(/[A-Za-z][A-Za-z0-9]{0,7}/g) || [];
  const records = [];
  const seenExpansions = new Set();

  for (const token of tokens) {
    const key = token.toUpperCase();
    const forms = ACRONYM_MAP[key];
    if (!forms) continue;
    for (const form of forms) {
      const marker = form.toLowerCase();
      if (seenExpansions.has(marker)) continue;
      seenExpansions.add(marker);
      records.push({ source: 'acronym', term: key, expansion: form });
      if (records.length >= max) return records;
    }
  }
  return records;
}

/**
 * Convenience form: just the expansion strings, in first-match order.
 * @param {unknown} text
 * @param {{max?:number}=} options
 * @returns {string[]}
 */
function expandAcronyms(text, options) {
  return dedupe(findAcronyms(text, options).map(function toTerm(record) {
    return record.expansion;
  }));
}

/** @returns {number} number of known acronym keys */
function acronymCount() {
  return Object.keys(ACRONYM_MAP).length;
}

module.exports = {
  ACRONYM_MAP,
  ACRONYM_SOURCES,
  MAX_ACRONYM_EXPANSIONS,
  findAcronyms,
  expandAcronyms,
  acronymCount
};
