'use strict';

const model = require('./model');
const schema = require('./schema');
const { createReadingStore } = require('./store');
const { createReadingService } = require('./service');
const { registerReadingIpc } = require('./ipc');

module.exports = {
  model,
  schema,
  createReadingStore,
  createReadingService,
  registerReadingIpc
};
