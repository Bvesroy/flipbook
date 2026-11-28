/* ============================================================================
   main/discovery-unified/semantic/index.js — barrel for additive semantic layer.

   Nothing here imports the read-only main/search/semantic.js or
   main/research/embed.js; this is an independent, dependency-free module.
   ========================================================================== */

'use strict';

const embeddings = require('./embeddings');
const similarity = require('./similarity');
const provider = require('./provider');
const rank = require('./rank');

/** Wire an embedder + scorer together in one call. */
function createSemanticRetriever(options = {}) {
  const embedder = options.embedder || embeddings.createEmbedder(options);
  const scorer = similarity.createSimilarityScorer(Object.assign({}, options, { embedder }));
  return {
    embedder,
    scorer,
    embed: embedder.embed,
    embedOne: embedder.embedOne,
    cosineSimilarity: scorer.cosineSimilarity,
    topK: scorer.topK,
    semanticRank: scorer.semanticRank,
    describe: embedder.describe,
    limitations: similarity.limitations,
    clearCache: () => { embedder.clearCache(); scorer.clearCache(); }
  };
}

/*
   Export map: the new provider/rank contract is primary (the backend agent
   injects `createEmbedder()` and `semanticRank()` from this barrel), while every
   pre-existing export is preserved. The two names redefined by the new contract
   keep their ORIGINAL signatures under explicit back-compat aliases:
     - createBatchEmbedder   === the old async batch embeddings.createEmbedder
     - semanticRankDetailed  === the old async similarity.semanticRank
   The four module namespaces are also exposed for callers needing the exact
   legacy functions directly.
*/
module.exports = Object.assign(
  {},
  embeddings,
  similarity,
  { createSemanticRetriever },
  provider,
  rank,
  {
    createBatchEmbedder: embeddings.createEmbedder,
    semanticRankDetailed: similarity.semanticRank,
    embeddings,
    similarity,
    provider,
    rank
  }
);
