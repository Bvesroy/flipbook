/* ============================================================================
   main/search/index.js — One require for the whole search subsystem.

   The reader's text engine has the same shape (`main/text/index.js`), so the
   dependency direction stays obvious: search reads text, never the other way
   round.
   ========================================================================== */

'use strict';

const schema = require('./schema');
const query = require('./query');
const fuzzy = require('./fuzzy');
const semantic = require('./semantic');
const rank = require('./rank');
const extract = require('./extract');
const indexer = require('./indexer');
const engine = require('./engine');
const service = require('./service');
const ipc = require('./ipc');

module.exports = {
  applySchema: schema.applySchema,
  parseQuery: query.parseQuery,
  compile: query.compile,
  describe: query.describe,
  neighbours: fuzzy.neighbours,
  expandQueryTerms: fuzzy.expandQueryTerms,
  concepts: semantic.CONCEPTS,
  expandConcepts: semantic.expandConcepts,
  buildQueryVector: semantic.buildQueryVector,
  buildDocVector: semantic.buildDocVector,
  similarity: semantic.similarity,
  DEFAULT_WEIGHTS: rank.DEFAULT_WEIGHTS,
  fuse: rank.fuse,
  extractDocument: extract.extractDocument,
  chunkText: extract.chunkText,
  SUPPORTED_FORMATS: extract.SUPPORTED_FORMATS,
  createIndexManager: indexer.createIndexManager,
  createSearchEngine: engine.createSearchEngine,
  highlight: engine.highlight,
  excerpt: engine.excerpt,
  createSearchService: service.createSearchService,
  ocrImage: service.ocrImage,
  registerSearchIpc: ipc.registerSearchIpc
};
