'use strict';

/**
 * Small curated cross-lingual concept map (en / es / fr / de) for the Flipbook
 * Discovery Engine query-understanding subsystem.
 *
 * Pure CommonJS and fully deterministic: literal data, frozen at load, no
 * network, no translation service, no randomness. Surface matching folds case
 * and diacritics so a user may type "aprendizaje automatico" or
 * "apprentissage automatique" and still reach the same English concept.
 */

/** Supported languages, in deterministic tie-break order. @type {ReadonlyArray<string>} */
const LANGUAGES = Object.freeze(['en', 'es', 'fr', 'de']);

/**
 * Curated technical concept translations. Keys are English concepts; values
 * carry all four languages so the map works in both directions.
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
const CONCEPT_TRANSLATIONS = Object.freeze({
  'machine learning': Object.freeze({ en: 'machine learning', es: 'aprendizaje automático', fr: 'apprentissage automatique', de: 'maschinelles Lernen' }),
  'artificial intelligence': Object.freeze({ en: 'artificial intelligence', es: 'inteligencia artificial', fr: 'intelligence artificielle', de: 'Künstliche Intelligenz' }),
  'quantum computing': Object.freeze({ en: 'quantum computing', es: 'computación cuántica', fr: 'informatique quantique', de: 'Quantencomputing' }),
  'neural network': Object.freeze({ en: 'neural network', es: 'red neuronal', fr: 'réseau de neurones', de: 'neuronales Netz' }),
  'data analysis': Object.freeze({ en: 'data analysis', es: 'análisis de datos', fr: 'analyse de données', de: 'Datenanalyse' }),
  'knowledge graph': Object.freeze({ en: 'knowledge graph', es: 'grafo de conocimiento', fr: 'graphe de connaissances', de: 'Wissensgraph' }),
  'climate change': Object.freeze({ en: 'climate change', es: 'cambio climático', fr: 'changement climatique', de: 'Klimawandel' }),
  'renewable energy': Object.freeze({ en: 'renewable energy', es: 'energía renovable', fr: 'énergie renouvelable', de: 'erneuerbare Energie' }),
  'solar cell': Object.freeze({ en: 'solar cell', es: 'celda solar', fr: 'cellule solaire', de: 'Solarzelle' }),
  battery: Object.freeze({ en: 'battery', es: 'batería', fr: 'batterie', de: 'Batterie' }),
  'electric vehicle': Object.freeze({ en: 'electric vehicle', es: 'vehículo eléctrico', fr: 'véhicule électrique', de: 'Elektrofahrzeug' }),
  'protein folding': Object.freeze({ en: 'protein folding', es: 'plegamiento de proteínas', fr: 'repliement des protéines', de: 'Proteinfaltung' }),
  'gene editing': Object.freeze({ en: 'gene editing', es: 'edición genética', fr: 'édition génétique', de: 'Genbearbeitung' }),
  'gravitational waves': Object.freeze({ en: 'gravitational waves', es: 'ondas gravitacionales', fr: 'ondes gravitationnelles', de: 'Gravitationswellen' }),
  'black hole': Object.freeze({ en: 'black hole', es: 'agujero negro', fr: 'trou noir', de: 'Schwarzes Loch' }),
  superconductivity: Object.freeze({ en: 'superconductivity', es: 'superconductividad', fr: 'supraconductivité', de: 'Supraleitung' }),
  semiconductor: Object.freeze({ en: 'semiconductor', es: 'semiconductor', fr: 'semi-conducteur', de: 'Halbleiter' }),
  'fluid dynamics': Object.freeze({ en: 'fluid dynamics', es: 'dinámica de fluidos', fr: 'dynamique des fluides', de: 'Strömungslehre' }),
  'heat transfer': Object.freeze({ en: 'heat transfer', es: 'transferencia de calor', fr: 'transfert de chaleur', de: 'Wärmeübertragung' }),
  'control systems': Object.freeze({ en: 'control systems', es: 'sistemas de control', fr: 'systèmes de contrôle', de: 'Regelungstechnik' }),
  robotics: Object.freeze({ en: 'robotics', es: 'robótica', fr: 'robotique', de: 'Robotik' }),
  statistics: Object.freeze({ en: 'statistics', es: 'estadística', fr: 'statistiques', de: 'Statistik' }),
  optimization: Object.freeze({ en: 'optimization', es: 'optimización', fr: 'optimisation', de: 'Optimierung' }),
  physics: Object.freeze({ en: 'physics', es: 'física', fr: 'physique', de: 'Physik' }),
  chemistry: Object.freeze({ en: 'chemistry', es: 'química', fr: 'chimie', de: 'Chemie' }),
  biology: Object.freeze({ en: 'biology', es: 'biología', fr: 'biologie', de: 'Biologie' }),
  mathematics: Object.freeze({ en: 'mathematics', es: 'matemáticas', fr: 'mathématiques', de: 'Mathematik' }),
  engineering: Object.freeze({ en: 'engineering', es: 'ingeniería', fr: 'ingénierie', de: 'Ingenieurwesen' }),
  medicine: Object.freeze({ en: 'medicine', es: 'medicina', fr: 'médecine', de: 'Medizin' }),
  computer_science: Object.freeze({ en: 'computer science', es: 'informática', fr: 'informatique', de: 'Informatik' })
});

/**
 * Language markers: distinctive ("strong", weight 2) and common ("weak",
 * weight 1). Distinctive diacritics/punctuation add a further strong signal.
 * @type {Readonly<Record<string, {strong:readonly string[], weak:readonly string[]}>>}
 */
