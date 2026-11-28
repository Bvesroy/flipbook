/* ============================================================================
   main/search/semantic.js — offline conceptual retrieval.

   The requirement is real: searching "objects used to observe distant galaxies"
   has to surface a telescope book, and "the protein that carries oxygen" has to
   surface haemoglobin — not because those words appear but because the concepts
   are the same. Doing that with a transformer means shipping a runtime and a
   model: 80–300 MB of weights, a native ONNX binary per architecture, and a
   cold-start cost that MacBook Air fans hear. That is the wrong trade for a
   local-first reader, so this module gets the same recalls from three cheap
   layers that live in the same SQLite file:

     1. CONCEPT RINGS — a curated thesaurus of ~40 scientific and general
        domains. Each ring is a set of interchangeable surface forms. This is
        the cold-start layer: it knows "telescope" without having seen a single
        document, and it is the layer that makes the phrase above work on a
        brand-new library.

     2. CO-OCCURRENCE — `sx_cooc`, learned from the library itself at index
        time, term pairs that appear in the same passage. This is the layer that
        adapts: a library about radio astronomy teaches the engine that
        "interferometry" belongs with "array" and "baseline", because those words
        are used together there.

     3. SPARSE VECTORS — each document keeps its top weighted terms as a sparse
        TF-IDF vector (≈300 bytes, not a dense 384-float blob). Cosine against
        the expanded query vector is exact, costs nothing to maintain, and
        survives reindexing without a model version.

   The interface is intentionally the shape an ONNX embedder would have
   (`embed(texts) -> vectors`, `similarity(a, b)`), so a local model can be
   dropped in later without touching the engine. Until then, nothing here needs
   a network, a download, or a GPU.
   ========================================================================== */

'use strict';

const { tokenize, fold, STOPWORDS } = require('../text/search');

/**
 * Concept rings. Surface forms are written lower-case and unstemmed; the
 * matcher folds and stems both sides.
 *
 * `w` is how much an expansion through this ring is trusted. Astronomical
 * vocabulary is unambiguous, so its ring is confident; "model" and "network"
 * mean five different things and their rings are deliberately weak.
 */
