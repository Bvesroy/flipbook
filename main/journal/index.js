'use strict';

const schema = require('./schema');
const { createJournalStore } = require('./store');
const { createJournalAssets } = require('./assets');
const { createJournalHistory } = require('./history');
const { createJournalService } = require('./service');
const { registerJournalIpc } = require('./ipc');
const { createJournalAiAssistant } = require('./ai-assistant');
const { createJournalKnowledgeGraph } = require('./knowledge-graph');
const { createJournalResearch } = require('./research');
const { createJournalDaily } = require('./daily');

module.exports = {
  schema,
  createJournalStore,
  createJournalAssets,
  createJournalHistory,
  createJournalService,
  registerJournalIpc,
  createJournalAiAssistant,
  createJournalKnowledgeGraph,
  createJournalResearch,
  createJournalDaily
};
