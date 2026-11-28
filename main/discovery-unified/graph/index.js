'use strict';

const {
  NODE_VISUAL_IDENTITY,
  buildGraph,
  expandNode,
  filterGraph,
  graphStats
} = require('./builder');

const {
  extractConcepts,
  extractAuthors,
  extractInstitutions,
  extractReferences,
  extractVenue,
  extractCollections,
  extractRelations,
  extractCoCitations,
  makeEvidence,
  hasEvidence
} = require('./evidence');

const algorithms = require('./algorithms');

module.exports = {
  NODE_VISUAL_IDENTITY,
  buildGraph,
  expandNode,
  filterGraph,
  graphStats,
  evidence: {
    extractConcepts,
    extractAuthors,
    extractInstitutions,
    extractReferences,
    extractVenue,
    extractCollections,
    extractRelations,
    extractCoCitations,
    makeEvidence,
    hasEvidence
  },
  algorithms
};