const CONCEPTS = [
  { id: 'telescope', w: 0.9, terms: ['telescope', 'telescopes', 'observatory', 'refractor', 'reflector', 'dobsonian', 'catadioptric', 'eyepiece', 'aperture', 'objective lens', 'primary mirror', 'focal ratio', 'light bucket', 'optical tube', 'mount', 'tracking mount', 'go-to mount'] },
  { id: 'astronomy', w: 0.85, terms: ['astronomy', 'astronomical', 'astrophysics', 'celestial', 'cosmos', 'cosmology', 'universe', 'stargazing', 'deep sky', 'night sky', 'amateur astronomy', 'sky survey'] },
  { id: 'deepsky', w: 0.85, terms: ['galaxy', 'galaxies', 'nebula', 'nebulae', 'star cluster', 'quasar', 'pulsar', 'supernova', 'milky way', 'andromeda', 'spiral arms', 'interstellar', 'deep field'] },
  { id: 'spacecraft', w: 0.8, terms: ['space telescope', 'james webb', 'hubble', 'chandra', 'spitzer', 'kepler telescope', 'satellite observatory', 'space probe'] },
  { id: 'solidpropulsion', w: 0.8, terms: ['solid propulsion', 'solid rocket motor', 'solid propellant', 'rocket propulsion', 'propellant grain', 'combustion chamber', 'nozzle', 'specific impulse', 'thrust', 'oxidizer', 'binder', 'burn rate', 'aerospace propulsion', 'launch vehicle', 'orbital mechanics', 'hypersonic aerodynamics', 'rocket nozzle design', 'combustion chemistry', 'aerospace materials'] },
  { id: 'optics', w: 0.8, terms: ['optics', 'optical', 'lens', 'lenses', 'mirror', 'mirrors', 'focal length', 'diffraction', 'aberration', 'collimation', 'interferometry', 'interferometer', 'wavefront'] },
  { id: 'observation', w: 0.75, terms: ['observe', 'observation', 'observing', 'observer', 'survey', 'detect', 'detection', 'photometry', 'spectroscopy', 'sighting', 'eyepiece'] },
  { id: 'binoculars', w: 0.8, terms: ['binoculars', 'binocular', 'monocular', 'spotting scope', 'field glasses', 'opera glass'] },
  { id: 'microscope', w: 0.8, terms: ['microscope', 'microscopy', 'magnification', 'objective', 'coverslip', 'slide', 'electron microscope', 'confocal'] },
  { id: 'physics', w: 0.7, terms: ['physics', 'mechanics', 'thermodynamics', 'electromagnetism', 'relativity', 'quantum', 'particle', 'momentum', 'entropy', 'wave', 'wavelength', 'frequency', 'photon'] },
  { id: 'chemistry', w: 0.75, terms: ['chemistry', 'chemical', 'molecule', 'molecular', 'compound', 'reaction', 'catalyst', 'acid', 'base', 'ph', 'solvent', 'synthesis', 'stoichiometry', 'bond'] },
  { id: 'biology', w: 0.75, terms: ['biology', 'biological', 'cell', 'cellular', 'organism', 'tissue', 'protein', 'enzyme', 'gene', 'genome', 'dna', 'rna', 'organism', 'evolution', 'species', 'metabolism'] },
  { id: 'medicine', w: 0.75, terms: ['medicine', 'medical', 'clinical', 'diagnosis', 'patient', 'therapy', 'treatment', 'disease', 'syndrome', 'pathology', 'pharmacology', 'dose', 'surgery'] },
  { id: 'blood', w: 0.75, terms: ['haemoglobin', 'hemoglobin', 'oxygen transport', 'red blood cell', 'erythrocyte', 'plasma', 'anaemia', 'anemia', 'circulation'] },
  { id: 'neuroscience', w: 0.75, terms: ['neuroscience', 'brain', 'neuron', 'neural', 'synapse', 'cortex', 'cognitive', 'cognition', 'memory', 'perception'] },
  { id: 'math', w: 0.7, terms: ['mathematics', 'maths', 'theorem', 'proof', 'lemma', 'algebra', 'calculus', 'geometry', 'topology', 'probability', 'statistics', 'matrix', 'integral', 'derivative'] },
  { id: 'computing', w: 0.7, terms: ['computer', 'computing', 'software', 'program', 'programming', 'algorithm', 'compiler', 'operating system', 'database', 'network', 'protocol', 'kernel', 'distributed'] },
  { id: 'machinelearning', w: 0.7, terms: ['machine learning', 'deep learning', 'neural network', 'training', 'inference', 'model architecture', 'gradient', 'embedding', 'transformer', 'attention'] },
  { id: 'engineering', w: 0.7, terms: ['engineering', 'mechanical', 'electrical', 'structural', 'materials', 'tolerance', 'torque', 'beam', 'circuit', 'bearing', 'actuator'] },
  { id: 'history', w: 0.7, terms: ['history', 'historical', 'century', 'empire', 'revolution', 'dynasty', 'antiquity', 'medieval', 'colonial', 'treaty', 'war'] },
  { id: 'philosophy', w: 0.7, terms: ['philosophy', 'philosophical', 'ethics', 'epistemology', 'metaphysics', 'ontology', 'logic', 'phenomenology', 'consciousness'] },
  { id: 'law', w: 0.7, terms: ['law', 'legal', 'statute', 'regulation', 'court', 'jurisdiction', 'contract', 'liability', 'plaintiff', 'precedent'] },
  { id: 'economics', w: 0.7, terms: ['economics', 'economy', 'market', 'inflation', 'monetary', 'fiscal', 'trade', 'capital', 'gdp', 'investment', 'supply demand'] },
  { id: 'business', w: 0.65, terms: ['business', 'management', 'strategy', 'startup', 'marketing', 'customer', 'revenue', 'operations', 'leadership', 'product'] },
  { id: 'psychology', w: 0.7, terms: ['psychology', 'behaviour', 'behavior', 'emotion', 'motivation', 'personality', 'anxiety', 'therapy', 'trauma'] },
  { id: 'art', w: 0.65, terms: ['art', 'painting', 'sculpture', 'drawing', 'composition', 'pigment', 'canvas', 'renaissance', 'aesthetic', 'gallery'] },
  { id: 'music', w: 0.65, terms: ['music', 'musical', 'harmony', 'melody', 'rhythm', 'chord', 'scale', 'instrument', 'orchestra', 'composition'] },
  { id: 'literature', w: 0.65, terms: ['literature', 'novel', 'poetry', 'narrative', 'fiction', 'prose', 'author', 'character', 'metaphor', 'essay'] },
  { id: 'language', w: 0.65, terms: ['language', 'linguistics', 'grammar', 'syntax', 'semantics', 'phonology', 'translation', 'vocabulary', 'etymology'] },
  { id: 'cooking', w: 0.65, terms: ['cooking', 'recipe', 'cuisine', 'kitchen', 'ingredient', 'bake', 'roast', 'sauce', 'dough', 'flavour', 'flavor', 'chef'] },
  { id: 'travel', w: 0.6, terms: ['travel', 'journey', 'itinerary', 'city', 'map', 'tourism', 'landscape', 'region', 'route'] },
  { id: 'climate', w: 0.7, terms: ['climate', 'weather', 'atmosphere', 'carbon', 'emissions', 'warming', 'glacier', 'ocean', 'ecosystem', 'biodiversity', 'sustainability'] },
  { id: 'geology', w: 0.7, terms: ['geology', 'mineral', 'sediment', 'fossil', 'tectonic', 'volcano', 'earthquake', 'strata', 'erosion'] },
  { id: 'architecture', w: 0.65, terms: ['architecture', 'building', 'facade', 'structure', 'plan', 'section', 'concrete', 'steel', 'urban', 'housing'] },
  { id: 'photography', w: 0.7, terms: ['photography', 'camera', 'exposure', 'aperture', 'shutter', 'sensor', 'iso', 'focus', 'composition', 'raw'] },
  { id: 'statistics', w: 0.7, terms: ['statistics', 'statistical', 'regression', 'correlation', 'significance', 'sample', 'variance', 'bayesian', 'hypothesis'] },
  { id: 'education', w: 0.6, terms: ['education', 'teaching', 'pedagogy', 'curriculum', 'student', 'learning', 'assessment', 'classroom'] },
  { id: 'craft', w: 0.6, terms: ['woodworking', 'carpentry', 'joinery', 'hand tool', 'grain', 'chisel', 'plane', 'lathe', 'sanding'] },
  { id: 'electronics', w: 0.7, terms: ['electronics', 'voltage', 'current', 'resistor', 'capacitor', 'transistor', 'microcontroller', 'solder', 'pcb', 'firmware'] },
  { id: 'gardening', w: 0.6, terms: ['gardening', 'plant', 'soil', 'seed', 'pruning', 'harvest', 'garden', 'horticulture', 'compost'] }
];

