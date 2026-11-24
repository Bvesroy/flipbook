'use strict';

const contracts = require('./contracts');
const schema = require('./schema');
const { createLearnStore } = require('./store');
const { createLearnTransfer } = require('./transfer');
const { createLearnService } = require('./service');
const { registerLearnIpc } = require('./ipc');

module.exports = {
  contracts,
  schema,
  createLearnStore,
  createLearnTransfer,
  createLearnService,
  registerLearnIpc
};
