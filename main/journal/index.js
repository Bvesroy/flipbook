'use strict';

const schema = require('./schema');
const { createJournalStore } = require('./store');
const { createJournalService } = require('./service');
const { registerJournalIpc } = require('./ipc');

module.exports = {
  schema,
  createJournalStore,
  createJournalService,
  registerJournalIpc
};