/**
 * Adjacent rings. A ring says "these words mean the same thing"; a link says
 * "this subject is pursued with that one". "Observe distant galaxies" is not a
 * synonym of "telescope", but a library that talks about galaxies is a library
 * where telescope vocabulary appears — that is the association encoded here.
 * Links are traversed at reduced weight so a linked ring never outvotes the
 * reader's own words.
 */
const RING_LINKS = Object.freeze({
  deepsky: ['telescope', 'observation', 'optics', 'astronomy', 'spacecraft'],
  astronomy: ['telescope', 'deepsky', 'optics', 'spacecraft'],
  telescope: ['optics', 'observation', 'deepsky', 'astronomy', 'photography', 'binoculars'],
  observation: ['telescope', 'microscope', 'statistics', 'photography'],
  optics: ['telescope', 'microscope', 'photography', 'physics'],
  spectroscopy: ['optics', 'chemistry'],
  biology: ['medicine', 'neuroscience', 'chemistry', 'blood'],
  medicine: ['biology', 'blood', 'neuroscience', 'chemistry'],
  blood: ['medicine', 'biology'],
  neuroscience: ['biology', 'psychology', 'medicine'],
  chemistry: ['physics', 'biology', 'statistics'],
  physics: ['math', 'chemistry', 'optics', 'engineering'],
  math: ['physics', 'statistics', 'computing'],
  computing: ['math', 'machinelearning', 'electronics', 'statistics'],
  machinelearning: ['computing', 'statistics', 'math'],
  statistics: ['math', 'machinelearning', 'observation'],
  engineering: ['physics', 'electronics', 'architecture'],
  electronics: ['engineering', 'computing', 'photography'],
  photography: ['optics', 'art', 'electronics', 'telescope'],
  climate: ['geology', 'biology', 'chemistry'],
  geology: ['climate', 'chemistry', 'engineering'],
  economics: ['business', 'statistics', 'law'],
  business: ['economics', 'psychology', 'education'],
  law: ['economics', 'history', 'philosophy'],
  history: ['philosophy', 'literature', 'law'],
  philosophy: ['history', 'literature', 'language'],
  literature: ['language', 'art', 'history'],
  language: ['literature', 'education', 'computing'],
  art: ['photography', 'architecture', 'literature', 'music'],
  music: ['art', 'literature'],
  architecture: ['engineering', 'art', 'craft'],
  craft: ['architecture', 'engineering'],
  cooking: ['gardening', 'chemistry'],
  gardening: ['biology', 'climate', 'cooking'],
  travel: ['geology', 'climate', 'photography'],
  psychology: ['neuroscience', 'medicine', 'education'],
  education: ['psychology', 'language', 'statistics'],
  binoculars: ['telescope', 'observation'],
  microscope: ['optics', 'biology', 'observation'],
  spacecraft: ['astronomy', 'telescope', 'engineering'],
  solidpropulsion: ['spacecraft', 'astronomy', 'engineering', 'physics', 'chemistry']
});