const MARKERS = Object.freeze({
  en: Object.freeze({ strong: Object.freeze(['why', 'how', 'what', 'which', 'through', 'although']), weak: Object.freeze(['the', 'and', 'of', 'in', 'is', 'to', 'for', 'with']) }),
  es: Object.freeze({ strong: Object.freeze(['qué', 'cómo', 'por qué', 'dónde', 'cuál']), weak: Object.freeze(['el', 'la', 'los', 'las', 'de', 'y', 'en', 'es', 'con', 'un', 'una', 'para']) }),
  fr: Object.freeze({ strong: Object.freeze(['pourquoi', 'comment', 'où', 'quel', 'quelle']), weak: Object.freeze(['le', 'la', 'les', 'de', 'des', 'et', 'est', 'dans', 'avec', 'pour']) }),
  de: Object.freeze({ strong: Object.freeze(['warum', 'wie', 'was', 'welche', 'obwohl']), weak: Object.freeze(['der', 'die', 'das', 'und', 'ist', 'in', 'mit', 'für', 'ein', 'eine']) })
});

/** @type {Readonly<Record<string, RegExp>>} distinctive character signals */
const SCRIPT_HINTS = Object.freeze({
  es: /[ñ¿¡]/i,
  fr: /[àâçèêëîôœùû]/i,
  de: /[äöüß]/i
});

/** @type {number} maximum expansion records emitted for one text */
const MAX_MULTILINGUAL_EXPANSIONS = 6;

/**
 * Fold case and diacritics, collapse separators to single spaces, trim.
 * @param {unknown} value
 * @returns {string}
 */
function fold(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Flat, frozen surface index: folded surface -> {key, lang}. @type {Readonly<Record<string, {key:string, lang:string}>>} */
const SURFACE_INDEX = Object.freeze((function buildIndex() {
  const index = Object.create(null);
  for (const key of Object.keys(CONCEPT_TRANSLATIONS)) {
    for (const lang of LANGUAGES) {
      const surface = fold(CONCEPT_TRANSLATIONS[key][lang]);
      if (!surface || index[surface]) continue;
      index[surface] = Object.freeze({ key, lang });
    }
  }
  return index;
})());

/**
 * Detect a language hint from stopwords and distinctive characters. Returns
 * null when there is no usable signal. Ties break in LANGUAGES order.
 *
 * @param {unknown} text
 * @returns {'en'|'es'|'fr'|'de'|null}
 */
function detectLanguageHint(text) {
  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  if (!raw.trim()) return null;

  const words = fold(raw).split(' ').filter(Boolean);
  const scores = Object.create(null);
  for (const lang of LANGUAGES) scores[lang] = 0;

  for (const word of words) {
    for (const lang of LANGUAGES) {
      if (MARKERS[lang].strong.indexOf(word) !== -1) scores[lang] += 2;
      else if (MARKERS[lang].weak.indexOf(word) !== -1) scores[lang] += 1;
    }
  }
  for (const lang of Object.keys(SCRIPT_HINTS)) {
    if (SCRIPT_HINTS[lang].test(raw)) scores[lang] += 2;
  }

  let best = null;
  let bestScore = 0;
  for (const lang of LANGUAGES) {
    if (scores[lang] > bestScore) {
      best = lang;
      bestScore = scores[lang];
    }
  }
  return best;
}

/**
 * Find bounded, explainable cross-lingual matches. English text maps to
 * es/fr/de labels; non-English text maps to the English concept first.
 *
 * @param {unknown} text
 * @param {{max?:number, targets?:string[]}=} options
 * @returns {{language:'en'|'es'|'fr'|'de'|null, matches:Array<{source:'multilingual', term:string, expansion:string, concept:string, from:string, to:string}>}}
 */
function multilingualMatches(text, options) {
  const cfg = options && typeof options === 'object' ? options : {};
  let max = Number(cfg.max);
  if (!Number.isFinite(max)) max = MAX_MULTILINGUAL_EXPANSIONS;
  max = Math.max(0, Math.floor(max));

  const language = detectLanguageHint(text);
  const targets = Array.isArray(cfg.targets)
    ? cfg.targets.filter(function isLang(x) { return LANGUAGES.indexOf(x) !== -1; })
    : (language && language !== 'en' ? ['en'] : ['es', 'fr', 'de']);

  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  const folded = ' ' + fold(raw) + ' ';
  const matches = [];
  const seen = new Set();

  for (const surface of Object.keys(SURFACE_INDEX)) {
    const hit = SURFACE_INDEX[surface];
    if (folded.indexOf(' ' + surface + ' ') === -1) continue;
    for (const to of targets) {
      if (to === hit.lang) continue;
      const expansion = CONCEPT_TRANSLATIONS[hit.key][to];
      if (!expansion) continue;
      const marker = expansion.toLowerCase();
      if (seen.has(marker)) continue;
      seen.add(marker);
      matches.push({
        source: 'multilingual',
        term: CONCEPT_TRANSLATIONS[hit.key][hit.lang],
        expansion,
        concept: hit.key,
        from: hit.lang,
        to
      });
      if (matches.length >= max) return { language, matches };
    }
  }
  return { language, matches };
}

/**
 * Convenience form: just the translated expansion strings.
 * @param {unknown} text
 * @param {{max?:number, targets?:string[]}=} options
 * @returns {string[]}
 */
function expandMultilingual(text, options) {
  return multilingualMatches(text, options).matches.map(function toTerm(record) {
    return record.expansion;
  });
}

module.exports = {
  LANGUAGES,
  CONCEPT_TRANSLATIONS,
  SURFACE_INDEX,
  SCRIPT_HINTS,
  MAX_MULTILINGUAL_EXPANSIONS,
  fold,
  detectLanguageHint,
  multilingualMatches,
  expandMultilingual
};
