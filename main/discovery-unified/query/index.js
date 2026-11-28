'use strict';

/**
 * Barrel export for the FDE query-understanding subsystem.
 * INTERFACE.md §10: parseQuery(text) -> Query, expandQuery(query, config) -> Query.
 *
 * Pure CommonJS, zero dependencies, safe to require in plain Node or Electron.
 */

const expansion = require('./expansion');
const synonyms = require('./synonyms');

module.exports = {
  // INTERFACE.md §10 — exact signatures
  parseQuery: expansion.parseQuery,
  expandQuery: expansion.expandQuery,

  // Additive helpers
  createExpander: expansion.createExpander,
  classifyIntent: expansion.classifyIntent,
  normalizeTerm: synonyms.normalizeTerm,
  lookupSynonyms: synonyms.lookupSynonyms,
  synonymCount: synonyms.synonymCount,

  // Dictionary data (frozen)
  SCIENTIFIC_SYNONYMS: synonyms.SCIENTIFIC_SYNONYMS,
  DOMAIN_TERMS: synonyms.DOMAIN_TERMS,
  SYNONYM_SOURCES: synonyms.SYNONYM_SOURCES,
  DICTIONARY_NOTES: synonyms.DICTIONARY_NOTES,
  MAX_KEY_WORDS: synonyms.MAX_KEY_WORDS,

  // Bound config defaults, for callers that need to mirror them
  DEFAULTS: expansion.DEFAULTS
};