const LINK_WEIGHT = 0.55;

/** term → rings that contain it. Built once. */
const RING_INDEX = (() => {
  const map = new Map();
  for (const ring of CONCEPTS) {
    for (const surface of ring.terms) {
      for (const token of tokenize(surface)) {
        const list = map.get(token) || [];
        if (!list.includes(ring)) list.push(ring);
        map.set(token, list);
      }
    }
    // The bare surface form is also a key, so multi-word members ("deep sky")
    // can be reached by their own tokens.
  }
  return map;
})();

function ringsFor(term) {
  const folded = fold(term);
  if (RING_INDEX.has(folded)) return RING_INDEX.get(folded);
  const stemmed = tokenize(folded)[0];
  return stemmed && RING_INDEX.has(stemmed) ? RING_INDEX.get(stemmed) : [];
}

/**
 * Concept expansion for a set of query tokens.
 *
 * Members of the ring a token belongs to score at the ring's own weight; members
 * of a *linked* ring score at `LINK_WEIGHT` of it. That is what lets "observe
 * distant galaxies" pull telescope vocabulary without claiming the two phrases
 * are synonyms.
 *
 * @returns {Map<string,{weight:number, via:string[]}>} expansion term → weight
 */
function expandConcepts(tokens) {
  const out = new Map();
  const touched = new Set();

  const absorb = (ring, factor) => {
    for (const surface of ring.terms) {
      for (const member of tokenize(surface)) {
        if (!member || STOPWORDS.has(member)) continue;
        const weight = ring.w * factor;
        const previous = out.get(member);
        if (!previous) out.set(member, { weight, via: [`concept:${ring.id}`] });
        else {
          if (weight > previous.weight) previous.weight = weight;
          if (!previous.via.includes(`concept:${ring.id}`)) previous.via.push(`concept:${ring.id}`);
        }
      }
    }
  };

  for (const token of tokens) {
    for (const ring of ringsFor(token)) {
      if (touched.has(ring.id)) continue;
      touched.add(ring.id);
      absorb(ring, 1);
      for (const linkedId of RING_LINKS[ring.id] || []) {
        if (touched.has(linkedId)) continue;
        const linked = CONCEPTS.find((candidate) => candidate.id === linkedId);
        if (!linked) continue;
        touched.add(linkedId);
        absorb(linked, LINK_WEIGHT);
      }
    }
  }
  return out;
}

