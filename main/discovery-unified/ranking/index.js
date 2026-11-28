'use strict';

/**
 * Barrel for the FDE ranking stage (INTERFACE.md §10).
 * Pure CommonJS, zero dependencies, no Electron APIs.
 *
 *   const { bm25Score, rrf, hybridRank, DEFAULT_WEIGHTS } = require('./ranking');
 */

const bm25 = require('./bm25');
const rrfModule = require('./rrf');
const hybrid = require('./hybrid');

const DEFAULT_WEIGHTS = hybrid.DEFAULT_WEIGHTS;

module.exports = {
  // bm25
  bm25Score: bm25.bm25Score,
  tokenize: bm25.tokenize,
  idf: bm25.idf,
  buildCorpusStats: bm25.buildCorpusStats,
  DEFAULT_K1: bm25.DEFAULT_K1,
  DEFAULT_B: bm25.DEFAULT_B,

  // reciprocal rank fusion
  rrf: rrfModule.rrf,
  RRF_DEFAULT_K: rrfModule.DEFAULT_K,

  // hybrid scoring
  hybridRank: hybrid.hybridRank,
  resolveWeights: hybrid.resolveWeights,
  DEFAULT_WEIGHTS,
  FACTOR_DEFS: hybrid.FACTOR_DEFS,
  DEFAULT_SOURCE_RELIABILITY: hybrid.DEFAULT_SOURCE_RELIABILITY,
  CITATION_WEIGHT_CAP: hybrid.CITATION_WEIGHT_CAP
};