/** Learn-from-the-library expansion: terms that share passages with `token`. */
function cooccurrenceNeighbours(db, token, { max = 6, minCount = 2 } = {}) {
  try {
    return db
      .prepare('SELECT b AS term, n FROM sx_cooc WHERE a = ? AND n >= ? ORDER BY n DESC LIMIT ?')
      .all(token, minCount, max);
  } catch (_) {
    return [];
  }
}

/**
 * Query-side sparse vector: the original tokens at full weight, concept
 * expansions at their ring weight, co-occurrence neighbours below both.
 */
function buildQueryVector(db, tokens, { useConcepts = true, useCooccurrence = true } = {}) {
  const vector = new Map();
  const add = (term, weight, via) => {
    if (!term || STOPWORDS.has(term)) return;
    const prev = vector.get(term);
    if (!prev) { vector.set(term, { weight, via: new Set(via ? [via] : []) }); return; }
    prev.weight = Math.max(prev.weight, weight);
    if (via) prev.via.add(via);
  };

  for (const token of tokens) add(token, 1.0, 'query');

  if (useConcepts) {
    for (const [term, meta] of expandConcepts(tokens)) {
      add(term, meta.weight * 0.62, meta.via[0]);
    }
  }

  if (useCooccurrence) {
    for (const token of tokens) {
      for (const row of cooccurrenceNeighbours(db, token, { max: 5 })) {
        const boost = Math.min(0.55, 0.16 + Math.log1p(row.n) / 12);
        add(row.term, boost, `cooccur:${token}`);
      }
    }
  }

  return vector;
}

/** A document's sparse vector: its highest-weight terms, normalised to unit L2. */
function buildDocVector(fieldTexts, { top = 28 } = {}) {
  const counts = new Map();
  const add = (text, weight) => {
    for (const token of tokenize(text)) {
      counts.set(token, (counts.get(token) || 0) + weight);
    }
  };
  // Field weights mirror the ranking engine: a title term is worth ten body
  // terms, a heading five, an abstract three.
  add(fieldTexts.title || '', 10);
  add(fieldTexts.headings || '', 5);
  add(fieldTexts.abstract || '', 3);
  add(fieldTexts.meta || '', 3);
  add(fieldTexts.body || '', 1);

  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
  const norm = Math.sqrt(entries.reduce((sum, [, c]) => sum + c * c, 0)) || 1;
  return entries.map(([term, count]) => [term, Number((count / norm).toFixed(4))]);
}

/** Cosine similarity between the expanded query and a stored sparse vector. */
function similarity(queryVector, docVec) {
  if (!queryVector || !queryVector.size || !Array.isArray(docVec) || !docVec.length) return 0;
  const docMap = docVec.length > 0 && typeof docVec[0] === 'string' ? null : null;
  let dot = 0;
  let docNorm = 0;
  const byTerm = new Map();
  for (const entry of docVec) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    byTerm.set(entry[0], Number(entry[1]) || 0);
    docNorm += Number(entry[1]) ** 2;
  }
  if (!byTerm.size) return 0;
  docNorm = Math.sqrt(docNorm) || 1;
  for (const [term, meta] of queryVector) {
    const w = byTerm.get(term);
    if (w == null) continue;
    dot += (meta.weight || 0) * w;
  }
  return Math.max(0, Math.min(1, dot / docNorm));
}

/** Which concepts a document belongs to, for the "same subject" strip. */
function conceptsOf(text) {
  const ids = new Set();
  for (const token of tokenize(text)) {
    for (const ring of ringsFor(token)) ids.add(ring.id);
  }
  return [...ids];
}

module.exports = {
  CONCEPTS,
  RING_LINKS,
  LINK_WEIGHT,
  expandConcepts,
  ringsFor,
  cooccurrenceNeighbours,
  buildQueryVector,
  buildDocVector,
  similarity,
  conceptsOf,
  tokenize,
  fold
};
